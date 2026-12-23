/**
 * Incremental ledger snapshot: compact row encoding + hourly buckets.
 *
 * The activation reader persists the WINDOW's rows in this shape together with
 * each file's consumed byte offset. It deliberately does NOT persist weighted
 * quantiles: every loaded row keeps its own timestamp, so `buildHopEvidence()`
 * recomputes the 24h-aged decay weights at the CURRENT time on every load. The
 * hourly bucket is only a compaction / pruning unit — cold-cache and warm-cache
 * samples both stay in the row (`cache_read_tokens` + `input_tokens`), so the two
 * populations are still separable after a reload.
 *
 * Compact rows use short keys to keep the snapshot meaningfully smaller than
 * the raw JSONL. Decoding reproduces exactly the fields the evidence readers
 * use; unknown fields were never evidence and are dropped.
 */
export const SNAPSHOT_VERSION = 2
export const HOUR_MS = 3_600_000
export const UNKNOWN_HOUR = 'unknown'
export const NO_HOP = '__nohop'

const ENCODE = Object.freeze({
  timestamp: 't',
  actual_provider: 'p',
  provider: 'pr',
  actual_model: 'm',
  account_id: 'a',
  failure_code: 'c',
  failure_message: 'g',
  timeout_truncated: 'x',
  retry_after_ms: 'ra',
  cooldown_until_ms: 'cu',
  input_tokens: 'i',
  output_tokens: 'o',
  cache_read_tokens: 'r',
  cache_write_tokens: 'w',
  ttft_ms: 'tt',
  tokens_per_second: 'tp',
  duration_ms: 'd',
  estimated_cost_usd: '$',
  price_known: 'k',
  request_id: 'q',
  attempt_index: 'ai',
  seq: 's',
  // task_kind is evidence: index.js counts per-kind samples from the DECODED
  // window rows, so dropping it here made taskSamples permanently empty.
  task_kind: 'tk',
})
const DECODE = Object.fromEntries(Object.entries(ENCODE).map(([long, short]) => [short, long]))
const STRING_FIELDS = new Set([
  'actual_provider', 'provider', 'actual_model', 'account_id', 'failure_code', 'failure_message', 'request_id',
  'task_kind',
])
const NUMBER_FIELDS = new Set([
  'retry_after_ms', 'cooldown_until_ms', 'input_tokens', 'output_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'ttft_ms', 'tokens_per_second',
  'duration_ms', 'estimated_cost_usd', 'attempt_index', 'seq',
])

/** Epoch ms of a ledger timestamp, or NaN. */
export function rowTime(row) {
  const raw = row?.timestamp
  const at = typeof raw === 'number' ? raw : Date.parse(String(raw ?? ''))
  return Number.isFinite(at) ? at : NaN
}

/** Local-hour bucket index; undated rows get a stable sentinel. */
export function hourIndexOf(row) {
  const at = rowTime(row)
  return Number.isFinite(at) ? String(Math.floor(at / HOUR_MS)) : UNKNOWN_HOUR
}

/** `hop:provider/model`, or NO_HOP when the row has no usable route pair. */
export function hopKeyOf(row) {
  const provider = row?.actual_provider
  const model = row?.actual_model
  if (typeof provider === 'string' && provider !== ''
    && typeof model === 'string' && model !== '') return `hop:${provider}/${model}`
  return NO_HOP
}

/** One ledger row -> the compact, decodable array/object stored on disk. */
export function encodeRow(row) {
  const out = {}
  if (!row || typeof row !== 'object') return out
  for (const [long, short] of Object.entries(ENCODE)) {
    const value = row[long]
    if (value == null) continue
    if (long === 'timestamp') {
      if (typeof value === 'string' && value !== '') out[short] = value
      else if (typeof value === 'number' && Number.isFinite(value)) out[short] = new Date(value).toISOString()
      continue
    }
    if (long === 'timeout_truncated') {
      if (value === true) out[short] = 1
      continue
    }
    if (long === 'price_known') {
      if (typeof value === 'boolean') out[short] = value ? 1 : 0
      continue
    }
    if (STRING_FIELDS.has(long)) {
      if (typeof value === 'string' && value !== '') out[short] = value
      else if (typeof value === 'number' && long === 'failure_code') out[short] = String(value)
      continue
    }
    if (NUMBER_FIELDS.has(long)) {
      const number = typeof value === 'number' ? value : Number(value)
      if (Number.isFinite(number)) out[short] = number
    }
  }
  return out
}

/** Compact row -> the canonical snake_case row the evidence readers expect. */
export function decodeRow(compact) {
  const row = {}
  if (!compact || typeof compact !== 'object') return row
  for (const [short, value] of Object.entries(compact)) {
    const long = DECODE[short]
    if (!long) continue
    if (long === 'timeout_truncated') { row[long] = value === 1; continue }
    if (long === 'price_known') { row[long] = value === 1; continue }
    row[long] = value
  }
  return row
}

/** Append one row to its (hour, hop) bucket. Returns the hour index used. */
export function addRowToHours(hours, row) {
  const hour = hourIndexOf(row)
  let byHop = hours[hour]
  if (!byHop) { byHop = {}; hours[hour] = byHop }
  const hop = hopKeyOf(row)
  let list = byHop[hop]
  if (!list) { list = []; byHop[hop] = list }
  list.push(encodeRow(row))
  return hour
}

/**
 * Flatten hourly buckets back into canonical rows, oldest hour first. The
 * `unknown` bucket (undated rows) comes last; it is never pruned because an
 * undated row cannot be proven old.
 */
export function flattenHours(hours) {
  const rows = []
  const numeric = []
  for (const key of Object.keys(hours ?? {})) {
    if (key !== UNKNOWN_HOUR) numeric.push(Number(key))
  }
  numeric.sort((a, b) => a - b)
  for (const index of numeric) {
    const byHop = hours[String(index)] ?? {}
    for (const list of Object.values(byHop)) {
      for (const compact of list) rows.push(decodeRow(compact))
    }
  }
  const unknown = hours?.[UNKNOWN_HOUR]
  if (unknown) {
    for (const list of Object.values(unknown)) {
      for (const compact of list) rows.push(decodeRow(compact))
    }
  }
  return rows
}

/** Drop whole hour buckets that end at or before `cutoffMs`. */
export function pruneHours(hours, cutoffMs) {
  if (!Number.isFinite(cutoffMs)) return
  for (const key of Object.keys(hours)) {
    if (key === UNKNOWN_HOUR) continue
    const index = Number(key)
    if ((index + 1) * HOUR_MS <= cutoffMs) delete hours[key]
  }
}

/** Oldest retained hour start (ms), or null. */
export function oldestHourStart(hours) {
  let oldest = Infinity
  for (const key of Object.keys(hours ?? {})) {
    if (key === UNKNOWN_HOUR) continue
    const index = Number(key)
    if (Number.isFinite(index)) oldest = Math.min(oldest, index * HOUR_MS)
  }
  return Number.isFinite(oldest) ? oldest : null
}

/** Running token totals over the WHOLE ledger (never pruned by the window). */
export function emptyTokenTotals() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, samples: 0 }
}

/**
 * Fold one row into the token totals. Mirrors observedTokenMix()'s predicate:
 * only finite positive values are summed, and a row counts as a sample when at
 * least one field is positive.
 */
export function accumulateTokens(totals, row) {
  if (!totals || !row || typeof row !== 'object') return totals
  let counted = false
  const add = (key, value) => {
    const n = Number(value)
    if (Number.isFinite(n) && n > 0) { totals[key] += n; counted = true }
  }
  add('input', row.input_tokens)
  add('output', row.output_tokens)
  add('cacheRead', row.cache_read_tokens)
  add('cacheWrite', row.cache_write_tokens)
  if (counted) totals.samples += 1
  return totals
}

/** Token totals -> the object shape observedTokenMix() accepts. */
export function tokenTotalsObject(totals) {
  if (!totals) return null
  return {
    input_tokens: totals.input,
    output_tokens: totals.output,
    cache_read_tokens: totals.cacheRead,
    cache_write_tokens: totals.cacheWrite,
  }
}

/** A fresh snapshot state (version fields included). */
export function emptyState({ windowMs, halfLifeMs } = {}) {
  return {
    version: SNAPSHOT_VERSION,
    windowMs: Number.isFinite(windowMs) ? windowMs : 0,
    halfLifeMs: Number.isFinite(halfLifeMs) ? halfLifeMs : 0,
    savedAt: 0,
    files: {},
    hours: {},
    tokens: emptyTokenTotals(),
    totalRows: 0,
  }
}
