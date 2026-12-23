/**
 * Dimension registry for hop scoring.
 *
 * Each dimension declares its own VALUE extraction, CONTINUOUS normalization in
 * [0,1] and CONFIDENCE. The scoring pipeline only iterates this array, so a new
 * evidence-backed dimension is one entry + one preset weight — no core formula,
 * plan reorder or fallback change. Dimensions with no data return null and stay
 * neutral (0.5, zero confidence); nothing is invented.
 *
 * TTFT (`latency`) and generation speed (`output`) are separate dimensions, and
 * cache hit is separate from cost.
 */
import { EVIDENCE_POLICY, rateLimitGate } from './hop-recovery.js'
import { quotaState } from './hop-quota.js'
import { TASK_ACTIVE_KINDS, shrinkWeights } from './task-weights.js'

export const NEUTRAL_SCORE = 0.5

function clamp01(value) {
  return Math.min(1, Math.max(0, value))
}

function confidenceFromSamples(samples, k) {
  const n = Number(samples)
  if (!Number.isFinite(n) || n <= 0) return 0
  return 1 - Math.exp(-n / k)
}

function blended(p50, p90) {
  const have50 = Number.isFinite(p50)
  const have90 = Number.isFinite(p90)
  if (!have50 && !have90) return undefined
  if (!have50) return p90
  if (!have90) return p50
  return 0.6 * p50 + 0.4 * p90
}

export const HOP_DIMENSIONS = Object.freeze([
  {
    id: 'latency', label: '首字延迟', weightKey: 'latency',
    score(ev, ctx) {
      // Cold-cache TTFT is the ordering source. `warmLatency` exists ONLY for
      // offline before/after replay; the request path never sets it.
      const source = ctx?.warmLatency ? ev?.latency : ev?.latencyCold
      const ms = blended(source?.p50, source?.p90)
      if (!Number.isFinite(ms) || ms <= 0) return null
      const ref = Number.isFinite(ctx?.latencyRefMs) && ctx.latencyRefMs > 0 ? ctx.latencyRefMs : 1500
      return clamp01(1 / (1 + ms / ref))
    },
    confidence(ev, ctx) {
      const source = ctx?.warmLatency ? ev?.latency : ev?.latencyCold
      // Insufficient cold samples -> low confidence, still NOT warmed up with
      // hot-cache rows (which would hide the cold-start penalty).
      return confidenceFromSamples(source?.samples, 6)
    },
  },
  {
    id: 'output', label: '输出速度', weightKey: 'output',
    score(ev, ctx) {
      const tps = blended(ev?.outputSpeed?.p50, ev?.outputSpeed?.p90)
      if (!Number.isFinite(tps) || tps <= 0) return null
      const ref = Number.isFinite(ctx?.tpsRef) && ctx.tpsRef > 0 ? ctx.tpsRef : 20
      return clamp01(tps / (tps + ref))
    },
    confidence(ev) { return confidenceFromSamples(ev?.outputSpeed?.samples, 6) },
  },
  {
    id: 'reliability', label: '可靠性', weightKey: 'reliability',
    score(ev) {
      if (!ev || (!Number.isFinite(ev.ok) && !Number.isFinite(ev.fail))) return null
      // clamp01(NaN) is NaN, which used to poison the whole hop score.
      const rate = Number(ev.successRate)
      return Number.isFinite(rate) ? clamp01(rate) : null
    },
    confidence(ev) {
      return confidenceFromSamples((Number(ev?.ok) || 0) + (Number(ev?.fail) || 0), 8)
    },
  },
  {
    id: 'cost', label: '成本', weightKey: 'cost',
    score(ev, ctx) {
      if (ev?.costKnown && Number.isFinite(ev.costUsd)) {
        const range = ctx?.costRange
        if (!range || !range.any) return NEUTRAL_SCORE
        if (!(range.hi > range.lo)) return ev.costUsd === 0 ? 1 : NEUTRAL_SCORE
        return clamp01((range.hi - ev.costUsd) / (range.hi - range.lo))
      }
      // No real price: the coarse model tier is only a relative ordering hint
      // (hop-scoring supplies it, and only when it spreads the candidate hops).
      const tier = ctx?.costTier?.get?.(ctx?.hopKey)
      const range = ctx?.costTierRange
      if (Number.isFinite(tier) && range?.any) return clamp01((range.hi - tier) / (range.hi - range.lo))
      return null
    },
    confidence(ev, ctx) {
      if (ev?.costKnown) return confidenceFromSamples(ev?.knownCostSamples, 3)
      // A name-derived hint is weak evidence: damp it well below measured cost.
      return Number.isFinite(ctx?.costTier?.get?.(ctx?.hopKey)) && ctx?.costTierRange?.any ? 0.35 : 0
    },
  },
  {
    id: 'cacheHit', label: '缓存命中', weightKey: 'cacheHit',
    score(ev) {
      const ratio = Number(ev?.cacheHitRatio)
      return Number.isFinite(ratio) ? clamp01(ratio) : null
    },
    confidence(ev) { return confidenceFromSamples(ev?.cacheSamples, 6) },
  },
  {
    id: 'capability', label: '能力', weightKey: 'capability',
    score(ev, ctx) {
      const value = ctx?.capability?.[ctx?.hopKey]
      return Number.isFinite(value) ? clamp01(value) : null
    },
    confidence(ev, ctx) {
      return Number.isFinite(ctx?.capability?.[ctx?.hopKey]) ? 1 : 0
    },
  },
  {
    id: 'recovery', label: '额度恢复', weightKey: 'recovery',
    score(ev, ctx) {
      if (!ev?.rateLimit) return null
      return rateLimitGate(ev.rateLimit, ctx?.now ?? Date.now()).recovery
    },
    confidence(ev) {
      const events = Number(ev?.rateLimit?.events) || 0
      return Math.min(1, 0.7 + 0.3 * confidenceFromSamples(events, 3))
    },
  },
  {
    id: 'quotaPace', label: '额度节奏', weightKey: 'quotaPace',
    score(ev, ctx) {
      // Disabled (null) when the ledger has no cooldown evidence: we never
      // invent a quota cap for a route.
      return quotaState(ev?.quotaPace, ctx?.now ?? Date.now())?.remaining ?? null
    },
    confidence(ev) {
      return confidenceFromSamples(ev?.quotaPace?.events, 3)
    },
  },
  {
    id: 'stability', label: '稳定性', weightKey: 'stability',
    score(ev) {
      const p50 = ev?.latency?.p50
      const p90 = ev?.latency?.p90
      if (!Number.isFinite(p50) || p50 <= 0 || !Number.isFinite(p90)) return null
      const dispersion = Math.max(0, (p90 - p50) / p50)
      return clamp01(1 / (1 + dispersion))
    },
    confidence(ev) { return confidenceFromSamples(ev?.latency?.samples, 8) },
  },
  {
    id: 'errorMix', label: '错误构成', weightKey: 'errorMix',
    score(ev) {
      const f = ev?.failures
      const limit = Number(f?.limitWeight) || 0
      const invalid = Number(f?.invalidWeight) || 0
      const other = Number(f?.otherFailWeight) || 0
      const total = limit + invalid + other
      if (!(total > 0)) return null
      // Transient limit errors are the least damaging; invalid requests weigh 3x.
      return clamp01((limit + 0.5 * other) / (limit + other + invalid * 3))
    },
    confidence(ev) {
      const f = ev?.failures
      const total = (Number(f?.limitWeight) || 0) + (Number(f?.invalidWeight) || 0)
        + (Number(f?.otherFailWeight) || 0)
      return confidenceFromSamples(total, 5)
    },
  },
  {
    id: 'freshness', label: '新鲜度', weightKey: 'freshness',
    score(ev, ctx) {
      if (!Number.isFinite(ev?.lastSeen)) return null
      const age = Math.max(0, (ctx?.now ?? Date.now()) - ev.lastSeen)
      return clamp01(Math.pow(0.5, age / EVIDENCE_POLICY.halfLifeMs))
    },
    confidence(ev) { return Number.isFinite(ev?.lastSeen) ? 1 : 0 },
  },
  {
    id: 'trend', label: '近期趋势', weightKey: 'trend',
    score(ev) {
      const t = ev?.trend
      if (!t || (Number(t.recentTotal) || 0) < 2 || (Number(t.priorTotal) || 0) < 2) return null
      const recent = (Number(t.recentOk) || 0) / Number(t.recentTotal)
      const prior = (Number(t.priorOk) || 0) / Number(t.priorTotal)
      return clamp01(0.5 + (recent - prior) / 2)
    },
    confidence(ev) {
      const t = ev?.trend
      return confidenceFromSamples((Number(t?.recentTotal) || 0) + (Number(t?.priorTotal) || 0), 10)
    },
  },
])

const DIMENSION_IDS = HOP_DIMENSIONS.map(d => d.id)

/** Strategy presets; every registry id is present and sums to 1. */
const HOP_WEIGHT_PRESETS = Object.freeze({
  balanced: {
    latency: 0.15, output: 0.10, reliability: 0.12, cost: 0.18, cacheHit: 0.10,
    capability: 0.07, recovery: 0.08, quotaPace: 0.06, stability: 0.06,
    errorMix: 0.04, freshness: 0.02, trend: 0.02,
  },
  'cost-first': {
    latency: 0.03, output: 0.02, reliability: 0.09, cost: 0.46, cacheHit: 0.11,
    capability: 0.04, recovery: 0.06, quotaPace: 0.09, stability: 0.03,
    errorMix: 0.03, freshness: 0.02, trend: 0.02,
  },
  'speed-first': {
    latency: 0.26, output: 0.21, reliability: 0.09, cost: 0.03, cacheHit: 0.07,
    capability: 0.06, recovery: 0.08, quotaPace: 0.07, stability: 0.06,
    errorMix: 0.03, freshness: 0.02, trend: 0.02,
  },
  'tier-first': {
    latency: 0.05, output: 0.03, reliability: 0.09, cost: 0.07, cacheHit: 0.07,
    capability: 0.42, recovery: 0.06, quotaPace: 0.08, stability: 0.04,
    errorMix: 0.03, freshness: 0.02, trend: 0.04,
  },
})

/**
 * Task-kind weight MULTIPLIERS on top of the strategy preset. Only weights
 * differ; the algorithm stays one implementation. These vectors are NOT applied
 * as-is: `resolveHopWeights` shrinks them toward the global vector by the
 * type's effective sample count and only for evidence-activated kinds.
 */
const TASK_WEIGHT_MULTIPLIERS = Object.freeze({
  general: {},
  longctx: { cacheHit: 1.6, latency: 0.8, cost: 0.9 },
  tool: { reliability: 1.3, errorMix: 1.8, capability: 1.2, latency: 0.8 },
  vision: { capability: 1.5, reliability: 1.2, latency: 1.2 },
  reasoning: { capability: 1.4, output: 1.4, cost: 0.7 },
  thrifty: { cost: 1.8, cacheHit: 1.2, latency: 0.6 },
})

/** Normalize a raw per-id value map over the registry; always sums to 1. */
function normalizedVector(values) {
  const out = {}
  let sum = 0
  for (const id of DIMENSION_IDS) {
    const value = Number(values[id])
    const safe = Number.isFinite(value) && value >= 0 ? value : 0
    out[id] = safe
    sum += safe
  }
  if (!(sum > 0)) return { ...HOP_WEIGHT_PRESETS.balanced }
  for (const id of DIMENSION_IDS) out[id] /= sum
  return out
}

/** Strategy preset + user overrides, with NO task multipliers. */
function globalWeights(strategy, raw) {
  const preset = HOP_WEIGHT_PRESETS[strategy] ?? HOP_WEIGHT_PRESETS.balanced
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const values = {}
  for (const id of DIMENSION_IDS) {
    const override = src[id]
    values[id] = Number.isFinite(override) && override >= 0 ? override : preset[id]
  }
  return normalizedVector(values)
}

/** This type's OWN vector (global × multipliers), still unshrunk. */
function applyTaskMultipliers(global, taskKind) {
  const multipliers = TASK_WEIGHT_MULTIPLIERS[taskKind] ?? {}
  if (Object.keys(multipliers).length === 0) return global
  const values = {}
  for (const id of DIMENSION_IDS) values[id] = global[id] * (multipliers[id] ?? 1)
  return normalizedVector(values)
}

/**
 * The type's own (unshrunk) weights. Exported for the replay report, which
 * evaluates "what if this type were validated" without activating it.
 */
export function taskWeightVector(strategy, raw, taskKind) {
  return applyTaskMultipliers(globalWeights(strategy, raw), taskKind)
}

/**
 * Resolve weights for every registered dimension. `hopWeights` (or the legacy
 * `weights`) may override individual ids; missing ids keep the strategy preset.
 *
 * Task kinds are EVIDENCE-GATED and SHRUNK:
 *   - a kind not listed in TASK_ACTIVE_KINDS gets the global vector verbatim
 *     (no replay evidence -> no effect);
 *   - an active kind is blended by λ = n/(n+1000), so small samples stay near
 *     global and only a large effective sample approaches its own vector.
 *
 * `opts.activeKinds` is a test/replay seam; production uses the constant.
 * Pure: no I/O, no per-request evidence reads.
 */
export function resolveHopWeights(strategy, raw, taskKind, opts = {}) {
  const global = globalWeights(strategy, raw)
  const active = Array.isArray(opts.activeKinds) ? opts.activeKinds : TASK_ACTIVE_KINDS
  if (!taskKind || !active.includes(taskKind)) return global
  const samples = Number(opts.samples)
  if (!(samples > 0)) return global
  return shrinkWeights(global, applyTaskMultipliers(global, taskKind), samples)
}

export default { HOP_DIMENSIONS, NEUTRAL_SCORE, resolveHopWeights, taskWeightVector }
