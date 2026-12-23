/**
 * ONE time policy for hop evidence, scoring and rate-limit recovery.
 *
 * Every dimension that uses ledger history decays with the SAME half-life and
 * lives inside the SAME window. The rate-limit RECOVERY window is a separate,
 * explicitly named hard-gate quantity derived from `retry_after_ms` /
 * `cooldown_until_ms` (or observed post-limit success), bounded to
 * [30s, 24h] — it is not another scoring half-life, so the two cannot silently
 * disagree.
 */
export const EVIDENCE_POLICY = Object.freeze({
  halfLifeMs: 24 * 60 * 60 * 1000,
  windowMs: 7 * 24 * 60 * 60 * 1000,
  minRecoveryMs: 30 * 1000,
  maxRecoveryMs: 24 * 60 * 60 * 1000,
  defaultRateLimitMs: 60 * 1000,
  defaultQuotaMs: 30 * 60 * 1000,
})

const LIMIT_CODES = new Set([
  'RATE_LIMIT', 'RATELIMIT', 'CODE_429', '429', 'FREE_COOLDOWN', 'QUOTA',
  'ACCOUNT_QUOTA', 'CODE_402', '402', 'INSUFFICIENT_BALANCE', 'BALANCE_LOW', 'FREE_QUOTA',
])
const INVALID_CODES = new Set([
  'INVALID_REQUEST', 'PARAM_COMPAT', 'UNSUPPORTED_REASONING_EFFORT',
  'CONTEXT_WINDOW_EXCEEDED', 'CONTEXT_OVERFLOW', 'CONTENT_FILTER',
  'CAPABILITY_UNSUPPORTED', 'UNSUPPORTED_CAPABILITY', 'PAYLOAD_TOO_LARGE', 'UNPROCESSABLE',
  '413', '422',
])

/** limit = transient quota/window; invalid = caller/request shape; other = rest. */
export function classifyFailure(code) {
  if (code == null || code === '') return null
  const key = String(code).toUpperCase()
  if (LIMIT_CODES.has(key)) return 'limit'
  if (INVALID_CODES.has(key)) return 'invalid'
  return 'other'
}

export function clampRecovery(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return EVIDENCE_POLICY.defaultRateLimitMs
  return Math.min(EVIDENCE_POLICY.maxRecoveryMs, Math.max(EVIDENCE_POLICY.minRecoveryMs, ms))
}

function defaultRecovery(kind) {
  return kind === 'limit:quota'
    ? EVIDENCE_POLICY.defaultQuotaMs : EVIDENCE_POLICY.defaultRateLimitMs
}

function weightedMedian(samples) {
  if (!samples.length) return undefined
  const sorted = samples.slice().sort((a, b) => a.value - b.value)
  const total = sorted.reduce((sum, s) => sum + s.weight, 0)
  if (!(total > 0)) return undefined
  let cumulative = 0
  for (const sample of sorted) {
    cumulative += sample.weight
    if (cumulative >= total / 2) return sample.value
  }
  return sorted[sorted.length - 1].value
}

/** Is the last limit event still inside its recovery window with no success after? */
export function rateLimitGate(rateLimit, now) {
  if (!rateLimit || !Number.isFinite(rateLimit.lastLimitAt)) {
    return { gated: false, recovery: null, until: null, successAfter: false }
  }
  const at = rateLimit.lastLimitAt
  const recoveryMs = clampRecovery(rateLimit.recoveryMs)
  const until = at + recoveryMs
  const successAfter = Number.isFinite(rateLimit.lastSuccessAt)
    && rateLimit.lastSuccessAt > at
  const gated = now < until && !successAfter
  const progress = Math.min(1, Math.max(0, (now - at) / recoveryMs))
  return { gated, recovery: successAfter ? 1 : progress, until, successAfter, recoveryMs }
}

/**
 * Estimate a hop's recovery window from its limit events + following successes.
 * Declared provider retry/cooldown wins; otherwise median observed time-to-next-
 * success; otherwise a kind default. Always clamped by EVIDENCE_POLICY.
 *
 * @param {Array<{at:number, weight:number, retryMs?:number, kind?:string}>} events
 * @param {Array<{at:number}>} successes
 */
export function estimateRecovery(events, successes) {
  if (!events.length) return null
  const sortedEvents = events.slice().sort((a, b) => a.at - b.at)
  const sortedSuccess = successes.slice().sort((a, b) => a.at - b.at)
  const last = sortedEvents[sortedEvents.length - 1]
  const declared = Number.isFinite(last.retryMs) && last.retryMs > 0 ? last.retryMs : undefined
  const observed = []
  for (const event of sortedEvents) {
    const hit = sortedSuccess.find(s => s.at > event.at)
    if (!hit) continue
    const delta = hit.at - event.at
    if (delta > 0 && delta <= EVIDENCE_POLICY.maxRecoveryMs) {
      observed.push({ value: delta, weight: Math.max(event.weight, 1e-6) })
    }
  }
  const successAfter = sortedSuccess.some(s => s.at > last.at)
  let recoveryMs
  if (declared) {
    recoveryMs = declared
  } else if (observed.length > 0) {
    recoveryMs = weightedMedian(observed)
  } else if (!successAfter && sortedEvents.length >= 3) {
    // Repeated limit hits with no success after the last one: the recovery is
    // unproven. Treat it like a daily window instead of reopening after 60s and
    // hammering a dead free route again.
    recoveryMs = EVIDENCE_POLICY.maxRecoveryMs
  } else {
    recoveryMs = defaultRecovery(last.kind)
  }
  return {
    lastLimitAt: last.at,
    lastLimitKind: last.kind ?? 'limit:rate',
    recoveryMs: clampRecovery(recoveryMs),
    events: sortedEvents.length,
    lastSuccessAt: sortedSuccess.length
      ? sortedSuccess[sortedSuccess.length - 1].at : null,
    observedSamples: observed.length,
  }
}

export default { EVIDENCE_POLICY, classifyFailure, clampRecovery, rateLimitGate, estimateRecovery }
