/**
 * Account pool — the orthogonal "which credential" dimension.
 *
 * DSH / pi-ai binds one API key to one provider route (verified 2026-11-23:
 * PiAiProviderProfile has a single `apiKeyEnv`). A second account of the same
 * vendor is therefore a second route. An Account wraps one such route plus
 * the models it can serve:
 *
 *   Account = { id, provider, credentialRef, models }
 *   Pool    = Map<model, Account[]>   (+ id index + usage counters)
 *
 * Selection happens in two independent layers:
 *   1. `resolveChain(outerModel, chains)` picks an ordered list of hops
 *      ({provider, model}) — the MODEL / vendor fallback order.
 *   2. The pool expands each hop into one or more ACCOUNT attempts, skipping
 *      cooled-down accounts. Account failover happens before model failover:
 *      try every healthy account for a model, then move to the next model.
 *
 * Backward compatibility: when no `accounts` config exists, implicit accounts
 * are derived 1:1 from chain hops and each hop expands to exactly one attempt
 * on its own route — byte-for-byte the legacy behaviour. Configuring accounts
 * is the only thing that changes request fan-out.
 */

import {
  rankAccountsForHop, normalizeAccountRanking, normalizeRankingConfig, scoreAccounts,
  rankHopEntriesByScore,
} from './ranking.js'
import { rankHopGroups } from './hop-scoring.js'
import { resolveTopology } from './provider-topology.js'
import {
  stateOf as healthStateOf,
  isDispatchable,
  reserveHalfOpen,
  releaseHalfOpen,
  ACCOUNT_STATES,
} from './account-health.js'


// ---------------------------------------------------------------------------
// Per-account pool strategies (v2.24)
// ---------------------------------------------------------------------------
// A strategy only REORDERS the account attempts of one plan(); the model/hop
// order, cooldown/health gating and "first success returns" semantics are
// untouched. Absent annotation => the historical global path (byte-identical).
const POOL_STRATEGY_VALUES = new Set(['auto', 'rotate', 'failover', 'cost-perf'])

function poolStrategyOf(account) {
  const value = account?.ranking?.poolStrategy
  return POOL_STRATEGY_VALUES.has(value) ? value : undefined
}

function priorityOf(account) {
  const value = account?.ranking?.priority
  return Number.isFinite(value) ? value : 0
}

/** Sort one consecutive group inside one priority layer. */
function sortPoolGroup(group, ctx) {
  const { accounts, strategy } = group
  const { domain, hop, cfg, usage, speedEvidence, model, indexOf } = ctx
  const byConfig = (a, b) => (indexOf.get(a.id) ?? 0) - (indexOf.get(b.id) ?? 0)

  if (strategy === 'rotate') {
    // Deterministic rotation: least-used first, config order breaks ties.
    return [...accounts].sort((a, b) =>
      (usage.get(a.id) ?? 0) - (usage.get(b.id) ?? 0) || byConfig(a, b))
  }
  if (strategy === 'failover') {
    // Strict primary/backup: the account's own priority only. The global
    // strategy/legacy comparator is deliberately ignored here.
    return [...accounts].sort((a, b) => priorityOf(a) - priorityOf(b) || byConfig(a, b))
  }
  if (strategy === 'cost-perf') {
    // Cost-first weighting over the WHOLE domain (stable normalization), with
    // reliability penalty + speed evidence exactly like the global scorer.
    const scored = scoreAccounts(accounts, model,
      { ...(cfg && typeof cfg === 'object' ? cfg : {}), strategy: 'cost-first' },
      { usage, domain, ...(speedEvidence ? { speedEvidence } : {}) })
    const byId = new Map(scored.map(item => [item.account.id, item.score]))
    return [...accounts].sort((a, b) =>
      (byId.get(b.id) ?? 0) - (byId.get(a.id) ?? 0) || byConfig(a, b))
  }
  // 'auto' (and a lone unannotated default group): the complete global
  // comparator — respectHopRoute -> score DESC -> deterministic tiebreak.
  return rankAccountsForHop(domain, accounts, model, hop, cfg,
    { usage, ...(speedEvidence ? { speedEvidence } : {}) })
}

/**
 * Reorder ONLY the hop-provider accounts of an already-computed baseline plan,
 * or return null when nothing there is annotated (caller keeps the baseline
 * byte-for-byte).
 *
 * Why hop-provider only: the pool strategy is a "same provider, many accounts"
 * feature. Reordering across providers could lift a p2 account above the p1
 * hop, contradicting the UI contract. So:
 *   1) hop-provider accounts that carry a strategy are grouped/ordered by the
 *      rules below (hard priority layer -> consecutive config-order groups ->
 *      per-strategy sort);
 *   2) that reordered subsequence is written back into the SAME slots the
 *      hop-provider accounts occupy in the baseline;
 *   3) every non-hop account keeps its baseline position (no cross-provider
 *      movement), and an annotation on a non-hop account is ignored here.
 *
 * @param {object[]} baseline existing global order (healthy accounts only)
 * @param {object[]} domain full model domain in configuration order
 * @param {{provider:string}} hop current chain hop
 */
export function poolStrategyOrder(baseline, domain, hop, cfg, usage, speedEvidence, model) {
  if (!Array.isArray(baseline) || baseline.length === 0) return null
  const hopProvider = typeof hop?.provider === 'string' ? hop.provider : ''
  if (!hopProvider) return null
  const hopDomain = domain.filter(account => account.provider === hopProvider)
  if (hopDomain.length === 0) return null
  if (!hopDomain.some(account => poolStrategyOf(account) !== undefined)) return null

  // Group by CONFIGURATION order of the hop-provider accounts (config
  // appearance also breaks strategy-internal ties).
  const indexOf = new Map(hopDomain.map((account, index) => [account.id, index]))
  const normalized = normalizeRankingConfig(cfg)
  const layers = []
  if (normalized.priorityMode === 'hard') {
    const byPriority = new Map()
    for (const account of hopDomain) {
      const priority = priorityOf(account)
      if (!byPriority.has(priority)) byPriority.set(priority, [])
      byPriority.get(priority).push(account)
    }
    for (const priority of [...byPriority.keys()].sort((a, b) => a - b)) {
      layers.push(byPriority.get(priority))
    }
  } else {
    layers.push([...hopDomain])
  }

  const orderedHop = []
  for (const layer of layers) {
    const groups = []
    for (const account of layer) {
      const strategy = poolStrategyOf(account)
      const last = groups[groups.length - 1]
      if (strategy !== undefined && last && last.strategy === strategy) last.accounts.push(account)
      else groups.push({ strategy, accounts: [account] })
    }
    for (const group of groups) {
      orderedHop.push(...sortPoolGroup(group, { domain, hop, cfg, usage, speedEvidence, model, indexOf }))
    }
  }

  // Write the reordered hop subsequence back into the hop slots of the
  // baseline; cooled accounts are absent from the baseline and simply skipped.
  const present = new Set(baseline.map(account => account.id))
  const replacement = orderedHop.filter(account => present.has(account.id))
  let next = 0
  return baseline.map(account => {
    if (account.provider !== hopProvider) return account
    return replacement[next++] ?? account
  })
}

/** Deterministic implicit account id for a legacy chain hop. */
export function implicitAccountId(provider, model) {
  return `hop:${provider}/${model}`
}

/**
 * Identity keys of ONE account, used by the request-scoped "this credential
 * already failed" skip gate (adapter.js stream()).
 *
 * WHY the keys are not simply the account id: an account's id is the POOL's
 * identity, but the thing that fails together is the CREDENTIAL. DSH/pi-ai
 * binds one api key to one provider route (see the module doc), so:
 *
 *   implicit account (no `accounts` config, or a transparent route)
 *     -> `credential:<provider>::` : every hop on that provider is the same
 *        key. This is the common case and the real bug: `claude/opus` and
 *        `claude/haiku` are two implicit accounts ("hop:claude/opus" /
 *        "hop:claude/haiku") that still share ONE key, so a QUOTA on the first
 *        one used to send the second one upstream to fail identically.
 *
 *   explicit account with a credentialRef
 *     -> `account:<id>` AND `credential:<provider>::<ref>` : the pool identity,
 *        plus the key it runs on. Two accounts of the same vendor are two
 *        routes with two refs and therefore do NOT collide.
 *
 *   explicit account without a credentialRef
 *     -> `account:<id>` only, and NO provider-wide credential key: without a
 *        declared ref we cannot prove two entries share a key, and skipping a
 *        second account that might be healthy is worse than one wasted attempt.
 *
 * PURE: reads the account object, returns a fresh array, never throws.
 * @param {{id?:string, provider?:string, credentialRef?:string, implicit?:boolean}} account
 * @returns {string[]} 1-2 identity keys, empty when the account has no id
 */
export function accountIdentityKeys(account) {
  const keys = []
  if (!account || typeof account !== 'object') return keys
  const provider = typeof account.provider === 'string' ? account.provider : ''
  const ref = typeof account.credentialRef === 'string' ? account.credentialRef : ''
  if (typeof account.id === 'string' && account.id !== '') keys.push(`account:${account.id}`)
  // One key per provider route: the implicit account IS the route's key.
  if (account.implicit === true && provider) {
    keys.push(`credential:${provider}::`)
    return keys
  }
  if (provider && ref) keys.push(`credential:${provider}::${ref}`)
  return keys
}

/**
 * P1 (task-9): effective sample window of the in-process speed evidence table.
 * The EWMA learning rate is 1/samples, so the first five real measurements
 * average out (a single outlier cannot pin an account) and later ones move the
 * estimate by at most 20% each.
 */
const SPEED_EVIDENCE_MAX_SAMPLES = 5

/**
 * Validate + normalize an `accounts` config array into Account descriptors.
 *
 * @param {unknown} value configured accounts (array of plain objects)
 * @returns {Array<{id:string, provider:string, credentialRef:string|undefined, models:string[]}>}
 */
export function normalizeAccounts(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) {
    throw new Error('smart provider config `accounts` must be an array')
  }
  const seen = new Set()
  const accounts = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const { id, provider, credentialRef, models } = raw
    // P2 fix: preserve the user's per-account ranking properties (tier /
    // speedTier / priceTier ...). They live under `ranking` (schema.js) and
    // are read by ranking.js rankingOf(). Dropping them made layer-2 weights
    // inert for real user configs. Accounts without it stay byte-identical.
    const normalizedRanking = raw.ranking && typeof raw.ranking === 'object' && !Array.isArray(raw.ranking)
      ? normalizeAccountRanking(raw.ranking) : undefined
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    if (typeof provider !== 'string' || !provider) continue
    if (!Array.isArray(models) || models.length === 0) continue
    const cleanModels = models.filter(m => typeof m === 'string' && m !== '')
    if (cleanModels.length === 0) continue
    seen.add(id)
    accounts.push({
      id,
      provider,
      credentialRef: typeof credentialRef === 'string' ? credentialRef : undefined,
      models: [...new Set(cleanModels)],
      // Explicit opt-out is opt-in only: omitted/invalid values stay enabled
      // so existing account configurations remain dispatchable.
      enabled: raw.enabled !== false,
      // The adapter's topology resolver reads the RAW accounts; dropping this
      // here made the pool and the adapter disagree about aggregator routes
      // (the documented explicit override never reached the pool).
      ...(raw.forceAccountLayer === true ? { forceAccountLayer: true } : {}),
      ...(normalizedRanking ? { ranking: normalizedRanking } : {}),
    })
  }
  return accounts
}

/**
 * In-memory account pool. Cooldown/health state lives in the adapter's
 * cooldown map; the pool consults it through the `isHealthy` predicate.
 */
export class AccountPool {
  /**
   * @param {object} [opts]
   * @param {Array<object>} [opts.accounts] normalized explicit accounts
   * @param {object} [opts.chains] chain table (used to derive implicit accounts)
   * @param {object} [opts.ranking] ranking config (off by default)
   * @param {(accountId:string, now:number) => boolean} [opts.isHealthy]
   *        cooldown predicate; defaults to "always healthy"
   * @param {Set<string>|Array<string>} [opts.allowedProviders] P2: when set,
   *        plan() only attempts hops whose provider is in this set (layer-1
   *        selected tiers). Absent = legacy behavior, byte-for-byte.
   * @param {object} [opts.topologyOpts] L2a resolveTopology options (declaredFlag,
   *        observedAccountIds, declaration). Only consumed when a topology
   *        resolver is available; absent = legacy behavior.
   * @param {object} [opts.accountHealth] L2b AccountHealthRegistry. When given,
   *        plan() gates every account through isDispatchable() and reserves
   *        HALF_OPEN permits. Absent = legacy isHealthy-only behavior.
   * @param {object} [opts.availabilityRegistry] L1 RouteHealthRegistry, passed
   *        to account-health as a read-only isCandidate hook. Never imported.
   * @param {Set<string>|Array<string>} [opts.virtualProviders] Provider ids whose
   *        routes are virtual smart copies (group==='smart'). Absent = none.
   * @param {Map<string, object>} [opts.speedEvidence] P1 (task-9) in-process
   *        measured-speed table, passed back in when the adapter rebuilds the
   *        pool so evidence survives a hot config reload. Absent = new table.
   */
  constructor({
    accounts = [], chains = {}, ranking, isHealthy, allowedProviders,
    topologyOpts, accountHealth, availabilityRegistry, virtualProviders,
    singleCooldown, speedEvidence, onDecision,
  } = {}) {
    /** @type {object} ranking config; absent/disabled keeps legacy behavior */
    this.ranking = ranking
    /** @type {Set<string>|undefined} P2 layer-1 filter; undefined = legacy */
    this.allowedProviders = allowedProviders instanceof Set
      ? allowedProviders
      : (Array.isArray(allowedProviders) ? new Set(allowedProviders) : undefined)
    /** @type {Map<string, object>} */
    this.byId = new Map()
    /** @type {Map<string, object[]>} model -> accounts serving it, config order */
    this.byModel = new Map()
    /** @type {(accountId:string, now:number) => boolean} */
    this.isHealthy = typeof isHealthy === 'function' ? isHealthy : () => true
    /** @type {Map<string, number>} accountId -> completed attempts (round-robin cursor) */
    this.usage = new Map()
    /** @type {object|undefined} L2b account health registry (opt-in) */
    this.accountHealth = accountHealth
    /** @type {object|undefined} L1 model-layer registry (read-only hook source) */
    this.availabilityRegistry = availabilityRegistry
    /** @type {Set<string>|undefined} virtual smart routes (group==='smart') */
    this.virtualProviders = virtualProviders instanceof Set ? virtualProviders
      : (Array.isArray(virtualProviders) ? new Set(virtualProviders) : undefined)
    /** @type {Map<string, object>} provider -> resolved topology verdict */
    this.topologyByProvider = new Map()
    /** @type {object} L2a resolveTopology options */
    this.topologyOpts = topologyOpts && typeof topologyOpts === 'object' ? topologyOpts : {}
    /** @type {boolean} E2A: L2-only cooldown gate; default off = dual gate. */
    this.singleCooldown = singleCooldown === true
    /**
     * P1 (task-9) measured speed evidence: accountId -> EWMA of REAL
     * successful calls ({ttftMs, tokensPerSecond, samples}). In-process only;
     * never persisted and never written into the account records.
     * @type {Map<string, {ttftMs:number, tokensPerSecond?:number, samples:number}>}
     */
    this.speedEvidence = speedEvidence instanceof Map ? speedEvidence : new Map()
    /**
     * Optional diagnostic sink for the shadow decision log: receives the final
     * scored hop order of every ranking. Never affects the returned plan.
     * @type {((ranked:object[], meta:object) => void)|undefined}
     */
    this.onDecision = typeof onDecision === 'function' ? onDecision : undefined

    const normalized = normalizeAccounts(accounts)
    this.configured = normalized.length > 0
    for (const account of normalized) this.#add(account)

    // Derive implicit accounts for chain hops that have no configured account
    // serving their model. In no-pool mode this is a 1:1 hop -> account map
    // (exact legacy keys); in partial-pool mode it keeps unconfigured models
    // usable as fallback.
    for (const hops of Object.values(chains)) {
      if (!Array.isArray(hops)) continue
      for (const hop of hops) {
        if (!hop || typeof hop.provider !== 'string' || typeof hop.model !== 'string') continue
        if (this.configured && this.byModel.has(hop.model)) continue
        const id = implicitAccountId(hop.provider, hop.model)
        if (this.byId.has(id)) continue
        this.#add({ id, provider: hop.provider, models: [hop.model], implicit: true })
      }
    }
  }

  #add(account) {
    this.byId.set(account.id, account)
    for (const model of account.models) {
      const list = this.byModel.get(model) ?? []
      list.push(account)
      this.byModel.set(model, list)
    }
  }

  /** @returns {object[]} accounts serving a model (may be empty) */
  accountsFor(model) {
    return this.byModel.get(model) ?? []
  }

  /** @returns {object|undefined} account by id */
  get(id) {
    return this.byId.get(id)
  }

  /** Record that an account was actually attempted (round-robin accounting). */
  noteAttempt(id) {
    this.usage.set(id, (this.usage.get(id) ?? 0) + 1)
  }

  /**
   * P1 (task-9): record ONE real successful call's measured latency.
   *
   * Only a real measurement is evidence: a missing / 0 / NaN / negative ttft is
   * ignored, so a failed or content-less attempt can never reshape selection
   * (the manual speedTier keeps deciding in that case). Samples fold into an
   * EWMA whose learning rate is 1/samples, with samples capped at
   * SPEED_EVIDENCE_MAX_SAMPLES — one outlier cannot pin an account.
   *
   * Purely in-process: nothing is persisted and no account record is mutated.
   *
   * @param {string} accountId
   * @param {{ttftMs?:number, tokensPerSecond?:number}} sample
   * @returns {boolean} true when the sample was accepted
   */
  recordLatency(accountId, sample) {
    if (typeof accountId !== 'string' || accountId === '') return false
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) return false
    const ttftMs = Number(sample.ttftMs)
    if (!Number.isFinite(ttftMs) || ttftMs <= 0) return false
    const tpsRaw = Number(sample.tokensPerSecond)
    const tokensPerSecond = Number.isFinite(tpsRaw) && tpsRaw > 0 ? tpsRaw : undefined
    const prev = this.speedEvidence.get(accountId)
    if (!prev) {
      this.speedEvidence.set(accountId, {
        ttftMs,
        samples: 1,
        ...(tokensPerSecond === undefined ? {} : { tokensPerSecond }),
      })
      return true
    }
    const samples = Math.min(prev.samples + 1, SPEED_EVIDENCE_MAX_SAMPLES)
    const alpha = 1 / samples
    const next = { ttftMs: prev.ttftMs + (ttftMs - prev.ttftMs) * alpha, samples }
    if (tokensPerSecond !== undefined) {
      next.tokensPerSecond = prev.tokensPerSecond === undefined
        ? tokensPerSecond
        : prev.tokensPerSecond + (tokensPerSecond - prev.tokensPerSecond) * alpha
    } else if (prev.tokensPerSecond !== undefined) {
      next.tokensPerSecond = prev.tokensPerSecond
    }
    this.speedEvidence.set(accountId, next)
    return true
  }

  /**
   * Snapshot of the measured-speed table in the shape ranking.js consumes:
   * accountId -> {ttftMs, tokensPerSecond?}. Accounts with no real measurement
   * are absent; every call returns a fresh plain object so callers
   * (scoreAccounts / a settings panel) can never corrupt the internal table.
   *
   * @returns {Record<string, {ttftMs:number, tokensPerSecond?:number}>}
   */
  readSpeedEvidence() {
    const out = {}
    for (const [id, sample] of this.speedEvidence) {
      out[id] = this.#evidenceEntry(sample)
    }
    return out
  }

  /** Project one internal EWMA row into the public evidence shape. */
  #evidenceEntry(sample) {
    const entry = { ttftMs: Math.round(sample.ttftMs) }
    if (sample.tokensPerSecond !== undefined) {
      entry.tokensPerSecond = Number(sample.tokensPerSecond.toFixed(3))
    }
    return entry
  }

  /**
   * Evidence for the accounts of ONE hop only, or undefined when none of them
   * was ever measured. Filtering here keeps plan() at O(accounts) lookups and
   * keeps ctx.speedEvidence completely absent on the unevidenced path, so a
   * user with no measurements gets byte-identical ordering.
   *
   * task-13: the LEDGER cold-start fallback for accounts missing from this
   * in-process EWMA table is applied centrally in ranking.js speedScore()
   * (via the normalized ranking-config `speed` map), NOT here. Keeping the
   * merge in one place preserves the explicit-config > EWMA > ledger priority
   * in a single source of truth; do not duplicate a ledger merge into this
   * method or the two copies will diverge on explicit-config precedence.
   * @param {object[]} domain accounts serving the hop's model
   * @returns {Record<string, {ttftMs:number, tokensPerSecond?:number}>|undefined}
   */
  #evidenceFor(domain) {
    if (this.speedEvidence.size === 0) return undefined
    let out
    for (const account of domain) {
      const sample = this.speedEvidence.get(account.id)
      if (!sample) continue
      if (!out) out = {}
      out[account.id] = this.#evidenceEntry(sample)
    }
    return out
  }

  /**
   * Resolve (and memoize) the L2a topology verdict for one provider.
   *
   * A provider with no configured accounts is still resolved so aggregator
   * routes get their implicit single-account / no-account-cooldown treatment.
   * Pure: resolveTopology never mutates its inputs.
   */
  #topologyFor(provider) {
    if (this.topologyByProvider.has(provider)) return this.topologyByProvider.get(provider)
    // Disabled explicit entries remain in the pool for configuration/health
    // visibility, but must not count as a live provider account observation.
    const localAccounts = this.accountsForProvider(provider).filter(account => account.enabled !== false)
    const verdict = resolveTopology(provider, localAccounts, this.topologyOpts)
    this.topologyByProvider.set(provider, verdict)
    return verdict
  }

  /** @returns {object[]} configured (non-implicit) accounts of a provider */
  accountsForProvider(provider) {
    const out = []
    for (const account of this.byId.values()) {
      if (account.implicit) continue
      if (account.provider === provider) out.push(account)
    }
    return out
  }

  /**
   * Build the routeKey consumed by account-health → availability.isCandidate.
   *
   * CONTRACT (横向对齐写死): `{provider, modelId, isVirtual}`. `isVirtual` is
   * true when the provider is a virtual smart copy (group==='smart'), supplied
   * via `virtualProviders`. It MUST be present — availability.isCandidate only
   * rejects `key.isVirtual === true`; omitting it lets a virtual copy slip past
   * §6.2 hard isolation. Explicit `false` for normal routes (still non-virtual).
   */
  #routeKey(provider, modelId) {
    return {
      provider,
      modelId,
      isVirtual: this.virtualProviders?.has(provider) === true,
    }
  }

  /**
   * L2b dispatch gate for one account. Returns true when the account may be
   * attempted. No health registry = legacy isHealthy only (byte-identical).
   */
  #dispatchable(account, hop, now) {
    // Virtual smart copies never enter attempts (§6.2), regardless of health.
    if (this.virtualProviders?.has(account.provider) === true) return false
    // Legacy predicate still applies when present (adapter's cooldown map).
    // E2A on: L2 is the sole authority, so the legacy gate is skipped.
    if (!this.singleCooldown && !this.isHealthy(account.id, now)) return false
    if (!this.accountHealth) return true
    const routeKey = this.#routeKey(account.provider, hop.model)
    // L1 zero-sample allow: unknown normal keys remain dispatchable.
    return isDispatchable(this.accountHealth, account.id, routeKey, now)
  }

  /**
   * Build the ordered attempt list for one request.
   *
   * Implicit mode: one attempt per chain hop, exact legacy behavior.
   * Explicit mode: dedupe hops by model (first occurrence wins, preserving
   * chain priority); for each model order its accounts least-used first,
   * preferring accounts on the hop's route, then skip cooled-down ones.
   *
   * @param {Array<{provider:string, model:string}>} chain
   * @param {number} [now]
   * @returns {Array<{hopIndex:number, hop:{provider:string, model:string}, account:object}>}
   */
  /**
   * @param {Array<{provider:string,model:string}>} chain
   * @param {number} [now]
   * @param {Set<string>|Array<string>} [tierProviders] P2 per-request
   *        layer-1 filter; overrides the constructor-level filter when given.
   * @param {object} [rankingOverride] per-request ranking config
   * @param {object} [opts] per-request planning options
   * @param {boolean} [opts.allowHalfOpenWhenPermitsSpent=false] opt in to
   *        keeping a HALF_OPEN account as an attempt when its single recovery
   *        permit is already spent by an in-flight request. The failed reserve
   *        spends nothing; default off preserves the legacy skip exactly.
   */
  plan(chain, now = Date.now(), tierProviders, rankingOverride, opts) {
    const attempts = []
    const allowHalfOpenWhenPermitsSpent = opts?.allowHalfOpenWhenPermitsSpent === true
    const chosen = tierProviders !== undefined ? tierProviders : this.allowedProviders
    const allowed = chosen instanceof Set ? chosen
      : (Array.isArray(chosen) ? new Set(chosen) : undefined)
    // P2 fix: when routing is active, the second layer must actually consume
    // routingPolicy.weights. Override ranking only for this call; undefined
    // keeps the exact legacy path (省钱链路).
    const rankingCfg = rankingOverride && typeof rankingOverride === 'object'
      ? rankingOverride : this.ranking
    if (!this.configured) {
      chain.forEach((hop, hopIndex) => {
        // P2: layer-1 tier filter. No allowedProviders -> no change at all.
        if (allowed && !allowed.has(hop.provider)) return
        // §6.2: virtual smart copies never become hops.
        if (this.virtualProviders?.has(hop.provider) === true) return
        // L2a: transparent aggregator routes get exactly one implicit account
        // and never receive our account-level cooling. Route health stays at
        // model layer via the isDispatchable hook (account state is bypassed
        // inside account-health for aggregator providers).
        const topology = this.#topologyFor(hop.provider)
        if (topology.transparent) {
          const account = this.byId.get(implicitAccountId(hop.provider, hop.model))
          if (!account) return
          const routeKey = this.#routeKey(hop.provider, hop.model)
          if (this.accountHealth && !isDispatchable(this.accountHealth, account.id, routeKey, now)) return
          // Transparent routes never reserve an account-level permit.
          attempts.push({ hopIndex, hop, account, halfOpenReserved: false })
          return
        }
        const account = this.byId.get(implicitAccountId(hop.provider, hop.model))
        if (!account || !this.#dispatchable(account, hop, now)) return
        let halfOpenReserved = false
        if (this.accountHealth) {
          const state = healthStateOf(this.accountHealth, account.id, now)
          // A spent HALF_OPEN permit normally means one recovery request is
          // already upstream. Opt-in callers may still queue behind it instead
          // of failing the whole request; reserveHalfOpen() returning false
          // consumes nothing, so no second permit is ever spent here.
          if (state === ACCOUNT_STATES.HALF_OPEN) {
            halfOpenReserved = reserveHalfOpen(this.accountHealth, account.id)
            if (!halfOpenReserved && !allowHalfOpenWhenPermitsSpent) return
          }
        }
        // Carry whether THIS attempt owns the permit: an opt-in attempt admitted
        // with a spent permit must never release the in-flight probe's permit.
        attempts.push({ hopIndex, hop, account, halfOpenReserved })
      })
      // task-8: the implicit pool (accounts: []) used to be a pure 1:1 echo of
      // the chain, so `ranking` was dead config for the common case. When
      // ranking is ON and not 'legacy', reorder ONLY the resulting attempts by
      // the shared scorer (cost/speed/tier/load/reliability). Membership,
      // hopIndex, tierProviders filtering, health gating and HALF_OPEN permits
      // are all already decided above and are never touched here.
      // Disabled / legacy returns the exact same array — byte-identical legacy.
      if (rankingCfg?.enabled === true && rankingCfg?.strategy !== 'legacy' && attempts.length > 0) {
        const entries = attempts.map(attempt => ({
          account: attempt.account,
          model: attempt.hop.model,
          attempt,
        }))
        const speedEvidence = this.#evidenceFor(entries.map(entry => entry.account))
        const ordered = rankHopEntriesByScore(entries, rankingCfg, {
          usage: this.usage,
          ...(speedEvidence ? { speedEvidence } : {}),
        })
        // P2: per provider/model ledger evidence (TTFT, output speed,
        // reliability, known cost, cache hit, capability) reorders hop GROUPS
        // on top of the account-level order. No evidence -> stable no-op.
        const hopOrdered = rankHopGroups(ordered, rankingCfg, {
          usage: this.usage, now, onRanked: this.onDecision,
        })
        this.#releaseDroppedPermits(ordered, hopOrdered)
        // The scorer returns the same entry objects in the new order, so each
        // attempt keeps its own hopIndex / hop / halfOpenReserved untouched.
        return hopOrdered.map(entry => entry.attempt)
      }
      return attempts
    }

    const seenModels = new Set()
    chain.forEach((hop, hopIndex) => {
      // P2: layer-1 tier filter (same guard as the implicit branch above).
      if (allowed && !allowed.has(hop.provider)) return
      if (seenModels.has(hop.model)) return
      // §6.2: virtual smart copies never become hops.
      if (this.virtualProviders?.has(hop.provider) === true) return
      seenModels.add(hop.model)
      // L2a §1.4: a transparent aggregator ignores our local account entries;
      // it gets a single implicit account (the whole route) with no account
      // layer. Normal direct providers keep the existing multi-account domain.
      const topology = this.#topologyFor(hop.provider)
      let domain = this.accountsFor(hop.model)
      if (topology.transparent) {
        // A transparent aggregator ignores our local account entries; the
        // whole route IS one account. Ensure the implicit route account exists
        // even when configured accounts claimed this model in the constructor.
        const implicitId = implicitAccountId(hop.provider, hop.model)
        let implicit = this.byId.get(implicitId)
        if (!implicit) {
          implicit = { id: implicitId, provider: hop.provider, models: [hop.model], implicit: true }
          this.#add(implicit)
        }
        domain = [implicit]
      }
      // Keep disabled accounts observable in the pool/health snapshot, but do
      // not let them enter a dispatch plan. The default is enabled for legacy
      // configs and the flag is intentionally only interpreted on explicit
      // account records (implicit hop accounts are always enabled).
      const healthy = domain.filter(a => a.enabled !== false && this.#dispatchable(a, hop, now))
      // P1 (task-9): real measured ttft reaches every scorer. The key is
      // omitted entirely when nothing was measured, so the unevidenced path
      // stays byte-identical to pre-task-9 behavior.
      const speedEvidence = this.#evidenceFor(domain)
      // 1) Historical baseline first (ranking branch or legacy comparator),
      //    byte-for-byte unchanged for unannotated configs.
      let accounts
      if (rankingCfg?.enabled === true && rankingCfg?.strategy !== 'legacy') {
        // Ranking on: layered scoring over the FULL domain (incl. cooled
        // accounts) for stable normalization, then sort only healthy ones.
        accounts = rankAccountsForHop(domain, healthy, hop.model, hop, rankingCfg, {
          usage: this.usage,
          now,
          ...(speedEvidence ? { speedEvidence } : {}),
        })
      } else {
        // Legacy comparator — byte-for-byte identical to pre-ranking behavior.
        accounts = healthy.sort((a, b) => {
          const aPreferred = a.provider === hop.provider ? 0 : 1
          const bPreferred = b.provider === hop.provider ? 0 : 1
          if (aPreferred !== bPreferred) return aPreferred - bPreferred
          const aUsed = this.usage.get(a.id) ?? 0
          const bUsed = this.usage.get(b.id) ?? 0
          return aUsed - bUsed
        })
      }
      // 2) v2.24 pool strategies: reorder ONLY the hop-provider subsequence;
      //    null (no annotation there) keeps the baseline exactly as computed.
      const poolOrdered = poolStrategyOrder(accounts, domain, hop, rankingCfg, this.usage, speedEvidence, hop.model)
      if (poolOrdered) accounts = poolOrdered
      for (const account of accounts) {
        // L2b §2.2: a HALF_OPEN account may receive at most one real user
        // request per plan(). Consume the permit here; no probe requests are
        // sent — this attempt IS the real request that proves recovery.
        let halfOpenReserved = false
        if (this.accountHealth && !topology.transparent) {
          const state = healthStateOf(this.accountHealth, account.id, now)
          // Same opt-in escape hatch as the implicit branch: with a spent
          // recovery permit the account stays in the attempt list (no extra
          // permit is spent) instead of starving every concurrent request.
          if (state === ACCOUNT_STATES.HALF_OPEN) {
            halfOpenReserved = reserveHalfOpen(this.accountHealth, account.id)
            if (!halfOpenReserved && !allowHalfOpenWhenPermitsSpent) continue
          }
        }
        attempts.push({
          hopIndex,
          // The account's provider is authoritative: one route = one key.
          hop: { provider: account.provider, model: hop.model },
          account,
          // Only a real reservation may be given back on ABORTED; a transparent
          // route or an opt-in queued attempt owns no permit.
          halfOpenReserved,
        })
      }
    })
    // P2 (decision 2): a CONFIGURED chain is also ordered by per provider/model
    // ledger evidence — not only reordered inside its original hop sequence.
    // The account-level order computed above is preserved INSIDE each hop
    // group; this step only orders the hop groups themselves. Hard `priority`
    // stays a user intent layer (see rankHopGroups). No evidence -> stable.
    if (rankingCfg?.enabled === true && rankingCfg?.strategy !== 'legacy' && attempts.length > 0) {
      const entries = attempts.map(attempt => ({
        account: attempt.account,
        model: attempt.hop.model,
        attempt,
      }))
      const ordered = rankHopGroups(entries, rankingCfg, {
        usage: this.usage, now, onRanked: this.onDecision,
      })
      this.#releaseDroppedPermits(entries, ordered)
      return ordered.map(entry => entry.attempt)
    }
    return attempts
  }

  /**
   * Hand back HALF_OPEN permits reserved for attempts the final hop order
   * dropped (open rate-limit window, proven-dead eviction). plan() reserves
   * before ranking and a dropped attempt never reaches the adapter, so nobody
   * else could release it and the account would stay HALF_OPEN at zero permits.
   */
  #releaseDroppedPermits(entries, keptEntries) {
    if (!this.accountHealth) return
    const kept = new Set(keptEntries)
    for (const entry of entries) {
      if (kept.has(entry) || entry?.attempt?.halfOpenReserved !== true) continue
      try {
        releaseHalfOpen(this.accountHealth, entry.attempt.account.id)
      } catch { /* planning is never allowed to throw for bookkeeping */ }
    }
  }
}

export default AccountPool
