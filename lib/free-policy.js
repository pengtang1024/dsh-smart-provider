/**
 * Single-source free-signal policy (Host side).
 *
 * NF2/task-24. User wording: "名字带 free 或者倍率为 0 的可以默认认为免费".
 * v2.28.2 (user-confirmed final wording) narrows "truly free" to exactly three
 * classes of evidence:
 *   1. the MODEL name contains `free` — model id / display name only (weak,
 *      unmeasured), e.g. `hy4-flash-free`. Provider / group names are NOT a
 *      free signal (user口径 2026-12-12): the provider name is the least
 *      trusted evidence — `dsh-opencode-free` does not make its models free;
 *   2. a zero multiplier or a zero price — `multiplier=0` /
 *      `priceMultiplier=0`, a real zero-price table row (`zeroPrice(price)`),
 *      and the declarative `costModel='free'` default of the same family;
 *   3. a measured probe `verdict === 'free'`.
 *
 * Everything ledger-derived stopped counting as of v2.28.2 — the upstream
 * billing source merely reporting free (the removed `freeLedger` rule), the
 * 20+ zero-cost sample counter (`confirmedFree >= CONFIRMED_FREE_SAMPLES`) and
 * the user-declared `priceTier === 'free'`. The ledger may still VETO a route
 * (positive cost / paid source); it can never grant free.
 *
 * This function is a pure classifier: it reads the evidence passed in, writes
 * no registry, and never changes L1 billingTier / L2 health. Hard paid evidence
 * (probe `metered`, a paid ledger row, a real positive price row) keeps the
 * highest priority and wins over any of the three classes above.
 *
 * Rule version is shared verbatim with the browser inline mirror in client.js
 * (free-client task-25) and is checked by free-verify task-26. The id stays
 * `free-signal-v2` in this patch: both mirrors changed in the same commit and
 * versioning is owned by the release, not by this file.
 */
export const FREE_SIGNAL_RULE_VERSION = 'free-signal-v2'

/** Level ladder: measured > declared > weak > none. */
export const FREE_SIGNAL_LEVELS = Object.freeze(['measured', 'declared', 'weak', 'none'])

// provenance 确认的真实零成本样本阈值。v2.28.2 起不再参与免费判定，常量保留导出
// 只为不破坏既有导入；任何判定路径都不读它。
export const CONFIRMED_FREE_SAMPLES = 20

const PAID_SOURCE_RE = /paid|meter|subscription|credit|go-plus/i

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function hasFreeName(input) {
  // User口径 2026-12-12: provider / group names are the LEAST trusted signal —
  // they are excluded. Free judgement rests on the model name, the multiplier
  // and the returned price/probe verdict. Only the model id and its display
  // name count as a (weak, unmeasured) name signal: 'hy4-flash-free' hits,
  // 'dsh-opencode-free/<any-model>' alone does not. 'flash' / 'trial' are NOT
  // free signals on their own (a model named 'flash' can still be paid).
  return [input.model, input.name]
    .some(value => typeof value === 'string' && value.toLowerCase().includes('free'))
}

/** Real price-table row: explicitly known and NOT a coarse tier estimate. */
function isRealPrice(price) {
  const p = asObject(price)
  return !!(p && p.known === true && p.estimated !== true)
}

function positivePrice(price) {
  if (!isRealPrice(price)) return false
  // All four rates count: a cache-only paid row is not free just because its
  // input/output are zero.
  return ['input', 'output', 'cacheRead', 'cacheWrite'].some(key => {
    const value = Number(price[key] ?? 0)
    return Number.isFinite(value) && value > 0
  })
}

function zeroPrice(price) {
  if (!isRealPrice(price)) return false
  return ['input', 'output', 'cacheRead', 'cacheWrite'].every(key => {
    const value = Number(price[key] ?? 0)
    return Number.isFinite(value) && value === 0
  })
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

/**
 * Classify a provider/model route into a free signal.
 *
 * Exactly three classes of evidence count as free (paid veto aside):
 *   1. probe `verdict === 'free'` or a real (non-estimated) zero price row;
 *   2. `multiplier`/`priceMultiplier` = 0 or `costModel === 'free'`;
 *   3. the MODEL id or display name containing `free`. Provider / group names
 *      are excluded (least-trusted signal; see 2026-12-12 口径).
 * `billing` is read for the PAID veto only: `billing.confirmedFree` /
 * `billing.freeSamples`, a `billingSource` reporting free, and the user-declared
 * `priceTier === 'free'` stopped counting as of v2.28.2.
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
  // Removed in v2.28.2 (user口径): provenance-confirmed zero-cost samples
  // (`confirmedFree`) and an upstream billing source reporting free are NOT
  // free evidence — the ledger may only veto, never grant free.
  // 3. User-declared defaults: multiplier 0 or costModel 'free'.
  if (multiplierZero || costModelFree) {
    return { free: true, level: 'declared',
      evidence: multiplierZero ? 'priceMultiplier=0 (declared)' : 'costModel=free (declared)',
      source: 'declared' }
  }
  // 4. Name weak signal. 'unknown' verdict does not block it.
  if (hasFreeName(i)) {
    return { free: true, level: 'weak', evidence: 'name contains free (unmeasured)', source: 'name' }
  }
  // 5. No signal at all — never claim free.
  return { free: false, level: 'none', evidence: 'no free signal', source: 'none' }
}

/**
 * Fixed cross-implementation vectors. The browser mirror (client.js) and the
 * Host implementation must agree on free + level for every row; evidence and
 * source wording may differ. Exported for test/free-policy.test.mjs and for
 * task-26's mirror-consistency gate.
 *
 * The negative rows `billing-free-source-not-free`,
 * `confirmed-free-samples-not-free` and `price-tier-free-not-free` pin the
 * v2.28.2 narrowing: ledger billing inference, the 20+ zero-cost sample counter
 * and the user-declared priceTier must classify as {free:false, level:'none'}
 * on both sides of the mirror.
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
  // v2.28.2: a free upstream billing source is no longer evidence — the ledger
  // may only veto. The row now proves the reverse (false, not measured-free).
  { name: 'billing-free-source-not-free', input: { model: 'm', billing: { billingSource: 'free-allowance' } }, expected: { free: false, level: 'none' } },
  // v2.28.2: 20+ zero-cost samples (confirmedFree) no longer grant free;
  // `confirmedFree` is kept on the billing wire but never read for a verdict.
  { name: 'confirmed-free-samples-not-free', input: { model: 'm', billing: { confirmedFree: 20 } }, expected: { free: false, level: 'none' } },
  { name: 'confirmed-free-samples-paid-veto', input: { model: 'free-model', billing: { confirmedFree: 25 }, price: { known: true, estimated: false, input: 1e-6, output: 2e-6 } }, expected: { free: false, level: 'none' } },
  { name: 'no-price-weak-signal', input: { model: 'm', name: 'free-tier' }, expected: { free: true, level: 'weak' } },
  { name: 'flash-not-free', input: { model: 'deepseek-v4-flash', provider: 'opencode-go' }, expected: { free: false, level: 'none' } },
  // v2.28.2: the user-declared `priceTier === 'free'` label is not a signal.
  { name: 'price-tier-free-not-free', input: { model: 'm', priceTier: 'free' }, expected: { free: false, level: 'none' } },
  { name: 'uppercase-free', input: { provider: 'OPENCODE-GO', model: 'Beam-FREE' }, expected: { free: true, level: 'weak' } },
  // 2026-12-12 口径: provider / group names are the least-trusted evidence and
  // never grant free on their own. Both rows now prove the reverse (none), so a
  // route under `dsh-opencode-free` with a plain model name is NOT assumed free.
  { name: 'provider-name-free-not-signal', input: { provider: 'dsh-opencode-free', model: 'm' }, expected: { free: false, level: 'none' } },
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
