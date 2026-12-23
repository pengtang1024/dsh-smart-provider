/**
 * Hop scoring pipeline + shared hop-group reorder.
 *
 * Dimensions live in hop-dimensions.js (registry); this module only:
 *   1. iterates the registry and shrinks each dimension by its confidence;
 *   2. combines them with the shared HARD-FAIL aggregation (40% weighted sum +
 *      60% worst evidenced dimension) so one bad dimension is not compensated
 *      away by the others;
 *   3. HARD-EXCLUDES hops still inside their rate-limit recovery window;
 *   4. reorders hop groups while preserving order inside a group and on ties.
 *
 * The same functions are used by the implicit pool path, the explicit/config-
 * chain path and the discovered fallback round, so there is ONE execution path.
 */
import { HOP_DIMENSIONS, NEUTRAL_SCORE, resolveHopWeights, taskWeightVector } from './hop-dimensions.js'
import { rateLimitGate } from './hop-recovery.js'
import { priceFor, PRICE_TIER_PROXY } from './pricing.js'

export { HOP_DIMENSIONS, NEUTRAL_SCORE, resolveHopWeights, taskWeightVector }
export { TASK_SHRINK_SAMPLES, TASK_ACTIVE_KINDS, taskShrinkFactor, shrinkWeights } from './task-weights.js'

function clamp01(value) {
  return Math.min(1, Math.max(0, value))
}

/** Known-cost range for cost normalization (unknown prices never enter). */
function costRangeOf(groups, evidence) {
  let lo = Infinity
  let hi = -Infinity
  for (const group of groups) {
    const ev = evidence?.[group.hopKey]
    if (ev?.costKnown !== true || !Number.isFinite(ev.costUsd)) continue
    lo = Math.min(lo, ev.costUsd)
    hi = Math.max(hi, ev.costUsd)
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: 0, hi: 0, any: false }
  return { lo, hi, any: true }
}

/**
 * Relative cost per hop when NO group has a known price, taken from the model
 * id's coarse tier. Ordering only: it is never a money figure and never a free
 * declaration ('free'-looking ids are left out, since a name is not a signal).
 * Without it a cost-first strategy would weigh a neutral constant for every
 * hop whenever the price table has no row for the routes.
 */
function tierCostOf(groups) {
  const map = new Map()
  for (const group of groups) {
    const rest = String(group.hopKey).replace(/^hop:/, '')
    const slash = rest.indexOf('/')
    if (slash <= 0) continue
    const price = priceFor(rest.slice(0, slash), rest.slice(slash + 1))
    // A REAL zero-price row is genuinely free and must order first; a 'free'
    // that comes from the model NAME is a guess and stays excluded.
    const realZero = price.known === true
      && ['input', 'output', 'cacheRead', 'cacheWrite'].every(key => Number(price[key] ?? 0) === 0)
    const value = realZero
      ? PRICE_TIER_PROXY.free
      : price.priceTier === 'free' ? undefined : PRICE_TIER_PROXY[price.priceTier]
    if (Number.isFinite(value)) map.set(group.hopKey, value)
  }
  return map
}

/** Min/max over a map of relative tier costs; `any` is false when flat. */
function tierRangeOf(map) {
  let lo = Infinity
  let hi = -Infinity
  for (const value of map.values()) {
    lo = Math.min(lo, value)
    hi = Math.max(hi, value)
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: 0, hi: 0, any: false }
  return { lo, hi, any: hi > lo }
}

export const DEAD_ROUTE_MIN_SAMPLES = 8

/**
 * Evidence-based "proven dead" verdict for a hop. Uses ONLY ledger fields:
 *   - invalid-request failures dominate the failure mix (>=60% with >=5 fails),
 *   - never succeeded with enough failures (>=8),
 *   - raw success rate <10% with enough samples (>=8).
 * An open rate-limit window is handled separately by the hard gate (excluded).
 * Small samples never kill a route.
 */
export function hopDeadReason(ev, now = Date.now()) {
  if (!ev) return null
  const ok = Number(ev.ok) || 0
  const fail = Number(ev.fail) || 0
  const samples = ok + fail
  const f = ev.failures ?? {}
  const limit = Number(f.limitWeight) || 0
  const invalid = Number(f.invalidWeight) || 0
  const other = Number(f.otherFailWeight) || 0
  const failTotal = limit + invalid + other
  if (failTotal >= 5 && invalid / failTotal >= 0.6) return 'invalid-request'
  if (samples >= DEAD_ROUTE_MIN_SAMPLES && ok === 0) return 'never-succeeded'
  // Rate from the decayed successRate when the caller has it (buildHopEvidence
  // always does): a hop that failed a lot but is succeeding NOW is not dead.
  // Raw ok/samples made `now` a parameter that nothing ever used.
  const rate = Number.isFinite(ev.successRate) ? ev.successRate : (samples > 0 ? ok / samples : 0)
  if (samples >= DEAD_ROUTE_MIN_SAMPLES && rate < 0.1) return 'low-success'
  return null
}

/**
 * Score ONE hop. Returns every dimension's raw/normalized/confidence/weight/
 * contribution so the final order is explainable, plus the rate-limit gate.
 * Dimensions without evidence contribute neutral 0.5 with zero confidence.
 *
 * @param {string} hopKey `hop:provider/model`
 * @param {Record<string,object>|undefined} evidence
 * @param {object} cfg ranking config (strategy / hopWeights / weights)
 * @param {object} [ctx] {now?, costRange?, capability?, latencyRefMs?, tpsRef?}
 */
export function scoreHop(hopKey, evidence, cfg, ctx = {}) {
  const ev = evidence?.[hopKey]
  const now = Number.isFinite(ctx?.now) ? ctx.now : Date.now()
  const gate = rateLimitGate(ev?.rateLimit, now)
  const weights = ctx.weights
    ?? resolveHopWeights(cfg?.hopStrategy ?? cfg?.strategy, cfg?.hopWeights, cfg?.taskKind, {
      samples: cfg?.taskSamples?.[cfg?.taskKind],
    })
  const dimCtx = { ...ctx, now, hopKey }
  let total = 0
  let worst = Infinity
  const dimensions = {}
  for (const dimension of HOP_DIMENSIONS) {
    const raw = ev ? dimension.score(ev, dimCtx) : null
    const confidence = raw === null ? 0 : clamp01(dimension.confidence(ev, dimCtx))
    const value = raw === null ? NEUTRAL_SCORE
      : NEUTRAL_SCORE + (clamp01(raw) - NEUTRAL_SCORE) * confidence
    const weight = weights[dimension.id] ?? 0
    const contribution = weight * value
    total += contribution
    // A dimension the caller weighted to ZERO must not dominate through the
    // worst-of term: hardFail gives that term 60% of the final score, so a
    // disabled dimension would otherwise still decide the order.
    if (confidence > 0 && weight > 0) worst = Math.min(worst, value)
    dimensions[dimension.id] = { raw, confidence, value, weight, contribution }
  }
  const linear = clamp01(total)
  const aggregate = Number.isFinite(worst)
    ? clamp01(0.4 * linear + 0.6 * worst)
    : linear
  return {
    hopKey,
    score: gate.gated ? 0 : aggregate,
    gated: gate.gated,
    gate,
    aggregate: { linear, worst: Number.isFinite(worst) ? worst : null },
    dimensions,
  }
}

function entryHopKey(entry) {
  const account = entry?.account
  const provider = account?.provider ?? entry?.hop?.provider
  const model = entry?.model ?? entry?.hop?.model
  if (typeof provider !== 'string' || provider === '') return undefined
  if (typeof model !== 'string' || model === '') return undefined
  return `hop:${provider}/${model}`
}

function entryPriority(entry) {
  const value = entry?.account?.ranking?.priority
  return Number.isFinite(value) ? value : 0
}

/**
 * Reorder hop groups by evidence score, preserving order inside each group and
 * on ties. Hops inside an OPEN rate-limit recovery window are removed entirely
 * (hard exclusion), never scored low and retried. If every group is gated the
 * result is empty so the caller can move to another discovery/fallback tier.
 *
 * Hard `priority` stays a user intent layer: lowest priority first, evidence
 * sorts inside that layer. Disabled/legacy or no evidence is a stable no-op.
 */
export function rankHopGroups(entries, cfg, ctx = {}) {
  if (!Array.isArray(entries)) return []
  // The hop layer's own strategy: with two-layer routing `cfg.strategy` is the
  // account layer's `custom`, so the legacy short-circuit must read the same
  // field the weights do.
  const hopStrategy = cfg?.hopStrategy ?? cfg?.strategy
  if (cfg?.enabled !== true || hopStrategy === 'legacy') return [...entries]
  const evidence = cfg.hopEvidence
  if (!evidence || typeof evidence !== 'object' || Object.keys(evidence).length === 0) {
    return [...entries]
  }

  const now = Number.isFinite(ctx.now) ? ctx.now : Date.now()
  const groups = new Map()
  entries.forEach((entry, index) => {
    const hopKey = entryHopKey(entry) ?? `__no_hop_${index}`
    let group = groups.get(hopKey)
    if (!group) {
      group = { hopKey, first: index, entries: [], priority: Infinity }
      groups.set(hopKey, group)
    }
    group.entries.push(entry)
    group.priority = Math.min(group.priority, entryPriority(entry))
  })

  const list = [...groups.values()]
  const costRange = ctx.costRange ?? costRangeOf(list, evidence)
  // Real prices always win; the tier proxy only fills a completely unknown
  // cost space, and only when it actually spreads the groups.
  const costTier = costRange.any ? null : tierCostOf(list)
  const costTierRange = costTier ? tierRangeOf(costTier) : null
  // Only the hop vector belongs here: `cfg.weights` is the ACCOUNT 4-factor
  // vector (cost/speed/tier/load), and feeding it in silently replaced the
  // hop presets (it shares the id 'cost' but nothing else).
  const weights = resolveHopWeights(cfg?.hopStrategy ?? cfg?.strategy, cfg?.hopWeights, cfg?.taskKind, {
    samples: cfg?.taskSamples?.[cfg?.taskKind],
  })
  const scored = list.map(group => ({
    group,
    result: scoreHop(group.hopKey, evidence, cfg, {
      ...ctx, now, costRange, weights,
      ...(costTierRange?.any ? { costTier, costTierRange } : {}),
    }),
  }))
  const available = scored.filter(item => item.result.gated !== true)
  // Dead-route eviction from the main chain. Small samples never qualify.
  // SAFETY VALVE: if every remaining hop is dead, keep them (non-empty chain)
  // rather than handing the request an empty plan.
  const healthy = available.filter(item =>
    hopDeadReason(evidence[item.group.hopKey], now) === null)
  const use = healthy.length > 0 ? healthy : available
  if (use.length === 0) return []

  // Schema default is `hard` (normalizeRankingConfig); `soft` means priority is
  // ONLY a tie-break, never a primary key.
  const hard = cfg.priorityMode !== 'soft'
  use.sort((a, b) => {
    if (hard && a.group.priority !== b.group.priority) return a.group.priority - b.group.priority
    if (b.result.score !== a.result.score) return b.result.score - a.result.score
    if (!hard && a.group.priority !== b.group.priority) return a.group.priority - b.group.priority
    return a.group.first - b.group.first
  })
  // Diagnostic hook (shadow decision log): the caller may persist what was
  // scored and in which final order. A sink error must never break routing.
  if (typeof ctx.onRanked === 'function') {
    try {
      ctx.onRanked(use.map(item => ({
        hopKey: item.group.hopKey,
        score: item.result.score,
        gated: item.result.gated,
        dimensions: item.result.dimensions,
      })), {
        // The strategy the hop layer actually used: with two-layer routing
        // `cfg.strategy` is the account layer's `custom`, and replaying the
        // decision under that name would resolve the balanced vector instead.
        strategy: cfg.hopStrategy ?? cfg.strategy,
        taskKind: cfg.taskKind,
      })
    } catch { /* diagnostics are best effort */ }
  }
  return use.flatMap(item => item.group.entries)
}

/** Convenience wrapper for a bare hop list (discovered fallback round). */
export function rankHopList(hops, cfg, ctx = {}) {
  if (!Array.isArray(hops)) return []
  const now = Number.isFinite(ctx.now) ? ctx.now : Date.now()
  const entries = hops.map((hop, index) => ({
    account: { provider: hop?.provider, models: hop?.model ? [hop.model] : [] },
    model: hop?.model,
    hop,
    index,
  }))
  return rankHopGroups(entries, { ...cfg, enabled: true }, { ...ctx, now })
    .map(entry => entry.hop)
}

export default { scoreHop, rankHopGroups, rankHopList, HOP_DIMENSIONS, NEUTRAL_SCORE, resolveHopWeights }
