/**
 * Offline replay dataset construction. Read-only, no request-path imports.
 *
 * Requests are rebuilt from ledger rows by `request_id`; the candidate set is
 * the distinct hops that request actually attempted. Evidence for a request is
 * built ONLY from rows strictly before its hourly bucket start, so no future
 * row can leak into the decision.
 */
import { buildHopEvidence } from './hop-evidence.js'
import { scoreHop, hopDeadReason } from './hop-scoring.js'
import { quotaState } from './hop-quota.js'
import { EVIDENCE_POLICY } from './hop-recovery.js'

const DAY_MS = 86_400_000

function timeOf(row) {
  const raw = row?.timestamp
  const t = typeof raw === 'number' ? raw : Date.parse(raw)
  return Number.isFinite(t) ? t : undefined
}

function hopOf(row) {
  const p = row?.actual_provider
  const m = row?.actual_model
  return p && m ? `hop:${p}/${m}` : undefined
}

/** Group rows into requests with a >=2-distinct-hop candidate set. */
export function groupRequests(rows) {
  const byRequest = new Map()
  for (const row of rows) {
    const id = row?.request_id
    const hopKey = hopOf(row)
    const t = timeOf(row)
    if (!id || !hopKey || t === undefined) continue
    let req = byRequest.get(id)
    if (!req) {
      req = { id, t, candidates: new Map(), taskKind: undefined }
      byRequest.set(id, req)
    }
    req.t = Math.min(req.t, t)
    // Classification is per REQUEST (the adapter computes it once), so the
    // first labelled row wins. Rows written before task_kind existed simply
    // stay undefined: unknown, never back-filled with a guess.
    if (req.taskKind === undefined) {
      const kind = row.task_kind
      if (typeof kind === 'string' && kind !== '') req.taskKind = kind
    }
    let cand = req.candidates.get(hopKey)
    if (!cand) {
      cand = { hopKey, order: Number(row.seq) || 0, failed: true, ttft: null }
      req.candidates.set(hopKey, cand)
    }
    cand.order = Math.min(cand.order, Number(row.seq) || cand.order)
    const ok = row.failure_code == null || row.failure_code === ''
    if (ok) {
      cand.failed = false
      if (!Number.isFinite(cand.ttft) && Number.isFinite(Number(row.ttft_ms))) {
        cand.ttft = Number(row.ttft_ms)
      }
    }
  }
  return [...byRequest.values()]
    .filter(req => req.candidates.size >= 2)
    .map(req => ({ ...req, candidates: [...req.candidates.values()] }))
    .sort((a, b) => a.t - b.t)
}

function costRangeOf(evidence, candidateKeys) {
  let lo = Infinity
  let hi = -Infinity
  for (const key of candidateKeys) {
    const ev = evidence[key]
    if (ev?.costKnown !== true || !Number.isFinite(ev.costUsd)) continue
    lo = Math.min(lo, ev.costUsd)
    hi = Math.max(hi, ev.costUsd)
  }
  if (!Number.isFinite(lo)) return { lo: 0, hi: 0, any: false }
  return { lo, hi, any: true }
}

/**
 * Attach per-candidate dimension values and the rate-limit gate as of each
 * request. Evidence is rebuilt once per hourly bucket from the row prefix.
 */
export function attachEvidence(requests, rows, opts = {}) {
  const bucketMs = Number.isFinite(opts.bucketMs) && opts.bucketMs > 0 ? opts.bucketMs : 3_600_000
  const windowMs = Number.isFinite(opts.windowMs) && opts.windowMs > 0 ? opts.windowMs : EVIDENCE_POLICY.windowMs
  const sortedRows = rows
    .map(row => ({ row, t: timeOf(row) }))
    .filter(item => item.t !== undefined)
    .sort((a, b) => a.t - b.t)

  const buckets = new Map()
  for (const req of requests) {
    const index = Math.floor(req.t / bucketMs)
    if (!buckets.has(index)) buckets.set(index, [])
    buckets.get(index).push(req)
  }

  let pointer = 0
  for (const index of [...buckets.keys()].sort((a, b) => a - b)) {
    const bucketStart = index * bucketMs
    while (pointer < sortedRows.length && sortedRows[pointer].t < bucketStart) pointer += 1
    const evidence = buildHopEvidence(sortedRows.slice(0, pointer).map(item => item.row), {
      now: bucketStart, windowMs,
    })
    for (const req of buckets.get(index)) {
      const keys = req.candidates.map(c => c.hopKey)
      const costRange = costRangeOf(evidence, keys)
      req.bucketStart = bucketStart
      req.candidates = req.candidates.map(cand => {
        const ev = evidence[cand.hopKey]
        const result = scoreHop(cand.hopKey, evidence, { strategy: 'balanced' }, {
          now: req.t, costRange,
        })
        // Warm-latency variant exists ONLY for before/after replay; production
        // always orders on cold-cache TTFT.
        const warm = scoreHop(cand.hopKey, evidence, { strategy: 'balanced' }, {
          now: req.t, costRange, warmLatency: true,
        })
        const dimensions = Object.fromEntries(Object.entries(result.dimensions).map(
          ([id, d]) => [id, { value: d.value, confidence: d.confidence }],
        ))
        const warmDimensions = Object.fromEntries(Object.entries(warm.dimensions).map(
          ([id, d]) => [id, { value: d.value, confidence: d.confidence }],
        ))
        const quota = quotaState(ev?.quotaPace, req.t)
        return {
          ...cand,
          dimensions,
          warmDimensions,
          dead: hopDeadReason(ev, req.t) !== null,
          gated: result.gated,
          quotaRatio: quota?.ratio ?? null,
          cooldownInWindow: Number.isFinite(ev?.quotaPace?.lastCooldownAt)
            && ev.quotaPace.lastCooldownAt >= req.t - (ev.quotaPace.windowMs ?? 3_600_000),
        }
      })
    }
  }
  return requests
}

/** Earlier slice trains, later slice evaluates. Returns the cut timestamp. */
export function splitByTime(requests, trainRatio = 0.7) {
  const sorted = [...requests].sort((a, b) => a.t - b.t)
  const cut = Math.max(1, Math.min(sorted.length - 1, Math.floor(sorted.length * trainRatio)))
  return {
    train: sorted.slice(0, cut),
    eval: sorted.slice(cut),
    cutoff: sorted[cut - 1]?.t ?? null,
  }
}

export default { groupRequests, attachEvidence, splitByTime, DAY_MS }
