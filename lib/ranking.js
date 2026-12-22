/**
 * Account ranking — configurable multi-factor scoring for the account pool.
 *
 * Design source: 账号池择优设计.md (task-32), §8 interface contract.
 *
 * Two categories of exports:
 *   - Pure JSON metadata (no function values) for the settings UI to consume.
 *   - Runtime pure functions (no I/O beyond the local pricing table) used by
 *     AccountPool.plan() and by the "why was this account chosen" panel.
 *
 * Ranking is OFF by default. When disabled (or strategy === 'legacy') the
 * caller keeps its byte-for-byte legacy comparator; nothing here mutates state.
 */

import { priceFor, PRICE_TIER_PROXY } from './pricing.js'
import { normalizeHopEvidence } from './hop-evidence.js'

// ---------------------------------------------------------------------------
// §8.1 metadata (pure JSON)
// ---------------------------------------------------------------------------

/** Pricing fields the scorer knows about. `null` in the price table means "route does not support this field". */
export const PRICE_FIELD_REGISTRY = Object.freeze([
  { key: 'input', label: '输入', present: true, fallback: null, help: '每输入 token 单价' },
  { key: 'output', label: '输出', present: true, fallback: null, help: '每输出 token 单价，通常高于输入' },
  { key: 'cacheRead', label: '缓存命中输入', present: true, fallback: 'input', help: 'null 表示不支持，回退到输入单价' },
  { key: 'cacheWrite', label: '写缓存', present: true, fallback: 'input', help: 'null 表示不支持，回退到输入单价' },
  { key: 'reasoning', label: '推理输出', present: false, fallback: 'output', help: '定价表暂无此字段，回退到输出单价' },
  { key: 'cacheOutput', label: '缓存输出', present: false, fallback: 'output', help: '用户点名的缓存输出收费，定价表暂无，回退到输出单价' },
])

/** field -> fallback field name (or null). Kept as a plain object for UI/json consumption. */
export const PRICE_FALLBACKS = Object.freeze({
  input: null,
  output: null,
  cacheRead: 'input',
  cacheWrite: 'input',
  reasoning: 'output',
  cacheOutput: 'output',
})

export const DEFAULT_TOKEN_MIX = Object.freeze({
  input: 10, output: 1, cacheRead: 5, cacheWrite: 1, reasoning: 0, cacheOutput: 0,
})

/**
 * Speed SLA thresholds for the measured-speed bands.
 *
 * These are the pre-task-13 hard-coded values, kept as the neutral default so
 * the no-evidence path stays byte-identical. They assume an interactive
 * request; a large-context agent workload (the real 24h ledger: ttft p50
 * 4529ms / p90 6865ms) makes `fast` unreachable and puts 43.9% of real
 * requests in `slow`, so the router accepts a user override and a
 * ledger-calibrated SLA (observedSpeedSla) on top of this default.
 */
export const DEFAULT_SPEED_SLA = Object.freeze({
  fastMs: 800,
  normalMs: 2500,
  extremeMs: 8000,
  fastTps: 40,
  normalTps: 12,
})

/** Fields a speed-SLA object may override (tps thresholds are not calibrated). */
const SPEED_SLA_FIELDS = Object.freeze(['fastMs', 'normalMs', 'extremeMs', 'fastTps', 'normalTps'])

/** Strategy presets. `weights: null` means legacy/custom (no fixed weights). */
export const RANKING_STRATEGIES = Object.freeze([
  { id: 'legacy', label: '兼容模式', description: '完全保持旧行为：route 优先 + 最少使用', weights: null },
  // Balanced is the NEUTRAL preset a user can pick; the shipped default is
  // cost-first (user-decided 2026-12-11). The neutral weights stay here as a
  // preset, never as the default posture.
  { id: 'balanced', label: '均衡', description: '各项均衡，不偏向省钱或速度', weights: { cost: 0.25, speed: 0.25, tier: 0.25, load: 0.25 } },
  { id: 'cost-first', label: '成本优先', description: '长任务、批量、后台跑', weights: { cost: 0.7, speed: 0.05, tier: 0.1, load: 0.15 } },
  { id: 'speed-first', label: '速度优先', description: '交互、低延迟需求', weights: { cost: 0.1, speed: 0.65, tier: 0.1, load: 0.15 } },
  { id: 'tier-first', label: '等级优先', description: '先用高等级；配 low 方向则先耗备份额度', weights: { cost: 0.1, speed: 0.1, tier: 0.65, load: 0.15 } },
  { id: 'custom', label: '自定义', description: '用户自定义权重，保存时归一化到和 = 1', weights: null },
])

const BALANCED_WEIGHTS = Object.freeze({ cost: 0.25, speed: 0.25, tier: 0.25, load: 0.25 })

/**
 * Default attempt budget for the auto-discovered chain.
 *
 * The budget bounds DISPATCH, never ordering: the chain is built from the full
 * registry and only then sliced. 32 matches the fallback round's
 * DEFAULT_FALLBACK_MAX_ATTEMPTS, so one request's worst case stays in the same
 * order of magnitude; a configured 0 means "no cap" and is the user's explicit
 * choice (the primary attempt loop has no wall-clock budget of its own).
 */
export const DEFAULT_AUTO_CHAIN_LIMIT = 32
/** Hard ceiling for a configured budget (0 = unlimited is checked separately). */
export const AUTO_CHAIN_LIMIT_CEILING = 500

export const DEFAULT_RANKING_CONFIG = Object.freeze({
  // Default posture is cost-saving (user-decided 2026-12-11): the cost-first
  // preset is ON by default so an untouched install already prefers free and
  // cheap routes. No user's model/prices are embedded; users with their own
  // config override these values (normalizeRankingConfig).
  enabled: true,
  strategy: 'cost-first',
  autoChainLimit: DEFAULT_AUTO_CHAIN_LIMIT,
  // Two-layer routing default: ON with the cost-first preset. Task recognition
  // picks candidate tiers; inside a tier the cost-first preset weights cost
  // highest. A preset strategy fixes its weights; only `custom` uses the
  // user's explicit weights (resolveRoutingPolicy applies the preset last).
  routing: Object.freeze({ enabled: true, strategy: 'cost-first', tierPolicy: 'auto', weights: { cost: 0.7, speed: 0.05, tier: 0.1, load: 0.15 } }),
  weights: { cost: 0.7, speed: 0.05, tier: 0.1, load: 0.15 },
  tierDirection: 'high',
  respectHopRoute: true,
  priorityMode: 'hard',
  tokenMix: { input: 10, output: 1, cacheRead: 5, cacheWrite: 1, reasoning: 0, cacheOutput: 0 },
  historical: { enabled: false, window: 200, mixWeight: 0.3 },
})

export const RANKING_CONFIG_SCHEMA = Object.freeze({
  title: '账号择优',
  fields: [
    { id: 'enabled', label: '启用分级择优', type: 'boolean', default: true, help: '默认启用省钱策略；关闭则回到旧版行为（route 优先 + 最少使用）' },
    { id: 'strategy', label: '策略预设', type: 'enum', options: RANKING_STRATEGIES.map(s => s.id), default: DEFAULT_RANKING_CONFIG.strategy },
    { id: 'autoChainLimit', label: '自动链尝试上限', type: 'number', min: 0, max: AUTO_CHAIN_LIMIT_CEILING, default: DEFAULT_AUTO_CHAIN_LIMIT, help: '自动发现的链最多尝试几跳（排序后再截断）；0 = 不设限。不截断用户显式配置的链' },
    // Only visible for `custom`; preset strategies derive their weights from
    // the strategy itself, so this default never describes the active weights.
    { id: 'weights', label: '自定义权重', type: 'weights', keys: ['cost', 'speed', 'tier', 'load'], default: BALANCED_WEIGHTS, normalize: true, showWhen: { strategy: 'custom' }, help: '填任意非负数，保存时自动归一化到和 = 1' },
    { id: 'tierDirection', label: '等级方向', type: 'enum', options: ['high', 'low'], default: 'high', help: 'high = 高等级先用；low = 先消耗备份账号额度' },
    { id: 'respectHopRoute', label: '优先走链上指定路由', type: 'boolean', default: true, help: '关闭后跨 route 混排，评分完全决定首选账号' },
    { id: 'priorityMode', label: '硬优先级模式', type: 'enum', options: ['hard', 'soft'], default: 'hard', help: 'hard = 按 priority 分层，层内才评分；soft = priority 仅作同分时的 tiebreak' },
    { id: 'tokenMix', label: '典型 token 配比', type: 'tokenMix', keysFrom: 'PRICE_FIELD_REGISTRY', default: DEFAULT_TOKEN_MIX, help: '用于估算一次典型请求成本；只影响排序，不影响计费' },
    { id: 'historical', label: '账本反哺', type: 'history', default: { enabled: false, window: 200, mixWeight: 0.3 }, help: '用最近 N 条成本记录的真实 token 配比校正估算。不能反推真实单价。' },
  ],
})

export const ACCOUNT_RANKING_FIELDS = Object.freeze([
  { id: 'tier', label: '等级', type: 'enum', options: ['premium', 'standard', 'backup'], default: 'standard', help: '也接受数字 3/2/1，数字越大越高' },
  { id: 'speedTier', label: '速率档', type: 'enum', options: ['fast', 'normal', 'slow'], default: 'normal', help: '手动标记；有实测延迟（账本 ttft）时自动优先于手动档' },
  { id: 'priceTier', label: '价格档（兜底）', type: 'enum', options: ['free', 'low', 'mid', 'high'], default: 'mid', help: '仅当定价表无此路由且未覆盖单价时生效' },
  { id: 'costModel', label: '计费形态', type: 'enum', options: ['metered', 'subscription', 'free'], default: 'metered', help: '订阅制用额度消耗代价代替价格' },
  { id: 'quotaCost', label: '额度消耗代价', type: 'number', min: 0, max: 1, showWhen: { costModel: 'subscription' } },
  { id: 'priceMultiplier', label: '单价倍率', type: 'number', min: 0, default: 1, help: '0 = 免费账号，0.8 = 八折渠道' },
  { id: 'priceOverrides', label: '分项单价覆盖', type: 'priceTable', keysFrom: 'PRICE_FIELD_REGISTRY', help: '可全局覆盖，也可按 model 覆盖；留空则用 pricing.json' },
  { id: 'priority', label: '硬优先级', type: 'integer', default: 0, help: '数字越小越优先，与等级方向相反' },
  { id: 'poolStrategy', label: '池策略', type: 'enum', options: ['auto', 'rotate', 'failover', 'cost-perf'], default: '', help: '同提供商多账号时的池内排序；留空=跟随全局择优' },
  { id: 'weight', label: '权重', type: 'number', min: 0, default: 1, help: '乘在最终分上；0 = 排最后但仍会被尝试' },
])

const STRATEGY_IDS = new Set(RANKING_STRATEGIES.map(s => s.id))
const PRICE_KEYS = PRICE_FIELD_REGISTRY.map(f => f.key)
const TIER_NAMES = new Set(['premium', 'standard', 'backup'])
const SPEED_NAMES = new Set(['fast', 'normal', 'slow'])
const PRICE_TIERS = new Set(['free', 'low', 'mid', 'high'])
const COST_MODELS = new Set(['metered', 'subscription', 'free'])
/** Per-account pool strategies. Absent/invalid = no annotation (global path). */
export const POOL_STRATEGIES = Object.freeze(['auto', 'rotate', 'failover', 'cost-perf'])
const POOL_STRATEGY_SET = new Set(POOL_STRATEGIES)
// ---------------------------------------------------------------------------
// §8.2 normalization helpers
// ---------------------------------------------------------------------------

function finiteOr(value, fallback) {
  return Number.isFinite(value) ? value : fallback
}

/** True when a config object supplies at least one usable tokenMix weight. */
function hasMixValues(raw) {
  return !!raw && typeof raw === 'object'
    && PRICE_KEYS.some(key => Number.isFinite(raw[key]) && raw[key] >= 0)
}

/** Fill a tokenMix object key-by-key from DEFAULT_TOKEN_MIX; all-zero => defaults. */
function normalizeMixInput(raw) {
  const mix = {}
  let sum = 0
  for (const key of PRICE_KEYS) {
    const configured = raw?.[key]
    const v = Number.isFinite(configured) && configured >= 0 ? configured : DEFAULT_TOKEN_MIX[key]
    mix[key] = v
    sum += v
  }
  if (sum === 0) Object.assign(mix, DEFAULT_TOKEN_MIX)
  return mix
}

/**
 * Default evidence window: 3 days. One exported constant so the config default,
 * the filter's default and the caller's log label cannot drift apart.
 */
export const DEFAULT_EVIDENCE_WINDOW_DAYS = 3

/** The evidence window used by the ledger effect: 3 days by default. */
const DEFAULT_EVIDENCE_MAX_AGE_MS = DEFAULT_EVIDENCE_WINDOW_DAYS * 86_400_000

/**
 * Resolve the configurable evidence window (days). A finite positive value is
 * floored and clamped to [1, 365] so a bad config can never close the window
 * (no evidence at all) or turn it into "all of history"; anything else falls
 * back to the default. Booleans and arrays are rejected EXPLICITLY because
 * Number() coerces them surprisingly (true -> 1 day, [7] -> 7 days); a config
 * mistake must fall back to the default, never silently shorten the window.
 * Never throws.
 *
 * @param {unknown} raw configured ranking.evidenceWindowDays
 * @returns {number} whole days, 1..365
 */
export function resolveEvidenceWindowDays(raw) {
  if (typeof raw === 'boolean' || Array.isArray(raw)) return DEFAULT_EVIDENCE_WINDOW_DAYS
  const value = Number(raw)
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_EVIDENCE_WINDOW_DAYS
  return Math.min(365, Math.max(1, Math.floor(value)))
}

/**
 * ONE request-level failure signature shared by the adapter early stop and the
 * ledger-side dropRequestLevelFailures(): `code\0boundedMessage`.
 *
 * The message bound MUST match the ledger writer: sanitizeFailureMessage() cuts
 * at 300 chars and appends '…[truncated]'. The old early stop used a 160-char
 * prefix while the ledger stored 300, so a long 422 body could trigger the
 * early stop and still survive the ledger filter (README claimed one口径).
 * Applying this bound to an already-sanitized message is idempotent.
 *
 * @param {unknown} code failure code (null/'' -> UNKNOWN, matching the early stop)
 * @param {unknown} sanitizedMessage sanitized ledger message (or null)
 * @returns {string}
 */
export function failureSignature(code, sanitizedMessage) {
  const normalizedCode = typeof code === 'string' && code ? code : 'UNKNOWN'
  const text = sanitizedMessage == null ? '' : String(sanitizedMessage)
  const bounded = text.length > FAILURE_SIGNATURE_MESSAGE_MAX
    ? text.slice(0, FAILURE_SIGNATURE_MESSAGE_MAX) + FAILURE_SIGNATURE_TRUNCATED
    : text
  return `${normalizedCode}\u0000${bounded}`
}

/** Ledger-side message bound (sanitizeFailureMessage uses the same numbers). */
export const FAILURE_SIGNATURE_MESSAGE_MAX = 300
const FAILURE_SIGNATURE_TRUNCATED = '…[truncated]'

/** Future timestamps beyond this are clock skew, not "recent" evidence. */
const DEFAULT_EVIDENCE_MAX_FUTURE_MS = 60 * 60 * 1000

/**
 * v2.24 account-level attempt dimensions (AUTO data basis, READ-ONLY).
 *
 * Aggregates ledger rows by `account_id`; it never changes plan()/selection.
 * WINDOWING IS THE CALLER'S JOB: pass rows already filtered by the shared
 * evidence window (filterRecentRows / maxFutureMs). This function does not
 * re-filter by timestamp.
 *
 * Per account (bucket omits the whole account when attempts < minSamples):
 *   attempts   row count (one row = one attempt)
 *   failures   rows with a non-null failure_code
 *   rate429    failure_code === '429' rows / attempts        (omitted if 0 attempts)
 *   cooldownUntilMs {median,max} of cooldown_until_ms values (omitted if none
 *                   valid). These are EXPIRY instants (epoch ms), NOT durations.
 *   retryAfterMs median of retry_after_ms values             (omitted if none valid)
 *   attemptsToSuccess median of the FIRST successful row's attempt_index per
 *                     request_id (omitted if no success has an attempt_index)
 *   firstTrySuccessRate successful requests with attempt_index === 1 / all
 *                     successful requests with a usable attempt_index (omitted if none)
 * All numbers are finite; invalid values (NaN/Infinity/negative/non-numeric) are
 * dropped per metric. Cooldown values are the epoch-ms deadline the adapter
 * actually wrote (a "how long" duration is not derivable here).
 *
 * @param {Array<object>} rows ledger rows (snake_case, caller-windowed)
 * @param {{minSamples?:number}} [opts]
 * @returns {Record<string,object>} `{}` when there is nothing usable
 */
export function observedAccountAttempts(rows, { minSamples = 5 } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return {}
  const min = Number.isFinite(minSamples) && minSamples > 0 ? minSamples : 5
  const buckets = new Map()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const rawId = row.account_id
    if (rawId == null || rawId === '') continue
    const id = String(rawId)
    let bucket = buckets.get(id)
    if (!bucket) {
      bucket = {
        attempts: 0,
        failures: 0,
        hits429: 0,
        cooldowns: [],
        retries: [],
        // request_id -> first successful row's attempt_index (only usable ones)
        firstSuccessAttempts: new Map(),
      }
      buckets.set(id, bucket)
    }
    bucket.attempts += 1
    const code = row.failure_code
    const failed = code != null && code !== ''
    if (failed) {
      bucket.failures += 1
      if (String(code) === '429') bucket.hits429 += 1
      const cooldown = Number(row.cooldown_until_ms)
      if (Number.isFinite(cooldown) && cooldown > 0) bucket.cooldowns.push(cooldown)
      const retryAfter = Number(row.retry_after_ms)
      if (Number.isFinite(retryAfter) && retryAfter > 0) bucket.retries.push(retryAfter)
      continue
    }
    // Successful row: remember the first usable attempt for its request.
    const requestId = row.request_id
    if (requestId == null || requestId === '') continue
    const key = String(requestId)
    if (bucket.firstSuccessAttempts.has(key)) continue
    const attemptIndex = Number(row.attempt_index)
    if (Number.isInteger(attemptIndex) && attemptIndex > 0) {
      bucket.firstSuccessAttempts.set(key, attemptIndex)
    }
  }

  const out = {}
  for (const [id, bucket] of buckets) {
    if (bucket.attempts < min) continue
    const entry = { attempts: bucket.attempts, failures: bucket.failures }
    if (bucket.attempts > 0) entry.rate429 = bucket.hits429 / bucket.attempts
    if (bucket.cooldowns.length > 0) {
      entry.cooldownUntilMs = {
        median: medianOf(bucket.cooldowns),
        max: Math.max(...bucket.cooldowns),
      }
    }
    if (bucket.retries.length > 0) entry.retryAfterMs = medianOf(bucket.retries)
    const successAttempts = [...bucket.firstSuccessAttempts.values()]
    if (successAttempts.length > 0) {
      entry.attemptsToSuccess = medianOf(successAttempts)
      const firstTry = successAttempts.filter(value => value === 1).length
      entry.firstTrySuccessRate = firstTry / successAttempts.length
    }
    out[id] = entry
  }
  return out
}

/**
 * Public (serializable) ranking view: the smart-status command must not leak
 * the ledger-derived internals. Drops `effectiveMix`, `tokenMixExplicit` and
 * every `*Evidence` map; user-visible fields (strategy/weights/tokenMix/…) are
 * copied verbatim. Never mutates the input.
 *
 * @param {object|undefined} ranking
 * @returns {object} shallow copy safe for JSON
 */
export function publicRankingView(ranking) {
  if (!ranking || typeof ranking !== 'object' || Array.isArray(ranking)) return {}
  const out = {}
  for (const [key, value] of Object.entries(ranking)) {
    if (key === 'effectiveMix' || key === 'tokenMixExplicit') continue
    if (key.endsWith('Evidence')) continue
    out[key] = value
  }
  // v2.24 read-only account dimensions. Always present ({} when no ledger) so
  // smart-status has one stable key without leaking any internal evidence map.
  const dims = ranking.accountDimensions
  out.accountDimensions = dims && typeof dims === 'object' && !Array.isArray(dims) ? dims : {}
  return out
}

/**
 * Keep only ledger rows that still describe CURRENT behaviour.
 *
 * Why: outcome history and the calibrated speed SLA used to aggregate the WHOLE
 * ledger. A route that answered well six days ago kept outranking routes that
 * answer well today, and a speed SLA averaged over a week cannot follow a load
 * shift. Token mix is an aggregate by design; outcome, SLA, reliability and
 * speed all answer "how is this route doing NOW", so they share this window.
 *
 * A row whose timestamp is missing or unparseable is KEPT: dropping it would
 * silently discard evidence over a field the writer may not have stamped, and
 * the conservative direction is to keep rather than lose it.
 *
 * A row FAR IN THE FUTURE (beyond `maxFutureMs`, default 1h) is invalid clock
 * skew, not "recent": it would otherwise stay in the window forever and
 * outrank every real row. Missing/invalid timestamps remain kept (see above).
 *
 * @param {Array<object>} rows ledger rows (snake_case)
 * @param {{now?:number,maxAgeMs?:number,maxFutureMs?:number}} [opts]
 * @returns {Array<object>} a NEW array; the input is never mutated
 */
export function filterRecentRows(rows, {
  now = Date.now(),
  maxAgeMs = DEFAULT_EVIDENCE_MAX_AGE_MS,
  maxFutureMs = DEFAULT_EVIDENCE_MAX_FUTURE_MS,
} = {}) {
  if (!Array.isArray(rows)) return []
  const cutoff = now - maxAgeMs
  const futureLimit = now + (Number.isFinite(maxFutureMs) && maxFutureMs >= 0
    ? maxFutureMs : DEFAULT_EVIDENCE_MAX_FUTURE_MS)
  return rows.filter(row => {
    const raw = row?.timestamp
    // Epoch-millisecond timestamps are accepted as well as ISO strings; both
    // parse to the same instant. Anything else is "undated" and kept.
    const ts = typeof raw === 'number' ? raw : (typeof raw === 'string' ? Date.parse(raw) : NaN)
    if (!Number.isFinite(ts)) return true
    if (ts < cutoff) return false
    return ts <= futureLimit
  })
}

/**
 * C5: derive a token MIX from real ledger usage (pure, no disk I/O).
 *
 * Accepts ledger rows (snake_case `*_tokens`, with camelCase aliases for easy
 * testing) or a pre-aggregated token-totals object. Counts every row that has
 * at least one positive token count as a sample; below `minSamples` there is
 * not enough evidence and we return `null` so the caller keeps DEFAULT_TOKEN_MIX.
 *
 * The result uses the SAME scale as DEFAULT_TOKEN_MIX: weights are relative to
 * an output=1 base (each field divided by the output total). When output total
 * is 0 we divide by the smallest non-zero field total (falling back to input),
 * which avoids divide-by-zero while keeping the mix directly interchangeable
 * with DEFAULT_TOKEN_MIX. reasoning/cacheOutput have no ledger field and are
 * always 0. Only weights are produced — unit prices are never touched.
 *
 * @param {Array<object>|object} rows ledger rows or a token-totals object.
 * @param {{minSamples?:number}} [opts]
 * @returns {null|{input:number,output:number,cacheRead:number,cacheWrite:number,reasoning:number,cacheOutput:number}}
 */
export function observedTokenMix(rows, { minSamples = 20 } = {}) {
  const fields = {
    input: ['input_tokens', 'inputTokens'],
    output: ['output_tokens', 'outputTokens'],
    cacheRead: ['cache_read_tokens', 'cacheReadTokens'],
    cacheWrite: ['cache_write_tokens', 'cacheWriteTokens'],
  }
  const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

  const readRow = row => {
    for (const [key, names] of Object.entries(fields)) {
      for (const name of names) {
        const v = row?.[name]
        if (Number.isFinite(v) && v > 0) totals[key] += v
      }
    }
  }

  if (Array.isArray(rows)) rows.forEach(readRow)
  else if (rows && typeof rows === 'object') readRow(rows)

  const counted = Object.values(totals).filter(v => v > 0)
  if (counted.length === 0) return null

  // A token-totals object is already aggregated evidence from the whole ledger,
  // so it bypasses the row-count gate (the caller supplies it only when the
  // sample threshold was already met). An array of rows is gated normally.
  if (Array.isArray(rows)) {
    const samples = rows.filter(r => r && typeof r === 'object'
      && Object.values(fields).some(names => names.some(name => Number.isFinite(r?.[name]) && r[name] > 0))).length
    if (samples < minSamples) return null
  }

  // Normalize to an output=1 base; when output is absent, use the smallest
  // non-zero field total (or input as a last resort) as the divisor.
  const base = totals.output > 0 ? totals.output : Math.min(...counted)
  if (!Number.isFinite(base) || base <= 0) return null
  const mix = {}
  for (const key of Object.keys(totals)) mix[key] = totals[key] / base
  mix.reasoning = 0
  mix.cacheOutput = 0
  return mix
}

/**
 * Shared evidence predicate: does this ledger failure_code describe a ROUTE
 * failure that may feed reliability/outcome evidence?
 *
 * ABORTED is the user cancelling the request (or the caller closing the
 * stream), not the route failing — the live adapter already refuses to write
 * cooldown/health for it, and the ledger replay must use the same口径 or a
 * user's own cancellations would slowly downgrade healthy routes.
 * Everything else (SERVER/QUOTA/…), and a null/empty success marker, behaves
 * exactly as before.
 *
 * @param {unknown} code ledger failure_code
 * @returns {boolean} true when the row counts as route-failure evidence
 */
export function isRouteEvidenceFailure(code) {
  if (code == null || code === '') return false
  return String(code).toUpperCase() !== 'ABORTED'
}

/**
 * D1/D2: derive a reliability penalty basis from REAL ledger rows (pure, no
 * I/O). Only already-recorded facts are used — no model-name guessing, no
 * quality judgement. The last `window` rows (ledger order) form the near
 * window; accounts with fewer than `minSamples` rows produce no evidence so
 * sparse accounts are never penalized.
 *
 *   failRate = failures / samples   (`failure_code` null/''/absent = success)
 *   slowRate = slowSuccesses / successes   (`duration_ms > slowMs`)
 *
 * D2 RED LINE: failed requests NEVER enter the slow-rate denominator or
 * numerator — only successful rows are considered slow.
 *
 * @param {Array<object>} rows ledger rows (snake_case)
 * @param {{minSamples?:number,window?:number,slowMs?:number}} [opts]
 * @returns {null|Record<string,{failRate:number,slowRate:number,samples:number}>}
 */
export function observedReliability(rows, { minSamples = 20, window = 200, slowMs = 30000 } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const recent = Number.isFinite(window) && window > 0 ? rows.slice(-window) : rows
  const buckets = new Map()
  for (const row of recent) {
    if (!row || typeof row !== 'object') continue
    // Our OWN budget-capped deadline is not route evidence: count it as neither
    // success nor failure (same rule as observedOutcomes). Unmarked rows keep
    // the exact old behaviour.
    if (row.timeout_truncated === true) continue
    const id = row.account_id
    if (id == null || id === '') continue
    const key = String(id)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { samples: 0, failures: 0, successes: 0, slowSuccesses: 0 }
      buckets.set(key, bucket)
    }
    const code = row.failure_code
    // ABORTED (user cancellation) is not route evidence: exclude it from the
    // denominator too, or the user's own cancels would look like route fails.
    if (code != null && code !== '' && !isRouteEvidenceFailure(code)) continue
    bucket.samples += 1
    if (code != null && code !== '') {
      bucket.failures += 1
      continue // failed durations are NOT slow-success evidence (D2 red line)
    }
    bucket.successes += 1
    const duration = Number(row.duration_ms)
    if (Number.isFinite(duration) && duration > slowMs) bucket.slowSuccesses += 1
  }
  const evidence = {}
  for (const [id, bucket] of buckets) {
    if (bucket.samples < minSamples) continue
    evidence[id] = {
      failRate: bucket.failures / bucket.samples,
      slowRate: bucket.successes > 0 ? bucket.slowSuccesses / bucket.successes : 0,
      samples: bucket.samples,
    }
  }
  return Object.keys(evidence).length > 0 ? evidence : null
}

/**
 * Median of a numeric array (average of the two middle values when even).
 * Private helper for observedSpeed — a single outlier cannot move a median as
 * it would move a mean, which matters for latency tails.
 */
function medianOf(values) {
  if (!values || values.length === 0) return undefined
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * task-13 (efficiency): derive per-account speed evidence from ledger rows.
 * Shaped after observedReliability so the two ledger-derived signals share
 * the same window / minSamples semantics and can be injected side by side.
 *
 * Only SUCCESS rows count — a failed attempt's ttft/tps is never a speed
 * measurement (red line: failed rows never enter the numerator or denominator).
 * For each account the median ttft_ms and median tokens_per_second of its
 * successful rows are kept; invalid / missing per-metric values are ignored
 * for that metric only but the successful row still counts in `samples`.
 *
 * HONESTY NOTE: on the current production ledger (~111848 rows) the effective
 * speed samples are ~99.98% concentrated in a single account
 * (hop:x-opencode-free/hy4-flash-free). This function reports per-account
 * measurements only — it must NOT be presented as a global provider capability.
 *
 * @param {Array<object>} rows ledger rows (snake_case)
 * @param {{minSamples?:number,window?:number}} [opts]
 * @returns {null|Record<string,{ttftMs:number,tokensPerSecond:number,samples:number}>}
 */
export function observedSpeed(rows, { minSamples = 20, window = 200 } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const recent = Number.isFinite(window) && window > 0 ? rows.slice(-window) : rows
  const buckets = new Map()
  for (const row of recent) {
    if (!row || typeof row !== 'object') continue
    const code = row.failure_code
    if (code != null && code !== '') continue // failed rows are never speed evidence
    const id = row.account_id
    if (id == null || id === '') continue
    const key = String(id)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { samples: 0, ttfts: [], tpsValues: [] }
      buckets.set(key, bucket)
    }
    bucket.samples += 1
    const ttft = Number(row.ttft_ms)
    if (Number.isFinite(ttft) && ttft > 0) bucket.ttfts.push(ttft)
    const tps = Number(row.tokens_per_second)
    if (Number.isFinite(tps) && tps > 0) bucket.tpsValues.push(tps)
  }
  const evidence = {}
  for (const [id, bucket] of buckets) {
    if (bucket.samples < minSamples) continue
    const ttftMs = medianOf(bucket.ttfts)
    const tokensPerSecond = medianOf(bucket.tpsValues)
    if (ttftMs === undefined && tokensPerSecond === undefined) continue
    evidence[id] = {
      ...(ttftMs === undefined ? {} : { ttftMs }),
      ...(tokensPerSecond === undefined ? {} : { tokensPerSecond }),
      samples: bucket.samples,
    }
  }
  return Object.keys(evidence).length > 0 ? evidence : null
}

/**
 * Validate one speed-SLA object, merging missing fields onto DEFAULT_SPEED_SLA.
 * A PRESENT field must be a finite positive number; an invalid field rejects
 * the WHOLE object (we never silently swap just that field back to its
 * default), and after the merge the bands must be strictly ordered
 * fastMs < normalMs < extremeMs and fastTps > normalTps > 0. Returns undefined
 * when the object is unusable, so the caller falls back to DEFAULT_SPEED_SLA
 * (or to the ledger evidence in the ranking-config path). Never throws.
 *
 * @param {unknown} raw user/evidence SLA object
 * @returns {undefined|{fastMs:number,normalMs:number,extremeMs:number,fastTps:number,normalTps:number}}
 */
export function normalizeSpeedSla(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const sla = {}
  let provided = 0
  for (const field of SPEED_SLA_FIELDS) {
    if (raw[field] === undefined) {
      sla[field] = DEFAULT_SPEED_SLA[field]
      continue
    }
    const value = raw[field]
    if (!Number.isFinite(value) || value <= 0) return undefined
    sla[field] = value
    provided += 1
  }
  // An object with no recognizable field carries no information: treat it as
  // "not configured" so an empty user object cannot silently mask evidence.
  if (provided === 0) return undefined
  if (!(sla.fastMs < sla.normalMs && sla.normalMs < sla.extremeMs)) return undefined
  if (!(sla.fastTps > sla.normalTps && sla.normalTps > 0)) return undefined
  return sla
}

/**
 * True when an SLA object carries at least one usable override. Exported so
 * index.js can decide "user configured something" with the SAME rule the
 * normalizer uses, instead of keeping a second copy of the field list.
 */
export function hasSlaValues(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  return SPEED_SLA_FIELDS.some(field => Number.isFinite(raw[field]) && raw[field] > 0)
}

/** Nearest-rank percentile over an ascending array: value at ceil(p*n)-1. */
function nearestRank(sorted, p) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[index]
}

/**
 * Calibrate the speed SLA from the REAL ledger's successful ttft samples.
 *
 * LOAD-LEVEL CALIBRATION, not a provider capability claim: the ledger's speed
 * samples are ~99.98% concentrated in one account
 * (hop:x-opencode-free/hy4-flash-free), so this is an observation of the
 * workload that account serves (large-context agent requests), not a global
 * statement that every route is fast or slow.
 *
 * Only success rows with a finite positive ttft_ms count; below `minSamples`
 * there is not enough evidence and null is returned (caller keeps the default
 * SLA). `window > 0` keeps only the last N ledger rows (same semantics as
 * observedSpeed/observedReliability); window 0 (the default) aggregates the
 * WHOLE ledger. p40/p75/p95 become fastMs/normalMs/extremeMs (rounded); the
 * bands are forced strictly increasing because equal quantiles would collapse a
 * band. tps thresholds are NOT calibrated — they stay at DEFAULT_SPEED_SLA.
 *
 * @param {Array<object>} rows ledger rows (snake_case)
 * @param {{minSamples?:number,window?:number}} [opts]
 * @returns {null|{fastMs:number,normalMs:number,extremeMs:number,fastTps:number,normalTps:number}}
 */
export function observedSpeedSla(rows, { minSamples = 200, window = 0 } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return null
  const recent = Number.isFinite(window) && window > 0 ? rows.slice(-window) : rows
  const values = []
  for (const row of recent) {
    if (!row || typeof row !== 'object') continue
    const code = row.failure_code
    if (code != null && code !== '') continue // failed rows are never speed evidence
    const ttft = Number(row.ttft_ms)
    if (!Number.isFinite(ttft) || ttft <= 0) continue
    values.push(ttft)
  }
  if (values.length < minSamples) return null
  values.sort((a, b) => a - b)
  const fastMs = Math.round(nearestRank(values, 0.40))
  let normalMs = Math.round(nearestRank(values, 0.75))
  let extremeMs = Math.round(nearestRank(values, 0.95))
  if (normalMs <= fastMs) normalMs = fastMs + 1
  if (extremeMs <= normalMs) extremeMs = normalMs + 1
  return {
    fastMs,
    normalMs,
    extremeMs,
    fastTps: DEFAULT_SPEED_SLA.fastTps,
    normalTps: DEFAULT_SPEED_SLA.normalTps,
  }
}

/**
 * Fallback-ordering evidence: per-account {ok, fail} counts from real ledger
 * rows (pure, no I/O). Consumed by the adapter's last-resort round only — it is
 * a HISTORY SIGNAL, never a ranking factor and never a quality verdict.
 *
 * Why fail alone cannot condemn a route: a request-level rejection (the real
 * 2026-11-30 ledger's 422 context-limit) walks ~300 discovered routes in ONE
 * request, so one failure can be stamped on every route at once. That is why
 * ordering leads with `ok` (a route that really answered something) and uses
 * failure rate only as a tiebreak inside the same success count.
 *
 * window = 0 aggregates the whole ledger; window > 0 keeps the last N rows
 * (ledger order). Invalid input returns null so the caller keeps the exact
 * discovery order.
 *
 * KEY CONTRACT (must match the adapter's lookup): the adapter asks for
 * `hop:${provider}/${model}` (adapter.js `outcomeRank`). With configured
 * accounts the ledger's account_id is a USER id, so keying by account_id made
 * every explicit-account request miss. Therefore: when a row carries both
 * actual_provider and actual_model, key it as `hop:${provider}/${model}`;
 * otherwise fall back to account_id (legacy/implicit rows, whose account_id is
 * already exactly that hop key).
 *
 * ABORTED rows and timeout_truncated rows are not route evidence and are
 * skipped entirely (neither ok nor fail).
 *
 * @param {Array<object>} rows ledger rows (snake_case)
 * @param {{window?:number}} [opts]
 * @returns {null|Record<string,{ok:number,fail:number}>}
 */
export function observedOutcomes(rows, { window = 0 } = {}) {
  if (!Array.isArray(rows)) return null
  if (!Number.isFinite(window) || window < 0) return null
  const limit = Math.floor(window)
  const recent = limit > 0 ? rows.slice(-limit) : rows
  const buckets = new Map()
  for (const row of recent) {
    if (!row || typeof row !== 'object') continue
    // Our OWN budget-capped deadline is not route evidence: the adapter marks
    // those rows (timeout_truncated) so they count as neither success nor
    // failure. The row still exists for cost/latency accounting.
    if (row.timeout_truncated === true) continue
    const code = row.failure_code
    // ABORTED is user cancellation, not route evidence (same rule as reliability).
    if (code != null && code !== '' && !isRouteEvidenceFailure(code)) continue
    const provider = row.actual_provider
    const model = row.actual_model
    const hopKey = typeof provider === 'string' && provider !== ''
      && typeof model === 'string' && model !== ''
      ? `hop:${provider}/${model}` : undefined
    const id = hopKey ?? row.account_id
    if (id == null || id === '') continue
    const key = String(id)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { ok: 0, fail: 0 }
      buckets.set(key, bucket)
    }
    // Same success rule as observedReliability: null/'' failure_code = success.
    if (code != null && code !== '') bucket.fail += 1
    else bucket.ok += 1
  }
  if (buckets.size === 0) return null
  const evidence = {}
  for (const [id, bucket] of buckets) evidence[id] = bucket
  return evidence
}

/**
 * D3: derive the per-account CACHE-READ share of prompt tokens from the ledger.
 *
 * share = sum(cache_read_tokens) / sum(input_tokens + cache_read_tokens) over
 * that account's SUCCESSFUL rows with usable usage. This is the real hit rate
 * of the route, so the typical-cost estimate can price the prompt part with the
 * cacheRead (cheaper on most paid tables) instead of treating every prompt
 * token as fresh input.
 *
 * Only success rows count (a failed attempt's token counts are never usage
 * evidence). Accounts below minSamples produce no entry. Never mutates rows.
 *
 * @param {Array<object>} rows ledger rows (snake_case)
 * @param {{minSamples?:number}} [opts]
 * @returns {Record<string,{share:number,samples:number}>}
 */
export function observedCacheShare(rows, { minSamples = 20 } = {}) {
  if (!Array.isArray(rows)) return {}
  const need = Number.isFinite(minSamples) && minSamples >= 0 ? Math.floor(minSamples) : 20
  const buckets = new Map()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const code = row.failure_code
    if (code != null && code !== '') continue // failures are never usage evidence
    const id = row.account_id
    if (id == null || id === '') continue
    const input = Number(row.input_tokens)
    const cacheRead = Number(row.cache_read_tokens)
    if (!Number.isFinite(input) || input < 0) continue
    if (!Number.isFinite(cacheRead) || cacheRead < 0) continue
    if (input + cacheRead <= 0) continue
    const key = String(id)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { input: 0, cacheRead: 0, samples: 0 }
      buckets.set(key, bucket)
    }
    bucket.input += input
    bucket.cacheRead += cacheRead
    bucket.samples += 1
  }
  const evidence = {}
  for (const [id, bucket] of buckets) {
    if (bucket.samples < need) continue
    const total = bucket.input + bucket.cacheRead
    if (!(total > 0)) continue
    const share = bucket.cacheRead / total
    if (!Number.isFinite(share) || share < 0 || share > 1) continue
    evidence[id] = { share, samples: bucket.samples }
  }
  return evidence
}

/**
 * Drop REQUEST-LEVEL failures from a set of ledger rows before they become
 * routing evidence.
 *
 * The adapter stamps every attempt of one request with the same request_id. A
 * failure signature (failure_code + sanitized message) that hit >= minProviders
 * DISTINCT providers inside one request cannot be a per-route property — it is
 * the same request-level failure the fallback early stop already recognises
 * (422 storms used to put the same failure on hundreds of routes). Only the
 * rows carrying that request-level SIGNATURE are removed. Other
 * failures of the same request survive: a QUOTA on one account inside a storm
 * request is still account-level evidence and must keep cooling that account.
 * Success rows are always kept.
 *
 * Historical rows (before request ids existed) each carry a unique id, so they
 * group alone and are never dropped — the filter is a no-op on old ledgers.
 * Rows without a request_id are always kept. The input is never mutated.
 *
 * @param {Array<object>} rows ledger rows (snake_case)
 * @param {{minProviders?:number}} [opts]
 * @returns {Array<object>} a NEW array holding the kept row objects
 */
export function dropRequestLevelFailures(rows, { minProviders = 4 } = {}) {
  if (!Array.isArray(rows)) return []
  const threshold = Number.isFinite(minProviders) && minProviders > 0
    ? Math.floor(minProviders)
    : 4
  // request_id -> Map<signature, Set<provider>>: only failed rows with a
  // non-empty request_id are tracked; everything else is never dropped.
  const groups = new Map()
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue
    const id = row.request_id
    if (typeof id !== 'string' || id === '') continue
    const code = row.failure_code
    if (code == null || code === '') continue // success rows never count
    let signatures = groups.get(id)
    if (!signatures) {
      signatures = new Map()
      groups.set(id, signatures)
    }
    const signature = failureSignature(code, row.failure_message)
    let providers = signatures.get(signature)
    if (!providers) {
      providers = new Set()
      signatures.set(signature, providers)
    }
    providers.add(String(row.actual_provider ?? row.provider ?? ''))
  }
  const requestLevel = new Map() // request_id -> Set<signature at threshold>
  for (const [id, signatures] of groups) {
    const over = new Set()
    for (const [signature, providers] of signatures) {
      if (providers.size >= threshold) over.add(signature)
    }
    if (over.size > 0) requestLevel.set(id, over)
  }
  if (requestLevel.size === 0) return rows.slice()
  return rows.filter(row => {
    if (!row || typeof row !== 'object') return true
    const over = requestLevel.get(row.request_id)
    if (!over) return true
    const code = row.failure_code
    if (code == null || code === '') return true // success rows survive
    return !over.has(failureSignature(code, row.failure_message))
  })
}

/**
 * D3: validate a per-account cache-read share map ({share, samples}). Only a
 * finite share in [0,1] survives; samples is optional. Returns undefined when
 * nothing survives so the no-evidence path keeps the key absent.
 */
function normalizeCacheShareEvidence(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  for (const [id, entry] of Object.entries(raw)) {
    if (id.startsWith('__') || !entry || typeof entry !== 'object') continue
    const share = entry.share
    if (!Number.isFinite(share) || share < 0 || share > 1) continue
    const samples = Number(entry.samples)
    out[id] = {
      share,
      ...(Number.isFinite(samples) && samples >= 0 ? { samples } : {}),
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Validate a per-account outcome map: both counts must be finite non-negative
 * integers. Private keys and half-valid entries are dropped wholesale, and an
 * empty result returns undefined so the no-evidence path keeps the key absent
 * (the fallback order stays byte-identical).
 */
function normalizeOutcomeEvidence(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  for (const [id, entry] of Object.entries(raw)) {
    if (id.startsWith('__') || !entry || typeof entry !== 'object') continue
    const ok = entry.ok
    const fail = entry.fail
    if (!Number.isInteger(ok) || ok < 0 || !Number.isInteger(fail) || fail < 0) continue
    out[id] = { ok, fail }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Validate the ledger-derived per-task-kind effective sample counts. Only
 * positive finite counts survive; unknown/invalid kinds are dropped. Returns
 * undefined when empty so the no-evidence path keeps the key absent (task
 * weights then stay global without any change).
 */
function normalizeTaskSamples(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  for (const [kind, value] of Object.entries(raw)) {
    if (kind.startsWith('__') || typeof kind !== 'string' || kind === '') continue
    const n = Number(value)
    if (!Number.isFinite(n) || n <= 0) continue
    out[kind] = Math.floor(n)
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Validate a per-account reliability map: keep only entries whose failRate and
 * slowRate are finite numbers in [0,1]. Invalid accounts are dropped wholesale
 * (no partial/half-trusted evidence). Returns undefined when nothing survives.
 */
function normalizeReliability(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  for (const [id, entry] of Object.entries(raw)) {
    if (id.startsWith('__') || !entry || typeof entry !== 'object') continue
    const failRate = entry.failRate
    const slowRate = entry.slowRate
    const ok = Number.isFinite(failRate) && failRate >= 0 && failRate <= 1
      && Number.isFinite(slowRate) && slowRate >= 0 && slowRate <= 1
    if (ok) out[id] = { failRate, slowRate }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * task-13 (efficiency): validate a per-account speed map (ttftMs /
 * tokensPerSecond / samples), mirroring normalizeReliability. Entries need at
 * least one finite positive metric; private keys and half-invalid rows are
 * dropped wholesale. Returns undefined when nothing survives, so the no-
 * evidence path keeps the key absent and stays byte-identical.
 *
 * HONESTY: the local ledger's effective speed samples are ~99.98% from one
 * account (hop:x-opencode-free/hy4-flash-free). This is that account's
 * observation, NOT a global provider-speed capability claim.
 */
function normalizeSpeedEvidence(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  for (const [id, entry] of Object.entries(raw)) {
    if (id.startsWith('__') || !entry || typeof entry !== 'object') continue
    const ttft = entry.ttftMs === undefined || entry.ttftMs === null ? undefined : Number(entry.ttftMs)
    const tps = entry.tokensPerSecond === undefined || entry.tokensPerSecond === null
      ? undefined : Number(entry.tokensPerSecond)
    const hasTtft = Number.isFinite(ttft) && ttft > 0
    const hasTps = Number.isFinite(tps) && tps > 0
    if (!hasTtft && !hasTps) continue
    const samples = Number(entry.samples)
    out[id] = {
      ...(hasTtft ? { ttftMs: ttft } : {}),
      ...(hasTps ? { tokensPerSecond: tps } : {}),
      ...(Number.isFinite(samples) && samples >= 0 ? { samples } : {}),
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Weights: any non-negative numbers, normalized to sum 1. */
export function resolveWeights(strategy, customWeights) {
  let raw
  if (strategy === 'custom') raw = customWeights ?? BALANCED_WEIGHTS
  else {
    const preset = RANKING_STRATEGIES.find(s => s.id === strategy)
    raw = preset?.weights ?? BALANCED_WEIGHTS
  }
  const out = {}
  let sum = 0
  for (const key of ['cost', 'speed', 'tier', 'load']) {
    const v = Math.max(0, finiteOr(raw?.[key], BALANCED_WEIGHTS[key]))
    out[key] = v
    sum += v
  }
  if (sum <= 0) return { ...BALANCED_WEIGHTS }
  for (const key of Object.keys(out)) out[key] = out[key] / sum
  return out
}

/** Normalize the whole ranking block. Invalid fields fall back; never drops config. */
export function normalizeRankingConfig(value) {
  if (value === undefined || value === null) {
    // The default mix is NOT a user choice: mark it non-explicit so D3 cache-
    // share evidence can still reshape the prompt part.
    return { ...structuredClone(DEFAULT_RANKING_CONFIG), tokenMixExplicit: false }
  }
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('smart provider config `ranking` must be an object')
  }
  const strategy = STRATEGY_IDS.has(value.strategy) ? value.strategy : DEFAULT_RANKING_CONFIG.strategy
  const direction = value.tierDirection === 'low' ? 'low' : 'high'
  const mode = value.priorityMode === 'soft' ? 'soft' : 'hard'

  // C5: an explicitly configured tokenMix always wins. The ledger-derived
  // effectiveMix is only consulted when the caller confirms no explicit mix
  // was configured (no usable tokenMix values in this config object).
  // The flag lets a re-normalized config keep the ORIGINAL provenance: once
  // normalization materializes `tokenMix`, hasMixValues alone can no longer
  // tell a user choice from the ledger/default fallback.
  const explicitMix = value.tokenMixExplicit === true
    || (value.tokenMixExplicit === undefined && hasMixValues(value.tokenMix))
  const observed = !explicitMix && hasMixValues(value.effectiveMix)
  const mix = observed
    ? normalizeMixInput(value.effectiveMix)
    : normalizeMixInput(value.tokenMix)

  // D1/D2: an explicitly configured `reliability` map wins over the
  // ledger-derived `reliabilityEvidence`. Both are per-account maps of
  // {failRate, slowRate, samples}; only finite rates in [0,1] survive. No
  // evidence -> undefined, so the scoring path stays byte-identical.
  const reliability = normalizeReliability(value.reliability)
    ?? normalizeReliability(value.reliabilityEvidence)
  const reliabilityOut = reliability && Object.keys(reliability).length > 0
    ? { reliability } : {}

  // task-13 (efficiency): explicit `speed` wins over the ledger-derived
  // `speedEvidence`. Absent/invalid evidence -> key omitted (byte-identical).
  const speed = normalizeSpeedEvidence(value.speed)
    ?? normalizeSpeedEvidence(value.speedEvidence)
  const speedOut = speed && Object.keys(speed).length > 0
    ? { speed } : {}

  // Speed SLA: an explicitly configured SLA (at least one usable field) wins
  // over the ledger-calibrated `speedSlaEvidence`. An empty/invalid user object
  // is "not configured", so the evidence still applies. Neither present ->
  // key omitted, keeping the no-evidence path byte-identical.
  const userSla = hasSlaValues(value.speedSla) ? normalizeSpeedSla(value.speedSla) : undefined
  const sla = userSla ?? normalizeSpeedSla(value.speedSlaEvidence)
  const slaOut = sla ? { speedSla: sla } : {}

  // Fallback history evidence is ledger-derived and NOT user-configurable, so
  // it is kept verbatim (normalized) rather than competing with a user field.
  // Preserving it here means a volatile ranking edit cannot erase the signal
  // the adapter's fallback ordering reads.
  const outcome = normalizeOutcomeEvidence(value.outcomeEvidence)
  const outcomeOut = outcome ? { outcomeEvidence: outcome } : {}

  // D3: ledger-derived per-account cache-read share. Not user-configurable, so
  // it is kept verbatim (validated) and survives volatile re-normalization.
  const cacheShare = normalizeCacheShareEvidence(value.cacheShareEvidence)
  const cacheShareOut = cacheShare ? { cacheShareEvidence: cacheShare } : {}

  // P2: per provider/model ledger evidence for the shared hop scorer. Also
  // ledger-derived (not user-configurable), so it survives volatile edits.
  const hopEvidence = normalizeHopEvidence(value.hopEvidence)
  const hopEvidenceOut = hopEvidence ? { hopEvidence } : {}

  // Per-task-kind effective samples for weight shrinkage. Ledger-derived, so it
  // survives volatile re-normalization; absent -> weights stay global.
  const taskSamples = normalizeTaskSamples(value.taskSamples)
  const taskSamplesOut = taskSamples ? { taskSamples } : {}

  // Preset strategies ship their own weights: keep the normalized config
  // consistent with the strategy it reports (cost-first => .7/.05/.1/.15).
  // `custom` and `legacy` have no preset weights and keep the neutral fallback.
  const strategyWeights = RANKING_STRATEGIES.find(s => s.id === strategy)?.weights ?? BALANCED_WEIGHTS

  // The hop layer has its OWN 12-dimension vector; it must survive
  // normalization or the settings sliders can never reach scoreHop.
  const hopWeights = value.hopWeights && typeof value.hopWeights === 'object' && !Array.isArray(value.hopWeights)
    ? Object.fromEntries(Object.entries(value.hopWeights)
        .filter(([, v]) => Number.isFinite(v) && v >= 0))
    : null
  const hopWeightsOut = hopWeights && Object.keys(hopWeights).length ? hopWeights : null

  return {
    enabled: value.enabled === true,
    strategy,
    // Attempt budget for the auto-discovered chain: 0 is a VALID explicit
    // "unlimited"; anything else non-finite/negative is a config mistake and
    // falls back to the safe default.
    autoChainLimit: Number.isFinite(value.autoChainLimit) && value.autoChainLimit >= 0
      ? Math.min(AUTO_CHAIN_LIMIT_CEILING, Math.floor(value.autoChainLimit))
      : DEFAULT_AUTO_CHAIN_LIMIT,
    weights: {
      cost: Math.max(0, finiteOr(value.weights?.cost, strategyWeights.cost)),
      speed: Math.max(0, finiteOr(value.weights?.speed, strategyWeights.speed)),
      tier: Math.max(0, finiteOr(value.weights?.tier, strategyWeights.tier)),
      load: Math.max(0, finiteOr(value.weights?.load, strategyWeights.load)),
    },
    ...(hopWeightsOut ? { hopWeights: hopWeightsOut } : {}),
    tierDirection: direction,
    respectHopRoute: value.respectHopRoute !== false,
    priorityMode: mode,
    tokenMix: mix,
    tokenMixExplicit: explicitMix,
    historical: {
      enabled: value.historical?.enabled === true,
      window: Math.max(1, Math.floor(finiteOr(value.historical?.window, 200))),
      mixWeight: Math.min(1, Math.max(0, finiteOr(value.historical?.mixWeight, 0.3))),
    },
    ...reliabilityOut,
    ...speedOut,
    ...slaOut,
    ...outcomeOut,
    ...cacheShareOut,
    ...hopEvidenceOut,
    ...taskSamplesOut,
  }
}

/**
 * Normalize only the NEW ranking fields on one account. Invalid values fall
 * back to neutral defaults; the account itself is never dropped.
 * Merged result keeps all existing base fields untouched.
 */
export function normalizeAccountRanking(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const out = {}

  const tier = src.tier
  if (typeof tier === 'string' && TIER_NAMES.has(tier)) out.tier = tier
  else if (tier === 3 || tier === '3') out.tier = 'premium'
  else if (tier === 2 || tier === '2') out.tier = 'standard'
  else if (tier === 1 || tier === '1') out.tier = 'backup'
  else out.tier = 'standard'

  out.speedTier = SPEED_NAMES.has(src.speedTier) ? src.speedTier : 'normal'
  out.priceTier = PRICE_TIERS.has(src.priceTier) ? src.priceTier : 'mid'
  out.costModel = COST_MODELS.has(src.costModel) ? src.costModel : 'metered'
  // Invalid (non-finite OR negative) values fall back to defaults rather than
  // being clamped to 0 — a negative weight/multiplier is a config error, not
  // "the user wants 0". Only quotaCost intentionally lives in [0,1], so an
  // out-of-range value is clamped there.
  out.quotaCost = Number.isFinite(src.quotaCost)
    ? Math.min(1, Math.max(0, src.quotaCost))
    : undefined
  out.priceMultiplier = Number.isFinite(src.priceMultiplier) && src.priceMultiplier >= 0
    ? src.priceMultiplier : 1
  out.priority = Number.isFinite(src.priority) ? Math.trunc(src.priority) : 0
  out.weight = Number.isFinite(src.weight) && src.weight >= 0 ? src.weight : 1
  // Only an explicit valid strategy is kept: undefined/invalid stays OMITTED,
  // so an unannotated account keeps the byte-identical global plan() path.
  if (POOL_STRATEGY_SET.has(src.poolStrategy)) out.poolStrategy = src.poolStrategy

  const overrides = {}
  if (src.priceOverrides && typeof src.priceOverrides === 'object' && !Array.isArray(src.priceOverrides)) {
    for (const [key, value] of Object.entries(src.priceOverrides)) {
      if (key.startsWith('__')) continue // avoid prototype-ish keys leaking
      if (PRICE_KEYS.includes(key) && Number.isFinite(value) && value >= 0) overrides[key] = value
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        const perModel = {}
        for (const [field, price] of Object.entries(value)) {
          if (PRICE_KEYS.includes(field) && Number.isFinite(price) && price >= 0) perModel[field] = price
        }
        if (Object.keys(perModel).length > 0) overrides[key] = perModel
      }
    }
  }
  out.priceOverrides = overrides
  return out
}

// ---------------------------------------------------------------------------
// §3.2 / §3.3 pricing resolution
// ---------------------------------------------------------------------------

/**
 * Resolve the effective per-token price for one account/model/field.
 * Priority: per-model override > account-global override > pricing table >
 * fallback field > 0. Never throws.
 *
 * @returns {{usdPerToken:number, source:string, known:boolean}}
 *   source ∈ override | table | fallback | tier-proxy | neutral
 */
export function resolveEffectivePrice(account, model, field, opts = {}) {
  const a = account && typeof account === 'object' ? account : {}
  const ranking = a.ranking && typeof a.ranking === 'object' ? a.ranking : {}
  const overrides = ranking.priceOverrides ?? a.priceOverrides ?? {}
  const key = PRICE_KEYS.includes(field) ? field : 'input'

  // 1. per-model override
  const perModel = overrides[model]
  if (perModel && typeof perModel === 'object' && Number.isFinite(perModel[key])) {
    return { usdPerToken: Math.max(0, perModel[key]), source: 'override', known: true }
  }
  // 2. account-global override
  if (Number.isFinite(overrides[key])) {
    return { usdPerToken: Math.max(0, overrides[key]), source: 'override', known: true }
  }

  const price = priceFor(String(a.provider ?? ''), String(model ?? ''))
  // 3. pricing table row that REALLY declares this field. Declaration — not
  //    "> 0" — is the test: an explicit 0 is a real free declaration (free
  //    cache reads), while an undeclared/null field must fall through to the
  //    fallback step below. `declared` is produced by pricing.js fromEntry();
  //    absent (e.g. the coarse tier estimate) means nothing was declared.
  const declared = price.declared?.[key] === true && Number.isFinite(price[key])
  if (declared) {
    return { usdPerToken: Math.max(0, price[key]), source: price.known ? 'table' : 'fallback', known: price.known }
  }
  // 4. fallback field. A DECLARED fallback value is honoured even when it is 0
  //    (a free row's input rate is free), so idle cache fields on a zero-priced
  //    declaration still resolve to 0 instead of "unknown".
  const fallback = PRICE_FALLBACKS[key]
  if (fallback && Number.isFinite(price[fallback])
    && (price.declared?.[fallback] === true || price[fallback] > 0)) {
    return { usdPerToken: Math.max(0, price[fallback]), source: 'fallback', known: price.known }
  }
  // 5. no price data -> proxy from user-declared priceTier, else neutral
  const proxy = PRICE_TIER_PROXY[ranking.priceTier ?? a.priceTier] ?? undefined
  if (opts.useProxy !== false && proxy !== undefined) {
    // Proxy is a relative cost in [0,1]; scale to a small USD-like magnitude
    // so it stays comparable with real table prices without pretending to be one.
    return { usdPerToken: proxy * 1e-7, source: 'tier-proxy', known: false }
  }
  return { usdPerToken: 0, source: 'neutral', known: false }
}

/**
 * Typical blended cost per token from the configured mix.
 *
 * C5 mix precedence (highest first):
 *   1. an explicitly configured `cfg.tokenMix` — always wins, never overridden;
 *   2. a ledger-derived `effectiveMix` (4th arg, or `cfg.effectiveMix`) — used
 *      only when no explicit tokenMix is present. The caller is responsible
 *      for passing effectiveMix ONLY when the user did not configure tokenMix
 *      explicitly (normalizeRankingConfig already enforces this when it folds
 *      effectiveMix into tokenMix);
 *   3. DEFAULT_TOKEN_MIX when neither is available.
 *
 * This function only selects relative WEIGHTS. Unit prices are resolved by
 * resolveEffectivePrice and are never derived or modified from the mix.
 *
 * @param {object} [effectiveMix] precomputed observedTokenMix, when known.
 * @returns {{usdPerTypicalToken:number, known:boolean, rankable:boolean,
 *            breakdown:Record<string,number>}}
 *   `known` is true only when EVERY weighted price field resolved to a real
 *   table/override price. `rankable` is true when a user-declared tier proxy
 *   supplies a relative (non-zero) ordering. Consumers MUST use `rankable` for
 *   cost FACTORS and `known` for billing; a truly unknown route is neither and
 *   gets the neutral cost factor instead of masquerading as free.
 */
export function estimateTypicalCost(account, model, cfg, effectiveMix) {
  // Whether the mix is a USER choice. Normalization materializes tokenMix, so
  // it also stamps tokenMixExplicit; a raw config without the stamp keeps the
  // historical hasMixValues check.
  const explicitMix = cfg?.tokenMixExplicit === true
    || (cfg?.tokenMixExplicit === undefined && hasMixValues(cfg?.tokenMix))
  let mix = cfg?.tokenMix
  if (!hasMixValues(mix)) {
    const fallback = hasMixValues(effectiveMix) ? effectiveMix
      : (hasMixValues(cfg?.effectiveMix) ? cfg.effectiveMix : null)
    mix = fallback ? normalizeMixInput(fallback) : DEFAULT_TOKEN_MIX
  }
  // D3: a ledger-observed cache-read share reshapes ONLY the prompt part of the
  // mix (input + cacheRead keep their sum, so prompt volume is unchanged);
  // output/cacheWrite weights are untouched. An explicit user tokenMix always
  // wins, and invalid evidence is ignored. When cacheRead is priced like input
  // (the table fallback) this is mathematically a no-op.
  const share = cfg?.cacheShareEvidence?.[account?.id]?.share
  if (!explicitMix && Number.isFinite(share) && share >= 0 && share <= 1) {
    const prompt = Math.max(0, finiteOr(mix.input, 0)) + Math.max(0, finiteOr(mix.cacheRead, 0))
    mix = { ...mix, input: prompt * (1 - share), cacheRead: prompt * share }
  }
  const ranking = account?.ranking && typeof account.ranking === 'object' ? account.ranking : {}
  const multiplier = Math.max(0, finiteOr(ranking.priceMultiplier ?? account?.priceMultiplier, 1))
  const costModel = ranking.costModel ?? account?.costModel ?? 'metered'

  let total = 0
  let weightSum = 0
  let allKnown = true
  let rankable = true
  const breakdown = {}
  for (const key of PRICE_KEYS) {
    const w = Math.max(0, finiteOr(mix[key], 0))
    if (w === 0) continue
    const resolved = resolveEffectivePrice(account, model, key)
    breakdown[key] = resolved.usdPerToken
    total += w * resolved.usdPerToken
    weightSum += w
    if (resolved.known !== true) {
      allKnown = false
      // A user-DECLARED relative tier proxy is still usable for ordering (it is
      // not "no price at all"), but it never becomes billing evidence. A truly
      // unknown field (source 'neutral') is not rankable: it gets the neutral
      // cost factor instead of masquerading as free.
      if (resolved.source !== 'tier-proxy') rankable = false
    }
  }
  const blended = weightSum > 0 ? total / weightSum : 0

  if (costModel === 'free') {
    return { usdPerTypicalToken: 0, known: true, rankable: true, breakdown }
  }
  if (costModel === 'subscription') {
    const q = ranking.quotaCost ?? account?.quotaCost
    // quotaCost is an absolute [0,1] cost proxy; leave it in that domain and
    // let costScore normalize across candidates.
    return {
      usdPerTypicalToken: Number.isFinite(q) ? q : blended * 1e7,
      known: Number.isFinite(q) ? true : allKnown,
      rankable: Number.isFinite(q) ? true : rankable,
      breakdown,
    }
  }
  return { usdPerTypicalToken: blended * multiplier, known: allKnown, rankable, breakdown }
}

// ---------------------------------------------------------------------------
// §4 scoring
// ---------------------------------------------------------------------------

function normLow(value, lo, hi) {
  return lo === hi ? 1 : (hi - value) / (hi - lo)
}

const SPEED_SCORE = Object.freeze({ fast: 1, normal: 0.6, slow: 0.2 })
const TIER_SCORE = Object.freeze({ premium: 1, standard: 0.6, backup: 0.2 })

function rankingOf(account) {
  if (account?.ranking && typeof account.ranking === 'object') return account.ranking
  return account && typeof account === 'object' ? account : {}
}

/**
 * task-13 (efficiency): map one measured latency sample onto the same 0..1
 * scale the manual speedTier uses, so weights/contributions stay comparable.
 *
 * TTFT-DOMINANT banding (the old OR banding let a high tps whitewash a slow
 * first token — ~55% of real ledger samples were "slow ttft, fast tps" and got
 * inflated into the fast band; that was the "效率比省钱还慢" root cause):
 *   measured ttft <= sla.fastMs                -> 1.0 (fast), tps cannot demote it
 *   measured ttft <= sla.normalMs              -> 0.6 (normal)
 *   sla.normalMs < ttft < sla.extremeMs with
 *     tps >= sla.fastTps                       -> 0.6 (at most normal, never fast)
 *   otherwise (incl. ttft >= sla.extremeMs)    -> 0.2 (slow)
 * tps-only samples (no ttft measured) use the sla tps bands unchanged.
 * Returns null when the sample has no usable measurement.
 *
 * `sla` is merged onto DEFAULT_SPEED_SLA at the use site, so a partial or empty
 * object still scores with the default bands (never "all comparisons false");
 * omitting it reproduces the historical hard-coded bands byte-for-byte.
 */
export function measuredSpeedScore(sample, sla = DEFAULT_SPEED_SLA) {
  if (!sample || typeof sample !== 'object') return null
  const thresholds = normalizeSpeedSla(sla) ?? DEFAULT_SPEED_SLA
  const ttft = Number(sample.ttftMs)
  const tps = Number(sample.tokensPerSecond)
  const hasTtft = Number.isFinite(ttft) && ttft > 0
  const hasTps = Number.isFinite(tps) && tps > 0
  if (!hasTtft && !hasTps) return null
  // No ttft measurement: the tps-only bands remain valid and unchanged.
  if (!hasTtft) {
    if (tps >= thresholds.fastTps) return 1
    if (tps >= thresholds.normalTps) return 0.6
    return 0.2
  }
  if (ttft <= thresholds.fastMs) return 1
  if (ttft <= thresholds.normalMs) return 0.6
  if (ttft < thresholds.extremeMs && hasTps && tps >= thresholds.fastTps) return 0.6
  return 0.2
}

/**
 * Speed factor for one account — the measured-first fallback chain:
 *   1. in-process EWMA ttft/tps from this session (ctx.speedEvidence)
 *   2. configured speed evidence (cfgSpeedEvidence): an explicit `speed`
 *      config outranks ledger-derived speed evidence (ranking.speedEvidence)
 *   3. the user's hand-set speedTier
 *   4. neutral 0.5
 * `speedSla` is the effective banding (user override > ledger calibration >
 * DEFAULT_SPEED_SLA); undefined keeps the historical default bands.
 * With no measured evidence the result is byte-identical to the pre-task-13 baseline.
 */
function speedScore(account, speedEvidence, cfgSpeedEvidence, speedSla) {
  // task-13: in-process EWMA (ctx.speedEvidence) has the freshest signal and
  // always wins; the ranking-config ledger evidence is the cold-start fallback.
  const measured = measuredSpeedScore(speedEvidence?.[account?.id], speedSla)
    ?? measuredSpeedScore(cfgSpeedEvidence?.[account?.id], speedSla)
  if (measured !== null) return measured
  const r = rankingOf(account)
  return SPEED_SCORE[r.speedTier] ?? 0.5
}

function tierScore(account, cfg) {
  const r = rankingOf(account)
  let base = TIER_SCORE[r.tier]
  if (base === undefined) {
    const numeric = Number(r.tier)
    if (numeric >= 3) base = 1
    else if (numeric >= 2) base = 0.6
    else if (numeric >= 1) base = 0.2
    else base = 0.5
  }
  return cfg.tierDirection === 'low' ? 1 - base : base
}

/**
 * Collect per-account effective cost for the whole model domain (incl. cooled).
 * Value shape: `{value:number, known:boolean}`. UNKNOWN is not zero — callers
 * must never put an unknown entry into the min/max cost range.
 */
function domainCosts(domain, model, cfg) {
  const map = new Map()
  for (const a of domain) {
    const est = estimateTypicalCost(a, model, cfg)
    map.set(a.id, { value: est.usdPerTypicalToken, known: est.rankable === true })
  }
  return map
}

/** Known costs only: unknown entries are excluded from the normalization range. */
function costRange(costs) {
  const values = []
  for (const entry of costs.values()) {
    const value = entry && typeof entry === 'object' ? entry.value : entry
    const known = entry && typeof entry === 'object' ? entry.known === true : Number.isFinite(entry)
    if (known && Number.isFinite(value)) values.push(value)
  }
  if (values.length === 0) return { lo: 0, hi: 0, any: false }
  return { lo: Math.min(...values), hi: Math.max(...values), any: true }
}

/**
 * Cost factor in [0,1]. A known price is normalized against the known range;
 * an UNKNOWN price gets the neutral 0.5 (never 1.0 — that used to make unknown
 * routes tied with genuinely free ones). A known zero is the cheapest and gets
 * the top of the range, so "free" and "unknown" stay distinct states.
 */
function costFactor(entry, range) {
  const value = entry && typeof entry === 'object' ? entry.value : entry
  const known = entry && typeof entry === 'object' ? entry.known === true : false
  if (!known || !range.any || !Number.isFinite(value)) return 0.5
  // A DEGENERATE range (one known price, lo === hi) cannot rank anything: the
  // only known sample would take 1.0 while every unknown route sits at 0.5,
  // which reads as "the sole route we can price is the cheapest possible" —
  // false when that single sample is a PAID route, and it also lets an unknown
  // paid route tie a genuinely free one. Give the lone sample the neutral 0.5
  // so price ordering stays unproven until a second price exists. A single
  // known ZERO is the exception: free is provably the cheapest, keep it at 1.
  if (range.lo === range.hi) return value === 0 ? 1 : 0.5
  return Math.min(1, Math.max(0, normLow(value, range.lo, range.hi)))
}

/**
 * D1/D2: routing-only reliability penalty from the local ledger. Absent
 * evidence returns exactly 1, keeping the no-evidence path byte-identical.
 * With evidence, (1 - failRate) * (1 - slowRate) — two 0..1 factors, so both
 * failing and slow accounts are demoted more. Never quality judgement.
 */
function reliabilityPenalty(account, cfgN) {
  const evidence = cfgN.reliability?.[account?.id]
  if (!evidence) return 1
  return (1 - evidence.failRate) * (1 - evidence.slowRate)
}

/**
 * Score one account. `ctx.domainCosts` / `ctx.domainUsage` optional precomputed
 * maps; otherwise computes from `ctx.domain ?? [account]`.
 * `ctx.speedEvidence` (P2 task-1) is an optional accountId -> {ttftMs,
 * tokensPerSecond} map built from real cost.jsonl latency data; present
 * entries override the manual speedTier, absent ones fall back to it.
 */
export function scoreAccounts(accounts, model, cfg, ctx = {}) {
  const cfgN = normalizeRankingConfig(cfg)
  const w = resolveWeights(cfgN.strategy, cfgN.weights)
  const usage = ctx.usage instanceof Map ? ctx.usage : new Map(Object.entries(ctx.usage ?? {}))
  const domain = Array.isArray(ctx.domain) ? ctx.domain : accounts
  const costs = ctx.domainCosts instanceof Map ? ctx.domainCosts : domainCosts(domain, model, cfgN)
  const range = costRange(costs)
  const loadVals = domain.map(a => usage.get(a.id) ?? 0)
  const loadLo = loadVals.length ? Math.min(...loadVals) : 0
  const loadHi = loadVals.length ? Math.max(...loadVals) : 0

  return accounts.map(account => {
    const r = rankingOf(account)
    const cScore = costFactor(costs.get(account.id), range)
    // P2 (task-1): measured ttft (ctx.speedEvidence) wins over speedTier;
    // absent evidence keeps the exact pre-task-1 value. The effective SLA
    // (user override > ledger calibration > default) selects the bands.
    const sScore = speedScore(account, ctx.speedEvidence, cfgN.speed, cfgN.speedSla)
    const tScore = tierScore(account, cfgN)
    const lScore = normLow(usage.get(account.id) ?? 0, loadLo, loadHi)
    const weight = Math.max(0, finiteOr(r.weight, 1))
    const contributions = {
      cost: w.cost * cScore,
      speed: w.speed * sScore,
      tier: w.tier * tScore,
      load: w.load * lScore,
    }
    const score = weight * (contributions.cost + contributions.speed + contributions.tier + contributions.load)
      * reliabilityPenalty(account, cfgN)
    return {
      account,
      score,
      factors: { cost: cScore, speed: sScore, tier: tScore, load: lScore },
      contributions,
    }
  })
}

/** Human-readable "why this account" explanation (Chinese short sentences). */
export function explainScore(account, model, cfg, ctx = {}) {
  const cfgN = normalizeRankingConfig(cfg)
  if (!cfgN.enabled || cfgN.strategy === 'legacy') {
    return { score: null, factors: null, contributions: null, why: ['择优未启用，走旧版排序（route 优先 + 最少使用）'] }
  }
  const ranked = scoreAccounts([account], model, cfgN, ctx)
  const item = ranked[0]
  const why = []
  const r = rankingOf(account)
  if (r.tier) why.push(`等级 ${r.tier}`)
  if (r.speedTier) why.push(`速率 ${r.speedTier}`)
  why.push(`成本因素 ${item.factors.cost.toFixed(2)}`)
  why.push(`负载因素 ${item.factors.load.toFixed(2)}`)
  if ((r.priority ?? 0) !== 0) why.push(`硬优先级 ${r.priority}（数字越小越优先）`)
  // D1/D2: explain only when this account actually has ledger reliability evidence.
  const rel = cfgN.reliability?.[account.id]
  if (rel) why.push(`可靠性降权：失败率 ${(rel.failRate * 100).toFixed(0)}%，慢请求率 ${(rel.slowRate * 100).toFixed(0)}%`)
  // task-13 P2: explain the MEASURED speed actually used for the speed factor,
  // so a stale hand-set "速率 X" line above is not read as the ranking basis.
  // Same EWMA > ledger priority as speedScore(); emit only when a real sample
  // exists, so the no-evidence path stays byte-identical.
  // Mirror speedScore() exactly: score each source first, then take the first
  // USABLE measurement (EWMA > ledger). Picking the sample object with ?? here
  // would diverge when EWMA exists but is unmeasurable while ledger is valid.
  const ctxSample = ctx.speedEvidence?.[account.id]
  const cfgSample = cfgN.speed?.[account.id]
  const ctxBand = measuredSpeedScore(ctxSample, cfgN.speedSla)
  const band = ctxBand ?? measuredSpeedScore(cfgSample, cfgN.speedSla)
  const speedSample = ctxBand !== null ? ctxSample : cfgSample
  if (band !== null && speedSample) {
    const label = band === 1 ? 'fast' : band === 0.6 ? 'normal' : 'slow'
    const ttft = Number(speedSample.ttftMs)
    const tps = Number(speedSample.tokensPerSecond)
    const detail = Number.isFinite(ttft) && ttft > 0
      ? `ttft ${Math.round(ttft)}ms`
      : `tps ${Math.round(tps)}`
    why.push(`实测速率 ${label}（${detail}）`)
  }
  if (cfgN.respectHopRoute && ctx.hop && account.provider === ctx.hop.provider) {
    why.push('与链上指定路由一致，享有优先层')
  }
  return { score: item.score, factors: item.factors, contributions: item.contributions, why }
}

/**
 * task-8: reliability multiplier for the IMPLICIT pool ordering.
 *
 * `reliabilityPenalty` (used by scoreAccounts / rankAccountsForHop) is
 * demotion-only: no evidence returns exactly 1 — the MAXIMUM — so a never-tried
 * account silently outranks one with a proven-good ledger record. That is fine
 * for the explicit branch (where a user's config expresses intent), but for the
 * implicit pool it makes evidence unable to ever promote anything, which is the
 * "配置写了等于没写" bug this task fixes.
 *
 * This variant keeps the exact same (1 - failRate) * (1 - slowRate) formula for
 * every account that HAS evidence — proven records are weighted exactly as
 * before — and changes ONLY the no-evidence case: absence maps to a neutral
 * 0.75, strictly between a proven-bad account (factor 0) and a proven-perfect
 * one (factor 1). So evidence ranks good > unknown > bad, and an account with
 * no ledger history can never masquerade as the best one.
 *
 * @param {object} account
 * @param {object} cfgN normalized ranking config
 * @returns {number} multiplier in [0, 1]
 */
function implicitReliabilityMultiplier(account, cfgN) {
  const evidence = cfgN.reliability?.[account?.id]
  if (!evidence) return 0.75
  return (1 - evidence.failRate) * (1 - evidence.slowRate)
}

/**
 * task-8: order a list of (account, model) entries by the SAME scoreAccounts
 * factors the explicit branch uses, for the implicit no-config pool where each
 * chain hop is its own account and different entries may target different
 * models.
 *
 * Why not rankAccountsForHop: that comparator is per-hop (one model, one
 * domain). Here every entry carries its own model, so the domain-wide
 * normalization has to be built from the entries themselves:
 *   - cost   : estimateTypicalCost(account, entry.model) per entry, then the
 *              usual min/max normalization across the whole entry list;
 *   - load   : this.usage across the same list;
 *   - speed  : measured evidence (ctx.speedEvidence) > ledger speed map >
 *              speedTier, exactly as scoreAccounts resolves it;
 *   - tier   : the account's own tier (neutral 0.5 for implicit accounts);
 *   - reliability: the ledger map keyed by account id. Implicit ids are
 *              `hop:provider/model`, the ledger's account_id format, so the
 *              evidence lines up without any translation.
 *
 * Reliability is applied ONCE, by `implicitReliabilityMultiplier` above (so the
 * no-evidence case is neutral instead of maximal); scoreAccounts runs with its
 * own penalty stripped to avoid counting the dimension twice.
 *
 * Purely computational: no I/O, no mutation of `entries` or the accounts.
 * The sort is STABLE on purpose — equal scores keep the caller's input order
 * (chain priority), so an all-neutral list comes back exactly as it went in.
 *
 * @param {Array<{account:object, model:string}>} entries
 * @param {object} cfg ranking config
 * @param {{usage?:Map<string,number>, speedEvidence?:object}} [ctx]
 * @returns {Array} new array of the same entries, score DESC
 */
export function rankHopEntriesByScore(entries, cfg, ctx = {}) {
  if (!Array.isArray(entries)) return []
  if (entries.length < 2) return [...entries]
  const cfgN = normalizeRankingConfig(cfg)
  const accounts = entries.map(entry => entry.account)
  // Per-entry model: the cost factor must price each hop against the model it
  // would actually call, then normalize across the whole candidate list.
  const domainCosts = new Map()
  for (const entry of entries) {
    const est = estimateTypicalCost(entry.account, entry.model, cfgN)
    domainCosts.set(entry.account.id, { value: est.usdPerTypicalToken, known: est.rankable === true })
  }
  // Reliability is re-applied below with neutral-absence semantics, so the
  // shared scorer must not apply its demotion-only version a second time.
  const { reliability: _reliability, ...cfgNoReliability } = cfgN
  const scored = scoreAccounts(accounts, entries[0].model, cfgNoReliability, {
    ...ctx,
    domain: accounts,
    domainCosts,
  })
  const ranked = scored.map((item, index) => {
    const base = Number.isFinite(item.score) ? item.score : 0
    return {
      index,
      score: base * implicitReliabilityMultiplier(item.account, cfgN),
    }
  })
  // Explicit index tiebreak keeps the order stable regardless of engine.
  ranked.sort((a, b) => (b.score - a.score) || (a.index - b.index))
  return ranked.map(({ index }) => entries[index])
}

/**
 * Rank accounts for one hop — §4.3 layered comparator.
 * Layers (outer -> inner): priority hard -> respectHopRoute -> score DESC -> tiebreak.
 * Returns the same account objects, already filtered to `healthy` by the caller.
 */
export function rankAccountsForHop(domain, healthy, model, hop, cfg, ctx = {}) {
  const cfgN = normalizeRankingConfig(cfg)
  if (!cfgN.enabled || cfgN.strategy === 'legacy') {
    // Legacy comparator: route preferred, then least-used. Caller normally
    // bypasses us in this case, but keep the exact semantics as a safety net.
    const usage = ctx.usage instanceof Map ? ctx.usage : new Map(Object.entries(ctx.usage ?? {}))
    return [...healthy].sort((a, b) => {
      const ap = a.provider === hop?.provider ? 0 : 1
      const bp = b.provider === hop?.provider ? 0 : 1
      if (ap !== bp) return ap - bp
      return (usage.get(a.id) ?? 0) - (usage.get(b.id) ?? 0)
    })
  }

  const usage = ctx.usage instanceof Map ? ctx.usage : new Map(Object.entries(ctx.usage ?? {}))
  const costs = domainCosts(domain, model, cfgN)
  const range = costRange(costs)
  const loadVals = domain.map(a => usage.get(a.id) ?? 0)
  const loadLo = loadVals.length ? Math.min(...loadVals) : 0
  const loadHi = loadVals.length ? Math.max(...loadVals) : 0
  const w = resolveWeights(cfgN.strategy, cfgN.weights)

  const factorFor = account => {
    const r = rankingOf(account)
    const c = costFactor(costs.get(account.id), range)
    // P2 (task-1): measured ttft (ctx.speedEvidence) wins over speedTier;
    // absent evidence keeps the exact pre-task-1 value. Same effective SLA as
    // scoreAccounts, so the live comparator and the "why" panel cannot disagree.
    const s = speedScore(account, ctx.speedEvidence, cfgN.speed, cfgN.speedSla)
    const t = tierScore(account, cfgN)
    const l = normLow(usage.get(account.id) ?? 0, loadLo, loadHi)
    const weight = Math.max(0, finiteOr(r.weight, 1))
    return {
      score: weight * (w.cost * c + w.speed * s + w.tier * t + w.load * l)
        * reliabilityPenalty(account, cfgN),
      priority: r.priority ?? 0,
    }
  }
  const cached = new Map(healthy.map(a => [a.id, factorFor(a)]))

  return [...healthy].sort((a, b) => {
    const fa = cached.get(a.id)
    const fb = cached.get(b.id)
    // 1. priority hard layer
    if (cfgN.priorityMode === 'hard' && fa.priority !== fb.priority) return fa.priority - fb.priority
    // 2. route layer
    if (cfgN.respectHopRoute) {
      const ap = a.provider === hop?.provider ? 0 : 1
      const bp = b.provider === hop?.provider ? 0 : 1
      if (ap !== bp) return ap - bp
    }
    // 3. score descending
    if (fa.score !== fb.score) return fb.score - fa.score
    // 4. deterministic tiebreak: priority (soft only) -> usage -> id
    if (cfgN.priorityMode === 'soft' && fa.priority !== fb.priority) return fa.priority - fb.priority
    const ua = usage.get(a.id) ?? 0
    const ub = usage.get(b.id) ?? 0
    if (ua !== ub) return ua - ub
    return String(a.id).localeCompare(String(b.id))
  })
}

export default {
  RANKING_STRATEGIES, DEFAULT_RANKING_CONFIG, RANKING_CONFIG_SCHEMA,
  ACCOUNT_RANKING_FIELDS, PRICE_FIELD_REGISTRY, PRICE_FALLBACKS, DEFAULT_TOKEN_MIX, POOL_STRATEGIES,
  DEFAULT_SPEED_SLA,
  normalizeRankingConfig, normalizeAccountRanking, resolveEffectivePrice,
  estimateTypicalCost, scoreAccounts, explainScore, rankAccountsForHop, resolveWeights,
  observedReliability, observedSpeed, observedOutcomes, observedSpeedSla,
  isRouteEvidenceFailure,
  filterRecentRows, DEFAULT_EVIDENCE_WINDOW_DAYS, resolveEvidenceWindowDays,
  dropRequestLevelFailures, observedCacheShare, failureSignature, publicRankingView,
  observedAccountAttempts,
  normalizeSpeedSla, hasSlaValues, measuredSpeedScore,
}
