/**
 * Free-quota pacing evidence (pure, ledger-only).
 *
 * Free routes are usually capped per request WINDOW (e.g. one hour). We NEVER
 * invent a cap: a hop only gets pacing when the ledger actually shows a
 * cooldown/limit event, and the estimated quota is the largest number of
 * successes observed in the window just before such an event. No event =>
 * `null` => the dimension is disabled for that hop (explicit degradation).
 */
export const QUOTA_WINDOW_MS = 60 * 60 * 1000
export const QUOTA_HISTORY_BUCKETS = 24

function lowerBound(times, value) {
  let lo = 0
  let hi = times.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (times[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

function countBetween(times, from, to) {
  return Math.max(0, lowerBound(times, to) - lowerBound(times, from))
}

/** Estimate quota + a compact hourly consumption history for one hop. */
export function estimateQuotaPace(successes, cooldowns, now, windowMs = QUOTA_WINDOW_MS) {
  if (!Array.isArray(cooldowns) || cooldowns.length === 0) return null
  const times = (successes ?? []).map(s => s.at).filter(Number.isFinite).sort((a, b) => a - b)
  const events = cooldowns.map(c => c.at).filter(Number.isFinite).sort((a, b) => a - b)
  if (events.length === 0) return null
  let quota = 1
  for (const at of events) {
    quota = Math.max(quota, countBetween(times, at - windowMs, at))
  }
  const current = Math.floor(now / windowMs) * windowMs
  const buckets = []
  for (let i = QUOTA_HISTORY_BUCKETS - 1; i >= 0; i -= 1) {
    const start = current - i * windowMs
    buckets.push({ start, count: countBetween(times, start, start + windowMs) })
  }
  const lastCooldownAt = events[events.length - 1] <= now
    ? events[events.length - 1] : null
  return { windowMs, quota, events: events.length, lastCooldownAt, buckets }
}

/**
 * Consumption inside the CURRENT window at plan time. A cooldown resets the
 * counter, so buckets ending before it are ignored.
 */
export function quotaState(pace, now) {
  if (!pace || !Number.isFinite(pace.quota) || pace.quota <= 0) return null
  const windowMs = Number.isFinite(pace.windowMs) ? pace.windowMs : QUOTA_WINDOW_MS
  const from = now - windowMs
  // A cooldown resets the counter: nothing before it counts.
  const since = Number.isFinite(pace.lastCooldownAt) ? Math.max(from, pace.lastCooldownAt) : from
  if (since >= now) return { consumed: 0, quota: pace.quota, ratio: 0, remaining: 1 }
  let consumed = 0
  for (const bucket of Array.isArray(pace.buckets) ? pace.buckets : []) {
    if (!Number.isFinite(bucket?.start) || !Number.isFinite(bucket.count)) continue
    const end = bucket.start + windowMs
    if (end <= since || bucket.start >= now) continue
    if (bucket.start >= since) {
      // Every event in this bucket happened before `now` (they are recorded
      // events), so clipping the newest bucket at `now` loses nothing. The old
      // code prorated it by (now-start)/window and under-counted the current
      // hour tenfold.
      consumed += bucket.count
    } else {
      // Only the bucket straddling `since` needs a share: buckets are aligned
      // while the range [since, now] slides.
      consumed += bucket.count * ((end - since) / windowMs)
    }
  }
  const ratio = Math.min(1, Math.max(0, consumed / pace.quota))
  return { consumed, quota: pace.quota, ratio, remaining: 1 - ratio }
}

export default { QUOTA_WINDOW_MS, QUOTA_HISTORY_BUCKETS, estimateQuotaPace, quotaState }
