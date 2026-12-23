/**
 * Incremental ledger window store (sharding + snapshot) regression tests.
 *
 * Pins the four contract points of the growth fix:
 *  1. the writer produces a daily shard that readers still aggregate;
 *  2. an incremental load (tail only) yields the SAME hop evidence as a full
 *     recompute at the same instant — p50/p90, success rate, cache-hit ratio;
 *  3. truncation and offset mismatch are DETECTED and fall back to a full
 *     rebuild instead of serving silently wrong evidence;
 *  4. a new shard is picked up incrementally, and shards entirely outside the
 *     evidence window never contribute rows (their token totals are still kept).
 *
 * Pure Node; every ledger lives in a throwaway temp dir.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import { CostMeter, readLedgerRows } from '../lib/cost-meter.js'
import { loadLedgerWindow, snapshotPathOf } from '../lib/ledger-store.js'
import { localDayOf, shardNameForDay, listLedgerFilesSync } from '../lib/ledger-shard.js'
import { buildHopEvidence } from '../lib/hop-evidence.js'
import { observedTokenMix } from '../lib/ranking.js'
import { tokenTotalsObject } from '../lib/ledger-snapshot.js'
import { archiveDirOf, archivePathOf, writeArchiveManifest } from '../lib/ledger-archive.js'

const DAY = 86_400_000
const HOUR = 3_600_000
const WINDOW_MS = 7 * DAY
// Fixed mid-day instant: every fixture day is stable regardless of when the
// suite runs, and the evidence window is measured from this `now`.
const NOW = Date.parse('2026-06-15T12:00:00.000Z')

function withDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-inc-'))
  return Promise.resolve(run(dir)).finally(() => rmSync(dir, { recursive: true, force: true }))
}

let seq = 0
function row(over = {}) {
  const at = over.at ?? Date.now() - HOUR
  seq += 1
  return {
    timestamp: new Date(at).toISOString(),
    outer_model: 'auto',
    actual_provider: 'p1',
    actual_model: 'm1',
    account_id: 'hop:p1/m1',
    input_tokens: 100,
    output_tokens: 50,
    cache_read_tokens: 20,
    cache_write_tokens: 0,
    estimated_cost_usd: 0.001,
    hop_index: 0,
    failure_code: null,
    failure_message: null,
    price_known: true,
    ttft_ms: 100,
    tokens_per_second: 25,
    duration_ms: 2000,
    request_id: `r-${seq}`,
    seq,
    ...over,
  }
}

function shardFor(at) {
  return shardNameForDay(localDayOf(new Date(at).toISOString()))
}

function appendRows(dir, name, rows) {
  appendFileSync(join(dir, name), rows.map(value => JSON.stringify(value)).join('\n') + '\n', 'utf8')
}

function writeRows(dir, name, rows) {
  writeFileSync(join(dir, name), rows.map(value => JSON.stringify(value)).join('\n') + '\n', 'utf8')
}

function writeShard(dir, rows) {
  return writeRows(dir, shardFor(rows[0].at), rows)
}

/** The three assertions the task calls out, per hop, at one instant. */
function assertEvidenceMatches(actual, expected, label) {
  const keys = new Set([...Object.keys(actual), ...Object.keys(expected)])
  for (const key of keys) {
    const a = actual[key]
    const b = expected[key]
    assert.ok(a && b, `${label}: hop ${key} missing on one side`)
    assert.equal(a.latency.p50, b.latency.p50, `${label}: ${key} p50`)
    assert.equal(a.latency.p90, b.latency.p90, `${label}: ${key} p90`)
    assert.ok(Math.abs(a.successRate - b.successRate) < 1e-12, `${label}: ${key} successRate`)
    assert.equal(a.cacheHitRatio, b.cacheHitRatio, `${label}: ${key} cacheHitRatio`)
    assert.equal(a.latencyCold.p50, b.latencyCold.p50, `${label}: ${key} cold p50`)
    assert.equal(a.latencyCold.p90, b.latencyCold.p90, `${label}: ${key} cold p90`)
  }
}

test('CostMeter writes a local-day shard, not the legacy single file', async () => {
  await withDir(async dir => {
    const meter = new CostMeter({ dir, batchSize: 1000, flushIntervalMs: 60_000 })
    meter.record({ outerModel: 'auto', actualProvider: 'p', actualModel: 'm', usage: { inputTokens: 1, outputTokens: 2 }, hopIndex: 0 })
    meter.closeSync()
    const files = listLedgerFilesSync(dir)
    assert.equal(files.length, 1)
    assert.equal(files[0].legacy, false, 'new writes go to a shard')
    assert.equal(files[0].name, shardFor(Date.now()))
    assert.equal((await readLedgerRows(dir)).rows.length, 1)
  })
})

test('snapshot round-trip keeps task_kind (per-task sample counting)', async () => {
  await withDir(async dir => {
    const at = NOW - HOUR
    writeShard(dir, [
      row({ at, task_kind: 'tool' }),
      row({ at: at + 1, actual_model: 'm2', account_id: 'hop:p1/m2', task_kind: 'tool' }),
    ])
    await loadLedgerWindow(dir, { now: NOW, windowMs: WINDOW_MS }) // rebuild writes the snapshot
    const warm = await loadLedgerWindow(dir, { now: NOW, windowMs: WINDOW_MS })
    assert.equal(warm.diagnostics.mode, 'incremental')
    // index.js counts task samples from these decoded rows; a dropped field
    // made taskSamples permanently empty.
    assert.deepEqual(warm.rows.map(r => r.task_kind), ['tool', 'tool'])
  })
})

test('incremental tail merge equals a full recompute (p50/p90/success/cache)', async () => {
  await withDir(async dir => {
    const now = NOW
    const first = [
      row({ at: now - 3 * HOUR, ttft_ms: 120, cache_read_tokens: 80 }),
      row({ at: now - 2 * HOUR, ttft_ms: 90, cache_read_tokens: 0 }),
      row({ at: now - 2 * HOUR - 1, actual_model: 'm2', account_id: 'hop:p1/m2', ttft_ms: 300, failure_code: 'SERVER', failure_message: 'boom' }),
      row({ at: now - HOUR, ttft_ms: 450, cache_read_tokens: 90 }),
    ]
    writeShard(dir, first)

    const cold = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(cold.diagnostics.mode, 'rebuild')
    assert.equal(cold.rows.length, 4)

    const appended = [
      row({ at: now - 30 * 60_000, ttft_ms: 70 }),
      row({ at: now - 20 * 60_000, actual_model: 'm2', account_id: 'hop:p1/m2', ttft_ms: 500, failure_code: 'RATE_LIMIT', failure_message: '429' }),
      row({ at: now - 10 * 60_000, ttft_ms: 110 }),
    ]
    const text = appended.map(value => JSON.stringify(value)).join('\n') + '\n'
    appendRows(dir, shardFor(first[0].at), appended)

    const warm = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(warm.diagnostics.mode, 'incremental')
    assert.equal(warm.diagnostics.bytesRead, Buffer.byteLength(text), 'only the new tail was read')

    const allRows = (await readLedgerRows(dir)).rows
    const warmEvidence = buildHopEvidence(warm.rows, { now, windowMs: WINDOW_MS })
    const fullEvidence = buildHopEvidence(allRows, { now, windowMs: WINDOW_MS })
    assertEvidenceMatches(warmEvidence, fullEvidence, 'warm')

    // Token mix is still a full-history aggregate.
    if (warm.tokenSamples >= 20) {
      assert.deepEqual(
        observedTokenMix(tokenTotalsObject(warm.tokenTotals)),
        observedTokenMix(allRows),
      )
    }
  })
})

test('truncating a consumed file triggers a full rebuild', async () => {
  await withDir(async dir => {
    const now = NOW
    const name = shardFor(now)
    writeShard(dir, [
      row({ at: now - 2 * HOUR }),
      row({ at: now - HOUR }),
    ])
    const cold = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(cold.rows.length, 2)

    // Keep only one (shorter) row: the saved offset is now past EOF.
    writeRows(dir, name, [row({ at: now - HOUR })])
    const rebuilt = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(rebuilt.diagnostics.mode, 'rebuild')
    assert.match(rebuilt.diagnostics.reason, /truncated|head-changed|offset-mismatch/)
    assert.equal(rebuilt.rows.length, 1, 'the rebuild reflects the truncated file')
  })
})

test('an in-place rewrite (offset mismatch) triggers a full rebuild', async () => {
  await withDir(async dir => {
    const now = NOW
    const name = shardFor(now)
    const original = [
      row({ at: now - 2 * HOUR }),
      row({ at: now - HOUR, request_id: 'aaaaaaaa-1111' }),
    ]
    writeRows(dir, name, original)
    await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })

    // Same byte length, different last line: head probe matches, tail probe does
    // not. A naive offset read would silently consume a changed prefix.
    const mutated = [
      original[0],
      { ...original[1], request_id: 'bbbbbbbb-2222' },
    ]
    writeRows(dir, name, mutated)
    const rebuilt = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(rebuilt.diagnostics.mode, 'rebuild')
    assert.equal(rebuilt.diagnostics.reason, 'offset-mismatch')
    assert.ok(rebuilt.rows.some(value => value.request_id === 'bbbbbbbb-2222'))
  })
})

test('a newly created shard is read incrementally and merged', async () => {
  await withDir(async dir => {
    const now = NOW
    writeShard(dir, [row({ at: now - HOUR })])
    await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })

    const yesterday = now - DAY
    writeShard(dir, [
      row({ at: yesterday, actual_model: 'm2', account_id: 'hop:p1/m2' }),
    ])
    const result = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(result.diagnostics.mode, 'incremental')
    assert.equal(result.diagnostics.files, 2)
    assert.equal(result.rows.length, 2)
    assert.ok(result.rows.some(value => value.actual_model === 'm2'))
  })
})

test('token totals stay a full-history aggregate (old rows outside the window too)', async () => {
  await withDir(async dir => {
    const now = NOW
    const recent = Array.from({ length: 20 }, (_, i) => row({
      at: now - i * 60_000,
      input_tokens: 100 + i,
      output_tokens: 40,
      cache_read_tokens: i % 3 === 0 ? 30 : 0,
    }))
    const old = Array.from({ length: 5 }, (_, i) => row({
      at: now - (10 + i) * DAY,
      input_tokens: 900,
      output_tokens: 5,
      cache_read_tokens: 0,
    }))
    writeRows(dir, shardFor(recent[0].at), recent)
    writeRows(dir, shardFor(old[0].at), old)

    const loaded = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(loaded.rows.length, 20, 'the 5 old rows are not window evidence')
    assert.equal(loaded.tokenSamples, 25, 'but all 25 rows count as token samples')
    const allRows = (await readLedgerRows(dir)).rows
    assert.deepEqual(
      observedTokenMix(tokenTotalsObject(loaded.tokenTotals)),
      observedTokenMix(allRows),
      'token mix equals a full recompute',
    )
  })
})

test('rows outside the window never feed evidence, but their tokens still count', async () => {
  await withDir(async dir => {
    const now = NOW
    writeShard(dir, [row({ at: now - 10 * DAY, request_id: 'old-row', input_tokens: 1000 })])
    writeShard(dir, [row({ at: now - HOUR, request_id: 'new-row' })])

    const first = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(first.rows.length, 1, 'only the in-window row is retained')
    assert.equal(first.rows[0].request_id, 'new-row')
    assert.ok(first.tokenSamples >= 2, 'the old row still contributes token totals')
    assert.ok(first.tokenTotals.input >= 1100)

    const second = await loadLedgerWindow(dir, { now, windowMs: WINDOW_MS })
    assert.equal(second.diagnostics.bytesRead, 0, 'nothing new to read')
    assert.equal(second.rows.length, 1)

    const allRows = (await readLedgerRows(dir)).rows
    const expected = buildHopEvidence(
      allRows.filter(value => Date.parse(value.timestamp) >= now - WINDOW_MS),
      { now, windowMs: WINDOW_MS },
    )
    assertEvidenceMatches(buildHopEvidence(second.rows, { now, windowMs: WINDOW_MS }), expected, 'window')
  })
})

test('a shard archived but still on disk is counted once, not twice', async () => {
  await withDir(async dir => {
    const at = NOW - 4 * DAY
    const rows = [row({ at }), row({ at: at + 1 })]
    const name = shardFor(at)
    writeRows(dir, name, rows)
    const text = rows.map(value => JSON.stringify(value)).join('\n') + '\n'
    const packed = gzipSync(Buffer.from(text, 'utf8'))
    // Half-finished archive: the manifest entry exists but the source shard was
    // never unlinked. The rebuild must fold the manifest aggregate ONCE.
    mkdirSync(archiveDirOf(dir), { recursive: true })
    writeFileSync(archivePathOf(dir, name), packed)
    writeArchiveManifest(dir, { entries: { [name]: {
      archivedAt: new Date(NOW).toISOString(),
      day: localDayOf(new Date(at).toISOString()),
      bytes: Buffer.byteLength(text, 'utf8'),
      archivedBytes: packed.length,
      records: 2,
      rows: 2,
      tokens: { input: 200, output: 100, cacheRead: 40, cacheWrite: 0, samples: 2 },
    } } })

    const first = await loadLedgerWindow(dir, { now: NOW, windowMs: WINDOW_MS })
    assert.equal(first.diagnostics.mode, 'rebuild')
    assert.deepEqual(first.tokenTotals, { input: 200, output: 100, cacheRead: 40, cacheWrite: 0, samples: 2 })

    const second = await loadLedgerWindow(dir, { now: NOW, windowMs: WINDOW_MS })
    assert.equal(second.diagnostics.mode, 'incremental')
    assert.deepEqual(second.tokenTotals, first.tokenTotals, 'the live copy was marked consumed')
  })
})

test('a stale cross-process lock does not wedge the ledger', async () => {
  await withDir(async dir => {
    writeShard(dir, [row({ at: NOW - HOUR })])
    const lock = snapshotPathOf(dir) + '.lock'
    writeFileSync(lock, '')
    const old = new Date(Date.now() - 10 * 60_000)
    utimesSync(lock, old, old) // a process that died holding the lock
    const loaded = await loadLedgerWindow(dir, { now: NOW, windowMs: WINDOW_MS })
    assert.equal(loaded.rows.length, 1)
    assert.equal(existsSync(lock), false, 'the stale lock is reclaimed and removed')
  })
})
