/**
 * Regression pins for the 2026-12-22 deep-review batch.
 *
 * Each case failed (or was silently wrong) before its fix; they are kept
 * together so a later refactor cannot quietly restore the old behavior.
 * Run: node --test test/deep-review-fixes.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { freeSignal } from '../lib/free-policy.js'
import { sinceMs, sinceIso } from '../lib/cost-stats.js'
import { supportedEfforts } from '../lib/tier-ids.js'
import { applyAffinity } from '../lib/affinity.js'
import { buildAutoChain } from '../lib/chains.js'

test('a cache-only paid row is not a free price', () => {
  // input/output are zero but the cache rates are paid: the old zero-price
  // test only looked at input/output and called this a measured free route.
  const cacheOnly = { known: true, estimated: false, input: 0, output: 0, cacheRead: 1e-6, cacheWrite: 2e-6 }
  assert.equal(freeSignal({ model: 'm', price: cacheOnly }).free, false)
  // A real all-zero declaration still counts.
  const zero = { known: true, estimated: false, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  assert.equal(freeSignal({ model: 'm', price: zero }).free, true)
})

test('an out-of-range since is absent, never a RangeError or a zero summary', () => {
  assert.equal(sinceMs(1e20), undefined)
  assert.equal(sinceIso(1e20), null)
  assert.equal(sinceMs(0), 0, 'a real epoch cutoff is still honoured')
})

test('supportedEfforts accepts the real Host effort-info objects', () => {
  const routes = [{
    provider: 'p',
    models: [{ id: 'm', reasoning: { efforts: [{ id: 'low' }, { id: 'high', name: 'High' }] } }],
  }]
  assert.deepEqual([...supportedEfforts(routes, [{ provider: 'p', model: 'm' }])], ['low', 'high'])
})

test('the affinity guard never throws on a non-array input', () => {
  assert.deepEqual(applyAffinity({ not: 'an array' }, { key: 'p/m', at: Date.now() }), [])
})

test('excluded models never eat the evidence budget', () => {
  // p1 is excluded but best-evidenced. Ranking the raw registry with a limit
  // equal to the FILTERED pool size let p1 take a slot, so p3 was dropped.
  const routes = [1, 2, 3].map(n => ({ provider: 'p' + n, models: [{ id: 'm' }] }))
  const evidence = { 'hop:p1/m': { ok: 100, fail: 0 }, 'hop:p2/m': { ok: 1, fail: 0 } }
  const chain = buildAutoChain(routes, { outcomeEvidence: evidence, excludedModels: ['p1/m'], limit: 0 })
  assert.deepEqual(chain.map(h => h.provider + '/' + h.model), ['p2/m', 'p3/m'])
})
