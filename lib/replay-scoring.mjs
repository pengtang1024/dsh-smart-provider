/**
 * Offline replay algorithms + metrics. NEVER imported by the request path.
 *
 * A replay request carries its candidate hops, each with the production
 * dimension values (confidence-shrunk) computed from evidence available BEFORE
 * the request. These functions only combine those values; they do no I/O.
 *
 * Variants:
 *   linear    - current weighted sum
 *   geometric - weighted geometric mean (suppresses one-dimension compensation)
 *   power     - weighted power mean (p=0.5, same idea, gentler)
 *   hardFail  - blend of linear and the WORST evidenced dimension (min-like)
 *   rankNorm  - per-candidate-set percentile ranks, then weighted sum
 */

export const ALGORITHMS = ['linear', 'geometric', 'power', 'hardFail', 'rankNorm']
export const FAILURE_PENALTY_MS = 30_000
const EPS = 1e-3

function clamp01(v) { return Math.min(1, Math.max(0, v)) }

export function dimensionsOf(candidate, warm = false) {
  const source = warm ? (candidate.warmDimensions ?? candidate.dimensions) : candidate.dimensions
  return Object.entries(source ?? {}).map(([id, d]) => ({
    id,
    value: clamp01(Number(d.value)),
    confidence: Number(d.confidence) || 0,
  }))
}

function dot(dims, weights, fn) {
  let sum = 0
  for (const dim of dims) sum += (weights[dim.id] ?? 0) * fn(dim)
  return sum
}

/** Weighted geometric mean over [EPS,1] values. */
function geometric(dims, weights) {
  return Math.exp(dot(dims, weights, d => Math.log(Math.max(d.value, EPS))))
}

/** Weighted power mean with p=0.5. */
function power(dims, weights) {
  const s = dot(dims, weights, d => Math.pow(Math.max(d.value, 0), 0.5))
  return clamp01(s * s)
}

/** Min-like: 40% linear + 60% worst evidenced dimension. */
function hardFail(dims, weights) {
  const linear = dot(dims, weights, d => d.value)
  // Zero-weight dimensions are disabled by the caller; they must not enter the
  // worst-of term either (same rule as lib/hop-scoring.js::scoreHop).
  const evidenced = dims.filter(d => d.confidence > 0 && (weights[d.id] ?? 0) > 0)
  if (evidenced.length === 0) return linear
  const worst = Math.min(...evidenced.map(d => d.value))
  return clamp01(0.4 * linear + 0.6 * worst)
}

function averageRanks(values) {
  const n = values.length
  if (n <= 1) return values.map(() => 0.5)
  const indexed = values.map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value)
  const ranks = new Array(n)
  let start = 0
  while (start < n) {
    let end = start
    while (end + 1 < n && indexed[end + 1].value === indexed[start].value) end += 1
    const avgRank = (start + end) / 2
    const pct = avgRank / (n - 1)
    for (let k = start; k <= end; k += 1) ranks[indexed[k].index] = clamp01(pct)
    start = end + 1
  }
  return ranks
}

/** Rank-normalized weighted sum: ONLY uses the current candidate set. */
function rankNormScores(dimsList, weights) {
  const ids = [...new Set(dimsList.flatMap(dims => dims.map(d => d.id)))]
  const active = ids.filter(id => dimsList.some(dims =>
    dims.some(d => d.id === id && d.confidence > 0)))
  const used = active.length > 0 ? active : ids
  const weightSum = used.reduce((sum, id) => sum + (weights[id] ?? 0), 0) || 1
  const perDim = {}
  for (const id of used) {
    const values = dimsList.map(dims => {
      const dim = dims.find(d => d.id === id)
      return dim ? (dim.confidence > 0 ? dim.value : 0.5) : 0.5
    })
    perDim[id] = averageRanks(values)
  }
  return dimsList.map((dims, index) => {
    let score = 0
    for (const id of used) score += (weights[id] ?? 0) * perDim[id][index]
    return clamp01(score / weightSum)
  })
}

/**
 * Rank candidates. Gated hops must already be removed by the caller.
 * Ties keep `candidate.order` (the order hops were actually attempted).
 */
export function rankCandidates(algorithm, candidates, weights, opts = {}) {
  let live = candidates.filter(c => c.gated !== true)
  if (opts.dead !== false) {
    // Production dead-route eviction, with the same non-empty safety valve.
    const healthy = live.filter(c => c.dead !== true)
    if (healthy.length > 0) live = healthy
  }
  if (live.length === 0) return []
  const dimsList = live.map(c => dimensionsOf(c, opts.warm === true))
  let scores
  if (algorithm === 'rankNorm') {
    scores = rankNormScores(dimsList, weights)
  } else {
    scores = dimsList.map(dims => {
      if (algorithm === 'geometric') return geometric(dims, weights)
      if (algorithm === 'power') return power(dims, weights)
      if (algorithm === 'hardFail') return hardFail(dims, weights)
      return dot(dims, weights, d => d.value)
    })
  }
  return live.map((c, i) => ({ candidate: c, score: scores[i] }))
    .sort((a, b) => (b.score - a.score) || ((a.candidate.order ?? 0) - (b.candidate.order ?? 0)))
}

/** Per-request outcome metrics against the oracle of the SAME candidate set. */
export function requestMetrics(chosen, candidates, failurePenaltyMs = FAILURE_PENALTY_MS) {
  const successes = candidates.filter(c => !c.failed && Number.isFinite(c.ttft))
  if (successes.length === 0) return null
  const oracle = Math.min(...successes.map(c => c.ttft))
  if (!chosen || chosen.failed || !Number.isFinite(chosen.ttft)) {
    return { ttftRegret: null, failed: true, composite: failurePenaltyMs, oracle, chosenTtft: null }
  }
  const regret = Math.max(0, chosen.ttft - oracle)
  return {
    ttftRegret: regret, failed: false, composite: regret, oracle, chosenTtft: chosen.ttft,
    cacheValue: Number(chosen?.dimensions?.cacheHit?.value),
  }
}

function percentile(values, p) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[index]
}

/** Mean metrics over evaluated requests. `null` regret stays out of TTFT mean. */
export function aggregate(results) {
  const rows = results.filter(Boolean)
  if (rows.length === 0) {
    return {
      requests: 0, ttftRegretMs: null, failureRate: 0, compositeRegretMs: 0,
      p50: null, p90: null, p99: null, meanCache: null,
    }
  }
  const ttft = rows.filter(r => r.ttftRegret !== null)
  const chosen = rows.map(r => r.chosenTtft).filter(Number.isFinite)
  const cache = rows.map(r => r.cacheValue).filter(Number.isFinite)
  return {
    requests: rows.length,
    ttftRegretMs: ttft.length ? ttft.reduce((s, r) => s + r.ttftRegret, 0) / ttft.length : null,
    failureRate: rows.filter(r => r.failed).length / rows.length,
    compositeRegretMs: rows.reduce((s, r) => s + r.composite, 0) / rows.length,
    p50: percentile(chosen, 0.5),
    p90: percentile(chosen, 0.9),
    p99: percentile(chosen, 0.99),
    meanCache: cache.length ? cache.reduce((a, b) => a + b, 0) / cache.length : null,
  }
}

/** Deterministic uniform RNG (mulberry32). */
export function rng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Dirichlet(1) weight vectors for random search, plus named presets. */
export function weightVectors(ids, count, seed = 42) {
  const random = rng(seed)
  const out = []
  for (let i = 0; i < count; i += 1) {
    const raw = ids.map(() => -Math.log(Math.max(random(), 1e-9)))
    const sum = raw.reduce((a, b) => a + b, 0)
    out.push(Object.fromEntries(ids.map((id, k) => [id, raw[k] / sum])))
  }
  return out
}

/**
 * Aggregate one algorithm over a request slice.
 *
 * `weights` is either a plain vector (same weights for every request) or a
 * function `request => vector`, used by the task-shrinkage replay where the
 * vector depends on the request's task kind. Pure: no I/O.
 */
export function evaluate(algorithm, requests, weights, opts = {}) {
  const weightsFor = typeof weights === 'function' ? weights : () => weights
  let top2Hits = 0
  let top2Total = 0
  const results = requests.map(request => {
    const ranked = rankCandidates(algorithm, request.candidates, weightsFor(request), opts)
    const metrics = requestMetrics(ranked[0]?.candidate, request.candidates)
    if (metrics) {
      top2Total += 1
      const best = metrics.oracle
      const hit = ranked.slice(0, 2).some(item =>
        !item.candidate.failed && Number.isFinite(item.candidate.ttft)
        && item.candidate.ttft === best)
      if (hit) top2Hits += 1
    }
    return metrics
  })
  return { ...aggregate(results), top2HitRate: top2Total ? top2Hits / top2Total : 0 }
}

export default {
  ALGORITHMS, FAILURE_PENALTY_MS, rankCandidates, requestMetrics, aggregate,
  weightVectors, evaluate, dimensionsOf,
}
