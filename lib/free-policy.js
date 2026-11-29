/**
 * Single-source free-signal policy (Host side).
 *
 * NF2/task-24. User wording: "名字带 free 或者倍率为 0 的可以默认认为免费".
 * Ruling (free-contract task-23): name/multiplier/costModel/tier are WEAK or
 * USER-DECLARED signals — never hard billing evidence. This function is a pure
 * classifier: it reads the evidence passed in, writes no registry, and never
 * changes L1 billingTier / L2 health. A measured verdict or a real paid ledger
 * row always wins over any weak signal.
 *
 * Rule version is shared verbatim with the browser inline mirror in client.js
 * (free-client task-25) and is checked by free-verify task-26. Bump it only
 * when the decision semantics change, not for wording-only edits.
 */
export const FREE_SIGNAL_RULE_VERSION = 'free-signal-v2'

/** Level ladder: measured > declared > weak > none. */
export const FREE_SIGNAL_LEVELS = Object.freeze(['measured', 'declared', 'weak', 'none'])

// provenance 确认的真实零成本样本阈值；与 FREE_LEDGER_SAMPLES 对齐但本模块独立声明，避免耦合。
export const CONFIRMED_FREE_SAMPLES = 20

const PAID_SOURCE_RE = /paid|meter|subscription|credit|go-plus/i

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function hasFreeName(input) {
  // Only the four explicit ids are considered: flash / trial / preview are NOT
  // free signals on their own (a route named 'flash' can still be paid).
  // Case-insensitive, substring match; 'hy4-flash-free' hits because of 'free'.
  return [input.provider, input.model, input.name, input.group]
    .some(value => typeof value === 'string' && value.toLowerCase().includes('free'))
}

/** Real price-table row: explicitly known and NOT a coarse tier estimate. */
function isRealPrice(price) {
  const p = asObject(price)
  return !!(p && p.known === true && p.estimated !== true)
}

function positivePrice(price) {
  if (!isRealPrice(price)) return false
  const inputPrice = Number(price.input ?? 0)
  const outputPrice = Number(price.output ?? 0)
  return (Number.isFinite(inputPrice) && inputPrice > 0) || (Number.isFinite(outputPrice) && outputPrice > 0)
}

function zeroPrice(price) {
  if (!isRealPrice(price)) return false
  const inputPrice = Number(price.input ?? 0)
  const outputPrice = Number(price.output ?? 0)
  return Number.isFinite(inputPrice) && Number.isFinite(outputPrice)
    && inputPrice === 0 && outputPrice === 0
}

function paidLedger(billing) {
  const b = asObject(billing)
  if (!b) return false
  if ((Number.isFinite(b.cost) && b.cost > 0)
    || (Number.isFinite(b.costUsd) && b.costUsd > 0)
    || (Number.isFinite(b.estimatedCostUsd) && b.estimatedCostUsd > 0)
    || (Number.isFinite(b.meteredSamples) && b.meteredSamples > 0)
    || (Number.isFinite(b.paidCalls) && b.paidCalls > 0)) return true
  const source = typeof b.billingSource === 'string' ? b.billingSource : ''
  return PAID_SOURCE_RE.test(source)
}

function freeLedger(billing) {
  const b = asObject(billing)
  if (!b) return false
  const source = typeof b.billingSource === 'string' ? b.billingSource : ''
  return /free|trial|bonus|allowance/i.test(source)
}

/**
 * Classify a provider/model route into a free signal.
 *
 * @param {{provider?:string, model?:string, name?:string, group?:string,
 *          multiplier?:number, priceMultiplier?:number, costModel?:string,
 *          priceTier?:string, probeVerdict?:string,
 *          billing?:{freeSamples?:number, meteredSamples?:number,
 *                    confirmedFree?:number, billingSource?:string},
 *          price?:object}} input
 * @returns {{free:boolean, level:'measured'|'declared'|'weak'|'none',
 *            evidence:string, source:string}}
 */
export function freeSignal(input) {
  const i = asObject(input) ?? {}
  const verdict = typeof i.probeVerdict === 'string' ? i.probeVerdict : ''
  const b = asObject(i.billing)
  const price = asObject(i.price)
  // Two spellings of the same user-declared multiplier: 'multiplier' is the
  // canonical name, 'priceMultiplier' is the account ranking field name.
  // A non-number ('0', null, missing, negative, NaN/Infinity) is NOT zero.
  const rawMultiplier = i.multiplier === undefined ? i.priceMultiplier : i.multiplier
  const multiplierZero = typeof rawMultiplier === 'number'
    && Number.isFinite(rawMultiplier) && rawMultiplier === 0
  const costModelFree = typeof i.costModel === 'string' && i.costModel.toLowerCase() === 'free'

  // 1. Hard paid evidence beats everything, including a measured free verdict.
  if (verdict === 'metered' || paidLedger(b) || positivePrice(price)) {
    return { free: false, level: 'none',
      evidence: verdict === 'metered' ? 'probe verdict metered'
        : positivePrice(price) ? 'real price table row is positive'
          : 'paid billing evidence',
      source: verdict === 'metered' ? 'probe' : positivePrice(price) ? 'price' : 'billing' }
  }
  // 2. Measured free evidence: probe verdict or a real zero-price table row.
  if (verdict === 'free' || zeroPrice(price)) {
    return { free: true, level: 'measured',
      evidence: verdict === 'free' ? 'probe verdict free' : 'real price table row is zero',
      source: verdict === 'free' ? 'probe' : 'price' }
  }
  // 2a. provenance 确认的真实零成本样本足够多（20+）时也是 measured 证据。
  // 占位零 / price_known=false 的零不会进入 confirmedFree（由写入侧 gate 保证），
  // 付费硬否决已在规则 1 优先处理，这里不会把付费路线误判为免费。
  const confirmedFree = b && Number.isFinite(b.confirmedFree) ? b.confirmedFree : 0
  if (confirmedFree >= CONFIRMED_FREE_SAMPLES) {
    return { free: true, level: 'measured',
      evidence: '20+ provenance-confirmed zero-cost samples', source: 'ledger' }
  }
  // 2b. Upstream free billing source is real evidence but weaker than a probe
  // verdict; keep it 'measured' so a user may still see "确认免费". Never
  // override a paid source because rule 1 already handled that case.
  if (freeLedger(b)) {
    return { free: true, level: 'measured', evidence: 'free upstream billing source', source: 'billing' }
  }
  // 3. User-declared defaults: multiplier 0 or costModel 'free'.
  if (multiplierZero || costModelFree) {
    return { free: true, level: 'declared',
      evidence: multiplierZero ? 'priceMultiplier=0 (declared)' : 'costModel=free (declared)',
      source: 'declared' }
  }
  // 4. Name / tier weak signals. 'unknown' verdict does not block these.
  if (hasFreeName(i)) {
    return { free: true, level: 'weak', evidence: 'name contains free (unmeasured)', source: 'name' }
  }
  if (typeof i.priceTier === 'string' && i.priceTier.toLowerCase() === 'free') {
    return { free: true, level: 'weak', evidence: 'user-declared priceTier=free', source: 'tier' }
  }
  // 5. No signal at all — never claim free.
  return { free: false, level: 'none', evidence: 'no free signal', source: 'none' }
}

/**
 * Fixed cross-implementation vectors. The browser mirror (client.js) and the
 * Host implementation must agree on free + level for every row; evidence and
 * source wording may differ. Exported for test/free-policy.test.mjs and for
 * task-26's mirror-consistency gate.
 */
export const FREE_POLICY_VECTORS = Object.freeze([
  { name: 'name-free', input: { provider: 'x-opencode-free', model: 'hy4-flash-free' }, expected: { free: true, level: 'weak' } },
  { name: 'multiplier-zero', input: { model: 'm', multiplier: 0 }, expected: { free: true, level: 'declared' } },
  { name: 'price-multiplier-zero-alias', input: { model: 'm', priceMultiplier: 0 }, expected: { free: true, level: 'declared' } },
  { name: 'multiplier-string-zero', input: { model: 'm', multiplier: '0' }, expected: { free: false, level: 'none' } },
  { name: 'multiplier-null', input: { model: 'm', multiplier: null }, expected: { free: false, level: 'none' } },
  { name: 'multiplier-missing', input: { model: 'm' }, expected: { free: false, level: 'none' } },
  { name: 'multiplier-negative', input: { model: 'm', multiplier: -1 }, expected: { free: false, level: 'none' } },
  { name: 'cost-model-free', input: { model: 'm', costModel: 'free' }, expected: { free: true, level: 'declared' } },
  { name: 'probe-free', input: { model: 'm', probeVerdict: 'free' }, expected: { free: true, level: 'measured' } },
  { name: 'probe-metered', input: { model: 'm', probeVerdict: 'metered', name: 'free-model', multiplier: 0 }, expected: { free: false, level: 'none' } },
  { name: 'probe-unknown-name-free', input: { model: 'hy4flash-free', probeVerdict: 'unknown' }, expected: { free: true, level: 'weak' } },
  { name: 'probe-unknown-multiplier-zero', input: { model: 'm', probeVerdict: 'unknown', multiplier: 0 }, expected: { free: true, level: 'declared' } },
  { name: 'real-zero-price', input: { model: 'm', price: { known: true, estimated: false, input: 0, output: 0 } }, expected: { free: true, level: 'measured' } },
  { name: 'real-positive-price', input: { model: 'free-model', price: { known: true, estimated: false, input: 1e-6, output: 2e-6 } }, expected: { free: false, level: 'none' } },
  { name: 'estimated-zero-price-not-free', input: { model: 'm', price: { known: false, estimated: true, input: 0, output: 0, priceTier: 'free' } }, expected: { free: false, level: 'none' } },
  { name: 'ledger-positive-cost', input: { model: 'free-model', billing: { costUsd: 0.01 } }, expected: { free: false, level: 'none' } },
  { name: 'ledger-paid-source', input: { model: 'free-model', billing: { billingSource: 'subscription-credit' } }, expected: { free: false, level: 'none' } },
  { name: 'ledger-free-source', input: { model: 'm', billing: { billingSource: 'free-allowance' } }, expected: { free: true, level: 'measured' } },
  { name: 'confirmed-free-samples-measured', input: { model: 'm', billing: { confirmedFree: 20 } }, expected: { free: true, level: 'measured' } },
  { name: 'confirmed-free-samples-paid-veto', input: { model: 'free-model', billing: { confirmedFree: 25 }, price: { known: true, estimated: false, input: 1e-6, output: 2e-6 } }, expected: { free: false, level: 'none' } },
  { name: 'no-price-weak-signal', input: { model: 'm', name: 'free-tier' }, expected: { free: true, level: 'weak' } },
  { name: 'flash-not-free', input: { model: 'deepseek-v4-flash', provider: 'opencode-go' }, expected: { free: false, level: 'none' } },
  { name: 'price-tier-free-weak', input: { model: 'm', priceTier: 'free' }, expected: { free: true, level: 'weak' } },
  { name: 'uppercase-free', input: { provider: 'OPENCODE-GO', model: 'Beam-FREE' }, expected: { free: true, level: 'weak' } },
  { name: 'group-free', input: { model: 'm', group: 'Free-Tier' }, expected: { free: true, level: 'weak' } },
  { name: 'empty-input', input: {}, expected: { free: false, level: 'none' } },
])

/**
 * Host-only exact-tuple availability registry lookup + billing projection.
 *
 * Single source for lib/remote.js (availabilityStatus wire projection) and
 * lib/adapter.js (fallback free sort). Both chains previously inlined the same
 * four-field mapping and disagreed on tuple validation; this helper is the one
 * place that owns both. It stays dependency-free so free-policy.js remains a
 * pure leaf module and the browser inline mirror in client.js is unaffected.
 *
 * Strict validation (the remote.js ruling): reject virtual routes, reject a
 * missing `key`, and reject a key whose provider/modelId do not match the
 * requested tuple. The key spelling is registryKey() at
 * lib/availability.js:82 (`${provider}::${modelId}`), inlined here to keep this
 * module dependency-free (no import cycle back into the availability layer).
 *
 * @param {object|undefined} registry L1 availabilityRegistry
 * @param {string|undefined} provider
 * @param {string|undefined} modelId
 * @returns {{meteredSamples:number, freeSamples:number, confirmedFree:number,
 *            billingSource?:'metered'|'free'}|undefined}
 */
export function registryFreeBilling(registry, provider, modelId) {
  const reg = asObject(registry)
  if (!reg || !provider) return undefined
  // Exact tuple only: a bare modelId winner would leak one route's measured
  // zero-cost evidence into every same-named route.
  const candidate = reg[`${provider}::${modelId}`]
  if (!candidate || candidate.key?.isVirtual === true
    || candidate.key?.provider !== provider || candidate.key?.modelId !== modelId) return undefined
  const b = asObject(candidate.billing)
  if (!b) return undefined
  return {
    meteredSamples: b.meteredSamples ?? 0,
    freeSamples: b.freeSamples ?? 0,
    confirmedFree: b.confirmedFree ?? 0,
    // upstreamMetered/upstreamFree are the L1 signal carriers; a metered
    // source is hard paid evidence and therefore wins over an upstream free.
    billingSource: b.upstreamMetered ? 'metered' : b.upstreamFree ? 'free' : undefined,
  }
}
