/**
 * Single source of truth for health failure taxonomy (E0A1).
 *
 * THIS IS THE CANONICAL DEFINITION. Consumers should DERIVE their constants
 * from the records below instead of copying literal tables: adding a failure
 * kind must require one edit here, never a sweep across four modules.
 * The parity guard in test/health-taxonomy.test.mjs pins every derived value
 * to the legacy constants so a missed alias fails CI loudly.
 *
 * Pure module: no I/O, no @deepseek-ai/* imports, no argument mutation,
 * never throws. All exported records are frozen.
 */

/** Canonically ordered account health states (mirrors legacy ACCOUNT_STATES). */
export const ACCOUNT_STATES = Object.freeze({
  UNKNOWN: 'UNKNOWN',
  ACTIVE: 'ACTIVE',
  COOLING: 'COOLING',
  HALF_OPEN: 'HALF_OPEN',
})

/**
 * Ranking multiplier per state. COOLING never enters the sort.
 * Order of keys here matches the legacy object; values are single-sourced.
 */
export const STATE_WEIGHTS = Object.freeze({
  ACTIVE: 1,
  UNKNOWN: 0.8,
  HALF_OPEN: 0.5,
  COOLING: 0,
})

/**
 * Failure taxonomy. One record per canonical kind. The aliases array contains
 * every raw code that normalizes to that kind; note that bare numeric HTTP
 * codes are normalized separately by normalizeKind() when absent from aliases.
 *
 * layer: 'account'   -> decided by the credential/account layer
 *        'model'     -> handled by RouteHealthRegistry (model health)
 *        'request'   -> request construction, penalizes neither layer
 *        'none'      -> no penalty / no cooldown
 * baseCooldownMs: null when the kind has no account cooldown.
 * affectsModelHealth / retryable: derived semantics used by the consumers.
 */
export const FAILURE_TAXONOMY = Object.freeze({
  QUOTA: Object.freeze({
    aliases: Object.freeze([
      'QUOTA', 'ACCOUNT_QUOTA', 'CODE_402',
      // Real ledger codes/messages: 402 "Insufficient balance" and the
      // provider-specific free-quota bucket. Both are account-layer money
      // verdicts, not route jitter.
      'INSUFFICIENT_BALANCE', 'BALANCE_LOW', 'FREE_QUOTA',
    ]),
    layer: 'account', baseCooldownMs: 30 * 60 * 1000,
    affectsModelHealth: false, retryable: true,
  }),
  ACCOUNT_QUOTA: Object.freeze({
    aliases: Object.freeze(['ACCOUNT_QUOTA']),
    layer: 'account', baseCooldownMs: 30 * 60 * 1000,
    affectsModelHealth: false, retryable: true,
  }),
  AUTH: Object.freeze({
    aliases: Object.freeze([
      'AUTH', 'CODE_401',
      // Region/account bans and the real MINIMAX credential code are account
      // verdicts with the same "key is invalid until reconfigured" semantics.
      'ACCOUNT_BANNED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_DISABLED',
      'MINIMAX_H3_CREDENTIALS',
    ]),
    layer: 'account', baseCooldownMs: 24 * 60 * 60 * 1000,
    affectsModelHealth: false, retryable: false,
  }),
  INVALID_CREDENTIAL: Object.freeze({
    aliases: Object.freeze(['INVALID_CREDENTIAL']),
    layer: 'account', baseCooldownMs: 24 * 60 * 60 * 1000,
    affectsModelHealth: false, retryable: false,
  }),
  RATE_LIMIT: Object.freeze({
    aliases: Object.freeze([
      'RATE_LIMIT', 'RATELIMIT', 'CODE_429',
      // Real ledger code: the free pool's own "cooling down until ..." signal.
      'FREE_COOLDOWN',
    ]),
    layer: 'account', baseCooldownMs: 60 * 1000,
    affectsModelHealth: false, retryable: true,
  }),
  SERVER_JITTER: Object.freeze({
    aliases: Object.freeze([
      'SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED', 'SERVER_JITTER',
      // Malformed upstream output (SSE/JSON/tool arguments) and transport-layer
      // failures are transient route quality signals, not account verdicts.
      'MALFORMED_RESPONSE', 'TOOL_CALL_INVALID', 'SSE_PARSE_ERROR', 'RESPONSE_PARSE_ERROR',
      'NETWORK', 'DNS', 'TLS', 'PROXY',
    ]),
    layer: 'account', baseCooldownMs: 5 * 1000,
    affectsModelHealth: true, retryable: true,
  }),
  SESSION_HEADER: Object.freeze({
    aliases: Object.freeze(['SESSION_HEADER']),
    layer: 'request', baseCooldownMs: null,
    affectsModelHealth: false, retryable: true,
  }),
  PARAM_COMPAT: Object.freeze({
    aliases: Object.freeze([
      'PARAM_COMPAT', 'UNSUPPORTED_REASONING_EFFORT',
      // Request-shape gaps: the request body/capability does not fit THIS hop,
      // but no credential or model is unhealthy.
      'CONTEXT_WINDOW_EXCEEDED', 'CONTEXT_OVERFLOW', 'CONTENT_FILTER',
      'CAPABILITY_UNSUPPORTED', 'UNSUPPORTED_CAPABILITY', 'PAYLOAD_TOO_LARGE',
      'UNPROCESSABLE',
    ]),
    layer: 'request', baseCooldownMs: null,
    affectsModelHealth: false, retryable: true,
  }),
  RENAMED: Object.freeze({
    aliases: Object.freeze(['RENAMED', 'UNKNOWN_MODEL', 'MODEL_UNSUPPORTED']),
    layer: 'model', baseCooldownMs: null,
    affectsModelHealth: true, retryable: false,
  }),
  OFFLINE: Object.freeze({
    aliases: Object.freeze([
      'OFFLINE',
      // Life-cycle verdicts: the model id is gone/retired, or the jurisdiction
      // blocks it. All mean "this exact target cannot succeed".
      'MODEL_RETIRED', 'MODEL_DEPRECATED', 'REGION_BLOCKED',
    ]),
    layer: 'model', baseCooldownMs: null,
    affectsModelHealth: true, retryable: false,
  }),
  VIRTUAL: Object.freeze({
    aliases: Object.freeze(['VIRTUAL']),
    layer: 'model', baseCooldownMs: null,
    affectsModelHealth: false, retryable: false,
  }),
  UNKNOWN: Object.freeze({
    aliases: Object.freeze(['UNKNOWN', 'EMPTY_RESPONSE', 'ABORTED']),
    layer: 'none', baseCooldownMs: null,
    affectsModelHealth: false, retryable: false,
  }),
})

/** Canonical failure kinds (legacy FAILURE_KIND, derived from taxonomy keys). */
export const FAILURE_KINDS = Object.freeze({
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

/**
 * Alias -> canonical kind, derived from FAILURE_TAXONOMY.
 * Code numbers are prefixed as CODE_xxx in the alias table to keep the format
 * uniform with symbolic codes; bare numeric HTTP status codes are handled by
 * normalizeKind() (matching the legacy kindFromLedgerCode behavior).
 */
export const KIND_ALIASES = Object.freeze((() => {
  const out = {}
  for (const [kind, record] of Object.entries(FAILURE_TAXONOMY)) {
    for (const alias of record.aliases) out[alias] = kind
  }
  return out
})())

/** Account cooldown table, derived from taxonomy records having a cooldown. */
export const BASE_COOLDOWN_MS = Object.freeze((() => {
  const out = {}
  for (const [kind, record] of Object.entries(FAILURE_TAXONOMY)) {
    if (record.baseCooldownMs !== null) out[kind] = record.baseCooldownMs
  }
  return out
})())

/** Codes that decide at the account (credential) layer, derived from layer. */
export const ACCOUNT_KINDS = Object.freeze(
  Object.keys(FAILURE_TAXONOMY).filter(kind => FAILURE_TAXONOMY[kind].layer === 'account'),
)
/** Request-construction kinds: penalize neither layer. */
export const NO_PENALTY_KINDS = Object.freeze(
  Object.keys(FAILURE_TAXONOMY).filter(kind => FAILURE_TAXONOMY[kind].layer === 'request'),
)
/** Model/endpoint kinds, derived from layer. */
export const MODEL_LAYER_KINDS = Object.freeze(
  Object.keys(FAILURE_TAXONOMY).filter(kind => FAILURE_TAXONOMY[kind].layer === 'model'),
)

/**
 * Credential-scoped kinds: account-layer failures that carry NO model-health
 * signal. They belong to the credential / plan / rate window of the ACCOUNT, so
 * every other route that same account serves inside the SAME request is
 * guaranteed to fail the same way and must not be really attempted again.
 *
 * Derived, not restated (single-source rule): `layer === 'account'` plus
 * `affectsModelHealth === false`. SERVER_JITTER is deliberately NOT here — it is
 * account-layer for cooldown purposes but affects model health, and a 5xx on one
 * model of a provider says nothing about the provider's other models.
 */
export const CREDENTIAL_KINDS = Object.freeze(
  Object.keys(FAILURE_TAXONOMY).filter(kind =>
    FAILURE_TAXONOMY[kind].layer === 'account'
    && FAILURE_TAXONOMY[kind].affectsModelHealth === false),
)

/**
 * Kinds that decide themselves: retrying the same target cannot change the
 * answer, so the router must not spend another attempt on it in the same
 * request (AUTH / INVALID_CREDENTIAL / RENAMED / OFFLINE).
 *
 * Derived from `retryable === false`, excluding the two kinds where "retry"
 * is not a meaningful notion: UNKNOWN (layer 'none' — no verdict at all) and
 * VIRTUAL (a virtual smart copy is never an attempt, §6.2).
 */
export const NON_RETRYABLE_KINDS = Object.freeze(
  Object.keys(FAILURE_TAXONOMY).filter(kind =>
    FAILURE_TAXONOMY[kind].retryable === false
    && FAILURE_TAXONOMY[kind].layer !== 'none'
    && kind !== 'VIRTUAL'),
)

/** Cooldown presets, derived from taxonomy cooldowns (adapter.js COOLDOWN_MS). */
export const COOLDOWN_MS = Object.freeze({
  quotaDefault: FAILURE_TAXONOMY.QUOTA.baseCooldownMs,
  rateLimitDefault: FAILURE_TAXONOMY.RATE_LIMIT.baseCooldownMs,
  authInvalid: FAILURE_TAXONOMY.AUTH.baseCooldownMs,
  upstreamJitter: FAILURE_TAXONOMY.SERVER_JITTER.baseCooldownMs,
})

/**
 * Normalize a code to its canonical FailureKind, aligning with the legacy
 * KIND_ALIASES + kindFromLedgerCode semantics. Null/empty -> null; unknown
 * codes -> 'UNKNOWN'; bare HTTP codes map 402/429/401/403/404/5xx.
 * Never throws, never mutates.
 * @param {unknown} code
 * @returns {string|null}
 */
export function normalizeKind(code) {
  if (code == null || code === '') return null
  let key
  try { key = String(code).toUpperCase() } catch { return 'UNKNOWN' }
  const aliased = KIND_ALIASES[key]
  if (aliased) return aliased
  if (/^\d{3}$/.test(key)) {
    if (key === '402') return 'QUOTA'
    if (key === '429') return 'RATE_LIMIT'
    if (key === '401' || key === '403') return 'AUTH'
    if (key === '404') return 'RENAMED'
    // 408 is a timeout, not a server fault; 413/422 are request-shape gaps;
    // 451 is a legal/region block (life-cycle), not a credential problem.
    if (key === '408') return 'SERVER_JITTER'
    if (key === '413' || key === '422') return 'PARAM_COMPAT'
    if (key === '451') return 'OFFLINE'
    if (key.startsWith('5')) return 'SERVER_JITTER'
  }
  return 'UNKNOWN'
}
