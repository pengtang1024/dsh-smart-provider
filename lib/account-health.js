/**
 * Account-level evidence-driven health state machine.
 *
 * Source of truth: 账号池自动管理深化设计.md §2 (four states), §3 (failure
 * layering), §1.2/§1.5 (isDispatchable + one-way dependency), §6 (contract).
 *
 * No DSH imports, no I/O, no requests. The record objects are immutable:
 * every transition creates a new record. `registry` is the explicit state
 * container; the note and reserve functions are the only writers to it.
 *
 * Why this exists: the old adapter used `isHealthy = !cool || cool.until <= now`
 * (adapter.js:176-177) and deleted the cooldown on success (adapter.js:428).
 * But a cooling account was hard-filtered before it could ever receive the
 * request that would produce that success, so recovery was 100% time-based.
 * Here a cooling account becomes HALF_OPEN on expiry and may receive ONE real
 * user request; only its real result restores it to ACTIVE. No probe requests.
 */

/** @typedef {'UNKNOWN'|'ACTIVE'|'COOLING'|'HALF_OPEN'} AccountState */

// The health taxonomy is the CANONICAL definition. State constants, weights,
// the alias table, base cooldowns and layer membership are re-exported/derived
// from it instead of restated here, so adding or renaming a failure kind is one
// edit. The dependency is deliberately one-way (account-health -> taxonomy;
// the taxonomy imports nothing), which also keeps the L2 -> L1 hook contract
// acyclic: this module never imports availability.js.
import {
  ACCOUNT_STATES, STATE_WEIGHTS, KIND_ALIASES, BASE_COOLDOWN_MS,
  ACCOUNT_KINDS as TAXONOMY_ACCOUNT_KINDS,
  NO_PENALTY_KINDS as TAXONOMY_NO_PENALTY_KINDS,
  MODEL_LAYER_KINDS as TAXONOMY_MODEL_LAYER_KINDS,
  normalizeKind,
} from './health-taxonomy.js'

export { ACCOUNT_STATES, STATE_WEIGHTS }

/** FailureKind values that are decided by the account (credential) layer. */
const ACCOUNT_KINDS = new Set(TAXONOMY_ACCOUNT_KINDS)

/** Request-construction failures: penalize neither layer (design §3). */
const NO_PENALTY_KINDS = new Set(TAXONOMY_NO_PENALTY_KINDS)

/** Model/endpoint failures: handled by RouteHealthRegistry, not here. */
const MODEL_LAYER_KINDS = new Set(TAXONOMY_MODEL_LAYER_KINDS)

export const DEFAULT_HEALTH_CONFIG = Object.freeze({
  halfOpenPermits: 1,
  backoffFactor: 2,
  maxCooldownMs: 24 * 60 * 60 * 1000,
  defaultCooldownMs: 5 * 1000,
})

/**
 * Ledger failure_code -> FailureKind (used by rebuildFromLedger).
 *
 * Delegates to the canonical normalizer so cold replay and live classification
 * share one alias table and one bare-HTTP-status mapping; a local copy could
 * silently drift from classifyFailure's verdicts.
 */
export function kindFromLedgerCode(code) {
  return normalizeKind(code)
}

/**
 * Create an empty registry. `config.isCandidate` and `config.isAggregator` are
 * OPTIONAL read-only hooks supplied by the caller (L1 availability / L2a
 * topology). This module never imports or writes those layers — one-way
 * dependency per design §1.1.
 */
export function createAccountHealthRegistry(config = {}) {
  const src = config && typeof config === 'object' ? config : {}
  // A non-finite override is worse than no override: halfOpenPermits:NaN makes
  // reserveHalfOpen() permanently true (NaN <= 0 is false), i.e. unlimited
  // probes, and a NaN cooldown never expires. Same "validate, else default"
  // rule the adapter applies to timeoutMs / fallback caps.
  const number = (key, min) => {
    const value = Number(src[key])
    return Number.isFinite(value) && value >= min ? value : DEFAULT_HEALTH_CONFIG[key]
  }
  return {
    records: new Map(),
    config: {
      ...DEFAULT_HEALTH_CONFIG,
      ...src,
      halfOpenPermits: Math.max(1, Math.floor(number('halfOpenPermits', 1))),
      backoffFactor: number('backoffFactor', 1),
      maxCooldownMs: number('maxCooldownMs', 1),
      defaultCooldownMs: number('defaultCooldownMs', 0),
    },
  }
}

function recordsOf(registry) {
  if (!registry || typeof registry !== 'object') return null
  if (registry.records instanceof Map) return registry.records
  if (registry instanceof Map) return registry
  return null
}

function configOf(registry) {
  return (registry && registry.config) || DEFAULT_HEALTH_CONFIG
}

function cloneRecord(record) {
  return { ...record, samples: { ...(record.samples ?? { success: 0, failure: 0 }) } }
}

function makeRecord(accountId, now, config) {
  return {
    accountId: String(accountId),
    state: ACCOUNT_STATES.UNKNOWN,
    streak: 0,
    samples: { success: 0, failure: 0 },
    halfOpenPermits: config.halfOpenPermits,
    updatedAt: now,
  }
}

/**
 * Normalize a raw failure descriptor into `{kind, raw}` for the health state
 * machine. Named distinctly from the taxonomy's normalizeKind(code) (which
 * returns a bare string and is used by kindFromLedgerCode) so the two cannot be
 * confused at the call site.
 */
function normalizeFailureKind(kind) {
  if (kind && typeof kind === 'object') {
    const raw = kind.kind ?? kind.code ?? 'UNKNOWN'
    return { kind: KIND_ALIASES[String(raw).toUpperCase()] ?? 'UNKNOWN', raw }
  }
  const raw = kind == null ? 'UNKNOWN' : String(kind).toUpperCase()
  return { kind: KIND_ALIASES[raw] ?? 'UNKNOWN', raw }
}

function hookProvider(kind, record) {
  if (kind && typeof kind === 'object') {
    return kind.provider ?? kind.routeKey?.provider ?? kind.actualProvider ?? undefined
  }
  return undefined
}

/** True when the provider is declared/observed as an account-aggregating route. */
function isAggregatorAccount(registry, accountId, kind) {
  const config = configOf(registry)
  if (kind && typeof kind === 'object' && kind.aggregator === true) return true
  const record = recordsOf(registry)?.get(accountId)
  const provider = hookProvider(kind, record) ?? record?.provider
  if (!provider) return false
  if (typeof config.isAggregator === 'function') {
    if (config.isAggregator(provider) === true) return true
  }
  const declared = config.aggregators
  if (declared instanceof Set) return declared.has(provider)
  if (Array.isArray(declared)) return declared.includes(provider)
  return false
}

/** Read-only model-layer gate. Missing hook = no model layer = allow. */
function routeIsCandidate(registry, routeKey) {
  const config = configOf(registry)
  if (typeof config.isCandidate === 'function') return config.isCandidate(routeKey) !== false
  const reader = registry?.availability ?? registry?.routes
  if (reader && typeof reader.isCandidate === 'function') {
    return reader.isCandidate(routeKey) !== false
  }
  return true
}

/**
 * Effective state of one account at `now`.
 *
 * COOLING whose `until` has elapsed lazily becomes HALF_OPEN — never ACTIVE.
 * HALF_OPEN persists without real traffic (design §8: no evidence, no recovery).
 * This write-through transition is what makes the half-open permit available.
 *
 * @returns {AccountState}
 */
export function stateOf(registry, accountId, now = Date.now()) {
  const records = recordsOf(registry)
  const record = records?.get(accountId)
  if (!record) return ACCOUNT_STATES.UNKNOWN
  if (record.state === ACCOUNT_STATES.COOLING
      && (!Number.isFinite(record.until) || record.until <= now)) {
    const next = {
      ...cloneRecord(record),
      state: ACCOUNT_STATES.HALF_OPEN,
      halfOpenPermits: configOf(registry).halfOpenPermits,
      updatedAt: now,
    }
    if (records) records.set(accountId, next)
    return ACCOUNT_STATES.HALF_OPEN
  }
  return record.state
}

/** Ranking multiplier for a state (unknown inputs get no boost). */
export function weightOf(state) {
  return STATE_WEIGHTS[state] ?? 0
}

/** Read-only snapshot; never creates a record. */
export function getRecord(registry, accountId) {
  const record = recordsOf(registry)?.get(accountId)
  return record ? cloneRecord(record) : undefined
}

/**
 * Record a real successful attempt. This is the evidence that restores a
 * HALF_OPEN (or any) account to ACTIVE and clears its failure streak.
 */
export function noteSuccess(registry, accountId, now = Date.now(), kind) {
  const config = configOf(registry)
  const records = recordsOf(registry)
  const previous = records?.get(accountId)
  const base = previous ? cloneRecord(previous) : makeRecord(accountId, now, config)
  const { until, reason, ...clean } = base
  const provider = hookProvider(kind, base)
  const next = {
    ...clean,
    ...(provider ? { provider } : {}),
    state: ACCOUNT_STATES.ACTIVE,
    streak: 0,
    samples: { ...clean.samples, success: clean.samples.success + 1 },
    halfOpenPermits: config.halfOpenPermits,
    lastSuccessAt: now,
    updatedAt: now,
  }
  if (records) records.set(accountId, next)
  return next
}

/**
 * Record a real failed attempt and apply failure layering (design §3):
 *  - compat/header and model-layer failures do NOT touch the account record;
 *  - UNKNOWN only adds a sample;
 *  - credential/account failures cool the account with streak backoff;
 *  - aggregator providers never enter this layer at all (§1.5).
 *
 * `kind` may be a FailureKind string, a classifyFailure() result object, or a
 * raw adapter code — all are normalized. Returns a record snapshot.
 *
 * Optional `options.delayMs` (alias `options.retryAfterMs`) carries an upstream
 * Retry-After duration in milliseconds. When it is a finite positive number it
 * replaces the streak backoff below; otherwise the backoff is unchanged. No
 * caller passes it yet — stage 2 will wire it in when cooldown authority moves
 * onto this single L2 owner.
 */
export function noteFailure(registry, accountId, kind, now = Date.now(), options = undefined) {
  const config = configOf(registry)
  const records = recordsOf(registry)
  const previous = records?.get(accountId)
  const base = previous ? cloneRecord(previous) : makeRecord(accountId, now, config)
  const normalized = normalizeFailureKind(kind)

  // Topological exception: an aggregator's credential failure is not ours.
  if (isAggregatorAccount(registry, accountId, kind)) return base
  // Request-construction / model-endpoint failures: penalize nobody here.
  if (NO_PENALTY_KINDS.has(normalized.kind) || MODEL_LAYER_KINDS.has(normalized.kind)) return base

  const provider = hookProvider(kind, base)

  if (normalized.kind === 'UNKNOWN') {
    const next = {
      ...base,
      ...(provider ? { provider } : {}),
      samples: { ...base.samples, failure: base.samples.failure + 1 },
      lastFailureAt: now,
      updatedAt: now,
    }
    if (records) records.set(accountId, next)
    return next
  }

  if (!ACCOUNT_KINDS.has(normalized.kind)) {
    // Unrecognized kinds are honest UNKNOWN samples, never a penalty.
    const next = {
      ...base,
      samples: { ...base.samples, failure: base.samples.failure + 1 },
      updatedAt: now,
    }
    if (records) records.set(accountId, next)
    return next
  }

  const streak = (previous?.streak ?? 0) + 1
  // Design §2.2 writes backoffFactor^streak; streak starts at 1 and §3 says
  // "30min 起", so exponent streak-1 keeps the FIRST failure at the base value.
  const exponent = Math.max(0, streak - 1)
  const baseMs = BASE_COOLDOWN_MS[normalized.kind] ?? config.defaultCooldownMs
  const backoff = Math.min(config.maxCooldownMs, Math.round(baseMs * Math.pow(config.backoffFactor, exponent)))
  const hinted = Number(options?.delayMs ?? options?.retryAfterMs)
  const delay = Number.isFinite(hinted) && hinted > 0 ? hinted : backoff
  const { until, reason, ...clean } = base
  const next = {
    ...clean,
    ...(provider ? { provider } : {}),
    state: ACCOUNT_STATES.COOLING,
    until: now + delay,
    reason: normalized.kind,
    streak,
    samples: { ...clean.samples, failure: clean.samples.failure + 1 },
    halfOpenPermits: config.halfOpenPermits,
    lastFailureAt: now,
    updatedAt: now,
  }
  if (records) records.set(accountId, next)
  return next
}

/**
 * Consume half-open quota. Returns false unless the account is HALF_OPEN and
 * still has permits. Call stateOf(registry, id, now) first so an elapsed
 * COOLING has transitioned. One real user request = one permit.
 */
export function reserveHalfOpen(registry, accountId, amount = 1) {
  const records = recordsOf(registry)
  const record = records?.get(accountId)
  if (!record || record.state !== ACCOUNT_STATES.HALF_OPEN) return false
  const count = Number.isFinite(amount) ? Math.max(1, Math.floor(amount)) : 1
  const remaining = Number(record.halfOpenPermits ?? 0)
  // A hand-edited/corrupt record must fail closed, never grant unlimited probes.
  if (!Number.isFinite(remaining) || remaining <= 0) return false
  const now = Date.now()
  records.set(accountId, {
    ...cloneRecord(record),
    halfOpenPermits: Math.max(0, remaining - count),
    updatedAt: now,
  })
  return true
}

/**
 * Return a consumed half-open permit when a request ends WITHOUT evidence.
 *
 * A user cancellation (ABORTED) is neither success nor failure: the real
 * request never produced a verdict, so the permit reserved by plan() must be
 * handed back or the account would stay HALF_OPEN with zero permits forever
 * (only a restart would restore it). This restores the permit but deliberately
 * does NOT change state — "no evidence, no recovery" (design §8) still holds;
 * only noteSuccess/noteFailure may promote the account. No cooldown fields are
 * written and the input record is never mutated (cloneRecord per file rule).
 *
 * @returns {boolean} true only when a HALF_OPEN record existed and was updated
 */
export function releaseHalfOpen(registry, accountId, permits) {
  const records = recordsOf(registry)
  const record = records?.get(accountId)
  if (!record || record.state !== ACCOUNT_STATES.HALF_OPEN) return false
  // Hand back ONLY this attempt's permit (default: the one it reserved), on
  // top of the CURRENT value so other in-flight probes stay counted. Never
  // exceed the registry's configured ceiling — the caller does not pass the
  // amount, so writing DEFAULT here used to erase a configured halfOpenPermits>1.
  const configured = configOf(registry).halfOpenPermits
  const ceiling = Number.isFinite(configured)
    ? Math.max(1, Math.floor(configured))
    : DEFAULT_HEALTH_CONFIG.halfOpenPermits
  // An explicit count remains an authoritative override (existing contract).
  // Only the DEFAULT path — the adapter's cancellation/budget release — must
  // add back the one permit that attempt consumed, leaving concurrent holders
  // counted and respecting the configured ceiling.
  const restored = Number.isFinite(permits)
    ? Math.max(1, Math.floor(permits))
    : Math.min(ceiling, (Number.isFinite(record.halfOpenPermits) ? record.halfOpenPermits : 0) + 1)
  records.set(accountId, {
    ...cloneRecord(record),
    halfOpenPermits: restored,
    updatedAt: Date.now(),
  })
  return true
}

/**
 * Final dispatch decision (design §1.2): model-layer permission ∩ account
 * state, with aggregator routes bypassing the account layer entirely.
 *
 * One-way dependency: only READS `config.isCandidate` / `registry.availability`;
 * never writes or imports the availability layer.
 */
export function isDispatchable(registry, accountId, routeKey, now = Date.now()) {
  if (!routeIsCandidate(registry, routeKey)) return false
  const provider = routeKey?.provider ?? recordsOf(registry)?.get(accountId)?.provider
  if (provider && isAggregatorAccount(registry, accountId, { provider })) return true
  return stateOf(registry, accountId, now) !== ACCOUNT_STATES.COOLING
}

/**
 * Rebuild a registry from cost.jsonl (or an array of already-parsed rows).
 * Rows are replayed in ledger order; `failure_code == null` means success.
 * Malformed lines are skipped — a partial ledger must not block cold start.
 */
export function rebuildFromLedger(costJsonl, config = {}, { fallbackNow = Date.now() } = {}) {
  const registry = createAccountHealthRegistry(config)
  const lines = typeof costJsonl === 'string'
    ? costJsonl.split(/\r?\n/)
    : Array.isArray(costJsonl) ? costJsonl : []
  for (const line of lines) {
    let row = line
    if (typeof line === 'string') {
      if (!line.trim()) continue
      try { row = JSON.parse(line) } catch { continue }
    }
    if (!row || typeof row !== 'object') continue
    const accountId = row.account_id
    if (accountId == null || accountId === '') continue
    const parsed = Date.parse(row.timestamp)
    // A row without a usable timestamp must NOT look like "just now": the cold-
    // start replay passes fallbackNow=0 so live evidence always wins (L1 uses
    // the same口径 via replayTimestamp()).
    const now = Number.isFinite(parsed) ? parsed : fallbackNow
    const code = row.failure_code
    const routeKey = {
      provider: row.actual_provider ?? row.provider,
      modelId: row.actual_model ?? row.model,
    }
    if (code == null || code === '') {
      noteSuccess(registry, accountId, now, routeKey)
    } else {
      noteFailure(registry, accountId, { kind: kindFromLedgerCode(code), ...routeKey }, now)
    }
  }
  return registry
}

export default {
  ACCOUNT_STATES,
  STATE_WEIGHTS,
  DEFAULT_HEALTH_CONFIG,
  kindFromLedgerCode,
  createAccountHealthRegistry,
  stateOf,
  weightOf,
  getRecord,
  noteSuccess,
  noteFailure,
  reserveHalfOpen,
  releaseHalfOpen,
  isDispatchable,
  rebuildFromLedger,
}
