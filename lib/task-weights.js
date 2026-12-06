/**
 * Per-task-kind weight shrinkage.
 *
 * Task type is only worth acting on when the ledger has EVIDENCE for it. A type
 * with a handful of requests must not move the global weights, so its own
 * vector is blended toward the global vector by an evidence-driven factor:
 *
 *   λ(n) = n / (n + K),   W(n) = (1 - λ)·W_global + λ·W_type
 *
 * - n is the type's EFFECTIVE sample count: replayable requests of that type
 *   (>=2 distinct hops). Single-hop requests exercise no ranking choice and
 *   therefore cannot validate a weight vector.
 * - K = 1000 is the per-type directional-replay threshold derived from this
 *   ledger (70/30 split: ~300 eval points, ~3 p99 tail samples, ~3 expected
 *   failures at the 1% failure rate). At n=K the type gets half the influence;
 *   n=3000 (the robust threshold) gives 75%; n=50 gives 4.8%, i.e. effectively
 *   global. No separate floor is needed: λ is monotone and λ(0) = 0.
 * - A type is only allowed to move at all when it is listed in
 *   TASK_ACTIVE_KINDS, and that list is populated ONLY after offline replay
 *   shows the shrunk vector beating the global vector. Empty today means every
 *   type stays on the global weights.
 *
 * Pure module: no I/O. Sample counts are computed ONCE during ledger
 * activation and injected into the ranking config; the request path only reads
 * the resulting plain numbers.
 */

/** Samples at which a type's own weights get 50% influence (see header). */
export const TASK_SHRINK_SAMPLES = 1000

/**
 * Types whose shrunk weights may take effect. Add a kind ONLY with replay
 * evidence (composite regret lower and failure rate not worse on its eval
 * slice). No evidence -> global weights, no exceptions. Empty on purpose.
 */
export const TASK_ACTIVE_KINDS = Object.freeze([])

/** λ(n), clamped to [0,1]. 0 samples -> 0 (exactly global). */
export function taskShrinkFactor(samples, k = TASK_SHRINK_SAMPLES) {
  const n = Number(samples)
  const prior = Number(k)
  if (!Number.isFinite(n) || n <= 0) return 0
  if (!Number.isFinite(prior) || prior <= 0) return 1
  return n / (n + prior)
}

/**
 * Convex blend of two weight vectors. Both are expected to sum to 1, so the
 * result does too. Missing ids inherit the global weight (no invention).
 */
export function shrinkWeights(globalWeights, typeWeights, samples, k = TASK_SHRINK_SAMPLES) {
  const lambda = taskShrinkFactor(samples, k)
  const out = {}
  for (const id of Object.keys(globalWeights)) {
    const global = Number(globalWeights[id]) || 0
    const own = Number.isFinite(typeWeights?.[id]) ? typeWeights[id] : global
    out[id] = (1 - lambda) * global + lambda * own
  }
  return out
}

/**
 * Count effective samples per task kind: requests with >=2 distinct
 * `provider/model` hops and a known `task_kind`. Unknown labels are excluded
 * (never inferred from anything else). Mirrors the replay dataset's grouping.
 *
 * @param {object[]} rows ledger rows (already window-filtered by the caller)
 * @returns {Record<string, number>}
 */
export function countTaskSamples(rows) {
  const byRequest = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue
    const id = row.request_id
    if (typeof id !== 'string' || id === '') continue
    let rec = byRequest.get(id)
    if (!rec) {
      rec = { hops: new Set(), kind: undefined }
      byRequest.set(id, rec)
    }
    const provider = row.actual_provider
    const model = row.actual_model
    if (typeof provider === 'string' && provider !== ''
      && typeof model === 'string' && model !== '') {
      rec.hops.add(`${provider}/${model}`)
    }
    if (rec.kind === undefined) {
      const kind = row.task_kind
      if (typeof kind === 'string' && kind !== '') rec.kind = kind
    }
  }
  const counts = {}
  for (const rec of byRequest.values()) {
    if (rec.hops.size < 2 || rec.kind === undefined) continue
    counts[rec.kind] = (counts[rec.kind] ?? 0) + 1
  }
  return counts
}

export default { TASK_SHRINK_SAMPLES, TASK_ACTIVE_KINDS, taskShrinkFactor, shrinkWeights, countTaskSamples }
