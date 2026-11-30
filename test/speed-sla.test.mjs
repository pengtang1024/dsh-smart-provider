/**
 * Speed-SLA tests: configurable bands + ledger-calibrated ttft quantiles.
 *
 * Pure logic only — no Electron, no DSH runtime. Run with any Node:
 *
 *   node --test test/speed-sla.test.mjs
 *
 * Contract under test:
 *  1. the default SLA reproduces the historical hard-coded bands byte-for-byte;
 *  2. a custom SLA replaces the ttft bands (and the tps-only bands);
 *  3. observedSpeedSla calibrates p40/p75/p95 from real success rows only;
 *  4. normalizeSpeedSla merges partial overrides and rejects bad values;
 *  5. normalizeRankingConfig prefers an explicit user SLA over the evidence;
 *  6. with no SLA evidence the scoring/comparator paths are unchanged, and a
 *     calibrated SLA really reaches the live comparator (not just the panel).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_SPEED_SLA, normalizeSpeedSla, hasSlaValues, observedSpeedSla, measuredSpeedScore,
  normalizeRankingConfig, scoreAccounts, rankAccountsForHop, explainScore,
} from '../lib/ranking.js'

// ---------------------------------------------------------------------------
// 1. Default SLA = historical bands
// ---------------------------------------------------------------------------

test('default SLA keeps the historical bands byte-identical', () => {
  assert.ok(Object.isFrozen(DEFAULT_SPEED_SLA), 'the default SLA is a frozen constant')
  assert.deepEqual({ ...DEFAULT_SPEED_SLA }, {
    fastMs: 800, normalMs: 2500, extremeMs: 8000, fastTps: 40, normalTps: 12,
  })
  assert.equal(measuredSpeedScore({ ttftMs: 800 }), 1, 'fast boundary inclusive')
  assert.equal(measuredSpeedScore({ ttftMs: 2500 }), 0.6, 'normal boundary inclusive')
  assert.equal(measuredSpeedScore({ ttftMs: 8000 }), 0.2, 'extreme boundary is slow')
  assert.equal(measuredSpeedScore({ ttftMs: 4000, tokensPerSecond: 50 }), 0.6,
    '2.5s..8s with fast tps is at most normal, never fast')
  assert.equal(measuredSpeedScore({ tokensPerSecond: 40 }), 1, 'tps-only fast band')
  assert.equal(measuredSpeedScore({ tokensPerSecond: 12 }), 0.6, 'tps-only normal band')
  assert.equal(measuredSpeedScore({ tokensPerSecond: 11 }), 0.2, 'tps-only slow band')
  assert.equal(measuredSpeedScore({}), null, 'no usable measurement')
  assert.equal(measuredSpeedScore(null), null)
})

// ---------------------------------------------------------------------------
// 2. Custom SLA
// ---------------------------------------------------------------------------

test('custom SLA replaces the ttft bands without touching the tps-only path', () => {
  const wide = normalizeSpeedSla({ fastMs: 5000, normalMs: 7000, extremeMs: 10000 })
  assert.equal(measuredSpeedScore({ ttftMs: 4500 }, wide), 1, '4500ms is fast under fastMs=5000')
  assert.equal(measuredSpeedScore({ ttftMs: 6000 }, wide), 0.6, '6000ms is normal under normalMs=7000')
  assert.equal(measuredSpeedScore({ ttftMs: 9000, tokensPerSecond: 50 }, wide), 0.6,
    'normalMs..extremeMs with fast tps stays normal')
  assert.equal(measuredSpeedScore({ ttftMs: 12000 }, wide), 0.2, 'beyond extremeMs is slow')

  const tps = normalizeSpeedSla({ fastTps: 60, normalTps: 20 })
  assert.equal(measuredSpeedScore({ tokensPerSecond: 60 }, tps), 1)
  assert.equal(measuredSpeedScore({ tokensPerSecond: 59 }, tps), 0.6)
  assert.equal(measuredSpeedScore({ tokensPerSecond: 20 }, tps), 0.6)
  assert.equal(measuredSpeedScore({ tokensPerSecond: 19 }, tps), 0.2)
})

test('measuredSpeedScore merges partial/empty SLA objects at the use site', () => {
  // P2-2: an empty object used to make every threshold comparison false and
  // score 0.2; it must mean "default bands" instead.
  assert.equal(measuredSpeedScore({ ttftMs: 300 }, {}), 1, 'empty object -> default fast band')
  assert.equal(measuredSpeedScore({ ttftMs: 8000 }, {}), 0.2, 'empty object -> default slow band')
  assert.equal(measuredSpeedScore({ tokensPerSecond: 40 }, {}), 1, 'tps-only uses default fastTps')
  assert.equal(measuredSpeedScore({ ttftMs: 300 }, { fastMs: 5000, normalMs: 7000, extremeMs: 10000 }), 1,
    'a valid partial object is merged onto the defaults')
  assert.equal(measuredSpeedScore({ ttftMs: 6000 }, { fastMs: 5000, normalMs: 7000, extremeMs: 10000 }), 0.6)
  assert.equal(measuredSpeedScore({ ttftMs: 300 }, { fastMs: 3000 }), 1,
    'an unusable object (3000 >= default normalMs) falls back to the default bands')
})

// ---------------------------------------------------------------------------
// 3. observedSpeedSla
// ---------------------------------------------------------------------------

test('observedSpeedSla calibrates p40/p75/p95 and lifts the default bands', () => {
  // 1000 samples, ttft 1000..9991 (step 9). Nearest-rank percentiles land on
  // indexes 399 / 749 / 949, so the expected values are exact.
  const rows = Array.from({ length: 1000 }, (_, i) => ({ failure_code: null, ttft_ms: 1000 + i * 9 }))
  const sla = observedSpeedSla(rows)
  assert.deepEqual(sla, {
    fastMs: 1000 + 399 * 9,
    normalMs: 1000 + 749 * 9,
    extremeMs: 1000 + 949 * 9,
    fastTps: DEFAULT_SPEED_SLA.fastTps,
    normalTps: DEFAULT_SPEED_SLA.normalTps,
  }, 'p40/p75/p95 with tps thresholds kept at the defaults')
  assert.ok(sla.fastMs < sla.normalMs && sla.normalMs < sla.extremeMs, 'bands are strictly increasing')
  // The calibration is the point: 4500ms used to be slow and is now fast.
  assert.equal(measuredSpeedScore({ ttftMs: 4500 }), 0.2)
  assert.equal(measuredSpeedScore({ ttftMs: 4500 }, sla), 1)
})

test('observedSpeedSla needs enough samples and ignores non-evidence rows', () => {
  assert.equal(observedSpeedSla(Array.from({ length: 199 }, (_, i) => ({
    failure_code: null, ttft_ms: i + 1,
  }))), null, 'below minSamples -> no evidence')
  assert.equal(observedSpeedSla([]), null)
  assert.equal(observedSpeedSla(null), null)
  assert.equal(observedSpeedSla('rows'), null)

  // 250 successes (1..250) + one extra success (300); the 500 failures carry a
  // huge ttft that must never enter the quantiles.
  const rows = []
  for (let i = 1; i <= 250; i++) rows.push({ failure_code: null, ttft_ms: i })
  for (let i = 0; i < 500; i++) rows.push({ failure_code: 'SERVER', ttft_ms: 999999 })
  rows.push({ failure_code: null, ttft_ms: null })
  rows.push({ failure_code: null, ttft_ms: 0 })
  rows.push({ failure_code: null, ttft_ms: -5 })
  rows.push({ failure_code: '', ttft_ms: 300 }) // '' is a success code
  const sla = observedSpeedSla(rows)
  assert.ok(sla.fastMs <= 120, 'failure rows never skew the quantiles')
  assert.ok(sla.normalMs <= 200 && sla.extremeMs <= 250)
  assert.equal(observedSpeedSla(rows, { minSamples: 300 }), null,
    '251 usable successes are below an explicit 300-sample gate')
})

test('observedSpeedSla forces strictly increasing bands when quantiles tie', () => {
  const rows = Array.from({ length: 200 }, () => ({ failure_code: null, ttft_ms: 5000 }))
  const sla = observedSpeedSla(rows)
  assert.deepEqual([sla.fastMs, sla.normalMs, sla.extremeMs], [5000, 5001, 5002])
})

test('observedSpeedSla window > 0 keeps only the last N rows (0 = whole ledger)', () => {
  // First 200 rows are fast, the last 200 are slow: a 200-row window must see
  // only the slow tail, while the default whole-ledger calibration is mixed.
  const rows = Array.from({ length: 400 }, (_, i) => ({
    failure_code: null, ttft_ms: i < 200 ? 100 : 5000,
  }))
  const all = observedSpeedSla(rows)
  assert.ok(all.fastMs < 1000, 'whole-ledger p40 is dominated by the early fast rows')

  const recent = observedSpeedSla(rows, { window: 200 })
  assert.deepEqual([recent.fastMs, recent.normalMs, recent.extremeMs], [5000, 5001, 5002],
    'window keeps only the last 200 rows; tied quantiles are forced increasing')

  assert.equal(observedSpeedSla(rows, { window: 100 }), null,
    'a window below minSamples yields no evidence')
  assert.deepEqual(observedSpeedSla(rows, { window: -5 }), all,
    'a non-positive window means the whole ledger (same as observedSpeed)')
})

// ---------------------------------------------------------------------------
// 4. normalizeSpeedSla
// ---------------------------------------------------------------------------

test('normalizeSpeedSla merges partial overrides and rejects invalid values', () => {
  assert.deepEqual(normalizeSpeedSla({ fastMs: 500, normalMs: 1000 }), {
    fastMs: 500, normalMs: 1000, extremeMs: 8000, fastTps: 40, normalTps: 12,
  }, 'missing fields fall back to the defaults')
  assert.deepEqual(normalizeSpeedSla({ fastTps: 60 }), {
    fastMs: 800, normalMs: 2500, extremeMs: 8000, fastTps: 60, normalTps: 12,
  })

  for (const invalid of [undefined, null, [], 'fast', 42]) {
    assert.equal(normalizeSpeedSla(invalid), undefined, `non-object ${String(invalid)}`)
  }
  assert.equal(normalizeSpeedSla({}), undefined, 'an object with no usable field is not configured')
  assert.equal(normalizeSpeedSla({ fastMs: -1 }), undefined, 'negative threshold')
  assert.equal(normalizeSpeedSla({ normalMs: NaN }), undefined, 'non-finite threshold')
  assert.equal(normalizeSpeedSla({ extremeMs: '8000' }), undefined, 'string threshold')
  assert.equal(normalizeSpeedSla({ fastMs: 3000 }), undefined, 'fastMs >= default normalMs')
  assert.equal(normalizeSpeedSla({ fastMs: 800, normalMs: 800 }), undefined, 'bands must be strict')
  assert.equal(normalizeSpeedSla({ fastTps: 10 }), undefined, 'fastTps <= default normalTps')
  assert.equal(normalizeSpeedSla({ normalTps: 0 }), undefined, 'normalTps must be positive')
})

test('hasSlaValues is the shared "has a usable field" predicate', () => {
  // Exported so index.js does not keep a second copy of the field list.
  assert.equal(hasSlaValues({ fastMs: 3000 }), true, 'band ordering is not this predicate’s job')
  assert.equal(hasSlaValues({ fastTps: 60 }), true)
  assert.equal(hasSlaValues({}), false)
  assert.equal(hasSlaValues({ fastMs: -1 }), false)
  assert.equal(hasSlaValues({ fastMs: '5000' }), false)
  assert.equal(hasSlaValues(null), false)
  assert.equal(hasSlaValues([]), false)
})

// ---------------------------------------------------------------------------
// 5. normalizeRankingConfig: user > evidence > absent
// ---------------------------------------------------------------------------

test('normalizeRankingConfig prefers a user SLA over evidence and omits the key without either', () => {
  const user = { fastMs: 5000, normalMs: 7000, extremeMs: 10000 }
  const evidence = { fastMs: 4500, normalMs: 6800, extremeMs: 12000, fastTps: 40, normalTps: 12 }

  const both = normalizeRankingConfig({ enabled: true, speedSla: user, speedSlaEvidence: evidence })
  assert.deepEqual(both.speedSla, {
    fastMs: 5000, normalMs: 7000, extremeMs: 10000, fastTps: 40, normalTps: 12,
  }, 'explicit user SLA wins over the ledger calibration')

  const evidenceOnly = normalizeRankingConfig({ enabled: true, speedSlaEvidence: evidence })
  assert.deepEqual(evidenceOnly.speedSla, evidence)

  assert.equal('speedSla' in normalizeRankingConfig({ enabled: true }), false,
    'no evidence keeps the key absent (byte-identical path)')
  assert.equal('speedSla' in normalizeRankingConfig(undefined), false)
  assert.equal('speedSla' in normalizeRankingConfig({ enabled: true, speedSla: {}, speedSlaEvidence: {} }), false,
    'empty objects carry no information')
  assert.equal('speedSla' in normalizeRankingConfig({ enabled: true, speedSlaEvidence: 'nope' }), false)

  // Invalid user SLA falls through to valid evidence; invalid evidence is dropped.
  const invalidUser = normalizeRankingConfig({ enabled: true, speedSla: { fastMs: -1 }, speedSlaEvidence: evidence })
  assert.deepEqual(invalidUser.speedSla, evidence)
  assert.equal('speedSla' in normalizeRankingConfig({ enabled: true, speedSlaEvidence: { fastMs: 3000 } }), false)
})

// ---------------------------------------------------------------------------
// 6. Scoring / comparator wiring
// ---------------------------------------------------------------------------

test('no SLA evidence keeps scoreAccounts and explainScore on the historical bands', () => {
  const a = { id: 'a', provider: 'p' }
  const b = { id: 'b', provider: 'p' }
  const evidence = { a: { ttftMs: 800 }, b: { ttftMs: 4000 } }
  const cfg = normalizeRankingConfig({
    enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 },
  })

  const entries = scoreAccounts([a, b], 'm', cfg, { usage: {}, speedEvidence: evidence })
  assert.deepEqual(entries.map(entry => entry.factors.speed), [1, 0.2],
    'default bands: 800ms fast, 4000ms slow')

  const explained = explainScore(a, 'm', cfg, { usage: {}, speedEvidence: evidence })
  assert.ok(explained.why.includes('实测速率 fast（ttft 800ms）'),
    'the explanation keeps the historical fast/normal/slow + ttft format')
})

test('a calibrated/user SLA reaches the live comparator, not just the explanation', () => {
  const slow = { id: 'a', provider: 'p' } // 6000ms -> default slow
  const fast = { id: 'z', provider: 'p' } // 4000ms -> also default slow
  const evidence = { a: { ttftMs: 6000 }, z: { ttftMs: 4000 } }
  const base = {
    enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 },
  }

  // Default bands tie both at 0.2 -> deterministic id tiebreak puts 'a' first.
  const defaultCfg = normalizeRankingConfig(base)
  assert.deepEqual(
    rankAccountsForHop([slow, fast], [slow, fast], 'm', { provider: 'p' }, defaultCfg, {
      usage: {}, speedEvidence: evidence,
    }).map(account => account.id),
    ['a', 'z'],
    'default bands tie at slow',
  )

  // A calibrated fastMs=5000 makes 4000ms fast and 6000ms normal, so the live
  // comparator must now put 'z' first.
  const calibrated = normalizeRankingConfig({ ...base, speedSla: { fastMs: 5000, normalMs: 7000, extremeMs: 10000 } })
  assert.deepEqual(
    rankAccountsForHop([slow, fast], [slow, fast], 'm', { provider: 'p' }, calibrated, {
      usage: {}, speedEvidence: evidence,
    }).map(account => account.id),
    ['z', 'a'],
    'the SLA actually changes routing, not only the panel text',
  )
  assert.deepEqual(
    scoreAccounts([slow, fast], 'm', calibrated, { usage: {}, speedEvidence: evidence })
      .map(entry => entry.factors.speed),
    [0.6, 1],
    'scoreAccounts uses the same effective SLA',
  )
  const explained = explainScore(fast, 'm', calibrated, { usage: {}, speedEvidence: evidence })
  assert.ok(explained.why.includes('实测速率 fast（ttft 4000ms）'),
    'the explanation reflects the calibrated band with the unchanged format')
})
