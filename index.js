/**
 * dsh-smart-provider — Host plugin entry.
 *
 * Registers the `smart` meta-provider via ctx.llm.registerAdapter().
 * UX pass 2026-11-23: beginner-first settings section — plain-language first
 * screen, all editing via structured controls (no JSON in the UI at any level);
 * host commands: honest registration status + credential-name listing.
 * IMPORTANT: do NOT add a `smart:` block under llm-pi-ai.providers in
 * cordis.patch.yml — doing both triggers DUPLICATE_ADAPTER (方案盲点审查 §11.2).
 */

import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Config } from './schema.js'
import { yaml } from './registry/registry-lib.mjs'
import { SmartAdapter, isFreeRoute, declaredFreeEvidence } from './lib/adapter.js'
import { buildAutoChain, migrateChainKeys, normalizeExcludedModels } from './lib/chains.js'
import { buildHopEvidence } from './lib/hop-evidence.js'
import { countTaskSamples } from './lib/task-weights.js'
import { implicitAccountId } from './lib/account-pool.js' // P1: same hop key as the speed-evidence table
import { CostMeter } from './lib/cost-meter.js'
import { createDecisionLog } from './lib/decision-log.js'
import { loadLedgerWindow } from './lib/ledger-store.js'
import { tokenTotalsObject } from './lib/ledger-snapshot.js'
import { buildHealthDeps } from './lib/health-setup.js' // L7: three-layer health power-on (default-on, opt-out)
import { hydrateHealthEvidence } from './lib/health-persistence.js' // task-6: cold-start replay of persisted health evidence
import { createProbe } from './lib/probe.js' // task-107: minimal real probe replaces name guessing
import { buildHealthSnapshot } from './lib/health-snapshot.js' // frozen accountHealth() wire shape (pure)
import { buildPositionSnapshot } from './lib/position-snapshot.js' // frozen modelPositions() wire shape (pure)
import { SmartProviderRemote, readCostStats } from './lib/remote.js'
import { readStatsState, clearStatsState } from './lib/stats-state.js' // CF-1: statistics start marker (ledger is never truncated)
import { normalizeResetPolicy, executeReset, effectiveMaxLevel, shouldAutoReset } from './lib/stats-reset.js' // P0: statistics reclaim policy (decision-neutral)
import { costStatsCacheSize } from './lib/cost-stats.js'
import {
  normalizeRankingConfig, DEFAULT_RANKING_CONFIG, RANKING_STRATEGIES, RANKING_CONFIG_SCHEMA,
  ACCOUNT_RANKING_FIELDS, PRICE_FIELD_REGISTRY, PRICE_FALLBACKS, DEFAULT_TOKEN_MIX,
  observedTokenMix, // P1: cold-start token mix from the real ledger
  observedReliability, // D1/D2: cold-start reliability evidence from the same ledger
  observedSpeed, // task-13: cold-start speed evidence from the same ledger
  observedSpeedSla, // speed SLA calibrated from the same ledger's ttft quantiles
  normalizeSpeedSla, // validate/merge a user or evidence SLA (band ordering)
  hasSlaValues, // shared "does this SLA object carry a usable field" predicate
  observedOutcomes, // fallback ordering: per-route success/failure history
  filterRecentRows, // configurable evidence window shared by all recency signals
  resolveEvidenceWindowDays, // clamp ranking.evidenceWindowDays to a sane day count
  dropRequestLevelFailures, // remove request-level failure rows before evidence re-read
  observedCacheShare, // D3: per-account cache-read share of prompt tokens
  observedAccountAttempts, // v2.24: per-account attempt/429/cooldown dimensions
  publicRankingView, // smart-status: strip internal evidence maps before JSON
} from './lib/ranking.js'

/**
 * Cordis service injection (root cause of the previous `failed` plugin state:
 * ReflectService throws "cannot get property \"llm\" without inject").
 *
 * ONLY `llm` is a hard requirement. The router merely *optionally* uses
 * sessions (hop records), commands (read-only host commands) and credentials
 * (credential NAME listing); declaring them here made the whole plugin refuse
 * to load in a lean profile that provides none of them — a headless E2E failed
 * with "pending (waiting for service: credentials)" and then NO_ADAPTER. Those
 * three are read through ctx.get() at use time instead (see optionalService).
 */
export const inject = ['llm']

/**
 * Fallback cadence for re-reading the LIVE provider registry. Event-driven
 * refresh (llm/adapters-updated, llm/models-updated) is primary; this timer only
 * covers providers that refresh their own catalog without emitting either event
 * (e.g. dsh-opencode-go's registration.replace()). Idempotent overwrite, unref'd.
 */
export const DISCOVERY_REFRESH_MS = 60_000

/** Accept either a provider object ({id,...}) or a bare id string. */
function strId(entry) {
  if (typeof entry === 'string') return entry
  return entry && typeof entry === 'object' ? (entry.id ?? entry.key ?? '') : ''
}

/**
 * Sweep the live registry for routable models — one provider at a time.
 *
 * A provider whose adapter is not registered throws from listModels()
 * ("no adapter registered for provider X"). The first version awaited that call
 * inside ONE try/catch wrapped around the whole loop, so a single such provider
 * aborted the sweep: adapter.routes was never assigned and reconfigure() never
 * ran, leaving the auto chain empty for the whole session (observed live with
 * trae-enterprise / qoder-global / workbuddy-global / trae-global). Failure is
 * per-provider now: the healthy part of the registry still yields routes.
 *
 * Pure and exported so this resilience contract is verifiable without a Host —
 * the only inputs are the two registry accessors.
 *
 * @param {() => Array<string|{id?:string}>} listProviders registry accessor
 * @param {(provider: string) => Promise<Array<string|{id:string}>>} listModels
 * @returns {Promise<{routes: Array<{provider: string, models: Array<string|object>}>, skipped: string[]}>}
 */
export async function collectProviderRoutes(listProviders, listModels) {
  let providers = []
  try { providers = listProviders?.() ?? [] } catch { providers = [] }
  const routes = []
  const skipped = []
  for (const entry of Array.isArray(providers) ? providers : []) {
    const provider = strId(entry)
    if (!provider || provider === 'smart') continue // never route to itself
    let listed
    try {
      listed = await listModels?.(provider)
    } catch {
      skipped.push(provider) // no adapter / provider error: skip, keep sweeping
      continue
    }
    const models = Array.isArray(listed)
      ? listed.map(m => (typeof m === 'string' ? m : m && typeof m === 'object' ? m : null)).filter(Boolean)
      : []
    if (models.length) routes.push({ provider, models })
  }
  return { routes, skipped }
}

/** Runtime-editable configuration schema (single source of truth in schema.js). */
export { Config }

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} config
 */
export function apply(ctx, config = Config({})) {
  const runtime = ctx.llm
  if (!runtime?.registerAdapter || !runtime?.stream) {
    throw new Error('dsh-smart-provider requires ctx.llm with registerAdapter() and stream()')
  }

  /**
   * Read an optional cordis service without making it a load dependency.
   * `ctx.<name>` throws when the name is not injected, so `ctx.get()` is the
   * only supported way to probe for one. A missing service degrades to
   * undefined and every call site below already tolerates that.
   * @param {string} name service name
   * @returns {() => any} lazy getter
   */
  const optionalService = name => () => {
    try { return ctx.get?.(name) } catch { return undefined }
  }
  const getSessions = optionalService('sessions')
  const getCommands = optionalService('commands')
  const getCredentials = optionalService('credentials')

  // Volatile fields are filled by the loader at activation; a direct Config({})
  // (tests, or an unconfigured row) returns schemastery marker objects for
  // them, so coerce defensively rather than trusting their runtime type.
  // Volatile fields arrive from the Loader as `{get()}` refs, never as the
  // raw value. Reading the ref itself makes normalizeChains() see `[['get',
  // fn]]`, drop every hop and fall back to DEFAULT_CHAINS ({smart: []}), and
  // makes normalizeRankingConfig() silently discard the configured ranking
  // (task-44 root cause). Unwrap first, then coerce defensively. Retained for
  // the `loader/volatile-update` handler below, which rebuilds in place.
  const unwrap = v => v && typeof v.get === 'function' ? v.get() : v
  // Cost settings are volatile, so their coercion lives in ONE place that the
  // loader/volatile-update handler re-runs - freezing the activation-time
  // values here is exactly how a costDir/costEnabled edit silently did nothing.
  const readCostConfig = () => {
    const rawCostDir = unwrap(config.costDir)
    const rawCostBatchSize = unwrap(config.costBatchSize)
    const rawFlushInterval = unwrap(config.costFlushIntervalMs)
    return {
      dir: typeof rawCostDir === 'string' && rawCostDir ? rawCostDir : undefined,
      batchSize: Number.isFinite(rawCostBatchSize) ? rawCostBatchSize : 16,
      flushIntervalMs: Number.isFinite(rawFlushInterval) ? rawFlushInterval : 2000,
      enabled: unwrap(config.costEnabled) !== false,
    }
  }
  /** Build the ledger writer for one cost config (same shape as before). A
   *  disabled meter still accepts records but never writes them. */
  const createMeter = cost => {
    const next = new CostMeter({
      dir: cost.dir,
      batchSize: cost.batchSize,
      flushIntervalMs: cost.flushIntervalMs,
      onError: error => ctx.logger?.warn?.('dsh-smart-provider: cost write failed: %o', error),
    })
    if (!cost.enabled) next.record = () => {}
    return next
  }
  const initialCost = readCostConfig()
  // Reassignable on purpose: a cost* hot update REPLACES the writer (its
  // private dir-readiness cache is bound to the constructor's dir), so the
  // adapter and the ledger readers must follow the CURRENT instance rather
  // than a stale activation-time capture.
  let meter = createMeter(initialCost)
  // Shadow decision log (docs/design/scoring-accuracy.md): one bounded,
  // content-free JSONL line per routing decision holding the scored candidate
  // set. `dir` is a getter so a hot costDir edit moves it with the ledger. No
  // config switch: it is the evidence the scoring accuracy work needs, it is
  // size-capped (10 MiB + one rotated generation) and holds no prompt text.
  const decisionLog = createDecisionLog({
    dir: () => meter.dir,
    onError: error => ctx.logger?.warn?.('dsh-smart-provider: decision log write failed: %o', error),
  })
  // Default costDir ('') resolves to the SAME directory the meter writes. It
  // used to stay undefined, so `dir ? readLedgerRows(dir) : []` silently
  // skipped the whole ledger-evidence family on every default install.
  const dir = initialCost.dir ?? meter.dir

  // Coerce the unwrapped volatile values to the shapes adapter/pool expect.
  const rawChains = unwrap(config.chains)
  // SPEC §5: the legacy default model key `auto` must become `smart` before
  // the table reaches the adapter, or withTierChains derives no default tier
  // and listModels silently skips the configured chain. Composite keys are
  // dropped by migrateChainKeys (parse-time compatibility only).
  const migratedChains = rawChains && typeof rawChains === 'object' && !Array.isArray(rawChains)
    && !Object.hasOwn(rawChains, 'meta')
    ? migrateChainKeys(rawChains) : undefined
  // An empty result (all keys legacy-invalid) counts as unconfigured, so live
  // discovery may still build the default `smart` chain.
  const chains = migratedChains && Object.keys(migratedChains).length > 0
    ? migratedChains : undefined
  const rawAccounts = unwrap(config.accounts)
  const accounts = Array.isArray(rawAccounts) ? rawAccounts : undefined
  const excludedModels = normalizeExcludedModels(unwrap(config.excludedModels))

  // Expose the REAL cost ledger to the settings client over a typed @Remote
  // service (`smartProvider/cost`). Same read path/口径 as the smart-cost host
  // command; the client mounts the matching contribution and renders these
  // numbers directly — no invented empty state, no client-side JSONL parsing.
  // Read through the LIVE meter, so a hot costDir edit moves the reader with
  // the writer instead of leaving the settings page on the old ledger.
  // CF-1: `since` is an optional ISO/epoch cutoff. Passing undefined keeps the
  // legacy call shape byte-for-byte; clearStats() stores the marker separately.
  const statsReader = since => readCostStats(meter.dir, { since })
  // L5b: live availability registry reader — adapter is constructed below, so
  // read it lazily at call time. projectStatus() (L1 availability.js) merges
  // ledger + #recordHop session signals (workbuddy routes don't write cost.jsonl).
  const registryReader = () => adapter?.availabilityRegistry
  // task-107: lazy probe reader (adapter constructed below with adapter.probe).
  // Account health / cooldown snapshot reader. LAZY for the same reason as the
  // two readers above: `adapter` is constructed further down, so evaluating any
  // of this eagerly would capture undefined and freeze the settings section on
  // an empty snapshot for the whole session. The closure reads the raw inputs at
  // call time and hands them to the pure builder — no derivation happens here.
  const healthReader = () => {
    const pool = adapter?.accountPool
    const accounts = []
    if (pool?.byId instanceof Map) {
      for (const a of pool.byId.values()) {
        accounts.push({
          id: a.id,
          provider: a.provider,
          models: a.models ?? [],
          // Chain-hop derived accounts are named `hop:<provider>/<model>` by
          // AccountPool.implicitAccountId(); the UI shows them as implicit.
          implicit: typeof a.id === 'string' && a.id.startsWith('hop:'),
        })
      }
    }
    return buildHealthSnapshot({
      enabled: adapter?.health !== undefined,
      accountHealth: adapter?.accountHealth,
      cooldowns: adapter?.cooldowns,
      // E2A2: thread the opt-in through to mergeCooldown's 4th arg so the
      // frozen wire snapshot reads the L2-only authority on the on-branch.
      singleCooldown: adapter?.healthSingleCooldown,
      usage: pool?.usage,
      accounts,
      availabilityRegistry: adapter?.availabilityRegistry,
      now: Date.now(),
    })
  }
  // modelPositions() snapshot reader. LAZY for the same reason as healthReader:
  // `adapter` and the effective overrides are built further down, so an eager
  // read would freeze the per-model table on empty for the whole session. The
  // overrides are the SAME map layer-1 routing consumes (withRouting() merges
  // the file reader at index.js:238-256 UNDER explicit config), so the table
  // cannot disagree with the routing it describes. Pure builder; no I/O here.
  const positionReader = () => {
    return buildPositionSnapshot({
      routes: adapter?.routes,
      overrides: unwrap(ranking?.routing)?.positionOverrides ?? userPositionOverrides,
    })
  }
  // Kept as a handle: a cost* hot update repoints its ledger directory too.
  // stats-state readers stay DIRECT here (never config/volatile-update): a
  // statistics start is a user action, not a setting. They take the live
  // meter.dir at call time so a costDir hot edit moves marker + ledger together.
  const statsStateReader = stateDir => readStatsState(stateDir)
  const statsStateWriter = stateDir => clearStatsState(stateDir)
  const remote = new SmartProviderRemote(
    ctx, statsReader, dir, registryReader, () => adapter?.probe, healthReader,
    statsStateReader, statsStateWriter, positionReader,
    () => meter.dir, () => unwrap(config.statsReset),
  )
  // P0 auto reclaim: nonblocking, decision-neutral L1 cache clear only.
  let lastStatsResetAt = null
  const maybeAutoReset = reason => {
    const policy = normalizeResetPolicy(unwrap(config.statsReset))
    const decision = shouldAutoReset(policy, {
      cacheEntries: costStatsCacheSize(),
      lastResetAt: lastStatsResetAt,
      busy: false,
      now: Date.now(),
    })
    if (!decision.run) return
    lastStatsResetAt = Date.now()
    const result = executeReset({
      level: effectiveMaxLevel(policy, decision.effectiveLevel),
      dir: meter.dir,
      reason,
      triggerTypes: decision.triggerTypes,
      policy,
      onWarn: message => ctx.logger?.warn?.('%s', message),
    })
    void result.eventPromise
  }
  queueMicrotask(() => maybeAutoReset('activation'))

  // ranking is volatile: normalize defensively (Config({}) in tests yields
  // schemastery markers for volatile paths, so never trust the raw type).
  // P2: routing is a separate opt-in config; normalizeRankingConfig() keeps
  // only its own fields, so attach routing explicitly. Accept both the nested
  // ranking.routing convention and the top-level Config.routing field.
  // User-specific position overrides (thrifty/swift) live in a USER file,
  // never in the shipped product default — a different user has no such
  // model, so baking it in would repeat the P1 "my配比 for everyone" bug.
  const PKG_DIR = dirname(fileURLToPath(import.meta.url))
  /** Read the overrides block out of ONE registry YAML (missing/broken -> {}). */
  const readOverridesFile = path => {
    if (!existsSync(path)) return {}
    try {
      const doc = yaml.parse(readFileSync(path, 'utf8'))
      return doc && typeof doc.overrides === 'object' && !Array.isArray(doc.overrides) ? doc.overrides : {}
    } catch { return {} }
  }
  // Same 口径 as registry-lib.mjs's custom-routes: the USER file wins and the
  // SHIPPED product template is the fallback - never the other way round.
  // Previously only the .user.yaml was read, so a build that ships a template
  // (registry/position-overrides.yaml) saw its content vanish silently. Both
  // empty -> {} exactly as before, so an unconfigured install is unchanged.
  const readPositionOverrides = () => {
    const user = readOverridesFile(join(PKG_DIR, 'registry', 'position-overrides.user.yaml'))
    if (Object.keys(user).length) return user
    return readOverridesFile(join(PKG_DIR, 'registry', 'position-overrides.yaml'))
  }
  const userPositionOverrides = readPositionOverrides()
  const withRouting = cfg => {
    const out = normalizeRankingConfig(cfg)
    const raw = cfg && typeof cfg === 'object' ? cfg : {}
    const userRouting = raw.routing && typeof raw.routing === 'object' ? raw.routing : unwrap(config.routing)
    if (userRouting && typeof userRouting === 'object') {
      out.routing = userRouting // explicit user choice always wins
    } else if (!cfg || Object.keys(raw).length === 0) {
      // No user ranking config at all -> the shipped cost-first two-layer
      // routing default. Users who configured ranking keep their own behavior.
      out.routing = DEFAULT_RANKING_CONFIG.routing
    } else {
      // Explicit top-level ranking config WITHOUT routing: follow the user's
      // own strategy for routing too. The adapter scores accounts from routing
      // weights (adapter.js:1532-1539), so injecting the shipped cost-first
      // default here would silently turn an explicit `balanced` (or any other
      // preset) into cost-first for scoring while the chain stays balanced.
      const preset = RANKING_STRATEGIES.find(s => s.id === out.strategy)
      const weights = preset?.weights ?? (out.strategy === 'custom' ? out.weights : DEFAULT_RANKING_CONFIG.weights)
      out.routing = {
        ...DEFAULT_RANKING_CONFIG.routing,
        strategy: out.strategy,
        weights: { ...weights },
      }
    }
    // Merge user's position overrides (file) UNDER explicit config so cordis
    // ranking.routing.positionOverrides, if present, still wins.
    if (Object.keys(userPositionOverrides).length) {
      out.routing = {
        ...(out.routing ?? {}),
        positionOverrides: { ...userPositionOverrides, ...(out.routing?.positionOverrides ?? {}) },
      }
    }
    // P0-2: two-layer routing is default-ON (the UI promises it). normalizeRankingConfig()
    // drops `routing`, and the raw user block / override merge above can lack
    // `enabled` — adapter.js:278 then silently sends a configured user to legacy.
    // Restore enabled:true for every shape EXCEPT an explicit enabled:false.
    if (userRouting?.enabled !== false) {
      out.routing = { ...(out.routing ?? DEFAULT_RANKING_CONFIG.routing), enabled: true }
    }
    return out
  }
  const ranking = withRouting(unwrap(config.ranking))

  // L7 power-on: health is default-ON (user intent = "自动正确管理"); an
  // explicit opt-out returns undefined and SmartAdapter takes its exact legacy
  // path. The shared registries are the SAME objects L5's registryReader reads.
  const health = buildHealthDeps(config)
  // Native effort control labels: read the host's active UI locale (settings
  // namespace `locale`, field `preference`) so the composer Effort row shows
  // Chinese only in a zh UI and English everywhere else. describe() is
  // synchronous and optional — a lean profile simply falls back to en.
  const readUiLocale = () => {
    try {
      const settings = optionalService('settings')
      const row = settings?.describe?.({ redactSecrets: true })?.find?.(d => d?.ns === 'locale')
      return typeof row?.value?.preference === 'string' ? row.value.preference : undefined
    } catch { return undefined }
  }
  const adapter = new SmartAdapter({
    runtime,
    chains,
    accounts,
    ranking,
    locale: readUiLocale(),
    decisionLog,
    defaultEffort: unwrap(config.defaultEffort),
    // P0-1: thread the user's per-attempt timeout through. timeoutMs is a
    // volatile field, so unwrap its {get()} ref first (same as defaultEffort).
    // fallbackMaxAttempts bounds the last-resort round the same way;
    // fallbackBudgetMs bounds how long that round may take in wall-clock time.
    config: {
      timeoutMs: unwrap(config.timeoutMs),
      fallbackMaxAttempts: unwrap(config.fallbackMaxAttempts),
      fallbackBudgetMs: unwrap(config.fallbackBudgetMs),
    },
    // Lazy bridge: only the hop record (P0-3) needs sessions, so the adapter
    // keeps working when the profile has no sessions service.
    sessions: { get: id => getSessions()?.get?.(id) },
    meter,
    logger: ctx.logger,
    health,
    excludedModels,
  })

  // task-107: Host-side minimal probe. Shares the SAME availabilityRegistry
  // as the health layers, so a verdict immediately feeds billingTier/free-zone
  // projection. config-channel-fix's SmartProviderRemote.probeModels reads
  // this lazily; no new inject/namespace, no probe fired at construction.
  adapter.setProbe(createProbe({
    runtime,
    availabilityRegistry: adapter.availabilityRegistry,
    // Persistent cache next to cost.jsonl; never in the user's config file.
    // Resolved per use so a hot costDir edit moves it with the ledger.
    cacheFile: () => join(meter.dir, 'probe-cache.jsonl'),
    warn: message => ctx.logger?.warn?.(message),
  }))

  const handle = runtime.registerAdapter(['smart'], adapter)

  // task-6 cold-start hydration: the registries buildHealthDeps() created start
  // empty, so a reload used to erase every proven route verdict (HEALTHY /
  // DEGRADED / DEPRECATED, free-vs-metered billing confidence) and every account
  // cooldown/streak. Replay the persisted evidence once from cost.jsonl +
  // probe-cache.jsonl (read-only, bounded tail window).
  // Fire-and-forget inside ctx.effect: apply() is synchronous and activation must
  // never wait for disk. If a real request wins the race, the replay's
  // timestamp/updatedAt guard keeps that newer live evidence — the hydration
  // skips rows older than what the registry already holds. health === undefined
  // (user opted out) skips hydration entirely; nothing is even opened.
  if (health) {
    ctx.effect(() => {
      void hydrateHealthEvidence({
        dir,
        health,
        info: message => ctx.logger?.info?.('%s', message),
        warn: message => ctx.logger?.warn?.('%s', message),
      })
      return () => {}
    }, 'dsh-smart-provider.health-hydration')
  }

  // P1 single-chain: single source of truth for the live adapter state. The
  // ledger-mix injection (sync effect) and async chain discovery BOTH call
  // adapter.reconfigure(), which is a FULL replacement — writing a partial
  // snapshot captured at apply() time lets the later one silently erase the
  // earlier one's work. Each effect updates only its own piece here, then both
  // commit the merged full state, so the final state always holds both.
  let lateChains = chains
  // Mutable mirror of the USER-configured chains. Discovery must consult the
  // current value, not the activation snapshot: clearing chains in settings
  // makes the plugin unconfigured again, and the startup guard would otherwise
  // keep suppressing auto-discovery for the rest of the session.
  let userChains = chains
  let lateAccounts = accounts
  let lateExcludedModels = excludedModels
  let lateRanking = ranking
  const commitLateState = (extra = {}) => {
    // `extra` lets the volatile-update path carry its own defaultEffort/
    // timeoutMs while still inheriting the merged chains + accounts + ranking.
    adapter.reconfigure({ chains: lateChains, accounts: lateAccounts, ranking: lateRanking, excludedModels: lateExcludedModels, ...extra })
  }
  // Volatile edits re-derive values from raw config; reconcile them with the
  // late state so a settings-page edit cannot silently erase the discovered
  // smart chain or the ledger-injected mix. User authority always wins;
  // otherwise keep the derived pieces. Kept as helpers so the handler stays a
  // thin orchestrator.
  const reconcileChainsForVolatile = (nextChains, chainsEdited = false) => {
    if (chainsEdited) {
      // An explicit chains edit is authoritative, including an empty result
      // ({} / all-invalid keys): that means "back to auto-discovery", so drop
      // the old chain instead of silently keeping it for this session.
      userChains = nextChains
      lateChains = nextChains
      return lateChains
    }
    if (nextChains) lateChains = nextChains // explicit user config wins
    // else keep the derived smart chain (do NOT regress to undefined)
    return lateChains
  }
  const reconcileAccountsForVolatile = nextAccounts => {
    if (nextAccounts) lateAccounts = nextAccounts // explicit user config wins
    // else keep the current accounts (do NOT regress to the startup snapshot)
    return lateAccounts
  }
  /**
   * Resolve the user's explicit speed SLA. Only a USABLE object counts as
   * explicit: it must carry at least one positive field (hasSlaValues) AND
   * survive normalizeSpeedSla's band-order validation. An object with no
   * usable field at all ({} / null / all-invalid types) means "not configured"
   * and stays silent; only a present-with-fields-but-invalid object warns.
   * An invalid object must NOT suppress the ledger calibration — the old
   * predicate did exactly that, so the user got neither their config nor the
   * evidence.
   */
  const speedSlaConfig = () => {
    const raw = unwrap(config.ranking)?.speedSla
    if (!hasSlaValues(raw)) return { raw, present: false, explicit: false }
    return { raw, present: true, explicit: normalizeSpeedSla(raw) !== undefined }
  }
  const hasExplicitSpeedSla = () => speedSlaConfig().explicit
  const reconcileRankingForVolatile = freshRanking => {
    const raw = unwrap(config.ranking)
    const rawMix = raw && typeof raw === 'object' ? raw.tokenMix : undefined
    const explicitMix = !!rawMix && typeof rawMix === 'object'
      && PRICE_FIELD_REGISTRY.some(field => Number.isFinite(rawMix[field.key]) && rawMix[field.key] >= 0)
    // D1/D2: an explicitly configured per-account reliability map outranks the
    // ledger-derived reliabilityEvidence (same precedence as normalizeRankingConfig).
    const explicitReliability = !!(raw && typeof raw === 'object' && raw.reliability
      && typeof raw.reliability === 'object')
    // task-13: an explicitly configured speed map outranks the ledger-derived
    // speedEvidence, same precedence as normalizeRankingConfig.
    const explicitSpeed = !!(raw && typeof raw === 'object' && raw.speed
      && typeof raw.speed === 'object')
    const carryMix = !explicitMix && !!lateRanking?.effectiveMix
    const carryReliability = !explicitReliability && !!lateRanking?.reliabilityEvidence
    const carrySpeed = !explicitSpeed && !!lateRanking?.speedEvidence
    // Speed SLA calibration is ledger-derived and never user-configurable; a
    // settings edit must not erase it, and an explicit user SLA always wins.
    const carrySpeedSla = !hasExplicitSpeedSla() && !!lateRanking?.speedSlaEvidence
    // Fallback outcome history is derived from the ledger and has no user
    // counterpart, so it is ALWAYS carried (a settings edit must not erase it).
    const carryOutcome = !!lateRanking?.outcomeEvidence
    // D3 cache-share evidence has no user counterpart either: always carried.
    const carryCacheShare = !!lateRanking?.cacheShareEvidence
    // P2 hop evidence is ledger-derived too: a settings edit must not erase it.
    const carryHopEvidence = !!lateRanking?.hopEvidence
    if (!carryMix && !carryReliability && !carrySpeed && !carrySpeedSla && !carryOutcome
      && !carryCacheShare && !carryHopEvidence) {
      return freshRanking // user wins / nothing to carry
    }

    let next = freshRanking
    if (carryMix) {
      // Strip withRouting's materialized default tokenMix so the carried
      // effectiveMix keeps working (same treatment as the ledger injection).
      const { tokenMix: _defaultMix, ...rest } = next
      next = { ...rest, effectiveMix: lateRanking.effectiveMix }
    }
    if (carryReliability) next = { ...next, reliabilityEvidence: lateRanking.reliabilityEvidence }
    if (carrySpeed) next = { ...next, speedEvidence: lateRanking.speedEvidence }
    if (carrySpeedSla) next = { ...next, speedSlaEvidence: lateRanking.speedSlaEvidence }
    if (carryOutcome) next = { ...next, outcomeEvidence: lateRanking.outcomeEvidence }
    if (carryCacheShare) next = { ...next, cacheShareEvidence: lateRanking.cacheShareEvidence }
    if (carryHopEvidence) next = { ...next, hopEvidence: lateRanking.hopEvidence }
    return next
  }

  // P1 stage 3: cold-start token-mix back-feed from the REAL ledger (SPEC C5).
  // One-shot, fire-and-forget inside ctx.effect: the ledger is read ONCE at
  // activation, never per request. A user who explicitly configured tokenMix
  // keeps it (raw config, not the normalized default from withRouting).
  const hasExplicitTokenMix = () => {
    const raw = unwrap(config.ranking)?.tokenMix
    return !!raw && typeof raw === 'object'
      && PRICE_FIELD_REGISTRY.some(field => Number.isFinite(raw[field.key]) && raw[field.key] >= 0)
  }
  // task-13: explicit speed config wins over ledger-derived speedEvidence.
  const hasExplicitSpeed = () => {
    const raw = unwrap(config.ranking)
    return !!(raw && typeof raw === 'object' && raw.speed && typeof raw.speed === 'object')
  }
  let ledgerEvidenceInjected = false
  ctx.effect(() => {
    if (ledgerEvidenceInjected) return () => {}
    ledgerEvidenceInjected = true
    // The ledger is read ONCE at activation, OFF the activation path: a 70MB+
    // file must not block the host for hundreds of milliseconds. `cancelled`
    // stops a late injection after dispose (hot reload while parsing).
    let cancelled = false
    void (async () => {
      try {
        // D1/D2 + task-13: read the ledger ONCE and derive all signals from the
        // SAME rows. Each signal is independent: an explicit user config for one
        // (tokenMix / speed) blocks only that injection, never the others.
        //
        // The reader is INCREMENTAL and window-bounded: daily shards, persisted
        // offsets and an hourly aggregate snapshot mean a normal start only reads
        // the new tail. Token mix is still a FULL-HISTORY aggregate (running
        // totals are kept across reloads), so this does not change its口径.
        const windowDays = resolveEvidenceWindowDays(unwrap(config.ranking)?.evidenceWindowDays)
        const windowMs = windowDays * 86_400_000
        const loaded = dir
          ? await loadLedgerWindow(dir, { now: Date.now(), windowMs })
          : {
            rows: [], tokenTotals: null, tokenSamples: 0,
            diagnostics: { mode: 'empty', reason: null, files: 0, bytesRead: 0, rowsRead: 0, windowRows: 0, totalRows: 0, truncated: false },
          }
        if (cancelled) return
        const { rows, diagnostics } = loaded
        if (diagnostics.truncated) {
          ctx.logger?.warn?.(
            'dsh-smart-provider: ledger file exceeds the read cap; only a tail was read (older evidence is ignored)',
          )
        }
        ctx.logger?.info?.(
          'dsh-smart-provider: ledger read mode=%s reason=%s files=%d windowRows=%d totalRows=%d bytes=%d window=%dd',
          diagnostics.mode, diagnostics.reason ?? '-', diagnostics.files, rows.length,
          diagnostics.totalRows, diagnostics.bytesRead, windowDays,
        )
        // RECENCY: outcome history, reliability, speed and the speed SLA answer
        // "how is this route doing NOW", so they must not be held hostage by
        // week-old rows (one route's 87 successes ended 6 days ago and still led
        // the paid group). The window is configurable in DAYS; token mix remains
        // an aggregate over the full ledger.
        const recentRows = filterRecentRows(rows, { maxAgeMs: windowMs })
        // Request-level failures (the same signature on >=4 providers inside ONE
        // request) are not per-route evidence: drop them before reliability /
        // outcome aggregation. Historical rows have unique request ids, so this
        // is a no-op on old ledgers.
        const evidenceRows = dropRequestLevelFailures(recentRows)
        // C5: token mix is derived from the WHOLE ledger's running totals (the
        // incremental reader keeps them across launches). The 20-sample gate is
        // the same one observedTokenMix applies to a raw row array.
        const mix = hasExplicitTokenMix() || loaded.tokenSamples < 20
          ? null
          : observedTokenMix(tokenTotalsObject(loaded.tokenTotals))
        // window: 0 -> every recent row. The old per-call last-200 slice could be
        // filled by one historical storm (185 one-row accounts), leaving the main
        // route below minSamples and silently nulling this evidence.
        const rel = observedReliability(evidenceRows, { window: 0 })
        // HONESTY: ~99.98% of the ledger's effective speed samples belong to a
        // single account (hop:x-opencode-free/hy4-flash-free). This evidence is
        // an observation, NOT a global provider-speed capability claim.
        const speed = hasExplicitSpeed() ? null : observedSpeed(evidenceRows, { window: 0 })
        // Speed SLA: calibrate the ttft bands to THIS workload's quantiles. A
        // VALID user-configured SLA always wins. An object with usable fields but
        // invalid band ordering is reported and ignored so it can never silently
        // suppress the calibration; an empty/all-invalid-type object is simply
        // "not configured" and stays silent.
        // LOAD-LEVEL evidence, not a provider capability claim (see ranking.js).
        const userSla = speedSlaConfig()
        if (userSla.present && !userSla.explicit) {
          ctx.logger?.warn?.(
            'dsh-smart-provider: ignoring invalid ranking.speedSla %o (need finite positive thresholds with fastMs < normalMs < extremeMs and fastTps > normalTps > 0); falling back to ledger-calibrated or default speed thresholds',
            userSla.raw,
          )
        }
        const sla = userSla.explicit ? null : observedSpeedSla(evidenceRows)
        // Diagnostics only (never routing/scoring): tell "no ledger yet" (normal,
        // silent) apart from "the recent window has too few usable ttft samples",
        // which is why the SLA silently stays at the default bands.
        // 200 mirrors observedSpeedSla's default minSamples; its signature and
        // behaviour stay untouched.
        if (!userSla.explicit && sla === null && recentRows.length > 0) {
          const usableTtft = recentRows.reduce((count, row) => {
            if (!row || typeof row !== 'object') return count
            const code = row.failure_code
            if (code != null && code !== '') return count // failures are never speed evidence
            const ttft = Number(row.ttft_ms)
            return Number.isFinite(ttft) && ttft > 0 ? count + 1 : count
          }, 0)
          ctx.logger?.info?.(
            'dsh-smart-provider: speed SLA keeps the default bands: %d usable ttft sample(s) in the recent window (%d row(s)) is below the 200-sample minimum',
            usableTtft, recentRows.length,
          )
        }
        // Fallback history: which discovered routes have succeeded RECENTLY. Only
        // orders the last-resort round; it never feeds the score.
        const outcomes = observedOutcomes(evidenceRows)
        // D3: cache friendliness. Per-account cache-read share lets the typical-
        // cost estimate price prompt tokens at the route's real hit rate.
        const cacheShare = observedCacheShare(evidenceRows)
        const cacheShareAccounts = Object.keys(cacheShare).length
        // v2.24 AUTO data basis: per-account attempt/429/cooldown dimensions.
        // Read-only aggregate over the SAME windowed rows; never changes plans.
        const accountDimensions = observedAccountAttempts(evidenceRows)
        const dimensionAccounts = Object.keys(accountDimensions).length
        // P2: per provider/model evidence for the shared hop scorer (TTFT,
        // output tokens/s, reliability, known cost, cache hit). Built ONCE at
        // activation from the same windowed rows; never per request.
        const hopEvidence = buildHopEvidence(evidenceRows, {
          now: Date.now(),
          windowMs: windowDays * 86_400_000,
        })
        const hopAccounts = Object.keys(hopEvidence).length
        // Per-task-kind EFFECTIVE samples (>=2-hop labelled requests) for the
        // shrinkage in resolveHopWeights. Computed ONCE here; the request path
        // only reads the resulting numbers.
        const taskSamples = countTaskSamples(evidenceRows)
        const taskSampleKinds = Object.keys(taskSamples).length
        // Nothing to inject: skip the pointless reconfigure. The sync-era
        // `return () => {}` cleanup was ignored inside this async IIFE.
        if (!mix && !rel && !speed && !sla && !outcomes && cacheShareAccounts === 0
          && dimensionAccounts === 0 && hopAccounts === 0 && taskSampleKinds === 0) {
          // Never silent again: a ledger that exists but yields no evidence is
          // worth one info line (wrong window / too few samples / all filtered).
          if (rows.length > 0) {
            ctx.logger?.info?.(
              'dsh-smart-provider: ledger has %d row(s) but produced no ranking evidence (window last %dd, %d bytes)',
              rows.length, windowDays, diagnostics.bytesRead,
            )
          }
          return
        }
        let next = lateRanking
        if (mix) {
          // withRouting() always materializes a DEFAULT tokenMix. Drop it for the
          // injection so normalizeRankingConfig folds effectiveMix into tokenMix
          // (otherwise the default tokenMix would suppress the observed mix).
          const { tokenMix: _defaultMix, ...rankingWithoutTokenMix } = next
          next = { ...rankingWithoutTokenMix, effectiveMix: mix }
        }
        if (rel) next = { ...next, reliabilityEvidence: rel }
        if (speed) next = { ...next, speedEvidence: speed }
        if (sla) next = { ...next, speedSlaEvidence: sla }
        if (outcomes) next = { ...next, outcomeEvidence: outcomes }
        if (cacheShareAccounts > 0) next = { ...next, cacheShareEvidence: cacheShare }
        if (dimensionAccounts > 0) next = { ...next, accountDimensions }
        if (hopAccounts > 0) next = { ...next, hopEvidence }
        if (taskSampleKinds > 0) next = { ...next, taskSamples }
        lateRanking = next
        commitLateState()
        const injected = [
          mix && 'token mix', rel && 'reliability evidence',
          speed && 'speed evidence', sla && 'speed SLA',
          outcomes && 'outcome evidence', cacheShareAccounts > 0 && 'cache-share evidence',
          dimensionAccounts > 0 && 'account dimensions',
          hopAccounts > 0 && 'hop evidence',
          taskSampleKinds > 0 && 'task samples',
        ].filter(Boolean).join(' + ')
        ctx.logger?.info?.(
          'dsh-smart-provider: injected ledger-derived %s into ranking (evidence window: last %dd, %d/%d ledger rows, %d bytes, request-level dropped=%d, cache-share accounts=%d, dimension accounts=%d)',
          injected, windowDays, recentRows.length, rows.length, diagnostics.bytesRead,
          recentRows.length - evidenceRows.length, cacheShareAccounts, dimensionAccounts,
        )
      } catch (error) {
        if (!cancelled) {
          ctx.logger?.warn?.('dsh-smart-provider: ledger ranking evidence injection failed: %o', error)
        }
      }
    })()
    return () => { cancelled = true }
  }, 'dsh-smart-provider.ledger-ranking-evidence-injection')

  // P1 user resource adaptation: when the user has NOT configured chains,
  // build a NEUTRAL auto chain from the live DSH registry instead of shipping
  // one account's model list. Discovery is async (listModels returns a
  // Promise) so it runs after registration and is applied via the existing
  // in-place reconfigure path — no restart, no adapter re-registration.
  // Existing users' configured chains are untouched: discovery is skipped
  // entirely when `chains` is defined.
  async function refreshDiscoveredChains() {
    try {
      const { routes, skipped } = await collectProviderRoutes(
        () => runtime.listProviders?.() ?? [],
        provider => runtime.listModels?.(provider),
      )
      // P2: route metadata feeds the two-layer position classifier for ALL
      // users (including those with configured chains). P1 chain override
      // below still applies only when the user has NO configured chains.
      // Assigned UNCONDITIONALLY: whatever was discovered must reach the
      // adapter even when part of the registry failed, which is the whole
      // point of the per-provider try/catch above.
      adapter.setRoutes(routes)
      // One summary instead of a warn per provider: a missing adapter is an
      // expected, non-fatal condition (vendor routes come and go).
      if (skipped.length) {
        const head = skipped.slice(0, 8)
        const rest = skipped.length - head.length
        const tail = rest > 0 ? ` (+${rest} more)` : ''
        if (routes.length === 0) {
          ctx.logger?.warn?.('dsh-smart-provider: auto-chain discovery found no usable provider; skipped %d without an adapter: %s%s',
            skipped.length, head.join(', '), tail)
        } else {
          ctx.logger?.info?.('dsh-smart-provider: discovery kept %d provider(s) and skipped %d without an adapter: %s%s',
            routes.length, skipped.length, head.join(', '), tail)
        }
      }
      // Read the LIVE user-config state: clearing chains in settings makes the
      // plugin unconfigured again, so discovery must run even if the user had
      // configured chains at activation time.
      if (userChains !== undefined) return // user-configured chains are authoritative
      // One catalog model, one chain. The pool is the FULL live registry: the
      // attempt budget is applied only after evidence + strategy ordering, so
      // a good route can no longer be cut off by an alphabetical pre-truncation.
      // ranking.strategy only biases the order; cost-first (default/missing)
      // promotes real free routes, while the other presets keep the evidence
      // order. Use the SAME freeSignal classifier as the UI and the adapter's
      // derived-chain/fallback sorters: probe verdict + declared multiplier /
      // costModel + an exact price row (priceForExact is price evidence only).
      // requireReal keeps a name-only "free" tier hint from leading the chain
      // (SPEC C4); measured/declared free evidence promotes as it does in the UI.
      const isFree = hop => {
        let probeVerdict
        try { probeVerdict = adapter.probe?.peek?.(hop.provider, hop.model)?.verdict } catch { probeVerdict = undefined }
        return isFreeRoute(hop.provider, hop.model, adapter.availabilityRegistry, {
          ...declaredFreeEvidence(adapter.ranking, adapter.configuredAccounts, hop.provider, probeVerdict),
          requireReal: true,
        })
      }
      // Speed evidence is in-process and cold-start-empty; snapshot once per
      // refresh and use the same implicit hop key as the account pool. Without
      // measurements every hop is unranked, so speed-first === neutral (honest).
      const evidence = adapter.accountPool?.readSpeedEvidence?.() ?? {}
      const ttftFor = hop => evidence[implicitAccountId(hop.provider, hop.model)]?.ttftMs
      const rawStrategy = unwrap(config.ranking)?.strategy
      const strategy = RANKING_STRATEGIES.some(s => s.id === rawStrategy) ? rawStrategy : DEFAULT_RANKING_CONFIG.strategy
      const ordered = buildAutoChain(routes, {
        outcomeEvidence: adapter.ranking?.outcomeEvidence,
        excludedModels: lateExcludedModels,
        strategy,
        isFree,
        ttftFor,
        // 0 = user explicitly chose no cap; the default is a dispatch budget,
        // never an ordering boundary (ordering already ran over the full pool).
        limit: lateRanking?.autoChainLimit,
      })
      if (ordered.length === 0) {
        ctx.logger?.info?.('dsh-smart-provider: no provider models discovered; auto chain stays empty (honest)')
        return
      }
      lateChains = { smart: ordered }
      commitLateState()
      ctx.logger?.info?.('dsh-smart-provider: discovered %d auto hop(s) from live registry (ranking strategy: %s)',
        ordered.length, strategy)
    } catch (error) {
      ctx.logger?.warn?.('dsh-smart-provider: auto-chain discovery failed (staying empty): %o', error)
    }
  }
  ctx.effect(() => {
    // Fire-and-forget at activation; failures are logged, never thrown.
    void refreshDiscoveredChains()
    // Real registry events (dsh-llm types): `llm/adapters-updated` and
    // `llm/models-updated` — NOT `web/providers-changed`. ctx.on() returns an
    // unsubscribe handle in this runtime; guard defensively anyway.
    const off = typeof ctx.on === 'function' ? ctx.on('llm/adapters-updated', () => {
      adapter.probe?.invalidate() // task-107: reprice/rename -> allow fresh evidence
      void refreshDiscoveredChains()
    }) : undefined
    const offModels = typeof ctx.on === 'function' ? ctx.on('llm/models-updated', () => {
      adapter.probe?.invalidate()
      void refreshDiscoveredChains()
    }) : undefined
    // FALLBACK POLL: a provider can refresh its OWN model catalog without
    // emitting either llm/* event. Real case: dsh-opencode-go's GoCatalogManager
    // onRefresh -> refreshPickers() only calls registration.replace(), whose
    // host commit() sees sameRoutes and returns without notifying anyone. With
    // events alone this.routes stayed stale until a restart, so new/removed
    // models were never applied. A low-frequency rescan of the LIVE registry
    // closes that gap; refreshDiscoveredChains() is idempotent (setRoutes is a
    // full overwrite) so a redundant tick is harmless. unref keeps the timer
    // from holding the process open; the effect disposer clears it.
    const discoveryTimer = setInterval(() => { void refreshDiscoveredChains() }, DISCOVERY_REFRESH_MS)
    discoveryTimer.unref?.()
    return () => {
      clearInterval(discoveryTimer)
      for (const fn of [off, offModels]) { try { fn?.() } catch { /* disposed */ } }
    }
  }, 'dsh-smart-provider.discovery')

  // The settings → models page joins listProviders() (adapter routes) with
  // listConfigurableProviders() (the directory table) and only renders rows
  // whose settingsNs resolves in the settings mirror. registerAdapter() alone
  // yields a row with settingsNs:'' ⇒ configured=false ⇒ invisible. Declaring
  // the same route in the directory table (a DIFFERENT registry from adapters)
  // makes the row appear with a working config link, without re-registering an
  // adapter (which would trigger DUPLICATE_ADAPTER).
  ctx.effect(() => {
    const withdraw = runtime.registerConfigurableProviders([{
      provider: 'smart',
      displayName: 'Smart Gateway',
      settingsNs: 'smart-provider',
      settingsPath: [],
    }])
    ctx.logger?.info?.('dsh-smart-provider: declared smart configurable provider (Smart Gateway)')
    return () => { try { withdraw() } catch { /* already disposed */ } }
  }, 'dsh-smart-provider.directory')

  // Volatile config edits (settings page) are committed in place by the Loader
  // and notified through `loader/volatile-update`. EVERY key the schema marks
  // volatile must be honored here: the handled set used to be
  // chains/accounts/ranking only, so health, the top-level routing field and
  // the cost* fields were written by the settings page and silently ignored
  // until a restart (task-6).
  const VOLATILE_KEYS = new Set([
    'chains', 'accounts', 'ranking', 'health', 'routing', 'defaultEffort',
    'costEnabled', 'costDir', 'costBatchSize', 'costFlushIntervalMs', 'excludedModels', 'timeoutMs',
    'fallbackMaxAttempts', 'fallbackBudgetMs', 'statsReset',
  ])
  const COST_KEYS = ['costEnabled', 'costDir', 'costBatchSize', 'costFlushIntervalMs']
  /** Normalize the loader payload into the set of volatile keys it mentions.
   *  Both the 'a.b' string form and the array form are accepted. */
  const changedKeys = paths => {
    const changed = new Set()
    for (const p of Array.isArray(paths) ? paths : [paths]) {
      for (const k of Array.isArray(p) ? p : String(p).split('.')) {
        if (VOLATILE_KEYS.has(k)) changed.add(k)
      }
    }
    return changed
  }
  /**
   * Re-derive the health deps after an edit and hand the adapter the fresh
   * options. The registries are PRESERVED while health stays enabled - they are
   * the SAME objects the settings reader (healthReader) and the cold-start
   * hydration write into, so swapping them would erase every proven verdict.
   * Only a real enabled/disabled flip replaces them (and then they start empty,
   * exactly like a restart). Nothing here can re-enable an explicit opt-out:
   * buildHealthDeps() remains the single parser of that matrix.
   */
  const applyHealthUpdate = () => {
    // The enabled->enabled registry-preservation rule lives in the adapter
    // (applyHealthDeps), next to the constructor wiring it must match.
    adapter.applyHealthDeps(buildHealthDeps(config))
  }
  ctx.on('loader/volatile-update', (paths = []) => {
    const changed = changedKeys(paths)
    if (changed.size === 0) return
    try {
      // cost* -> the writer's dir and its private dir-readiness cache are fixed
      // at construction, so REPLACE the meter and repoint every reader at the
      // new instance; the old one is closed so what it queued still lands.
      if (COST_KEYS.some(k => changed.has(k))) {
        const previous = meter
        meter = createMeter(readCostConfig())
        adapter.setMeter(meter)
        remote.costDir = meter.dir
        try { void previous.close()?.catch?.(() => {}) } catch { /* already closed */ }
      }
      // health/routing/ranking/chains/accounts -> in-place reconfigure.
      if (['health', 'routing', 'ranking', 'chains', 'accounts', 'excludedModels', 'defaultEffort', 'timeoutMs', 'fallbackMaxAttempts', 'fallbackBudgetMs'].some(k => changed.has(k))) {
        const nextRawChains = unwrap(config.chains)
        const nextMigratedChains = nextRawChains && typeof nextRawChains === 'object' && !Array.isArray(nextRawChains)
          && !Object.hasOwn(nextRawChains, 'meta') ? migrateChainKeys(nextRawChains) : undefined
        const nextChains = nextMigratedChains && Object.keys(nextMigratedChains).length > 0
          ? nextMigratedChains : undefined
        const nextRawAccounts = unwrap(config.accounts)
        const nextAccounts = Array.isArray(nextRawAccounts) ? nextRawAccounts : undefined
        lateExcludedModels = normalizeExcludedModels(unwrap(config.excludedModels))
        // health/routing can flip the pool's health wiring and the ranking
        // rewrite must not resurrect a registry the user just opted out of.
        applyHealthUpdate()
        // Converge volatile edits onto the single late state instead of
        // pushing raw values that would erase the discovered smart chain /
        // effectiveMix.
        const chainsEdited = changed.has('chains')
        reconcileChainsForVolatile(nextChains, chainsEdited)
        reconcileAccountsForVolatile(nextAccounts)
        lateRanking = reconcileRankingForVolatile(withRouting(unwrap(config.ranking)))
        commitLateState({
          defaultEffort: unwrap(config.defaultEffort),
          // P0-1: volatile timeout edits must reach the live adapter too.
          config: {
            timeoutMs: unwrap(config.timeoutMs),
            fallbackMaxAttempts: unwrap(config.fallbackMaxAttempts),
            fallbackBudgetMs: unwrap(config.fallbackBudgetMs),
          },
        })
        // The user just cleared chains, or changed which models are excluded:
        // rebuild the auto chain in THIS session instead of waiting for a
        // restart or the next registry event. An explicit chain stays
        // authoritative (refreshDiscoveredChains returns early for it).
        if (changed.has('excludedModels') || (chainsEdited && nextChains === undefined)) {
          void refreshDiscoveredChains()
        }
      }
      if (changed.has('statsReset')) queueMicrotask(() => maybeAutoReset('config-update'))
      ctx.logger?.info?.('dsh-smart-provider: applied volatile config update (%s)', [...changed].join(', '))
    } catch (error) {
      ctx.logger?.warn?.('dsh-smart-provider: volatile config update failed: %o', error)
    }
  })

  // Read-only Host commands consumed by the settings section (no secrets:
  // credentialRef is echoed only as the configured reference name).
  ctx.effect(() => {
    const off = []
    const commands = getCommands()
    if (typeof commands?.register !== 'function') {
      ctx.logger?.info?.('dsh-smart-provider: commands service unavailable; host commands stay unregistered')
      return () => {}
    }
    const register = (name, description, handler) => {
      off.push(commands.register({ name, description, handler }) ?? (() => {}))
    }
    register('smart-schema', 'Smart provider ranking schema', () => ({
      kind: 'success',
      text: JSON.stringify({
        strategies: RANKING_STRATEGIES,
        configSchema: RANKING_CONFIG_SCHEMA,
        accountFields: ACCOUNT_RANKING_FIELDS,
        priceFields: PRICE_FIELD_REGISTRY,
        priceFallbacks: PRICE_FALLBACKS,
        tokenMix: DEFAULT_TOKEN_MIX,
      }),
    }))
    register('smart-status', 'Smart provider status', () => {
      // Honest registration check: ask the live LLM registry whether the smart
      // adapter route actually exists. Never hard-code true.
      let registered = false
      let providerCount = 0
      try {
        const ids = (ctx.llm?.listProviders?.() ?? []).map(p => strId(p))
        providerCount = ids.length
        registered = ids.includes('smart')
      } catch { /* registry unavailable -> report false, never a false green */ }
      // Health comes from the SAME authoritative snapshot the settings page
      // reads (L2 account-health + legacy fallback inside healthReader), not
      // from the legacy cooldown Map alone: with healthSingleCooldown on, that
      // Map is never written and the command used to disagree with the UI.
      const snapshot = healthReader()
      const cooling = snapshot.accounts.filter(row => row.state === 'COOLING')
      return {
        kind: 'success',
        text: JSON.stringify({
          registered,
          providerCount,
          chains: Object.keys(adapter.chains),
          accounts: adapter.accountPool.byId.size,
          ranking: publicRankingView(adapter.ranking),
          cooldowns: cooling.map(row => ({
            id: row.id, reason: row.reason, until: row.until, remainingMs: row.remainingMs,
          })),
          health: {
            enabled: snapshot.enabled,
            accounts: snapshot.accounts.length,
            cooling: cooling.length,
          },
        }),
      }
    })
    // Only credential REFERENCE NAMES — never values. listRecords() returns
    // [{key, kind}] with no secrets (verified in dsh-credentials docs).
    register('smart-credentials', 'Smart provider configured credential names', async () => {
      let credentials = []
      try {
        const records = await getCredentials()?.listRecords?.() ?? []
        credentials = records
          .map(r => strId(r?.key ?? r?.id ?? r))
          .filter(Boolean)
          .sort()
      } catch { /* unavailable -> empty list; client shows the human default */ }
      return { kind: 'success', text: JSON.stringify({ credentials, count: credentials.length }) }
    })
    register('smart-health', 'Smart provider account health', () => {
      // Authoritative health source (health-snapshot): L2 state wins; the
      // legacy cooldown map is only a fallback inside the snapshot builder.
      const snapshot = healthReader()
      const rows = snapshot.accounts.map(row => ({
        id: row.id,
        provider: row.provider,
        healthy: row.state !== 'COOLING',
        state: row.state,
        coolReason: row.reason,
        coolRemainingMs: row.remainingMs,
        usage: row.usage,
      }))
      return { kind: 'success', text: JSON.stringify({ accounts: rows }) }
    })
    register('smart-cost', 'Smart provider cost estimate', () => {
      // Same cached reader the remote/settings surface uses: the 70MB ledger is
      // read at most once per mtime/size until the 30s TTL, not on every call.
      // Follow the LIVE meter dir (identical default when unconfigured) so a hot
      // costDir edit moves this command with the writer.
      const stats = readCostStats(meter.dir)
      return {
        kind: 'success',
        text: JSON.stringify({
          estimatedCostUsd: stats.estimatedCostUsd,
          records: stats.records,
          rows: stats.records,
          source: stats.source,
          byProvider: stats.byProvider,
        }),
      }
    })
    return () => off.forEach(fn => { try { fn() } catch { /* disposed */ } })
  }, 'smart.commands')

  ctx.effect(() => async () => {
    try { handle() } catch { /* already disposed */ }
    // Dispose cannot await: flush the in-memory batch synchronously so an
    // exit never loses the last <1 batch window of records. Best effort.
    try { meter.closeSync() } catch { /* best effort */ }
    try { decisionLog.closeSync() } catch { /* best effort */ }
    await adapter.close()
  }, 'dsh-smart-provider.dispose')

  ctx.logger?.info?.('dsh-smart-provider: registered smart adapter with %d chain keys',
    Object.keys(adapter.chains).length)
}

export { SmartAdapter } from './lib/adapter.js'
export { CostMeter } from './lib/cost-meter.js'
