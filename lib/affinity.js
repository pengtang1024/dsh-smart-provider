/**
 * Session cache affinity (pure).
 *
 * Ledger shows a strong cold-cache penalty, so a conversation that keeps
 * hopping between providers loses its prompt cache. When the session's last
 * SUCCESSFUL hop is still available and not materially worse, keep it first;
 * a real gate, a large score gap, or a load imbalance releases it.
 *
 * The plugin DOES receive `options.sessionId`, so affinity uses the real
 * conversation id. No synthetic per-prompt token is invented here.
 */
import { scoreHop } from './hop-scoring.js'

export const AFFINITY_TTL_MS = 30 * 60 * 1000
export const AFFINITY_MAX_GAP = 0.08
export const AFFINITY_LOAD_FACTOR = 2
export const AFFINITY_LOAD_SLACK = 4

function hopKeyOf(attempt) {
  const p = attempt?.hop?.provider
  const m = attempt?.hop?.model
  return p && m ? `hop:${p}/${m}` : undefined
}

/**
 * Reorder attempts so the session's last successful hop leads when it is
 * still viable. Hard gates/dead-route eviction already ran upstream; this
 * function never resurrects an excluded hop.
 *
 * @param {Array<{hop:object, account:object}>} attempts
 * @param {{key:string, at:number}|undefined} affinity
 * @param {{now?:number, evidence?:object, cfg?:object, usage?:Map<string,number>}} ctx
 */
export function applyAffinity(attempts, affinity, ctx = {}) {
  if (!Array.isArray(attempts)) return []
  if (attempts.length < 2) return [...attempts]
  if (!affinity?.key || !Number.isFinite(affinity.at)) return [...attempts]
  const now = Number.isFinite(ctx.now) ? ctx.now : Date.now()
  if (now - affinity.at > AFFINITY_TTL_MS) return [...attempts]

  const leading = []
  const rest = []
  for (const attempt of attempts) {
    if (hopKeyOf(attempt) === affinity.key) leading.push(attempt)
    else rest.push(attempt)
  }
  // The hop is gone (gated/dead/not in this chain): release immediately.
  if (leading.length === 0 || rest.length === 0) return [...attempts]

  // Score gap: only hold while the cached hop is not materially worse.
  const evidence = ctx.evidence
  if (evidence && Object.keys(evidence).length > 0) {
    const cfg = ctx.cfg ?? {}
    // Same normalization domain as the real hop ranking: without it every
    // cost dimension is neutral and a 100x more expensive cached hop looks tied.
    const costs = []
    for (const attempt of attempts) {
      const ev = evidence[hopKeyOf(attempt)]
      if (ev?.costKnown === true && Number.isFinite(ev.costUsd)) costs.push(ev.costUsd)
    }
    const costRange = costs.length
      ? { lo: Math.min(...costs), hi: Math.max(...costs), any: Math.max(...costs) > Math.min(...costs) }
      : undefined
    const scores = new Map()
    for (const attempt of attempts) {
      const key = hopKeyOf(attempt)
      if (!key || scores.has(key)) continue
      scores.set(key, scoreHop(key, evidence, cfg, { now, ...(costRange ? { costRange } : {}) }).score)
    }
    const best = Math.max(...scores.values())
    const cached = scores.get(affinity.key)
    if (!Number.isFinite(cached)) return [...attempts]
    if (best - cached > AFFINITY_MAX_GAP) return [...attempts]
  }

  // Load budget: if the cached route's accounts already consumed far more than
  // the least-used alternative, spread instead of holding.
  const usage = ctx.usage
  if (usage && typeof usage.get === 'function') {
    let cachedLoad = 0
    for (const attempt of leading) cachedLoad += usage.get(attempt.account?.id) ?? 0
    let minOther = Infinity
    for (const attempt of rest) minOther = Math.min(minOther, usage.get(attempt.account?.id) ?? 0)
    if (Number.isFinite(minOther)
      && cachedLoad > AFFINITY_LOAD_FACTOR * minOther + AFFINITY_LOAD_SLACK) {
      return [...attempts]
    }
  }

  return [...leading, ...rest]
}

export default { applyAffinity, AFFINITY_TTL_MS, AFFINITY_MAX_GAP }
