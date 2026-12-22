/**
 * Hop cost ordering when the price table has no row for the routes.
 *
 * The shipped price table is empty on purpose, so every hop resolves to an
 * UNKNOWN price. Before the tier proxy, the cost dimension returned null for
 * all of them: under cost-first the largest weight (0.46) multiplied a
 * constant, i.e. the strategy silently stopped being cost-first. These tests
 * pin the three rules of the fallback:
 *   1. no known price anywhere -> the model id's coarse tier orders the hops;
 *   2. any known price wins -> the tier hint is never consulted;
 *   3. a 'free'-looking id gets no proxy (a name is not a free declaration).
 *
 * Run: node --test test/hop-cost-tier.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { rankHopGroups, scoreHop } from '../lib/hop-scoring.js'

function entry(provider, model, index) {
  return { account: { provider, models: [model] }, model, hop: { provider, model }, index }
}

function evidenceFor(models, extra = {}) {
  const out = {}
  for (const model of models) {
    out[`hop:zz-provider/${model}`] = { ok: 10, fail: 0, successRate: 1, ...extra }
  }
  return out
}

function order(models, evidence, strategy = 'cost-first') {
  const entries = models.map((model, index) => entry('zz-provider', model, index))
  return rankHopGroups(entries, { enabled: true, strategy, hopEvidence: evidence })
    .map(item => item.model)
}

test('no known price: cost-first still prefers the cheaper tier', () => {
  // 'ultra' guesses high, 'flash' guesses low (pricing.js tierGuess).
  assert.deepEqual(order(['zz-ultra', 'zz-flash'], evidenceFor(['zz-ultra', 'zz-flash'])),
    ['zz-flash', 'zz-ultra'])
})

test('a known price wins: the tier hint is never consulted', () => {
  const evidence = {
    // The high-tier name is actually the cheaper route.
    'hop:zz-provider/zz-ultra': { ok: 10, fail: 0, successRate: 1, costKnown: true, costUsd: 0.001, knownCostSamples: 10 },
    'hop:zz-provider/zz-flash': { ok: 10, fail: 0, successRate: 1, costKnown: true, costUsd: 0.01, knownCostSamples: 10 },
  }
  assert.deepEqual(order(['zz-flash', 'zz-ultra'], evidence), ['zz-ultra', 'zz-flash'])
})

test("a 'free'-looking id gets no proxy: a name is not a free declaration", () => {
  // Only 'zz-ultra' is proxy-able, so the tier range is flat and nothing moves
  // (input order is preserved); the free-named hop is never promoted.
  assert.deepEqual(order(['zz-free', 'zz-ultra'], evidenceFor(['zz-free', 'zz-ultra'])),
    ['zz-free', 'zz-ultra'])
})

test('the proxy is a weak, ordering-only hint in the cost dimension', () => {
  const evidence = evidenceFor(['zz-ultra', 'zz-flash'])
  const costTier = new Map([['hop:zz-provider/zz-ultra', 1], ['hop:zz-provider/zz-flash', 0.25]])
  const costTierRange = { lo: 0.25, hi: 1, any: true }
  const ctx = { costRange: { lo: 0, hi: 0, any: false }, costTier, costTierRange }
  const cheap = scoreHop('hop:zz-provider/zz-flash', evidence, {}, ctx).dimensions.cost
  const dear = scoreHop('hop:zz-provider/zz-ultra', evidence, {}, ctx).dimensions.cost
  assert.ok(cheap.value > dear.value)
  assert.ok(cheap.confidence > 0 && cheap.confidence < 0.5)
})
