/**
 * Ledger read/write hygiene (task-51).
 *
 *  - readLedgerRows(): bounded STREAMING scan — full file, capped tail with a
 *    half first line, malformed lines, missing/empty file;
 *  - CostMeter.closeSync(): synchronous dispose drain — queued rows land on
 *    disk, the flush timer is cleared, later records are ignored.
 *
 * Pure Node; every ledger lives in a throwaway temp dir.
 *
 *   node --test test/ledger-read.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readLedgerRows, LEDGER_READ_CAP_BYTES, CostMeter } from '../lib/cost-meter.js'

async function withDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-read-'))
  try {
    return await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const line = value => JSON.stringify(value)
const ledger = rows => rows.map(line).join('\n') + '\n'

test('readLedgerRows reads the whole ledger when it fits the cap', async () => {
  await withDir(async dir => {
    const rows = [{ seq: 1 }, { seq: 2 }, { seq: 3 }]
    const text = ledger(rows)
    writeFileSync(join(dir, 'cost.jsonl'), text)
    const out = await readLedgerRows(dir)
    assert.deepEqual(out.rows, rows)
    assert.equal(out.truncated, false)
    assert.equal(out.bytesRead, Buffer.byteLength(text))
    assert.equal(LEDGER_READ_CAP_BYTES, 256 * 1024 * 1024)
  })
})

test('a capped read starts from the tail and drops the half first line', async () => {
  await withDir(async dir => {
    const head = line({ seq: 'old-1' }) + '\n' + line({ seq: 'old-2' }) + '\n'
    const tail = line({ seq: 'tail' }) + '\n'
    writeFileSync(join(dir, 'cost.jsonl'), head + tail)
    // Start 5 bytes inside the second old line: the first emitted line is a
    // partial line and must be discarded.
    const maxBytes = Buffer.byteLength(tail) + 5
    const out = await readLedgerRows(dir, { maxBytes })
    assert.equal(out.truncated, true)
    assert.deepEqual(out.rows, [{ seq: 'tail' }], 'the partial first line is discarded')
    assert.equal(out.bytesRead, maxBytes)
  })
})

test('a capped read discards the first line even at an exact line boundary', async () => {
  await withDir(async dir => {
    const head = line({ seq: 'head' }) + '\n'
    const tail = line({ seq: 'tail' }) + '\n'
    writeFileSync(join(dir, 'cost.jsonl'), head + tail)
    const out = await readLedgerRows(dir, { maxBytes: Buffer.byteLength(tail) })
    assert.equal(out.truncated, true)
    assert.deepEqual(out.rows, [], 'start>0 drops the first line conservatively, even at a boundary')
  })
})

test('malformed lines are skipped and valid neighbours survive', async () => {
  await withDir(async dir => {
    writeFileSync(join(dir, 'cost.jsonl'),
      line({ seq: 1 }) + '\n{not json}\n' + line({ seq: 2 }) + '\n')
    const out = await readLedgerRows(dir)
    assert.deepEqual(out.rows, [{ seq: 1 }, { seq: 2 }])
    assert.equal(out.truncated, false)
  })
})

test('missing and empty ledgers are a normal cold start', async () => {
  await withDir(async dir => {
    assert.deepEqual(await readLedgerRows(dir), { rows: [], truncated: false, bytesRead: 0 })
    writeFileSync(join(dir, 'cost.jsonl'), '')
    assert.deepEqual(await readLedgerRows(dir), { rows: [], truncated: false, bytesRead: 0 })
  })
})

// ---------------------------------------------------------------------------
// Forced ASYNC path (smallSyncBytes: 0): the production 70 MB ledger takes
// this path (start=0 / truncated=false), but CI must not build a 4 MB fixture.
// ---------------------------------------------------------------------------

test('async path reads a whole ledger (start=0, no truncation)', async () => {
  await withDir(async dir => {
    const rows = [{ seq: 1 }, { seq: 2 }, { seq: 3 }]
    const text = ledger(rows)
    writeFileSync(join(dir, 'cost.jsonl'), text)
    const out = await readLedgerRows(dir, { smallSyncBytes: 0 })
    assert.deepEqual(out.rows, rows)
    assert.equal(out.truncated, false)
    assert.equal(out.bytesRead, Buffer.byteLength(text))
  })
})

test('async path skips malformed lines and keeps valid neighbours', async () => {
  await withDir(async dir => {
    writeFileSync(join(dir, 'cost.jsonl'),
      line({ seq: 1 }) + '\n{not json}\n' + line({ seq: 2 }) + '\nnot json at all\n')
    const out = await readLedgerRows(dir, { smallSyncBytes: 0 })
    assert.deepEqual(out.rows, [{ seq: 1 }, { seq: 2 }])
    assert.equal(out.truncated, false)
  })
})

test('async path decodes multi-byte UTF-8 lines correctly', async () => {
  await withDir(async dir => {
    const rows = [
      { account_id: '路由-甲', failure_message: '上游错误：超时' },
      { account_id: 'emoji-🚀', failure_message: 'ok ✅' },
    ]
    const text = ledger(rows)
    writeFileSync(join(dir, 'cost.jsonl'), text)
    const out = await readLedgerRows(dir, { smallSyncBytes: 0 })
    assert.deepEqual(out.rows, rows)
    assert.equal(out.bytesRead, Buffer.byteLength(text))
  })
})

test('async path handles missing and empty ledgers', async () => {
  await withDir(async dir => {
    assert.deepEqual(await readLedgerRows(dir, { smallSyncBytes: 0 }),
      { rows: [], truncated: false, bytesRead: 0 })
    writeFileSync(join(dir, 'cost.jsonl'), '')
    assert.deepEqual(await readLedgerRows(dir, { smallSyncBytes: 0 }),
      { rows: [], truncated: false, bytesRead: 0 })
  })
})

test('CostMeter.closeSync flushes the queued batch and ignores later records', async () => {
  await withDir(async dir => {
    const meter = new CostMeter({ dir, batchSize: 1000, flushIntervalMs: 60_000 })
    const row = seq => ({
      outerModel: 'auto', actualProvider: 'p', actualModel: 'm',
      accountId: 'a', usage: {}, hopIndex: 0, requestId: `r-${seq}`,
    })
    meter.record(row(1))
    meter.record(row(2))
    meter.record(row(3))
    assert.ok(meter.timer, 'a flush timer is pending before the synchronous close')
    meter.closeSync()
    assert.equal(meter.timer, undefined, 'closeSync clears the flush timer')
    const rows = readFileSync(join(dir, 'cost.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map(text => JSON.parse(text))
    assert.equal(rows.length, 3, 'every queued row is written')
    assert.equal(rows[1].request_id, 'r-2')
    meter.record(row(4)) // closed -> ignored
    meter.closeSync() // empty queue -> no throw
    const after = readFileSync(join(dir, 'cost.jsonl'), 'utf8').split('\n').filter(Boolean)
    assert.equal(after.length, 3, 'records after closeSync are ignored')
  })
})

test('CostMeter.closeSync defers to an in-flight flush and preserves seq order', async () => {
  await withDir(async dir => {
    const meter = new CostMeter({ dir, batchSize: 2, flushIntervalMs: 60_000 })
    const row = seq => ({
      outerModel: 'auto', actualProvider: 'p', actualModel: 'm',
      accountId: 'a', usage: {}, hopIndex: 0, requestId: `r-${seq}`,
    })
    meter.record(row(1))
    meter.record(row(2)) // batchSize=2 -> an async flush starts with [1,2]
    assert.equal(meter.flushing, true, 'the async flush must be in flight')
    meter.record(row(3))
    meter.record(row(4)) // queued behind the in-flight batch
    assert.equal(meter.flushing, true)

    meter.closeSync()
    assert.equal(meter.closePending, true,
      'closeSync must defer instead of writing before the in-flight batch')

    await meter.close()
    const rows = readFileSync(join(dir, 'cost.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map(text => JSON.parse(text))
    assert.equal(rows.length, 4, 'no row is lost')
    assert.deepEqual(rows.map(entry => entry.seq), [1, 2, 3, 4],
      'rows land in seq order despite the mid-flight close')

    meter.record(row(5)) // closed -> ignored
    meter.closeSync()
    const after = readFileSync(join(dir, 'cost.jsonl'), 'utf8').split('\n').filter(Boolean)
    assert.equal(after.length, 4, 'records after closeSync stay ignored')
  })
})

test('CostMeter writes non-finite token counts as 0, never null', async () => {
  await withDir(async dir => {
    const meter = new CostMeter({ dir, batchSize: 10 })
    meter.record({
      outerModel: 'auto', actualProvider: 'p', actualModel: 'm', accountId: 'a', hopIndex: 0,
      usage: {
        inputTokens: NaN,
        outputTokens: Infinity,
        cacheReadTokens: 'not-a-number',
        cacheWriteTokens: -5,
      },
    })
    await meter.close()
    const row = JSON.parse(readFileSync(join(dir, 'cost.jsonl'), 'utf8').trim())
    assert.equal(row.input_tokens, 0, 'NaN -> 0')
    assert.equal(row.output_tokens, 0, 'Infinity -> 0')
    assert.equal(row.cache_read_tokens, 0, 'string -> 0')
    assert.equal(row.cache_write_tokens, 0, 'negative -> 0')
  })
})

test('CostMeter writes pool dimensions only when present (old rows stay readable)', async () => {
  await withDir(async dir => {
    const meter = new CostMeter({ dir, batchSize: 1000, flushIntervalMs: 60_000 })
    const base = {
      outerModel: 'auto', actualProvider: 'p', actualModel: 'm',
      accountId: 'a', usage: {}, hopIndex: 0,
    }
    meter.record({ ...base, requestId: 'r-ok', attemptIndex: 1 })
    meter.record({
      ...base, requestId: 'r-fail', attemptIndex: 2, failureCode: 'QUOTA',
      failureMessage: 'quota', retryAfterMs: 30000, cooldownUntilMs: 1_700_000_000_000,
    })
    meter.closeSync()
    const rows = readFileSync(join(dir, 'cost.jsonl'), 'utf8')
      .split('\n').filter(Boolean).map(text => JSON.parse(text))
    assert.equal(rows.length, 2)
    assert.equal(rows[0].attempt_index, 1, 'attempt_index is stamped on success rows too')
    assert.equal(Object.hasOwn(rows[0], 'retry_after_ms'), false, 'success rows omit retry dimensions')
    assert.equal(Object.hasOwn(rows[0], 'cooldown_until_ms'), false)
    assert.equal(rows[1].attempt_index, 2)
    assert.equal(rows[1].retry_after_ms, 30000)
    assert.equal(rows[1].cooldown_until_ms, 1_700_000_000_000)

    // A row written by an older build (no attempt/cooldown keys) is still read
    // back unchanged by the ledger reader.
    const legacy = { seq: 9, failure_code: 'SERVER', failure_message: 'old' }
    writeFileSync(join(dir, 'cost.jsonl'), JSON.stringify(legacy) + '\n', 'utf8')
    const out = await readLedgerRows(dir)
    assert.deepEqual(out.rows, [legacy], 'missing optional dimensions are tolerated')
  })
})
