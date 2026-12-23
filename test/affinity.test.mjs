/**
 * Session cache affinity, task-kind weights, and quota pacing degradation.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { applyAffinity, AFFINITY_TTL_MS, AFFINITY_MAX_GAP } from '../lib/affinity.js'
import { resolveHopWeights, taskWeightVector, scoreHop, HOP_DIMENSIONS } from '../lib/hop-scoring.js'
import { buildHopEvidence } from '../lib/hop-evidence.js'
import { quotaState } from '../lib/hop-quota.js'

const NOW = Date.parse('2026-12-06T00:00:00.000Z')
const DAY = 86_400_000

function ev(overrides = {}) {
  const base = {
    ok: 50, fail: 1, successRate: 0.97, effectiveSamples: 51,
    latency: { p50: 500, p90: 700, samples: 50 },
    latencyCold: { p50: 600, p90: 800, samples: 30 },
    outputSpeed: { p50: 40, p90: 50, samples: 50 },
    cacheHitRatio: 0.8, cacheSamples: 50,
    costUsd: 0.001, costKnown: true, knownCostSamples: 50, unknownCostSamples: 0,
    failures: { limitWeight: 0, invalidWeight: 0, otherFailWeight: 1 },
    trend: { recentOk: 20, recentTotal: 20, priorOk: 20, priorTotal: 21 },
    rateLimit: null, quotaPace: null, lastSeen: NOW,
  }
  return { ...base, ...overrides }
}

function attempt(provider, id) {
  return { hop: { provider, model: 'm' }, account: { id, provider } }
}

test('affinity keeps the last good hop when the score gap is small', () => {
  const attempts = [attempt('b', 'b1'), attempt('a', 'a1')]
  const evidence = {
    'hop:a/m': ev({ latencyCold: { p50: 700, p90: 900, samples: 30 } }),
    'hop:b/m': ev(),
  }
  const held = applyAffinity(attempts, { key: 'hop:a/m', at: NOW - 60_000 }, {
    now: NOW, evidence, cfg: { strategy: 'balanced' }, usage: new Map([['a1', 1], ['b1', 1]]),
  })
  assert.deepEqual(held.map(x => x.hop.provider), ['a', 'b'])

  // A materially worse cached hop is released (input order stays).
  evidence['hop:a/m'] = ev({ latencyCold: { p50: 9000, p90: 12000, samples: 30 } })
  const released = applyAffinity(attempts, { key: 'hop:a/m', at: NOW - 60_000 }, {
    now: NOW, evidence, cfg: { strategy: 'balanced' }, usage: new Map([['a1', 1], ['b1', 1]]),
  })
  assert.deepEqual(released.map(x => x.hop.provider), ['b', 'a'], 'released to input order')
  assert.ok(AFFINITY_MAX_GAP > 0)
})

test('affinity releases on expiry, missing hop, or load imbalance', () => {
  const attempts = [attempt('b', 'b1'), attempt('a', 'a1')]
  const evidence = { 'hop:a/m': ev(), 'hop:b/m': ev() }
  const expired = applyAffinity(attempts, { key: 'hop:a/m', at: NOW - AFFINITY_TTL_MS - 1 }, {
    now: NOW, evidence, usage: new Map(),
  })
  assert.deepEqual(expired.map(x => x.hop.provider), ['b', 'a'])
  const missing = applyAffinity(attempts, { key: 'hop:x/m', at: NOW }, { now: NOW, evidence })
  assert.deepEqual(missing.map(x => x.hop.provider), ['b', 'a'])
  const loaded = applyAffinity(attempts, { key: 'hop:a/m', at: NOW }, {
    now: NOW, evidence, usage: new Map([['a1', 100], ['b1', 0]]),
  })
  assert.deepEqual(loaded.map(x => x.hop.provider), ['b', 'a'], 'load releases affinity')
})

test('task-kind weights differ by type while keeping one implementation', () => {
  const ids = HOP_DIMENSIONS.map(d => d.id)
  const balanced = resolveHopWeights('balanced', {}, 'general')
  // The type's OWN vector is the multiplier layer; activation/shrinkage is
  // tested separately in task-shrink.test.mjs.
  const longctx = taskWeightVector('balanced', {}, 'longctx')
  const tool = taskWeightVector('balanced', {}, 'tool')
  for (const weights of [balanced, longctx, tool]) {
    assert.deepEqual(Object.keys(weights).sort(), ids.slice().sort())
    assert.ok(Math.abs(Object.values(weights).reduce((a, b) => a + b, 0) - 1) < 1e-9)
  }
  assert.ok(longctx.cacheHit > balanced.cacheHit, 'long context favours cache')
  assert.ok(tool.errorMix > balanced.errorMix, 'tool calls punish error mix')
})

test('quota pacing is disabled without cooldown evidence and active with it', () => {  const base = {
    actual_provider: 'p', actual_model: 'm', failure_code: null,
    price_known: true, estimated_cost_usd: 0.001,
    input_tokens: 100, output_tokens: 10, cache_read_tokens: 0,
    ttft_ms: 500, tokens_per_second: 30,
  }
  const now = Date.parse('2026-12-06T00:30:00.000Z')
  const rows = []
  for (let i = 0; i < 12; i += 1) {
    rows.push({ ...base, request_id: `r${i}`, seq: i,
      timestamp: new Date(now - (30 - i) * 60_000).toISOString() })
  }
  rows.push({ ...base, request_id: 'cool', seq: 99, failure_code: 'FREE_COOLDOWN',
    retry_after_ms: 60_000, timestamp: new Date(now - 5 * 60_000).toISOString() })
  const evidence = buildHopEvidence(rows, { now, windowMs: DAY })
  const paced = evidence['hop:p/m']
  assert.ok(paced.quotaPace && paced.quotaPace.quota >= 1)
  assert.ok(quotaState(paced.quotaPace, now).ratio >= 0)
  const dim = scoreHop('hop:p/m', evidence, { strategy: 'balanced' }, { now })
  assert.notEqual(dim.dimensions.quotaPace.raw, null)

  const noCooldown = buildHopEvidence(rows.slice(0, 12), { now, windowMs: DAY })['hop:p/m']
  assert.equal(noCooldown.quotaPace, null)
  const disabled = scoreHop('hop:p/m', { 'hop:p/m': noCooldown }, { strategy: 'balanced' }, { now })
  assert.equal(disabled.dimensions.quotaPace.raw, null)
  assert.equal(disabled.dimensions.quotaPace.confidence, 0)
})

test('quotaState: the current window counts fully, only the edge bucket is prorated', () => {
  const windowMs = 3_600_000
  const now = Date.parse('2026-12-23T10:06:00+08:00')
  const current = Math.floor(now / windowMs) * windowMs
  const state = quotaState({
    windowMs,
    quota: 20,
    buckets: [{ start: current - windowMs, count: 0 }, { start: current, count: 5 }],
    lastCooldownAt: null,
  }, now)
  // Five events in the current hour = 25% of a 20 quota. The old code scaled
  // the current bucket by the elapsed 6/60 minutes and reported 2.5%.
  assert.equal(state.ratio, 0.25)
  // A cooldown mid-bucket forgets everything before it: only the share after
  // the cooldown may count.
  const cooled = quotaState({
    windowMs, quota: 20,
    buckets: [{ start: current, count: 4 }],
    lastCooldownAt: current + 60_000,
  }, now)
  assert.ok(cooled.consumed < 4 && cooled.consumed > 0, 'only the share after the cooldown counts')
})

test('same conversation: consecutive requests do not hop back and forth', () => {
  const attempts = [attempt('b', 'b1'), attempt('a', 'a1')]
  const evidence = { 'hop:a/m': ev(), 'hop:b/m': ev() }
  const sequence = []
  let affinity = { key: 'hop:a/m', at: NOW - 60_000 }
  for (let i = 0; i < 6; i += 1) {
    const now = NOW + i * 60_000
    const ordered = applyAffinity(attempts, affinity, { now, evidence, usage: new Map() })
    const first = ordered[0].hop.provider
    sequence.push(first)
    // The request succeeded on the first hop -> it becomes the affinity.
    affinity = { key: `hop:${first}/m`, at: now }
  }
  assert.deepEqual(sequence, ['a', 'a', 'a', 'a', 'a', 'a'])
})
