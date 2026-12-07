/**
 * Forward-looking scoring-accuracy panel + metrics.
 *
 * Focus: evidence never sees a future row, labels carry only realized facts
 * (ABORTED excluded, warm-cache TTFT never counted as cold, cost is
 * success-only), and the decision oracle is NOT degenerate — it is the best
 * LABELLED candidate in the bucket, not "the one hop the request happened to
 * reach".
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildAccuracyPanel, quantile, blended } from '../lib/accuracy-panel.js'
import {
  spearman, brier, mae, calibration, aggregateScore, costRangeOf,
  decideBucket, decisionQuality, pairedQuality, reliabilityQuality, defaultWeights,
} from '../lib/accuracy-metrics.js'
import { scoreHop, resolveHopWeights } from '../lib/hop-scoring.js'

const MIN = 60_000
const HOUR = 3_600_000
const T0 = Date.parse('2026-12-01T00:00:00.000Z')

function row(provider, model, at, extra = {}) {
  return {
    timestamp: new Date(at).toISOString(),
    actual_provider: provider,
    actual_model: model,
    failure_code: null,
    failure_message: null,
    price_known: true,
    estimated_cost_usd: 0.001,
    input_tokens: 100,
    output_tokens: 50,
    cache_read_tokens: 0,
    ttft_ms: 500,
    tokens_per_second: 30,
    ...extra,
  }
}

/** Minimal but complete hop evidence, shaped like buildHopEvidence's output. */
function evidence(ttft, successRate = 0.99, extra = {}) {
  return {
    ok: 50, fail: 1, successRate, effectiveSamples: 50,
    latency: { p50: ttft, p90: ttft * 1.2, samples: 50 },
    latencyCold: { p50: ttft, p90: ttft * 1.2, samples: 50 },
    outputSpeed: { p50: 30, p90: 40, samples: 50 },
    cacheHitRatio: 0.2, cacheSamples: 50,
    costUsd: 0, costKnown: true, knownCostSamples: 50, unknownCostSamples: 0,
    failures: { limitWeight: 0, invalidWeight: 0, otherFailWeight: 1 },
    trend: { recentOk: 0, recentTotal: 0, priorOk: 0, priorTotal: 0 },
    rateLimit: null, quotaPace: null, lastSeen: T0,
    ...extra,
  }
}

/** One decision bucket: candidates carry the evidence the scorer reads. */
function decision(hops, at = T0) {
  return {
    start: at,
    hops: hops.map(([hopKey, successRate, ttft, fail = false]) => ({
      hopKey,
      gated: false,
      ev: evidence(ttft, successRate),
      label: { total: 1, ok: fail ? 0 : 1, fail: fail ? 1 : 0, successRate: fail ? 0 : 1, coldTtft: ttft },
    })),
  }
}

test('panel: evidence only sees rows before the bucket; labels only rows after', () => {
  const rows = [
    row('p', 'm', T0 + 30 * MIN), // evidence for bucket T0+1h
    row('p', 'm', T0 + 70 * MIN, { failure_code: 'SERVER' }), // label only
  ]
  const panel = buildAccuracyPanel(rows, {
    bucketMs: HOUR, labelMs: 2 * HOUR, minEvidenceSamples: 0.5, now: T0 + 3 * HOUR,
  })
  assert.equal(panel.length, 1, 'the T0 bucket has no prefix and is skipped')
  assert.equal(panel[0].start, T0 + HOUR)
  const hop = panel[0].hops[0]
  assert.equal(hop.hopKey, 'hop:p/m')
  assert.equal(hop.ev.ok, 1, 'only the pre-bucket row is evidence')
  assert.equal(hop.ev.fail, 0, 'the future failure must not leak into evidence')
  assert.equal(hop.label.total, 1)
  assert.equal(hop.label.fail, 1)
  assert.equal(hop.label.successRate, 0)
})

test('panel: labels exclude ABORTED, ignore warm TTFT, keep cost success-only', () => {
  const rows = [
    row('p', 'm', T0 + 30 * MIN), // evidence
    row('p', 'm', T0 + 70 * MIN, { ttft_ms: 100, estimated_cost_usd: 0.001 }),
    row('p', 'm', T0 + 80 * MIN, {
      ttft_ms: 9000, input_tokens: 10, cache_read_tokens: 90, estimated_cost_usd: 0.003,
    }),
    row('p', 'm', T0 + 90 * MIN, { failure_code: 'ABORTED', estimated_cost_usd: 9 }),
    row('p', 'm', T0 + 100 * MIN, { failure_code: 'SERVER', estimated_cost_usd: 9 }),
  ]
  const panel = buildAccuracyPanel(rows, {
    bucketMs: HOUR, labelMs: 2 * HOUR, minEvidenceSamples: 0.5, now: T0 + 3 * HOUR,
  })
  const label = panel[0].hops[0].label
  assert.equal(label.total, 3, '2 successes + 1 failure; ABORTED is not evidence')
  assert.equal(label.ok, 2)
  assert.equal(label.fail, 1)
  assert.equal(label.coldTtftSamples, 1, 'the 90%-cached row is warm and must not set cold TTFT')
  assert.equal(label.coldTtft, 100)
  assert.ok(Math.abs(label.costUsd - 0.002) < 1e-12, 'cost mean over successes only')
})

test('panel: minEvidenceSamples filters sparse hops instead of guessing', () => {
  const rows = [row('p', 'm', T0 + 30 * MIN), row('p', 'm', T0 + 70 * MIN)]
  const panel = buildAccuracyPanel(rows, {
    bucketMs: HOUR, labelMs: 2 * HOUR, minEvidenceSamples: 5, now: T0 + 3 * HOUR,
  })
  assert.equal(panel.length, 0)
})

test('defaultWeights forwards per-dimension overrides instead of ignoring them', () => {
  const base = defaultWeights('balanced')
  const pruned = defaultWeights('balanced', { freshness: 0 })
  assert.ok(base.freshness > 0)
  assert.equal(pruned.freshness, 0, 'the override must reach the vector')
  const sum = Object.values(pruned).reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(sum - 1) < 1e-12, 'the vector is renormalized')
})

test('pairedQuality pairs buckets, counts wins/losses and runs an exact sign test', () => {
  const panel = [
    decision([['hop:a/bad', 0.2, 5000, true], ['hop:b/good', 0.9, 800]]),
    decision([['hop:a/bad', 0.2, 5000, true], ['hop:b/good', 0.9, 800]], T0 + MIN),
    decision([['hop:b/good', 0.9, 800], ['hop:a/bad', 0.2, 5000, true]], T0 + 2 * MIN),
    decision([['hop:b/good', 0.5, 800], ['hop:a/bad', 0.9, 5000, true]], T0 + 3 * MIN),
  ]
  // Challenger ranks by the only evidenced dimension; baseline zeroes it, so
  // every candidate ties and the first one is kept.
  const challenger = { weights: { reliability: 0.4 }, kind: 'hardFail' }
  const baseline = { weights: { reliability: 0 }, kind: 'linear' }
  const paired = pairedQuality(panel, challenger, baseline, {
    labelledOnly: true, failurePenaltyMs: 5000,
  })
  assert.equal(paired.buckets, 4)
  assert.equal(paired.wins, 2, 'score order beats arbitrary order twice')
  assert.equal(paired.losses, 1, 'once the top score is the slow hop')
  assert.equal(paired.ties, 1)
  assert.equal(paired.meanDeltaMs, 1050)
  assert.equal(paired.signTestP, 1, '2 wins / 1 loss is not surprising')
})

test('decideBucket forwards variant ctx to the scorer (latencyRef is not a no-op)', () => {
  const bucket = decision([['hop:a/one', 0.9, 1000]])
  const variant = ref => ({ weights: defaultWeights(), kind: 'hardFail', ctx: { latencyRefMs: ref } })
  const near = decideBucket(bucket, variant(100))
  const far = decideBucket(bucket, variant(100_000))
  assert.ok(Number.isFinite(near.score) && Number.isFinite(far.score))
  assert.ok(far.score > near.score, 'a larger latency reference makes the same TTFT look better')
})

test('panel: success-rate prior overrides reach the evidence (calibration A/B hook)', () => {
  // One failure and no success before the T0+1h bucket: base rate = 0.9*4/(1+4)
  // = 0.72. The second row only exists so that bucket has a non-empty prefix.
  const rows = [
    row('p', 'm', T0 + 30 * MIN, { failure_code: 'SERVER' }),
    row('p', 'm', T0 + 70 * MIN),
  ]
  const opts = { bucketMs: HOUR, labelMs: 2 * HOUR, minEvidenceSamples: 0, now: T0 + 3 * HOUR }
  const base = buildAccuracyPanel(rows, opts)
  const tight = buildAccuracyPanel(rows, { ...opts, priorSuccess: 0.5, priorWeight: 8 })
  // The failure row's weight is decayed (not exactly 1), so derive the
  // denominator from the panel instead of hardcoding it.
  const w = base[0].hops[0].ev.effectiveSamples
  assert.ok(Math.abs(base[0].hops[0].ev.successRate - (0.9 * 4) / (w + 4)) < 1e-12)
  assert.ok(Math.abs(tight[0].hops[0].ev.successRate - (0.5 * 8) / (w + 8)) < 1e-12)
  assert.ok(tight[0].hops[0].ev.successRate < base[0].hops[0].ev.successRate)
})

test('metrics: quantile, blended, spearman, brier, mae, calibration', () => {
  assert.equal(quantile([4, 1, 3, 2], 0.5), 2)
  assert.equal(blended(100, 200), 140)
  assert.equal(blended(undefined, 200), 200)
  assert.equal(blended(undefined, undefined), undefined)

  assert.ok(Math.abs(spearman([1, 2, 3, 4], [10, 20, 30, 40]) - 1) < 1e-12)
  assert.ok(Math.abs(spearman([1, 2, 3, 4], [40, 30, 20, 10]) + 1) < 1e-12)
  assert.equal(spearman([1, 1, 1], [1, 2, 3]), null, 'constant side has no rank correlation')

  assert.equal(brier([[1, 1], [0, 0]]), 0)
  assert.equal(brier([[0.5, 0], [0.5, 1]]), 0.25)
  assert.equal(mae([[10, 20], [30, 30]]), 5)
  const bins = calibration([[0.05, 0], [0.95, 1]], 5)
  assert.equal(bins[0].count, 1)
  assert.equal(bins[0].predicted, 0.05)
  assert.equal(bins[4].realized, 1)
  assert.equal(bins[2].count, 0)
})

test('metrics: aggregateScore reproduces scoreHop for linear and hardFail', () => {
  const weights = resolveHopWeights('balanced', {})
  const ev = evidence(700)
  const evidenceMap = { 'hop:p/m': ev }
  const ctx = { now: T0, costRange: { lo: 0, hi: 0, any: false } }
  const result = scoreHop('hop:p/m', evidenceMap, { strategy: 'balanced' }, ctx)
  const dims = Object.entries(result.dimensions).map(([id, d]) => ({
    id, value: d.value, confidence: d.confidence,
  }))
  assert.ok(Math.abs(aggregateScore(dims, weights, 'linear') - result.aggregate.linear) < 1e-12)
  assert.ok(Math.abs(aggregateScore(dims, weights, 'hardFail', 0.6) - result.score) < 1e-12)
})

test('decision: non-degenerate oracle picks the best labelled hop, not the only success', () => {
  const fast = { hopKey: 'hop:fast/m', ev: evidence(500), label: {
    total: 10, ok: 10, fail: 0, successRate: 1, coldTtft: 500, coldTtftSamples: 10,
  } }
  const slow = { hopKey: 'hop:slow/m', ev: evidence(5000), label: {
    total: 10, ok: 10, fail: 0, successRate: 1, coldTtft: 5000, coldTtftSamples: 10,
  } }
  const variant = { weights: resolveHopWeights('balanced', {}), kind: 'hardFail', worstShare: 0.6 }
  const panel = [{ start: T0, hops: [slow, fast] }]
  const result = decideBucket(panel[0], variant)
  assert.equal(result.chosen, 'hop:fast/m')
  assert.equal(result.candidates, 2, 'two relevant hops, unlike the old single-success oracle')
  assert.equal(result.hit, true)
  assert.equal(result.regret, 0)
  assert.equal(decisionQuality(panel, variant).top1HitRate, 1)
  assert.equal(decisionQuality(panel, variant).randomBaseline, 0.5)
})

test('decision: a hop with bad realized labels is counted as a failure, not hidden', () => {
  const looksFast = { hopKey: 'hop:fast/m', ev: evidence(500), label: {
    total: 10, ok: 0, fail: 10, successRate: 0, coldTtft: undefined, coldTtftSamples: 0,
  } }
  const looksSlow = { hopKey: 'hop:slow/m', ev: evidence(5000), label: {
    total: 10, ok: 10, fail: 0, successRate: 1, coldTtft: 5000, coldTtftSamples: 10,
  } }
  const variant = { weights: resolveHopWeights('balanced', {}), kind: 'hardFail', worstShare: 0.6 }
  const result = decideBucket({ start: T0, hops: [looksFast, looksSlow] }, variant)
  assert.equal(result.chosen, 'hop:fast/m')
  assert.equal(result.failed, true)
  assert.equal(result.oracle, 5000)
  assert.equal(result.regret, 25_000, 'failure penalty 30s minus the realistic best')
})

test('metrics: reliabilityQuality pairs predicted successRate with realized rate', () => {
  const panel = [{ start: T0, hops: [
    { hopKey: 'hop:a/m', ev: evidence(500, 0.99), label: {
      total: 10, ok: 10, fail: 0, successRate: 1, coldTtft: 500, coldTtftSamples: 10,
    } },
    { hopKey: 'hop:b/m', ev: evidence(500, 0.2), label: {
      total: 10, ok: 2, fail: 8, successRate: 0.2, coldTtft: 500, coldTtftSamples: 2,
    } },
    { hopKey: 'hop:c/m', ev: evidence(500, 0.6), label: {
      total: 10, ok: 6, fail: 4, successRate: 0.6, coldTtft: 500, coldTtftSamples: 6,
    } },
    { hopKey: 'hop:d/m', ev: evidence(500, 0.9), label: null },
  ] }]
  const result = reliabilityQuality(panel)
  assert.equal(result.samples, 3, 'unlabelled hop-hours stay out of the metric')
  assert.ok(Math.abs(result.brier) < 2e-3)
  assert.equal(result.spearman, 1)
})

test('metrics: costRangeOf normalizes within the bucket, never across buckets', () => {
  const bucket = { start: T0, hops: [
    { ev: { costKnown: true, costUsd: 0 } },
    { ev: { costKnown: true, costUsd: 0.01 } },
    { ev: { costKnown: false, costUsd: null } },
  ] }
  assert.deepEqual(costRangeOf(bucket), { lo: 0, hi: 0.01, any: true })
  assert.deepEqual(costRangeOf({ hops: [{ ev: { costKnown: false } }] }),
    { lo: 0, hi: 0, any: false })
})

test('aggregateScore: topHalf worst ignores a low-weight dimension', () => {
  const weights = { high: 0.5, other: 0.48, low: 0.02 }
  const dims = [
    { id: 'high', value: 0.8, confidence: 1 },
    { id: 'other', value: 0.8, confidence: 1 },
    { id: 'low', value: 0.01, confidence: 1 },
  ]
  const all = aggregateScore(dims, weights, 'hardFail', 0.6, 'all')
  const top = aggregateScore(dims, weights, 'hardFail', 0.6, 'topHalf')
  assert.ok(top > all, 'the 2% dimension can only drag the all-mode worst term')
  // linear = .5*.8 + .48*.8 + .02*.01 = .7842; worst(topHalf) = .8
  assert.ok(Math.abs(top - (0.4 * 0.7842 + 0.6 * 0.8)) < 1e-9,
    'topHalf only sees the weight-covering half')
})
