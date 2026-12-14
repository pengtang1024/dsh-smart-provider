/**
 * Model-level price evidence normalization (offline, pure, no I/O).
 *
 * Design source: .agents/plans/2026-12-14-model-level-free-routing.md §4.2/§4.3/§5.1.
 * The unit of judgement is one `(provider, model)` tuple, never a provider: the
 * same provider can serve free, paid and unknown models at once. This module is
 * the single place that turns loose evidence into a declared cost class:
 *
 *   free    — only a measured zero (probe verdict free, a real zero-price row, a
 *             published zero provider price), a declared zero multiplier /
 *             `costModel=free`, or a zero model-official price (declared).
 *   paid    — hard paid evidence wins over every free signal (paid veto), or a
 *             trusted positive price with no free evidence at all.
 *   unknown — everything else, including third-party 'possible' prices: an
 *             estimate is never dressed up as free.
 *
 * It is deliberately dependency-light: the ONLY import is freeSignal(), and no
 * file, network, clock or registry is touched. Price rows reach it through the
 * `evidence.price` field the caller already resolved (lib/pricing.js owns the
 * table lookup), so the module stays a pure leaf testable with plain literals.
 *
 * Rule version is shared with the decision log so a stored decision can be
 * traced back to the classifier that produced it.
 */

import { freeSignal } from './free-policy.js'

export const PRICE_EVIDENCE_RULE_VERSION = 'price-evidence-v1'

/** Declared cost classes; `status` and `costClass` are always one of these. */
export const COST_CLASSES = Object.freeze(['free', 'paid', 'unknown'])

/** Price provenance (§4.2): who published this number. */
export const PRICE_CLASSES = Object.freeze([
  'model-official', 'provider-official', 'user-table', 'third-party', 'derived',
])

/** Evidence confidence ladder, strongest first. */
export const PRICE_CONFIDENCE = Object.freeze(['confirmed', 'high', 'medium', 'low'])

const UNIT_DEFAULT = 'usd-per-million-tokens'

/** Default confidence per provenance: an official list price is data, a guess is not. */
const DEFAULT_CONFIDENCE = Object.freeze({
  'model-official': 'high',
  'provider-official': 'high',
  'user-table': 'high',
  'third-party': 'medium',
  derived: 'low',
})

/** Relative half-width used when the caller gives neither errorRate nor bounds. */
const CONFIDENCE_SPREAD = Object.freeze({ confirmed: 0, high: 0.05, medium: 0.2, low: 0.5 })

/** How far two official prices may drift before they are reported as a conflict. */
const CONFLICT_TOLERANCE = 0.01

/** Provenance that may establish PAID on its own (a third-party guess may not). */
const TRUSTED_FOR_PAID = Object.freeze(['provider-official', 'user-table', 'model-official'])

/** Provenance whose explicit zero may grant free (§4.3: only a REAL zero price). */
const TRUSTED_FOR_ZERO = Object.freeze(['provider-official', 'model-official'])

const KIND_ALIASES = Object.freeze({
  model: 'model-official', 'model-official': 'model-official', modelofficial: 'model-official',
  provider: 'provider-official', 'provider-official': 'provider-official', providerofficial: 'provider-official',
  user: 'user-table', 'user-table': 'user-table', usertable: 'user-table',
  third: 'third-party', 'third-party': 'third-party', thirdparty: 'third-party',
  derived: 'derived',
})

const LEVEL_RANK = Object.freeze({ measured: 0, declared: 1, weak: 2, none: 3 })
const COST_RANK = Object.freeze({ free: 0, unknown: 1, paid: 2 })
const CONFIDENCE_RANK = Object.freeze({ confirmed: 0, high: 1, medium: 2, low: 3, none: 4 })

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function firstNumber(obj, keys) {
  for (const key of keys) {
    const value = finiteNumber(obj[key])
    if (value !== null) return value
  }
  return null
}

function clamp01(value) {
  if (value === null) return null
  return Math.min(1, Math.max(0, value))
}

function normalizeKind(value, fallback) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return KIND_ALIASES[key] ?? fallback
}

/** 'usd/mtok' and 'USD per 1M tokens' are the same unit, not a conflict. */
function normalizeUnit(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (text === '') return UNIT_DEFAULT
  if (/mtok|million/.test(text)) return UNIT_DEFAULT
  if (/per[-_ ]?token|\/token/.test(text)) return 'usd-per-token'
  return text
}

function confidenceRank(confidence) {
  return CONFIDENCE_RANK[confidence] ?? CONFIDENCE_RANK.none
}

/** One step weaker, never below 'low': used when evidence has to be degraded. */
function lowerConfidence(confidence) {
  const index = PRICE_CONFIDENCE.indexOf(confidence)
  if (index < 0) return 'low'
  return PRICE_CONFIDENCE[Math.min(index + 1, PRICE_CONFIDENCE.length - 1)]
}

/**
 * Normalize ONE price-evidence record into {kind, value, unit, confidence,
 * errorRate?, lowerBound, upperBound, mapping?, observedAt?, expiresAt?}.
 * Accepts a bare number (a derived value) or `{value|usdPerMillionTokens|
 * usdPerToken|price, source|kind|class, confidence, errorRate|mappingUncertainty,
 * lowerBound, upperBound, unit, mapping, observedAt, expiresAt}`. A missing,
 * negative or non-finite value is NOT evidence and normalizes to null — never
 * to 0.
 *
 * @param {unknown} raw
 * @param {string} [kindHint] fallback provenance
 * @returns {null|object}
 */
export function normalizePriceEvidence(raw, kindHint) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null
    return buildEvidence(normalizeKind(kindHint, 'derived'), raw, {})
  }
  const source = asObject(raw)
  if (!source) return null
  const value = firstNumber(source, ['value', 'usdPerMillionTokens', 'usdPerToken', 'price'])
  if (value === null || value < 0) return null
  const kind = normalizeKind(source.kind ?? source.class ?? source.source,
    normalizeKind(kindHint, 'derived'))
  return buildEvidence(kind, value, source)
}

function buildEvidence(kind, value, source) {
  const confidence = PRICE_CONFIDENCE.includes(source.confidence)
    ? source.confidence : DEFAULT_CONFIDENCE[kind]
  const errorRate = clamp01(firstNumber(source, ['errorRate', 'mappingUncertainty']))
  // A caller-declared errorRate wins over the confidence-derived spread;
  // explicit bounds win over both — they are the caller's own measurement.
  const spread = errorRate ?? CONFIDENCE_SPREAD[confidence]
  const lower = firstNumber(source, ['lowerBound', 'lower']) ?? value * (1 - spread)
  const upper = firstNumber(source, ['upperBound', 'upper']) ?? value * (1 + spread)
  return {
    kind,
    source: kind,
    value,
    unit: normalizeUnit(source.unit),
    confidence,
    ...(errorRate === null ? {} : { errorRate }),
    lowerBound: Math.max(0, Math.min(lower, value)),
    upperBound: Math.max(upper, value),
    ...(typeof source.mapping === 'string' && source.mapping !== '' ? { mapping: source.mapping } : {}),
    ...(typeof source.observedAt === 'string' ? { observedAt: source.observedAt } : {}),
    ...(typeof source.expiresAt === 'string' ? { expiresAt: source.expiresAt } : {}),
  }
}

/** Widen an entry's interval to at least `extra` relative error, never narrow it. */
function widen(entry, extra) {
  const spread = Math.max(extra ?? 0, CONFIDENCE_SPREAD[entry.confidence] ?? 0)
  return {
    ...entry,
    lowerBound: Math.max(0, Math.min(entry.lowerBound, entry.value * (1 - spread))),
    upperBound: Math.max(entry.upperBound, entry.value * (1 + spread)),
  }
}

/**
 * §4.1/§4.2: keep the model-official baseline and the provider-official calling
 * price side by side — the returned `modelOfficial` / `providerOfficial` are the
 * caller's own records, never rewritten — and derive ONE effective estimate for
 * cost ordering. The provider price is the runtime cost; a missing provider
 * price falls back to the model baseline with a weaker confidence and a wider
 * interval. A gap between two comparable official prices is reported as
 * `conflict` instead of silently letting one overwrite the other.
 *
 * @param {unknown} modelOfficial model-vendor list price
 * @param {unknown} providerOfficial provider's own price for this model
 * @param {{errorRate?:number, mappingUncertainty?:number}} [options]
 * @returns {{modelOfficial:unknown, providerOfficial:unknown,
 *   effective:{value:number, source:string, confidence:string,
 *     lowerBound:number, upperBound:number}|null,
 *   conflict:boolean, derived:boolean, notes:string[]}}
 */
export function mergePriceEvidence(modelOfficial, providerOfficial, options) {
  const opts = asObject(options) ?? {}
  const model = normalizePriceEvidence(modelOfficial, 'model-official')
  const provider = normalizePriceEvidence(providerOfficial, 'provider-official')
  const uncertainty = clamp01(firstNumber(opts, ['errorRate', 'mappingUncertainty']))
  const notes = []
  let conflict = false
  let comparable = true
  if (model && provider) {
    comparable = model.unit === provider.unit
    if (!comparable) notes.push('official prices use different units; not directly comparable')
    const scale = Math.max(Math.abs(model.value), Math.abs(provider.value))
    if (comparable && scale > 0) {
      conflict = Math.abs(model.value - provider.value) / scale > CONFLICT_TOLERANCE
    }
    if (conflict) {
      notes.push(`model-official ${model.value} vs provider-official ${provider.value}: billing uses the provider price, the model price stays the cross-provider baseline`)
    }
  }
  let effective = null
  let derived = false
  if (provider) {
    // Two official sources that disagree, an incomparable unit or a declared
    // conversion error all cost one confidence step — the estimate itself stays.
    const weakened = conflict || !comparable || (uncertainty ?? 0) > 0
    const base = weakened ? { ...provider, confidence: lowerConfidence(provider.confidence) } : provider
    effective = widen(base, uncertainty)
  } else if (model) {
    derived = true
    notes.push('no provider-official price; the model-official baseline is a derivation, not this route\'s bill')
    effective = widen({ ...model, confidence: lowerConfidence(model.confidence) }, uncertainty)
  } else {
    notes.push('no official price evidence')
  }
  // The two source records are returned EXACTLY as the caller supplied them —
  // neither may overwrite or reshape the other (§4.1). Only the derived
  // `effective` estimate is a normalized structure.
  return {
    modelOfficial: modelOfficial ?? null,
    providerOfficial: providerOfficial ?? null,
    effective: effective === null ? null : {
      value: effective.value,
      source: effective.kind,
      confidence: effective.confidence,
      lowerBound: effective.lowerBound,
      upperBound: effective.upperBound,
    },
    conflict,
    derived,
    notes,
  }
}

function pickKind(bundle, kind) {
  for (const entry of bundle) {
    const normalized = normalizePriceEvidence(entry, kind)
    if (normalized && normalized.kind === kind) return normalized
  }
  return null
}

function toEffective(entry) {
  return entry === null ? null : {
    value: entry.value,
    source: entry.kind,
    confidence: entry.confidence,
    lowerBound: entry.lowerBound,
    upperBound: entry.upperBound,
    unit: entry.unit,
  }
}

/**
 * The one comparison figure every candidate gets. Priority: the merged
 * effective estimate (provider-official first), then an explicit user-table
 * figure, then a real pricing-table row blended as `(input + output) / 2 * 1e6`.
 * That blend is an ORDERING reference, not a bill — ledger billing stays
 * lib/pricing.js estimateCost()'s job. A third-party/derived price is the last
 * resort and only ever produces an UNKNOWN class.
 */
function effectiveEstimate(merge, userOfficial, row, possible) {
  if (merge.effective) return merge.effective
  if (userOfficial) return toEffective(userOfficial)
  const table = asObject(row)
  if (table && table.known === true && table.estimated !== true) {
    const input = Number(table.input ?? 0)
    const output = Number(table.output ?? 0)
    if (Number.isFinite(input) && Number.isFinite(output)) {
      const value = ((Math.max(0, input) + Math.max(0, output)) / 2) * 1e6
      return { value, source: 'user-table', confidence: 'high', lowerBound: value, upperBound: value, unit: UNIT_DEFAULT }
    }
  }
  return toEffective(possible)
}

function makeResult(base, costClass, confidence, extra) {
  const estimate = extra.estimate ?? null
  return {
    provider: base.provider,
    model: base.model,
    status: costClass,
    costClass,
    free: costClass === 'free',
    level: extra.level ?? base.level,
    confidence,
    costEstimate: estimate === null ? null : estimate.value,
    costEstimateUnit: estimate === null ? UNIT_DEFAULT : (estimate.unit ?? UNIT_DEFAULT),
    lowerBound: estimate === null ? null : estimate.lowerBound,
    upperBound: estimate === null ? null : estimate.upperBound,
    source: extra.source ?? base.source,
    evidence: base.evidence,
    modelOfficial: base.merge.modelOfficial,
    providerOfficial: base.merge.providerOfficial,
    derived: extra.derived === true,
    paidVeto: extra.paidVeto === true,
    conflict: base.merge.conflict === true,
    reason: extra.reason ?? '',
  }
}

/**
 * §5.1: classify ONE `(provider, model)` route into free / paid / unknown.
 *
 * Evidence fields (all optional, all caller-supplied — this module never
 * fetches anything): `probeVerdict`, `multiplier`/`priceMultiplier`,
 * `costModel`, `price` (a real pricing-table row, exact tuple only), `billing`
 * (L1 ledger projection), `modelOfficial`, `providerOfficial`, `userOfficial`,
 * `prices` (an array of any of those price records), `mappingUncertainty` /
 * `errorRate`, `requireReal` (drop the weak name-only signal, SPEC C4).
 *
 * Hard paid evidence always wins: probe `metered`, a paid ledger row, a real
 * positive price row, and a positive provider-official / user-table price. A
 * model-official price alone cannot veto a provider's zero price (it is a
 * cross-provider baseline); it only rules out 'free' when nothing cheaper
 * exists. `unknown` never claims free, and neither does a third-party price.
 *
 * @param {string|undefined} provider
 * @param {string|undefined} model
 * @param {object} [evidence]
 * @returns {{provider:string|null, model:string|null,
 *   status:'free'|'paid'|'unknown', costClass:'free'|'paid'|'unknown',
 *   free:boolean, level:'measured'|'declared'|'weak'|'none',
 *   confidence:'confirmed'|'high'|'medium'|'low'|'none',
 *   costEstimate:number|null, costEstimateUnit:string,
 *   lowerBound:number|null, upperBound:number|null, source:string,
 *   evidence:string, modelOfficial:unknown, providerOfficial:unknown,
 *   derived:boolean, paidVeto:boolean, conflict:boolean, reason:string}}
 */
export function classifyRouteCost(provider, model, evidence) {
  const input = asObject(evidence) ?? {}
  const bundle = Array.isArray(input.prices) ? input.prices : []
  const modelEntry = normalizePriceEvidence(input.modelOfficial, 'model-official')
    ?? pickKind(bundle, 'model-official')
  const providerEntry = normalizePriceEvidence(input.providerOfficial, 'provider-official')
    ?? pickKind(bundle, 'provider-official')
  const userEntry = normalizePriceEvidence(input.userOfficial, 'user-table')
    ?? pickKind(bundle, 'user-table')
  const possible = pickKind(bundle, 'third-party') ?? pickKind(bundle, 'derived')
  const merge = mergePriceEvidence(modelEntry, providerEntry,
    { errorRate: input.mappingUncertainty ?? input.errorRate })
  const signal = freeSignal({
    provider,
    model,
    probeVerdict: input.probeVerdict,
    multiplier: input.multiplier,
    priceMultiplier: input.priceMultiplier,
    costModel: input.costModel,
    price: asObject(input.price),
    billing: asObject(input.billing),
  })
  const base = {
    provider: typeof provider === 'string' ? provider : null,
    model: typeof model === 'string' ? model : null,
    level: signal.level,
    source: signal.source,
    evidence: signal.evidence,
    merge,
  }
  const estimate = effectiveEstimate(merge, userEntry, input.price, possible)

  // 1. Paid veto — freeSignal's hard branch (probe metered / paid ledger / real
  //    positive row) plus a positive provider or user-table price. Nothing
  //    below can override it, including a measured free verdict.
  const signalVeto = signal.level === 'none'
    && (signal.source === 'probe' || signal.source === 'price' || signal.source === 'billing')
  const pricedVeto = [providerEntry, userEntry].find(entry => entry && entry.value > 0) ?? null
  if (signalVeto || pricedVeto) {
    return makeResult(base, 'paid', signalVeto
      ? (signal.source === 'probe' || signal.source === 'price' ? 'confirmed' : 'high')
      : pricedVeto.confidence, {
      estimate,
      source: signalVeto ? signal.source : pricedVeto.kind,
      paidVeto: true,
      reason: signalVeto ? signal.evidence
        : `${pricedVeto.kind} price ${pricedVeto.value} is positive (paid veto)`,
    })
  }

  // 2. A published zero from the provider itself is a measured free price.
  if (providerEntry && providerEntry.value === 0) {
    return makeResult(base, 'free', 'high', {
      estimate, level: 'measured', source: 'provider-official',
      reason: 'provider-official price is zero',
    })
  }

  // 3. The shared free policy: probe free / real zero row (measured), multiplier
  //    0 / costModel free (declared), model name (weak).
  const requireReal = input.requireReal === true
  if (signal.free && !(requireReal && signal.level === 'weak')) {
    const level = signal.level
    const confidence = level === 'measured'
      ? (signal.source === 'probe' ? 'confirmed' : 'high')
      : level === 'declared' ? 'high' : 'low'
    return makeResult(base, 'free', confidence, {
      estimate, level, source: signal.source, reason: signal.evidence,
    })
  }

  // 4. A trusted positive price with no free evidence at all: paid, it just was
  //    not caught by the veto branch (e.g. only the model-official baseline).
  if (estimate && estimate.value > 0 && TRUSTED_FOR_PAID.includes(estimate.source)) {
    return makeResult(base, 'paid', estimate.confidence, {
      estimate,
      source: estimate.source,
      derived: merge.derived,
      reason: `${estimate.source} price ${estimate.value} is positive`,
    })
  }

  // 5. A zero model-official price is a declaration, not a measurement here.
  if (estimate && estimate.value === 0 && TRUSTED_FOR_ZERO.includes(estimate.source)) {
    return makeResult(base, 'free', 'low', {
      estimate, level: 'declared', source: estimate.source, derived: merge.derived,
      reason: `${estimate.source} price is zero`,
    })
  }

  // 6. Everything else stays unknown — a third-party or derived price is a
  //    possible price, so it can carry an estimate but never a class.
  return makeResult(base, 'unknown', 'none', {
    estimate,
    source: 'none',
    derived: merge.derived,
    reason: signal.free ? 'weak free signal dropped (requireReal)' : 'no usable price evidence',
  })
}

/**
 * The class alone, for callers that only branch on it. Accepts either a tuple
 * plus evidence, or an already-classified result object.
 */
export function costClassOf(providerOrResult, model, evidence) {
  const result = asObject(providerOrResult)
  const status = result ? (result.costClass ?? result.status) : undefined
  if (COST_CLASSES.includes(status)) return status
  return classifyRouteCost(providerOrResult, model, evidence).costClass
}

function asClassified(item) {
  const hop = asObject(item) ?? {}
  if (COST_CLASSES.includes(hop.costClass ?? hop.status)) return hop
  return classifyRouteCost(hop.provider, hop.model, hop.evidence ?? hop)
}

function expectedCost(item) {
  const known = finiteNumber(item.costEstimate) ?? finiteNumber(item.expectedCost)
  return known === null ? Infinity : known
}

/**
 * §4.3 ordering: free (measured > declared > weak) → unknown → paid.
 * Inside unknown: policy-driven ordering (default cost-first), a null cost last.
 * Inside paid: expected cost first. Equal evidence keeps the input order (the
 * sort is stable and never breaks ties on names), so the caller's discovery
 * order still decides. Never mutates the input array.
 */
function normalizedPolicy(policy) {
  return ['cost-first', 'confidence-first', 'speed-first', 'load-first'].includes(policy)
    ? policy : 'cost-first'
}

function policyValue(item, policy) {
  if (policy === 'speed-first') {
    return finiteNumber(item.expectedSpeed) ?? finiteNumber(item.speed) ?? finiteNumber(item.latency) ?? Infinity
  }
  if (policy === 'load-first') {
    return finiteNumber(item.expectedLoad) ?? finiteNumber(item.load) ?? Infinity
  }
  return null
}

export function compareCostConfidence(a, b, policy) {
  const left = asClassified(a)
  const right = asClassified(b)
  const ordering = normalizedPolicy(policy)
  const classDelta = COST_RANK[left.costClass] - COST_RANK[right.costClass]
  if (classDelta !== 0) return classDelta
  if (left.costClass === 'free') {
    const levelDelta = (LEVEL_RANK[left.level] ?? LEVEL_RANK.none)
      - (LEVEL_RANK[right.level] ?? LEVEL_RANK.none)
    if (levelDelta !== 0) return levelDelta
  }
  if (left.costClass === 'paid') {
    const paidDelta = expectedCost(left) - expectedCost(right)
    if (paidDelta !== 0) return paidDelta
  }
  const compareConfidence = () => confidenceRank(left.confidence) - confidenceRank(right.confidence)
  const compareCost = () => expectedCost(left) - expectedCost(right)
  const comparePolicyValue = () => policyValue(left, ordering) - policyValue(right, ordering)
  // Lower rank means stronger confidence, so normal subtraction places
  // high/confirmed before medium/low.
  const deltas = ordering === 'confidence-first'
    ? [compareConfidence(), compareCost()]
    : ordering === 'speed-first' || ordering === 'load-first'
      ? [comparePolicyValue(), compareCost(), compareConfidence()]
      : [compareCost(), compareConfidence()]
  for (const delta of deltas) {
    if (delta !== 0) return delta
  }
  return 0
}

/**
 * Sort candidates cost-first. Each item may be a classified result or a hop
 * `{provider, model, evidence}` / a bare evidence object; raw hops come back as
 * enriched copies, so no caller object is mutated or re-tagged.
 */
export function rankByCostConfidence(candidates, policy) {
  if (!Array.isArray(candidates)) return []
  return candidates.map(asClassified).sort((a, b) => compareCostConfidence(a, b, policy))
}

/**
 * Degradation contract (§5.4): free first; unknown only when the caller allows
 * it (`allowUnknownFallback === true`); paid only when the caller explicitly
 * allows it (`allowPaidFallback === true`). The returned candidate keeps its own
 * costClass — a degraded pick is never relabelled free. Undefined when nothing
 * is allowed, so a caller records 'no free candidate' instead of guessing.
 */
export function selectCostFallback(candidates, options) {
  const opts = asObject(options) ?? {}
  const ranked = rankByCostConfidence(candidates)
  const free = ranked.find(candidate => candidate.costClass === 'free')
  if (free) return free
  if (opts.allowUnknownFallback === true) {
    const unknown = ranked.find(candidate => candidate.costClass === 'unknown')
    if (unknown) return unknown
  }
  if (opts.allowPaidFallback === true) {
    return ranked.find(candidate => candidate.costClass === 'paid')
  }
  return undefined
}

/** Backward-compatible name used by early callers; unlike selectCostFallback it
 * returns null for an unavailable fallback. */
export function selectCheapestCandidate(candidates, options) {
  return selectCostFallback(candidates, options) ?? null
}
