/**
 * Forward-looking accuracy panel for hop scoring. READ-ONLY, never imported by
 * the request path.
 *
 * The existing replay (`replay-dataset.mjs`) only sees the hops a request
 * ACTUALLY tried; since a request stops at the first success, its oracle is
 * degenerate (exactly one successful hop) and TTFT regret is always 0. This
 * module builds the panel needed to check prediction accuracy instead:
 *
 *   at every hour bucket `t`, evidence = rows written BEFORE `t`;
 *   label = what the SAME hop really did in (t, t + labelMs].
 *
 * A hop enters a bucket when it has enough evidence samples. A hop-hour is
 * LABELLED when the label window has at least one real row; unlabelled hours
 * are kept (they are still legitimate candidates) but excluded from accuracy
 * metrics by the caller. Nothing is inferred for a hop with no rows.
 */
import { buildHopEvidence } from './hop-evidence.js'

const HOUR = 3_600_000

function timeOf(row) {
  const raw = row?.timestamp
  const t = typeof raw === 'number' ? raw : (typeof raw === 'string' ? Date.parse(raw) : NaN)
  return Number.isFinite(t) ? t : undefined
}

function hopOf(row) {
  const provider = row?.actual_provider
  const model = row?.actual_model
  if (typeof provider !== 'string' || provider === '') return undefined
  if (typeof model !== 'string' || model === '') return undefined
  return `hop:${provider}/${model}`
}

function isSuccess(row) {
  const code = row?.failure_code
  return code == null || code === ''
}

/** nearest-rank quantile (same convention as the cost report). */
export function quantile(values, p) {
  if (!values.length) return undefined
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[index]
}

/** 0.6·p50 + 0.4·p90 — the same blend the latency dimension scores. */
export function blended(p50, p90) {
  const have50 = Number.isFinite(p50)
  const have90 = Number.isFinite(p90)
  if (!have50 && !have90) return undefined
  if (!have50) return p90
  if (!have90) return p50
  return 0.6 * p50 + 0.4 * p90
}

/** Same cold-cache definition as hop-evidence: cache share < 0.5. */
function isCold(row) {
  const input = Number(row?.input_tokens)
  const cacheRead = Number(row?.cache_read_tokens)
  if (!Number.isFinite(input) || input < 0) return false
  if (!Number.isFinite(cacheRead) || cacheRead < 0) return false
  if (input + cacheRead <= 0) return false
  return cacheRead / (input + cacheRead) < 0.5
}

function labelOf(rows) {
  const ttft = []
  const cost = []
  let ok = 0
  let fail = 0
  let cacheRead = 0
  let promptTokens = 0
  for (const row of rows) {
    // ABORTED is neither success nor failure evidence (same rule as
    // hop-evidence): it must not enter either side of the rate.
    if (String(row?.failure_code).toUpperCase() === 'ABORTED') continue
    if (isSuccess(row)) {
      ok += 1
      const ms = Number(row.ttft_ms)
      if (Number.isFinite(ms) && ms > 0 && isCold(row)) ttft.push(ms)
      const input = Number(row.input_tokens)
      const cr = Number(row.cache_read_tokens)
      if (Number.isFinite(input) && input >= 0 && Number.isFinite(cr) && cr >= 0
        && input + cr > 0) {
        cacheRead += cr
        promptTokens += input + cr
      }
      // Cost evidence is success-only, matching buildHopEvidence.
      if (row.price_known === true) {
        const usd = Number(row.estimated_cost_usd)
        if (Number.isFinite(usd) && usd >= 0) cost.push(usd)
      }
    } else {
      fail += 1
    }
  }
  const total = ok + fail
  return {
    total,
    ok,
    fail,
    successRate: total > 0 ? ok / total : undefined,
    coldTtft: ttft.length ? blended(quantile(ttft, 0.5), quantile(ttft, 0.9)) : undefined,
    coldTtftSamples: ttft.length,
    costUsd: cost.length ? cost.reduce((a, b) => a + b, 0) / cost.length : undefined,
    costSamples: cost.length,
    cacheShare: promptTokens > 0 ? cacheRead / promptTokens : undefined,
  }
}

/**
 * Build the hop-hour panel. Evidence is rebuilt once per bucket from the row
 * prefix strictly before `bucketStart`, so no future row can leak in.
 *
 * `priorSuccess` / `priorWeight` are forwarded to buildHopEvidence so the
 * offline A/B can vary the success-rate prior without touching production.
 *
 * @param {object[]} rows ledger rows
 * @param {object} [opts] {bucketMs, labelMs, windowMs, halfLifeMs,
 *   minEvidenceSamples, priorSuccess, priorWeight, now}
 */
export function buildAccuracyPanel(rows, opts = {}) {
  const bucketMs = Number.isFinite(opts.bucketMs) && opts.bucketMs > 0 ? opts.bucketMs : HOUR
  const labelMs = Number.isFinite(opts.labelMs) && opts.labelMs > 0 ? opts.labelMs : 2 * HOUR
  const windowMs = opts.windowMs
  const halfLifeMs = opts.halfLifeMs
  const minEvidenceSamples = Number.isFinite(opts.minEvidenceSamples)
    && opts.minEvidenceSamples >= 0 ? opts.minEvidenceSamples : 20
  // Optional success-rate prior overrides (offline calibration A/B only; the
  // production callers never pass them, so defaults stay hop-evidence's own).
  const priorOpts = {}
  if (Number.isFinite(opts.priorSuccess)) priorOpts.priorSuccess = opts.priorSuccess
  if (Number.isFinite(opts.priorWeight) && opts.priorWeight >= 0) priorOpts.priorWeight = opts.priorWeight

  const timed = rows
    .map(row => ({ row, t: timeOf(row) }))
    .filter(item => item.t !== undefined)
    .sort((a, b) => a.t - b.t)
  if (timed.length === 0) return []

  const first = timed[0].t
  const last = timed[timed.length - 1].t
  const firstIndex = Math.floor(first / bucketMs)
  const lastIndex = Math.floor(last / bucketMs)
  const buckets = []
  let prefixEnd = 0
  let labelStart = 0

  for (let index = firstIndex; index <= lastIndex; index += 1) {
    const start = index * bucketMs
    while (prefixEnd < timed.length && timed[prefixEnd].t < start) prefixEnd += 1
    if (prefixEnd === 0) continue
    while (labelStart < timed.length && timed[labelStart].t < start) labelStart += 1
    let labelEnd = labelStart
    const labelRows = new Map()
    while (labelEnd < timed.length && timed[labelEnd].t < start + labelMs) {
      const key = hopOf(timed[labelEnd].row)
      if (key) {
        if (!labelRows.has(key)) labelRows.set(key, [])
        labelRows.get(key).push(timed[labelEnd].row)
      }
      labelEnd += 1
    }
    const evidence = buildHopEvidence(timed.slice(0, prefixEnd).map(item => item.row), {
      now: start, windowMs, halfLifeMs, ...priorOpts,
    })
    const hops = []
    for (const [hopKey, ev] of Object.entries(evidence)) {
      if (!(Number(ev.effectiveSamples) >= minEvidenceSamples)) continue
      const rows = labelRows.get(hopKey)
      hops.push({
        hopKey,
        ev,
        label: rows && rows.length > 0 ? labelOf(rows) : null,
      })
    }
    if (hops.length > 0) buckets.push({ start, hops })
  }
  return buckets
}

/** First index in a time-sorted list at or after `t`. */
function lowerBound(timed, t) {
  let lo = 0
  let hi = timed.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (timed[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Join a shadow decision log with the ledger.
 *
 * For every recorded decision at `t`, each scored candidate gets the realized
 * label of ITS OWN hop from ledger rows in (t, t + labelMs] — the same label
 * semantics as the hop-hour panel. A decision is the TRUE candidate set (what
 * the router actually scored), so the decision-level oracle is no longer
 * limited by what one request happened to attempt.
 *
 * Honest limit: a non-chosen candidate's label comes from ANY request that
 * used that hop in the window, not from a counterfactual execution of this
 * one. That measures hop-level prediction quality, not causal regret.
 *
 * @param {object[]} entries parsed decision log (`lib/decision-log.js`)
 * @param {object[]} rows ledger rows
 * @param {{labelMs?:number}} [opts]
 */
export function buildDecisionPanel(entries, rows, opts = {}) {
  const labelMs = Number.isFinite(opts.labelMs) && opts.labelMs > 0 ? opts.labelMs : 2 * HOUR
  const timed = rows
    .map(row => ({ row, t: timeOf(row) }))
    .filter(item => item.t !== undefined)
    .sort((a, b) => a.t - b.t)
  const out = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!Number.isFinite(entry?.t) || !Array.isArray(entry.candidates)) continue
    const start = entry.t
    const labelRows = new Map()
    for (let i = lowerBound(timed, start); i < timed.length && timed[i].t < start + labelMs; i += 1) {
      const key = hopOf(timed[i].row)
      if (!key) continue
      if (!labelRows.has(key)) labelRows.set(key, [])
      labelRows.get(key).push(timed[i].row)
    }
    const hops = entry.candidates.map(cand => ({
      hopKey: cand.hopKey,
      score: cand.score,
      gated: cand.gated === true,
      dimensions: cand.dimensions,
      label: labelRows.has(cand.hopKey) ? labelOf(labelRows.get(cand.hopKey)) : null,
    }))
    out.push({
      start,
      t: start,
      strategy: entry.strategy,
      taskKind: entry.taskKind,
      weights: entry.weights,
      hops,
    })
  }
  return out
}

export default { buildAccuracyPanel, buildDecisionPanel, quantile, blended }
