import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { localDayOf, shardNameForDay } from '../lib/ledger-shard.js'
import { archiveExpiredShards, planArchive, readArchiveManifest, archivePathOf, archivedAggregates } from '../lib/ledger-archive.js'
import { loadLedgerWindow } from '../lib/ledger-store.js'

const DAY = 86_400_000
const HOUR = 3_600_000
// Fixed mid-day instant: shard days and the evidence window are measured from it, so
// the suite is stable no matter when it runs.
const NOW = Date.parse('2026-06-15T12:00:00.000Z')

function withDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-archive-'))
  return Promise.resolve(run(dir)).finally(() => rmSync(dir, { recursive: true, force: true }))
}

function row(at, id, input_tokens = 10) {
  return {
    timestamp: new Date(at).toISOString(), request_id: id, input_tokens, output_tokens: 2,
    cache_read_tokens: 0, cache_write_tokens: 0, actual_provider: 'p', actual_model: 'm', hop_index: 0,
  }
}

/** Write a shard for `at`'s local day AND age its mtime, so `minAgeMs` sees a quiet file. */
function writeShard(dir, at, rows) {
  const name = shardNameForDay(localDayOf(at))
  writeFileSync(join(dir, name), rows.map(value => JSON.stringify(value)).join('\n') + '\n', 'utf8')
  utimesSync(join(dir, name), new Date(at), new Date(at))
  return name
}

/** Same shard, but left with a CURRENT mtime: the "still being appended to" case. */
function writeFreshShard(dir, at, rows) {
  const name = shardNameForDay(localDayOf(at))
  writeFileSync(join(dir, name), rows.map(value => JSON.stringify(value)).join('\n') + '\n', 'utf8')
  return name
}

test('L2 archive keeps window rows, evidence totals, and the gzip roundtrip', () => withDir(async dir => {
  const oldName = writeShard(dir, NOW - 10 * DAY, [row(NOW - 10 * DAY, 'old', 100), row(NOW - 10 * DAY + 1, 'old2', 200)])
  writeShard(dir, NOW - 2 * DAY, [row(NOW - 2 * DAY, 'recent', 7)])

  const before = await loadLedgerWindow(dir, { now: NOW, windowMs: 7 * DAY, maxBytes: Infinity })
  assert.equal(before.rows.length, 1, 'only the in-window shard is evidence')

  const result = archiveExpiredShards({ dir, now: NOW, floorDays: 7, minAgeMs: 0 })
  assert.equal(result.ok, true)
  assert.equal(result.filesAffected, 1)
  assert.equal(result.archived[0].name, oldName)

  const entry = readArchiveManifest(dir).entries[oldName]
  assert.ok(entry, 'the manifest records the archived shard')
  assert.equal(entry.records, 2)
  assert.equal(
    gunzipSync(readFileSync(archivePathOf(dir, oldName))).toString('utf8'),
    [row(NOW - 10 * DAY, 'old', 100), row(NOW - 10 * DAY + 1, 'old2', 200)].map(value => JSON.stringify(value)).join('\n') + '\n',
    'the gzip copy decompresses byte-for-byte to the original',
  )

  const after = await loadLedgerWindow(dir, { now: NOW, windowMs: 7 * DAY, maxBytes: Infinity })
  assert.equal(after.diagnostics.mode, 'incremental', 'an expected gap must not force a full rebuild')
  assert.deepEqual(after.rows, before.rows, 'window rows unchanged')
  assert.deepEqual(after.tokenTotals, before.tokenTotals, 'token totals unchanged')
  assert.equal(after.diagnostics.totalRows, before.diagnostics.totalRows, 'totalRows unchanged')
}) )

test('the plan skips legacy, today, recent, and in-window shards', () => withDir(dir => {
  const today = shardNameForDay(localDayOf(NOW))
  const yesterday = shardNameForDay(localDayOf(NOW - DAY))
  const expired = shardNameForDay(localDayOf(NOW - 14 * DAY))
  writeFileSync(join(dir, 'cost.jsonl'), '{"request_id":"legacy"}\n', 'utf8')
  writeFileSync(join(dir, today), '{}\n', 'utf8')
  writeShard(dir, NOW - DAY, [row(NOW - DAY, 'yesterday')])
  const inWindow = writeShard(dir, NOW - 5 * DAY, [row(NOW - 5 * DAY, 'in-window')])
  writeShard(dir, NOW - 14 * DAY, [row(NOW - 14 * DAY, 'expired')])

  const plan = planArchive({ dir, now: NOW, floorDays: 7, minAgeMs: 0 })
  assert.deepEqual(plan.eligible.map(value => value.name), [expired])
  assert.equal(plan.skipped.find(value => value.name === 'cost.jsonl').reason, 'legacy-file')
  assert.equal(plan.skipped.find(value => value.name === today).reason, 'today-or-newer')
  assert.equal(plan.skipped.find(value => value.name === inWindow).reason, 'inside-retention-floor')
}) )

test('a freshly written shard is never archived, whatever the floor says', () => withDir(dir => {
  const name = writeFreshShard(dir, NOW - 30 * DAY, [row(NOW - 30 * DAY, 'fresh')])
  const plan = planArchive({ dir, now: Date.now(), floorDays: 7, minAgeMs: 10 * 60 * 1000 })
  assert.deepEqual(plan.eligible, [])
  assert.equal(plan.skipped.find(value => value.name === name).reason, 'recently-written')
}) )

test('preview and execute agree, and an archived shard is never picked again', () => withDir(dir => {
  const name = writeShard(dir, NOW - 20 * DAY, [row(NOW - 20 * DAY, 'a')])
  const dryRun = archiveExpiredShards({ dir, now: NOW, floorDays: 7, minAgeMs: 0, dryRun: true })
  assert.equal(dryRun.dryRun, true)
  assert.deepEqual(dryRun.archived.map(value => value.name), [name])
  assert.equal(readArchiveManifest(dir).entries[name], undefined, 'a preview writes nothing')

  const real = archiveExpiredShards({ dir, now: NOW, floorDays: 7, minAgeMs: 0 })
  assert.deepEqual(real.archived.map(value => value.name), [name])

  const again = archiveExpiredShards({ dir, now: NOW, floorDays: 7, minAgeMs: 0 })
  assert.deepEqual(again.archived, [], 'an archived shard is not archived twice')
  assert.equal(planArchive({ dir, now: NOW, floorDays: 7, minAgeMs: 0 }).skipped.length, 0)
}) )

test('a missing shard the manifest does not list still forces a full rebuild', () => withDir(async dir => {
  const name = writeShard(dir, NOW - HOUR, [row(NOW - HOUR, 'lost')])
  const first = await loadLedgerWindow(dir, { now: NOW, windowMs: 7 * DAY })
  assert.equal(first.rows.length, 1)
  rmSync(join(dir, name))
  const second = await loadLedgerWindow(dir, { now: NOW, windowMs: 7 * DAY })
  assert.equal(second.diagnostics.mode, 'rebuild')
  assert.equal(second.diagnostics.reason, 'file-missing')
}) )

test('phantom manifest entries cannot inject archived totals or hide missing shards', () => withDir(async dir => {
  const name = shardNameForDay(localDayOf(NOW - 10 * DAY))
  writeFileSync(join(dir, 'archive-manifest.json'), JSON.stringify({ version: 1, entries: { [name]: { rows: 99, tokens: { input: 9000, output: 8000, cacheRead: 7000, cacheWrite: 6000, samples: 5 } } } }), 'utf8')
  assert.deepEqual(archivedAggregates(dir), { rows: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, samples: 0 } })
  const live = writeShard(dir, NOW - HOUR, [row(NOW - HOUR, 'live')])
  const first = await loadLedgerWindow(dir, { now: NOW, windowMs: 7 * DAY })
  assert.equal(first.rows.length, 1)
  rmSync(join(dir, live))
  const rebuilt = await loadLedgerWindow(dir, { now: NOW, windowMs: 7 * DAY })
  assert.equal(rebuilt.diagnostics.mode, 'rebuild')
  assert.equal(rebuilt.diagnostics.reason, 'file-missing')
  assert.equal(rebuilt.diagnostics.totalRows, 0)
}) )

test('manifest totals must match the archived gzip contents', () => withDir(async dir => {
  const name = writeShard(dir, NOW - 10 * DAY, [row(NOW - 10 * DAY, 'archived', 100)])
  const result = archiveExpiredShards({ dir, now: NOW, floorDays: 7, minAgeMs: 0 })
  assert.equal(result.ok, true)
  const manifest = readArchiveManifest(dir)
  manifest.entries[name].tokens.input = 9999
  writeFileSync(join(dir, 'archive-manifest.json'), JSON.stringify(manifest), 'utf8')
  assert.deepEqual(archivedAggregates(dir), { rows: 0, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, samples: 0 } })
}) )
