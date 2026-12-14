/**
 * Model-level price evidence (plan: .agents/plans/2026-12-14-model-level-free-routing.md).
 *
 * Pure Node only: the module under test imports nothing but the free-signal leaf
 * classifier, so the whole suite runs under any Node like the other lib-only
 * regressions (no DSH runtime, no pricing table read).
 *
 * Contract under test (§4.2/§4.3/§5.1):
 *   classifyRouteCost(provider, model, evidence) ->
 *     { provider, model, status, costClass:'free'|'paid'|'unknown', free, level,
 *       confidence, costEstimate, lowerBound, upperBound, source, paidVeto,
 *       conflict, modelOfficial, providerOfficial, evidence, reason }
 *   mergePriceEvidence(modelOfficial, providerOfficial, options) ->
 *     { modelOfficial, providerOfficial, effective, conflict, derived, notes }
 *   rankByCostConfidence(candidates) / selectCostFallback(candidates, opts)
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  classifyRouteCost,
  mergePriceEvidence,
  rankByCostConfidence,
  selectCostFallback,
} from '../lib/price-evidence.js'

test('one provider: free, paid and unknown models are classified independently', () => {
  const provider = 'mixed-provider'
  const free = classifyRouteCost(provider, 'flash-free', {
    probeVerdict: 'free',
    price: { known: true, estimated: false, value: 0 },
  })
  const paid = classifyRouteCost(provider, 'pro-max', {
    probeVerdict: 'metered',
    price: { known: true, estimated: false, value: 3 },
  })
  const unknown = classifyRouteCost(provider, 'brand-new', {})

  assert.equal(free.costClass, 'free')
  assert.equal(free.free, true)
  assert.equal(free.provider, provider)
  assert.equal(free.model, 'flash-free')

  assert.equal(paid.costClass, 'paid')
  assert.equal(paid.free, false)

  assert.equal(unknown.costClass, 'unknown')
  assert.equal(unknown.free, false)

  // Same provider, three verdicts. The judgement key is (provider, model), so
  // no provider-level metadata may flatten the three into one.
  assert.deepEqual(
    [free.costClass, paid.costClass, unknown.costClass],
    ['free', 'paid', 'unknown'],
  )
})

test('merge keeps the model-official baseline and the provider-official price side by side', () => {
  const merged = mergePriceEvidence(
    { value: 1, source: 'model-official', confidence: 'confirmed' },
    { value: 0.7, source: 'provider-official', confidence: 'high' },
  )

  assert.equal(merged.modelOfficial.value, 1)
  assert.equal(merged.modelOfficial.kind ?? merged.modelOfficial.source, 'model-official', 'the model baseline must survive the merge')
  assert.equal(merged.providerOfficial.value, 0.7)
  assert.equal(merged.providerOfficial.kind ?? merged.providerOfficial.source, 'provider-official', 'the provider price must survive the merge')
  assert.equal(merged.conflict, true, 'a 30% gap between two official sources is a conflict')
  assert.ok(merged.notes.length > 0, 'a conflict must be explained, not silently resolved')

  // Costing follows the provider's real call price; the model baseline stays for
  // cross-provider comparison only.
  assert.equal(merged.effective.value, 0.7)
  assert.equal(merged.effective.source, 'provider-official')
})

test('merge reports no conflict when the two official prices agree', () => {
  const merged = mergePriceEvidence(
    { value: 1, source: 'model-official', confidence: 'confirmed' },
    { value: 1, source: 'provider-official', confidence: 'high' },
  )
  assert.equal(merged.conflict, false)
  assert.equal(merged.effective.value, 1)
  assert.equal(merged.effective.source, 'provider-official')
})

test('without a provider price the model baseline is only a derivation', () => {
  const merged = mergePriceEvidence(
    { value: 1, source: 'model-official', confidence: 'high' }, null)
  assert.equal(merged.providerOfficial, null)
  assert.equal(merged.derived, true, 'a model-only price is a derivation, not this route\'s bill')
  assert.equal(merged.effective.value, 1)
  assert.notEqual(merged.effective.confidence, 'high', 'a derivation must not keep the source confidence')
})

test('provider discount and markup are read off the provider price, not the model baseline', () => {
  const modelOfficial = { value: 1, source: 'model-official', confidence: 'confirmed' }

  const discounted = mergePriceEvidence(modelOfficial,
    { value: 0.7, source: 'provider-official', confidence: 'high' })
  assert.equal(discounted.effective.value, 0.7)
  assert.ok(discounted.effective.value < modelOfficial.value, 'a provider discount lands below the model baseline')

  const markedUp = mergePriceEvidence(modelOfficial,
    { value: 1.2, source: 'provider-official', confidence: 'high' })
  assert.equal(markedUp.effective.value, 1.2)
  assert.ok(markedUp.effective.value > modelOfficial.value, 'a provider markup lands above the model baseline')
})

test('a conversion error turns one provider figure into a stated interval', () => {
  // §4.2 worked example: model official 1.0, provider price converted to 0.7
  // with a 20% error in the point conversion -> 0.7 ± 20%, confidence drops.
  const merged = mergePriceEvidence(
    { value: 1, source: 'model-official', confidence: 'confirmed' },
    { value: 0.7, source: 'provider-official', confidence: 'high', errorRate: 0.2 },
  )
  assert.equal(merged.effective.value, 0.7)
  assert.ok(Math.abs(merged.effective.lowerBound - 0.56) < 1e-9, 'lower bound must be value * (1 - errorRate)')
  assert.ok(Math.abs(merged.effective.upperBound - 0.84) < 1e-9, 'upper bound must be value * (1 + errorRate)')
  assert.equal(merged.effective.confidence, 'medium', 'an error interval must downgrade the confidence')
})

test('paid evidence vetoes probe free, zero multiplier and a free name at once', () => {
  const result = classifyRouteCost('provider-free', 'flash-free', {
    probeVerdict: 'free',
    multiplier: 0,
    price: { known: true, estimated: false, value: 0 },
    // The ledger is the veto: it observed real money on this exact tuple.
    billing: { costUsd: 0.01, meteredSamples: 2, billingSource: 'metered' },
  })

  assert.equal(result.costClass, 'paid', 'positive ledger cost must beat every free signal')
  assert.equal(result.free, false)
  assert.equal(result.paidVeto, true, 'the veto must stay visible in the result')
  assert.match(String(result.reason), /paid|veto|meter/i)
})

test('metered probe verdict alone vetoes a free model name', () => {
  const result = classifyRouteCost('p', 'flash-free', { probeVerdict: 'metered' })
  assert.equal(result.costClass, 'paid')
  assert.equal(result.free, false)
  assert.equal(result.paidVeto, true)
})

test('a positive provider price is paid even when the model name says free', () => {
  const result = classifyRouteCost('p', 'flash-free', {
    providerOfficial: { value: 0.4, source: 'provider-official', confidence: 'high' },
  })
  assert.equal(result.costClass, 'paid')
  assert.equal(result.free, false)
})

test('unknown evidence never grants free, and a free-looking provider name is not evidence', () => {
  const noEvidence = classifyRouteCost('dsh-opencode-free', 'gpt-plain', {})
  assert.equal(noEvidence.costClass, 'unknown', 'no evidence is unknown, not free')
  assert.equal(noEvidence.free, false)

  const probeUnknown = classifyRouteCost('dsh-opencode-free', 'gpt-plain', { probeVerdict: 'unknown' })
  assert.equal(probeUnknown.costClass, 'unknown', 'a failed probe degrades to unknown')
  assert.equal(probeUnknown.free, false)

  // A coarse tier estimate is uncertainty, not a zero price — even one that
  // guesses 'free' from the model id.
  const estimated = classifyRouteCost('p', 'gpt-plain', {
    price: { known: false, estimated: true, value: 0, priceTier: 'free' },
  })
  assert.equal(estimated.costClass, 'unknown')
  assert.equal(estimated.free, false, 'an estimate may never be promoted to free')

  // A third-party 'possible' price may carry an estimate but never a class.
  const possible = classifyRouteCost('p', 'gpt-plain', {
    prices: [{ value: 0.5, kind: 'third-party', confidence: 'medium' }],
  })
  assert.equal(possible.costClass, 'unknown')
  assert.equal(possible.free, false)
})

test('unknown degrades only as an explicit fallback and is never relabelled free', () => {
  const candidates = [
    classifyRouteCost('p', 'metered-pro', { probeVerdict: 'metered' }),
    classifyRouteCost('p', 'mystery', {}),
    classifyRouteCost('p', 'flash-free', { probeVerdict: 'free' }),
  ]

  const ranked = rankByCostConfidence(candidates)
  assert.deepEqual(ranked.map(c => c.model), ['flash-free', 'mystery', 'metered-pro'],
    'unknown may follow free, paid stays last')

  // §5.4 degradation contract: a confirmed free pick wins, an unknown fallback
  // is allowed by default, a paid fallback only when explicitly requested —
  // and whatever is returned keeps its own class.
  assert.equal(selectCostFallback(candidates).model, 'flash-free')
  const unknownOnly = [candidates[1], candidates[0]]
  const degraded = selectCostFallback(unknownOnly, { allowUnknownFallback: true })
  assert.equal(degraded.model, 'mystery')
  assert.equal(degraded.costClass, 'unknown', 'a degraded pick must not be relabelled free')
  assert.equal(degraded.free, false)
  assert.equal(selectCostFallback(unknownOnly, { allowUnknownFallback: false }), undefined,
    'without the explicit fallback nothing may be returned')
  assert.equal(selectCostFallback(unknownOnly, { allowUnknownFallback: false, allowPaidFallback: true }).model,
    'metered-pro', 'a paid fallback only happens when the caller asks for it')
})

test('free levels stay first, unknown defaults to cost-first, paid last', () => {
  const ranked = rankByCostConfidence([
    classifyRouteCost('p', 'paid-confirmed', { probeVerdict: 'metered' }),
    classifyRouteCost('p', 'unknown-low', { prices: [{ value: 0.1, kind: 'derived', confidence: 'low' }] }),
    classifyRouteCost('p', 'unknown-high', { prices: [{ value: 0.9, kind: 'third-party', confidence: 'medium' }] }),
    classifyRouteCost('p', 'weak-free', {}),
    classifyRouteCost('p', 'measured-free', { probeVerdict: 'free' }),
    classifyRouteCost('p', 'declared-free', { multiplier: 0 }),
  ])

  assert.deepEqual(
    ranked.map(c => c.model),
    ['measured-free', 'declared-free', 'weak-free', 'unknown-low', 'unknown-high', 'paid-confirmed'],
  )
  assert.deepEqual(ranked.map(c => c.level),
    ['measured', 'declared', 'weak', 'none', 'none', 'none'],
    'a paid or unknown verdict never carries a free level')
})

test('explicit confidence-first policy reorders unknown candidates by confidence', () => {
  const ranked = rankByCostConfidence([
    { provider: 'p', model: 'unknown-low-cost', costClass: 'unknown', confidence: 'low', expectedCost: 0.1 },
    { provider: 'p', model: 'unknown-high-confidence', costClass: 'unknown', confidence: 'medium', expectedCost: 0.9 },
  ], 'confidence-first')

  assert.deepEqual(ranked.map(c => c.model), ['unknown-high-confidence', 'unknown-low-cost'])
})

test('equal evidence keeps the input order and never mutates the caller array', () => {
  const a = { provider: 'p', model: 'a', costClass: 'unknown', free: false, confidence: 'medium' }
  const b = { provider: 'p', model: 'b', costClass: 'unknown', free: false, confidence: 'medium' }
  const input = [a, b]
  const ranked = rankByCostConfidence(input)

  assert.deepEqual(ranked.map(c => c.model), ['a', 'b'], 'a stable tie keeps the incoming order')
  assert.deepEqual(input.map(c => c.model), ['a', 'b'], 'the sort must not reorder the caller array in place')
})
