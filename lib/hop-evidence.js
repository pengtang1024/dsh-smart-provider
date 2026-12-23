/**
 * Provider/model (hop) evidence aggregation from the real cost ledger.
 *
 * One hop = one `provider/model` route. Ledger rows become the per-hop facts the
 * dimension registry scores: success composition, TTFT p50/p90, OUTPUT tokens/s
 * p50/p90, cache-hit share, known cost, failure mix, recent trend, freshness and
 * rate-limit recovery. All history uses ONE decay policy (EVIDENCE_POLICY), so
 * no dimension can quietly use a different window.
 *
 * Honesty rules:
 *   - failed rows never contribute latency/speed/cache evidence;
 *   - a cost is only recorded when `price_known === true`; unknown stays null;
 *   - limit-class failures are transient (discounted, and hard-gated while the
 *     recovery window is open); invalid-request failures weigh MORE than one.
 *
 * Pure: no I/O, no input mutation.
 */
import {
  EVIDENCE_POLICY, classifyFailure, estimateRecovery,
} from './hop-recovery.js'
import { estimateQuotaPace } from './hop-quota.js'

export const DEFAULT_HOP_EVIDENCE_OPTIONS = EVIDENCE_POLICY

function isSuccess(row) {
  const code = row?.failure_code
  return code == null || code === ''
}

function rowTime(row) {
  const raw = row?.timestamp
  const ts = typeof raw === 'number' ? raw : (typeof raw === 'string' ? Date.parse(raw) : NaN)
  return Number.isFinite(ts) ? ts : undefined
}

function hopKey(row) {
  const provider = row?.actual_provider
  const model = row?.actual_model
  if (typeof provider === 'string' && provider !== ''
    && typeof model === 'string' && model !== '') return `hop:${provider}/${model}`
  const id = row?.account_id
  return typeof id === 'string' && id.startsWith('hop:') ? id : undefined
}

function weightFor(ageMs, halfLifeMs) {
  if (!Number.isFinite(ageMs) || ageMs <= 0) return 1
  if (!Number.isFinite(halfLifeMs) || halfLifeMs <= 0) return 1
  return Math.pow(0.5, ageMs / halfLifeMs)
}

function weightedQuantile(samples, p) {
  if (!samples.length) return undefined
  const sorted = samples.slice().sort((a, b) => a.value - b.value)
  const total = sorted.reduce((sum, s) => sum + s.weight, 0)
  if (!(total > 0)) return undefined
  let cumulative = 0
  for (const sample of sorted) {
    cumulative += sample.weight
    if (cumulative >= p * total) return sample.value
  }
  return sorted[sorted.length - 1].value
}

function bucketOf(map, key) {
  let bucket = map.get(key)
  if (bucket) return bucket
  bucket = {
    weight: 0, ok: 0, fail: 0, okWeight: 0, failWeight: 0,
    limitWeight: 0, invalidWeight: 0, otherFailWeight: 0,
    limitEvents: [], successAt: [], ttft: [], tps: [],
    cacheRead: 0, promptTokens: 0, cacheWeight: 0,
    ttftCold: [],
    costWeight: 0, costSum: 0, unknownCostWeight: 0,
    recentOk: 0, recentTotal: 0, priorOk: 0, priorTotal: 0,
    lastSeen: 0,
  }
  map.set(key, bucket)
  return bucket
}

function retryMsOf(row, at) {
  const retry = Number(row?.retry_after_ms)
  if (Number.isFinite(retry) && retry > 0) return retry
  const until = Number(row?.cooldown_until_ms)
  if (Number.isFinite(until) && until > at) return until - at
  return undefined
}

/** Aggregate ledger rows into per-hop evidence (see module header). */
export function buildHopEvidence(rows, opts = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return {}
  const now = Number.isFinite(opts.now) ? opts.now : Date.now()
  const halfLifeMs = Number.isFinite(opts.halfLifeMs) && opts.halfLifeMs > 0
    ? opts.halfLifeMs : EVIDENCE_POLICY.halfLifeMs
  const windowMs = Number.isFinite(opts.windowMs) && opts.windowMs > 0
    ? opts.windowMs : EVIDENCE_POLICY.windowMs
  const priorSuccess = Number.isFinite(opts.priorSuccess) ? opts.priorSuccess : 0.9
  const priorWeight = Number.isFinite(opts.priorWeight) && opts.priorWeight >= 0
    ? opts.priorWeight : 4

  const buckets = new Map()
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.timeout_truncated === true) continue
    const key = hopKey(row)
    if (!key) continue
    const at = rowTime(row)
    const age = at === undefined ? 0 : now - at
    if (Number.isFinite(age) && age > windowMs) continue
    const weight = weightFor(age, halfLifeMs)
    const bucket = bucketOf(buckets, key)
    const when = at ?? now
    // An undated row is evidence of an OUTCOME, never of recency. It is kept on
    // purpose (the window filter never drops it), so it still counts toward the
    // outcome/cost aggregates below, but it must not claim a fresh lastSeen, a
    // success that reopens a rate-limit window, or a "recent" trend sample.
    if (at !== undefined && when > bucket.lastSeen) bucket.lastSeen = when

    const code = row.failure_code
    if (typeof code === 'string' && code.toUpperCase() === 'ABORTED') continue
    bucket.weight += weight
    const ok = isSuccess(row)
    if (ok) {
      bucket.ok += 1
      bucket.okWeight += weight
      if (at !== undefined) bucket.successAt.push({ at: when, weight })
    } else {
      bucket.fail += 1
      bucket.failWeight += weight
      const cls = classifyFailure(code)
      if (cls === 'limit') {
        bucket.limitWeight += weight
        const quota = /QUOTA|402|BALANCE/i.test(String(code))
        bucket.limitEvents.push({
          at: when, weight,
          kind: quota ? 'limit:quota' : 'limit:rate',
          retryMs: retryMsOf(row, when),
        })
      } else if (cls === 'invalid') {
        bucket.invalidWeight += weight
      } else {
        bucket.otherFailWeight += weight
      }
    }
    // Trend uses the SAME half-life as the decay policy: recent = 1 half-life.
    if (at !== undefined && when >= now - halfLifeMs) {
      bucket.recentTotal += 1
      if (ok) bucket.recentOk += 1
    } else if (at !== undefined && when >= now - 3 * halfLifeMs) {
      bucket.priorTotal += 1
      if (ok) bucket.priorOk += 1
    }

    if (!ok) continue
    const ttft = Number(row.ttft_ms)
    if (Number.isFinite(ttft) && ttft > 0) bucket.ttft.push({ value: ttft, weight })
    const tps = Number(row.tokens_per_second)
    if (Number.isFinite(tps) && tps > 0) bucket.tps.push({ value: tps, weight })
    const input = Number(row.input_tokens)
    const cacheRead = Number(row.cache_read_tokens)
    if (Number.isFinite(input) && input >= 0 && Number.isFinite(cacheRead) && cacheRead >= 0
      && input + cacheRead > 0) {
      bucket.cacheRead += cacheRead * weight
      bucket.promptTokens += (input + cacheRead) * weight
      bucket.cacheWeight += weight
      // Cold-cache TTFT: most NEW prompts have a low cache-read share, so this
      // subset is the honest latency for chain ordering. Never use warm rows as
      // a stand-in when this subset is empty.
      if (cacheRead / (input + cacheRead) < 0.5 && Number.isFinite(ttft) && ttft > 0) {
        bucket.ttftCold.push({ value: ttft, weight })
      }
    }
    // A null cost is UNKNOWN, not $0: Number(null) is 0, which used to make an
    // unknown row look like the cheapest possible hop. Same rule as
    // cost-stats.js costOf().
    const cost = row.estimated_cost_usd == null ? NaN : Number(row.estimated_cost_usd)
    if (row.price_known === true && Number.isFinite(cost) && cost >= 0) {
      bucket.costWeight += weight
      bucket.costSum += cost * weight
    } else {
      bucket.unknownCostWeight += weight
    }
  }

  const out = {}
  for (const [key, bucket] of buckets) {
    // Limit failures are transient: discount them so a burst cannot sink the
    // hop forever. Invalid-request failures weigh 3x (they are not one blip).
    const effectiveFail = bucket.limitWeight * 0.35
      + bucket.invalidWeight * 3 + bucket.otherFailWeight
    const successRate = (bucket.okWeight + priorSuccess * priorWeight)
      / (bucket.okWeight + effectiveFail + priorWeight)
    const ttftP50 = weightedQuantile(bucket.ttft, 0.5)
    const ttftP90 = weightedQuantile(bucket.ttft, 0.9)
    out[key] = {
      ok: bucket.ok,
      fail: bucket.fail,
      successRate,
      effectiveSamples: bucket.weight,
      latency: { p50: ttftP50, p90: ttftP90, samples: bucket.ttft.length },
      latencyCold: {
        p50: weightedQuantile(bucket.ttftCold, 0.5),
        p90: weightedQuantile(bucket.ttftCold, 0.9),
        samples: bucket.ttftCold.length,
      },
      outputSpeed: {
        p50: weightedQuantile(bucket.tps, 0.5),
        p90: weightedQuantile(bucket.tps, 0.9),
        samples: bucket.tps.length,
      },
      cacheHitRatio: bucket.promptTokens > 0 ? bucket.cacheRead / bucket.promptTokens : null,
      cacheSamples: bucket.cacheWeight,
      costUsd: bucket.costWeight > 0 ? bucket.costSum / bucket.costWeight : null,
      costKnown: bucket.costWeight > 0,
      knownCostSamples: bucket.costWeight,
      unknownCostSamples: bucket.unknownCostWeight,
      failures: {
        limitWeight: bucket.limitWeight,
        invalidWeight: bucket.invalidWeight,
        otherFailWeight: bucket.otherFailWeight,
      },
      trend: {
        recentOk: bucket.recentOk, recentTotal: bucket.recentTotal,
        priorOk: bucket.priorOk, priorTotal: bucket.priorTotal,
      },
      rateLimit: estimateRecovery(bucket.limitEvents, bucket.successAt),
      // Pacing is only emitted when a real cooldown EXISTS. Otherwise null =>
      // the dimension stays disabled instead of inventing a quota cap.
      quotaPace: estimateQuotaPace(bucket.successAt, bucket.limitEvents, now),
      lastSeen: bucket.lastSeen || null,
    }
  }
  return out
}

function finite(value) {
  return Number.isFinite(value) ? value : undefined
}

/** Validate a hop-evidence map after a config round-trip; never mutates it. */
export function normalizeHopEvidence(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  for (const [key, entry] of Object.entries(raw)) {
    if (!key.startsWith('hop:') || !entry || typeof entry !== 'object') continue
    const latency = entry.latency && typeof entry.latency === 'object' ? entry.latency : {}
    const latencyCold = entry.latencyCold && typeof entry.latencyCold === 'object'
      ? entry.latencyCold : {}
    const speed = entry.outputSpeed && typeof entry.outputSpeed === 'object' ? entry.outputSpeed : {}
    const failures = entry.failures && typeof entry.failures === 'object' ? entry.failures : {}
    const trend = entry.trend && typeof entry.trend === 'object' ? entry.trend : {}
    const limit = entry.rateLimit && typeof entry.rateLimit === 'object' ? entry.rateLimit : null
    const quota = entry.quotaPace && typeof entry.quotaPace === 'object' ? entry.quotaPace : null
    const successRate = finite(entry.successRate)
    const cacheHitRatio = finite(entry.cacheHitRatio)
    const costUsd = finite(entry.costUsd)
    out[key] = {
      ok: Number.isFinite(entry.ok) ? Math.max(0, Math.trunc(entry.ok)) : 0,
      fail: Number.isFinite(entry.fail) ? Math.max(0, Math.trunc(entry.fail)) : 0,
      successRate: successRate === undefined ? 0.5 : Math.min(1, Math.max(0, successRate)),
      effectiveSamples: Math.max(0, finite(entry.effectiveSamples) ?? 0),
      latency: {
        p50: finite(latency.p50), p90: finite(latency.p90),
        samples: Math.max(0, Math.trunc(finite(latency.samples) ?? 0)),
      },
      latencyCold: {
        p50: finite(latencyCold.p50), p90: finite(latencyCold.p90),
        samples: Math.max(0, Math.trunc(finite(latencyCold.samples) ?? 0)),
      },
      outputSpeed: {
        p50: finite(speed.p50), p90: finite(speed.p90),
        samples: Math.max(0, Math.trunc(finite(speed.samples) ?? 0)),
      },
      cacheHitRatio: cacheHitRatio === undefined ? null : Math.min(1, Math.max(0, cacheHitRatio)),
      cacheSamples: Math.max(0, finite(entry.cacheSamples) ?? 0),
      costUsd: entry.costKnown === true && costUsd !== undefined ? costUsd : null,
      costKnown: entry.costKnown === true && costUsd !== undefined,
      knownCostSamples: Math.max(0, finite(entry.knownCostSamples) ?? 0),
      unknownCostSamples: Math.max(0, finite(entry.unknownCostSamples) ?? 0),
      failures: {
        limitWeight: Math.max(0, finite(failures.limitWeight) ?? 0),
        invalidWeight: Math.max(0, finite(failures.invalidWeight) ?? 0),
        otherFailWeight: Math.max(0, finite(failures.otherFailWeight) ?? 0),
      },
      trend: {
        recentOk: Math.max(0, finite(trend.recentOk) ?? 0),
        recentTotal: Math.max(0, finite(trend.recentTotal) ?? 0),
        priorOk: Math.max(0, finite(trend.priorOk) ?? 0),
        priorTotal: Math.max(0, finite(trend.priorTotal) ?? 0),
      },
      rateLimit: limit && Number.isFinite(limit.lastLimitAt)
        ? {
          lastLimitAt: limit.lastLimitAt,
          lastLimitKind: typeof limit.lastLimitKind === 'string' ? limit.lastLimitKind : 'limit:rate',
          recoveryMs: Math.max(0, finite(limit.recoveryMs) ?? 0),
          events: Math.max(0, finite(limit.events) ?? 0),
          lastSuccessAt: finite(limit.lastSuccessAt),
          observedSamples: Math.max(0, finite(limit.observedSamples) ?? 0),
        }
        : null,
      quotaPace: quota && Number.isFinite(quota.quota) && quota.quota > 0
        ? {
          windowMs: Math.max(60_000, finite(quota.windowMs) ?? 3_600_000),
          quota: quota.quota,
          events: Math.max(0, finite(quota.events) ?? 0),
          lastCooldownAt: finite(quota.lastCooldownAt),
          buckets: (Array.isArray(quota.buckets) ? quota.buckets : [])
            .filter(b => Number.isFinite(b?.start) && Number.isFinite(b?.count))
            .map(b => ({ start: b.start, count: Math.max(0, b.count) })),
        }
        : null,
      lastSeen: finite(entry.lastSeen),
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export default { buildHopEvidence, normalizeHopEvidence, DEFAULT_HOP_EVIDENCE_OPTIONS }
