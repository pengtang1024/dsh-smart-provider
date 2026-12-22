/**
 * Host-side @Remote service exposing the real cost ledger to the settings client.
 *
 * Uses @deepseek-ai/dsh-typert-protocol (installed in the profile / plugin deps).
 * The service is a plain Cordis Service carrying the same prototype marker that
 * `@Remote` would emit after TS compilation, so the DSH Gateway's source-mode
 * discovery finds it and routes `smartProvider/cost` to cost().
 *
 * accountHealth() is the channel behind the settings page's "account health /
 * cooldown" view: it hands the client REAL runtime state (L2b account records,
 * the adapter's legacy cooldown map, the pool's usage counters, L1 route
 * evidence) instead of a client-side guess. The shape is frozen in
 * lib/health-snapshot.js — this class only forwards whatever the injected
 * healthReader returns, so the honesty rules (zero samples => UNKNOWN, a read
 * path never writes the registry) live in exactly one place.
 */
import { loadDshPackageAsync } from './dsh.js'
import { readCostStats, readCostDetail, sinceIso } from './cost-stats.js'
import { projectStatus } from './availability.js'
import { freeSignal, registryFreeBilling } from './free-policy.js'
import { priceForExact } from './pricing.js'
// Statistics-reset decisions are pure and live in their own module (this file
// cannot be imported outside the Electron runtime, so behaviour is tested there).
import { planReset, runReset, statusOf } from './reset-remote.js'

const MARKER_KEY = '@deepseek-ai/dsh-typert-protocol/remote-methods'

/**
 * Load the Typert remote base class without assuming THIS profile happens to
 * carry the package as a direct dependency.
 *
 * A bare `import` only resolves when DSH's loader maps the specifier for this
 * bundle — true for a profile that already pulled the package in for another
 * plugin, false for a freshly linked bundle in a profile that did not (the
 * E2E headless profile failed exactly this way: failed to import ⇒ no smart
 * adapter ⇒ NO_ADAPTER). The bare import stays first because it is the normal
 * path; the manifest anchors are the fallback, and they reach the copy the
 * installation itself ships.
 *
 * @returns {Promise<Function>} the TypertRemoteService base class
 */
async function loadTypertRemoteService() {
  const failures = []
  try {
    const bare = await import('@deepseek-ai/dsh-typert-protocol')
    if (typeof bare?.TypertRemoteService === 'function') return bare.TypertRemoteService
    failures.push('bare import: no TypertRemoteService export')
  } catch (error) {
    failures.push(`bare import: ${error?.code ?? error?.message ?? 'failed'}`)
  }
  // Manifest-anchor fallback is delegated to lib/dsh.js: ONE implementation of
  // the anchor order + resolve->ESM swap, so this module no longer carries a
  // second copy that can drift from the loader used by llmLib()/sessionLib().
  try {
    const mod = await loadDshPackageAsync('@deepseek-ai/dsh-typert-protocol')
    const service = mod?.TypertRemoteService ?? mod?.default?.TypertRemoteService
    if (typeof service === 'function') return service
    failures.push('anchored load: resolved without TypertRemoteService')
  } catch (error) {
    failures.push(`anchored load: ${error?.message ?? error}`)
  }
  throw new Error(
    `dsh-smart-provider could not load @deepseek-ai/dsh-typert-protocol. Tried: ${failures.join('; ')}`,
  )
}

const TypertRemoteService = await loadTypertRemoteService()

/**
 * Degraded cost-detail payload: the shape the settings page must still be able
 * to parse when reading the ledger throws.
 *
 * Field-for-field copy of the client's strict COST_DETAIL_SCHEMA
 * (client.js COST_DETAIL_SCHEMA). Every field here is REQUIRED there, including
 * the two savings strings the old hand-rolled fallback omitted — a missing
 * priceSource/note makes zod reject the WHOLE payload, so the cost section
 * would sit on "正在读取" forever instead of showing an honest empty ledger.
 * Kept frozen and shared so the degraded path cannot drift from the schema
 * again without the tests noticing.
 */
const EMPTY_COST_DETAIL = Object.freeze({
  total: 0,
  offset: 0,
  limit: 50,
  rows: Object.freeze([]),
  timeline: Object.freeze([]),
  byModel: Object.freeze([]),
  savings: Object.freeze({
    estimated: true,
    priceSource: '',
    note: '',
    models: Object.freeze([]),
  }),
})

/**
 * Fresh mutable payload built from EMPTY_COST_DETAIL, echoing the requested
 * page so the client's pager matches what it asked for. Clamping mirrors
 * readCostDetail() (offset >= 0, 1 <= limit <= 200).
 */
function emptyCostDetail(offset, limit) {
  return {
    ...EMPTY_COST_DETAIL,
    offset: Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : EMPTY_COST_DETAIL.offset,
    limit: Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.floor(limit))) : EMPTY_COST_DETAIL.limit,
    rows: [],
    timeline: [],
    byModel: [],
    savings: { ...EMPTY_COST_DETAIL.savings, models: [] },
  }
}

export { readCostStats, readCostDetail, EMPTY_COST_DETAIL }

/**
 * NF2/task-24 + HB1/task-36: attach a per-(provider, modelId) free signal to
 * the availabilityStatus projection WITHOUT changing the @Remote signature,
 * marker, or adding a method. The caller passes the explicit provider; no
 * cross-provider winner is chosen by bare modelId. The client strict codec
 * accepts exactly {free, level, source} or null — the evidence field stays
 * Host-side for tests/debugging and never crosses the wire.
 *
 * Only evidence the Host actually owns is fed into freeSignal here: the L1
 * registry record for THIS tuple (health/billing counters), a measured
 * (non-unknown) probe verdict via peek(), and the active pricing table via
 * priceForExact() (exact rows only — no bare-model cross-provider fallback).
 * The pricing module's own no-row estimate is
 * known:false/estimated:true, which freeSignal deliberately ignores — an
 * estimate is not a free-price declaration.
 */
function projectFreeSignal(registry, provider, modelId, probeReader) {
  // Single source for exact-tuple validation + billing wire mapping; the
  // fallback sorter in adapter.js consumes the same helper.
  const billing = registryFreeBilling(registry, provider, modelId)
  let price
  try { if (provider && modelId) price = priceForExact(provider, modelId) } catch { price = undefined }
  let probeVerdict
  // probeReader is the LAZY closure `() => adapter?.probe` (see index.js), not
  // the probe instance itself — probeModels() unwraps it the same way. Calling
  // .peek() on the closure silently drops every measured verdict.
  try { probeVerdict = probeReader?.()?.peek?.(provider, modelId)?.verdict } catch { probeVerdict = undefined }
  const signal = freeSignal({ provider, model: modelId, probeVerdict, billing, price })
  return { free: signal.free, level: signal.level, source: signal.source }
}
/** Cordis service: `ctx.smartProvider.cost()` over the wire. */
export class SmartProviderRemote extends TypertRemoteService {
  /**
   * @param {import('@deepseek-ai/cordis').Context} ctx
   * @param {() => object} statsReader
   * @param {string|undefined} costDir
   * @param {() => object|undefined} registryReader
   * @param {() => object|undefined} probeReader
   * @param {() => object} healthReader
   * @param {Function} statsStateReader reads the start marker for a ledger dir
   * @param {Function} statsStateWriter writes the start marker for a ledger dir
   * @param {() => object} positionReader lazy per-model position snapshot
   * @param {() => string} resetDirReader lazy statistics directory reader
   * @param {() => object} resetPolicyReader lazy reset policy reader
   */
  constructor(ctx, statsReader, costDir, registryReader, probeReader, healthReader, statsStateReader, statsStateWriter, positionReader, resetDirReader, resetPolicyReader) {
    super(ctx, 'smartProvider')
    this.statsReader = statsReader
    this.costDir = costDir
    this.registryReader = registryReader
    this.probeReader = probeReader
    this.healthReader = healthReader
    this.statsStateReader = statsStateReader
    this.statsStateWriter = statsStateWriter
    this.positionReader = positionReader
    this.resetDirReader = resetDirReader
    this.resetPolicyReader = resetPolicyReader
    this.lastResetResult = null
  }

  /** @Remote cost() — the marker below is the runtime equivalent of the decorator. */
  cost() {
    return this.statsReader()
  }

  /**
   * @Remote statsSince({since?}) — conversation-banner total over the ledger
   * from the given start instant onward. The injected `statsReader` is the
   * single source of the summary shape (same fields as cost()); we only add
   * the canonical `since` so the client can display the active boundary.
   * With no since, the state marker is used — the client never has to persist
   * the start itself (it is not a config field).
   */
  // Bare identifier parameter only — Gateway srcDescriptor() rejects defaults.
  statsSince(opts) {
    try {
      const requested = opts?.since
      const since = requested !== undefined && requested !== null
        ? sinceIso(requested)
        : sinceIso(this.statsStateReader?.(this.costDir)?.since)
      const stats = this.statsReader(since)
      return { ...stats, since }
    } catch { return { records: 0, estimatedCostUsd: 0, freeCount: 0, paidCount: 0, failedCount: 0, byProvider: {}, source: '', since: null } }
  }

  /**
   * @Remote clearStats() — set the statistics start to now. Only the companion
   * state file is written; cost.jsonl is never touched. Returns the instant so
   * the client can refresh immediately without re-reading the marker.
   */
  clearStats() {
    try {
      const next = this.statsStateWriter?.(this.costDir)
      const since = sinceIso(next?.since)
      return { ok: since !== null, since }
    } catch { return { ok: false, since: null } }
  }

  /**
   * @Remote resetPreview({maxBytes?,evidenceWindowDays?,floorDays?,minAgeMs?}) —
   * the L2 archiving plan ONLY: which shards, how many bytes/records, and the
   * retention floor that governs them. It reads; it never archives a file.
   *
   * The decision rules live in lib/reset-remote.js (pure and importable — this
   * module cannot be imported under `node --test`, see its header), so the plan
   * the UI shows and the work resetStats() later does cannot drift apart.
   */
  resetPreview(opts) {
    try {
      return planReset({
        dir: this.resetDirReader?.() ?? this.costDir,
        policy: this.resetPolicyReader?.(),
        maxBytes: opts?.maxBytes,
        evidenceWindowDays: opts?.evidenceWindowDays,
        floorDays: opts?.floorDays,
        minAgeMs: opts?.minAgeMs,
      })
    } catch {
      return planReset({ dir: this.costDir, policy: this.resetPolicyReader?.() })
    }
  }

  /**
   * @Remote resetStats({mode,level,dryRun,reason}) — the ONLY mutating reset
   * entry point. view -> stats marker (clearStats), reclaim L1 -> cost view
   * cache, reclaim L2 -> shard archiving, reclaim L3 -> explicit refusal.
   *
   * Never throws: every failure degrades to a plain JSON result whose `status`
   * says what happened, because the wire has no error channel and a thrown
   * method would surface as a stuck settings panel.
   */
  resetStats(opts) {
    try {
      // runReset is async. Chain instead of awaiting: the method keeps the
      // plain signature the Gateway's source parser accepts, `lastResetResult`
      // settles to a REAL value (a pending Promise serializes to {} on the
      // wire) and a rejection becomes the documented never-throws result.
      return runReset({
        dir: this.resetDirReader?.() ?? this.costDir,
        policy: this.resetPolicyReader?.(),
        mode: opts?.mode,
        level: opts?.level,
        dryRun: opts?.dryRun,
        reason: opts?.reason,
        maxBytes: opts?.maxBytes,
        evidenceWindowDays: opts?.evidenceWindowDays,
        floorDays: opts?.floorDays,
        minAgeMs: opts?.minAgeMs,
        clearStats: () => this.clearStats(),
      }).then(result => {
        this.lastResetResult = result
        return result
      }, error => {
        const failed = {
          ok: false, status: 'failed', level: null, requestedLevel: null,
          error: String(error?.message ?? error),
        }
        this.lastResetResult = failed
        return failed
      })
    } catch (error) {
      return { ok: false, status: 'failed', level: null, requestedLevel: null, error: String(error?.message ?? error) }
    }
  }

  /** @Remote resetStatus() — policy + recent audit events + the latest outcome. */
  resetStatus() {
    try {
      return statusOf({
        dir: this.resetDirReader?.() ?? this.costDir,
        policy: this.resetPolicyReader?.(),
        lastResult: this.lastResetResult,
      })
    } catch { return statusOf({ policy: this.resetPolicyReader?.() }) }
  }

  /** @Remote costDetail({offset,limit,since?}) — paged detail + bounded aggregations. */
  // Bare identifier parameter only (see probeModels comment about gateway SRC
  // signature parsing — no defaults allowed).
  costDetail(opts) {
    // Hoisted so the degraded payload can echo the page the client asked for;
    // a hostile opts (Number(Symbol) throws) still degrades to EMPTY_COST_DETAIL
    // defaults instead of propagating a new error onto the wire.
    let offset = 0
    let limit = 50
    try {
      offset = Number(opts?.offset) || 0
      limit = Number(opts?.limit) || 50
      // The detail page, timeline, byModel and savings must share the SAME
      // start boundary as the top total (statsSince). readCostDetail normalizes
      // the raw value through sinceMs; passing nothing used to keep showing the
      // whole ledger after clearStats().
      return readCostDetail(this.costDir, { offset, limit, since: opts?.since })
    } catch { return emptyCostDetail(offset, limit) }
  }

  /**
   * @Remote availabilityStatus() — L1 projectStatus() over the live registry,
   * which merges ledger + #recordHop session signals (design §3.2). Covers
   * routes like workbuddy that never write cost.jsonl. Returns a plain object;
   * zero-sample models are simply absent -> client shows UNKNOWN.
   *
   * NF2: each projected row additionally carries `freeSignal`
   * ({free,level,source}|null) from lib/free-policy.js. No method/signature/
   * marker change; the client strict codec mirrors the exact three fields.
   */
  availabilityStatus() {
    try {
      const registry = this.registryReader?.()
      const status = projectStatus(registry) ?? {}
      for (const modelId of Object.keys(status)) {
        // One free tag per (provider, modelId) tuple — never pick a cross-provider
        // winner by bare modelId (that made workbuddy/hy4flash-free inherit an
        // x-opencode-free measured price row). The top-level tag keeps the
        // highest-evidence tuple so old clients still see a sane value.
        const providers = {}
        const ranks = { measured: 3, declared: 2, weak: 1, none: 0 }
        let best = null
        const reg = registry && typeof registry === 'object' ? registry : {}
        for (const key of Object.keys(reg)) {
          const record = reg[key]
          if (!record || record.key?.isVirtual === true || record.key?.modelId !== modelId) continue
          const provider = record.key?.provider
          if (!provider || provider in providers) continue
          const tag = projectFreeSignal(registry, provider, modelId, this.probeReader)
          providers[provider] = tag
          if (tag && (ranks[tag.level] ?? 0) > (ranks[best?.level] ?? 0)) best = tag
        }
        status[modelId].freeSignal = best
        status[modelId].providers = providers
      }
      return status
    } catch { return {} }
  }

  /**
   * @Remote probeModels({candidates}) — task-107 minimal real probe. Delegates
   * to the Host adapter.probe (lib/probe.js) which writes verdicts into the L1
   * availability registry. No probe is fired here at construction; the client
   * decides when to call (default: not automatic until user opts in).
   */
  // No default parameter value! Gateway srcDescriptor() parses Host method
  // signatures via Function.prototype.toString and rejects any parameter with
  // defaults/destructuring/rest (`gateway/signature-invalid`). Keep a bare
  // identifier parameter name only.
  probeModels(opts) {
    try {
      const candidates = Array.isArray(opts?.candidates) ? opts.candidates : []
      const probe = this.probeReader?.()
      // Manual re-probe: invalidate the cached verdicts first so a real new
      // request is made (Host probe.js exposes invalidate(provider, model)).
      if (opts?.force === true && probe?.invalidate) {
        for (const c of candidates) { try { probe.invalidate(c?.provider, c?.model) } catch {} }
      }
      return probe?.probeModels?.(candidates) ?? { results: [], probedAt: Date.now() }
    } catch { return { results: [], probedAt: Date.now() } }
  }

  /**
   * @Remote accountHealth() — live account state + effective cooldowns + L1
   * route evidence, for the settings page's "账号健康 / 冷却" section.
   *
   * Zero parameters (the client contribution declares no parameter codec and
   * invokes it as a direct call). The derivation lives in lib/health-snapshot.js
   * (pure, no I/O, never writes a registry); this method is a thin forwarder.
   *
   * Any failure degrades to an explicit "disabled, nothing known" snapshot:
   * the wire contract has no error channel, and a thrown method would surface
   * in the settings UI as a permanently empty section with no explanation.
   */
  accountHealth() {
    try {
      return this.healthReader?.()
        ?? { enabled: false, generatedAt: Date.now(), accounts: [], routes: [] }
    } catch { return { enabled: false, generatedAt: Date.now(), accounts: [], routes: [] } }
  }

  /**
   * @Remote modelPositions() — per-model derived position table for the
   * settings page's "逐台真实定位" card. Zero parameters (direct call), no
   * network: lib/position-snapshot.js projects the live `adapter.routes` and
   * the effective position overrides in-process; this method only forwards.
   *
   * Wire shape (strict codec, plain objects only):
   *   { enabled: boolean,
   *     rows: [{ id, name, group, tags: string[], source: 'auto'|'user'|'mixed' }] }
   * Tags are exactly reasoning/multimodal/tool/longctx/general (lowercase).
   * Any failure — or no discovered data — degrades to { enabled:false, rows:[] };
   * a throw would surface as a permanently empty settings section.
   */
  modelPositions() {
    try {
      return this.positionReader?.() ?? { enabled: false, rows: [] }
    } catch { return { enabled: false, rows: [] } }
  }
}

// Mark `cost` as a direct Remote method. Exactly what `@Remote` emits via its
// addInitializer -> mark() path (protocol lib/index.js:449-470): a versioned,
// frozen descriptor on the class prototype, keyed by the stable string that
// `remoteMethods(service)` reads (cross-copy readable by design).
Object.defineProperty(SmartProviderRemote.prototype, MARKER_KEY, {
  configurable: true,
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([
      Object.freeze({ method: 'cost', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'costDetail', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'availabilityStatus', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'probeModels', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'accountHealth', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'modelPositions', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'statsSince', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'clearStats', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'resetPreview', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'resetStats', invocation: Object.freeze({ kind: 'direct' }) }),
      Object.freeze({ method: 'resetStatus', invocation: Object.freeze({ kind: 'direct' }) }),
    ]),
  }),
})
