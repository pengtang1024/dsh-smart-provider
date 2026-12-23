/**
 * Provider/model (hop) evidence + extensible scoring registry.
 *
 * Focus: TTFT and output speed are INDEPENDENT dimensions, cache hit is scored
 * separately from cost, unknown cost is neutral (never free), time decay works,
 * and the registry covers every weight key without touching the pipeline.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildHopEvidence, normalizeHopEvidence } from '../lib/hop-evidence.js'
import {
  HOP_DIMENSIONS, resolveHopWeights, scoreHop, rankHopGroups, rankHopList,
  hopDeadReason,
} from '../lib/hop-scoring.js'
import { AccountPool } from '../lib/account-pool.js'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-05T00:00:00.000Z')

function row(provider, model, extra = {}) {
  return {
    timestamp: new Date(NOW).toISOString(),
    actual_provider: provider,
    actual_model: model,
    failure_code: null,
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

test('buildHopEvidence: TTFT p50/p90, output tps p50/p90, cache share, known cost', () => {
  const rows = [
    row('p', 'm', { ttft_ms: 100, tokens_per_second: 10, cache_read_tokens: 0 }),
    row('p', 'm', { ttft_ms: 200, tokens_per_second: 20, cache_read_tokens: 50 }),
    row('p', 'm', { ttft_ms: 300, tokens_per_second: 30, cache_read_tokens: 100 }),
    row('p', 'm', { ttft_ms: 900, tokens_per_second: 40, cache_read_tokens: 0, estimated_cost_usd: 0.003 }),
  ]
  const ev = buildHopEvidence(rows, { now: NOW })['hop:p/m']
  assert.equal(ev.ok, 4)
  assert.equal(ev.latency.p50, 200)
  assert.equal(ev.latency.p90, 900)
  assert.equal(ev.outputSpeed.p50, 20)
  assert.equal(ev.outputSpeed.p90, 40)
  // 150 cached / (4*100 + 150) prompt tokens
  assert.ok(Math.abs(ev.cacheHitRatio - 150 / 550) < 1e-9)
  assert.equal(ev.costKnown, true)
  assert.ok(Math.abs(ev.costUsd - 0.0015) < 1e-12)
})

test('buildHopEvidence: unknown price stays unknown (never 0) and failed rows are not speed evidence', () => {
  const rows = [
    row('p', 'unknown', { price_known: false, estimated_cost_usd: null, ttft_ms: 999, tokens_per_second: 1 }),
    row('p', 'unknown', { price_known: false, estimated_cost_usd: null, failure_code: 'SERVER' }),
  ]
  const ev = buildHopEvidence(rows, { now: NOW })['hop:p/unknown']
  assert.equal(ev.costKnown, false)
  assert.equal(ev.costUsd, null)
  assert.equal(ev.ok, 1)
  assert.equal(ev.fail, 1)
  assert.equal(ev.latency.samples, 1, 'the failed row is not latency evidence')
})

test('buildHopEvidence: price_known with a null cost stays unknown, never $0', () => {
  // Number(null) is 0: without an explicit guard this row became the cheapest
  // possible hop (costUsd 0, costKnown true) instead of unknown.
  const rows = [row('p', 'null-cost', { price_known: true, estimated_cost_usd: null })]
  const ev = buildHopEvidence(rows, { now: NOW })['hop:p/null-cost']
  assert.equal(ev.costKnown, false)
  assert.equal(ev.costUsd, null)
  assert.equal(ev.knownCostSamples, 0)
})

test('buildHopEvidence: an undated row proves an outcome, never recency', () => {
  // Undated rows are kept on purpose, but "no timestamp" cannot mean "now":
  // it used to feed lastSeen, the rate-limit recovery and the recent trend.
  const ev = buildHopEvidence([
    { actual_provider: 'p', actual_model: 'undated', failure_code: null, input_tokens: 10, output_tokens: 5 },
  ], { now: NOW })['hop:p/undated']
  assert.equal(ev.ok, 1, 'the outcome is still counted')
  assert.equal(ev.lastSeen, null)
  assert.equal(ev.trend.recentTotal, 0)
  assert.equal(ev.trend.priorTotal, 0)
  assert.equal(ev.rateLimit, null)
})

test('buildHopEvidence: time decay makes an old record weigh less', () => {
  const fresh = buildHopEvidence([
    row('p', 'm', { timestamp: new Date(NOW).toISOString() }),
    row('p', 'm', { timestamp: new Date(NOW - 6 * DAY).toISOString() }),
  ], { now: NOW })['hop:p/m']
  const old = buildHopEvidence([
    row('p', 'm', { timestamp: new Date(NOW - 6 * DAY).toISOString() }),
  ], { now: NOW })['hop:p/m']
  assert.ok(fresh.effectiveSamples > old.effectiveSamples)
  // Beyond the window the row is ignored entirely.
  const outside = buildHopEvidence([
    row('p', 'm', { timestamp: new Date(NOW - 10 * DAY).toISOString() }),
  ], { now: NOW, windowMs: 7 * DAY })
  assert.deepEqual(outside, {})
})

test('scoreHop: a fast first token with slow output does NOT win on output speed', () => {
  const evidence = {
    'hop:p/fast-first': {
      ok: 50, fail: 0, successRate: 0.99, effectiveSamples: 50,
      latency: { p50: 150, p90: 200, samples: 50 },
      latencyCold: { p50: 150, p90: 200, samples: 50 },
      outputSpeed: { p50: 4, p90: 6, samples: 50 },
      cacheHitRatio: 0.1, cacheSamples: 50,
      costUsd: 0.001, costKnown: true, knownCostSamples: 50, unknownCostSamples: 0,
    },
    'hop:p/fast-output': {
      ok: 50, fail: 0, successRate: 0.99, effectiveSamples: 50,
      latency: { p50: 2500, p90: 3000, samples: 50 },
      latencyCold: { p50: 2500, p90: 3000, samples: 50 },
      outputSpeed: { p50: 90, p90: 120, samples: 50 },
      cacheHitRatio: 0.1, cacheSamples: 50,
      costUsd: 0.001, costKnown: true, knownCostSamples: 50, unknownCostSamples: 0,
    },
  }
  const cfg = { enabled: true, strategy: 'balanced' }
  const ctx = { costRange: { lo: 0.001, hi: 0.001, any: true } }
  const a = scoreHop('hop:p/fast-first', evidence, cfg, ctx)
  const b = scoreHop('hop:p/fast-output', evidence, cfg, ctx)
  assert.ok(a.dimensions.latency.value > b.dimensions.latency.value, 'TTFT is its own dimension')
  assert.ok(b.dimensions.output.value > a.dimensions.output.value, 'output speed is its own dimension')
  assert.ok(a.dimensions.latency.value > a.dimensions.output.value,
    'the fast-first hop is NOT allowed to whitewash its slow output')
})

test('scoreHop: cache hit is scored independently from cost', () => {
  const base = {
    ok: 40, fail: 0, successRate: 0.99, effectiveSamples: 40,
    latency: { p50: 500, p90: 600, samples: 40 },
    outputSpeed: { p50: 40, p90: 50, samples: 40 },
    costUsd: 0.002, costKnown: true, knownCostSamples: 40, unknownCostSamples: 0,
  }
  const evidence = {
    'hop:p/high-cache': { ...base, cacheHitRatio: 0.95, cacheSamples: 40 },
    'hop:p/low-cache': { ...base, cacheHitRatio: 0.05, cacheSamples: 40 },
  }
  const cfg = { enabled: true, strategy: 'balanced' }
  const ctx = { costRange: { lo: 0.002, hi: 0.002, any: true } }
  const high = scoreHop('hop:p/high-cache', evidence, cfg, ctx)
  const low = scoreHop('hop:p/low-cache', evidence, cfg, ctx)
  assert.equal(high.dimensions.cost.value, low.dimensions.cost.value, 'same cost')
  assert.ok(high.dimensions.cacheHit.value > low.dimensions.cacheHit.value, 'cache still separates them')
})

test('scoreHop: unknown cost is neutral 0.5, a known free route is above it', () => {
  const base = {
    ok: 20, fail: 0, successRate: 0.9, effectiveSamples: 20,
    latency: { p50: 500, p90: 600, samples: 20 },
    outputSpeed: { p50: 40, p90: 50, samples: 20 },
    cacheHitRatio: 0.2, cacheSamples: 20,
  }
  const evidence = {
    'hop:p/free': { ...base, costUsd: 0, costKnown: true, knownCostSamples: 20, unknownCostSamples: 0 },
    'hop:p/unknown': { ...base, costUsd: null, costKnown: false, knownCostSamples: 0, unknownCostSamples: 20 },
    'hop:p/paid': { ...base, costUsd: 0.01, costKnown: true, knownCostSamples: 20, unknownCostSamples: 0 },
  }
  const cfg = { enabled: true, strategy: 'balanced' }
  const ctx = { costRange: { lo: 0, hi: 0.01, any: true } }
  const free = scoreHop('hop:p/free', evidence, cfg, ctx).dimensions.cost.value
  const unknown = scoreHop('hop:p/unknown', evidence, cfg, ctx).dimensions.cost.value
  const paid = scoreHop('hop:p/paid', evidence, cfg, ctx).dimensions.cost.value
  assert.equal(unknown, 0.5, 'unknown is neutral, not free')
  assert.ok(free > unknown && unknown > paid)
  // Even with a single known value (no spread), a known zero is still distinct
  // from unknown: free 1.0 vs unknown neutral 0.5.
  const flatCtx = { costRange: { lo: 0, hi: 0, any: true } }
  const flatFree = scoreHop('hop:p/free', evidence, cfg, flatCtx).dimensions.cost.value
  const flatUnknown = scoreHop('hop:p/unknown', evidence, cfg, flatCtx).dimensions.cost.value
  assert.ok(flatFree > 0.9, `known zero must approach 1, got ${flatFree}`)
  assert.equal(flatUnknown, 0.5, 'unknown stays neutral')
})

test('registry: every dimension has a weight key and scoreHop reports all of them', () => {
  const weights = resolveHopWeights('balanced', {})
  const ids = HOP_DIMENSIONS.map(d => d.id)
  assert.deepEqual(Object.keys(weights).sort(), ids.slice().sort())
  assert.ok(Math.abs(Object.values(weights).reduce((a, b) => a + b, 0) - 1) < 1e-9)
  const result = scoreHop('hop:p/none', {}, { enabled: true, strategy: 'balanced' }, {})
  assert.deepEqual(Object.keys(result.dimensions).sort(), ids.slice().sort())
  // Adding a dimension only requires a registry entry + a preset weight; the
  // pipeline iterates HOP_DIMENSIONS, so no core formula changes.
  assert.ok(ids.includes('latency') && ids.includes('output')
    && ids.includes('reliability') && ids.includes('cost')
    && ids.includes('cacheHit') && ids.includes('capability'))
})

test('hopStrategy keeps the ranking preset when the account layer runs on custom routing weights', () => {
  // adapter.js hands the 4-factor account layer `strategy:'custom'` + resolved
  // routing weights, and the 12-dim hop layer the user's real strategy through
  // `hopStrategy`. `custom` has no hop preset, so without it the hop vector
  // silently falls back to balanced and cost-first stops meaning cost-first.
  const costFirst = resolveHopWeights('cost-first', {})
  const balanced = resolveHopWeights('balanced', {})
  assert.notEqual(costFirst.cost, balanced.cost)

  const plain = scoreHop('hop:p/m', {}, { strategy: 'custom' }, {})
  assert.equal(plain.dimensions.cost.weight, balanced.cost, 'custom alone falls back to balanced')
  const kept = scoreHop('hop:p/m', {}, { strategy: 'custom', hopStrategy: 'cost-first' }, {})
  assert.equal(kept.dimensions.cost.weight, costFirst.cost)

  // Same contract on the rankHopGroups path (weights are resolved once, then
  // injected into every candidate's context).
  const entries = [
    { account: { provider: 'a', models: ['m'] }, model: 'm' },
    { account: { provider: 'b', models: ['m'] }, model: 'm' },
  ]
  const evidence = {
    'hop:a/m': { ok: 2, fail: 0, successRate: 1, effectiveSamples: 2 },
    'hop:b/m': { ok: 2, fail: 0, successRate: 1, effectiveSamples: 2 },
  }
  let seen
  let meta
  rankHopGroups(entries, {
    enabled: true, strategy: 'custom', hopStrategy: 'cost-first', hopEvidence: evidence,
  }, { onRanked: (ranked, info) => { seen = ranked; meta = info } })
  assert.ok(seen?.length)
  assert.equal(seen[0].dimensions.cost.weight, costFirst.cost)
  // The log must name the strategy the hop layer used, not the account layer's.
  assert.equal(meta.strategy, 'cost-first')
})

test('normalizeHopEvidence drops garbage and keeps the honest shape', () => {
  const raw = {
    'hop:p/m': {
      ok: 2, fail: 1, successRate: 0.7, effectiveSamples: 3,
      latency: { p50: 100, p90: 200, samples: 2 },
      outputSpeed: { p50: 20, p90: 30, samples: 2 },
      cacheHitRatio: 0.5, cacheSamples: 2,
      costUsd: null, costKnown: false, knownCostSamples: 0, unknownCostSamples: 3,
    },
    'not-a-hop': { ok: 1 },
  }
  const normalized = normalizeHopEvidence(raw)
  assert.ok(normalized['hop:p/m'])
  assert.equal(normalized['hop:p/m'].costKnown, false)
  assert.equal(normalized['not-a-hop'], undefined)
  assert.equal(normalizeHopEvidence({}), undefined)
})

test('rankHopGroups reorders hop groups by evidence and is a stable no-op without it', () => {
  const entries = [
    { account: { provider: 'slow', models: ['m'] }, model: 'm' },
    { account: { provider: 'fast', models: ['m'] }, model: 'm' },
  ]
  const noEvidence = rankHopGroups(entries, { enabled: true, strategy: 'balanced' }, {})
  assert.deepEqual(noEvidence.map(e => e.account.provider), ['slow', 'fast'], 'stable without evidence')
  const cfg = {
    enabled: true,
    strategy: 'balanced',
    hopEvidence: {
      'hop:fast/m': {
        ok: 100, fail: 0, successRate: 0.99, effectiveSamples: 100,
        latency: { p50: 200, p90: 300, samples: 100 },
        outputSpeed: { p50: 80, p90: 100, samples: 100 },
        cacheHitRatio: 0.9, cacheSamples: 100,
        costUsd: 0, costKnown: true, knownCostSamples: 100, unknownCostSamples: 0,
      },
      'hop:slow/m': {
        ok: 2, fail: 10, successRate: 0.2, effectiveSamples: 12,
        latency: { p50: 8000, p90: 12000, samples: 2 },
        outputSpeed: { p50: 3, p90: 5, samples: 2 },
        cacheHitRatio: 0.02, cacheSamples: 2,
        costUsd: 0.05, costKnown: true, knownCostSamples: 12, unknownCostSamples: 0,
      },
    },
  }
  const ranked = rankHopGroups(entries, cfg, {})
  assert.deepEqual(ranked.map(e => e.account.provider), ['fast', 'slow'])
})

test('rankHopGroups hands the scored order to onRanked (shadow decision log)', () => {
  const entries = [
    { account: { provider: 'slow', models: ['m'] }, model: 'm' },
    { account: { provider: 'fast', models: ['m'] }, model: 'm' },
  ]
  const cfg = {
    enabled: true,
    strategy: 'balanced',
    hopEvidence: {
      'hop:fast/m': {
        ok: 100, fail: 0, successRate: 0.99, effectiveSamples: 100,
        latency: { p50: 200, p90: 300, samples: 100 },
      },
      'hop:slow/m': {
        ok: 2, fail: 10, successRate: 0.2, effectiveSamples: 12,
        latency: { p50: 8000, p90: 12000, samples: 2 },
      },
    },
  }
  const seen = []
  const ranked = rankHopGroups(entries, cfg, {
    now: NOW,
    onRanked: (hops, meta) => seen.push({ hops, meta }),
  })
  assert.equal(seen.length, 1, 'exactly one report per ranking call')
  assert.deepEqual(seen[0].hops.map(h => h.hopKey),
    ranked.map(e => 'hop:' + e.account.provider + '/' + e.model), 'same order as the returned chain')
  assert.equal(seen[0].meta.strategy, 'balanced')
  for (const hop of seen[0].hops) {
    assert.ok(Number.isFinite(hop.score))
    assert.notEqual(hop.gated, true, 'gated hops never reach the report')
    assert.ok(Object.keys(hop.dimensions).length > 0)
  }

  // Disabled ranking or no evidence is a no-op: nothing to report.
  const quiet = []
  rankHopGroups(entries, { ...cfg, enabled: false }, { onRanked: hops => quiet.push(hops) })
  rankHopGroups(entries, { ...cfg, hopEvidence: {} }, { onRanked: hops => quiet.push(hops) })
  assert.equal(quiet.length, 0)

  // A failing sink is swallowed: diagnostics must never break routing.
  const resilient = rankHopGroups(entries, cfg, {
    now: NOW,
    onRanked: () => { throw new Error('sink down') },
  })
  assert.deepEqual(resilient.map(e => e.account.provider), ranked.map(e => e.account.provider))
})

test('AccountPool.plan orders a CONFIGURED chain by hop evidence', () => {
  const chain = [
    { provider: 'slow', model: 'm' },
    { provider: 'fast', model: 'm' },
  ]
  const ranking = {
    enabled: true,
    strategy: 'balanced',
    hopEvidence: {
      'hop:fast/m': {
        ok: 100, fail: 0, successRate: 0.99, effectiveSamples: 100,
        latency: { p50: 200, p90: 300, samples: 100 },
        outputSpeed: { p50: 80, p90: 100, samples: 100 },
        cacheHitRatio: 0.9, cacheSamples: 100,
        costUsd: 0, costKnown: true, knownCostSamples: 100, unknownCostSamples: 0,
      },
      'hop:slow/m': {
        ok: 1, fail: 8, successRate: 0.15, effectiveSamples: 9,
        latency: { p50: 9000, p90: 12000, samples: 1 },
        outputSpeed: { p50: 2, p90: 3, samples: 1 },
        cacheHitRatio: 0, cacheSamples: 1,
        costUsd: 0.05, costKnown: true, knownCostSamples: 9, unknownCostSamples: 0,
      },
    },
  }
  const pool = new AccountPool({ chains: { smart: chain }, ranking })
  assert.deepEqual(pool.plan(chain).map(a => a.hop.provider), ['fast', 'slow'])
  // Without evidence the configured order is untouched.
  const plain = new AccountPool({ chains: { smart: chain } })
  assert.deepEqual(plain.plan(chain).map(a => a.hop.provider), ['slow', 'fast'])
})

function baseHop(extra = {}) {
  return {
    ok: 40, fail: 2, successRate: 0.95, effectiveSamples: 42,
    latency: { p50: 500, p90: 600, samples: 42 },
    latencyCold: { p50: 500, p90: 600, samples: 42 },
    outputSpeed: { p50: 40, p90: 50, samples: 42 },
    cacheHitRatio: 0.3, cacheSamples: 42,
    costUsd: 0.002, costKnown: true, knownCostSamples: 42, unknownCostSamples: 0,
    failures: { limitWeight: 0, invalidWeight: 0, otherFailWeight: 2 },
    trend: { recentOk: 20, recentTotal: 20, priorOk: 20, priorTotal: 22 },
    rateLimit: null,
    lastSeen: NOW,
    ...extra,
  }
}

test('rate limit: an OPEN recovery window is hard-excluded, then recovers over time', () => {
  const at = NOW - 10 * 60 * 1000
  const evidence = {
    'hop:p/quota': baseHop({
      rateLimit: {
        lastLimitAt: at, lastLimitKind: 'limit:quota', recoveryMs: 30 * 60 * 1000,
        events: 3, lastSuccessAt: null, observedSamples: 3,
      },
    }),
    'hop:p/healthy': baseHop(),
  }
  const cfg = { enabled: true, strategy: 'balanced', hopEvidence: evidence }
  const hops = [{ provider: 'p', model: 'quota' }, { provider: 'p', model: 'healthy' }]
  // 10 minutes into a 30 minute window: excluded, not merely ranked low.
  assert.deepEqual(rankHopList(hops, cfg, { now: NOW }).map(h => h.model), ['healthy'])
  // Before the window closed the score is gated; after it closes it is back.
  assert.equal(scoreHop('hop:p/quota', evidence, cfg, { now: NOW }).gated, true)
  const recovered = scoreHop('hop:p/quota', evidence, cfg, { now: at + 31 * 60 * 1000 })
  assert.equal(recovered.gated, false)
  assert.ok(recovered.dimensions.recovery.value > 0.8)
  assert.deepEqual(
    rankHopList(hops, cfg, { now: at + 31 * 60 * 1000 }).map(h => h.model).sort(),
    ['healthy', 'quota'],
  )
})

test('rate limit: a success after the limit reopens the hop immediately', () => {
  const at = NOW - 5 * 60 * 1000
  const evidence = {
    'hop:p/quota': baseHop({
      rateLimit: {
        lastLimitAt: at, lastLimitKind: 'limit:rate', recoveryMs: 60 * 60 * 1000,
        events: 1, lastSuccessAt: at + 60 * 1000, observedSamples: 1,
      },
    }),
  }
  const result = scoreHop('hop:p/quota', evidence, { enabled: true, strategy: 'balanced' }, { now: NOW })
  assert.equal(result.gated, false)
  assert.ok(result.dimensions.recovery.value > 0.85)
})

test('failure mix: INVALID_REQUEST weighs more than a transient rate limit', () => {
  const evidence = {
    'hop:p/invalid': baseHop({
      failures: { limitWeight: 0, invalidWeight: 20, otherFailWeight: 0 },
    }),
    'hop:p/limited': baseHop({
      failures: { limitWeight: 20, invalidWeight: 0, otherFailWeight: 0 },
    }),
  }
  const cfg = { enabled: true, strategy: 'balanced' }
  const invalid = scoreHop('hop:p/invalid', evidence, cfg, {}).dimensions.errorMix.value
  const limited = scoreHop('hop:p/limited', evidence, cfg, {}).dimensions.errorMix.value
  assert.ok(limited > 0.95)
  assert.ok(invalid < limited)
})

test('stability / trend / freshness are their own dimensions from ledger fields', () => {
  const evidence = {
    'hop:p/stable': baseHop({ latency: { p50: 500, p90: 550, samples: 42 } }),
    'hop:p/volatile': baseHop({ latency: { p50: 500, p90: 5000, samples: 42 } }),
    'hop:p/improving': baseHop({
      trend: { recentOk: 18, recentTotal: 20, priorOk: 5, priorTotal: 20 },
    }),
    'hop:p/worsening': baseHop({
      trend: { recentOk: 5, recentTotal: 20, priorOk: 18, priorTotal: 20 },
    }),
    'hop:p/fresh': baseHop({ lastSeen: NOW }),
    'hop:p/stale': baseHop({ lastSeen: NOW - 3 * DAY }),
  }
  const cfg = { enabled: true, strategy: 'balanced' }
  assert.ok(scoreHop('hop:p/stable', evidence, cfg, { now: NOW }).dimensions.stability.value
    > scoreHop('hop:p/volatile', evidence, cfg, { now: NOW }).dimensions.stability.value)
  assert.ok(scoreHop('hop:p/improving', evidence, cfg, { now: NOW }).dimensions.trend.value
    > scoreHop('hop:p/worsening', evidence, cfg, { now: NOW }).dimensions.trend.value)
  assert.ok(scoreHop('hop:p/fresh', evidence, cfg, { now: NOW }).dimensions.freshness.value
    > scoreHop('hop:p/stale', evidence, cfg, { now: NOW }).dimensions.freshness.value)
})

test('buildHopEvidence: p50/p90 use decay weights, not an unweighted row median', () => {
  const rows = [
    row('p', 'm', { timestamp: new Date(NOW).toISOString(), ttft_ms: 100 }),
    row('p', 'm', { timestamp: new Date(NOW - DAY).toISOString(), ttft_ms: 1000 }),
  ]
  const ev = buildHopEvidence(rows, { now: NOW })['hop:p/m']
  // Fresh sample weight 1, 24h-old sample weight 0.5: weighted p50 = 100.
  // An unweighted median would be (100 + 1000) / 2 = 550.
  assert.equal(ev.latency.p50, 100)
})

test('scoreHop: hard-fail aggregation suppresses a single bad dimension', () => {
  const evidence = {
    'hop:p/one-bad': {
      ok: 100, fail: 0, successRate: 0.99, effectiveSamples: 100,
      latency: { p50: 200, p90: 300, samples: 100 },
      outputSpeed: { p50: 90, p90: 100, samples: 100 },
      cacheHitRatio: 0.95, cacheSamples: 100,
      costUsd: 0, costKnown: true, knownCostSamples: 100, unknownCostSamples: 0,
      failures: { limitWeight: 0, invalidWeight: 0, otherFailWeight: 0 },
      trend: { recentOk: 20, recentTotal: 20, priorOk: 20, priorTotal: 20 },
      rateLimit: null, lastSeen: NOW,
    },
  }
  evidence['hop:p/one-bad'].outputSpeed = { p50: 1, p90: 1, samples: 100 }
  const result = scoreHop('hop:p/one-bad', evidence, { enabled: true, strategy: 'balanced' }, { now: NOW })
  assert.ok(result.aggregate.worst < 0.6)
  assert.ok(result.score < result.aggregate.linear,
    'the bad output dimension must pull the total below the weighted sum')
})

test('cold-cache TTFT is the ordering source; hot rows never stand in', () => {
  const rows = [
    // hot cache, fast
    ...Array.from({ length: 8 }, () => row('p', 'm', {
      input_tokens: 100, cache_read_tokens: 900, ttft_ms: 100,
    })),
    // cold cache, much slower
    ...Array.from({ length: 4 }, () => row('p', 'm', {
      input_tokens: 1000, cache_read_tokens: 0, ttft_ms: 1200,
    })),
  ]
  const ev = buildHopEvidence(rows, { now: NOW })['hop:p/m']
  assert.equal(ev.latencyCold.samples, 4)
  assert.equal(ev.latencyCold.p50, 1200)
  assert.equal(ev.latency.p50, 100, 'overall/warm evidence still says fast')
  const cold = scoreHop('hop:p/m', { 'hop:p/m': ev }, { strategy: 'balanced' }, { now: NOW })
  const warm = scoreHop('hop:p/m', { 'hop:p/m': ev }, { strategy: 'balanced' }, { now: NOW, warmLatency: true })
  assert.ok(cold.dimensions.latency.value < warm.dimensions.latency.value,
    'cold-cache ordering must use the slower cold p50')
  // Only-hot rows: cold dimension is unavailable, NOT filled with hot data.
  const hotOnly = buildHopEvidence(rows.slice(0, 8), { now: NOW })['hop:p/m']
  const hotScore = scoreHop('hop:p/m', { 'hop:p/m': hotOnly }, { strategy: 'balanced' }, { now: NOW })
  assert.equal(hotScore.dimensions.latency.raw, null)
  assert.equal(hotScore.dimensions.latency.confidence, 0)
})

test('dead-route verdicts use evidence and never kill tiny samples', () => {
  const invalidHeavy = baseHop({ failures: { limitWeight: 0, invalidWeight: 12, otherFailWeight: 1 } })
  const neverOk = baseHop({ ok: 0, fail: 20, successRate: 0.1 })
  const lowOk = baseHop({ ok: 1, fail: 20, successRate: 0.05 })
  const tiny = baseHop({ ok: 0, fail: 2, successRate: 0.3 })
  assert.equal(hopDeadReason(invalidHeavy), 'invalid-request')
  assert.equal(hopDeadReason(neverOk), 'never-succeeded')
  assert.equal(hopDeadReason(lowOk), 'low-success')
  assert.equal(hopDeadReason(tiny), null)
})

test('main chain removes dead hops but stays non-empty; all-gated yields []', () => {
  const evidence = {
    'hop:p/dead': baseHop({ ok: 0, fail: 30, successRate: 0.05 }),
    'hop:p/live': baseHop(),
  }
  const cfg = { enabled: true, strategy: 'balanced', hopEvidence: evidence }
  const entries = [
    { account: { provider: 'p' }, model: 'dead' },
    { account: { provider: 'p' }, model: 'live' },
  ]
  assert.deepEqual(rankHopGroups(entries, cfg, { now: NOW }).map(e => e.model), ['live'])
  // EVERY hop dead -> safety valve keeps the chain, never empty.
  const allDead = {
    'hop:p/a': baseHop({ ok: 0, fail: 30, successRate: 0.05 }),
    'hop:p/b': baseHop({ ok: 0, fail: 30, successRate: 0.05 }),
  }
  assert.equal(rankHopGroups(entries.map(e => ({ ...e, model: e.model === 'dead' ? 'a' : 'b' })),
    { ...cfg, hopEvidence: allDead }, { now: NOW }).length, 2)
  // ALL gated -> plan empty, so the fallback chain can take over.
  const gated = {
    'hop:p/a': baseHop({
      rateLimit: { lastLimitAt: NOW - 60_000, recoveryMs: 3_600_000, events: 2, lastSuccessAt: null },
    }),
    'hop:p/b': baseHop({
      rateLimit: { lastLimitAt: NOW - 60_000, recoveryMs: 3_600_000, events: 2, lastSuccessAt: null },
    }),
  }
  const hops = [{ provider: 'p', model: 'a' }, { provider: 'p', model: 'b' }]
  assert.deepEqual(rankHopList(hops, { ...cfg, hopEvidence: gated }, { now: NOW }), [])
})

test('all-disabled fallback: evidence link only returns configured free live assets', () => {
  // The caller passes the configured FREE asset list; gated/dead ones drop out,
  // the remaining asset wins by evidence. No unconfigured hop can appear.
  const evidence = {
    'hop:free/slow': baseHop({
      latencyCold: { p50: 3000, p90: 4000, samples: 42 },
      rateLimit: null,
    }),
    'hop:free/gated': baseHop({
      rateLimit: { lastLimitAt: NOW - 60_000, recoveryMs: 3_600_000, events: 2, lastSuccessAt: null },
    }),
  }
  const assets = [
    { provider: 'free', model: 'gated' },
    { provider: 'free', model: 'slow' },
  ]
  const ordered = rankHopList(assets, { enabled: true, strategy: 'balanced', hopEvidence: evidence }, { now: NOW })
  assert.deepEqual(ordered, [{ provider: 'free', model: 'slow' }])
})

test('buildHopEvidence: recovery window comes from retry_after_ms and limit events', () => {
  const rows = [
    row('p', 'q', {
      failure_code: 'QUOTA', retry_after_ms: 30 * 60 * 1000,
      timestamp: new Date(NOW - 10 * 60 * 1000).toISOString(),
    }),
    row('p', 'q', { timestamp: new Date(NOW - 40 * 60 * 1000).toISOString() }),
  ]
  const ev = buildHopEvidence(rows, { now: NOW })['hop:p/q']
  assert.equal(ev.rateLimit.lastLimitAt, NOW - 10 * 60 * 1000)
  assert.equal(ev.rateLimit.recoveryMs, 30 * 60 * 1000)
  assert.equal(ev.failures.limitWeight > 0, true)
  assert.equal(ev.trend.recentTotal >= 1, true)
  // 10 min into a 30 min quota window: still gated.
  assert.equal(scoreHop('hop:p/q', { 'hop:p/q': ev }, { enabled: true, strategy: 'balanced' }, { now: NOW }).gated, true)
})


test('scoreHop: a dimension weighted to zero cannot dominate through worst-of', () => {
  const base = {
    ok: 50, fail: 0, successRate: 0.99, effectiveSamples: 50,
    latency: { p50: 100, p90: 150, samples: 50 },
    latencyCold: { p50: 100, p90: 150, samples: 50 },
    outputSpeed: { p50: 30, p90: 40, samples: 50 },
    cacheHitRatio: 0.2, cacheSamples: 50,
    costUsd: 0, costKnown: true, knownCostSamples: 50, unknownCostSamples: 0,
    failures: { limitWeight: 0, invalidWeight: 0, otherFailWeight: 0 },
    trend: { recentOk: 0, recentTotal: 0, priorOk: 0, priorTotal: 0 },
    lastSeen: NOW,
  }
  const slow = {
    ...base,
    latency: { p50: 20_000, p90: 30_000, samples: 50 },
    latencyCold: { p50: 20_000, p90: 30_000, samples: 50 },
  }
  const ctx = { now: NOW, costRange: { lo: 0, hi: 0, any: false } }
  const disabled = { strategy: 'balanced', hopWeights: { latency: 0 } }
  const slowDisabled = scoreHop('hop:p/slow', { 'hop:p/slow': slow }, disabled, ctx)
  const fastDisabled = scoreHop('hop:p/fast', { 'hop:p/fast': base }, disabled, ctx)
  assert.equal(slowDisabled.dimensions.latency.weight, 0)
  assert.ok(Math.abs(slowDisabled.score - fastDisabled.score) < 1e-12,
    'a disabled latency dimension must not change the score')

  const enabled = { strategy: 'balanced' }
  const slowEnabled = scoreHop('hop:p/slow', { 'hop:p/slow': slow }, enabled, ctx)
  const fastEnabled = scoreHop('hop:p/fast', { 'hop:p/fast': base }, enabled, ctx)
  assert.ok(fastEnabled.score > slowEnabled.score, 'when enabled, latency still counts')
})

test('replay hardFail: zero-weight dimensions stay out of the worst-of term', async () => {
  const { rankCandidates } = await import('../lib/replay-scoring.mjs')
  const weights = resolveHopWeights('balanced', { latency: 0 })
  const dims = latencyValue => ({
    latency: { value: latencyValue, confidence: 1 },
    reliability: { value: 0.9, confidence: 1 },
  })
  const candidates = [
    { order: 0, failed: false, ttft: 500, dimensions: dims(0.01) },
    { order: 1, failed: false, ttft: 500, dimensions: dims(1) },
  ]
  const ranked = rankCandidates('hardFail', candidates, weights)
  assert.equal(ranked[0].candidate.order, 0,
    'with latency disabled the scores tie and the attempted order is kept')
  assert.ok(Math.abs(ranked[0].score - ranked[1].score) < 1e-12)
})

test('reliability: a missing successRate is neutral, never NaN', () => {
  const result = scoreHop('hop:p/m', { 'hop:p/m': { ok: 0, fail: 0 } }, { strategy: 'balanced' }, {})
  assert.equal(Number.isNaN(result.score), false, 'a NaN score makes every comparison degenerate')
  assert.equal(result.dimensions.reliability.raw, null)
})

test('legacy short-circuit follows hopStrategy, like the weights do', () => {
  const entries = [
    { account: { provider: 'slow', models: ['m'] }, model: 'm' },
    { account: { provider: 'fast', models: ['m'] }, model: 'm' },
  ]
  const evidence = {
    'hop:fast/m': { ok: 100, fail: 0, successRate: 0.99, effectiveSamples: 100 },
    'hop:slow/m': { ok: 1, fail: 20, successRate: 0.05, effectiveSamples: 21 },
  }
  const ranked = rankHopGroups(entries, {
    enabled: true, strategy: 'custom', hopStrategy: 'legacy', hopEvidence: evidence,
  }, {})
  assert.deepEqual(ranked.map(e => e.account.provider), ['slow', 'fast'], 'legacy keeps the input order')
})

test('priorityMode soft: priority only breaks ties, hard keeps it primary', () => {
  const strong = { ok: 20, fail: 0, successRate: 1, effectiveSamples: 20, cacheHitRatio: 0.9, cacheSamples: 20 }
  const weak = { ok: 2, fail: 18, successRate: 0.1, effectiveSamples: 20 }
  const entries = [
    { account: { provider: 'a', models: ['m'], ranking: { priority: 9 } }, model: 'm' },
    { account: { provider: 'b', models: ['m'], ranking: { priority: 0 } }, model: 'm' },
  ]
  const base = { enabled: true, strategy: 'balanced', hopEvidence: { 'hop:a/m': strong, 'hop:b/m': weak } }
  const soft = rankHopGroups(entries, { ...base, priorityMode: 'soft' }, {})
  assert.deepEqual(soft.map(e => e.account.provider), ['a', 'b'], 'the better score wins under soft')
  const hard = rankHopGroups(entries, { ...base, priorityMode: 'hard' }, {})
  assert.deepEqual(hard.map(e => e.account.provider), ['b', 'a'], 'priority wins under hard')
})

test('dead-route verdict uses recency-aware successRate when available', () => {
  // One recent success among old failures: the raw ratio would condemn it.
  assert.equal(hopDeadReason({ ok: 1, fail: 30, successRate: 0.25, failures: {} }, NOW), null)
  assert.equal(hopDeadReason({ ok: 0, fail: 30, successRate: 0, failures: {} }, NOW), 'never-succeeded')
  // Hand-built evidence without successRate keeps the raw rule.
  assert.equal(hopDeadReason({ ok: 1, fail: 30, failures: {} }, NOW), 'low-success')
})
