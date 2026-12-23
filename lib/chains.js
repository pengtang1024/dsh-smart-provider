/**
 * Switch chains: the ordered list of {provider, model} hops tried by `smart`.
 *
 * Every hop is an existing DSH provider route. "Change model", "change
 * account" (a second route pointing at the same vendor with a different key)
 * and "change vendor" are deliberately unified — they are all just hops.
 *
 * P1 (user resource adaptation): this plugin is a GENERAL product, not one
 * account's config executable. The built-in table is intentionally EMPTY —
 * no model ids belonging to any specific user are shipped. When a user has
 * not configured chains, the Host discovers the live DSH registry (see
 * discoverAutoChain below / index.js) and builds a neutral auto chain from
 * what THAT user actually has. Existing users' configured chains are used
 * verbatim and never overwritten.
 */

/**
 * Single-segment chain keys from SPEC §2.1 (default virtual model = `smart`).
 * Kept local so the persisted-key migration stays stable and does not depend
 * on the transient state of another file under concurrent edit.
 */
const CHAIN_MODEL_KEYS = new Set(['balanced', 'cost', 'speed', 'smart'])

/**
 * Empty default chains. Key is the outer model id requested with provider
 * `smart` (the default virtual model). Use `'*'` as a catch-all for any
 * unrecognised model id.
 * @type {Record<string, Array<{provider:string, model:string}>>}
 */
export const DEFAULT_CHAINS = Object.freeze({ smart: [] })

/**
 * Normalize persisted/plain configuration keys to single-segment model keys
 * only. The legacy default model key `auto` is renamed to `smart` (SPEC §5):
 * without this, `withTierChains` never derives the default tier and
 * `listModels` silently skips the user's configured chain. Composite keys
 * (`<model>/<effort>`) are dropped — they are parse-time compatibility only,
 * never table entries; `parseTierId` resolves them to the base tier. When both
 * keys exist, the explicit `smart` entry wins over the legacy `auto` entry.
 *
 * @param {unknown} value
 * @returns {Record<string, Array<{provider:string, model:string}>>|undefined}
 */
export function migrateChainKeys(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const hasExplicitSmart = Object.hasOwn(value, 'smart')
  const out = {}
  for (const [key, hops] of Object.entries(value)) {
    if (key === 'auto') {
      if (hasExplicitSmart) continue
      out.smart = hops
      continue
    }
    if (key !== '*' && !CHAIN_MODEL_KEYS.has(key)) continue
    if (Object.hasOwn(out, key)) continue
    out[key] = hops
  }
  return out
}

/**
 * Build a NEUTRAL auto chain from routes discovered at runtime.
 *
 * The full pool is the default: a caller that wants to execute only a few hops
 * caps them AFTER ordering (see buildAutoChain), never before it. Truncating
 * here first made the ordering below meaningless for every hop past the cap.
 *
 * @param {Array<{provider:string, models:Array<string|{id:string}>}>} routes
 *   live routes from ctx.llm.listProviders() + listModels()
 * @param {number} [limit] max hops (default 0 = no cap)
 * @returns {Array<{provider:string, model:string}>}
 *
 * Neutral by construction: sorted by provider then model id (deterministic,
 * no preference for any vendor, price or capability). An empty registry
 * yields an empty chain — the adapter reports UNKNOWN_MODEL honestly rather
 * than fabricating hops.
 */
export function discoverAutoChain(routes, limit = 0) {
  if (!Array.isArray(routes)) return []
  const hops = []
  const seen = new Set()
  for (const route of routes) {
    const provider = route && typeof route.provider === 'string' ? route.provider : ''
    // P2 verifier observation: keep self-routing out of the discovered pool
    // here (not only in the caller) so standalone reuse cannot self-reference.
    if (!provider || provider === 'smart') continue
    const models = Array.isArray(route.models) ? route.models : []
    for (const entry of models) {
      const model = typeof entry === 'string' ? entry : entry && typeof entry.id === 'string' ? entry.id : ''
      if (!model) continue
      const key = `${provider}/${model}`
      if (seen.has(key)) continue
      seen.add(key)
      hops.push({ provider, model })
    }
  }
  hops.sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
  return Number.isFinite(limit) && limit > 0 ? hops.slice(0, limit) : hops
}

/** Normalize user exclusions to stable provider/model tuple keys. */
export function normalizeExcludedModels(value) {
  if (!Array.isArray(value)) return []
  const out = []
  const seen = new Set()
  for (const entry of value) {
    const provider = typeof entry === 'object' && entry !== null ? entry.provider : undefined
    const model = typeof entry === 'object' && entry !== null ? entry.model : undefined
    const tuple = typeof entry === 'string' ? entry.split('/') : [provider, model]
    if (tuple.length !== 2 || typeof tuple[0] !== 'string' || typeof tuple[1] !== 'string' || !tuple[0] || !tuple[1]) continue
    const key = `${tuple[0]}/${tuple[1]}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ provider: tuple[0], model: tuple[1] })
  }
  out.sort((a, b) => a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model))
  return out
}

/** Filter discovered hops by explicit user exclusions. */
export function filterExcludedHops(hops, excludedModels) {
  const excluded = new Set(normalizeExcludedModels(excludedModels).map(hop => `${hop.provider}/${hop.model}`))
  return (Array.isArray(hops) ? hops : []).filter(hop => !excluded.has(`${hop.provider}/${hop.model}`))
}

/**
 * Derive the single smart chain from a NEUTRAL hop pool and a ranking bias.
 * PURE: every external signal is injected, so this module never imports
 * pricing / account-pool and never inspects hop names. A model id containing
 * "free" is NOT free unless `isFree(hop)` says so (SPEC §C4).
 *
 * @param {Array<{provider:string, model:string}>} hops neutral hop pool
 * @param {string|undefined} strategy configured ranking.strategy
 * @param {{isFree?:(hop:{provider:string,model:string})=>boolean,
 *          ttftFor?:(hop:{provider:string,model:string})=>number|undefined,
 *          limit?:number}} [signals] injected evidence, no I/O
 * @returns {Array<{provider:string,model:string}>}
 *
 * Balanced/legacy/tier-first/custom/missing ranking keeps the neutral pool
 * order; only cost-first and speed-first change the order inside this one
 * chain. Stable sorting keeps ties in the discovered order.
 */
export function deriveOrderedChain(hops, strategy, { isFree, ttftFor, limit } = {}) {
  const pool = Array.isArray(hops) ? hops.slice() : []
  let ordered = pool
  if (strategy === 'cost-first') {
    const free = []
    const rest = []
    for (const hop of pool) {
      if (typeof isFree === 'function' && isFree(hop)) free.push(hop)
      else rest.push(hop)
    }
    ordered = [...free, ...rest]
  } else if (strategy === 'speed-first') {
    // Measured hops sort by ascending TTFT; unmeasured hops keep their
    // original relative order and sit after every measured one. Array#sort is
    // stable in modern JS, so the index tie-break makes that explicit.
    ordered = pool
      .map((hop, index) => ({ hop, index, ttft: typeof ttftFor === 'function' ? ttftFor(hop) : undefined }))
      .sort((a, b) => {
        const aMeasured = Number.isFinite(a.ttft)
        const bMeasured = Number.isFinite(b.ttft)
        if (aMeasured && bMeasured) return a.ttft - b.ttft || a.index - b.index
        if (aMeasured !== bMeasured) return aMeasured ? -1 : 1
        return a.index - b.index
      })
      .map(entry => entry.hop)
  }
  // Finite positive limit only; 0 / undefined / Infinity means no cap.
  const cap = Number.isFinite(limit) && limit > 0 ? limit : undefined
  return cap === undefined ? ordered : ordered.slice(0, cap)
}

/**
 * Outcome counts that make a hop PROVEN DEAD: not one success inside the
 * evidence window, plus enough failures to rule out one-off jitter. 3 mirrors
 * availability.js' OFFLINE_THRESHOLD and adapter.js' DEAD_ROUTE_MIN_FAILURES
 * ("three strikes"), so the derived chain and the last-resort fallback round
 * cannot disagree about which routes are hopeless.
 */
export const EVIDENCE_DEAD_MIN_FAILURES = 3

/** Default hop cap for a derived chain: enough to survive a bad day on the top
 *  routes, short enough that one request never walks the whole catalog. */
export const EVIDENCE_CHAIN_LIMIT = 8

/**
 * Read one hop's outcome counts out of a ranking `outcomeEvidence` map.
 *
 * PURE, and defensive on purpose: both counts are re-validated (non-negative
 * integers only) exactly like adapter.js does for the fallback round, so a
 * hand-written or half-migrated ranking object degrades to "no history"
 * instead of injecting NaN into a comparator. The key format is the adapter's
 * `hop:<provider>/<model>` — the single evidence key shape in this plugin.
 *
 * @param {{provider:string, model:string}} hop
 * @param {Record<string, {ok?:unknown, fail?:unknown}>|undefined} evidence
 * @returns {{ok:number, fail:number}}
 */
function readOutcome(hop, evidence) {
  const entry = evidence && typeof evidence === 'object'
    ? evidence[`hop:${hop.provider}/${hop.model}`]
    : undefined
  if (!entry || typeof entry !== 'object') return { ok: 0, fail: 0 }
  const ok = Number.isInteger(entry.ok) && entry.ok > 0 ? entry.ok : 0
  const fail = Number.isInteger(entry.fail) && entry.fail > 0 ? entry.fail : 0
  return { ok, fail }
}

/**
 * TRUE when the ledger proves this hop has never worked: zero successes plus at
 * least `deadMinFailures` failures. Exported so the adapter's "replace a single
 * proven-dead configured hop" decision uses the SAME rule as the derivation
 * below instead of re-deriving the threshold by hand.
 *
 * @param {{provider:string, model:string}} hop
 * @param {Record<string, {ok?:unknown, fail?:unknown}>} [evidence]
 * @param {{deadMinFailures?:number}} [opts]
 * @returns {boolean}
 */
export function isProvenDeadHop(hop, evidence, { deadMinFailures } = {}) {
  if (!hop || typeof hop.provider !== 'string' || typeof hop.model !== 'string') return false
  const threshold = Number.isFinite(deadMinFailures) && deadMinFailures > 0
    ? Math.floor(deadMinFailures)
    : EVIDENCE_DEAD_MIN_FAILURES
  const { ok, fail } = readOutcome(hop, evidence)
  return ok === 0 && fail >= threshold
}

/**
 * Derive an evidence-ranked `smart` chain from the live route registry plus the
 * ledger's per-hop outcome history.
 *
 * WHY this exists: `smart` is meant to be the single channel, and
 * balanced/cost/speed are only biases on top of it. A configured chain whose
 * head model was dropped from the plan turns every request into one guaranteed
 * wasted hop followed by the brute-force fallback round (real ledger: 5231
 * attempts / 0 successes on the head alone). The ledger already answers "what
 * works right now", so the chain is derived from it instead of being guessed.
 *
 * Ordering (highest confidence first):
 *   0. has succeeded — highest success rate, then the larger absolute sample
 *      (a 100/102 route beats a 1/1 route at equal rate);
 *   1. no usable history — unproven, so it must never outrank a proven route
 *      but must stay reachable;
 *   2. failures only — fewest failures first. PROVEN-DEAD routes (see
 *      isProvenDeadHop) are dropped entirely: a hop with 0 successes and
 *      thousands of failures is a request the ledger already says will fail.
 * Ties keep the neutral discovery order (see discoverAutoChain), so the result
 * is deterministic and prefers no vendor, price or capability by name.
 *
 * PURE by contract: no fs, no ctx, no clock, no `this`. Both arguments are
 * read-only — the returned hops are fresh objects, so the caller's routes
 * array can never be mutated through the chain.
 *
 * @param {Array<{provider:string, models:Array<string|{id:string}>}>} routes
 *        live routes (ctx.llm.listProviders() + listModels())
 * @param {Record<string, {ok:number, fail:number}>} [outcomeEvidence]
 *        ranking.outcomeEvidence, keyed `hop:<provider>/<model>`
 * @param {{limit?:number, minSamples?:number, deadMinFailures?:number}} [opts]
 *        limit: max hops (default EVIDENCE_CHAIN_LIMIT; 0/undefined = default,
 *        never unlimited — one request must not walk the whole catalog).
 *        minSamples: samples needed before an outcome counts as history; a
 *        thinner entry is treated as "no history" so one lucky request cannot
 *        lead the chain (default 1 = every recorded sample counts).
 *        deadMinFailures: proven-dead threshold (default
 *        EVIDENCE_DEAD_MIN_FAILURES).
 * @returns {Array<{provider:string, model:string}>}
 */
export function deriveEvidenceChain(routes, outcomeEvidence, opts = {}) {
  const options = opts && typeof opts === 'object' ? opts : {}
  const limit = Number.isFinite(options.limit) && options.limit > 0
    ? Math.floor(options.limit)
    : EVIDENCE_CHAIN_LIMIT
  const deadMinFailures = Number.isFinite(options.deadMinFailures) && options.deadMinFailures > 0
    ? Math.floor(options.deadMinFailures)
    : EVIDENCE_DEAD_MIN_FAILURES
  const minSamples = Number.isFinite(options.minSamples) && options.minSamples > 0
    ? Math.floor(options.minSamples)
    : 1
  // discoverAutoChain(…, 0) = no cap: it already drops self-routing `smart`
  // routes, accepts both string and {id} model entries, and sorts neutrally.
  // Reusing it keeps ONE definition of "which hops exist" in this module.
  const pool = discoverAutoChain(routes, 0)
  const entries = []
  const seen = new Set()
  for (let index = 0; index < pool.length; index += 1) {
    const hop = pool[index]
    const key = `${hop.provider}/${hop.model}`
    if (seen.has(key)) continue
    seen.add(key)
    const { ok, fail } = readOutcome(hop, outcomeEvidence)
    // HARD EXCLUSION: a route the ledger proves has never worked is not a
    // candidate, whatever its position. Checked before the sample gate so a
    // raised minSamples cannot resurrect a dead route as "no history".
    if (ok === 0 && fail >= deadMinFailures) continue
    const total = ok + fail
    const group = total < minSamples ? 1 : ok > 0 ? 0 : 2
    entries.push({
      hop,
      index,
      // failRate is only ever compared inside group 0 (total > 0 there), so it
      // is a real ratio and never 0/0.
      rank: { group, ok: group === 0 ? ok : 0, fail: group === 2 ? fail : 0, rate: group === 0 ? fail / total : 0 },
    })
  }
  entries.sort((a, b) => a.rank.group - b.rank.group
    // Ascending FAILURE rate: the most reliable route leads.
    || a.rank.rate - b.rank.rate
    || b.rank.ok - a.rank.ok
    // Groups 0/1 always tie here (group 1 forces fail to 0, and in group 0
    // equal rate + equal ok implies equal fail), so this only reorders group 2.
    || a.rank.fail - b.rank.fail
    || a.index - b.index)
  return entries
    .slice(0, limit)
    .map(entry => ({ provider: entry.hop.provider, model: entry.hop.model }))
}

/**
 * Assemble the default `smart` chain for a user with no configured chains.
 *
 * WHY this exists: the pool used to be truncated to 4 hops in alphabetical
 * order BEFORE any ordering ran, so a strategy or the ledger's evidence could
 * only shuffle those 4 and every other discovered model was invisible. Here the
 * pool is the FULL registry: evidence orders it first (same rule as
 * deriveEvidenceChain), the strategy bias refines that order, and only then is
 * the attempt budget applied. Order answers "who is tried first"; the budget
 * answers "how far may one request walk" — two questions, two numbers.
 *
 * PURE: every external signal is injected (no fs, no ctx, no clock).
 *
 * @param {Array<{provider:string, models:Array<string|{id:string}>}>} routes
 * @param {{outcomeEvidence?:Record<string,{ok:number,fail:number}>,
 *          strategy?:string,
 *          isFree?:(hop:{provider:string,model:string})=>boolean,
 *          ttftFor?:(hop:{provider:string,model:string})=>number|undefined,
 *          limit?:number, deadMinFailures?:number}} [opts]
 *        limit: attempt budget applied AFTER ordering (default
 *        EVIDENCE_CHAIN_LIMIT; 0 = no cap, an explicit caller choice).
 *        deadMinFailures: proven-dead threshold.
 * @returns {Array<{provider:string, model:string}>}
 */
export function buildAutoChain(routes, {
  outcomeEvidence,
  excludedModels,
  strategy,
  isFree,
  ttftFor,
  limit,
  deadMinFailures,
} = {}) {
  const discovered = discoverAutoChain(routes, 0)
  const pool = filterExcludedHops(discovered, excludedModels)
  if (pool.length === 0) return []
  // Evidence over the WHOLE registry (not the pool size): deriveEvidenceChain
  // caps at `limit` BEFORE we can re-apply exclusions, so an excluded route
  // ranked early would eat a slot and drop an allowed one forever.
  const ranked = deriveEvidenceChain(routes, outcomeEvidence, {
    limit: discovered.length,
    ...(Number.isFinite(deadMinFailures) && deadMinFailures > 0 ? { deadMinFailures } : {}),
  })
  // The evidence pass sees the raw registry, so re-apply the user's hard
  // exclusions to its output: an excluded route must never re-enter the chain
  // through the evidence ranking (or the safety valve below).
  const allowed = new Set(pool.map(hop => `${hop.provider}/${hop.model}`))
  const rankedLive = ranked.filter(hop => allowed.has(`${hop.provider}/${hop.model}`))
  // SAFETY VALVE: if every route is proven dead the evidence pass returns [],
  // but handing the request zero candidates is worse than a hopeless attempt
  // while live routes still exist (same contract as the adapter's derivation).
  const ordered = rankedLive.length > 0 ? rankedLive : pool
  // 0 = the caller explicitly chose no cap; deriveOrderedChain already treats
  // 0/undefined as unlimited, so an absent budget keeps the documented default.
  const budget = limit === 0
    ? 0
    : Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : EVIDENCE_CHAIN_LIMIT
  return deriveOrderedChain(ordered, strategy, {
    isFree,
    ttftFor,
    limit: budget > 0 ? budget : undefined,
  })
}

/** Failure codes that make a hop switchable (see 方案盲点审查 §1 and 设计方案 §2). */
export const SWITCHABLE_CODES = new Set([
  'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'MINIMAX_H3_CREDENTIALS',
  'QUOTA', 'ACCOUNT_QUOTA', 'FREE_QUOTA',
  'INSUFFICIENT_BALANCE', 'BALANCE_LOW',
  'ACCOUNT_BANNED', 'ACCOUNT_SUSPENDED', 'ACCOUNT_DISABLED',
  'MODEL_UNSUPPORTED', 'UNKNOWN_MODEL', 'UNSUPPORTED_REASONING_EFFORT',
  'SERVER', '502', '503', 'TIMEOUT', '408', '504',
  'TRANSPORT', 'STREAM_CLOSED', 'RATE_LIMIT', 'FREE_COOLDOWN',
  'MALFORMED_RESPONSE', 'TOOL_CALL_INVALID', 'SSE_PARSE_ERROR', 'RESPONSE_PARSE_ERROR',
  'NETWORK', 'DNS', 'TLS', 'PROXY',
])

/**
 * Validate and normalize a chains object from configuration.
 * Invalid chains are dropped rather than silently producing broken requests.
 *
 * @param {unknown} value
 * @returns {Record<string, Array<{provider:string, model:string}>>}
 */
export function normalizeChains(value) {
  if (value === undefined || value === null) return structuredClone(DEFAULT_CHAINS)
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('smart provider config `chains` must be an object')
  }
  // Read through the same key migration index.js applies to config so a
  // persisted `chains.auto` lands on the default `chains.smart` tier.
  const migrated = migrateChainKeys(value)
  const result = {}
  for (const [outerModel, hops] of Object.entries(migrated ?? {})) {
    if (!Array.isArray(hops) || hops.length === 0) continue
    const normalized = []
    for (const hop of hops) {
      if (!hop || typeof hop.provider !== 'string' || typeof hop.model !== 'string') continue
      if (!hop.provider || !hop.model) continue
      normalized.push({ provider: hop.provider, model: hop.model })
    }
    if (normalized.length > 0) result[outerModel] = normalized
  }
  return Object.keys(result).length > 0 ? result : structuredClone(DEFAULT_CHAINS)
}

/**
 * Resolve the hop chain for one outer model id.
 * @param {string} outerModel
 * @param {Record<string, Array<{provider:string, model:string}>>} chains
 * @returns {Array<{provider:string, model:string}>}
 */
export function resolveChain(outerModel, chains, routing) {
  // Public input: a missing/odd chains object means "nothing configured",
  // never a TypeError. The dynamic branch below already assumed this.
  if (!chains || typeof chains !== 'object') chains = {}
  // P2 two-layer routing: optional third arg. When absent (all legacy
  // callers) the body below is byte-for-byte the original logic.
  if (routing && typeof routing === 'object' && Array.isArray(routing.dynamicAuto) && routing.dynamicAuto.length) {
    if (!Object.hasOwn(chains, outerModel) && !Object.hasOwn(chains, '*')) {
      // Only override the auto fallback; explicit user-configured model keys
      // and '*' remain authoritative (backward compatibility).
      if (typeof outerModel !== 'string' || !outerModel.includes('/')) return routing.dynamicAuto
    }
  }
  if (Object.hasOwn(chains, outerModel)) return chains[outerModel]
  if (Object.hasOwn(chains, '*')) return chains['*']
  // Unknown outer model: call it directly on its configured provider when it
  // is a `vendor/model` id; otherwise use the default (smart) chain. The
  // legacy `auto` key is kept as a read fallback for raw, unmigrated callers.
  if (typeof outerModel === 'string' && outerModel.includes('/')) {
    const slash = outerModel.indexOf('/')
    return [{
      provider: outerModel.slice(0, slash),
      model: outerModel.slice(slash + 1),
    }]
  }
  return chains.smart ?? chains.auto ?? []
}
