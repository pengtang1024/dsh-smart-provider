/**
 * Pure metrics for the forward-looking scoring-accuracy panel. READ-ONLY.
 *
 * Two families:
 *   - prediction quality: Brier / calibration / Spearman / MAE against what the
 *     hop really did in the label window;
 *   - decision quality: with a NON-degenerate oracle (all labelled hops in the
 *     bucket, not just the single hop a request happened to succeed with),
 *     how often the top-scored hop is actually the best one.
 *
 * `aggregateScore` mirrors `lib/hop-scoring.js::scoreHop` for the linear and
 * hardFail blends but lets the caller vary weights and the linear/worst mix
 * without touching the production module.
 */
import { rankHopGroups, resolveHopWeights, scoreHop } from './hop-scoring.js'

export const DEFAULT_FAILURE_PENALTY_MS = 30_000

function clamp01(value) {
  return Math.min(1, Math.max(0, value))
}

/** 0.6·p50 + 0.4·p90 — mirrors accuracy-panel.blended. */
export function blended(p50, p90) {
  const have50 = Number.isFinite(p50)
  const have90 = Number.isFinite(p90)
  if (!have50 && !have90) return undefined
  if (!have50) return p90
  if (!have90) return p50
  return 0.6 * p50 + 0.4 * p90
}

function averageRanks(values) {
  const n = values.length
  if (n === 0) return []
  const indexed = values.map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value)
  const ranks = new Array(n)
  let start = 0
  while (start < n) {
    let end = start
    while (end + 1 < n && indexed[end + 1].value === indexed[start].value) end += 1
    const rank = (start + end) / 2 + 1
    for (let k = start; k <= end; k += 1) ranks[indexed[k].index] = rank
    start = end + 1
  }
  return ranks
}

/** Spearman rank correlation; null when either side is constant/empty. */
export function spearman(xs, ys) {
  const pairs = xs.map((x, i) => [x, ys[i]]).filter(([a, b]) =>
    Number.isFinite(a) && Number.isFinite(b))
  if (pairs.length < 3) return null
  const rx = averageRanks(pairs.map(p => p[0]))
  const ry = averageRanks(pairs.map(p => p[1]))
  const n = pairs.length
  const meanX = rx.reduce((a, b) => a + b, 0) / n
  const meanY = ry.reduce((a, b) => a + b, 0) / n
  let cov = 0
  let varX = 0
  let varY = 0
  for (let i = 0; i < n; i += 1) {
    const dx = rx[i] - meanX
    const dy = ry[i] - meanY
    cov += dx * dy
    varX += dx * dx
    varY += dy * dy
  }
  if (varX === 0 || varY === 0) return null
  return cov / Math.sqrt(varX * varY)
}

/** Brier score over (predicted, realized) pairs in [0,1]. Lower is better. */
export function brier(pairs) {
  const valid = pairs.filter(([p, y]) => Number.isFinite(p) && Number.isFinite(y))
  if (valid.length === 0) return null
  return valid.reduce((sum, [p, y]) => sum + (clamp01(p) - clamp01(y)) ** 2, 0) / valid.length
}

/** Mean absolute error over (predicted, realized) numeric pairs. */
export function mae(pairs) {
  const valid = pairs.filter(([p, y]) => Number.isFinite(p) && Number.isFinite(y))
  if (valid.length === 0) return null
  return valid.reduce((sum, [p, y]) => sum + Math.abs(p - y), 0) / valid.length
}

/** Equal-width calibration bins: mean predicted vs mean realized per bin. */
export function calibration(pairs, bins = 5) {
  const valid = pairs.filter(([p, y]) => Number.isFinite(p) && Number.isFinite(y))
  const out = []
  for (let i = 0; i < bins; i += 1) {
    const lo = i / bins
    const hi = (i + 1) / bins
    const inBin = valid.filter(([p]) => p >= lo && (i === bins - 1 ? p <= hi : p < hi))
    if (inBin.length === 0) {
      out.push({ lo, hi, count: 0, predicted: null, realized: null })
      continue
    }
    const mean = index => inBin.reduce((sum, pair) => sum + pair[index], 0) / inBin.length
    out.push({ lo, hi, count: inBin.length, predicted: mean(0), realized: mean(1) })
  }
  return out
}

/**
 * Score one hop's dimensions with the given weights and aggregation.
 * @param {object[]} dims [{id, value, confidence}]
 * @param {Record<string,number>} weights
 * @param {string} kind 'linear' | 'hardFail'
 * @param {number} worstShare share of the worst dimension in hardFail
 */
export function aggregateScore(dims, weights, kind = 'hardFail', worstShare = 0.6, worstMode = 'all') {
  let linear = 0
  let worst = Infinity
  for (const dim of dims) {
    linear += (weights[dim.id] ?? 0) * clamp01(dim.value)
    if (dim.confidence > 0 && (weights[dim.id] ?? 0) > 0) {
      worst = Math.min(worst, clamp01(dim.value))
    }
  }
  if (kind === 'linear' || !Number.isFinite(worst)) return clamp01(linear)
  let worstValue = worst
  if (worstMode === 'topHalf') {
    // Evaluate the "worst" only over the dimensions whose weights cover the
    // first half of the vector: a 2%-weight dimension must not own the 60%
    // worst term. Deterministic, no new constant beyond the half.
    const active = dims
      .filter(dim => dim.confidence > 0 && (weights[dim.id] ?? 0) > 0)
      .sort((a, b) => (weights[b.id] ?? 0) - (weights[a.id] ?? 0))
    const total = active.reduce((sum, dim) => sum + (weights[dim.id] ?? 0), 0)
    let cumulative = 0
    const keep = []
    for (const dim of active) {
      keep.push(dim)
      cumulative += weights[dim.id] ?? 0
      if (cumulative >= 0.5 * total) break
    }
    if (keep.length > 0) worstValue = Math.min(...keep.map(dim => clamp01(dim.value)))
  }
  return clamp01((1 - worstShare) * linear + worstShare * worstValue)
}

/**
 * Candidate-set cost range, mirroring hop-scoring's own normalization: the
 * cost dimension is relative to the hops in the SAME bucket.
 */
export function costRangeOf(bucket) {
  let lo = Infinity
  let hi = -Infinity
  for (const hop of bucket.hops) {
    if (hop.ev?.costKnown !== true || !Number.isFinite(hop.ev.costUsd)) continue
    lo = Math.min(lo, hop.ev.costUsd)
    hi = Math.max(hi, hop.ev.costUsd)
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: 0, hi: 0, any: false }
  return { lo, hi, any: true }
}

/** Dimensions of one panel hop via the production scorer (gives values/confidence). */
export function dimensionsOfHop(hop, ctx = {}) {
  const result = scoreHop(hop.hopKey, { [hop.hopKey]: hop.ev }, { strategy: 'balanced' }, ctx)
  return {
    gated: result.gated === true,
    dims: Object.entries(result.dimensions).map(([id, dim]) => ({
      id, value: dim.value, confidence: dim.confidence,
    })),
  }
}

/**
 * Reliability prediction quality: predicted successRate vs realized rate.
 * One observation per LABELLED hop-hour with enough label samples.
 */
export function reliabilityQuality(panel, opts = {}) {
  const minLabel = Number.isFinite(opts.minLabelSamples) ? opts.minLabelSamples : 1
  const pairs = []
  for (const bucket of panel) {
    for (const hop of bucket.hops) {
      if (!hop.label || hop.label.total < minLabel) continue
      if (!Number.isFinite(hop.label.successRate)) continue
      pairs.push([hop.ev.successRate, hop.label.successRate])
    }
  }
  return {
    samples: pairs.length,
    brier: brier(pairs),
    spearman: spearman(pairs.map(p => p[0]), pairs.map(p => p[1])),
    calibration: calibration(pairs),
    meanPredicted: pairs.length ? pairs.reduce((s, p) => s + p[0], 0) / pairs.length : null,
    meanRealized: pairs.length ? pairs.reduce((s, p) => s + p[1], 0) / pairs.length : null,
    // Constant-predictor reference: a Brier score is only informative when it
    // beats predicting the realized base rate for every hop-hour.
    brierConstant: pairs.length
      ? (() => {
        const mean = pairs.reduce((s, p) => s + p[1], 0) / pairs.length
        return pairs.reduce((s, p) => s + (mean - p[1]) ** 2, 0) / pairs.length
      })()
      : null,
  }
}

/** Latency prediction quality: predicted cold blend vs realized cold blend. */
export function latencyQuality(panel, opts = {}) {
  const minLabel = Number.isFinite(opts.minLabelSamples) ? opts.minLabelSamples : 3
  const pairs = []
  for (const bucket of panel) {
    for (const hop of bucket.hops) {
      if (!hop.label || hop.label.coldTtftSamples < minLabel) continue
      const predicted = blended(hop.ev.latencyCold?.p50, hop.ev.latencyCold?.p90)
      if (!Number.isFinite(predicted) || !Number.isFinite(hop.label.coldTtft)) continue
      pairs.push([predicted, hop.label.coldTtft])
    }
  }
  return {
    samples: pairs.length,
    mae: mae(pairs),
    spearman: spearman(pairs.map(p => p[0]), pairs.map(p => p[1])),
  }
}

/**
 * Non-degenerate decision quality inside one bucket.
 *
 * `labelledOnly` ranks ONLY hops that have a realized label (they actually
 * carried traffic in the label window), which is the fair "among live routes,
 * does the score pick the best one" question. Without it, the production
 * candidate order is ranked too, and a bucket is only scorable when the chosen
 * hop itself has a label (unlabelled candidates cannot be judged, but they are
 * counted as skipped so the bias stays visible).
 *
 * Realized composite: failure penalty when the hop had no success, otherwise
 * its realized cold-TTFT blend. A hop with success but no cold sample has an
 * UNKNOWN realized value and is excluded, never invented.
 */
function scoredEntries(bucket, variant, opts) {
  // `variant.ctx` carries scorer knobs (latencyRefMs, warmLatency, ...); without
  // it every ctx-based variant would silently be a no-op.
  const ctx = { now: bucket.start, costRange: costRangeOf(bucket), ...(variant.ctx ?? {}) }
  const entries = []
  for (const hop of bucket.hops) {
    const { gated, dims } = dimensionsOfHop(hop, ctx)
    if (gated) continue
    entries.push({
      hop,
      score: aggregateScore(dims, variant.weights, variant.kind,
        variant.worstShare, variant.worstMode),
    })
  }
  const alive = entries.filter(entry => !opts.deadOf
    || opts.deadOf(entry.hop, bucket.start) !== true)
  return alive.length > 0 ? alive : entries
}

function realizedOf(hop, failurePenalty) {
  const label = hop?.label
  if (!label || !Number.isFinite(label.successRate)) return null
  if (label.successRate <= 0) return failurePenalty
  return Number.isFinite(label.coldTtft) ? label.coldTtft : null
}

export function decideBucket(bucket, variant, opts = {}) {
  const failurePenalty = Number.isFinite(opts.failurePenaltyMs)
    ? opts.failurePenaltyMs : DEFAULT_FAILURE_PENALTY_MS
  const minLabel = Number.isFinite(opts.minLabelSamples) ? opts.minLabelSamples : 1
  const usable = scoredEntries(bucket, variant, opts)
  if (usable.length === 0) return null

  const labelled = usable.filter(entry => entry.hop.label
    && entry.hop.label.total >= minLabel
    && realizedOf(entry.hop, failurePenalty) !== null)
  if (opts.labelledOnly === true) {
    if (labelled.length < 2) return null
    labelled.sort((a, b) => b.score - a.score)
    return judge(bucket, labelled[0], labelled, failurePenalty)
  }
  usable.sort((a, b) => b.score - a.score)
  const chosen = usable.find(entry => entry.hop.label
    && entry.hop.label.total >= minLabel
    && realizedOf(entry.hop, failurePenalty) !== null)
  // The globally best hop has no realized label: the score may well be right,
  // but it cannot be VERIFIED here. Never count it as a win or a loss.
  if (!chosen || chosen !== usable[0]) return null
  return judge(bucket, chosen, labelled, failurePenalty)
}

function judge(bucket, chosen, labelled, failurePenalty) {
  const realized = new Map(labelled.map(entry => [entry.hop, realizedOf(entry.hop, failurePenalty)]))
  const oracle = Math.min(...[...realized.values()])
  const chosenRealized = realized.get(chosen.hop)
  return {
    start: bucket.start,
    chosen: chosen.hop.hopKey,
    score: chosen.score,
    candidates: labelled.length,
    chosenRealized,
    oracle,
    regret: Math.max(0, chosenRealized - oracle),
    hit: chosenRealized <= oracle + 1e-9,
    failed: chosen.hop.label.successRate === 0,
    success: chosen.hop.label.successRate || 0,
  }
}

/** Aggregate decision metrics over all scorable buckets. */
export function decisionQuality(panel, variant, opts = {}) {
  const rows = []
  for (const bucket of panel) {
    const row = decideBucket(bucket, variant, opts)
    if (row) rows.push(row)
  }
  if (rows.length === 0) {
    return {
      buckets: 0, attempts: panel.length, skipped: panel.length, top1HitRate: null,
      failureRate: null, meanRegretMs: null, randomBaseline: null,
    }
  }
  const randomBaseline = rows.reduce((sum, row) => sum + 1 / Math.max(1, row.candidates), 0)
    / rows.length
  return {
    buckets: rows.length,
    attempts: panel.length,
    skipped: panel.length - rows.length,
    top1HitRate: rows.filter(row => row.hit).length / rows.length,
    failureRate: rows.filter(row => row.failed).length / rows.length,
    meanRegretMs: rows.reduce((sum, row) => sum + row.regret, 0) / rows.length,
    meanSuccess: rows.reduce((sum, row) => sum + row.success, 0) / rows.length,
    randomBaseline,
  }
}

/**
 * Exact two-sided sign test over win/loss counts (ties already removed):
 * how likely a split at least this lopsided is under a fair coin.
 */
function signTestP(wins, losses) {
  const n = wins + losses
  if (n === 0) return null
  const k = Math.max(wins, losses)
  // Exact two-sided p, accumulated in log space: C(n,i)/2^n overflows (both
  // factors reach Infinity) from n ~ 1024 and the ratio used to come out NaN.
  let logTerm = -n * Math.LN2
  for (let j = 1; j <= k; j += 1) logTerm += Math.log((n - k + j) / j)
  let term = Math.exp(logTerm)
  let tail = term
  for (let i = k; i < n; i += 1) {
    term *= (n - i) / (i + 1)
    tail += term
    if (term < 1e-18) break
  }
  return Math.min(1, 2 * tail)
}

/**
 * Paired comparison of two variants on the SAME evaluable buckets.
 *
 * The aggregate tables compare means, which one lucky bucket can move. This
 * pairs every bucket and counts wins/losses on regret instead, then asks the
 * sign test how surprising that split is. `meanDeltaMs` is baseline minus
 * challenger, so positive means the challenger is better.
 */
export function pairedQuality(panel, challenger, baseline, opts = {}) {
  const rows = []
  for (const bucket of panel) {
    const c = decideBucket(bucket, challenger, opts)
    const b = decideBucket(bucket, baseline, opts)
    if (!c || !b) continue
    rows.push({ challenger: c.regret, baseline: b.regret })
  }
  const wins = rows.filter(row => row.challenger < row.baseline).length
  const losses = rows.filter(row => row.challenger > row.baseline).length
  return {
    buckets: rows.length,
    wins,
    losses,
    ties: rows.length - wins - losses,
    meanDeltaMs: rows.length
      ? rows.reduce((sum, row) => sum + (row.baseline - row.challenger), 0) / rows.length
      : null,
    signTestP: signTestP(wins, losses),
  }
}

/**
 * Per-dimension predictive power: Spearman(dimension value, realized label).
 * Reported for success rate and for cold TTFT (negative = faster).
 */
export function dimensionQuality(panel, opts = {}) {
  const minLabel = Number.isFinite(opts.minLabelSamples) ? opts.minLabelSamples : 3
  const byId = new Map()
  for (const bucket of panel) {
    const costRange = costRangeOf(bucket)
    for (const hop of bucket.hops) {
      if (!hop.label || hop.label.coldTtftSamples < minLabel) continue
      const { dims } = dimensionsOfHop(hop, { now: bucket.start, costRange })
      for (const dim of dims) {
        if (dim.confidence <= 0) continue
        if (!byId.has(dim.id)) byId.set(dim.id, { success: [], ttft: [] })
        const rec = byId.get(dim.id)
        rec.success.push([dim.value, hop.label.successRate])
        if (Number.isFinite(hop.label.coldTtft)) rec.ttft.push([dim.value, hop.label.coldTtft])
      }
    }
  }
  return [...byId.entries()].map(([id, rec]) => ({
    id,
    samples: rec.ttft.length,
    successSpearman: spearman(rec.success.map(p => p[0]), rec.success.map(p => p[1])),
    ttftSpearman: spearman(rec.ttft.map(p => p[0]), rec.ttft.map(p => p[1])),
  })).sort((a, b) => Math.abs(b.ttftSpearman ?? 0) - Math.abs(a.ttftSpearman ?? 0))
}

// ---------------------------------------------------------------------------
// Shadow decision log (true candidate sets recorded at decision time)
// ---------------------------------------------------------------------------

/** Recorded dimensions of one decision candidate as scorer-shaped dims. */
function candidateDims(hop) {
  return Object.entries(hop?.dimensions ?? {}).map(([id, dim]) => ({
    id, value: dim.value, confidence: dim.confidence,
  }))
}

/** Weights the router actually used, as recorded with the decision. */
function recordedWeights(hop) {
  const out = {}
  for (const [id, dim] of Object.entries(hop?.dimensions ?? {})) out[id] = dim.weight ?? 0
  return out
}

function scoreOf(hop, variant) {
  const weights = variant?.recorded === true ? recordedWeights(hop) : (variant?.weights ?? {})
  return aggregateScore(candidateDims(hop), weights, variant?.kind ?? 'hardFail',
    variant?.worstShare ?? 0.6, variant?.worstMode)
}

/**
 * Judge ONE logged decision.
 *
 * Unlike the hop-hour bucket, the candidate set here is exactly what the
 * router scored, so "the top-scored hop has no label" means the outcome
 * cannot be verified for that decision (counted as skipped) rather than an
 * artefact of the panel's minimum-evidence filter.
 */
export function decideDecision(decision, variant = {}, opts = {}) {
  const failurePenalty = Number.isFinite(opts.failurePenaltyMs)
    ? opts.failurePenaltyMs : DEFAULT_FAILURE_PENALTY_MS
  const minLabel = Number.isFinite(opts.minLabelSamples) ? opts.minLabelSamples : 1
  const usable = (decision?.hops ?? [])
    .filter(hop => hop.gated !== true)
    .map(hop => ({ hop, score: scoreOf(hop, variant) }))
  if (usable.length === 0) return null
  const labelled = usable.filter(entry => entry.hop.label
    && entry.hop.label.total >= minLabel
    && realizedOf(entry.hop, failurePenalty) !== null)
  if (labelled.length < 2) return null
  usable.sort((a, b) => b.score - a.score)
  const chosen = usable[0]
  if (!labelled.includes(chosen)) return null
  return judge(decision, chosen, labelled, failurePenalty)
}

/**
 * Aggregate decision quality over the shadow log.
 *
 * @param {object[]} panel built by `accuracy-panel.buildDecisionPanel`
 * @param {object} [variant] {recorded, weights, kind, worstShare, worstMode}
 */
export function decisionLogQuality(panel, variant = {}, opts = {}) {
  const rows = []
  for (const decision of panel) {
    const row = decideDecision(decision, variant, opts)
    if (row) rows.push(row)
  }
  if (rows.length === 0) {
    return {
      decisions: panel.length, evaluated: 0, skipped: panel.length,
      top1HitRate: null, failureRate: null, meanRegretMs: null,
      meanSuccess: null, randomBaseline: null,
    }
  }
  const randomBaseline = rows.reduce((sum, row) => sum + 1 / Math.max(1, row.candidates), 0)
    / rows.length
  return {
    decisions: panel.length,
    evaluated: rows.length,
    skipped: panel.length - rows.length,
    top1HitRate: rows.filter(row => row.hit).length / rows.length,
    failureRate: rows.filter(row => row.failed).length / rows.length,
    meanRegretMs: rows.reduce((sum, row) => sum + row.regret, 0) / rows.length,
    meanSuccess: rows.reduce((sum, row) => sum + row.success, 0) / rows.length,
    randomBaseline,
  }
}

/**
 * Prediction quality of a decision score: does a higher score mean a better
 * realized outcome across the recorded candidates? Plus the same per-dimension
 * view for every dimension that carried evidence.
 */
export function decisionPredictionQuality(panel, variant = {}, opts = {}) {
  const minLabel = Number.isFinite(opts.minLabelSamples) ? opts.minLabelSamples : 1
  const scoreSuccess = []
  const scoreTtft = []
  const byDim = new Map()
  for (const decision of panel) {
    for (const hop of decision.hops) {
      if (!hop.label || hop.label.total < minLabel) continue
      if (!Number.isFinite(hop.label.successRate)) continue
      const score = scoreOf(hop, variant)
      scoreSuccess.push([score, hop.label.successRate])
      if (Number.isFinite(hop.label.coldTtft)) scoreTtft.push([score, hop.label.coldTtft])
      for (const dim of candidateDims(hop)) {
        if (dim.confidence <= 0) continue
        if (!byDim.has(dim.id)) byDim.set(dim.id, { success: [], ttft: [] })
        const rec = byDim.get(dim.id)
        rec.success.push([dim.value, hop.label.successRate])
        if (Number.isFinite(hop.label.coldTtft)) rec.ttft.push([dim.value, hop.label.coldTtft])
      }
    }
  }
  return {
    samples: scoreSuccess.length,
    brier: brier(scoreSuccess),
    spearmanSuccess: spearman(scoreSuccess.map(p => p[0]), scoreSuccess.map(p => p[1])),
    spearmanTtft: spearman(scoreTtft.map(p => p[0]), scoreTtft.map(p => p[1])),
    meanScore: scoreSuccess.length ? scoreSuccess.reduce((s, p) => s + p[0], 0) / scoreSuccess.length : null,
    meanSuccess: scoreSuccess.length ? scoreSuccess.reduce((s, p) => s + p[1], 0) / scoreSuccess.length : null,
    calibration: calibration(scoreSuccess),
    dimensions: [...byDim.entries()].map(([id, rec]) => ({
      id,
      samples: rec.ttft.length,
      successSpearman: spearman(rec.success.map(p => p[0]), rec.success.map(p => p[1])),
      ttftSpearman: spearman(rec.ttft.map(p => p[0]), rec.ttft.map(p => p[1])),
    })).sort((a, b) => Math.abs(b.ttftSpearman ?? 0) - Math.abs(a.ttftSpearman ?? 0)),
  }
}

/** Production default weights for a strategy, with optional per-id overrides. */
export function defaultWeights(strategy = 'balanced', overrides = {}) {
  return resolveHopWeights(strategy, overrides)
}

export { rankHopGroups }
export default {
  spearman, brier, mae, calibration, aggregateScore, dimensionsOfHop,
  reliabilityQuality, latencyQuality, decisionQuality, pairedQuality, dimensionQuality,
  decideBucket, decideDecision, decisionLogQuality, decisionPredictionQuality,
}
