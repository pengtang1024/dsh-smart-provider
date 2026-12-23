/**
 * Offline token pricing lookup.
 *
 * C3 ruling (落地规格): the pricing table is USER DATA and is never shipped as
 * a product default. The product default lib/pricing.json contains ONLY
 * zero-price (free-tier) declarations written by scripts/gen-custom-routes.mjs.
 * The historical author export is demoted to lib/pricing.example.json and is
 * NEVER loaded by this module.
 *
 * Resolution order:
 *   1. DSH_SMART_PRICING_FILE env (explicit user table path)
 *   2. registry/pricing.user.json next to the plugin (imported user table)
 *   3. the product default table (zero-price declarations only)
 * A malformed user table degrades to the product default — never throws.
 * Any model without a real (non-zero) table row resolves to a coarse tier
 * estimate (estimated:true, priceTier free/low/mid/high, known:false) so the
 * UI stays honest about uncertainty without breaking requests.
 */

import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function userTablePath() {
  if (process.env.DSH_SMART_PRICING_FILE) return process.env.DSH_SMART_PRICING_FILE
  return join(HERE, '..', 'registry', 'pricing.user.json')
}

/** @type {Map<string, object>} key `${provider}/${model}` (lowercased) */
let INDEX
/** @type {'user'|'default'} which source populated INDEX (diagnostics) */
let SOURCE = 'default'

function buildIndex(doc) {
  const map = new Map()
  for (const entry of doc?.entries ?? []) {
    const key = `${entry.provider}/${entry.model}`.toLowerCase()
    map.set(key, entry)
  }
  return map
}

function tryLoad(path, source) {
  try {
    INDEX = buildIndex(JSON.parse(readFileSync(path, 'utf8')))
    SOURCE = source
    return true
  } catch { /* malformed or unreadable table -> keep trying, never break requests */ }
  return false
}

function loadIndex() {
  if (INDEX) return INDEX
  // 1. explicit env table  2. imported user table  3. product default.
  // The example export (pricing.example.json) is intentionally NOT on this
  // path: an example must never answer a real price query.
  if (!tryLoad(userTablePath(), 'user')) {
    // The product default ships with the plugin and must parse; if even that
    // fails, INDEX stays an empty map and every query resolves to estimates.
    tryLoad(join(HERE, 'pricing.json'), 'default')
  }
  if (!INDEX) INDEX = new Map()
  return INDEX
}

/** Which pricing source is active: 'user' (imported table) or 'default' (zero-price declarations only). */
export function pricingSource() {
  loadIndex()
  return SOURCE
}

/**
 * Drop the process-wide pricing cache so the next query re-reads the table.
 * Intended for tests and hot updates of the user table: the cache is otherwise
 * intentionally module-scoped (one file read per process).
 */
export function resetPricingCache() {
  INDEX = undefined
  SOURCE = 'default'
}

/** Whether the active table carries any real (non-zero) vendor price. */
export function pricingHasRealPrices() {
  for (const entry of loadIndex().values()) {
    if ((Number(entry.input) || 0) > 0 || (Number(entry.output) || 0) > 0) return true
  }
  return false
}

/**
 * Coarse tier guess for an unknown price, from the model id alone. Matches
 * nothing on purpose — this is a shape hint, not data. Free-suffixed ids and
 * embedded opencode-style gateway ids (opencode-*, x-opencode-) resolve to
 * 'free'; everything else is 'mid' unless the id marks a big/ultra variant.
 */
function tierGuess(provider, model) {
  // 2026-12-12 口径: the provider name is the least-trusted signal — the tier
  // hint keys off the MODEL id only (a `dsh-opencode-free/<plain>` is not free).
  const id = String(model ?? '').toLowerCase()
  if (id.includes('free') || id.includes('trial')) return 'free'
  if (/(ultra|max|heavy|opus|pro-max)/.test(id)) return 'high'
  if (/(mini|nano|lite|flash|small|fast)/.test(id)) return 'low'
  return 'mid'
}

/**
 * Relative cost of one coarse tier, in [0,1]. Ordering ONLY: consumers may
 * compare routes with it, but it is never a money figure, never billing
 * evidence and never a free declaration (see lib/free-policy.js).
 */
export const PRICE_TIER_PROXY = Object.freeze({ free: 0, low: 0.25, mid: 0.6, high: 1 })

/**
 * Coarse per-token estimate when no real price exists. All numbers are
 * placeholders; callers must surface estimated/known:false instead of money.
 */
function tierEstimate(provider, model) {
  const tier = tierGuess(provider, model)
  // Amounts are ZERO on purpose: an estimate is not data, so every consumer
  // that distinguishes "real price" from "no price" (ranking.js cost factor,
  // cost-stats savings) keeps its pre-C3 behavior and falls through to its
  // own user-tier proxy. The tier name is the coarse estimate signal.
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    known: false,
    estimated: true,
    priceTier: tier,
  }
}

/**
 * Fields explicitly present in the table row. `null`/missing means "the row
 * does not declare this field" (fall back / unsupported); a NUMBER — including
 * 0 — is a real declaration, and a declared zero (free cache reads) must stay
 * distinguishable from "no data".
 *
 * Without this marker the value-level fallback below would destroy that
 * distinction before any consumer sees it. A plain (JSON-safe) lookup object is
 * used instead of a Set so the price object stays serializable.
 */
function declaredFields(entry) {
  const declared = {}
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    if (entry?.[key] != null) declared[key] = true
  }
  return declared
}

function fromEntry(entry) {
  // A malformed rate is not a price. NaN would reach the ledger as
  // `price_known:true, estimated_cost_usd:null` and a negative rate would make
  // the route cheaper than free, so an unusable row is rejected as a whole.
  const rate = key => {
    if (entry?.[key] == null) return undefined
    const n = Number(entry[key])
    return Number.isFinite(n) && n >= 0 ? n : null
  }
  const input = rate('input')
  const output = rate('output')
  const cacheRead = rate('cacheRead')
  const cacheWrite = rate('cacheWrite')
  if ([input, output, cacheRead, cacheWrite].includes(null)) return null
  return {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: cacheRead ?? input ?? 0,
    cacheWrite: cacheWrite ?? input ?? 0,
    // Which of the four rates the row really declared (see above). The VALUES
    // keep the historical input-fallback so estimateCost()/priceFor() stay
    // byte-identical; only consumers that must tell 0 from "absent" read this.
    declared: declaredFields(entry),
    // A zero-priced row is a real declaration (free tier), not missing data.
    known: true,
  }
}

/**
 * Does this real table row declare ANY positive rate? A zero input/output is
 * not proof of a free route when a cache rate is paid, so the free stamp below
 * must not be applied to such a row.
 */
function hasPositiveDeclaredRate(price) {
  return ['input', 'output', 'cacheRead', 'cacheWrite'].some(key =>
    price.declared?.[key] === true && Number(price[key]) > 0)
}

/**
 * Resolve the per-token prices for one exact provider/model route.
 * Falls back to a bare-model match when a provider-qualified entry is absent,
 * preferring the cheapest entry so the estimate is conservative. Unknown
 * models get a coarse tier estimate (never the author's historical prices,
 * which live only in pricing.example.json and are never auto-loaded).
 *
 * @param {string} provider provider route id
 * @param {string} model model id
 * @returns {{input:number, output:number, cacheRead:number, cacheWrite:number,
 *            known:boolean, estimated?:boolean, priceTier?:string}}
 */
export function priceFor(provider, model) {
  const index = loadIndex()
  const bare = String(model ?? '').toLowerCase()
  const exact = index.get(`${provider}/${bare}`.toLowerCase())
  if (exact) {
    const price = fromEntry(exact)
    if (price) {
      if (price.input > 0 || price.output > 0) return price
      // A paid cache rate with zero input/output is a real (partial) price, not a
      // free declaration: keep it payable and leave the tier undeclared.
      if (hasPositiveDeclaredRate(price)) return { ...price, estimated: false }
      // A zero-priced row means the table declares this route free — honour it.
      return { ...price, estimated: false, priceTier: 'free' }
    }
  }
  // Provider-qualified fallback: match on model id alone, choose the lowest
  // combined input+output price so we never overstate spend.
  let best
  for (const [key, entry] of index) {
    if (key.slice(key.indexOf('/') + 1) !== bare) continue
    if (!best || (entry.input ?? 0) + (entry.output ?? 0) < (best.input ?? 0) + (best.output ?? 0)) {
      best = entry
    }
  }
  if (best) {
    const price = fromEntry(best)
    if (price) {
      if (price.input > 0 || price.output > 0) return price
      if (hasPositiveDeclaredRate(price)) return { ...price, estimated: false }
      return { ...price, estimated: false, priceTier: 'free' }
    }
  }
  // No table row anywhere -> coarse tier estimate. Never an historical price.
  return tierEstimate(provider, model)
}

/**
 * Resolve prices from an EXACT provider/model table row only. Used by the
 * free-signal classifier so a zero-price declaration for one route can never
 * be mistaken for a measured free price on a different route with the same
 * bare model id. Keeps priceFor()'s bare-model fallback intact for the
 * ranking cost factor. A miss is an explicit unknown estimate, never data.
 *
 * @param {string} provider provider route id
 * @param {string} model model id
 * @returns {{input:number, output:number, cacheRead:number, cacheWrite:number,
 *            known:boolean, estimated:boolean, priceTier?:string}}
 */
export function priceForExact(provider, model) {
  const index = loadIndex()
  const exact = index.get(`${provider}/${String(model ?? '').toLowerCase()}`.toLowerCase())
  if (!exact) return tierEstimate(provider, model)
  const price = fromEntry(exact)
  if (!price) return tierEstimate(provider, model)
  if (price.input > 0 || price.output > 0) return price
  if (hasPositiveDeclaredRate(price)) return { ...price, estimated: false }
  // A zero-priced row is a real declaration (free tier), not missing data.
  return { ...price, estimated: false, priceTier: 'free' }
}

/**
 * Estimate USD cost for one call from its token usage.
 *
 * Cache tokens are priced with the cache-specific rate when the table has
 * one; otherwise they fall back to the ordinary input rate. Counts in
 * dsh-llm's TokenUsage are DISJOINT (inputTokens excludes cached tokens).
 *
 * UNKNOWN PRICE IS NOT ZERO. When the table has no real row for this route the
 * cost is UNKNOWN and `estimatedCostUsd` is `null` — never 0. A known zero-price
 * declaration (a real free tier) is a different state and still returns 0. This
 * keeps "free" and "we don't know" distinguishable in the ledger and in every
 * cost consumer (ranking cost factor, stats, free policy).
 *
 * @param {object} usage TokenUsage-like {inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens}
 * @param {string} provider provider route
 * @param {string} model model id
 * @returns {{estimatedCostUsd:number|null, known:boolean, estimated?:boolean, priceTier?:string}}
 */
export function estimateCost(usage, provider, model) {
  // Ledger writing is a per-(provider, model) fact: use the EXACT row lookup,
  // the same one the free classifier and Host projection use. priceFor()'s
  // bare-model fallback would stamp another provider's zero-price declaration
  // (price_known:true, $0) onto this route. The bare fallback stays only for
  // the ranking cost factor (lib/ranking.js).
  const price = priceForExact(provider, model)
  if (price.known !== true) {
    // Coarse tier guess: no money figure exists. `estimated`/`priceTier` stay
    // as the honest uncertainty markers.
    return {
      estimatedCostUsd: null,
      known: false,
      ...(price.estimated ? { estimated: true, priceTier: price.priceTier } : {}),
    }
  }
  const input = Math.max(0, Number(usage?.inputTokens ?? 0)) * price.input
  const output = Math.max(0, Number(usage?.outputTokens ?? 0)) * price.output
  // A DECLARED zero cache rate is free, not "missing": `cacheRead || input`
  // would silently bill a `cacheRead: 0` row at the input rate. Only an
  // undeclared/null field falls back to input. Same rule as
  // resolveEffectivePrice, so the billed rate and the ranked rate cannot
  // disagree. Undeclared keeps the historical fallback (byte-identical).
  const cacheRate = key => {
    const fallbackToInput = price.declared?.[key] !== true
    return fallbackToInput ? price.input : price[key]
  }
  const cacheRead = Math.max(0, Number(usage?.cacheReadTokens ?? 0)) * cacheRate('cacheRead')
  const cacheWrite = Math.max(0, Number(usage?.cacheWriteTokens ?? 0)) * cacheRate('cacheWrite')
  return {
    estimatedCostUsd: input + output + cacheRead + cacheWrite,
    known: true,
    ...(price.estimated ? { estimated: true, priceTier: price.priceTier } : {}),
  }
}

/** Number of price entries loaded (for diagnostics/tests). */
export function priceCount() {
  return loadIndex().size
}
