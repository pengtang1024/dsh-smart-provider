/**
 * SmartAdapter — the meta-provider implementation.
 *
 * Design sources (all read-only, 2026-11-23):
 *   - meta-provider-设计方案.md        (core skeleton, error classification)
 *   - 多账号池设计方案.md               (cross-route = cross-account, cooldown)
 *   - 方案盲点审查.md                   (3 P0 fixes, #1 retry, #4 discovery, #7 visibility)
 *
 * The three P0 fixes are marked [P0-1], [P0-2], [P0-3] below.
 * Account pooling is layered on top: the chain chooses a MODEL, the pool
 * chooses a healthy ACCOUNT for that model. Cooldowns are keyed by accountId
 * (with an optional model-scoped suffix for model-specific failures), so one
 * account hitting 402 no longer freezes every account serving that model.
 */

import { randomUUID } from 'node:crypto'

import { llmLib, sessionLib, sessionStoreLib } from './dsh.js'
import {
  buildAutoChain, filterExcludedHops, isProvenDeadHop, normalizeChains, resolveChain, SWITCHABLE_CODES,
} from './chains.js'
import { AccountPool, accountIdentityKeys, implicitAccountId } from './account-pool.js'
import { sharedMeter } from './cost-meter.js'
import { failureSignature } from './ranking.js'
import { rankHopList } from './hop-scoring.js'
import { applyAffinity } from './affinity.js'
import { projectHistoryForHop } from './history-projection.js'
// COOLDOWN_MS is single-sourced here: the same constants also drive the health
// registry's cooldown table, so a duration edit is one edit, not two.
import { CREDENTIAL_KINDS, NON_RETRYABLE_KINDS, COOLDOWN_MS } from './health-taxonomy.js'
import {
  classifyTask, derivePosition, selectTiers, resolveRoutingPolicy, rankRoutesForTask,
  projectModelForPosition,
} from './routing.js'
import { priceForExact } from './pricing.js'
import { freeSignal, registryFreeBilling } from './free-policy.js'
// L3 opt-in wiring (task-95). These are all pure function modules with no DSH
// dependency and no import cycle back into the adapter. When `deps.health` is
// absent, none of these are called and the legacy path is byte-for-byte intact.
import { classifyFailure, updateHealth, isCandidate as availabilityIsCandidate,
  registryKey as availabilityRegistryKey,
} from './availability.js'
import {
  createAccountHealthRegistry, stateOf as healthStateOf, noteSuccess, noteFailure,
  getRecord as healthGetRecord, releaseHalfOpen, ACCOUNT_STATES,
} from './account-health.js'
import { resolveTopology } from './provider-topology.js'
import {
  parseTierId, tierDisplayName,
  supportedEfforts, resolveEffort, resolveAutoEffort, AUTO_EFFORT_ID,
  MANUAL_EFFORT_IDS, DEFAULT_EFFORT,
  virtualReasoningDeclaration,
} from './tier-ids.js'

/** [P0-1] Non-empty retryableCodes is required by the normal-policy schema (.min(1)). */
const SMART_RETRY_CONFIG = Object.freeze({
  mode: 'normal',
  maxRetries: 0,
  retryableCodes: ['SERVER'],
})

/** Chunk types that are irreversible once emitted (establishment boundary). */
const CONTENT_CHUNK_TYPES = new Set([
  'block-start', 'text-delta', 'reasoning-delta', 'tool-call-delta', 'block-end',
])

/**
 * task-5: conservative contextWindow floor for virtual models whose first hop
 * has no cached capacity yet (no discovered route, or the provider's own
 * catalog omits contextWindow). 128000 tokens is the de-facto lower bound of
 * the current frontier models served through smart routes (128k DeepSeek/GPT
 * class); a smaller real window only makes compaction kick in earlier, so an
 * honest floor never fakes capacity the hop does not have. refreshDiscoveredChains()
 * refreshes the routes cache on every llm/adapters-updated / llm/models-updated
 * event, so a provider that later declares its real window replaces this floor.
 */
const VIRTUAL_CONTEXT_WINDOW_FLOOR = 128000

/**
 * P0-1: default per-attempt timeout. A hung provider is cut off at this
 * deadline and classified as SERVER jitter, so the existing cooldown/fallback
 * path fires without a new error code. 30s is conservative (the observed 502
 * tail was ~96s); a shorter interactive tier is available via config.
 */
const DEFAULT_ATTEMPT_TIMEOUT_MS = 30_000

/**
 * Last-resort fallback budget. The 2026-11-30 ledger shows two requests each
 * walking 298/304 discovered routes (~58s) for ONE local 422 context-limit
 * rejection: without a cap, "last resort" becomes an unbounded stall the user
 * pays for. 32 keeps useful breadth while bounding the wait; 500 is a hard
 * ceiling so a bad setting cannot silently restore the old behaviour.
 */
const DEFAULT_FALLBACK_MAX_ATTEMPTS = 32
const FALLBACK_MAX_ATTEMPTS_CEILING = 500

/**
 * Wall-clock budget for ONE fallback round. The attempt cap bounds HOW MANY
 * routes are tried; this bounds how long the user actually waits when every
 * attempt hangs (30s x 32 ≈ 16 minutes worst case, background 120s even
 * longer; the ledger has 300s TIMEOUT tails). The clock starts at the FIRST
 * fallback attempt and each attempt's deadline is capped by the remaining
 * budget, so the worst-case wait is ≈ the budget. Only content already emitted
 * (the establishment boundary disarms the timeout) or a host that ignores the
 * AbortSignal can exceed it.
 */
const DEFAULT_FALLBACK_BUDGET_MS = 60_000

/**
 * Evidence threshold for a PROVEN-DEAD discovered route: zero recorded
 * successes plus at least this many failures means the route has never worked
 * inside the evidence window, so a last-resort hop on it is a request the
 * ledger already proves will fail. 3 mirrors availability.js' OFFLINE_THRESHOLD
 * (same "three strikes" semantics), so health and fallback ordering agree.
 *
 * Real ledger (148k rows): 302 routes had 0 successes yet absorbed 15264
 * attempts, and 12885 of 28848 attempts (44.67%) landed on routes that had
 * never succeeded once. Counterfactual: skipping the provably dead hops kept
 * the successful request count identical (5215 -> 5215) while cutting total
 * attempts 36.3% and failed rows 44.2%.
 */
const DEAD_ROUTE_MIN_FAILURES = 3

/**
 * Early-stop threshold for one failure signature inside a fallback round. Four
 * DISTINCT providers answering with the same code AND message is the
 * request-level signature (one over-limit request rejected identically
 * everywhere), not four independently dead routes; the configured chain is
 * never subject to this.
 */
const FALLBACK_REPEAT_PROVIDERS = 4

/**
 * Early-stop signature: code + upstream message. A code-only key stopped a
 * round on four providers that merely shared RATE_LIMIT with different
 * messages, which is NOT a request-level signature; the real ledger's storm
 * shares the same PI_AI_ERROR body. 160 chars separates real messages without
 * letting a huge body bloat the key.
 */

/** Synthetic failure message for a stream that ends without a terminal finish. */
const EMPTY_RESPONSE_MESSAGE = 'smart: hop stream ended without finish'

/**
 * Keep the in-memory chain table as-is. The catalog exposes only the virtual
 * `smart` model, while legacy tier ids remain requestable as biases that route
 * through it. The old 4x6 `<tier>/<effort>` derived keys are NO LONGER needed:
 * every resolveChain() call uses the single-segment id, and combined ids that
 * legacy sessions may still send are normalized by parseTierId().
 * Config (schema 13 keys, incl. defaultEffort) and the persisted chain table
 * are never modified here — chains key migration is index.js/chains.js' job.
 */
function withTierChains(chains) {
  return { ...chains }
}

/**
 * Cost-first ordering hint for the discovered fallback pool.
 *
 * Single source of truth: the same freeSignal policy used by the UI/probe
 * surface, fed with an EXACT (provider, model) price row (never the bare-model
 * cross-provider fallback) and, when health is opted in, this route's own
 * ledger evidence. Everything else keeps the runtime's own discovery order —
 * this is deliberately NOT a new scoring system, only the cost-first tendency
 * of the existing ranking (免费/零价优先).
 *
 * @param {string} provider
 * @param {string} model
 * @param {object|undefined} registry L1 availabilityRegistry (health opt-in only)
 * @param {{probeVerdict?:string, multiplier?:number, priceMultiplier?:number,
 *   costModel?:string, requireReal?:boolean}} [evidence] same fields the UI
 *   feeds freeSignal; requireReal drops the weak name-only signal (SPEC C4).
 * @returns {boolean}
 */
export function isFreeRoute(provider, model, registry, evidence) {
  let price
  // A missing/malformed table must never break fallback sorting.
  try { price = priceForExact(provider, model) } catch { price = undefined }

  // Exact-tuple ledger lookup + billing wire mapping share the single source
  // with remote.js; a bare modelId winner must not leak another route's samples.
  const billing = registryFreeBilling(registry, provider, model)
  const signal = freeSignal({
    provider, model, price, billing,
    probeVerdict: evidence?.probeVerdict,
    multiplier: evidence?.multiplier,
    priceMultiplier: evidence?.priceMultiplier,
    costModel: evidence?.costModel,
  })
  return signal.free && !(evidence?.requireReal === true && signal.level === 'weak')
}

/**
 * Declared free evidence for ONE route, shared by the runtime sorters and the
 * discovery sorter (index.js) so both feed freeSignal the same tuple. Pure:
 * reads config, writes nothing. Per-provider account declarations win over the
 * global ranking defaults; 'free' can only come from a real declaration.
 */
export function declaredFreeEvidence(ranking, accounts, provider, probeVerdict) {
  const perProvider = Array.isArray(accounts) ? accounts.filter(a => a?.provider === provider) : []
  // The UI and the persisted shape nest these under `ranking`; the flat field is
  // only a legacy alias, so the canonical location must be read first or a
  // user-declared free account is invisible to fallback sorting.
  const multiplierOf = a => a?.ranking?.priceMultiplier ?? a?.priceMultiplier
  const costModelOf = a => a?.ranking?.costModel ?? a?.costModel
  const declared = perProvider.find(a => multiplierOf(a) === 0) ?? perProvider[0]
  const multiplier = multiplierOf(declared) ?? ranking?.priceMultiplier
  const costModel = costModelOf(declared) ?? ranking?.costModel
  return { probeVerdict, multiplier, priceMultiplier: multiplier, costModel }
}

/**
 * FAILURE_MATRIX — ONE decision table for every failure that can happen AFTER
 * a request has entered the smart routing chain (the host's pre-switch
 * context-compaction path is explicitly out of scope: it runs before smart).
 *
 * Each row is a concrete strategy, not a label:
 *   codes          raw failure.code values that select this row
 *   layer          account | model | request | none — which state machine owns it
 *   cooldownMs     account cooldown before reuse (0 = none); an upstream
 *                  Retry-After / "reset in Ns" hint still overrides it
 *   switchAccount  move to another account for this route
 *   skipTarget     this exact (provider, model) is dead for the rest of the request
 *   evidence       the failure may feed model-health / route evidence
 *   repeatStop     counts toward the "same signature on 4 providers" early stop
 *
 * cooldownFor() reads cooldownMs. The remaining flags are pinned to
 * health-taxonomy (CREDENTIAL_KINDS / NON_RETRYABLE_KINDS) by
 * test/failure-matrix.test.mjs, so the table cannot drift from the classifier.
 */
export const FAILURE_MATRIX = Object.freeze({
  QUOTA: Object.freeze({
    codes: Object.freeze(['QUOTA', 'ACCOUNT_QUOTA', 'FREE_QUOTA', '402']),
    layer: 'account', cooldownMs: COOLDOWN_MS.quotaDefault,
    switchAccount: true, skipTarget: false, evidence: true, repeatStop: true,
  }),
  BALANCE: Object.freeze({
    // 402 "Insufficient balance / top up": money verdict, not route jitter.
    // A different account can still serve the same route; the target is fine.
    codes: Object.freeze(['INSUFFICIENT_BALANCE', 'BALANCE_LOW']),
    layer: 'account', cooldownMs: COOLDOWN_MS.quotaDefault,
    switchAccount: true, skipTarget: false, evidence: false, repeatStop: true,
  }),
  AUTH: Object.freeze({
    // 401/403 and every credential-invalid alias. Bad credentials are an
    // account verdict, not route jitter: cool the account and never retry this
    // exact target inside the request.
    codes: Object.freeze([
      'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'MINIMAX_H3_CREDENTIALS',
      // Raw HTTP statuses the taxonomy already calls AUTH.
      '401', '403',
    ]),
    layer: 'account', cooldownMs: COOLDOWN_MS.authInvalid,
    switchAccount: true, skipTarget: true, evidence: true, repeatStop: true,
  }),
  ACCOUNT_BANNED: Object.freeze({
    // Explicit ban/suspension bodies: same 24h "reconfigure the account"
    // semantics as AUTH, but kept separate so the verdict is visible.
    codes: Object.freeze(['ACCOUNT_BANNED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_DISABLED']),
    layer: 'account', cooldownMs: COOLDOWN_MS.authInvalid,
    switchAccount: true, skipTarget: true, evidence: true, repeatStop: true,
  }),
  RATE_LIMIT: Object.freeze({
    codes: Object.freeze(['RATE_LIMIT', 'FREE_COOLDOWN', '429']),
    layer: 'account', cooldownMs: COOLDOWN_MS.rateLimitDefault,
    switchAccount: true, skipTarget: false, evidence: true, repeatStop: true,
  }),
  SERVER: Object.freeze({
    // 502/503 are upstream gateway/service failures; 504 is a timeout and is
    // listed under TIMEOUT below so a hung route gets the timeout semantics.
    codes: Object.freeze(['SERVER', '500', '502', '503']),
    layer: 'account', cooldownMs: COOLDOWN_MS.upstreamJitter,
    switchAccount: true, skipTarget: false, evidence: true, repeatStop: true,
  }),
  TIMEOUT: Object.freeze({
    codes: Object.freeze(['TIMEOUT', '408', '504']),
    layer: 'account', cooldownMs: COOLDOWN_MS.upstreamJitter,
    switchAccount: true, skipTarget: false, evidence: true, repeatStop: true,
  }),
  TRANSPORT: Object.freeze({
    codes: Object.freeze(['TRANSPORT']),
    layer: 'account', cooldownMs: COOLDOWN_MS.upstreamJitter,
    switchAccount: true, skipTarget: false, evidence: true, repeatStop: true,
  }),
  STREAM_CLOSED: Object.freeze({
    codes: Object.freeze(['STREAM_CLOSED']),
    layer: 'account', cooldownMs: COOLDOWN_MS.upstreamJitter,
    switchAccount: true, skipTarget: false, evidence: true, repeatStop: true,
  }),
  MALFORMED_RESPONSE: Object.freeze({
    // SSE/JSON parse failures and malformed tool-call arguments: the route
    // produced unusable output. Model-quality evidence, not a credential
    // verdict; a different route may serialize correctly.
    codes: Object.freeze([
      'MALFORMED_RESPONSE', 'TOOL_CALL_INVALID', 'SSE_PARSE_ERROR', 'RESPONSE_PARSE_ERROR',
    ]),
    layer: 'account', cooldownMs: COOLDOWN_MS.upstreamJitter,
    switchAccount: true, skipTarget: false, evidence: true, repeatStop: true,
  }),
  NETWORK: Object.freeze({
    // Proxy / DNS / TLS failures sit below the model: the request never
    // reached it. Short jitter cooldown, move to another route/endpoint.
    codes: Object.freeze(['NETWORK', 'DNS', 'TLS', 'PROXY']),
    layer: 'account', cooldownMs: COOLDOWN_MS.upstreamJitter,
    switchAccount: true, skipTarget: false, evidence: true, repeatStop: true,
  }),
  EMPTY_RESPONSE: Object.freeze({
    // A stream that ends with no terminal finish: not the account's fault and
    // not usable evidence, but the hop must be left and counted for early stop.
    codes: Object.freeze(['EMPTY_RESPONSE']),
    layer: 'request', cooldownMs: 0,
    switchAccount: true, skipTarget: false, evidence: false, repeatStop: true,
  }),
  CONTEXT_OVERFLOW: Object.freeze({
    // The request body/token count does not fit THIS route. Retrying the same
    // target with the same body cannot help, so skip it for this request; a
    // larger-context route may still succeed. No account penalty.
    codes: Object.freeze([
      'CONTEXT_WINDOW_EXCEEDED', 'CONTEXT_OVERFLOW', 'PAYLOAD_TOO_LARGE', '413',
    ]),
    layer: 'request', cooldownMs: 0,
    switchAccount: false, skipTarget: true, evidence: false, repeatStop: true,
  }),
  CONTENT_FILTER: Object.freeze({
    // Upstream safety/moderation refusal. The account is healthy; another
    // provider/model may apply a different policy.
    codes: Object.freeze([
      'CONTENT_FILTER', 'CONTENT_FILTERED', 'SAFETY_BLOCK', 'MODERATION_BLOCKED',
    ]),
    layer: 'request', cooldownMs: 0,
    switchAccount: false, skipTarget: true, evidence: false, repeatStop: true,
  }),
  CAPABILITY_UNSUPPORTED: Object.freeze({
    // The route does not implement a requested capability (tools/vision/...):
    // a capability gap, not a sick model or bad credential.
    codes: Object.freeze(['CAPABILITY_UNSUPPORTED', 'UNSUPPORTED_CAPABILITY']),
    layer: 'request', cooldownMs: 0,
    switchAccount: false, skipTarget: true, evidence: false, repeatStop: true,
  }),
  ABORTED: Object.freeze({
    // User cancellation: never fall back, never cool, never count as evidence.
    codes: Object.freeze(['ABORTED', 'CANCELLED']),
    layer: 'none', cooldownMs: 0,
    switchAccount: false, skipTarget: false, evidence: false, repeatStop: false,
  }),
  MODEL: Object.freeze({
    // Model/endpoint verdicts: the account stays usable, this target does not.
    codes: Object.freeze([
      'UNKNOWN_MODEL', 'RENAMED', 'OFFLINE', 'MODEL_UNSUPPORTED',
      'MODEL_RETIRED', 'MODEL_DEPRECATED',
      // Raw 404/410 are the same life-cycle fact as OFFLINE.
      '404', '410',
    ]),
    layer: 'model', cooldownMs: 0,
    switchAccount: false, skipTarget: true, evidence: true, repeatStop: true,
  }),
  REGION_BLOCKED: Object.freeze({
    // 451 / "not available in your country": a legal/region verdict on the
    // model, not a bad credential. No account cooldown; skip the target.
    codes: Object.freeze(['REGION_BLOCKED', '451']),
    layer: 'model', cooldownMs: 0,
    switchAccount: false, skipTarget: true, evidence: true, repeatStop: true,
  }),
  REQUEST: Object.freeze({
    // Request-construction problems: retry another hop, penalize no account.
    codes: Object.freeze([
      'SESSION_HEADER', 'PARAM_COMPAT', 'UNSUPPORTED_REASONING_EFFORT', 'INVALID_REQUEST',
      '422', 'UNPROCESSABLE',
    ]),
    layer: 'request', cooldownMs: 0,
    switchAccount: false, skipTarget: false, evidence: false, repeatStop: true,
  }),
  UNKNOWN: Object.freeze({
    codes: Object.freeze(['UNKNOWN']),
    layer: 'none', cooldownMs: 0,
    switchAccount: false, skipTarget: false, evidence: false, repeatStop: true,
  }),
})

/** code -> frozen strategy row (built once; contains kind + every flag). */
const FAILURE_STRATEGIES = (() => {
  const index = new Map()
  for (const [kind, row] of Object.entries(FAILURE_MATRIX)) {
    index.set(kind, Object.freeze({ kind, ...row }))
    for (const code of row.codes) index.set(code, Object.freeze({ kind, ...row }))
  }
  return index
})()

/**
 * Resolve a raw failure code to its strategy row. Unknown/empty codes fall back
 * to the UNKNOWN row (no cooldown, no skip), matching the pre-matrix behavior.
 * @param {string|undefined} code
 * @returns {{kind:string, layer:string, cooldownMs:number, switchAccount:boolean,
 *   skipTarget:boolean, evidence:boolean, repeatStop:boolean, codes:ReadonlyArray<string>}}
 */
export function failureStrategy(code) {
  const key = code == null || code === '' ? 'UNKNOWN' : String(code).toUpperCase()
  return FAILURE_STRATEGIES.get(key) ?? FAILURE_STRATEGIES.get('UNKNOWN')
}

/**
 * Request-scoped skip policy for ONE planned attempt (failure policies 1+3).
 *
 * Two independent rules, both read from the single-source taxonomy (no literal
 * table here — see lib/health-taxonomy.js CREDENTIAL_KINDS /
 * NON_RETRYABLE_KINDS):
 *   1. `same-account`: the account (by pool id OR provider+credentialRef) already
 *      failed an ACCOUNT-layer kind in this request, so every other hop it
 *      serves is guaranteed to fail the same way inside this request and is
 *      skipped instead of really attempted.
 *   2. `non-retryable-target`: this exact (provider, model) already produced a
 *      `retryable:false` verdict (AUTH / OFFLINE / RENAMED / INVALID_CREDENTIAL),
 *      so re-planning it in the same request can only repeat the answer. Scoped
 *      to that ONE pair — every other hop of the chain stays reachable, so an
 *      AUTH failure never gives up the whole round.
 *
 * Rule 1 wins when both apply (a per-account verdict is more specific than a
 * per-target one and answers the more likely future failure).
 *
 * PURE, module-level so it is unit-testable without the DSH runtime: reads its
 * four arguments, writes nothing, never throws. Returns null when the attempt
 * may proceed, else {reason, failureCode} for the honest skipped record.
 *
 * COMPATIBILITY NOTE (health off = legacy): skipping an attempt is a SCHEDULING
 * decision, not evidence — the caller must not cool anything, write any health
 * layer or emit a ledger row for a skipped hop. The set itself is request-local
 * and dies with the stream; cross-request memory stays in the cooldown map /
 * L2 registry exactly as before.
 *
 * @param {{provider:string, model:string}} hop
 * @param {{id?:string, provider?:string, credentialRef?:string}|undefined} account
 * @param {Map<string, string>} skippedAccounts identity key -> failureCode
 * @param {Map<string, string>} deadTargets `provider/model` -> failureCode
 * @returns {{reason:string, failureCode:string}|null}
 */
function requestSkipVerdict(hop, account, skippedAccounts, deadTargets) {
  const targetKey = `${hop.provider}/${hop.model}`
  const dead = deadTargets.get(targetKey)
  if (dead !== undefined) {
    return { reason: 'non-retryable-target', failureCode: dead }
  }
  for (const key of accountIdentityKeys(account)) {
    const code = skippedAccounts.get(key)
    if (code !== undefined) return { reason: 'same-account', failureCode: code }
  }
  return null
}

/**
 * TRUE when a failure classification lands on the ACCOUNT (credential) layer
 * and must arm the same-account skip for this request. Derived from the
 * taxonomy's CREDENTIAL_KINDS; an unknown/unclassified failure never arms it.
 * @param {string|null|undefined} kind classifyFailure kind
 * @returns {boolean}
 */
function isCredentialLayerKind(kind) {
  return typeof kind === 'string' && CREDENTIAL_KINDS.includes(kind)
}

/**
 * TRUE when a failure classification means "decided, not retryable" for the
 * exact (provider, model) target. Derived from the taxonomy's
 * NON_RETRYABLE_KINDS (AUTH / INVALID_CREDENTIAL / RENAMED / OFFLINE). RENAMED
 * is a model-layer kind, so it arms ONLY the target rule, never the account
 * rule — the credential may still be fine.
 * @param {string|null|undefined} kind classifyFailure kind
 * @returns {boolean}
 */
function isNonRetryableKind(kind) {
  return typeof kind === 'string' && NON_RETRYABLE_KINDS.includes(kind)
}

/**
 * Extract a stable failure code from either an LlmFailure or a thrown error.
 * pi-ai never fills `failure.status`, so a leading HTTP status in the message
 * is the only extra signal we get (see 设计方案 §2 坑 2).
 * @param {unknown} failure
 * @returns {{code:string, message:string, providerRetryAfterMs?:number}}
 */
function normalizeFailure(failure) {
  if (failure && typeof failure === 'object') {
    const code = typeof failure.code === 'string' && failure.code
      ? failure.code
      : inferCodeFromMessage(String(failure.message ?? ''))
    const result = { code, message: String(failure.message ?? '') }
    if (Number.isFinite(failure.providerRetryAfterMs)) {
      result.providerRetryAfterMs = failure.providerRetryAfterMs
    }
    return result
  }
  const message = failure instanceof Error ? failure.message : String(failure ?? '')
  return { code: inferCodeFromMessage(message), message }
}

/** Infer a code from message text when the adapter did not supply one.
 *
 * Order matters: specific fingerprints are checked before the broad numeric
 * families they would otherwise be swallowed by (e.g. 504 before 5xx). Every
 * pattern below is grounded in a real ledger body or a status the host emits;
 * see test/failure-matrix.test.mjs for the exact fixtures.
 */
export function inferCodeFromMessage(message) {
  const text = String(message ?? '')
  if (/\babort(ed)?\b/i.test(text)) return 'ABORTED'
  if (/missingsessionid|x-opencode-session/i.test(text)) return 'SESSION_HEADER'
  // Network layer — the request never reached the model.
  if (/getaddrinfo|enotfound|eai_again|dns (?:lookup|error|resolution)/i.test(text)) return 'DNS'
  if (/certificate|self[- ]signed|\bcert_|tls handshake|ssl (?:error|handshake)/i.test(text)) return 'TLS'
  if (/proxy|econnrefused|econnreset|etimedout|socket hang up|connection error|network error|terminated/i.test(text)) return 'TRANSPORT'
  // Context / body size before generic 4xx.
  if (/context.{0,24}(?:length|window|limit)|too many tokens|maximum context|prompt is too long|token count .{0,40}exceeds|input .{0,40}exceeds|oversize|payload too large|request entity too large|上下文.{0,8}(?:超|过长)|\b413\b/i.test(text)) {
    return 'CONTEXT_WINDOW_EXCEEDED'
  }
  if (/content[_ ]filter|safety|moderation|policy violation|\bflagged\b|内容.{0,4}(?:过滤|安全)/i.test(text)) {
    return 'CONTENT_FILTER'
  }
  // Capability gaps must be checked before the broad "not supported" -> model
  // rule: "does not support tools" is a request/route mismatch, not a dead id.
  if (/(?:does not|doesn't|\bnot)\s+support\s+(?:tools?|vision|images?|audio|reasoning)|unsupported\s+(?:capability|modality)|tool\s+use\s+is\s+not\s+supported/i.test(text)) {
    return 'CAPABILITY_UNSUPPORTED'
  }
  // Malformed upstream output: SSE/JSON parse failures and invalid tool args.
  if (/tool call .{0,200}?(?:is not valid json|expected|unexpected token)|invalid tool|tool .{0,40}?arguments.{0,40}?(?:json|invalid)|malformed (?:response|json|sse)|\bsse\b.{0,40}?(?:parse|error)/i.test(text)) {
    return 'TOOL_CALL_INVALID'
  }
  // Parameter-schema mismatches are request-shape, not server jitter.
  if (/max_completion_tokens|developer role|invalid\s+parameter|unsupported\s+parameter/i.test(text)) {
    return 'PARAM_COMPAT'
  }
  // Money verdicts: balance before generic quota/402.
  if (/insufficient\s+(?:balance|funds|credit)|balance.{0,20}(?:low|insufficient|empty)|余额不足|欠费/i.test(text)) {
    return 'INSUFFICIENT_BALANCE'
  }
  if (/\b402\b|quota|insufficient|余额|额度/i.test(text)) return 'QUOTA'
  // Account bans before auth (a ban is often delivered as a 403 body).
  if (/account.{0,24}(?:banned|suspended|disabled)|封禁|冻结/i.test(text)) return 'ACCOUNT_BANNED'
  // Legal/region blocks before auth, so a 403 RegionError is not cooled as a
  // bad credential for 24h.
  if (/\b451\b|unavailable for legal reasons|not available in your (?:country|region)|regional? (?:block|restriction)/i.test(text)) {
    return 'REGION_BLOCKED'
  }
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|invalid api key|authentication/i.test(text)) return 'AUTH'
  if (/\b429\b|rate.?limit|too many requests/i.test(text)) return 'RATE_LIMIT'
  // Thinking replay contract: the upstream rejects a request whose historical
  // `thinking` blocks lack a valid signature. That is a history/request-shape
  // mismatch, not a broken account — never cool or freeze the account for it.
  // Kept BELOW the specific AUTH / QUOTA / balance rules so a message like
  // "thinking mode: invalid api key" still classifies as AUTH, and above the
  // generic `SERVER` fallback so the contract error is never called server jitter.
  if (/thinking.{0,80}(?:passed back|signature|invalid)/i.test(text)) {
    return 'INVALID_REQUEST'
  }
  // Life-cycle verdicts before the generic 404 family.
  if (/\b410\b|modeldeprecated|model.{0,120}?(?:deprecated|retired|decommissioned)|has been deprecated|model.{0,120}?isn['’]?t\s+included\s+in|isn['’]?t\s+included\s+in\s+(?:your|the|this)\s+(?:plan|subscription|package|tier)/i.test(text)) {
    return 'MODEL_RETIRED'
  }
  // Timeout statuses before the generic 5xx bucket (504 is a 5xx).
  if (/\b(?:408|504)\b|gateway timeout|request timeout|timed? out/i.test(text)) return 'TIMEOUT'
  if (/\b422\b|unprocessable/i.test(text)) return 'INVALID_REQUEST'
  if (/\b404\b|unknown model|model not found/i.test(text)) return 'UNKNOWN_MODEL'
  if (/\b5\d\d\b/i.test(text)) return 'SERVER'
  if (/\btimeout\b/i.test(text)) return 'TIMEOUT'
  if (/\btransport\b/i.test(text)) return 'TRANSPORT'
  if (/stream closed|stream interrupted/i.test(text)) return 'STREAM_CLOSED'
  return 'SERVER'
}

/**
 * Diagnostic-only: sanitize an upstream failure message before it is written
 * to cost.jsonl. Masks bearer/api-key/token-shaped substrings and truncates to
 * 300 chars so a base64 payload cannot bloat the ledger (task-50). Never used
 * for routing decisions — only for observability of the real 400 body.
 */
export function sanitizeFailureMessage(message) {
  if (typeof message !== 'string' || message.length === 0) return null
  const masked = message
    // Longest/prefix-specific patterns first so `oc_sk_` is not partially
    // eaten by the generic `sk-` rule.
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***')
    .replace(/(oc_sk_[A-Za-z0-9_-]{4,})/g, 'oc_sk_***')
    .replace(/(?<![A-Za-z0-9_])(sk-[A-Za-z0-9_-]{6,})/g, 'sk-***')
    .replace(/((?:api[_-]?key|access[_-]?token|token|secret|password)\s*[:=]\s*)["']?[^\s"',}]{6,}/gi, '$1***')
  return masked.length > 300 ? masked.slice(0, 300) + '…[truncated]' : masked
}

/** E2A: an EXPLICIT upstream Retry-After hint (ms), or undefined. Unlike
 * cooldownFor() this never falls back to a per-code constant — the L2 owner
 * keeps its own streak backoff when no real hint exists, so convergence does
 * not shorten a cooling account. */
function retryAfterMs(failure) {
  const hinted = Number(failure?.providerRetryAfterMs)
  if (Number.isFinite(hinted) && hinted > 0 && hinted <= 24 * 60 * 60 * 1000) return hinted
  const message = failure?.message ?? ''
  const seconds = message.match(/retry[- ]after\s*:?\s*(\d{1,7})/i)
  if (seconds) {
    const ms = Math.min(24 * 60 * 60 * 1000, Math.max(0, Number(seconds[1]) * 1000))
    return ms > 0 ? ms : undefined
  }
  // Real free-pool body: "cooling down until <iso> (17449s remaining)".
  const remaining = message.match(/(\d{1,7})\s*s(?:ec(?:ond)?s?)?\s+remaining/i)
  if (!remaining) return undefined
  const ms = Math.min(24 * 60 * 60 * 1000, Math.max(0, Number(remaining[1]) * 1000))
  return ms > 0 ? ms : undefined
}

/** Extract a cooldown duration from an upstream failure. */
function cooldownFor(failure, now) {
  const hinted = Number(failure.providerRetryAfterMs)
  if (Number.isFinite(hinted) && hinted > 0 && hinted <= 24 * 60 * 60 * 1000) return now + hinted

  const message = failure.message ?? ''
  // Common forms: "reset in 3600s", "Retry-After: 120", "resets at <unix seconds>"
  const seconds = message.match(/reset(?:s)?\s+(?:in|at)?\s*(\d{1,7})\s*s(?:ec)?/i)
    ?? message.match(/retry[- ]after\s*:?\s*(\d{1,7})/i)
  if (seconds) {
    const ms = Math.min(24 * 60 * 60 * 1000, Math.max(0, Number(seconds[1]) * 1000))
    if (ms > 0) return now + ms
  }
  // Real free-pool body: "cooling down until <iso> (17449s remaining)".
  const remaining = message.match(/(\d{1,7})\s*s(?:ec(?:ond)?s?)?\s+remaining/i)
  if (remaining) {
    const ms = Math.min(24 * 60 * 60 * 1000, Math.max(0, Number(remaining[1]) * 1000))
    if (ms > 0) return now + ms
  }

  const strategy = failureStrategy(failure.code)
  if (strategy.cooldownMs > 0) return now + strategy.cooldownMs
  return 0
}

/**
 * Registries an `applyHealthDeps` transition must carry over.
 *
 * - enabled -> enabled: keep the CURRENT objects (their identity is shared with
 *   the settings reader and the cold-start hydration).
 * - disabled -> enabled: keep what this process measured before. A restart
 *   re-hydrates from the ledger, a live toggle does not, so an empty registry
 *   would silently erase every verdict (probe cache hits never rewrite them).
 * - anything else: nothing to carry.
 *
 * @param {{wasEnabled:boolean, isEnabled:boolean,
 *   current?:{availabilityRegistry?:object, accountHealth?:object},
 *   retired?:{availabilityRegistry?:object, accountHealth?:object}}} input
 * @returns {{availabilityRegistry?:object, accountHealth?:object}|undefined}
 */
export function retainedHealthRegistries({ wasEnabled, isEnabled, current, retired }) {
  if (wasEnabled && isEnabled) {
    if (!current) return undefined
    return {
      ...(current.availabilityRegistry ? { availabilityRegistry: current.availabilityRegistry } : {}),
      ...(current.accountHealth ? { accountHealth: current.accountHealth } : {}),
    }
  }
  if (!wasEnabled && isEnabled && retired) return retired
  return undefined
}

export class SmartAdapter {
  /** Registries kept while health is disabled, reused when it is re-enabled. */
  #retiredHealth

  /**
   * @param {object} deps
   * @param {object} deps.runtime ctx.llm
   * @param {object} deps.chains validated chain table
   * @param {Array<object>} [deps.accounts] validated account pool config
   * @param {object} [deps.ranking] account ranking config (off by default)
   * @param {object} [deps.sessions] ctx.sessions (for [P0-3])
   * @param {object} [deps.meter] CostMeter instance
   * @param {object} [deps.logger] ctx.logger
   * @param {object} [deps.health] L3 opt-in: {enabled, availabilityRegistry,
   *        virtualProviders, topologyOpts}. Absent = legacy, byte-for-byte.
   * @param {object} [deps.config] parsed Config (`defaultEffort` strength key, SPEC §7)
   * @param {string} [deps.defaultEffort] unwrapped strength; wins over config
   * @param {string} [deps.locale] locale used by listModels display names
   * @param {object} [deps.decisionLog] shadow decision log writer
   *        ({record(entry)}); absent = no decision logging
   */
  constructor({
    runtime, chains, accounts, ranking, sessions, meter, logger, routes, health,
    config, defaultEffort, locale, decisionLog,
    excludedModels,
  }) {
    this.excludedModels = excludedModels
    const { LlmAdapter } = llmLib()
    if (typeof LlmAdapter === 'function') {
      // Extend the real base class when available so `instanceof LlmAdapter`
      // checks elsewhere in the harness keep working. The methods below
      // override every base method we rely on, so no base state is needed.
      Object.setPrototypeOf(SmartAdapter.prototype, LlmAdapter.prototype)
    }
    this.runtime = runtime
    this.chains = withTierChains(normalizeChains(chains))
    this.ranking = ranking
    this.sessions = sessions
    // sessionId -> { key: 'hop:provider/model', at }. Runtime-only, bounded.
    this.affinity = new Map()
    this.meter = meter ?? sharedMeter()
    /**
     * Optional shadow decision log (lib/decision-log.js). Never read back by
     * the adapter: it only receives what was scored, for offline accuracy.
     * @type {{record:(entry:object)=>void}|undefined}
     */
    this.decisionLog = decisionLog
    this.logger = logger ?? {
      warn: () => {},
      error: () => {},
    }
    this.routes = Array.isArray(routes) ? routes : []
    // SPEC §4.3.6 / §7: strength lives in schema.defaultEffort, not in the
    // model id suffix. Callers (index.js) pass an unwrapped value; a raw
    // config object is also accepted as a convenience. 'auto' is the schema
    // default, so the legacy path is unchanged when neither is supplied.
    this.defaultEffort = defaultEffort ?? config?.defaultEffort ?? DEFAULT_EFFORT
    // P0-1: per-attempt timeout. Backward compatible: absent/zero/invalid
    // config keeps the conservative 30s default; schema.timeoutMs is volatile.
    // A number applies to every hop; an object {default, interactive,
    // background} allows tier overrides (see #timeoutFor).
    this.timeoutMs = config?.timeoutMs
    // Bounded last-resort round (see DEFAULT_FALLBACK_MAX_ATTEMPTS). The raw
    // value is kept; #fallbackCap() validates it at use time so a bad hot edit
    // can never break a request.
    this.fallbackMaxAttempts = config?.fallbackMaxAttempts
    // Wall-clock budget for that round (see DEFAULT_FALLBACK_BUDGET_MS). Raw
    // value kept; #fallbackBudget() validates it at use time.
    this.fallbackBudgetMs = config?.fallbackBudgetMs
    this.locale = locale
    this.#applyRouting(ranking?.routing)
    /** @type {Map<string, {until:number, reason:string}>} key = accountId (account-level cooldown) */
    this.cooldowns = new Map()
    // L3: offline caches are created ONLY when the health mechanism is opted
    // in. Absent config keeps every downstream field undefined so no new call
    // can touch the legacy request path.
    this.health = health && health.enabled === true ? health : undefined
    // E2A: L2-only cooldown authority. Default OFF. A health-disabled adapter
    // never consults this field, so the legacy path stays byte-for-byte.
    this.healthSingleCooldown = this.health?.healthSingleCooldown === true
    this.availabilityRegistry = this.health ? (this.health.availabilityRegistry ?? {}) : undefined
    this.accountHealth = this.health
      ? (this.health.accountHealth && typeof this.health.accountHealth === 'object'
          ? this.health.accountHealth  // caller-injected registry (L4/L5 share it)
          : createAccountHealthRegistry({
              // Two-level read-only hooks (L2b ↔ L1), no import cycle.
              ...(this.availabilityRegistry ? {
                isCandidate: key => availabilityIsCandidate(this.availabilityRegistry, key),
              } : {}),
              isAggregator: provider => this.#topologyOf(provider).aggregator === true,
            }))
      : undefined
    this.virtualProviders = this.health && Array.isArray(this.health.virtualProviders)
      ? new Set(this.health.virtualProviders) : undefined
    this.configuredAccounts = Array.isArray(accounts) ? accounts : []
    this.accountPool = this.#buildPool(accounts)
  }

  /**
   * P0-1: resolve the attempt deadline in ms. A bare positive number applies
   * to all calls. An object supports {default, interactive, background} tiers,
   * selected by an explicit `options.timeoutTier` or by task classification
   * (thrifty/background helper calls get the longer background tier). Absent
   * or invalid values fall back to the conservative 30s default.
   */
  #timeoutFor(options, task) {
    const raw = this.timeoutMs
    let ms
    if (raw !== null && typeof raw === 'object') {
      const tier = options?.timeoutTier
        ?? (task?.kind === 'thrifty' || task?.secondary?.includes('thrifty') ? 'background' : 'interactive')
      ms = tier === 'interactive' ? raw.interactive : tier === 'background' ? raw.background : undefined
      if (!Number.isFinite(ms) || ms <= 0) ms = raw.default
    } else {
      ms = raw
    }
    return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_ATTEMPT_TIMEOUT_MS
  }

  /**
   * Attempt budget for ONE fallback round. A configured finite value >= 1 is
   * honored (floored, capped at the ceiling); anything else keeps the default,
   * so an unset/zero/negative/NaN setting never disables the last resort.
   */
  #fallbackCap() {
    const raw = this.fallbackMaxAttempts
    if (!Number.isFinite(raw) || raw < 1) return DEFAULT_FALLBACK_MAX_ATTEMPTS
    return Math.min(FALLBACK_MAX_ATTEMPTS_CEILING, Math.floor(raw))
  }

  /**
   * Wall-clock budget for ONE fallback round. A configured finite positive
   * value is honored (floored); anything else keeps the 60s default, so an
   * unset/zero/negative/NaN setting never disables the protection (same rule
   * as #fallbackCap).
   */
  #fallbackBudget() {
    const raw = this.fallbackBudgetMs
    if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_FALLBACK_BUDGET_MS
    return Math.floor(raw)
  }

  /** L2a topology verdict, memoized per provider (recomputed on reconfigure). */
  #topologyOf(provider) {
    if (!this.topologyByProvider) this.topologyByProvider = new Map()
    let verdict = this.topologyByProvider.get(provider)
    if (!verdict) {
      // Disabled accounts stay observable in configuration/health, but must
      // not make a provider look like it has a live local account pool.
      const accounts = (this.configuredAccounts ?? [])
        .filter(a => a?.provider === provider && a?.enabled !== false)
      verdict = resolveTopology(provider, accounts, this.health?.topologyOpts ?? {})
      // Never silent: an aggregator that ignores configured accounts, or an
      // explicit force override, is exactly what the user must be able to see.
      for (const warning of verdict.warnings ?? []) {
        this.logger.warn?.('smart: %s', String(warning?.message ?? warning?.code ?? warning))
      }
      this.topologyByProvider.set(provider, verdict)
    }
    return verdict
  }

  /** P2: routing is OPT-IN. Only `enabled:true` activates the two-layer path;
   *  everything else stays byte-for-byte legacy. Bad config -> legacy, never
   *  a crash. Reused by constructor and reconfigure(). */
  #applyRouting(routing) {
    this.routing = routing && typeof routing === 'object' && routing.enabled === true
      ? routing : undefined
    this.routingPolicy = undefined
    if (this.routing) {
      try {
        this.routingPolicy = resolveRoutingPolicy(this.routing)
        // 'legacy' is the explicit "no two-layer routing" preset. Keeping the
        // policy object for diagnostics but disabling the layer restores the
        // old route-priority + least-used comparator the UI promises.
        if (this.routingPolicy.legacy === true) this.routing = undefined
      } catch (error) { this.logger.warn('smart: bad routing config, staying legacy: %o', error); this.routing = undefined }
    }
  }

  /** Build a fresh AccountPool while preserving the cooldown predicate. */
  #buildPool(accounts) {
    return new AccountPool({
      accounts,
      chains: this.chains,
      ranking: this.ranking,
      // P1 (task-9): a hot config reload rebuilds the pool; hand the in-process
      // measured-speed table back in so evidence survives reconfigure().
      speedEvidence: this.accountPool?.speedEvidence,
      // Shadow decision log sink: the pool reports its final scored order.
      onDecision: entry => this.decisionLog?.record(entry),
      // Account-level cooldown: keyed by accountId only. A 402 on one account
      // never freezes other accounts serving the same model. (Model-specific
      // failures still only freeze that account, via the same key.)
      isHealthy: (accountId, now) => {
        // E2A on: L2 is the sole authority — the legacy Map never gates.
        if (this.healthSingleCooldown) return true
        const cool = this.cooldowns.get(accountId)
        return !cool || cool.until <= now
      },
      // L3 opt-in: when health is enabled, hand L4/L2b/L1 their registries and
      // the virtual-provider set. Absent = undefined = legacy byte-for-byte.
      ...(this.health ? {
        accountHealth: this.accountHealth,
        availabilityRegistry: this.availabilityRegistry,
        virtualProviders: this.virtualProviders,
        topologyOpts: this.health.topologyOpts,
        singleCooldown: this.healthSingleCooldown,
      } : {}),
    })
  }

  /**
   * Apply a volatile config update in place (no restart). Rebuilds chains and
   * the account pool, but keeps usage counters and cooldown state so an
   * in-flight failover sequence is not disrupted.
   */
  reconfigure({ chains, accounts, ranking, config, defaultEffort, locale, excludedModels } = {}) {
    this.chains = withTierChains(normalizeChains(chains))
    if (excludedModels !== undefined) this.excludedModels = excludedModels
    if (ranking !== undefined) {
      this.ranking = ranking
      this.#applyRouting(ranking?.routing)
    }
    // defaultEffort is volatile (settings page edits it without restart).
    if (defaultEffort !== undefined || config?.defaultEffort !== undefined) {
      this.defaultEffort = defaultEffort ?? config.defaultEffort
    }
    // timeoutMs is volatile (settings page edits it without restart). Keep the
    // raw value; #timeoutFor resolves number/object tiers and invalid values.
    if (config?.timeoutMs !== undefined) this.timeoutMs = config.timeoutMs
    // fallbackMaxAttempts is volatile too; #fallbackCap() validates it.
    if (config?.fallbackMaxAttempts !== undefined) this.fallbackMaxAttempts = config.fallbackMaxAttempts
    // fallbackBudgetMs is volatile too; #fallbackBudget() validates it.
    if (config?.fallbackBudgetMs !== undefined) this.fallbackBudgetMs = config.fallbackBudgetMs
    if (locale !== undefined) this.locale = locale
    const previousUsage = this.accountPool?.usage instanceof Map
      ? this.accountPool.usage : new Map()
    this.configuredAccounts = Array.isArray(accounts) ? accounts : []
    if (this.topologyByProvider) this.topologyByProvider.clear()
    const pool = this.#buildPool(accounts)
    for (const [id, count] of previousUsage) pool.usage.set(id, count)
    this.accountPool = pool
  }

  /**
   * Explicit mutation surface for the Host entry point. index.js used to
   * assign `adapter.routes/probe/meter` directly, which made those fields part
   * of an unstated contract; these writers keep the coupling visible and let
   * the adapter own validation/normalization.
   */
  setRoutes(routes) {
    this.routes = Array.isArray(routes) ? routes : []
  }

  setProbe(probe) {
    this.probe = probe
  }

  setMeter(meter) {
    if (meter) this.meter = meter
  }

  /**
   * Apply a rebuilt `deps.health` object in place.
   *
   * The registries are shared BY OBJECT IDENTITY with the settings reader and
   * the cold-start hydration: an enabled -> enabled edit must keep the SAME
   * availabilityRegistry/accountHealth references or every proven verdict is
   * erased. Only a real enabled/disabled flip replaces them (starting empty,
   * exactly like a restart). This rule lives here, next to the constructor's
   * wiring, instead of in index.js.
   */
  applyHealthDeps(health) {
    const previousRegistry = this.availabilityRegistry
    const wasEnabled = this.health !== undefined
    const isEnabled = health !== undefined
    if (!wasEnabled && !isEnabled) return
    if (wasEnabled && !isEnabled) {
      // Keep them for a later off->on flip instead of dropping the evidence.
      this.#retiredHealth = {
        availabilityRegistry: this.availabilityRegistry,
        accountHealth: this.accountHealth,
      }
    }
    const retained = retainedHealthRegistries({
      wasEnabled,
      isEnabled,
      current: wasEnabled && isEnabled
        ? { availabilityRegistry: this.availabilityRegistry, accountHealth: this.accountHealth }
        : undefined,
      retired: !wasEnabled && isEnabled ? this.#retiredHealth : undefined,
    })
    if (retained && !wasEnabled && isEnabled) this.#retiredHealth = undefined
    const applied = retained ? { ...health, ...retained } : health
    this.health = applied
    this.healthSingleCooldown = this.health?.healthSingleCooldown === true
    this.availabilityRegistry = this.health ? (this.health.availabilityRegistry ?? {}) : undefined
    // A health off->on flip replaces the registry object. The probe captured
    // the old one at construction; rebind it here so measured verdicts keep
    // feeding the live free/billing evidence instead of an orphan object.
    if (this.availabilityRegistry !== previousRegistry) {
      this.probe?.setAvailabilityRegistry?.(this.availabilityRegistry)
    }
    this.accountHealth = this.health?.accountHealth
    this.virtualProviders = this.health && Array.isArray(this.health.virtualProviders)
      ? new Set(this.health.virtualProviders) : undefined
  }

  providerInfo(provider) {
    return { id: provider, name: 'Smart Gateway' }
  }

  /** [P0-1] Override the default 5-retry policy with an explicit zero-retry one. */
  providerRetryPolicy(_provider) {
    const { resolveRetryPolicy } = llmLib()
    return resolveRetryPolicy(SMART_RETRY_CONFIG, 'llm: provider "smart" retryPolicy')
  }

  /**
   * [P0-2] The base class advertises an empty catalog; list the virtual models.
   *
   * task-5: each virtual model must advertise a REAL contextWindow, otherwise
   * the host's compaction preflight (compactPressure) resolves
   * `info.context === undefined` and refuses the model switch with
   * "compaction-basic: no context capacity for smart/<id>". listModels is a
   * pure synchronous catalog snapshot (the registry only awaits it), so the
   * window is read from ALREADY-CACHED data:
   *   1. the first hop of the model's chain (resolveChain), matched against
   *      the routes metadata refreshDiscoveredChains() filled (each route
   *      entry may carry a contextWindow from the provider's own listModels);
   *   2. fall back to a deliberately conservative floor (128000, the de-facto
   *      lower bound of current frontier models) — never a fabricated large
   *      number, and the honest default is also what refreshDiscoveredChains
   *      will refresh after each registry event.
   */
  listModels(_provider) {
    // The virtual catalog exposes exactly one model. Balanced/cost/speed are
    // routing biases, not catalog entries: they still resolve through the
    // smart chain via the legacy ids. contextWindow comes from the cached
    // first hop (or the honest floor), never from extra I/O.
    return Promise.resolve([{
      provider: 'smart',
      id: 'smart',
      name: tierDisplayName('smart', undefined, this.locale),
      contextWindow: this.#virtualContextWindow('smart'),
      reasoning: virtualReasoningDeclaration(this.locale),
    }])
  }

  /**
   * task-5: cached contextWindow of one virtual model's first hop. Pure
   * in-memory lookups (no I/O — listModels may be called synchronously by the
   * registry); the routes cache is kept fresh by refreshDiscoveredChains().
   */
  #virtualContextWindow(outerModel) {
    const first = resolveChain(outerModel, this.chains)[0]
    if (!first) return VIRTUAL_CONTEXT_WINDOW_FLOOR
    const route = this.routes.find(r => r?.provider === first.provider)
    for (const entry of route?.models ?? []) {
      const id = typeof entry === 'string' ? entry : entry?.id
      if (id === first.model) {
        const window = typeof entry === 'string' ? undefined : entry?.contextWindow
        // Only trust a positive integer; anything else (absent, malformed,
        // zero) falls back to the conservative floor instead of guessing.
        if (Number.isInteger(window) && window > 0) return window
        return VIRTUAL_CONTEXT_WINDOW_FLOOR
      }
    }
    // First hop not present in the discovered route cache (e.g. chains
    // configured before discovery ran): conservative floor, refreshed later.
    return VIRTUAL_CONTEXT_WINDOW_FLOOR
  }

  /** [P0-2] Delegate image pricing to the first real hop; no I/O allowed here. */
  imageRequestPricing(provider, model) {
    const parsed = parseTierId(model)
    if (!parsed) return undefined
    const first = resolveChain(parsed.tier, this.chains)[0]
    if (!first) return undefined
    return this.runtime.imageRequestPricing?.(first.provider, first.model)
  }

  /**
   * Delegate model metadata to the first real hop so contextWindow is correct.
   *
   * NOTE: the RUNTIME method is `resolveModelInfo()`, not `resolveModel()` —
   * `resolveModel` is an adapter-level method and is undefined on LlmRuntime.
   * Calling the wrong name throws a TypeError that normalizes into a
   * `{code:'UNKNOWN'}` finish chunk, killing the very first hop (found by the
   * performance review, task-25, 2026-11-23).
   */
  async resolveModel(provider, model, signal) {
    const parsed = parseTierId(model)
    // An unparseable id is honestly degraded: no chain, floor window only,
    // never a fabricated capability declaration for the host.
    const outer = parsed?.tier ?? model
    const first = parsed ? resolveChain(outer, this.chains)[0] : undefined
    if (!first || typeof this.runtime.resolveModelInfo !== 'function') {
      // task-5: no chain or no runtime capability — return the cached-window
      // fallback (same conservative floor listModels uses) so the host's
      // compaction preflight still sees a capacity instead of refusing the
      // switch with "no context capacity for smart/<id>".
      return { provider, id: model, name: model, context: { contextWindow: this.#virtualContextWindow(outer) } }
    }
    // The exact-hop info is spread verbatim: info.reasoning.efforts (when the
    // real hop declares it) reaches the host unchanged for effort validation.
    let info
    try {
      info = await this.runtime.resolveModelInfo(first.provider, first.model, signal)
    } catch (error) {
      // The first hop may not be registered yet (startup race) or may be
      // temporarily offline. Never let that fail the whole Smart Gateway
      // catalog group (host catalog.ts turns any throw into a group failure,
      // making every tier unselectable). Degrade to the exact same fallback
      // as the !first / no-capability branch above, with a real floor window
      // so the host's compaction preflight still sees a capacity.
      this.logger.debug?.('smart: first-hop resolveModelInfo failed, degrading to floor window: %o', error)
      return { provider, id: model, name: model, context: { contextWindow: this.#virtualContextWindow(outer) } }
    }
    // task-5: the runtime's resolveModelInfo carries { context: { contextWindow } }
    // from the real first hop; keep it verbatim. If the hop's own catalog
    // omitted it, backfill the cached/floor window so resolveModelInfo never
    // returns context === undefined for a smart route.
    const contextWindow = info?.context?.contextWindow
      ?? this.#virtualContextWindow(outer)
    // Native effort control: DSH's ModelSelect renders its Effort row and the
    // "model · effort" trigger caption from `reasoning` on the EXACT model
    // info (catalog.ts:30-41, ModelSelect.tsx:129/498). The composer only ever
    // resolves the one listed catalog id (`smart`), with legacy ids still
    // accepted as request biases, so declare the CHOICE of effort there
    // (auto + 5 manual levels): auto is a bias + task + chain
    // decision, a manual level is a real selection. This makes the row appear
    // in its native place — never a self-drawn chip. The first hop's real
    // capabilities stay authoritative at call time: stream() maps a manual
    // choice onto the chain and degrades an unsupported one to `off` (a legal
    // effort), never faking a "high" injection. Legacy combined ids are
    // internal parse-only inputs, so their verbatim hop reasoning is kept.
    const reasoning = parsed?.effort === undefined
      ? virtualReasoningDeclaration(this.locale)
      : info?.reasoning
    return {
      ...info,
      provider,
      id: model,
      ...reasoning === undefined ? {} : { reasoning },
      context: { contextWindow },
    }
  }

  /** The agent loop goes through prepareCall; delegate it as well. */
  async prepareCall(provider, model, signal) {
    return {
      model: await this.resolveModel(provider, model, signal),
      stream: options => this.stream(options),
    }
  }

  /**
   * [P0-3] Append a durable per-hop record before attempting each hop.
   *
   * We use `plugin:dsh-smart-provider/hop-selected` rather than a raw
   * `smart/hop-selected` event: the session persistence layer REFUSES to
   * restore a log containing an unknown non-ignorable event type, while a
   * plugin record is the sanctioned out-of-repo extension (ignorable, carried
   * on fork/resume, and readable with `pluginRecordOf` from the store package
   * on newer hosts). The payload still
   * carries exactly the requested facts: hopIndex, actual provider/model,
   * the failure.code that triggered the switch, and the accountId used.
   */
  /**
   * Cache affinity: keep a conversation on its last successful hop when that
   * hop is still viable and not materially worse. Hard gates/dead eviction ran
   * upstream, so this can never resurrect an excluded route.
   */
  #applyAffinity(attempts, sessionId, now, cfg) {
    if (!sessionId || !this.affinity || this.affinity.size === 0) return attempts
    const rec = this.affinity.get(sessionId)
    if (!rec) return attempts
    return applyAffinity(attempts, rec, {
      now,
      evidence: this.ranking?.hopEvidence,
      cfg,
      usage: this.accountPool?.usage,
    })
  }

  #noteAffinity(sessionId, hop, at) {
    if (!sessionId || !hop?.provider || !hop?.model) return
    if (!this.affinity) this.affinity = new Map()
    // Bounded: drop the oldest entry when the map grows past 512 sessions.
    if (this.affinity.size >= 512) {
      const oldest = this.affinity.keys().next().value
      if (oldest !== undefined) this.affinity.delete(oldest)
    }
    this.affinity.delete(sessionId)
    this.affinity.set(sessionId, { key: `hop:${hop.provider}/${hop.model}`, at })
  }

  #recordHop(sessionId, hopIndex, hop, failureCode, accountId) {
    if (!sessionId || !this.sessions?.get) return
    const store = sessionStoreLib()
    const appendPluginRecord = typeof store?.appendPluginRecord === 'function'
      ? store.appendPluginRecord
      : sessionLib().appendPluginRecord
    if (typeof appendPluginRecord !== 'function') return
    try {
      const session = this.sessions.get(sessionId)
      if (!session) return
      const recorded = appendPluginRecord(session, 'plugin:dsh-smart-provider/hop-selected', {
        event: 'smart/hop-selected',
        hopIndex,
        provider: hop.provider,
        model: hop.model,
        accountId: accountId ?? null,
        failureCode: failureCode ?? null,
        at: Date.now(),
      })
      // An async store rejects AFTER this try/catch is gone: without a handler
      // that becomes an unhandled rejection, which can end the process.
      if (recorded && typeof recorded.catch === 'function') {
        recorded.catch(error => this.logger.warn?.('smart: could not append hop-selected record: %o', error))
      }
      return recorded
    } catch (error) {
      // Visibility must never break the request.
      this.logger.warn?.('smart: could not append hop-selected record: %o', error)
    }
  }

  /**
   * Record one finished attempt into the non-blocking cost meter.
   * P2 (task-1): `latency` carries this attempt's real stream timeline
   * ({startedAt, firstTokenAt, finishedAt}, ms); the meter derives the ledger
   * fields and omits any that lack data. Never blocks the stream.
   */
  #recordCost(options, hopIndex, hop, usage, failureCode, accountId, failureMessage, latency,
    requestId, timeoutTruncated = false, meta = {}) {
    // Task metadata is optional evidence. Extracting it behind its own guard
    // means a missing/broken classification object can never cost the row:
    // the base record below is still enqueued.
    let taskKind
    let taskSignals
    try {
      taskKind = meta.task?.kind
      taskSignals = meta.task?.signals
    } catch {
      // Optional only.
    }
    try {
      this.meter.record({
        outerModel: options.model,
        actualProvider: hop.provider,
        actualModel: hop.model,
        accountId,
        usage,
        hopIndex,
        failureCode,
        failureMessage,
        latency,
        requestId,
        // Classification result of THIS request (computed once before any
        // effort injection); the meter sanitizes it to enum + tag list only.
        taskKind,
        taskSignals,
        // Omit the flag entirely unless it is true, so ordinary rows keep the
        // exact old record shape (cost-meter also defaults it to false).
        ...(timeoutTruncated === true ? { timeoutTruncated: true } : {}),
        // v2.24 pool/failover dimensions. Undefined keys are simply omitted by
        // cost-meter, keeping the historical row shape for success rows.
        attemptIndex: meta.attemptIndex,
        retryAfterMs: meta.retryAfterMs,
        cooldownUntilMs: meta.cooldownUntilMs,
      })
    } catch (error) {
      this.logger.warn?.('smart: cost meter enqueue failed: %o', error)
    }
  }

  /**
   * P1 (task-9): feed ONE real successful attempt into the pool's in-process
   * speed evidence table, so the next plan() can score with a measured ttft
   * instead of a hand-filled speedTier that most users never set.
   *
   * Same timeline as #recordCost (zero extra clock reads, zero I/O): a call
   * that never produced content has no firstTokenAt and records NOTHING, and
   * failures are never evidence. Derivation mirrors cost-meter.js
   * (ttft = firstTokenAt - startedAt, tps = outputTokens / full duration)
   * because that module only exposes the ledger write, not a pure helper.
   * Observation must never break the request path.
   */
  #recordSpeedEvidence(account, usage, latency) {
    try {
      const pool = this.accountPool
      if (!pool || typeof pool.recordLatency !== 'function') return
      const { startedAt, firstTokenAt, finishedAt } = latency ?? {}
      if (!Number.isFinite(startedAt) || !Number.isFinite(firstTokenAt)) return
      if (firstTokenAt < startedAt) return
      const ttftMs = Math.round(firstTokenAt - startedAt)
      const outputTokens = Math.max(0, Number(usage?.outputTokens ?? 0))
      const measurable = Number.isFinite(finishedAt) && finishedAt > startedAt && outputTokens > 0
      pool.recordLatency(account.id, {
        ttftMs,
        ...(measurable
          ? { tokensPerSecond: Number((outputTokens / ((finishedAt - startedAt) / 1000)).toFixed(3)) }
          : {}),
      })
    } catch (error) {
      this.logger.warn?.('smart: speed evidence record failed: %o', error)
    }
  }

  /** Free-sort evidence for one hop: the same probe verdict + declared
   *  multiplier/costModel the UI classifier reads, so cost-first in the
   *  derived chain and the fallback round agrees with the UI. */
  #freeEvidence(provider, model) {
    let probeVerdict
    try { probeVerdict = this.probe?.peek?.(provider, model)?.verdict } catch { probeVerdict = undefined }
    return declaredFreeEvidence(this.ranking, this.configuredAccounts, provider, probeVerdict)
  }

  /**
   * Hand back ONLY the recovery permit this attempt actually reserved. Used by
   * outcomes that are NOT route evidence (user cancellation, our own budget
   * deadline). An opt-in fallback admitted with a spent permit owns none —
   * releasing it would re-arm the account while the original probe runs.
   * Observation must never break the request path.
   */
  #releaseReservedPermit(account, halfOpenReserved) {
    if (!this.accountHealth || halfOpenReserved !== true) return
    try {
      releaseHalfOpen(this.accountHealth, account.id)
    } catch (error) {
      this.logger.warn?.('smart: release half-open permit failed: %o', error)
    }
  }

  /**
   * Arm the request-scoped skip sets (gaps 1 + 3) from ONE real failure.
   *
   * Runs on BOTH health paths — with health off this is the ONLY policy writer
   * and it must never touch cooldowns/registries, which it does not. With
   * health on, noteFailure/updateHealth do their own writes from the same
   * failure; arming here is pure bookkeeping of which hops are skipped later
   * in THIS request. Request-shape failures (SESSION_HEADER / PARAM_COMPAT)
   * arm nothing (layer 'request': the next hop with a fixed compat profile can
   * genuinely succeed), and a request-level (4-provider) signature failure
   * never reaches this method at all — that arm would only widen the storm.
   *
   * Layering of the two rules, straight from the taxonomy:
   *   - CREDENTIAL kinds (layer 'account', affectsModelHealth=false:
   *     QUOTA/ACCOUNT_QUOTA/AUTH/INVALID_CREDENTIAL/RATE_LIMIT) arm the
   *     same-account skip under both identity keys (pool id and
   *     provider+credentialRef) of the account that just failed;
   *   - NON_RETRYABLE kinds (retryable=false, excluding the layer 'none' and
   *     virtual-only kinds: AUTH/INVALID_CREDENTIAL/RENAMED/OFFLINE) arm the
   *     dead-target skip for this exact (provider, model) pair. RENAMED /
   *     OFFLINE are model-layer, so they arm ONLY the target rule — the
   *     credential may still serve other models fine.
   *
   * @param {{provider:string, model:string}} hop
   * @param {{id?:string, provider?:string, credentialRef?:string}} account
   * @param {{code?:string, message?:string}} failure normalizeFailure() output
   * @param {Map<string,string>} skippedAccounts identity key -> failureCode
   * @param {Map<string,string>} deadTargets `provider/model` -> failureCode
   */
  #armSkipSets(hop, account, failure, skippedAccounts, deadTargets) {
    try {
      const verdict = classifyFailure(failure, {
        currentIdList: this.health?.currentIdList,
        requestedId: hop.model,
        registry: this.availabilityRegistry,
      })
      const code = typeof failure?.code === 'string' && failure.code ? failure.code : 'UNKNOWN'
      // Rule 1: the ACCOUNT failed a credential-scoped kind. SERVER_JITTER is
      // deliberately excluded (account-layer for cooldown, but model-agnostic
      // jitter — the next model on this account can still work).
      if (isCredentialLayerKind(verdict.kind)) {
        for (const key of accountIdentityKeys(account)) {
          if (!skippedAccounts.has(key)) skippedAccounts.set(key, code)
        }
      }
      // Rule 2: this TARGET is decided (retryable:false), or the matrix marks
      // it dead-for-this-request (context overflow, content filter, capability
      // gap). Any later hop that maps to the same (provider, model) is skipped.
      if (isNonRetryableKind(verdict.kind) || failureStrategy(failure.code).skipTarget) {
        const targetKey = `${hop.provider}/${hop.model}`
        if (!deadTargets.has(targetKey)) deadTargets.set(targetKey, code)
      }
    } catch (error) {
      // A misclassified body must never break the stream; the skip sets then
      // simply stay unarmed and the legacy behavior holds for this request.
      this.logger.warn?.('smart: skip-policy classification failed: %o', error)
    }
  }

  /**
   * L3 (task-95): feed one real attempt result into the opt-in health layers.
   * No-op when health is not enabled — the legacy path never reaches here.
   * Reuses the attempt outcome already computed for #recordCost: zero new
   * requests, zero extra I/O. Ordering: classify once, then apply the layering
   * rules (§3 of the account-health design):
   *   - classifyFailure decides request-shape (P0) vs account (P2) vs model;
   *   - affectsModelHealth=false -> no model penalty, no account penalty for
   *     SESSION_HEADER/PARAM_COMPAT (handled by noteFailure's NO_PENALTY set);
   *   - aggregator/transparent providers are topology-exempt from cooling.
   */
  #noteAttemptOutcome(hop, account, failure, usage, now = Date.now(), halfOpenReserved = false) {
    if (!this.health) return
    const key = { provider: hop.provider, modelId: hop.model,
      isVirtual: this.virtualProviders?.has(hop.provider) === true }
    if (key.isVirtual) return // §6.2 virtual copies never write health
    const verdict = failure && typeof failure === 'object' && !Array.isArray(failure)
      ? classifyFailure(failure, {
          currentIdList: this.health.currentIdList,
          requestedId: hop.model,
          registry: this.availabilityRegistry,
        })
      : null
    const cost = typeof usage?.cost === 'number' ? usage.cost : undefined
    try {
      const rec = updateHealth(this.availabilityRegistry, {
        provider: hop.provider,
        modelId: hop.model,
        providerFamily: key.provider,
        success: !failure,
        failure: failure ?? undefined,
        currentIdList: this.health.currentIdList,
        cost,
        billingSource: usage?.billingSource,
        timestamp: now,
      })
      if (rec && this.availabilityRegistry && !availabilityRegistryKey(key)) return
      if (rec && this.availabilityRegistry) this.availabilityRegistry[availabilityRegistryKey(key)] = rec
    } catch (error) {
      this.logger.warn?.('smart: availability update failed: %o', error)
    }
    // Aggregator providers have their own account layer; only model-layer
    // evidence is written above (§1.5 topology transparency).
    if (this.#topologyOf(hop.provider).aggregator === true) return
    // The L2 record is returned so the ledger can describe the cooldown that
    // was really written (E2A mode: L2 owns the duration, the legacy Map is 0).
    let outcome
    try {
      if (!failure) {
        noteSuccess(this.accountHealth, account.id, now, {
          provider: hop.provider, routeKey: key, kind: 'SUCCESS',
        })
        this.cooldowns.delete(account.id) // HALF_OPEN -> ACTIVE, real success clears it
      } else {
        // E2A on: the legacy Map is no longer written; hand the parsed
        // cooldown duration to L2 via E1D's delayMs override so L2 becomes
        // the single authority. Off: options stay undefined -> byte-for-byte.
        const options = this.healthSingleCooldown
          && SWITCHABLE_CODES.has(failure.code)
          && failure.code !== 'ABORTED'
          ? (() => {
              const hint = retryAfterMs(failure)
              return hint === undefined ? undefined : { delayMs: hint }
            })()
          : undefined
        outcome = noteFailure(this.accountHealth, account.id, {
          ...(verdict ?? { kind: failure.code ?? 'UNKNOWN' }),
          provider: hop.provider,
          routeKey: key,
          aggregator: false,
        }, now, options)
      }
    } catch (error) {
      this.logger.warn?.('smart: account health update failed: %o', error)
    }
    // A failure that wrote NO penalty (request-construction, model-layer,
    // UNKNOWN) leaves the record HALF_OPEN: hand back the permit this attempt
    // reserved, or the account sits at zero permits until a restart. A real
    // penalty moved it to COOLING, where releaseHalfOpen is a no-op, so this
    // cannot re-arm a genuinely failing account.
    if (failure) this.#releaseReservedPermit(account, halfOpenReserved)
    return outcome
  }


  async *stream(options) {
    // One id per REQUEST: every attempt (configured hop + fallback hops) writes
    // it, so ledger re-read can group the request's attempts and drop
    // request-level failures without touching per-route evidence.
    const requestId = randomUUID()
    // Combined tier ids are legacy parse-only inputs: parseTierId() normalizes
    // old `auto` model aliases to `smart` and splits any historical effort
    // suffix. The chain is always resolved with the single-segment tier.
    const parsed = parseTierId(options?.model)
    if (!parsed) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { code: 'UNKNOWN_MODEL', message: `smart: unknown model "${String(options?.model)}"` },
        },
      }
      return
    }
    const outerModel = parsed.tier

    // SPEC §4.3.3 / §7: classify ONCE, on the RAW options, BEFORE injecting
    // reasoningEffort — otherwise P3 would count the just-injected effort as a
    // second task signal. The routing branch below REUSES this same `task`;
    // classifyTask is pure, so calling it when routing is off is harmless.
    const task = classifyTask(options, this.routing)

    // The chain THIS request will use, resolved once. Resolution also covers
    // the two cases where config cannot answer alone (empty chain, single
    // proven-dead hop) — see #effectiveChain. Done BEFORE effort resolution so
    // the effort is derived from the hop that will actually be dispatched.
    let chain = this.#effectiveChain(outerModel)

    // P2 two-layer routing — OPT-IN ONLY. If routing is not explicitly
    // enabled, none of these helpers run and the lines below are the exact
    // legacy code path (verified省钱链路: 免费首跳/402 fallback/cost=0).
    //
    // Computed BEFORE effort resolution on purpose: the ranking below can
    // REORDER `chain`, and supportedEfforts/resolveEffort read the FIRST hop.
    // Resolving the effort from a hop this request will not dispatch first
    // would advertise a strength the real head may not have.
    //
    // The two outputs are kept apart because they answer different questions:
    //   tierProviders — WHICH routes may serve this request (layer-1 filter)
    //   chain order   — in WHAT ORDER they are tried (this task's ranking)
    // A Set cannot carry the second, which is exactly why task classification
    // used to change nothing observable.
    let tierProviders
    let routingContext
    if (this.routing) {
      try {
        // Reuse the pre-injection `task` from above (P3 single-count).
        // P2 fix: tierPolicy is a REAL consumer now. Forced-tier presets
        // (reasoning-first/longctx-first/vision-first) override the primary
        // task kind so selectTiers picks that position bucket first.
        const forced = this.routingPolicy?.tierPolicy
        const effectiveTask = forced && forced !== 'auto'
          ? { kind: forced, secondary: [task.kind, ...(task.secondary ?? [])].filter(k => k !== forced) }
          : task
        const positions = new Map()
        for (const route of this.routes) {
          const provider = route && typeof route.provider === 'string' ? route.provider : ''
          if (!provider || provider === 'smart') continue
          const tags = new Set()
          for (const m of Array.isArray(route.models) ? route.models : []) {
            const id = typeof m === 'string' ? m : m?.id
            if (!id) continue
            const info = m && typeof m === 'object' ? m : { id }
            // Real Host records carry {reasoning:{efforts}, context:{contextWindow},
            // inputModalities}; derivePosition reads the older flat shape. Project
            // first, exactly like the read-only position table, so task ranking and
            // the settings view agree on a model's capabilities.
            const projected = projectModelForPosition(info)
            const pos = derivePosition(projected, this.routingPolicy?.positionOverrides?.[`${provider}/${id}`]
              ?? this.routingPolicy?.positionOverrides?.[id])
            for (const tag of pos.tags) tags.add(tag)
          }
          if (tags.size) positions.set(provider, { tags: [...tags], source: 'auto' })
        }
        // Candidate routes for the selected tiers: use discovered routes when
        // available, else the providers already present in the chain.
        const knownRoutes = this.routes.length
          ? this.routes.filter(r => r && r.provider && r.provider !== 'smart').map(r => r.provider)
          : [...new Set((this.chains.smart ?? []).map(h => h.provider))]
        routingContext = { effectiveTask, positions, knownRoutes }

        // ORDER the chain this request will actually walk. rankRoutesForTask is
        // total and stable: every hop stays, so the "no tier matched -> relax to
        // all routes" semantics is untouched; only the attempt order moves.
        //
        // REGRESSION GUARD: the ranking is adopted ONLY when it actually
        // changes the order. A general task (or a task no hop matches) ranks
        // back to the input order, so `chain` is left byte-for-byte as
        // #effectiveChain returned it — the legacy path.
        const hopRanks = new Map()
        for (const [index, provider] of rankRoutesForTask(
          effectiveTask,
          positions,
          chain.map(hop => hop.provider),
          { tierLimit: this.routing.tierLimit },
        ).entries()) {
          if (!hopRanks.has(provider)) hopRanks.set(provider, index)
        }
        const reordered = chain
          .map((hop, index) => ({ hop, index, rank: hopRanks.get(hop.provider) ?? hopRanks.size }))
          .sort((a, b) => a.rank - b.rank || a.index - b.index)
          .map(entry => entry.hop)
        const changed = reordered.length === chain.length
          && reordered.every((hop, index) => hop === chain[index])
        if (!changed) {
          chain = reordered
          this.logger.debug?.(
            'smart: task "%s" reordered the chain head to %s/%s',
            effectiveTask.kind, chain[0].provider, chain[0].model,
          )
        }
      } catch (error) {
        this.logger.warn('smart: tier selection failed, staying legacy for this request: %o', error)
        tierProviders = undefined
        routingContext = undefined
      }
    }

    const support = supportedEfforts(this.routes, chain)
    // §4.3.6 / §7 + native effort control: precedence is
    //   legacy combined-id suffix > the Session's reasoningEffort (written by
    //   the native composer Effort row) > schema.defaultEffort > auto.
    // resolveEffort keeps manual override + the auto bias/task dynamic path;
    // it never clamps or fabricates an effort. This is the FIRST hop's real
    // capability: later hops receive whatever effort was resolved here.
    const requestedEffort = parsed.effort ?? options?.reasoningEffort
      ?? this.defaultEffort ?? DEFAULT_EFFORT
    const isAuto = requestedEffort === AUTO_EFFORT_ID
    // `auto` is a UI-only preference, never a wire value. Resolve it to a
    // concrete supported level; manual levels keep resolveEffort's exact
    // legacy mapEffort/hard-error/degrade-to-off behavior below.
    const effort = isAuto
      ? resolveAutoEffort({ tier: parsed.tier, task, supported: support })
      : resolveEffort({ tier: parsed.tier, effort: requestedEffort, task, supported: support })
    let effectiveOptions = options
    if (isAuto) {
      // The host materializes catalog.defaultEffort='auto' into the Session's
      // options, so `options` may already carry reasoningEffort:'auto'. Never
      // forward that literal: inject only a concrete resolved value, otherwise
      // DROP the inherited key so an incapable free hop (e.g. hy4flash-free,
      // off-only) receives no reasoning parameters at all. Copy first — the
      // caller's options object is not ours to mutate.
      if (effort !== undefined) {
        effectiveOptions = { ...options, reasoningEffort: effort }
      } else {
        effectiveOptions = { ...options }
        delete effectiveOptions.reasoningEffort
      }
    } else if (effort !== undefined) {
      effectiveOptions = { ...options, reasoningEffort: effort }
    } else if (parsed.effort !== undefined && MANUAL_EFFORT_IDS.includes(parsed.effort)) {
      // Legacy combined id (<tier>/<effort>): preserve the honest hard error
      // contract — a caller that named an unsupported effort explicitly gets
      // told, never silently downgraded. Native selections take the branch
      // below instead so "visible" never means "one click and it breaks".
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            code: 'UNSUPPORTED_REASONING_EFFORT',
            message: `smart: reasoning effort "${requestedEffort}" not supported by chain "${outerModel}"`,
          },
        },
      }
      return
    } else if (MANUAL_EFFORT_IDS.includes(requestedEffort)) {
      // Native control: a manual level the first hop cannot support degrades
      // to `off` — auto already includes off and every chain accepts it (no
      // reasoning params). This is a REAL selected strength, not an omission:
      // the effort is still explicitly injected, just at its weakest legal
      // value. High levels are never faked onto an incapable chain.
      effectiveOptions = { ...options, reasoningEffort: 'off' }
    }
    // Any other unknown effort is passed through untouched (legacy behavior).
    // Auto with no supported value is handled above by deleting the key, not
    // by leaving the inherited 'auto' in place.

    // Layer-1 FILTER (the ordering half already ran above, before effort
    // resolution). A Set answers only "which providers may serve this
    // request"; the attempt order comes from the ranked `chain`.
    if (routingContext) {
      try {
        const { effectiveTask, positions, knownRoutes } = routingContext
        const tiers = selectTiers(effectiveTask, positions, knownRoutes, {
          tierLimit: this.routing.tierLimit,
          warn: message => this.logger.warn(message),
        })
        const selected = new Set(tiers.flatMap(t => t.routes))
        if (selected.size) tierProviders = selected
      } catch (error) {
        this.logger.warn('smart: tier selection failed, staying legacy for this request: %o', error)
        tierProviders = undefined
      }
    }
    // L3 (task-95) §8/§9: when health is opted in, filter non-candidate routes
    // (virtual copies and DEPRECATED entries) BEFORE the pool plans attempts.
    // No health config => this block is skipped => byte-for-byte legacy chain.
    if (this.health && chain.length > 0) {
      chain = chain.filter(hop => {
        if (this.virtualProviders?.has(hop.provider) === true) return false
        return availabilityIsCandidate(this.availabilityRegistry, {
          provider: hop.provider,
          modelId: hop.model,
          isVirtual: false,
        })
      })
    }
    if (chain.length === 0) {
      // Either nothing is configured (derivation already ran in #effectiveChain
      // and had nothing to offer: no discovered routes), or health condemned
      // every hop the user DID configure. Both are reported honestly — a chain
      // the user configured and health filtered is never silently replaced.
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: { code: 'UNKNOWN_MODEL', message: `smart: no chain for model "${options.model}"` },
        },
      }
      return
    }

    const now = Date.now()
    // Model selection (chain) first, then per-model healthy account selection.
    // P2 fix: when routing is active, feed routingPolicy.weights into the
    // second layer so the 8 presets actually change account ordering.
    let routingRanking
    if (this.ranking?.enabled) {
      routingRanking = { ...this.ranking, taskKind: task?.kind }
      if (this.routing && this.routingPolicy?.weights) {
        routingRanking = {
          ...routingRanking, enabled: true, strategy: 'custom',
          // The two layers share `strategy` but not its vocabulary: the account
          // layer reads the resolved routing weights under `custom`, while the
          // 12-dim hop layer only knows the ranking presets. Without this the
          // hop layer sees no `custom` preset and silently falls back to
          // balanced, so cost-first stops meaning cost-first.
          hopStrategy: this.ranking?.strategy,
          weights: this.routingPolicy.weights,
        }
      }
    }
    let attempts = this.accountPool.plan(chain, now, tierProviders, routingRanking)
    attempts = this.#applyAffinity(attempts, options.sessionId, now, routingRanking)
    // Half-open permit starvation: one recovering account spends its only
    // permit on a long in-flight probe, so the default plan() skips it and a
    // concurrent request would fail in milliseconds with no upstream call.
    // With health on, retry opt-in so that account can serve this request too
    // (the failed reserve consumed nothing). No health -> no extra planning.
    if (attempts.length === 0 && this.accountHealth) {
      const retried = this.accountPool.plan(chain, now, tierProviders, routingRanking, {
        allowHalfOpenWhenPermitsSpent: true,
      })
      if (retried.length > 0) attempts = retried
    }

    let lastFailure
    let lastFailureCode = null
    // Loop guard + per-request attempted pairs. Declared BEFORE the zero-attempt
    // gate below: a chain with no dispatchable account can still reach the
    // discovered routes, and that round must reuse this same guard.
    const attempted = new Set()
    /**
     * REQUEST-SCOPED credential / dead-target skip gate (failure policies 1+3).
     *
     * After an ACCOUNT-layer failure (QUOTA/AUTH/RATE_LIMIT — taxonomy
     * `CREDENTIAL_KINDS`) every other hop that resolves to the SAME account is
     * guaranteed to fail the same way inside this request, so it is skipped
     * instead of really attempted. After a NON-RETRYABLE failure (taxonomy
     * `retryable === false`: AUTH / OFFLINE / RENAMED / INVALID_CREDENTIAL) the
     * same (provider, model) target is never re-planned in this request's
     * fallback round either.
     *
     * Two entries per account, so the same real credential is matched under
     * both spellings (see account-pool.accountIdentityKeys):
     *   account:<id> / credential:<provider>::<ref>
     *
     * COMPATIBILITY CONTRACT (health off = legacy byte-for-byte): this gate is
     * NOT part of the cooling/health write path — it never writes `cooldowns`,
     * never touches L1/L2, and never changes any existing cooldown duration.
     * Skipping an attempt that the ledger already proves would fail is allowed
     * on both paths (it is a scheduling decision, not evidence); what it must
     * never do is alter how a REAL attempt is recorded. When health is enabled
     * with `healthSingleCooldown`, L2's COOLING state re-plans the remaining
     * hops on its own every iteration; the skip set is still computed so both
     * paths behave identically, and the skip is decided at dispatch time (the
     * per-hop check below reads the CURRENT set), never frozen at plan time.
     *
     * Purely request-scoped: the set dies with this stream() call. Cross-request
     * memory stays exactly where it was (the cooldown map / L2 registry), so
     * nothing here can turn into a permanent ban.
     * @type {Map<string, string>} identity key -> the failure code that armed it
     */
    const skippedAccounts = new Map()
    /** Provider/model targets that failed a NON-retryable verdict this request. */
    const deadTargets = new Map()
    /**
     * Honest accounting of hops the policy skipped: each entry is
     * {provider, model, reason, failureCode, hopIndex}. They are NOT attempts —
     * they never reach the meter, the health layers or the cooldown map — so the
     * ledger's attempt count stays a true count of upstream calls.
     */
    const skippedHops = []
    let fallbackTried = false
    // Repeated-failure early stop, FALLBACK ROUNDS ONLY (configured-chain
    // semantics stay untouched). Keyed by failure signature (code + message)
    // -> distinct providers: the same signature on 4 different providers is the
    // request-level signature, so continuing to spend the user's wait on the
    // remaining ~300 routes cannot help. The last failure is kept as the final
    // error.
    let inFallback = false
    // Wall-clock budget state: the clock starts at the FIRST fallback attempt
    // (never during the configured chain) and the counter feeds the warn line.
    let fallbackStartedAt = 0
    let fallbackDispatches = 0
    const fallbackFailureProviders = new Map()
    /**
     * TRUE when THIS failure's decision-table layer is 'request'. Every row in
     * FAILURE_MATRIX.REQUEST (INVALID_REQUEST / UNSUPPORTED_REASONING_EFFORT /
     * 422 / …) marks repeatStop:true: the REQUEST shape itself is broken, so a
     * different provider cannot fix it and four identical verdicts must stop
     * the round. QUOTA/RATE_LIMIT/AUTH/… are account-layer — the next provider's
     * free route may still serve the same request — and never qualify. The
     * message classifier is kept as a fallback for a coarse code carrying a
     * request-shape fingerprint. EMPTY_RESPONSE 例外：只是流未正常结束、无可用
     * 证据，跨 provider 行为可能不同，不早停。Pure classification; never throws.
     */
    const isRequestShapeFailure = (code, sanitizedMessage) => {
      try {
        // EMPTY_RESPONSE 表示流未收到 finish 就结束、没有可用证据；不同 provider
        // 表现可能不同，不能当作请求形状错误来早停（尽管矩阵里 layer 为 request）。
        if (String(code).toUpperCase() === 'EMPTY_RESPONSE') return false
        if (failureStrategy(code).layer === 'request') return true
        const verdict = classifyFailure({
          code: typeof code === 'string' && code ? code : undefined,
          message: typeof sanitizedMessage === 'string' ? sanitizedMessage : undefined,
        }, {})
        return verdict.kind === 'SESSION_HEADER' || verdict.kind === 'PARAM_COMPAT'
      } catch { return false }
    }
    /**
     * TRUE when THIS failure is request-level: the same signature already hit
     * >= 3 DISTINCT providers in this request, so this attempt would become the
     * 4th (= the early-stop threshold). The first three attempts cannot be
     * classified yet and still write bounded health/cooldown evidence; from the
     * 4th on those writes are skipped so a 422 storm cannot cool hundreds of
     * healthy routes. The signature table itself is still updated by
     * noteFallbackFailure(), so the early stop fires exactly as before.
     *
     * Only taxonomy layer 'request' kinds (SESSION_HEADER / PARAM_COMPAT)
     * qualify: these failures mean the REQUEST SHAPE itself is broken across
     * every provider. Account-layer kinds (QUOTA/RATE_LIMIT/AUTH/…) never
     * qualify, because provider B being out of QUOTA says nothing about
     * provider C's free route.
     */
    const isRequestLevelFailure = (code, sanitizedMessage, provider) => {
      if (!inFallback) return false
      if (!isRequestShapeFailure(code, sanitizedMessage)) return false
      const providers = fallbackFailureProviders.get(failureSignature(code, sanitizedMessage))
      if (!providers) return false
      const wouldReach = providers.has(provider) ? providers.size : providers.size + 1
      return wouldReach >= FALLBACK_REPEAT_PROVIDERS
    }
    const noteFallbackFailure = (code, sanitizedMessage, provider) => {
      const normalizedCode = typeof code === 'string' && code ? code : 'UNKNOWN'
      // Only request-shape (layer 'request') failures accumulate toward the
      // early-stop threshold. QUOTA/RATE_LIMIT/AUTH/… are account-scoped — the
      // next provider may still have a healthy free route — so we still count
      // the attempt (it was real, not a skip) but never break the round on them.
      if (!isRequestShapeFailure(code, sanitizedMessage)) return false
      // ONE signature shared with dropRequestLevelFailures()/the ledger bound
      // (300 chars + '…[truncated]'), so "early stop fired" and "ledger rows
      // dropped" cannot diverge on long messages any more.
      const signature = failureSignature(code, sanitizedMessage)
      let providers = fallbackFailureProviders.get(signature)
      if (!providers) {
        providers = new Set()
        fallbackFailureProviders.set(signature, providers)
      }
      providers.add(provider)
      if (providers.size < FALLBACK_REPEAT_PROVIDERS) return false
      this.logger.warn?.(
        'smart: fallback stopped early: %s repeated on %d distinct providers; keeping the last failure',
        normalizedCode, providers.size,
      )
      return true
    }

    if (attempts.length === 0) {
      const failure = {
        code: 'RATE_LIMIT',
        message: 'smart: every account in the chain is cooling down',
      }
      // Zero attempts is not always a cooldown: tier filtering and health-gate
      // states can also empty the list. When the real cause is a HALF_OPEN
      // account whose recovery permit is already in flight, say so honestly.
      let probeInFlight = false
      if (this.accountHealth) {
        // Mirror plan()'s layer-1 filter so a hop excluded by the tier gate
        // cannot falsely report a blocking probe.
        const probeProviders = tierProviders !== undefined ? tierProviders : this.accountPool.allowedProviders
        const probeAllowed = probeProviders instanceof Set ? probeProviders
          : (Array.isArray(probeProviders) ? new Set(probeProviders) : undefined)
        probeInFlight = chain.some(hop => {
          if (probeAllowed && !probeAllowed.has(hop.provider)) return false
          return this.accountPool.accountsFor(hop.model).some(account =>
            healthStateOf(this.accountHealth, account.id, now) === ACCOUNT_STATES.HALF_OPEN
            && (healthGetRecord(this.accountHealth, account.id)?.halfOpenPermits ?? 0) <= 0)
        })
        if (probeInFlight) {
          failure.message = `smart: account recovery probe already in flight (${outerModel})`
        }
      }
      if (!probeInFlight) {
        // Keep the most relevant cooldown reason ONLY while it is still live —
        // a stale cooldown whose `until` elapsed is not why planning failed.
        const firstHop = chain[0]
        const firstAccount = this.accountPool.accountsFor(firstHop.model)[0]
        if (firstAccount) {
          const cool = this.cooldowns.get(firstAccount.id)
          if (cool && cool.until > now) {
            failure.message = `smart: all accounts cooling down (${cool.reason})`
          }
        }
      }
      // Zero dispatchable account means the configured chain is unusable RIGHT
      // NOW (account cooldown restarted, or the routing tier filter excluded
      // every hop) — not that every known route is dead. `this.routes` still
      // holds live discovered hops, so spend the one last-resort round before
      // reporting an error. Nothing has been attempted yet, so `attempted` is
      // empty and the fallback may cover any discovered pair; the throwaway
      // pool's own cooldown filter still skips accounts that are cooling.
      const zeroAttemptFallback = this.#planFallbackAttempts(attempted, now,
        { deadTargets })
      if (zeroAttemptFallback.attempts.length === 0) {
        yield { type: 'finish', reason: { kind: 'error', failure } }
        return
      }
      this.logger.warn?.(
        'smart: configured chain has no dispatchable account, falling back to %d of %d discovered hop(s) (cap %d)',
        zeroAttemptFallback.attempts.length, zeroAttemptFallback.total, zeroAttemptFallback.cap,
      )
      attempts = this.#applyAffinity(zeroAttemptFallback.attempts,
        options.sessionId, now, routingRanking)
      fallbackTried = true
      inFallback = true
      fallbackStartedAt = Date.now()
    }

    // One configured-chain walk, plus AT MOST one last-resort round over the
    // live discovered routes (`this.routes`) when every configured hop failed.
    // `fallbackTried` is the loop guard: fallback attempts run through this
    // same body (cost / health / cooldown recording included), then fall
    // through to the final error instead of entering another fallback round.
    // v2.24: per-request attempt counter for the ledger (resets with the stream).
    let attemptIndex = 0
    // plan() reserves a HALF_OPEN permit before this loop decides what actually
    // runs. Track every planned attempt so reservations left over when the
    // request ends early (success on an earlier hop, cancellation, a consumer
    // that stops reading) are handed back instead of starving the account.
    // Registered WHOLE, not as the loop visits them: plan() reserves before
    // this loop decides what runs, so an early return would otherwise leave a
    // later attempt's reservation consumed forever (the account sits HALF_OPEN
    // with zero permits until a restart).
    const plannedAttempts = [...attempts]
    const handledAttempts = new Set()
    try {
    fallbackLoop: while (true) {
      for (const attempt of attempts) {
        const { hopIndex, hop, account, halfOpenReserved } = attempt
        // Request-scoped failure policy gate (E0A2 gap 1 + gap 3). Decided at
        // DISPATCH time against the CURRENT skip sets, never frozen at plan
        // time: a hop planned before hop A's account-level failure still sees
        // the fresh verdict when its turn comes. A skipped hop is recorded
        // honestly as skipped (never as an attempt: no meter row, no health or
        // cooldown write, no attemptIndex bump) and the per-request HALF_OPEN
        // permit it may have reserved is handed straight back, so the
        // recovery-probe accounting is untouched.
        const skipVerdict = requestSkipVerdict(hop, account, skippedAccounts, deadTargets)
        if (skipVerdict) {
          this.#releaseReservedPermit(account, halfOpenReserved)
          handledAttempts.add(attempt)
          skippedHops.push({
            hopIndex,
            provider: hop.provider,
            model: hop.model,
            reason: skipVerdict.reason,
            failureCode: skipVerdict.failureCode,
          })
          this.logger.debug?.(
            'smart: skipped hop %d (%s/%s): %s (%s)',
            hopIndex, hop.provider, hop.model, skipVerdict.reason, skipVerdict.failureCode,
          )
          continue
        }
        handledAttempts.add(attempt)
        attemptIndex += 1
        // Wall-clock budget: checked BEFORE dispatching the next fallback
        // attempt. cap / early stop / budget are independent limits; whichever
        // fires first ends the round, and the last failure is kept as the final
        // error. The remaining budget also caps THIS attempt's deadline (see
        // timeoutMs below), so the worst-case wait is ≈ the budget — the budget
        // itself never aborts an in-flight attempt.
        let budgetLeftMs
        if (inFallback) {
          const budgetMs = this.#fallbackBudget()
          if (fallbackStartedAt > 0) budgetLeftMs = budgetMs - (Date.now() - fallbackStartedAt)
          // <=1ms left is treated as exhausted: a 1ms attempt cannot help, and
          // it also absorbs Date.now() rounding right after a budget-capped
          // attempt ended exactly at the deadline.
          if (budgetLeftMs !== undefined && budgetLeftMs <= 1) {
            // Never dispatched: give the recovery permit straight back.
            this.#releaseReservedPermit(account, halfOpenReserved)
            this.logger.warn?.(
              'smart: fallback budget exhausted (%dms after %d attempt(s)); stopping the last-resort round and keeping the last failure',
              budgetMs, fallbackDispatches,
            )
            break fallbackLoop
          }
          fallbackDispatches += 1
        }
        // A provider/model pair is attempted at most once per request; the
        // fallback round excludes everything already tried.
        attempted.add(`${hop.provider}/${hop.model}`)
        let emitted = false
        // Whether a terminal `finish` chunk arrived. The post-loop block below
        // is reached both after a finish/error `break` and after a stream that
        // truly ended without finish; only the latter is EMPTY_RESPONSE.
        let sawFinish = false
        let usage
        // P0-1: per-attempt deadline. Declarations live outside try/catch so
        // the catch body sees them even when runtime.stream() throws sync.
        // The caller's own signal (if any) is combined into this controller,
        // preserving user cancellation semantics.
        const configuredTimeoutMs = this.#timeoutFor(options, task)
        // Fallback rounds only: the per-attempt deadline is capped by the
        // remaining wall-clock budget, so the LAST attempt cannot run a full
        // timeout past the budget. The configured chain keeps its full timeout.
        // `budgetTruncated` compares against the CONFIGURED timeout: a timeout
        // caused by our own budget deadline is NOT route evidence and must not
        // poison cooldown/health/outcome (see the failure branches below).
        const budgetTruncated = inFallback && Number.isFinite(budgetLeftMs)
          && budgetLeftMs < configuredTimeoutMs
        const timeoutMs = budgetTruncated
          ? Math.max(1, budgetLeftMs)
          : configuredTimeoutMs
        const callerSignal = effectiveOptions?.signal
        const controller = new AbortController()
        let timedOut = false
        let callerAborted = false
        let timeoutTimer
        const onCallerAbort = () => {
          callerAborted = true
          controller.abort(callerSignal?.reason)
        }
        if (callerSignal?.aborted) onCallerAbort()
        else if (callerSignal) callerSignal.addEventListener('abort', onCallerAbort, { once: true })
        if (!controller.signal.aborted) {
          timeoutTimer = setTimeout(() => {
            timedOut = true
            controller.abort(new Error(`smart: attempt timed out after ${timeoutMs}ms`))
          }, timeoutMs)
        }
        // P2 (task-1) latency timeline for THIS attempt. Pure Date.now()
        // reads: no I/O, no awaits, nothing that could block or reorder the
        // stream. firstTokenAt is stamped on the first CONTENT chunk below —
        // the same point where `emitted` flips, so the establishment boundary
        // semantics are untouched (fallback-before-first-chunk stays as-is).
        // Kept OUTSIDE try: catch() needs these bindings when runtime.stream()
        // throws synchronously (try/catch have separate lexical scopes).
        let startedAt = Date.now()
        let firstTokenAt
        // A reserved HALF_OPEN permit is settled exactly ONCE per attempt:
        // handed back when the attempt produced no verdict (the finally below is
        // the catch-all for every early exit), kept when a real verdict moved
        // the account out of HALF_OPEN. Releasing twice would over-restore a
        // registry configured with more than one permit.
        let permitSettled = false
        const settlePermit = release => {
          if (permitSettled) return
          permitSettled = true
          if (release) this.#releaseReservedPermit(account, halfOpenReserved)
        }
        try {
          // [P0-3] Announce the attempt BEFORE calling it, with accountId.
          this.#recordHop(options.sessionId, hopIndex, hop, lastFailureCode, account.id)
          this.accountPool.noteAttempt(account.id)

          // Cross-adapter thinking replay: DSH strips `source.replayState` from
          // assistant messages owned by another adapter (here the virtual `smart`
          // route), but the DeepSeek serializer still emits the reasoning block
          // as an unsigned `thinking` block. The upstream then rejects the whole
          // request with "content[].thinking must be passed back". Project the
          // history for THIS hop so reasoning the hop cannot replay is removed
          // before the runtime's forAdapter() sees it — the same stale-thinking
          // protection pi-ai applies to itself. Same-provider history is left
          // byte-identical, so legitimate replay is untouched.
          const projectedMessages = effectiveOptions.messages === undefined
            ? undefined : projectHistoryForHop(effectiveOptions.messages, hop)
          const inner = this.runtime.stream({
            ...effectiveOptions,
            ...(projectedMessages === undefined ? {} : { messages: projectedMessages }),
            signal: controller.signal,
            provider: hop.provider,
            model: hop.model,
          })

          for await (const chunk of inner) {
            if (chunk?.type === 'usage') usage = chunk.usage

            if (chunk?.type === 'finish') {
              sawFinish = true
              const kind = chunk.reason?.kind
              if (kind === 'stop' || kind === 'tool-calls' || kind === 'max-tokens') {
                if (timeoutTimer) clearTimeout(timeoutTimer)
                const latency = { startedAt, firstTokenAt, finishedAt: Date.now() }
                this.#recordCost(options, hopIndex, hop, usage, null, account.id, null, latency, requestId, false, { attemptIndex, task })
                // Outcome time, not request start: a long request would
                // otherwise stamp cooldowns/health in the past.
                this.#noteAttemptOutcome(hop, account, null, usage)
                settlePermit(false)
                this.#noteAffinity(options.sessionId, hop, latency.finishedAt)
                // P1 (task-9): real successful call -> measured speed evidence.
                this.#recordSpeedEvidence(account, usage, latency)
                this.cooldowns.delete(account.id)
                yield chunk
                return
              }
              // error / aborted (or an unknown future kind): treat as failure.
              const failure = normalizeFailure(chunk.reason?.failure)
              // P0-1: our own deadline is SERVER_JITTER, not user cancellation.
              // A host adapter can report the abort as finish{kind:'aborted'}
              // instead of throwing, so `kind === 'aborted'` alone is NOT proof
              // of user cancellation — reuse this flag in the branch below.
              const ourTimeout = !emitted && timedOut && !callerAborted
              if (ourTimeout) {
                failure.code = 'SERVER'
                failure.message = `smart: attempt timed out after ${timeoutMs}ms${budgetTruncated ? ' (fallback budget)' : ''}`
              }
              if (!ourTimeout && (failure.code === 'ABORTED' || kind === 'aborted')) {
                // Never fall back on user cancellation.
                this.#recordCost(options, hopIndex, hop, usage, failure.code, account.id, sanitizeFailureMessage(failure.message), { startedAt, firstTokenAt, finishedAt: Date.now() }, requestId, false, { attemptIndex, task })
                // A cancellation is not evidence: hand back ONLY the permit this
                // attempt actually reserved (P0 permit leak). An opt-in fallback
                // admitted with a spent permit owns none — releasing it would
                // re-arm the account while the original probe is still running.
                settlePermit(true)
                yield chunk
                return
              }
              if (emitted) {
                // Content already left the process; the response cannot be rewound.
                this.#recordCost(options, hopIndex, hop, usage, failure.code, account.id, sanitizeFailureMessage(failure.message), { startedAt, firstTokenAt, finishedAt: Date.now() }, requestId, false, { attemptIndex, task })
                // Same permit rule as the catch path: a reserved permit with no
                // verdict handed back must not stay consumed.
                settlePermit(true)
                yield chunk
                return
              }
              lastFailure = ourTimeout ? failure : (chunk.reason?.failure ?? failure)
              lastFailureCode = failure.code
              // Only OUR OWN budget-capped deadline is marked; a real upstream
              // error that happened while the deadline was capped is evidence
              // and keeps the normal path.
              const truncatedTimeout = ourTimeout && budgetTruncated
              const sanitized = sanitizeFailureMessage(failure.message)
              // Request-level failures must not poison the health layers: the
              // first 3 providers are still recorded (bounded), the 4th+ are not.
              const requestLevelFailure = !truncatedTimeout
                && isRequestLevelFailure(failure.code, sanitized, hop.provider)
              const routeKey = { provider: hop.provider, modelId: hop.model }
              const legacyCooldown = (!truncatedTimeout && !requestLevelFailure
                && (SWITCHABLE_CODES.has(failure.code) || !emitted))
                ? this.#cooldownUntil(failure, routeKey) : 0
              let ledgerCooldown = legacyCooldown
              if (!truncatedTimeout && !requestLevelFailure) {
                // Before the ledger write: in E2A mode L2 owns the duration, and
                // the row must describe the cooldown that was actually written.
                const record = this.#noteAttemptOutcome(hop, account, failure, usage, Date.now(), halfOpenReserved)
                settlePermit(false)
                if (this.healthSingleCooldown && Number.isFinite(record?.until)) ledgerCooldown = record.until
              }
              this.#recordCost(options, hopIndex, hop, usage, failure.code, account.id, sanitized,
                { startedAt, firstTokenAt, finishedAt: Date.now() }, requestId, truncatedTimeout,
                {
                  attemptIndex,
                  task,
                  cooldownUntilMs: ledgerCooldown,
                  retryAfterMs: ledgerCooldown > 0 ? ledgerCooldown - Date.now() : undefined,
                })
              if (truncatedTimeout) {
                // Our own budget deadline is not route evidence: no cooldown, no
                // health write, no repeated-failure signature. Hand back only a
                // recovery permit this attempt actually reserved.
                settlePermit(true)
              } else {
                if (!requestLevelFailure) {
                  if (SWITCHABLE_CODES.has(failure.code) || !emitted) {
                    this.#setCooldown(account, failure, routeKey, legacyCooldown)
                  }
                  // Arm the request-scoped skip sets from the SAME classification
                  // the health layers just received (gaps 1+3). Pure bookkeeping:
                  // no cooldown, no L1/L2 write, nothing observable beyond which
                  // planned hops get skipped later in THIS request.
                  this.#armSkipSets(hop, account, failure, skippedAccounts, deadTargets)
                }
                // Fallback rounds only: the same signature on 4 distinct
                // providers means the round cannot recover; keep lastFailure
                // and stop.
                if (inFallback
                  && noteFallbackFailure(failure.code, sanitized, hop.provider)) break fallbackLoop
              }
              break
            }

            if (CONTENT_CHUNK_TYPES.has(chunk?.type)) {
              if (!emitted) {
                firstTokenAt = Date.now()
                // Establishment boundary (roadmap :42): once content has left
                // the process it cannot be rewound, so the timeout is disarmed
                // and must never abort this stream again.
                if (timeoutTimer) { clearTimeout(timeoutTimer); timeoutTimer = undefined }
              }
              emitted = true
            }
            yield chunk
          }
          // A stream that ends without a terminal finish is treated as an
          // establishment failure only when nothing was emitted.
          if (emitted) return
          if (!sawFinish) {
            if (!lastFailure) {
              lastFailure = { code: 'EMPTY_RESPONSE', message: EMPTY_RESPONSE_MESSAGE }
              lastFailureCode = 'EMPTY_RESPONSE'
            }
            // EVERY empty hop is fallback evidence: lastFailure is set once and
            // never cleared, so keeping this inside `if (!lastFailure)` capped
            // the evidence at one provider per request and the early stop could
            // never fire. Assignment stays inside the guard (original error
            // semantics).
            if (inFallback
              && noteFallbackFailure('EMPTY_RESPONSE', EMPTY_RESPONSE_MESSAGE, hop.provider)) break fallbackLoop
          }
        } catch (error) {
          // P0-1: our deadline aborted the stream -> SERVER_JITTER, never
          // ABORTED (which would skip cooldown and the fallback round).
          const failure = normalizeFailure(error)
          if (timedOut && !callerAborted && !emitted) {
            failure.code = 'SERVER'
            failure.message = `smart: attempt timed out after ${timeoutMs}ms${budgetTruncated ? ' (fallback budget)' : ''}`
            lastFailure = failure
          } else {
            // The wire contract is the normalized {code, message} object, the
            // same one the finish path stores - never a raw Error or string.
            lastFailure = failure
          }
          if (emitted) {
            // The attempt really spent tokens: mirror the finish path and write
            // its ledger row before rethrowing, or stats and evidence lose it.
            this.#recordCost(options, hopIndex, hop, usage, failure.code, account.id,
              sanitizeFailureMessage(failure.message),
              { startedAt, firstTokenAt, finishedAt: Date.now() }, requestId, false,
              { attemptIndex, task })
            settlePermit(true)
            throw error
          }
          lastFailureCode = failure.code
          // Same marker rule as the finish/error branch: only a timeout caused
          // by our own budget deadline is flagged and kept out of the evidence.
          const truncatedTimeout = timedOut && !callerAborted && !emitted && budgetTruncated
          const sanitized = sanitizeFailureMessage(failure.message)
          const requestLevelFailure = !truncatedTimeout
            && isRequestLevelFailure(failure.code, sanitized, hop.provider)
          const routeKey = { provider: hop.provider, modelId: hop.model }
          const legacyCooldown = (!truncatedTimeout && !requestLevelFailure)
            ? this.#cooldownUntil(failure, routeKey) : 0
          let ledgerCooldown = legacyCooldown
          if (!truncatedTimeout && !requestLevelFailure) {
            // Same rule as the finish branch: L2 writes first in E2A mode so the
            // ledger can record the cooldown that was actually applied.
            const record = this.#noteAttemptOutcome(hop, account, failure, usage, Date.now(), halfOpenReserved)
            settlePermit(false)
            if (this.healthSingleCooldown && Number.isFinite(record?.until)) ledgerCooldown = record.until
          }
          this.#recordCost(options, hopIndex, hop, usage, failure.code, account.id, sanitized,
            { startedAt, firstTokenAt, finishedAt: Date.now() }, requestId, truncatedTimeout,
            {
              attemptIndex,
              task,
              cooldownUntilMs: ledgerCooldown,
              retryAfterMs: ledgerCooldown > 0 ? ledgerCooldown - Date.now() : undefined,
            })
          if (truncatedTimeout) {
            settlePermit(true)
          } else {
            if (!requestLevelFailure) {
              this.#setCooldown(account, failure, routeKey, legacyCooldown)
              // Same request-scoped skip arming as the finish/error branch.
              this.#armSkipSets(hop, account, failure, skippedAccounts, deadTargets)
            }
            // Same early-stop rule as the finish/error branch above. An ABORTED
            // throw is user cancellation, not route evidence, so it never counts.
            if (inFallback && failure.code !== 'ABORTED'
              && noteFallbackFailure(failure.code, sanitized, hop.provider)) break fallbackLoop
          }
        } finally {
          // P0-1: every exit path (success, fallback, cancellation, throw, or
          // consumer breaking iteration at a yield) must release the deadline
          // timer and the caller-signal listener — no stray abort, no leak.
          if (timeoutTimer) clearTimeout(timeoutTimer)
          if (callerSignal) callerSignal.removeEventListener('abort', onCallerAbort)
          // Catch-all: every exit that produced no verdict (request-level
          // failure, empty response, consumer stopped at a yield) hands the
          // reservation back instead of starving the account.
          settlePermit(true)
        }
      }

      if (fallbackTried) break
      fallbackTried = true
      // Configured chain exhausted: one bounded round over the routes the
      // runtime has already discovered. Empty routes = legacy behavior (no
      // extra work, identical final error).
      const fallbackRound = this.#planFallbackAttempts(attempted, now,
        { deadTargets })
      if (fallbackRound.attempts.length === 0) break
      this.logger.warn?.(
        'smart: configured chain exhausted, falling back to %d of %d discovered hop(s) (cap %d)',
        fallbackRound.attempts.length, fallbackRound.total, fallbackRound.cap,
      )
      attempts = this.#applyAffinity(fallbackRound.attempts,
        options.sessionId, now, routingRanking)
      // Same whole-array registration as the configured chain above.
      plannedAttempts.push(...attempts)
      inFallback = true
      fallbackStartedAt = Date.now()
    }
    } finally {
      for (const attempt of plannedAttempts) {
        if (handledAttempts.has(attempt)) continue
        this.#releaseReservedPermit(attempt.account, attempt.halfOpenReserved)
      }
    }

    yield {
      type: 'finish',
      reason: {
        kind: 'error',
        failure: lastFailure ?? { code: 'SERVER', message: 'smart: all hops failed' },
      },
    }
  }

  /**
   * The chain THIS request will dispatch, from config + ledger evidence.
   *
   * User config is authoritative — with exactly two narrow exceptions, both
   * justified by the ledger proving the configured hops cannot work:
   *
   *  1. EMPTY chain. `smart` is the only channel (balanced/cost/speed are just
   *     biases), so an empty chain used to be a dead end: the request failed
   *     with UNKNOWN_MODEL while ~300 live routes sat in the registry, and only
   *     a manual config edit could recover. Derive the evidence-ranked chain
   *     instead. Honest when nothing is discoverable: still [] -> the caller
   *     reports UNKNOWN_MODEL.
   *  2. EXACTLY ONE hop the ledger PROVES has never worked (0 ok, >= 3 fail).
   *     Keeping it costs one guaranteed-wasted hop on EVERY request before the
   *     brute-force fallback round runs (real ledger: 5231 attempts, 0
   *     successes on that head alone). Replaced by the derived chain only when
   *     the derivation is non-empty.
   *
   * TWO OR MORE hops are always returned verbatim: a multi-hop chain is a
   * deliberate user choice, and the evidence cannot know what the later hops
   * are there for (cost cap, capability, vendor order). Derivation is never
   * allowed to overwrite that intent.
   *
   * @param {string} outerModel tier id (smart/balanced/cost/speed/'*' key)
   * @returns {Array<{provider:string, model:string}>}
   */
  #effectiveChain(outerModel) {
    const configured = resolveChain(outerModel, this.chains)
    if (configured.length === 0) {
      const derived = this.#deriveEvidenceChain()
      if (derived.length > 0) {
        this.logger.warn?.(
          'smart: no configured chain for "%s"; derived %d evidence-ranked hop(s) from %d route(s) (head: %s/%s)',
          outerModel, derived.length, this.routes.length, derived[0].provider, derived[0].model,
        )
      }
      return derived
    }
    if (configured.length === 1 && this.#isDeadSingleHop(configured)) {
      const derived = this.#deriveEvidenceChain()
      if (derived.length > 0) {
        this.logger.warn?.(
          'smart: configured chain for "%s" is a single hop the ledger proves dead (%s/%s, 0 ok); replacing it with %d evidence-ranked hop(s) (head: %s/%s)',
          outerModel, configured[0].provider, configured[0].model, derived.length,
          derived[0].provider, derived[0].model,
        )
        return derived
      }
    }
    return configured
  }

  /**
   * Derive an evidence-ranked chain from the live routes + ledger outcomes.
   *
   * Thin adapter-side seam over the PURE `buildAutoChain` (lib/chains.js): it
   * gathers the route/ledger inputs and the adapter's own dead-route threshold,
   * so the derived chain and the fallback round cannot disagree about which
   * routes are hopeless. Ordering lives in the pure function, where it is
   * unit-testable without an Electron runtime. Going through buildAutoChain
   * (instead of raw deriveEvidenceChain) also applies the configured strategy:
   * the default cost-first posture promotes real free routes here too, not
   * only on the activation-time discovery path.
   *
   * Conclusive dead-hop exclusion (gap 2): a route whose failure history is
   * conclusive model-gone evidence (bare 404/410, `ModelDeprecated`, "not in
   * plan") is additionally evicted here, on ONE strike, regardless of the
   * fail>=3 counter — the same classifier the health demotion uses, so both
   * answers stay identical. The safety valve is inherited from
   * deriveEvidenceChain: an exclusion that would empty the derivation keeps
   * the unfiltered list instead of fabricating an empty chain.
   *
   * @returns {Array<{provider:string, model:string}>} empty when nothing is
   *          discoverable — the caller must stay honest, never fabricate hops.
   */
  #deriveEvidenceChain() {
    // Same in-process TTFT evidence the discovery-time sorter uses (index.js).
    // Without it speed-first cannot rank this request-derived chain at all.
    const speedEvidence = this.accountPool?.readSpeedEvidence?.() ?? {}
    const ttftFor = hop => speedEvidence[implicitAccountId(hop.provider, hop.model)]?.ttftMs
    const derived = buildAutoChain(this.routes, {
      outcomeEvidence: this.ranking?.outcomeEvidence,
      excludedModels: this.excludedModels,
      strategy: this.ranking?.strategy,
      isFree: hop => isFreeRoute(hop.provider, hop.model, this.availabilityRegistry, this.#freeEvidence(hop.provider, hop.model)),
      ttftFor,
      deadMinFailures: DEAD_ROUTE_MIN_FAILURES,
    })
    const live = derived.filter(hop => !this.#isConclusivelyDeadHop(hop))
    // SAFETY VALVE (same contract as the fallback round's eviction): exclusion
    // must never empty the derivation when config had nothing to offer — a
    // hopeless attempt beats reporting UNKNOWN_MODEL with live routes present.
    return live.length > 0 || derived.length === 0 ? live : derived
  }

  /**
   * TRUE when a single-hop configured chain is PROVEN DEAD by the ledger:
   * zero recorded successes and at least DEAD_ROUTE_MIN_FAILURES failures.
   * Same rule as the fallback round's eviction, shared through
   * isProvenDeadHop() so the threshold cannot drift between the two.
   *
   * Conclusive evidence (gap 2): a hop whose LAST recorded failure is a
   * conclusive model-gone fingerprint (bare 404/410 status, `ModelDeprecated`,
   * "not included in the plan") is dead on ONE strike — isProvenDeadHop's
   * fail>=3 threshold is designed for evidence that accumulates, and a 410
   * does not accumulate. Reads the same availability classifier the health
   * layers use, so "conclusive" can never mean two different things in the
   * health demotion and the chain replacement.
   *
   * @param {Array<{provider:string, model:string}>} chain exactly one hop
   * @returns {boolean}
   */
  #isDeadSingleHop(chain) {
    if (isProvenDeadHop(chain[0], this.ranking?.outcomeEvidence, {
      deadMinFailures: DEAD_ROUTE_MIN_FAILURES,
    })) return true
    return this.#isConclusivelyDeadHop(chain[0])
  }

  /**
   * TRUE when the hop is ALREADY condemned by the L1 route registry, i.e. the
   * health layer has stored HEALTH.DEPRECATED for this exact (provider, model)
   * tuple with zero recorded successes.
   *
   * WHY reuse L1 instead of building a second evidence structure: gap 2 makes
   * ONE conclusive model-gone failure (bare 404/410, `ModelDeprecated`, "not
   * in plan") demote the route immediately, and updateHealth() is the single
   * writer of that verdict. Reading it here means the chain derivation, the
   * fallback eviction and the health gate all agree by construction — there is
   * no parallel `isConclusiveModelGone` re-scan to drift out of sync, and no
   * new field on outcomeEvidence.
   *
   * Health off => no registry => always false: the legacy path keeps its exact
   * behaviour (this is an opt-in health-layer benefit, never a new rule).
   *
   * @param {{provider:string, model:string}} hop
   * @returns {boolean}
   */
  #isConclusivelyDeadHop(hop) {
    if (!this.availabilityRegistry || !hop) return false
    if (typeof hop.provider !== 'string' || typeof hop.model !== 'string') return false
    const key = availabilityRegistryKey({ provider: hop.provider, modelId: hop.model })
    if (!key) return false
    const record = this.availabilityRegistry[key]
    if (!record || record.health !== 'DEPRECATED') return false
    // A DEPRECATED route that has since succeeded is not dead (health would be
    // HEALTHY, but a hand-merged registry must not resurrect it by accident).
    return (record.samples?.success ?? 0) === 0
  }

  /**
   * Discovered fallback hops: every live route the runtime knows about, minus
   * the self route, virtual smart copies, and every provider/model already
   * attempted in this request.
   *
   * Ordering: cost-first tendency first (free / zero-price routes), then real
   * ledger outcome history, then the discovery order, and finally a
   * PROVIDER ROUND-ROBIN pass. The outcome key is a HISTORY SIGNAL, not a
   * score: any success outranks no history, and no history outranks
   * only-failures. A failure RATE alone never condemns a route — one
   * request-level rejection (a 422 context-limit request) can be stamped on
   * every route in a single request. With no evidence every rank is equal, so
   * the pre-rotation order is byte-identical to the pre-history behaviour.
   *
   * Dead-route eviction (DEAD_ROUTE_MIN_FAILURES): the only-failures group is
   * ordered by absolute failure count and routes with zero successes plus
   * enough failures are dropped from the candidate set entirely. Ordering them
   * last was not enough — the capped budget still reached them, and the ledger
   * proves every such hop fails. The safety valve keeps the last resort from
   * ever becoming zero candidates (see the filter below).
   *
   * Why the rotation: the real ledger's x-opencode-free serves dozens of models,
   * so without it the first 32 capped hops were 31 copies of that ONE provider
   * (2/14 providers covered, the 4th provider at position 43). The early stop
   * could never fire and a provider-level outage could never reach another
   * vendor. After rotation every provider's best route comes before any
   * provider's second route; group order still inherits the sorted list, so
   * free providers' best routes stay ahead of paid routes.
   *
   * @param {Set<string>} attempted `provider/model` pairs already tried
   * @returns {Array<{provider:string, model:string}>}
   */
  #discoveredFallbackHops(attempted) {
    const discovered = []
    const seen = new Set()
    for (const route of this.routes) {
      const provider = route && typeof route.provider === 'string' ? route.provider : ''
      if (!provider || provider === 'smart') continue
      if (this.virtualProviders?.has(provider) === true) continue
      for (const entry of Array.isArray(route.models) ? route.models : []) {
        const model = typeof entry === 'string' ? entry : entry?.id
        if (typeof model !== 'string' || model === '') continue
        const key = `${provider}/${model}`
        if (attempted.has(key) || seen.has(key)) continue
        seen.add(key)
        discovered.push({ provider, model })
      }
    }
    // User exclusions are a HARD boundary for the last-resort round too: an
    // excluded model must never be re-entered through discovery. Filtered
    // before the evidence ranking so the safety valve below cannot resurrect it.
    const hops = filterExcludedHops(discovered, this.excludedModels)
    const evidence = this.ranking?.outcomeEvidence
    /**
     * Group 0 = has succeeded (more `ok`, then lower failure rate), group 1 =
     * no history, group 2 = failures only. Both counts are re-validated here so
     * a hand-written ranking object cannot inject NaN into the comparator.
     */
    const outcomeRank = hop => {
      const entry = evidence?.[`hop:${hop.provider}/${hop.model}`]
      const ok = Number.isInteger(entry?.ok) && entry.ok > 0 ? entry.ok : 0
      const fail = Number.isInteger(entry?.fail) && entry.fail > 0 ? entry.fail : 0
      if (ok > 0) return { group: 0, ok, fail, failRate: fail / (ok + fail) }
      return { group: fail > 0 ? 2 : 1, ok: 0, fail, failRate: 0 }
    }
    const entries = hops.map((hop, index) => {
      const rank = outcomeRank(hop)
      return {
        hop,
        index,
        free: isFreeRoute(hop.provider, hop.model, this.availabilityRegistry, this.#freeEvidence(hop.provider, hop.model)) ? 0 : 1,
        rank,
        // Proven dead: never succeeded inside the evidence window AND has
        // enough failures to rule out one-off jitter (see DEAD_ROUTE_MIN_FAILURES).
        dead: rank.group === 2 && rank.fail >= DEAD_ROUTE_MIN_FAILURES,
        // Conclusively dead (gap 2): the failure history carries conclusive
        // model-gone evidence (bare 404/410, ModelDeprecated, "not in plan").
        // ONE strike is enough — the classifier and the health demotion share
        // the same verdict (isConclusiveModelGone), so ordering and health can
        // never disagree about which routes are dead.
        conclusive: this.#isConclusivelyDeadHop(hop),
      }
    })
    // HARD EXCLUSION of proven-dead routes. Ordering alone only pushed them
    // later in the round; the capped budget (32 hops) could still reach them,
    // and every such hop is a real request the ledger already proves fails.
    const live = entries.filter(entry => !entry.dead && !entry.conclusive)
    // SAFETY VALVE: exclusion must never empty the last-resort round. When the
    // evidence condemns EVERY discovered route (one request-level rejection
    // stamped across the whole catalog), a hopeless attempt is still better
    // than returning zero candidates, which drops straight to the legacy final
    // error without trying anything at all.
    const nonDead = live.length > 0 ? live : entries
    // Admission to the last-resort round is enforced ONE level up, in
    // #planFallbackAttempts: this function returns the discovered pool COMPLETE
    // (with the free hops ordered first by the layers below, free vs paid being
    // an ORDERING preference only), and the caller keeps just the hops that
    // appear in the user's configured chains.
    const candidates = nonDead
    if (candidates.length === 0) return []
    const byPreference = (a, b) => a.free - b.free
      || a.rank.group - b.rank.group
      || b.rank.ok - a.rank.ok
      || a.rank.failRate - b.rank.failRate
      // Group 2 (failures only) breaks ties by ABSOLUTE failure count, fewest
      // first: a route that failed once is merely unproven, while one that
      // failed thousands of times with zero successes is proven dead. Groups 0
      // and 1 always tie here (0 = 0, and equal ok + equal failRate implies
      // equal fail), so this only reorders the only-failures group.
      || a.rank.fail - b.rank.fail
      || a.index - b.index
    // Rotate INSIDE each layer, then concatenate free -> outcome -> discovery.
    // A flat rotation over the whole list let a paid provider's first route
    // jump ahead of another provider's free route (round 2 of a free provider
    // came after the paid route). Per-layer rotation keeps every paid route
    // behind the whole free layer while still covering providers fairly.
    const rotateLayer = layer => {
      const groups = new Map()
      for (const hop of layer) {
        const group = groups.get(hop.provider)
        if (group) group.push(hop)
        else groups.set(hop.provider, [hop])
      }
      const rotated = []
      for (let round = 0; groups.size > 0; round++) {
        let taken = 0
        for (const group of groups.values()) {
          if (round < group.length) {
            rotated.push(group[round])
            taken += 1
          }
        }
        if (taken === 0) break
      }
      return rotated
    }
    const freeLayer = candidates.filter(entry => entry.free === 0).sort(byPreference)
    const outcomeLayer = candidates.filter(entry => entry.free !== 0 && entry.rank.group === 0).sort(byPreference)
    const discoveryLayer = candidates.filter(entry => entry.free !== 0 && entry.rank.group !== 0).sort(byPreference)
    // P2 (decision 3): the last-resort round shares the SAME hop evidence as the
    // main plan. Only when real per-hop evidence exists; otherwise the free ->
    // outcome -> discovery layers above stay byte-identical. Provider rotation
    // is kept so one provider with many models cannot monopolise the budget.
    if (this.ranking?.hopEvidence && Object.keys(this.ranking.hopEvidence).length > 0) {
      return rotateLayer(rankHopList(candidates.map(entry => entry.hop), this.ranking))
    }
    return [
      ...rotateLayer(freeLayer.map(entry => entry.hop)),
      ...rotateLayer(outcomeLayer.map(entry => entry.hop)),
      ...rotateLayer(discoveryLayer.map(entry => entry.hop)),
    ]
  }

  /**
   * `provider/model` keys the user configured, across EVERY chain, deduped.
   *
   * The automatic fallback round's admission list. Its judge is CONFIGURED vs
   * discovered — never free vs paid: a route that appears in no chain is not a
   * fallback candidate at all, because the user never asked for it. Multiple
   * chain keys (smart/balanced/cost/speed/'*') all count, so a hop declared in
   * a non-active chain is still an explicitly configured backup and remains
   * reachable when the active chain dies.
   *
   * @returns {Set<string>} `provider/model` keys declared in `this.chains`
   */
  #configuredHopKeys() {
    const keys = new Set()
    for (const hops of Object.values(this.chains ?? {})) {
      if (!Array.isArray(hops)) continue
      for (const hop of hops) {
        if (!hop || typeof hop.provider !== 'string' || typeof hop.model !== 'string') continue
        if (!hop.provider || !hop.model) continue
        keys.add(`${hop.provider}/${hop.model}`)
      }
    }
    return keys
  }

  /**
   * Build ONE last-resort round of attempts from the live discovered routes.
   *
   * Planning is delegated to a throwaway AccountPool whose chain is the
   * configured hop list: every hop maps 1:1 to its implicit account, so the
   * pool's existing cooldown / account-health / topology / virtual-provider
   * gating applies unchanged, without re-expanding the configured chain's
   * account grouping (the goal is to reach OTHER routes, not retry the ones
   * that just failed). The routing tier filter is intentionally NOT applied:
   * it is the same optimization that just left this request with zero usable
   * hops — a last resort must reach every configured hop that is left.
   *
   * ADMISSION gate (this round's source of truth): the judge is CONFIGURED,
   * not free/paid. Only hops declared in the user's `chains` (any chain,
   * deduped — see #configuredHopKeys) may be dispatched; a route the runtime
   * merely discovered is never reached, however cheap it looks. Free ordering
   * inside the round stays a PREFERENCE only (see #discoveredFallbackHops).
   * A filtered-empty round returns zero attempts — never the unfiltered list.
   *
   * Returns [] when routes are empty or every candidate is filtered out; the
   * caller then keeps the legacy final error.
   *
   * @param {Set<string>} attempted `provider/model` pairs already tried
   * @param {number} now request-scoped clock
   * @param {{skippedAccounts?:Map<string,string>, deadTargets?:Map<string,string>}} [policy]
   *        request-scoped skip sets from the configured round (gaps 1+3).
   *        `deadTargets` pairs are dropped from the round (the non-retryable
   *        target is decided); `skippedAccounts` hops are kept in the plan so
   *        the dispatch gate records them honestly as skipped instead of
   *        silently hiding them from the observability line.
   * @returns {{attempts:Array<{hopIndex:number, hop:{provider:string, model:string}, account:object, halfOpenReserved:boolean}>, total:number, cap:number}}
   *   `total` is the candidate-hop count the budget applies to — i.e. AFTER
   *   proven-dead routes are evicted (see #discoveredFallbackHops), so the
   *   "tried X of Y" line never claims hops the ledger already condemned were
   *   available — and `cap` is the applied budget, so the caller can log
   *   "tried X of Y" without re-planning.
   */
  #planFallbackAttempts(attempted, now, policy) {
    // Non-retryable targets are removed from the candidate list up front so
    // they do not consume any of the capped budget (gap 3).
    const deadTargets = policy?.deadTargets
    const discovered = this.#discoveredFallbackHops(attempted)
    const live = deadTargets && deadTargets.size > 0
      ? discovered.filter(hop => !deadTargets.has(`${hop.provider}/${hop.model}`))
      : discovered
    // P3 fallback-chain contract — the ONE gate for the automatic last-resort
    // round: only hops the user CONFIGURED may be dispatched. The discovered
    // pool holds every route the runtime knows (27 on the reporting machine),
    // and the account pool will happily pick whichever route still has a live
    // account. Filtering that pool by "is it free?" was the 2.28.1 bug: the
    // moment the configured free hops were undispatchable, the paid
    // `deepseek-account/*` routes — never mentioned in any chain — were pulled
    // in automatically. The root cause is that "not configured" was treated as
    // "needs a special permit" instead of "the user never asked for this".
    // Configured / not configured is therefore the only admission rule; free
    // vs paid is only an ordering preference inside the configured set.
    const configured = this.#configuredHopKeys()
    const hops = live.filter(hop => configured.has(`${hop.provider}/${hop.model}`))
    const cap = this.#fallbackCap()
    // SAFETY VALVE: an empty round must NEVER fall back to the unfiltered pool —
    // that is exactly the silent off-config dispatch this gate exists to stop.
    // Zero attempts lets the caller's existing "no attempt -> finish error" path
    // report the honest final failure.
    if (hops.length === 0) {
      // Honest diagnosis for the operator: nothing the user configured is left
      // to dispatch and no configured backup hop exists. Two shapes reach here —
      // the zero-attempt path (nothing was dispatchable at plan time) and the
      // exhausted chain — so the line names the right one instead of one vague
      // sentence for both.
      if (live.length > 0) {
        this.logger.warn?.(
          attempted.size === 0
            ? 'smart: configured chain has no dispatchable account, and no configured backup hop remains (%d discovered route(s) are not part of the configured chains and will not be used); reporting the final failure'
            : 'smart: configured chain exhausted, and no configured backup hop remains (%d discovered route(s) are not part of the configured chains and will not be used); reporting the final failure',
          live.length,
        )
      }
      return { attempts: [], total: 0, cap }
    }
    // Budget applies to the WHOLE discovered round before pool planning: a
    // cooldown-filtered candidate must not free a slot for hop #cap+1.
    const selected = hops.slice(0, cap)
    const pool = new AccountPool({
      chains: { fallback: selected },
      ranking: this.ranking,
      onDecision: entry => this.decisionLog?.record(entry),
      isHealthy: (accountId, at) => {
        if (this.healthSingleCooldown) return true
        const cool = this.cooldowns.get(accountId)
        return !cool || cool.until <= at
      },
      ...(this.health ? {
        accountHealth: this.accountHealth,
        availabilityRegistry: this.availabilityRegistry,
        virtualProviders: this.virtualProviders,
        topologyOpts: this.health.topologyOpts,
        singleCooldown: this.healthSingleCooldown,
      } : {}),
    })
    return { attempts: pool.plan(selected, now), total: hops.length, cap }
  }

  /**
   * Set an account-level cooldown for a failure. Keyed ONLY by accountId: an
   * account that 402s is frozen, but other accounts of the same model remain
   * selectable. This is the core of the pool refactor (was provider/model).
   */
  /**
   * Planned cooldown expiry for a failure, 0 when this failure must not cool
   * anything. Shared by #setCooldown and the ledger's cooldown_until_ms so the
   * row always describes the cooldown that was actually written.
   */
  #cooldownUntil(failure, routeKey) {
    if (failure.code === 'ABORTED') return 0
    // L3 opt-in: request-shape failures (P0) and aggregator routes never cool
    // the account. Legacy (no health) path is unchanged.
    if (this.health && routeKey) {
      const verdict = classifyFailure(failure, {
        currentIdList: this.health.currentIdList,
        requestedId: routeKey.modelId,
        registry: this.availabilityRegistry,
      })
      if (verdict.kind === 'SESSION_HEADER' || verdict.kind === 'PARAM_COMPAT') return 0
      if (this.#topologyOf(routeKey.provider).aggregator === true) return 0
    }
    if (!SWITCHABLE_CODES.has(failure.code)) return 0
    // E2A on: L2 already received this duration via noteFailure's delayMs;
    // the legacy Map stays untouched. Off: write below stays byte-for-byte.
    if (this.healthSingleCooldown) return 0
    const now = Date.now()
    const until = cooldownFor(failure, now)
    return until > now ? until : 0
  }

  #setCooldown(account, failure, routeKey, until) {
    const at = Number.isFinite(until) ? until : this.#cooldownUntil(failure, routeKey)
    if (at <= 0) return
    this.cooldowns.set(account.id, { until: at, reason: failure.code })
  }

  /** Drain pending cost records. Used by the plugin's dispose effect. */
  async close() {
    if (this.meter?.close) await this.meter.close()
  }
}
