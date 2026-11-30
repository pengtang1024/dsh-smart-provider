/**
 * Evidence-recency tests: outcome history and the calibrated speed SLA may only
 * use ledger rows from the last 3 days.
 *
 * Pure logic only — no Electron, no DSH runtime. Run with any Node:
 *
 *   node --test test/evidence-recency.test.mjs
 *
 * Why this suite exists: observedOutcomes aggregated the WHOLE ledger, so a
 * route whose last success was six days ago still led the paid group. These
 * tests pin the window boundary (inclusive), the conservative treatment of
 * undated rows, and that the two consumers really see only recent evidence.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { filterRecentRows, observedOutcomes, observedSpeedSla } from '../lib/ranking.js'

const DAY = 24 * 60 * 60 * 1000
const NOW = Date.parse('2026-11-30T12:00:00.000Z')
const iso = ms => new Date(ms).toISOString()

// ---------------------------------------------------------------------------
// 1. Window boundary
// ---------------------------------------------------------------------------

test('keeps rows inside the 3-day window and drops older ones (boundary inclusive)', () => {
  const rows = [
    { account_id: 'one-day', timestamp: iso(NOW - DAY) },
    { account_id: 'four-days', timestamp: iso(NOW - 4 * DAY) },
    { account_id: 'exactly-three-days', timestamp: iso(NOW - 3 * DAY) },
    // Within the 1h clock-skew bound (task-66 P2-9: rows >1h in the future are
    // dropped; a +24h row is no longer "recent").
    { account_id: 'future', timestamp: iso(NOW + 5 * 60 * 1000) },
  ]
  assert.deepEqual(
    filterRecentRows(rows, { now: NOW }).map(row => row.account_id),
    ['one-day', 'exactly-three-days', 'future'],
    'now-3d is still inside (>= cutoff); now-4d is not',
  )
  assert.deepEqual(
    filterRecentRows(rows, { now: NOW, maxAgeMs: 2 * DAY }).map(row => row.account_id),
    ['one-day', 'future'],
    'maxAgeMs is honoured, so the caller can tighten the window',
  )
  assert.deepEqual(
    filterRecentRows([
      { account_id: 'epoch-fresh', timestamp: NOW - DAY },
      { account_id: 'epoch-stale', timestamp: NOW - 4 * DAY },
    ], { now: NOW }).map(row => row.account_id),
    ['epoch-fresh'],
    'epoch-millisecond timestamps parse to the same instants as ISO strings',
  )
})

// ---------------------------------------------------------------------------
// 2. Undated rows and degenerate input
// ---------------------------------------------------------------------------

test('keeps undated or unparseable rows instead of silently losing evidence', () => {
  const rows = [
    { account_id: 'no-timestamp' },
    { account_id: 'empty-timestamp', timestamp: '' },
    { account_id: 'garbage-timestamp', timestamp: 'not-a-date' },
    { account_id: 'null-timestamp', timestamp: null },
    { account_id: 'stale', timestamp: iso(NOW - 10 * DAY) },
    { account_id: 'fresh', timestamp: iso(NOW) },
  ]
  assert.deepEqual(
    filterRecentRows(rows, { now: NOW }).map(row => row.account_id),
    ['no-timestamp', 'empty-timestamp', 'garbage-timestamp', 'null-timestamp', 'fresh'],
    'only a parseable OLD timestamp excludes a row',
  )
})

test('returns [] for empty or non-array input', () => {
  assert.deepEqual(filterRecentRows([]), [])
  for (const bad of [null, undefined, {}, 'rows', 42]) {
    assert.deepEqual(filterRecentRows(bad), [], `${JSON.stringify(bad)} is not a row array`)
  }
})

test('does not mutate the input array or its rows', () => {
  const rows = [
    { account_id: 'stale', timestamp: iso(NOW - 4 * DAY) },
    { account_id: 'fresh', timestamp: iso(NOW - DAY) },
  ]
  const snapshot = JSON.parse(JSON.stringify(rows))
  const kept = filterRecentRows(rows, { now: NOW })
  assert.notEqual(kept, rows, 'returns a new array')
  assert.deepEqual(rows, snapshot, 'input rows are untouched')
})

// ---------------------------------------------------------------------------
// 3. Consumer: observedOutcomes
// ---------------------------------------------------------------------------

test('observedOutcomes loses stale successes once the rows are filtered', () => {
  const rows = [
    { account_id: 'stale-route', failure_code: null, timestamp: iso(NOW - 4 * DAY) },
    { account_id: 'fresh-route', failure_code: null, timestamp: iso(NOW - DAY) },
  ]
  assert.deepEqual(observedOutcomes(rows), {
    'stale-route': { ok: 1, fail: 0 },
    'fresh-route': { ok: 1, fail: 0 },
  }, 'whole-ledger evidence still remembers both')

  const recent = observedOutcomes(filterRecentRows(rows, { now: NOW }))
  assert.equal(recent['stale-route'], undefined,
    'a success older than the window is no longer ordering evidence')
  assert.deepEqual(recent['fresh-route'], { ok: 1, fail: 0 })
})

// ---------------------------------------------------------------------------
// 4. Consumer: observedSpeedSla
// ---------------------------------------------------------------------------

test('observedSpeedSla calibrates from recent ttft only, not the stale tail', () => {
  // 200 fresh successes at 1000ms and 200 week-old ones at 9000ms: the
  // whole-ledger p75 lands in the stale tail, which is exactly the drift the
  // window must remove.
  const fresh = Array.from({ length: 200 }, () => ({
    account_id: 'a', ttft_ms: 1000, failure_code: null, timestamp: iso(NOW - DAY),
  }))
  const stale = Array.from({ length: 200 }, () => ({
    account_id: 'a', ttft_ms: 9000, failure_code: null, timestamp: iso(NOW - 6 * DAY),
  }))
  const rows = [...stale, ...fresh]

  assert.equal(observedSpeedSla(rows).normalMs, 9000,
    'without the window the stale ttft drags the p75 band')

  const recent = observedSpeedSla(filterRecentRows(rows, { now: NOW }))
  assert.equal(recent.fastMs, 1000)
  assert.equal(recent.normalMs, 1001, 'equal quantiles are still forced strictly increasing')
  assert.equal(recent.extremeMs, 1002)
})
