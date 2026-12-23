/**
 * RouteHealthRegistry core — pure functions, no DSH dependency.
 *
 * Implements 可用性自动管理设计.md §2 (data model), §3 (dual-source evidence),
 * §4 (classifyFailure P0–P4 + §4.3 rename), §7 (billing confidence), and §9
 * (interface contract). Every signature below is taken verbatim from §9;
 * `healthOf` and `registryKey` are exported because §10/§12/§2.1 refer to them.
 *
 * Hard rules carried over from the design:
 *  - state granularity is the exact (provider, modelId) tuple — never grouped
 *    by providerFamily or bare modelId (§2.1 / §6.1);
 *  - isVirtual entries never enter the registry as candidates (§2.1 / §6.2);
 *  - zero samples from both sources => UNKNOWN with confidence 0, never
 *    "unavailable" (§3.2 / §11);
 *  - the 400 codes of §4 P0 are pulled out of the coarse SERVER bucket and do
 *    NOT lower model health (§4 key correction);
 *  - a 410 Gone (or "model is not in this plan / has been deprecated") body is
 *    permanent account×model unavailability: it MUST reach the OFFLINE streak,
 *    never P4 UNKNOWN — otherwise a dead route keeps its health and is retried
 *    forever from the candidate pool (§4 P1);
 *  - a rename forces a billing recheck; only high-confidence `free` is a
 *    savings guarantee (§4.3 / §7).
 *
 * No provider or model name is hardcoded. All inputs come from the ledger,
 * session records, or the upstream id list.
 */

/** Health states (§2.2). */
export const HEALTH = Object.freeze({
  UNKNOWN: 'UNKNOWN',
  HEALTHY: 'HEALTHY',
  DEGRADED: 'DEGRADED',
  DEPRECATED: 'DEPRECATED',
})

/** Billing tiers (§2.2 / §7). */
export const BILLING_TIER = Object.freeze({
  FREE: 'free',
  METERED: 'metered',
  UNKNOWN: 'unknown',
})

/** Failure kinds (§4 table). */
export const FAILURE_KIND = Object.freeze({
  SESSION_HEADER: 'SESSION_HEADER',
  PARAM_COMPAT: 'PARAM_COMPAT',
  RENAMED: 'RENAMED',
  OFFLINE: 'OFFLINE',
  QUOTA: 'QUOTA',
  RATE_LIMIT: 'RATE_LIMIT',
  AUTH: 'AUTH',
  SERVER_JITTER: 'SERVER_JITTER',
  UNKNOWN: 'UNKNOWN',
})

/** Confidence anchors (§7 high / medium / low). Not fabricated per-case. */
const CONFIDENCE = Object.freeze({ HIGH: 0.95, MEDIUM: 0.7, LOW: 0.25 })

/** Sliding-window size for samples (§2.2 default 200). */
const DEFAULT_WINDOW = 200
/** Consecutive-failure threshold for transient kinds (§4 P1/P3; "连续≥N 次"). */
const JITTER_THRESHOLD = 3
/** Provenance-confirmed zero-cost samples needed for a medium-confidence free
 *  tier (§7 N≥20). Bare `cost <= 0` (unknown price) is NOT such evidence. */
const FREE_LEDGER_SAMPLES = 20
/** Similarity at/above which an id is "medium similar" and NOT auto-remapped (§4.3). */
const MEDIUM_SIMILARITY = 0.7

/**
 * FAILURE_STREAK_THRESHOLDS — how many consecutive failures of one kind it
 * takes to demote model health. Single source for updateHealth() and the
 * adapter (lib/adapter.js imports it; nothing re-derives the numbers).
 *
 * Conclusive-dead evidence (a bare 404/410 status, a `ModelDeprecated` body or
 * the "isn't included in <plan>" fingerprint) is a LIFE-CYCLE fact about the
 * (provider, modelId) tuple: the identity no longer exists upstream or the
 * account's plan excludes it. ONE such failure is already the answer — "three
 * strikes" was designed for evidence that accumulates, and a 410 does not
 * accumulate, it simply is. The ledger shows 5764 rows of
 * `410 {"type":"ModelDeprecated",...}` for one route alone: with the shared
 * threshold a conclusive verdict still needed 3 real requests before the
 * health demotion (and, in the adapter, the candidate-pool eviction) fired,
 * so every request after the first paid ~2 dead attempts per request.
 *
 * Text-inferred UNKNOWN_MODEL keeps the historical 3: the adapter's
 * inferCodeFromMessage() also fires on a bare "not supported" / "not found",
 * which is a request-shape gap, not a dead identity — there the id list
 * requirement and the streak both stay conservative.
 */
export const FAILURE_STREAK_THRESHOLDS = Object.freeze({
  OFFLINE: 3,
  OFFLINE_CONCLUSIVE: 1,
  SERVER_JITTER: 3,
})

/** Canonical OFFLINE streak threshold, unchanged from the historical constant. */
export const OFFLINE_THRESHOLD = FAILURE_STREAK_THRESHOLDS.OFFLINE

/**
 * Failure-code families (§4 table; mirror adapter.js:42-45 but generic).
 *
 * INTENTIONAL DIVERGENCE from lib/health-taxonomy.js: this classifier accepts
 * RAW numeric upstream codes (402/429/401/403/404/410) plus MISSING_CREDENTIAL,
 * because it also classifies third-party/older ledgers. The taxonomy's alias
 * table deliberately keys numeric codes as CODE_xxx and omits MISSING_CREDENTIAL,
 * so these sets cannot be derived from it without changing behavior. Keep them
 * local and update BOTH places when a new family is introduced.
 */
// Symbolic account-level codes mirror health-taxonomy's families (a code the
// taxonomy already calls QUOTA/RATE_LIMIT/AUTH must not fall through to
// UNKNOWN here, or it gets no cooldown and no same-account skip). Numeric codes
// stay local: the taxonomy keys them as CODE_xxx while old ledgers write raw.
const QUOTA_CODES = new Set(['QUOTA', 'ACCOUNT_QUOTA', '402',
  'INSUFFICIENT_BALANCE', 'BALANCE_LOW', 'FREE_QUOTA'])
const RATE_CODES = new Set(['RATE_LIMIT', '429', 'RATELIMIT', 'FREE_COOLDOWN'])
const AUTH_CODES = new Set(['AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', '401', '403',
  'ACCOUNT_BANNED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_DISABLED', 'MINIMAX_H3_CREDENTIALS'])
// 410 Gone is the same life-cycle fact as 404: the (provider, modelId) tuple
// no longer exists upstream, so retrying it can never succeed.
// HTTP_GONE_CODES are unambiguous on their own; the symbolic UNKNOWN_MODEL is
// inferred upstream from message text (adapter's inferCodeFromMessage also
// fires on a bare "not supported"), so it still needs the id list to avoid
// demoting a mere feature/param gap to a dead model.
const HTTP_GONE_CODES = new Set(['404', '410', '451'])
const MODEL_ABSENT_CODES = new Set(['404', '410', '451', 'UNKNOWN_MODEL'])

/**
 * CONCLUSIVE model-gone evidence — export so the adapter (dead-single-hop
 * replacement, fallback eviction) and tests read the SAME verdict the
 * classifier makes, instead of re-matching the fingerprints.
 *
 * TRUE only for the two unambiguous channels:
 *   1. a bare `404` / `410` status code — the status line itself is the
 *      life-cycle fact ("Gone" / "not found" for an exact route);
 *   2. a message fingerprint from MODEL_GONE_RE / HTTP_410_RE — the typed
 *      `ModelDeprecated` body or an explicit model-subject "not included in
 *      the plan" sentence.
 * A symbolic `UNKNOWN_MODEL` is NOT conclusive: the adapter's
 * inferCodeFromMessage() also fires on a bare "not supported", which is a
 * request-shape gap; that verdict stays streak-based (see
 * FAILURE_STREAK_THRESHOLDS).
 *
 * Pure, never throws; mirrors the P1 branch order of classifyFailure below,
 * so the two can never disagree about what counts as conclusive.
 * @param {{code?:string, message?:string}} failure normalizeFailure() output
 * @returns {boolean}
 */
export function isConclusiveModelGone(failure) {
  if (!failure || typeof failure !== 'object') return false
  const code = String(failure.code ?? '')
  const message = typeof failure.message === 'string' ? failure.message : ''
  if (HTTP_GONE_CODES.has(code)) return true
  return MODEL_GONE_RE.test(message) || HTTP_410_RE.test(message) || REGION_BLOCK_RE.test(message)
}

// §4 P0 — request-shape fingerprints. Ordered before any code-based rule so a
// coarse code like SERVER with a max_completion_tokens message classifies as
// PARAM_COMPAT instead of dragging the model down (§4 "关键纠偏").
const SESSION_HEADER_RE = /MissingSessionID|x-opencode-session/i
const PARAM_COMPAT_RE = /max_completion_tokens|developer role|invalid\s+parameter|unsupported\s+parameter|\b422\b|unprocessable/i
// Request-shape bodies that are not parameter-schema problems but still must
// not lower model health: oversize/context overflow, content-policy refusals,
// and capability gaps (tools/vision/reasoning not implemented by this route).
const CONTEXT_OVERFLOW_RE = /context.{0,24}(?:length|window|limit)|too many tokens|maximum context|prompt is too long|token count .{0,40}exceeds|input .{0,40}exceeds|oversize|payload too large|request entity too large|\b413\b/i
const CONTENT_FILTER_RE = /content[_ ]filter|safety|moderation|policy violation|\bflagged\b/i
const CAPABILITY_RE = /(?:does not|doesn't|\bnot)\s+support\s+(?:tools?|vision|images?|audio|reasoning)|unsupported\s+(?:capability|modality)|tool\s+use\s+is\s+not\s+supported/i
// Cross-adapter thinking replay contract: the upstream rejects a request whose
// historical thinking block/signature was not passed back. That is a broken
// request shape (same family as PARAM_COMPAT), not a dead model or a bad
// account — it used to fall through to P4 UNKNOWN and never reach request-level
// early stop.
const THINKING_REPLAY_RE = /thinking[^\n]{0,120}(?:passed back|invalid signature)|thinking\.signature/i
const QUOTA_RE = /\b402\b|quota|insufficient|余额|额度/i
const RATE_RE = /\b429\b|rate.?limit|too many requests/i
const AUTH_RE = /\b401\b|\b403\b|unauthori[sz]ed|invalid api key|authentication|account.{0,24}(?:banned|suspended|disabled)/i
const JITTER_RE = /\b5\d\d\b|\b408\b|timeout|transport|stream closed/i
// Transient route-quality failures that arrive as typed codes/messages.
const MALFORMED_RE = /tool call .{0,200}?(?:is not valid json|expected|unexpected token)|invalid tool|tool .{0,40}?arguments.{0,40}?(?:json|invalid)|malformed (?:response|json|sse)|\bsse\b.{0,40}?(?:parse|error)/i
const NETWORK_RE = /getaddrinfo|enotfound|eai_again|dns (?:lookup|error|resolution)|certificate|self[- ]signed|\bcert_|tls handshake|ssl (?:error|handshake)|proxy|econnrefused|econnreset|etimedout|socket hang up|connection error|network error/i
const REGION_BLOCK_RE = /unavailable for legal reasons|not available in your (?:country|region)|regional? (?:block|restriction)/i
const MALFORMED_CODES = new Set([
  'MALFORMED_RESPONSE', 'TOOL_CALL_INVALID', 'SSE_PARSE_ERROR', 'RESPONSE_PARSE_ERROR',
])
const NETWORK_CODES = new Set(['NETWORK', 'DNS', 'TLS', 'PROXY'])

/**
 * §4 P1 — permanent account×model unavailability fingerprints.
 *
 * These bodies mean "this account may never call this model again" (not in the
 * plan/allowlist, deprecated, or the model identity is gone), so retrying the
 * same route is guaranteed to fail: they must become OFFLINE and move model
 * health, never fall through to P4 UNKNOWN. Real ledger evidence: 5764 rows of
 * `410 {"type":"ModelDeprecated",...}` and ~11k rows of
 * `400 ... "Model <id> isn't included in <plan>"` were all classified UNKNOWN
 * with affectsModelHealth=false, so dead routes were retried forever.
 *
 * Deliberately narrow. Every alternative that could also describe a request
 * field or a parameter is anchored to an explicit "model" subject, because
 * "the `store` parameter has been deprecated" / "X is not included in the
 * request" are PARAM_COMPAT-class problems and must not kill a model. No bare
 * `not supported` / `not available` / `invalid` either — those are P0 or
 * transient. The P0 branch above still wins over this one.
 */
const MODEL_GONE_RE = new RegExp([
  // Plan / allowlist scope. Every alternative is anchored to an explicit model
  // subject or to a plan-scope noun, so "the `user` field isn't included in the
  // schema" (a request-shape problem) can never be read as a dead model.
  String.raw`\bmodel\b[^\n]{0,120}?isn['’]?t\s+included\s+in`,
  String.raw`\bmodel\b[^\n]{0,120}?not\s+included\s+in`,
  String.raw`isn['’]?t\s+included\s+in\s+(?:your|the|this)\s+(?:plan|subscription|package|tier|allowlist)`,
  // Upstream deprecation: the typed tag, or a model subject + deprecated.
  String.raw`\bmodeldeprecated\b`,
  String.raw`\bmodel\b[^\n]{0,120}?has\s+been\s+deprecated`,
  // Credential/plan scope does not cover this model.
  String.raw`no\s+access\s+to\s+(?:this\s+|the\s+)?model`,
  String.raw`not\s+available\s+in\s+your\s+(?:plan|subscription|package|tier)`,
  // The model identity itself no longer exists ("Model X not found").
  // Bounded to the model name + a few tokens so a tool/function name that is
  // "not found" inside a model's output never looks like a dead model.
  String.raw`\bmodel\s+[^\s.]+(?:\s+[^\s.]+){0,4}\s+(?:was\s+|is\s+)?(?:not\s+found|does\s+not\s+exist|decommissioned)`,
].join('|'), 'i')

/**
 * The `410` status embedded in the message text. Upstream bodies are not
 * always a clean code field (the ledger shows `410: {...}` inside the message
 * of a PI_AI_ERROR row), so the status is read from the text too. Anchored to
 * a real status position — a leading `410:`, a bracketed `(410)`, an explicit
 * `HTTP 410` / `status 410` / `code 410`, or `410 gone` — so a model id or a
 * token count that merely contains the digits is never read as Gone.
 */
const HTTP_410_RE = /(?:^\s*410\s*:|\(410\)|\b(?:http|status|code)\s*[:=]?\s*410\b|\b410\s+gone\b)/i

/** §2.1 registryKey(key) = `${provider}::${modelId}`. */
export function registryKey(key) {
  if (!key || typeof key !== 'object') return ''
  const provider = typeof key.provider === 'string' ? key.provider : ''
  const modelId = typeof key.modelId === 'string' ? key.modelId : ''
  if (!provider || !modelId) return ''
  return `${provider}::${modelId}`
}

function emptyRecord(key) {
  return {
    key: {
      provider: key.provider,
      modelId: key.modelId,
      providerFamily: typeof key.providerFamily === 'string' ? key.providerFamily : key.provider,
      isVirtual: key.isVirtual === true,
    },
    health: HEALTH.UNKNOWN,
    billingTier: BILLING_TIER.UNKNOWN,
    confidence: 0,
    samples: { success: 0, failure: 0 },
    failureKinds: {},
    lastSuccessAt: undefined,
    lastFailureAt: undefined,
    relatedIds: [],
    updatedAt: 0,
    // §7 signal carrier (implementation detail; public shape is the §9 contract).
    // confirmedFree 只由「有来源确认的真实零成本」样本递增，占位零不算（见 updateHealth）。
    billing: { freeSamples: 0, meteredSamples: 0, confirmedFree: 0, upstreamFree: false, upstreamMetered: false },
  }
}

/** Clone a record without touching the input (§9 "纯更新，不改入参"). */
function cloneRecord(r) {
  return {
    ...r,
    key: { ...r.key },
    samples: { ...r.samples },
    failureKinds: { ...r.failureKinds },
    relatedIds: Array.isArray(r.relatedIds) ? [...r.relatedIds] : [],
    // 旧记录缺 confirmedFree 时补默认 0，避免合并丢字段。
    billing: { confirmedFree: 0, ...(r.billing ?? { freeSamples: 0, meteredSamples: 0, upstreamFree: false, upstreamMetered: false }) },
  }
}

/** §4.3 normalize: strip free/preview suffixes, lowercase, erase separators. */
function normalizeId(id) {
  if (typeof id !== 'string') return ''
  let s = id.toLowerCase()
  for (const suffix of ['-preview-free', '-free', '-preview']) {
    if (s.endsWith(suffix)) { s = s.slice(0, -suffix.length); break }
  }
  return s.replace(/[-_]/g, '')
}

/** Levenshtein ratio for "medium similarity" (§4.3), no external dependency. */
function similarity(a, b) {
  const x = normalizeId(a), y = normalizeId(b)
  if (!x || !y) return 0
  if (x === y) return 1
  const prev = Array.from({ length: y.length + 1 }, (_, i) => i)
  const curr = new Array(y.length + 1).fill(0)
  for (let i = 1; i <= x.length; i++) {
    curr[0] = i
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost)
    }
    for (let j = 0; j <= y.length; j++) prev[j] = curr[j]
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length)
}

/**
 * §4.3 resolveModelId(requestedId, currentIdList, registry)
 * → {id, action:'use'|'remap'|'deprecate'}
 * Pure: reads registry but never writes it. The caller records the association
 * through updateHealth() using an attempt carrying `relatedId`.
 */
export function resolveModelId(requestedId, currentIdList, registry) {
  const id = typeof requestedId === 'string' ? requestedId : ''
  const list = Array.isArray(currentIdList) ? currentIdList.filter(x => typeof x === 'string' && x) : []
  if (list.includes(id)) return { id, action: 'use' }

  let best = '', bestScore = 0
  for (const candidate of list) {
    const score = similarity(id, candidate)
    if (score > bestScore) { bestScore = score; best = candidate }
  }
  // Extreme similarity: normalized-equal => automatic remap + forced billing
  // recheck (§4.1). Medium similarity => keep original id, no auto routing
  // change (the record naturally stays UNKNOWN with no samples).
  if (normalizeId(id) && normalizeId(id) === normalizeId(best)) {
    return { id: best, action: 'remap' }
  }
  if (bestScore >= MEDIUM_SIMILARITY) return { id, action: 'use' }
  return { id, action: 'deprecate' }
}

/**
 * §9 classifyFailure(failure, ctx)
 * → {kind, affectsModelHealth, retryable, suggestedAction}
 * `failure` is the normalizeFailure() output {code, message} (adapter.js:54-77).
 * `ctx` may carry {currentIdList, relatedId} for the RENAMED branch.
 */
export function classifyFailure(failure, ctx = {}) {
  const f = failure && typeof failure === 'object' ? failure : { message: String(failure ?? '') }
  const code = String(f.code ?? '')
  const message = typeof f.message === 'string' ? f.message : ''

  // P0 — request-shape problems: never lower model health.
  if (SESSION_HEADER_RE.test(message)) {
    return { kind: FAILURE_KIND.SESSION_HEADER, affectsModelHealth: false, retryable: true,
      suggestedAction: 'supply required session header for this route' }
  }
  if (PARAM_COMPAT_RE.test(message)) {
    return { kind: FAILURE_KIND.PARAM_COMPAT, affectsModelHealth: false, retryable: true,
      suggestedAction: 'switch route compat profile (maxTokensField / developerRole / supportsStore)' }
  }
  if (CONTEXT_OVERFLOW_RE.test(message)) {
    return { kind: FAILURE_KIND.PARAM_COMPAT, affectsModelHealth: false, retryable: true,
      suggestedAction: 'route this body to a larger-context model; do not penalize the account' }
  }
  if (CONTENT_FILTER_RE.test(message)) {
    return { kind: FAILURE_KIND.PARAM_COMPAT, affectsModelHealth: false, retryable: true,
      suggestedAction: 'try another route with a different content policy; do not penalize the account' }
  }
  if (CAPABILITY_RE.test(message)) {
    return { kind: FAILURE_KIND.PARAM_COMPAT, affectsModelHealth: false, retryable: true,
      suggestedAction: 'route to a model that declares the requested capability' }
  }
  if (THINKING_REPLAY_RE.test(message)) {
    return { kind: FAILURE_KIND.PARAM_COMPAT, affectsModelHealth: false, retryable: true,
      suggestedAction: 'project the historical thinking block for this route; do not penalize the account' }
  }

  // P1 — model-id life cycle. The id list is only needed to decide RENAMED vs
  // OFFLINE; a 404/410 WITHOUT an id list is still permanent absence, so it must
  // not fall through to P4 UNKNOWN (that was the "dead route never dies" bug).
  // The symbolic UNKNOWN_MODEL keeps requiring the id list: the adapter infers
  // it from text (a bare "not supported" lands there too), and demoting that to
  // a dead model would be wrong.
  if (HTTP_GONE_CODES.has(code) || (MODEL_ABSENT_CODES.has(code) && Array.isArray(ctx.currentIdList))) {
    if (Array.isArray(ctx.currentIdList)) {
      const decision = resolveModelId(ctx.requestedId ?? '', ctx.currentIdList, ctx.registry)
      if (decision.action === 'remap') {
        return { kind: FAILURE_KIND.RENAMED, affectsModelHealth: true, retryable: false, conclusive: false,
          suggestedAction: `remap to ${decision.id} and force billing recheck` }
      }
    }
    // A bare 404/410 status is itself the conclusive life-cycle fact; an
    // id-list-gated UNKNOWN_MODEL is only text inference and stays
    // streak-governed (isConclusiveModelGone mirrors exactly this branch).
    const conclusive = HTTP_GONE_CODES.has(code)
    return { kind: FAILURE_KIND.OFFLINE, affectsModelHealth: true, retryable: false, conclusive,
      suggestedAction: 'low-frequency recheck; keep as candidate but lowest priority' }
  }

  // P1b — permanent account×model unavailability by message fingerprint.
  // Same verdict as 410: this route can never succeed for this account, so it
  // must feed the OFFLINE streak instead of being counted as an UNKNOWN that
  // leaves health untouched. The fingerprint (a typed `ModelDeprecated` body or
  // an anchored model-subject sentence) is itself conclusive evidence.
  if (MODEL_GONE_RE.test(message) || HTTP_410_RE.test(message) || REGION_BLOCK_RE.test(message)) {
    return { kind: FAILURE_KIND.OFFLINE, affectsModelHealth: true, retryable: false, conclusive: true,
      suggestedAction: 'drop this route for the account; the model is gone or not in the plan' }
  }

  // P2 — account-level problems: never lower model health.
  if (QUOTA_CODES.has(code) || QUOTA_RE.test(message)) {
    return { kind: FAILURE_KIND.QUOTA, affectsModelHealth: false, retryable: true,
      suggestedAction: 'account-level cooldown' }
  }
  if (RATE_CODES.has(code) || RATE_RE.test(message)) {
    return { kind: FAILURE_KIND.RATE_LIMIT, affectsModelHealth: false, retryable: true,
      suggestedAction: 'short account cooldown' }
  }
  if (AUTH_CODES.has(code) || AUTH_RE.test(message)) {
    return { kind: FAILURE_KIND.AUTH, affectsModelHealth: false, retryable: false,
      suggestedAction: 'check credential for this account' }
  }

  // P3 — transient upstream jitter: may degrade only past the threshold (§4/§5).
  if (MALFORMED_CODES.has(code) || MALFORMED_RE.test(message)) {
    return { kind: FAILURE_KIND.SERVER_JITTER, affectsModelHealth: true, retryable: true,
      suggestedAction: 'retry another route; the upstream produced unparsable output' }
  }
  if (NETWORK_CODES.has(code) || NETWORK_RE.test(message)) {
    return { kind: FAILURE_KIND.SERVER_JITTER, affectsModelHealth: true, retryable: true,
      suggestedAction: 'short jitter cooldown; the request did not reach the model' }
  }
  if (JITTER_RE.test(message) || /^5\d\d$/.test(code)) {
    return { kind: FAILURE_KIND.SERVER_JITTER, affectsModelHealth: true, retryable: true,
      suggestedAction: 'short jitter cooldown; degrade only past threshold' }
  }

  // P4 — a bare 400 with no recognized fingerprint lands here, NOT in SERVER.
  // This is the §4 "400 从 SERVER 粗分剥离" correction.
  return { kind: FAILURE_KIND.UNKNOWN, affectsModelHealth: false, retryable: false,
    suggestedAction: null }
}

/** Confidence from observation count and signal directness (§3.2). Zero => 0. */
function evidenceConfidence(success, failure, direct) {
  const total = success + failure
  if (total === 0) return 0
  const scale = direct === true ? 1 : 0.8
  return Math.min(CONFIDENCE.HIGH, (0.3 + 0.15 * Math.log2(1 + total)) * scale)
}

function cap(n, window) {
  return Math.max(0, Math.min(Number.isFinite(window) ? window : DEFAULT_WINDOW, n))
}

/**
 * §9 updateHealth(registry, attempt) → HealthRecord — pure, input unchanged.
 *
 * attempt (from cost-meter / hop record / id-list event):
 *   {provider, modelId, providerFamily?, isVirtual?, success?, ok?, failure?,
 *    cost?, billingSource?, pricingFree?, relatedId?, timestamp?, window?}
 * A fresh record is created when the tuple is absent. Virtual attempts are
 * ignored (§6.2). RENAMED resets billing evidence (§4.1 forced recheck).
 */
export function updateHealth(registry, attempt) {
  const reg = registry && typeof registry === 'object' ? registry : {}
  const a = attempt && typeof attempt === 'object' ? attempt : {}
  const key = {
    provider: typeof a.provider === 'string' ? a.provider : '',
    modelId: typeof a.modelId === 'string' ? a.modelId : '',
    providerFamily: typeof a.providerFamily === 'string' ? a.providerFamily : undefined,
    isVirtual: a.isVirtual === true,
  }
  const k = registryKey(key)
  if (!k) return null
  const existing = reg[k] ? cloneRecord(reg[k]) : emptyRecord(key)
  // §6.2 / §2.1: virtual copies never write health.
  if (key.isVirtual) return existing

  const now = Number.isFinite(a.timestamp) ? a.timestamp : Date.now()
  const window = cap(DEFAULT_WINDOW, a.window ?? DEFAULT_WINDOW)
  const hasFailure = a.failure != null || a.failureCode != null
  const success = a.success === true || (a.ok === true && !hasFailure) ||
    (a.failed === false && !hasFailure) || (!hasFailure && typeof a.cost === 'number')
  const billing = existing.billing

  if (success) {
    existing.samples.success = cap(existing.samples.success + 1, window)
    // The thresholds below count CONSECUTIVE failures: a success ends every
    // kind's streak. Keeping the counters made an alternating success/502
    // route reach DEGRADED on its 3rd total 502, not its 3rd in a row.
    existing.failureKinds = {}
    existing.health = HEALTH.HEALTHY // §5 any state + new success → HEALTHY
    existing.lastSuccessAt = now
    if (typeof a.cost === 'number' && a.cost > 0) billing.meteredSamples++
    if (typeof a.billingSource === 'string' && /free|trial|bonus/i.test(a.billingSource)) billing.upstreamFree = true
    if (typeof a.billingSource === 'string' && /paid|meter|subscription|credit/i.test(a.billingSource)) billing.upstreamMetered = true
    // §7 confirmedFree：只接受 provenance  gate 过的真实零成本（a.confirmedFree），
    // 或明确免费的来源标记；付费来源一律走 metered，绝不累加。占位零不算免费证据。
    const paidSource = typeof a.billingSource === 'string' && /paid|meter|subscription|credit|go-plus/i.test(a.billingSource)
    const freeSource = typeof a.billingSource === 'string' && /free|trial|bonus|allowance/i.test(a.billingSource)
    // 正成本一票否决：free 标签与实际扣费矛盾时（数据源打标错误），不能污染
    // confirmedFree——否则直接读该计数器的消费者会把付费样本误判成免费。
    const positiveCost = typeof a.cost === 'number' && a.cost > 0
    const freeEvidence = !positiveCost && !paidSource && (a.confirmedFree === true || freeSource)
    // freeSamples counts the SAME evidence as confirmedFree. A bare `cost <= 0`
    // used to count here, which is exactly how a paid model with an unknown
    // price (`deepseek-account/deepseek-v4.1-flash`: ledger cost 0 because the
    // price table has no real row) ended up displayed as 免费. Unknown cost is
    // not free evidence; only provenance/upstream free is.
    if (freeEvidence) {
      billing.freeSamples++
      billing.confirmedFree++
    }
  } else {
    const rawFailure = a.failure ?? { code: a.failureCode, message: a.failureMessage ?? '' }
    const verdict = classifyFailure(rawFailure, {
      currentIdList: a.currentIdList,
      requestedId: key.modelId,
      registry: reg,
    })
    existing.samples.failure = cap(existing.samples.failure + 1, window)
    existing.failureKinds[verdict.kind] = (existing.failureKinds[verdict.kind] ?? 0) + 1
    existing.lastFailureAt = now
    if (verdict.kind === FAILURE_KIND.RENAMED) {
      existing.health = HEALTH.DEPRECATED
      if (typeof a.relatedId === 'string' && a.relatedId && !existing.relatedIds.includes(a.relatedId)) {
        existing.relatedIds.push(a.relatedId)
      }
      // §4.1 / §7: rename forces billing recheck — old confidence void.
      billing.freeSamples = 0
      billing.meteredSamples = 0
      billing.confirmedFree = 0
      billing.upstreamFree = false
      billing.upstreamMetered = false
    } else if (verdict.affectsModelHealth) {
      const streak = existing.failureKinds[verdict.kind] ?? 0
      if (verdict.kind === FAILURE_KIND.OFFLINE) {
        // Streak thresholds are kind-scoped, not one global constant: a
        // CONCLUSIVE verdict (bare 404/410 status, `ModelDeprecated` body, an
        // anchored "not in plan" fingerprint) is a life-cycle fact that needs
        // no corroboration — one failure is the answer. A text-inferred
        // UNKNOWN_MODEL keeps the historical 3-strike rule (it can be a mere
        // request-shape gap), as does everything else. The canonical
        // OFFLINE_THRESHOLD export stays 3 so existing parity/replay
        // expectations keep their exact numbers.
        const threshold = verdict.conclusive === true
          ? FAILURE_STREAK_THRESHOLDS.OFFLINE_CONCLUSIVE
          : OFFLINE_THRESHOLD
        if (streak >= threshold) existing.health = HEALTH.DEPRECATED
      } else if (verdict.kind === FAILURE_KIND.SERVER_JITTER && streak >= JITTER_THRESHOLD) {
        existing.health = HEALTH.DEGRADED
      }
      // P0/P2 with affectsModelHealth=false leave health untouched (§4).
    }
  }

  existing.billing = billing
  existing.confidence = evidenceConfidence(existing.samples.success, existing.samples.failure, true)
  // §7 billing tier + confidence. The paid branches stay first (a paid veto is
  // never overridden by free evidence). FREE is granted ONLY by real free
  // evidence — an upstream free verdict, or provenance-confirmed zero-cost
  // samples (confirmedFree). `freeSamples` alone can no longer promote a tier:
  // it used to be fed by bare `cost <= 0` (unknown price), which is how paid
  // models were displayed as 免费.
  if (billing.upstreamMetered || billing.meteredSamples > 0) {
    existing.billingTier = BILLING_TIER.METERED
  } else if (billing.upstreamFree) {
    existing.billingTier = BILLING_TIER.FREE
  } else if (billing.confirmedFree >= FREE_LEDGER_SAMPLES) {
    existing.billingTier = BILLING_TIER.FREE
  } else if (a.pricingFree === true && existing.samples.success + existing.samples.failure === 0) {
    existing.billingTier = BILLING_TIER.UNKNOWN // §7: pricing marker alone is low-confidence unknown
  }
  existing.updatedAt = now
  return existing
}

/**
 * §9 isCandidate(registry, key) → boolean — "虚拟/DEPRECATED 判定".
 * §6.2 hard rule: virtual copies are never candidates. §5 explicitly keeps
 * DEPRECATED / DEGRADED / UNKNOWN entries in the candidate pool (lowest
 * priority, never deleted and not auto-excluded on zero samples), so the
 * boolean only filters virtual identities.
 */
export function isCandidate(registry, key) {
  if (!key || key.isVirtual === true) return false
  const k = registryKey(key)
  return k ? true : false
}

/** §9 billingTierOf(registry, key) → {tier, confidence} (§7 confidence rules). */
export function billingTierOf(registry, key) {
  const k = registryKey(key)
  const r = k && registry && typeof registry === 'object' ? registry[k] : null
  if (!r) return { tier: BILLING_TIER.UNKNOWN, confidence: 0 }
  const b = r.billing ?? {}
  let confidence = 0
  if (b.upstreamFree || b.upstreamMetered) confidence = CONFIDENCE.HIGH
  else if ((b.meteredSamples ?? 0) > 0) confidence = CONFIDENCE.HIGH
  // Ledger-only confidence must come from the SAME evidence that can grant the
  // FREE tier: provenance-confirmed zero-cost samples. `freeSamples` is no
  // longer a source (it counted unknown-cost zeros).
  else if ((b.confirmedFree ?? 0) >= FREE_LEDGER_SAMPLES) confidence = CONFIDENCE.MEDIUM
  if (r.billingTier === BILLING_TIER.UNKNOWN) confidence = 0
  return { tier: r.billingTier ?? BILLING_TIER.UNKNOWN, confidence }
}

/** §12/§10 healthOf(registry, key) → {health, confidence}; zero sample => UNKNOWN/0. */
export function healthOf(registry, key) {
  const k = registryKey(key)
  const r = k && registry && typeof registry === 'object' ? registry[k] : null
  if (!r) return { health: HEALTH.UNKNOWN, confidence: 0 }
  return { health: r.health ?? HEALTH.UNKNOWN, confidence: r.confidence ?? 0 }
}

/**
 * §9 projectStatus(registry) → Record<modelId, {health, tier, confidence}>
 * Display projection for the first screen (§10). Exact-tuple records with the
 * same bare modelId are merged by highest confidence for display only;
 * machine decisions still use the exact (provider, modelId) tuple (§6.1).
 */
export function projectStatus(registry) {
  const out = {}
  if (!registry || typeof registry !== 'object') return out
  for (const k of Object.keys(registry)) {
    const r = registry[k]
    if (!r || r.key?.isVirtual === true) continue // §6.2 virtual never projected as candidate
    const modelId = r.key?.modelId
    if (!modelId) continue
    const tier = billingTierOf(registry, r.key)
    const row = { health: r.health ?? HEALTH.UNKNOWN, tier: tier.tier, confidence: r.confidence ?? 0 }
    const prev = out[modelId]
    if (!prev || row.confidence > prev.confidence) out[modelId] = row
  }
  return out
}
