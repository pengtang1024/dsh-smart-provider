/**
 * Read and aggregate the real cost.jsonl ledger. Pure Node, no DSH/protocol
 * dependency, so it is directly testable. Same channel and口径 as CostMeter's
 * writer and the historical smart-cost host command.
 *
 * Aggregations are Host-side so the browser never receives the full 1.4MB
 * ledger: costDetail() returns one page of rows plus bounded timeline/byModel/
 * savings summaries. No model/provider id is hardcoded — everything is derived
 * from the ledger itself (P1: never bake a user's mix into product defaults).
 *
 * P2 (task-1): rows written before the latency metrics existed (no
 * started_at/first_token_at/finished_at/ttft_ms/... keys) aggregate exactly
 * as before — every latency read is optional and defaults to null.
 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { priceFor, pricingSource } from './pricing.js'
import { LEDGER_FIELDS as F } from './ledger-schema.js'
import { listLedgerFilesSync, localDayOf } from './ledger-shard.js'

export { localDayOf }

const DEFAULT_DIR = join(homedir(), '.dsh', 'smart-provider')

/**
 * Result cache for the cost views.
 *
 * The settings page opens, paginates and re-opens the cost panel; every call
 * used to readFileSync the WHOLE ledger (70MB measured, ~250-350ms). This is a
 * small RESULT cache (not a parsed-row cache, so memory does not double):
 *   - the key carries the ledger identity (source + mtimeMs + size) and the
 *     query args (since cutoff, or offset/limit for detail);
 *   - every call does a cheap statSync first, so an append changes the key and
 *     the cache can never serve stale rows after a write;
 *   - entries expire after 30s by default (opts.ttlMs injects a test TTL);
 *   - at most 8 entries, oldest (LRU-ish) evicted first.
 * Return shapes and inputs are unchanged.
 */
const COST_CACHE_MAX_ENTRIES = 8
const DEFAULT_COST_CACHE_TTL_MS = 30_000
const costCache = new Map()
/** Cache size reporter for stats-reset (L1 audit). */
export function costStatsCacheSize() {
  return costCache.size
}

/**
 * Drop every cached cost view. Intended for tests and for a hot ledger move:
 * the cache is otherwise module-scoped and keyed by file identity, so callers
 * normally never need this.
 */
export function clearCostStatsCache() {
  costCache.clear()
}

/** Identity of every ledger file: cheap stat per file, no read. */
function ledgerIdentity(dir) {
  const source = dir || DEFAULT_DIR
  const parts = []
  for (const file of listLedgerFilesSync(source)) {
    try {
      const stat = statSync(file.path)
      parts.push(`${file.name}:${stat.mtimeMs}:${stat.size}`)
    } catch {
      // A file that vanished between listing and stat: identity changes.
      parts.push(`${file.name}:missing`)
    }
  }
  return { source, signature: parts.length > 0 ? parts.join('|') : 'missing' }
}

function cacheTtlMs(opts) {
  const ttl = Number(opts?.ttlMs)
  return Number.isFinite(ttl) && ttl >= 0 ? ttl : DEFAULT_COST_CACHE_TTL_MS
}

function cacheRead(key, ttlMs) {
  const entry = costCache.get(key)
  if (!entry) return undefined
  if (Date.now() - entry.at > ttlMs) {
    costCache.delete(key)
    return undefined
  }
  // Refresh insertion order on a hit so eviction stays LRU.
  costCache.delete(key)
  costCache.set(key, entry)
  return entry.value
}

function cacheWrite(key, value) {
  costCache.delete(key)
  costCache.set(key, { at: Date.now(), value })
  while (costCache.size > COST_CACHE_MAX_ENTRIES) {
    costCache.delete(costCache.keys().next().value)
  }
}

/**
 * Resolve a statistics start time (ISO string or epoch ms) into a millisecond
 * cutoff. An invalid `since` is treated as ABSENT: it must never silently
 * filter the entire ledger into zero (the honest default is "no filter").
 * Exported so lib/remote.js reports the exact same normalized instant on the
 * wire without carrying a second copy of the parsing rules.
 * @param {string|number|null|undefined} since
 * @returns {number|undefined} cutoff in ms, or undefined when inactive
 */
export function sinceMs(since) {
  // |ms| beyond the Date range would make toISOString() throw RangeError and
  // turn a bad `since` into a zero summary instead of "no filter".
  const valid = ms => Number.isFinite(ms) && Math.abs(ms) <= 8.64e15
  if (since == null) return undefined
  if (typeof since === 'number') return valid(since) ? since : undefined
  if (typeof since !== 'string' || !since.trim()) return undefined
  const direct = Number(since)
  if (valid(direct)) return direct
  const parsed = Date.parse(since)
  return valid(parsed) ? parsed : undefined
}

/** @returns {string|null} canonical ISO instant, or null when inactive */
export function sinceIso(since) {
  const ms = sinceMs(since)
  return ms === undefined ? null : new Date(ms).toISOString()
}

/**
 * A row is included iff its timestamp parses to a time >= cutoff. When a
 * cutoff is active, a missing/unparsable timestamp is EXCLUDED — we cannot
 * prove the call happened after the start, so it must not inflate the total.
 * Without a cutoff (the default), all rows are kept exactly as before.
 */
function rowAfter(row, cutoff) {
  if (cutoff === undefined) return true
  const at = Date.parse(str(row?.[F.TIMESTAMP]))
  return Number.isFinite(at) && at >= cutoff
}

function loadRows(source, cutoff) {
  const rows = []
  // With a cutoff active, a shard whose local day is ENTIRELY before the
  // cutoff's local day cannot contain a qualifying row: skip opening it.
  const cutoffDay = cutoff === undefined ? null : localDayOf(cutoff)
  for (const file of listLedgerFilesSync(source)) {
    if (cutoffDay !== null && file.day !== null && file.day < cutoffDay) continue
    try {
      const text = readFileSync(file.path, 'utf8')
      for (const line of text.split('\n')) {
        if (!line) continue
        try {
          const row = JSON.parse(line)
          if (rowAfter(row, cutoff)) rows.push(row)
        } catch {
          // Corrupt line: skip it, keep the rest.
        }
      }
    } catch {
      // A missing file is a normal cold start; keep other shards.
    }
  }
  return rows
}

/**
 * @param {string|undefined} dir override directory; defaults to ~/.dsh/smart-provider
 * @param {{since?:string|number|null}} [opts] optional statistics start (ISO or epoch ms)
 */
export function readCostStats(dir, opts = {}) {
  const ttlMs = cacheTtlMs(opts)
  const { source, signature } = ledgerIdentity(dir)
  const cutoff = sinceMs(opts?.since)
  const key = `stats|${source}|${signature}|${cutoff ?? ''}`
  const cached = cacheRead(key, ttlMs)
  if (cached !== undefined) return cached

  const rows = loadRows(source, cutoff)
  let total = 0, free = 0, paid = 0, unknown = 0
  const byProvider = {}
  for (const r of rows) {
    // Cost-known is the ledger's own `price_known` flag (see costOf), the same
    // rule every other cost view uses: a placeholder `estimated_cost_usd: 0`
    // with `price_known: false` is UNKNOWN — never a free call, never summed 0.
    const cost = costOf(r)
    const known = cost !== null
    total += known ? cost : 0
    const provider = String(r?.[F.ACTUAL_PROVIDER] ?? 'unknown')
    byProvider[provider] = (byProvider[provider] ?? 0) + (known ? cost : 0)
    if (r?.[F.FAILURE_CODE] == null) {
      if (!known) unknown += 1
      else if (cost > 0) paid += 1
      else free += 1
    }
  }
  const value = {
    records: rows.length,
    estimatedCostUsd: Number(total.toFixed(12)),
    freeCount: free,
    paidCount: paid,
    unknownCount: unknown,
    failedCount: rows.length - free - paid - unknown,
    byProvider,
    source,
  }
  cacheWrite(key, value)
  return value
}

const num = v => (Number.isFinite(Number(v)) ? Number(v) : 0)
const str = v => (typeof v === 'string' ? v : '')

/**
 * Whether a cost is KNOWN is decided by the ledger's own `price_known` flag —
 * the SAME rule lib/hop-evidence.js:169 uses — never by the amount alone. A
 * writer with no price for a route records `estimated_cost_usd: 0` together
 * with `price_known: false`, and that placeholder zero used to be read as
 * "really 0 -> free", which is exactly how a PAID model was displayed as free
 * and summed as $0. `num()` above stays as-is (0 is a correct default for
 * token counts, where absence is not information).
 * @param {object} row one parsed ledger row
 * @returns {number|null} the real amount, or null when this row's price is unknown
 */
const costOf = row => {
  if (row?.[F.PRICE_KNOWN] !== true) return null
  const raw = row?.[F.ESTIMATED_COST_USD]
  if (raw == null || !Number.isFinite(Number(raw))) return null
  return Number(raw)
}
/** @returns {boolean} true iff this row carries a known price */
const costKnownOf = row => costOf(row) !== null

// `localDayOf` lives in lib/ledger-shard.js (shared with the writer's shard
// naming) and is re-exported above so existing callers/tests keep their import.

/**
 * Day-bucketed timeline, bucketed by LOCAL calendar day (see localDayOf).
 * Buckets only span days present in the ledger (no 30-day empty tail).
 * `costUsd` sums KNOWN amounts only; rows whose price is unknown are counted
 * in `unknownCalls` instead of being added as 0.
 */
function buildTimeline(rows) {
  const buckets = new Map()
  for (const r of rows) {
    const day = localDayOf(r?.[F.TIMESTAMP])
    let b = buckets.get(day)
    if (!b) { b = { day, calls: 0, costUsd: 0, unknownCalls: 0, failures: 0 }; buckets.set(day, b) }
    b.calls += 1
    const cost = costOf(r)
    if (cost === null) b.unknownCalls += 1
    else b.costUsd += cost
    if (r?.[F.FAILURE_CODE] != null) b.failures += 1
  }
  return [...buckets.values()].sort((a, b) => a.day.localeCompare(b.day)).map(b => ({
    ...b, costUsd: Number(b.costUsd.toFixed(12)),
  }))
}

/**
 * Group by actual_provider + actual_model: calls, cost, free/paid/unknown split.
 * The split is four-way: a failed row is failed, a successful row is paid when
 * its cost is known and > 0, FREE only when its cost is known and === 0, and
 * UNKNOWN when the ledger has no price for it. An unknown price must never
 * inflate freeCalls (that is exactly how a paid model got shown as "free").
 */
function buildByModel(rows) {
  const groups = new Map()
  for (const r of rows) {
    const provider = str(r?.[F.ACTUAL_PROVIDER]) || 'unknown'
    const model = str(r?.[F.ACTUAL_MODEL]) || 'unknown'
    const key = `${provider}/${model}`
    let g = groups.get(key)
    if (!g) {
      g = { provider, model, calls: 0, costUsd: 0, freeCalls: 0, paidCalls: 0, unknownCalls: 0, failedCalls: 0 }
      groups.set(key, g)
    }
    g.calls += 1
    const cost = costOf(r)
    if (cost !== null) g.costUsd += cost
    if (r?.[F.FAILURE_CODE] != null) g.failedCalls += 1
    else if (cost === null) g.unknownCalls += 1
    else if (cost > 0) g.paidCalls += 1
    else g.freeCalls += 1
  }
  return [...groups.values()]
    .sort((a, b) => b.calls - a.calls)
    .map(g => ({ ...g, costUsd: Number(g.costUsd.toFixed(12)) }))
}

/**
 * Honest "savings" estimate for free calls — never a fabricated number.
 * Resolution order per free model:
 *   1) a PAID row of the SAME model in this ledger  -> per-call cost from real data
 *   2) a PAID row of the SAME provider             -> that row's unit price (referenceModel recorded)
 *   3) pricing table priceFor(provider, model)      -> public price (referenceModel recorded)
 *   4) no comparable price                          -> known:false, amount omitted (never 0)
 * Every amount is marked estimated:true with source and referenceModel.
 */
function buildSavings(rows) {
  const priceSource = pricingSource()
  // Same-model paid unit cost from the ledger (most honest reference).
  const sameModelPaid = new Map()   // provider/model -> total cost / paid calls
  const sameProviderPaid = new Map() // provider -> total cost / paid calls
  for (const r of rows) {
    if (r?.[F.FAILURE_CODE] != null) continue
    const cost = costOf(r)
    if (cost === null || cost <= 0) continue
    const model = str(r?.[F.ACTUAL_MODEL]), provider = str(r?.[F.ACTUAL_PROVIDER])
    if (model) {
      // Same tuple key as the free rows below: a bare model id would lend
      // provider B's paid unit cost to provider A's free calls.
      const key = `${provider}/${model}`
      const e = sameModelPaid.get(key) ?? { model, cost: 0, calls: 0 }
      e.cost += cost; e.calls += 1; sameModelPaid.set(key, e)
    }
    if (provider) {
      const e = sameProviderPaid.get(provider) ?? { cost: 0, calls: 0 }
      e.cost += cost; e.calls += 1; sameProviderPaid.set(provider, e)
    }
  }
  const byFreeModel = new Map()
  for (const r of rows) {
    // Only a KNOWN zero is a free call. `costOf` returns null for an unknown
    // price, so an unpriceable model never lands in the savings report (its
    // "saving" would be fabricated from a price we do not have).
    if (r?.[F.FAILURE_CODE] != null || costOf(r) !== 0) continue
    const model = str(r?.[F.ACTUAL_MODEL]) || 'unknown'
    const provider = str(r?.[F.ACTUAL_PROVIDER]) || 'unknown'
    // Group by the (provider, model) tuple, as the ledger and the free signal
    // do. A bare-model key merged two providers' free calls into one row and
    // attributed them all to whichever provider happened to appear first.
    const key = `${provider}/${model}`
    let e = byFreeModel.get(key)
    if (!e) { e = { model, provider, freeCalls: 0, inputTokens: 0, outputTokens: 0 }; byFreeModel.set(key, e) }
    e.freeCalls += 1
    e.inputTokens += num(r?.[F.INPUT_TOKENS])
    e.outputTokens += num(r?.[F.OUTPUT_TOKENS])
  }
  // First PAID model per provider, resolved once: the per-free-model branch
  // below used to copy and scan the whole ledger for every free model.
  const firstPaidModelByProvider = new Map()
  for (const r of rows) {
    const provider = str(r?.[F.ACTUAL_PROVIDER])
    if (firstPaidModelByProvider.has(provider) || !(costOf(r) > 0)) continue
    firstPaidModelByProvider.set(provider, str(r?.[F.ACTUAL_MODEL]))
  }
  const models = [...byFreeModel.values()].map(e => {
    const base = {
      model: e.model, provider: e.provider, freeCalls: e.freeCalls,
      inputTokens: e.inputTokens, outputTokens: e.outputTokens,
      estimated: true, known: false, source: '', referenceModel: '', estimatedUsd: null,
    }
    // 1) same model paid unit cost from ledger
    const sm = sameModelPaid.get(`${e.provider}/${e.model}`)
    if (sm && sm.calls > 0) {
      const unit = (sm.cost / sm.calls)
      return { ...base, known: true, source: 'ledger-same-model', referenceModel: e.model,
        estimatedUsd: Number((unit * e.freeCalls).toFixed(6)) }
    }
    // 2) same provider paid unit cost from ledger (reference model = first paid model of provider)
    const sp = sameProviderPaid.get(e.provider)
    if (sp && sp.calls > 0 && sp.cost > 0) {
      // Step 1 already handled an exact tuple match, so the reference is the
      // first PAID model of this provider.
      const refModel = firstPaidModelByProvider.get(e.provider) || e.model
      return { ...base, known: true, source: 'ledger-same-provider', referenceModel: str(refModel),
        estimatedUsd: Number(((sp.cost / sp.calls) * e.freeCalls).toFixed(6)) }
    }
    // 3) pricing table public price for this model (may be example data)
    const price = priceFor(e.provider, e.model)
    // A 0-priced entry is NOT a comparable paid price — it is the free model
    // itself. Never present 0 as a "savings" number; mark no-comparable instead.
    if (price.known && (price.input > 0 || price.output > 0)) {
      const usd = num(e.inputTokens) * price.input + num(e.outputTokens) * price.output
      if (usd > 0) return { ...base, known: true, source: `pricing-${priceSource}`, referenceModel: e.model,
        estimatedUsd: Number(usd.toFixed(6)) }
    }
    // 4) no comparable price -> known:false, no amount (never fabricate 0)
    return base
  })
  return {
    estimated: true,
    priceSource,
    note: 'estimate-only',
    models: models.sort((a, b) => b.freeCalls - a.freeCalls),
  }
}

/**
 * Bounded cost detail for the settings page. Returns one page of recent rows
 * plus small aggregations; never the full ledger.
 * @param {string|undefined} dir
 * @param {{offset?:number, limit?:number, since?:string|number|null}} opts
 */
export function readCostDetail(dir, opts = {}) {
  const ttlMs = cacheTtlMs(opts)
  const { source, signature } = ledgerIdentity(dir)
  const cutoff = sinceMs(opts?.since)
  const offset = Math.max(0, Math.floor(num(opts.offset)))
  const limit = Math.min(200, Math.max(1, Math.floor(num(opts.limit) || 50)))
  const key = `detail|${source}|${signature}|${cutoff ?? ''}|${offset}|${limit}`
  const cached = cacheRead(key, ttlMs)
  if (cached !== undefined) return cached

  const rows = loadRows(source, cutoff)
  // Newest first; only the requested page is serialized. No key/account id in rows.
  const ordered = rows.slice().reverse()
  const page = ordered.slice(offset, offset + limit).map(r => ({
    timestamp: str(r?.[F.TIMESTAMP]),
    provider: str(r?.[F.ACTUAL_PROVIDER]),
    model: str(r?.[F.ACTUAL_MODEL]),
    inputTokens: num(r?.[F.INPUT_TOKENS]),
    outputTokens: num(r?.[F.OUTPUT_TOKENS]),
    // A row whose `price_known` is not true is UNKNOWN: `costUsd` stays null (a
    // $0.000000 would claim a free call) and `costKnown` lets the browser tell
    // "unknown" from a real 0 without re-deriving the rule.
    costUsd: costOf(r),
    costKnown: costKnownOf(r),
    failed: r?.[F.FAILURE_CODE] != null,
    requestId: str(r?.[F.REQUEST_ID]),
    // P2 (task-1): optional latency metrics. Old ledger rows simply lack
    // these keys -> null; present values pass through unchanged (never 0-faked).
    ttftMs: r?.[F.TTFT_MS] == null ? null : num(r?.[F.TTFT_MS]),
    durationMs: r?.duration_ms == null ? null : num(r?.duration_ms),
    tokensPerSecond: r?.tokens_per_second == null ? null : num(r?.tokens_per_second),
    startedAt: str(r?.started_at) || null,
    firstTokenAt: str(r?.first_token_at) || null,
    finishedAt: str(r?.finished_at) || null,
  }))
  const value = {
    total: rows.length,
    offset,
    limit,
    rows: page,
    timeline: buildTimeline(rows),
    byModel: buildByModel(rows),
    savings: buildSavings(rows),
  }
  cacheWrite(key, value)
  return value
}
