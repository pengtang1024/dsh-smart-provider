/**
 * Unit tests for lib/ranking.js — 账号池择优设计.md §9 acceptance list.
 * Run: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/ranking.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  RANKING_STRATEGIES, RANKING_CONFIG_SCHEMA, ACCOUNT_RANKING_FIELDS,
  PRICE_FIELD_REGISTRY, DEFAULT_TOKEN_MIX, DEFAULT_RANKING_CONFIG,
  normalizeRankingConfig, normalizeAccountRanking, resolveEffectivePrice,
  estimateTypicalCost, scoreAccounts, explainScore, rankAccountsForHop,
  resolveWeights, observedTokenMix, observedReliability, observedSpeed, measuredSpeedScore,
  observedOutcomes,
  DEFAULT_EVIDENCE_WINDOW_DAYS, resolveEvidenceWindowDays, dropRequestLevelFailures,
  observedCacheShare, failureSignature, publicRankingView, filterRecentRows,
  observedAccountAttempts,
  DEFAULT_AUTO_CHAIN_LIMIT, AUTO_CHAIN_LIMIT_CEILING,
} from '../lib/ranking.js'
import { resolveRoutingPolicy } from '../lib/routing.js'

// task-2 (pricing2) changed lib/pricing.js: with no user table the module now
// answers coarse tier estimates instead of the historical author prices. The
// two tests below assert the table/fallback RESOLUTION BRANCHES of
// resolveEffectivePrice, so this suite pins the explicit author export
// (lib/pricing.example.json) BEFORE any price lookup runs — pricing.js
// memoizes its index on first use, and ranking.js binds priceFor statically,
// so the env must be set before the first resolveEffectivePrice call in this
// process. Assertions themselves are unchanged from the pre-task-2 suite.
process.env.DSH_SMART_PRICING_FILE = new URL('../lib/pricing.example.json', import.meta.url).pathname

function account(id, extra = {}) {
  // `provider` is a base field, not a ranking field: keep it out of the
  // ranking normalizer so route-layer tests see the intended provider.
  const { provider = 'p', ...rankingFields } = extra
  return {
    id,
    provider,
    models: ['m1'],
    ...normalizeAccountRanking(rankingFields),
  }
}

function enabled(strategy, overrides = {}) {
  return normalizeRankingConfig({ enabled: true, strategy, ...overrides })
}

// ---------------------------------------------------------------------------
// §9.7 metadata is pure JSON
// ---------------------------------------------------------------------------

test('metadata schemas are JSON-serializable and contain no function values', () => {
  for (const value of [RANKING_CONFIG_SCHEMA, ACCOUNT_RANKING_FIELDS, PRICE_FIELD_REGISTRY, DEFAULT_TOKEN_MIX, DEFAULT_RANKING_CONFIG]) {
    const json = JSON.stringify(value)
    assert.ok(json.length > 0)
    assert.deepEqual(JSON.parse(json), value)
  }
  assert.deepEqual(RANKING_STRATEGIES.map(s => s.id), [
    'legacy', 'balanced', 'cost-first', 'speed-first', 'tier-first', 'custom',
  ])
})

// ---------------------------------------------------------------------------
// §8 resolveWeights
// ---------------------------------------------------------------------------

test('resolveWeights normalizes presets and custom weights to sum 1', () => {
  for (const id of ['balanced', 'cost-first', 'speed-first', 'tier-first']) {
    const w = resolveWeights(id)
    assert.ok(Math.abs(Object.values(w).reduce((a, b) => a + b, 0) - 1) < 1e-9, id)
  }
  const custom = resolveWeights('custom', { cost: 7, speed: 2, tier: 1, load: 0 })
  assert.ok(Math.abs(custom.cost - 0.7) < 1e-9)
  assert.equal(custom.load, 0)
})

// ---------------------------------------------------------------------------
// §9.2 / §4.4 preset scoring produces different first choices
// ---------------------------------------------------------------------------

const CANDIDATES = [
  account('A', { tier: 'premium', speedTier: 'fast', priceTier: 'high', weight: 1 }),
  account('B', { tier: 'standard', speedTier: 'normal', priceTier: 'mid', weight: 1 }),
  account('C', { tier: 'backup', speedTier: 'slow', priceTier: 'low', weight: 1 }),
]

test('scoreAccounts: cost-first prefers cheap backup, speed/tier-first prefers premium fast', () => {
  const ctx = { domain: CANDIDATES, usage: new Map() }
  const costFirst = scoreAccounts(CANDIDATES, 'm1', enabled('cost-first'), ctx)
    .sort((a, b) => b.score - a.score)
  const speedFirst = scoreAccounts(CANDIDATES, 'm1', enabled('speed-first'), ctx)
    .sort((a, b) => b.score - a.score)
  const tierFirst = scoreAccounts(CANDIDATES, 'm1', enabled('tier-first'), ctx)
    .sort((a, b) => b.score - a.score)
  assert.equal(costFirst[0].account.id, 'C')
  assert.equal(speedFirst[0].account.id, 'A')
  assert.equal(tierFirst[0].account.id, 'A')
})

// ---------------------------------------------------------------------------
// §9.1 / §6 backward compatibility
// ---------------------------------------------------------------------------

test('rankAccountsForHop legacy path matches the old comparator exactly', () => {
  const a = account('a', { provider: 'opencode-go' })
  const b = account('b', { provider: 'opencode-go-alt' })
  const usage = new Map([['b', 0], ['a', 5]])
  const ranked = rankAccountsForHop([a, b], [a, b], 'm1', { provider: 'opencode-go' }, enabled('legacy'), { usage })
  // route preferred first (a), even though a has higher usage.
  assert.deepEqual(ranked.map(x => x.id), ['a', 'b'])
})

test('disabled ranking returns neutral explanation', () => {
  const exp = explainScore(account('x'), 'm1', normalizeRankingConfig({ enabled: false }), {})
  assert.equal(exp.score, null)
  assert.ok(exp.why[0].includes('未启用'))
})

// ---------------------------------------------------------------------------
// §9.3 resolveEffectivePrice priority chain
// ---------------------------------------------------------------------------

test('resolveEffectivePrice: per-model override > global override > table > fallback > tier-proxy', () => {
  const base = { provider: 'p', models: ['m1'] }
  // per-model override
  assert.equal(resolveEffectivePrice({ ...base, ranking: { priceOverrides: { m1: { input: 0.5 } } } }, 'm1', 'input').source, 'override')
  assert.equal(resolveEffectivePrice({ ...base, ranking: { priceOverrides: { m1: { input: 0.5 } } } }, 'm1', 'input').usdPerToken, 0.5)
  // global override
  assert.equal(resolveEffectivePrice({ ...base, ranking: { priceOverrides: { output: 0.7 } } }, 'm1', 'output').source, 'override')
  // table lookup (xiaomi/mimo-v2.6-flash exists in pricing.json)
  const t = resolveEffectivePrice({ provider: 'xiaomi' }, 'mimo-v2.6-flash', 'input')
  assert.ok(t.usdPerToken > 0)
  assert.ok(['table', 'fallback'].includes(t.source))
  // tier-proxy when no table data
  const proxy = resolveEffectivePrice({ ...base, ranking: { priceTier: 'low' } }, 'no-such-model-xyz', 'input')
  assert.equal(proxy.source, 'tier-proxy')
  assert.equal(proxy.known, false)
  // neutral when no tier either
  const neutral = resolveEffectivePrice({ ...base }, 'no-such-model-xyz', 'input')
  assert.equal(neutral.usdPerToken, 0)
  assert.equal(neutral.source, 'neutral')
})

test('cacheRead:null falls back to input (via priceFor path fallback)', () => {
  // opencode-go/gpt-5.6-luna has cacheWrite:null in pricing.json; our registry
  // maps cacheWrite fallback -> input, so a positive price must resolve.
  const r = resolveEffectivePrice({ provider: 'opencode-go' }, 'gpt-5.6-luna', 'cacheWrite')
  assert.ok(r.usdPerToken > 0)
  assert.ok(['table', 'fallback'].includes(r.source))
})

// ---------------------------------------------------------------------------
// §9.4 subscription / free cost models
// ---------------------------------------------------------------------------

test('subscription quotaCost and free costModel drive effective cost', () => {
  const sub = account('sub', { costModel: 'subscription', quotaCost: 0.35 })
  assert.equal(estimateTypicalCost(sub, 'm1', enabled('balanced')).usdPerTypicalToken, 0.35)
  // out-of-range quotaCost clamps to [0,1]
  const sub2 = account('sub2', { costModel: 'subscription', quotaCost: 5 })
  assert.equal(estimateTypicalCost(sub2, 'm1', enabled('balanced')).usdPerTypicalToken, 1)
  const free = account('free', { costModel: 'free' })
  assert.equal(estimateTypicalCost(free, 'm1', enabled('balanced')).usdPerTypicalToken, 0)
  const freeScored = scoreAccounts([free], 'm1', enabled('cost-first'), { domain: [free], usage: new Map() })
  assert.equal(freeScored[0].factors.cost, 1)
})

// ---------------------------------------------------------------------------
// §9.5 tierDirection / respectHopRoute / priorityMode
// ---------------------------------------------------------------------------

test('P0-b: a LONE known paid price is not the cheapest (degenerate range)', () => {
  // Regression: costRange() with one known sample has lo === hi, and normLow()
  // returns 1 there. That handed the ONLY priced route — even the dearest one —
  // the top of the cost factor, above every unpriced route (neutral 0.5).
  // A single positive price carries no relative information, so it must stay
  // neutral. A lone ZERO is different: free is absolutely the cheapest.
  //
  // Construction notes (each one was needed to hit the real path):
  //  - every weighted field must be overridden, or estimateTypicalCost reports
  //    rankable:false and BOTH routes collapse to neutral without ever testing
  //    the degenerate range;
  //  - the unpriced route must declare NO priceTier, otherwise
  //    normalizeAccountRanking's default 'mid' turns it into a tier-proxy
  //    "known" sample that enters the cost range and skews the comparison.
  // override the proxy source field itself (`priceTier`), not `tier`
  const unpriced = { ...normalizeAccountRanking({}), priceTier: undefined }
  const expensive = {
    id: 'EXP', provider: 'p', models: ['m1'],
    ...normalizeAccountRanking({
      priceOverrides: { input: 9e-6, output: 3e-5, cacheRead: 9e-7, cacheWrite: 9e-6 },
    }),
  }
  const unknown = { id: 'UNK', provider: 'p', models: ['m1'], ...unpriced }
  const cfg = enabled('cost-first')
  const scored = scoreAccounts([expensive, unknown], 'zzz-no-table-row-xyz', cfg,
    { domain: [expensive, unknown], usage: new Map() })
  const byId = new Map(scored.map(item => [item.account.id, item.factors.cost]))
  assert.equal(byId.get('EXP'), 0.5, 'a lone positive-price sample must not claim the cheapest slot')
  assert.equal(byId.get('UNK'), 0.5, 'an unpriced route stays neutral')

  // The free case keeps its absolute verdict: zero is provably cheapest.
  const free = account('FREE', { costModel: 'free' })
  const freeScored = scoreAccounts([free], 'm1', cfg,
    { domain: [free], usage: new Map() })
  assert.equal(freeScored[0].factors.cost, 1, 'a lone free route is still the cheapest (absolute)')
})

test('tierDirection low reverses tier preference', () => {
  const premium = account('premium', { tier: 'premium' })
  const backup = account('backup', { tier: 'backup' })
  const ctx = { domain: [premium, backup], usage: new Map() }
  const high = scoreAccounts([premium, backup], 'm1', enabled('tier-first', { tierDirection: 'high' }), ctx)
  const low = scoreAccounts([premium, backup], 'm1', enabled('tier-first', { tierDirection: 'low' }), ctx)
  assert.ok(high.find(x => x.account.id === 'premium').factors.tier > high.find(x => x.account.id === 'backup').factors.tier)
  assert.ok(low.find(x => x.account.id === 'premium').factors.tier < low.find(x => x.account.id === 'backup').factors.tier)
})

test('respectHopRoute false removes the route hard layer', () => {
  const same = account('same', { provider: 'p', tier: 'backup', speedTier: 'slow', priceTier: 'low' })
  const cross = account('cross', { provider: 'q', tier: 'premium', speedTier: 'fast', priceTier: 'high' })
  const cfgOn = enabled('speed-first', { respectHopRoute: true })
  const cfgOff = enabled('speed-first', { respectHopRoute: false })
  const ctx = { domain: [same, cross], usage: new Map() }
  const withRoute = rankAccountsForHop([same, cross], [same, cross], 'm1', { provider: 'p' }, cfgOn, ctx)
  const withoutRoute = rankAccountsForHop([same, cross], [same, cross], 'm1', { provider: 'p' }, cfgOff, ctx)
  assert.equal(withRoute[0].id, 'same')
  assert.equal(withoutRoute[0].id, 'cross')
})

test('priorityMode hard layers priority; soft only tiebreaks', () => {
  const p0 = account('p0', { priority: 0, tier: 'backup', speedTier: 'slow' })
  const p1 = account('p1', { priority: 1, tier: 'premium', speedTier: 'fast' })
  const hard = rankAccountsForHop([p0, p1], [p0, p1], 'm1', { provider: 'p' }, enabled('speed-first', { priorityMode: 'hard' }), { domain: [p0, p1], usage: new Map() })
  assert.equal(hard[0].id, 'p0')
  // soft: p1 wins on score (fast+premium)
  const soft = rankAccountsForHop([p0, p1], [p0, p1], 'm1', { provider: 'p' }, enabled('speed-first', { priorityMode: 'soft' }), { domain: [p0, p1], usage: new Map() })
  assert.equal(soft[0].id, 'p1')
})

// ---------------------------------------------------------------------------
// §9.6 invalid fields fall back without dropping the account
// ---------------------------------------------------------------------------

test('normalizeAccountRanking clamps invalid values and never drops the account', () => {
  const n = normalizeAccountRanking({
    tier: 'garbage', speedTier: 'turbo', priceTier: 'ultra', costModel: 'whatever',
    quotaCost: -3, priceMultiplier: -5, priority: 'x', weight: -1,
    priceOverrides: { input: -2, m1: { output: 1e-7 }, junk: 5 },
  })
  assert.equal(n.tier, 'standard')
  assert.equal(n.speedTier, 'normal')
  assert.equal(n.priceTier, 'mid')
  assert.equal(n.costModel, 'metered')
  assert.equal(n.quotaCost, 0)       // quotaCost is [0,1] -> out-of-range clamps
  assert.equal(n.priceMultiplier, 1) // other invalid values fall back to DEFAULT
  assert.equal(n.priority, 0)
  assert.equal(n.weight, 1)
  assert.deepEqual(n.priceOverrides, { m1: { output: 1e-7 } })
})

test('normalizeRankingConfig keeps an explicit 0 auto-chain limit and clamps everything else', () => {
  assert.equal(normalizeRankingConfig({}).autoChainLimit, DEFAULT_AUTO_CHAIN_LIMIT)
  assert.equal(normalizeRankingConfig({ autoChainLimit: 0 }).autoChainLimit, 0, '0 = explicit no cap')
  assert.equal(normalizeRankingConfig({ autoChainLimit: 12.9 }).autoChainLimit, 12)
  assert.equal(normalizeRankingConfig({ autoChainLimit: -1 }).autoChainLimit, DEFAULT_AUTO_CHAIN_LIMIT)
  assert.equal(normalizeRankingConfig({ autoChainLimit: 'x' }).autoChainLimit, DEFAULT_AUTO_CHAIN_LIMIT)
  assert.equal(normalizeRankingConfig({ autoChainLimit: 9999 }).autoChainLimit, AUTO_CHAIN_LIMIT_CEILING)
})

test('default posture is cost-saving', () => {
  const costFirstWeights = { cost: 0.7, speed: 0.05, tier: 0.1, load: 0.15 }
  assert.equal(DEFAULT_RANKING_CONFIG.strategy, 'cost-first')
  assert.equal(DEFAULT_RANKING_CONFIG.routing.strategy, 'cost-first')
  // Missing config and an empty object must agree on BOTH the strategy and the
  // weights: a neutral .25x4 here would make the shipped default contradict
  // the preset it claims to be (ranking.js:95-114, 1034-1144).
  for (const cfg of [normalizeRankingConfig(), normalizeRankingConfig({})]) {
    assert.equal(cfg.strategy, 'cost-first', 'the default strategy must be cost-first')
    assert.deepEqual(cfg.weights, costFirstWeights, 'normalized weights must match the cost-first preset')
  }
  // The second (routing) layer resolves from no input to the same posture.
  assert.deepEqual(resolveRoutingPolicy({}).weights, costFirstWeights,
    'resolveRoutingPolicy({}) must use the shipped cost-first preset')
  // One canonical definition: config default == strategy preset == routing preset.
  const preset = RANKING_STRATEGIES.find(s => s.id === 'cost-first')
  assert.ok(preset, 'cost-first preset must exist in RANKING_STRATEGIES')
  assert.deepEqual(DEFAULT_RANKING_CONFIG.weights, preset.weights,
    'DEFAULT_RANKING_CONFIG.weights must equal the cost-first strategy preset')
  assert.deepEqual(DEFAULT_RANKING_CONFIG.weights, costFirstWeights,
    'the config default weights must stay .7/.05/.1/.15')
})

test('normalizeRankingConfig clamps negative weights and bogus enums', () => {
  const n = normalizeRankingConfig({
    enabled: 1, strategy: 'bogus', tierDirection: 'sideways', respectHopRoute: 0,
    priorityMode: 'chaos', weights: { cost: -1, speed: 'x', tier: 2, load: null },
    tokenMix: { input: -1 }, historical: { window: -5, mixWeight: 9 },
  })
  assert.equal(n.enabled, false)
  assert.equal(n.strategy, DEFAULT_RANKING_CONFIG.strategy)
  assert.equal(n.tierDirection, 'high')
  assert.equal(n.respectHopRoute, true)
  assert.equal(n.priorityMode, 'hard')
  assert.equal(n.weights.cost, 0)
  assert.equal(n.weights.tier, 2)
  assert.equal(n.tokenMix.input, 10)
  assert.equal(n.historical.window, 1)
  assert.equal(n.historical.mixWeight, 1)
})

// ---------------------------------------------------------------------------
// explainScore shape
// ---------------------------------------------------------------------------

test('explainScore returns score/factors/contributions/why with Chinese sentences', () => {
  const a = account('a', { tier: 'premium', speedTier: 'fast', priority: 2 })
  const exp = explainScore(a, 'm1', enabled('balanced'), { domain: [a], usage: new Map(), hop: { provider: 'p' } })
  assert.equal(typeof exp.score, 'number')
  assert.ok(exp.factors && exp.contributions)
  assert.ok(exp.why.some(s => /等级/.test(s)))
  assert.ok(exp.why.some(s => /优先级/.test(s)))
  assert.ok(exp.why.some(s => /路由/.test(s)))
})

// task-13 P2 follow-up: explainScore must not show a hand-set tier that
// contradicts the speed factor actually used for ranking. The measured
// sample is shown with the SAME EWMA > ledger priority as speedScore().
test('explainScore shows ledger-derived measured speed when the hand-set tier is stale', () => {
  const a = account('a', { tier: 'premium', speedTier: 'slow' })
  const cfg = enabled('balanced', {
    speedEvidence: { a: { ttftMs: 200, tokensPerSecond: 50, samples: 20 } },
  })
  const exp = explainScore(a, 'm1', cfg, { domain: [a], usage: new Map() })
  assert.equal(exp.factors.speed, 1, 'ttft 200ms must drive the speed factor to fast')
  assert.ok(exp.why.some(s => /^实测速率 fast（ttft 200ms）$/.test(s)),
    `why must explain the measured fast speed, got: ${JSON.stringify(exp.why)}`)
  assert.ok(exp.why.some(s => /^速率 slow$/.test(s)), 'the manual tier line is still shown')
})

test('explainScore shows EWMA speed when it overrides ledger evidence', () => {
  const a = account('a', { tier: 'premium', speedTier: 'slow' })
  const cfg = enabled('balanced', {
    speedEvidence: { a: { ttftMs: 200, tokensPerSecond: 50, samples: 20 } },
  })
  const exp = explainScore(a, 'm1', cfg, {
    domain: [a], usage: new Map(),
    // EWMA (ttft 3000, tps 50 -> normal) is fresher than ledger (200 -> fast).
    speedEvidence: { a: { ttftMs: 3000, tokensPerSecond: 50 } },
  })
  assert.equal(exp.factors.speed, 0.6, 'EWMA must win and produce the normal band')
  assert.ok(exp.why.some(s => /^实测速率 normal（ttft 3000ms）$/.test(s)),
    `why must show the EWMA sample, not the ledger one: ${JSON.stringify(exp.why)}`)
  assert.ok(!exp.why.some(s => /ttft 200ms/.test(s)), 'stale ledger value must not leak into why')
})

test('explainScore falls back to ledger when the EWMA sample is unmeasurable', () => {
  const a = account('a', { tier: 'premium', speedTier: 'slow' })
  const cfg = enabled('balanced', {
    speedEvidence: { a: { ttftMs: 200, tokensPerSecond: 50, samples: 20 } },
  })
  const exp = explainScore(a, 'm1', cfg, {
    domain: [a], usage: new Map(),
    // An EWMA entry that exists but has no usable measurement must NOT shadow
    // a valid ledger sample — same fallback rule as speedScore().
    speedEvidence: { a: { ttftMs: 0, tokensPerSecond: 0 } },
  })
  assert.equal(exp.factors.speed, 1, 'unmeasurable EWMA falls back to the ledger fast sample')
  assert.ok(exp.why.some(s => /^实测速率 fast（ttft 200ms）$/.test(s)),
    `why must mirror the factor and use the ledger sample: ${JSON.stringify(exp.why)}`)
})

test('explainScore omits the measured-speed line on the no-evidence path', () => {
  const a = account('a', { tier: 'premium', speedTier: 'slow' })
  const exp = explainScore(a, 'm1', enabled('balanced'), { domain: [a], usage: new Map() })
  assert.equal(exp.factors.speed, 0.2, 'manual slow tier is the only speed input')
  assert.ok(!exp.why.some(s => /实测速率/.test(s)),
    `no evidence means no new explanation line: ${JSON.stringify(exp.why)}`)
  assert.ok(exp.why.some(s => /^速率 slow$/.test(s)), 'manual tier line remains unchanged')
})

// ---------------------------------------------------------------------------
// P1-2 / C5: ledger-derived token mix (pure function)
// ---------------------------------------------------------------------------

const MIX_ROW = (input, output, cacheRead, cacheWrite) => ({
  input_tokens: input, output_tokens: output,
  cache_read_tokens: cacheRead, cache_write_tokens: cacheWrite,
  estimated_cost_usd: 0.001,
})

test('observedTokenMix derives weights from real ledger usage (>=20 samples)', () => {
  // 20 rows: cache hits dominate (500 per row), output 10 per row, input 10 per row
  const rows = Array.from({ length: 20 }, () => MIX_ROW(10, 10, 500, 0))
  const mix = observedTokenMix(rows)
  assert.deepEqual(Object.keys(mix).sort(), [
    'cacheOutput', 'cacheRead', 'cacheWrite', 'input', 'output', 'reasoning',
  ].sort())
  // normalized with output=1 base: input 10/10=1, cacheRead 500/10=50
  assert.ok(Math.abs(mix.input - 1) < 1e-9, `input=${mix.input}`)
  assert.ok(Math.abs(mix.output - 1) < 1e-9, `output=${mix.output}`)
  assert.ok(Math.abs(mix.cacheRead - 50) < 1e-9, `cacheRead=${mix.cacheRead}`)
  assert.equal(mix.cacheWrite, 0)
  assert.equal(mix.reasoning, 0)
  assert.equal(mix.cacheOutput, 0)
})

test('observedTokenMix returns null below the minimum sample count', () => {
  const rows = Array.from({ length: 19 }, () => MIX_ROW(10, 10, 500, 0))
  assert.equal(observedTokenMix(rows), null)
  // The threshold is configurable; lowering it admits the same 19 rows.
  assert.ok(observedTokenMix(rows, { minSamples: 19 }) !== null)
})

test('observedTokenMix returns null for all-zero token rows (no NaN, no divide-by-zero)', () => {
  const rows = Array.from({ length: 25 }, () => MIX_ROW(0, 0, 0, 0))
  assert.equal(observedTokenMix(rows), null)
})

test('estimateTypicalCost uses cfg.effectiveMix when no explicit tokenMix was configured', () => {
  // Priced model: input 1.4e-7, output 2.8e-7 (lib/pricing.example.json).
  // Default mix favors cheap input 10:1; an observed all-output mix must
  // raise the blend.
  const a = account('mix', { provider: 'xiaomi' })
  const model = 'mimo-v2.6-flash'
  const observed = { input: 0, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0, cacheOutput: 0 }
  const baseCfg = normalizeRankingConfig({ enabled: true, strategy: 'balanced' })
  const base = estimateTypicalCost(a, model, baseCfg)
  const cfg = normalizeRankingConfig({ enabled: true, strategy: 'balanced', effectiveMix: observed })
  const withObserved = estimateTypicalCost(a, model, cfg)
  assert.notEqual(withObserved.usdPerTypicalToken, base.usdPerTypicalToken)
  assert.ok(withObserved.usdPerTypicalToken > base.usdPerTypicalToken)
})

test('estimateTypicalCost: explicit cfg.tokenMix wins over effectiveMix', () => {
  const a = account('mix', { provider: 'xiaomi' })
  const model = 'mimo-v2.6-flash'
  const explicit = { input: 10, output: 1, cacheRead: 5, cacheWrite: 1, reasoning: 0, cacheOutput: 0 }
  const observed = { input: 0, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0, cacheOutput: 0 }
  const cfg = normalizeRankingConfig({ enabled: true, strategy: 'balanced', tokenMix: explicit, effectiveMix: observed })
  const withObserved = estimateTypicalCost(a, model, cfg)
  const withoutObserved = estimateTypicalCost(a, model, normalizeRankingConfig({ enabled: true, strategy: 'balanced', tokenMix: explicit }))
  assert.deepEqual(withObserved, withoutObserved)
})

test('observedCacheShare aggregates the cache-read share per account', () => {
  const row = (accountId, input, cacheRead, failure = null) => ({
    account_id: accountId, failure_code: failure,
    input_tokens: input, cache_read_tokens: cacheRead,
  })
  const rows = [
    ...Array.from({ length: 20 }, () => row('acc-80', 20, 80)), // share 0.8
    ...Array.from({ length: 19 }, () => row('acc-sparse', 10, 90)), // below threshold
    ...Array.from({ length: 20 }, () => row('acc-fail', 0, 100, 'SERVER')), // failures skipped
    ...Array.from({ length: 20 }, () => row('acc-zero', 0, 0)), // no usage at all
    row('acc-invalid', -1, 50),
    row('acc-invalid', 1, -50),
  ]
  const snapshot = JSON.parse(JSON.stringify(rows))
  const out = observedCacheShare(rows)
  assert.deepEqual(Object.keys(out), ['acc-80'])
  assert.equal(out['acc-80'].samples, 20)
  assert.ok(Math.abs(out['acc-80'].share - 0.8) < 1e-12)
  assert.deepEqual(rows, snapshot, 'input rows are not mutated')
  // Non-arrays are a safe empty result; the threshold is configurable.
  assert.deepEqual(observedCacheShare(null), {})
  assert.deepEqual(observedCacheShare('rows'), {})
  assert.equal(observedCacheShare(rows, { minSamples: 19 })['acc-sparse'].samples, 19)
})

test('estimateTypicalCost folds an observed cache-read share into the prompt price', () => {
  const prices = { input: 1e-6, output: 2e-6, cacheRead: 1e-7, cacheWrite: 1e-6 }
  const a = account('cache', { priceOverrides: prices })
  const mix = { input: 10, output: 0, cacheRead: 5, cacheWrite: 0, reasoning: 0, cacheOutput: 0 }
  const cfgFor = extra => normalizeRankingConfig({ enabled: true, strategy: 'balanced', effectiveMix: mix, ...extra })
  const without = estimateTypicalCost(a, 'm1', cfgFor({}))
  // (10 * 1e-6 + 5 * 1e-7) / 15
  assert.ok(Math.abs(without.usdPerTypicalToken - 7e-7) < 1e-18)

  // share 0.8 -> prompt weight 15 split into 3 fresh + 12 cached.
  const withShare = estimateTypicalCost(a, 'm1', cfgFor({ cacheShareEvidence: { cache: { share: 0.8, samples: 50 } } }))
  assert.ok(Math.abs(withShare.usdPerTypicalToken - 2.8e-7) < 1e-18,
    'cached prompt tokens are priced lower than fresh input')
  assert.ok(withShare.usdPerTypicalToken < without.usdPerTypicalToken)
  assert.deepEqual(withShare.breakdown, { input: 1e-6, cacheRead: 1e-7 },
    'breakdown reflects the redistributed weights')

  // share 0 -> everything is fresh input.
  const zero = estimateTypicalCost(a, 'm1', cfgFor({ cacheShareEvidence: { cache: { share: 0 } } }))
  assert.ok(Math.abs(zero.usdPerTypicalToken - 1e-6) < 1e-18)

  // cacheRead priced like input (table fallback) -> mathematically a no-op.
  const samePrices = account('cache', {
    priceOverrides: { input: 1e-6, cacheRead: 1e-6, output: 2e-6 },
  })
  const sameWithout = estimateTypicalCost(samePrices, 'm1', cfgFor({}))
  const sameWith = estimateTypicalCost(samePrices, 'm1', cfgFor({ cacheShareEvidence: { cache: { share: 0.8 } } }))
  assert.ok(Math.abs(sameWith.usdPerTypicalToken - sameWithout.usdPerTypicalToken) < 1e-15)

  // An EXPLICIT tokenMix is never reshaped by evidence.
  const explicit = normalizeRankingConfig({
    enabled: true, strategy: 'balanced', tokenMix: mix,
    cacheShareEvidence: { cache: { share: 0.8 } },
  })
  assert.ok(Math.abs(estimateTypicalCost(a, 'm1', explicit).usdPerTypicalToken
    - without.usdPerTypicalToken) < 1e-18)

  // Invalid shares are ignored, not coerced.
  for (const share of [1.5, -0.1, '0.8', NaN, Infinity]) {
    const bad = estimateTypicalCost(a, 'm1', cfgFor({ cacheShareEvidence: { cache: { share } } }))
    assert.ok(Math.abs(bad.usdPerTypicalToken - without.usdPerTypicalToken) < 1e-18,
      `invalid share ${String(share)} must be ignored`)
  }
})

test('ledger mix feedback must never change resolved unit prices', () => {
  const a = account('mix', { provider: 'xiaomi' })
  const model = 'mimo-v2.6-flash'
  // Keep all four priced fields non-zero in both mixes so the breakdown maps
  // have identical keys — any price tampering would then change a value.
  const observed = { input: 1, output: 10, cacheRead: 1, cacheWrite: 1, reasoning: 0, cacheOutput: 0 }
  const base = estimateTypicalCost(a, model, normalizeRankingConfig({ enabled: true, strategy: 'balanced' }))
  const mixed = estimateTypicalCost(a, model, normalizeRankingConfig({ enabled: true, strategy: 'balanced', effectiveMix: observed }))
  // Same account + model => per-field unit prices in `breakdown` are identical;
  // only the mix weights and therefore the blended typical cost may differ.
  assert.deepEqual(mixed.breakdown, base.breakdown)
  assert.notEqual(mixed.usdPerTypicalToken, base.usdPerTypicalToken)
})

// ---------------------------------------------------------------------------
// D1 (reliability) / D2 (duration long tail): ledger-derived routing penalty
// ---------------------------------------------------------------------------

const REL_ROW = (accountId, failureCode, durationMs) => ({
  account_id: accountId,
  failure_code: failureCode,
  duration_ms: durationMs,
  input_tokens: 10,
  output_tokens: 10,
})

test('resolveEvidenceWindowDays clamps configured days and defaults anything unusable', () => {
  assert.equal(DEFAULT_EVIDENCE_WINDOW_DAYS, 3)
  // Unconfigured / unusable -> default 3 days (never "no window").
  for (const raw of [undefined, null, '', 'abc', 0, -5, NaN, Infinity, -Infinity, {}]) {
    assert.equal(resolveEvidenceWindowDays(raw), 3, `${String(raw)} must fall back to the default`)
  }
  // Booleans and arrays are REJECTED instead of being Number()-coerced: a typo
  // must never silently shorten the window to 1 day (true) or accept [7].
  for (const raw of [true, false, [], [7], [7, 8], [[]]]) {
    assert.equal(resolveEvidenceWindowDays(raw), 3,
      `${JSON.stringify(raw)} must fall back to the default, not be coerced`)
  }
  // Finite positive values are floored, then clamped to [1, 365]; numeric
  // strings keep working ("7" -> 7, "3.9" -> 3).
  assert.equal(resolveEvidenceWindowDays(1), 1)
  assert.equal(resolveEvidenceWindowDays('7'), 7)
  assert.equal(resolveEvidenceWindowDays('3.9'), 3)
  assert.equal(resolveEvidenceWindowDays(1.9), 1)
  assert.equal(resolveEvidenceWindowDays(0.4), 1, 'floor(0.4)=0 is clamped up to 1, not defaulted')
  assert.equal(resolveEvidenceWindowDays(30), 30)
  assert.equal(resolveEvidenceWindowDays(365), 365)
  assert.equal(resolveEvidenceWindowDays(366), 365)
  assert.equal(resolveEvidenceWindowDays(10_000), 365)
})

test('dropRequestLevelFailures drops ONLY the signatures that reached the threshold', () => {
  const fail = (requestId, provider, code = 'SERVER', message = 'same') => ({
    request_id: requestId, actual_provider: provider,
    failure_code: code, failure_message: message,
  })
  // 4 distinct providers + the same signature inside ONE request -> those 4
  // rows go; the request's success row stays.
  const storm = ['p1', 'p2', 'p3', 'p4'].map(p => fail('req-storm', p))
  const stormSuccess = { request_id: 'req-storm', actual_provider: 'p1', failure_code: null }
  // Same request, DIFFERENT signature on ONE provider: account-level evidence
  // that must survive even though the request has a request-level signature.
  const stormQuota = fail('req-storm', 'p5', 'QUOTA', 'insufficient balance')
  // Two different request-level signatures in one request: both go, the
  // single-provider QUOTA and the success row stay.
  const multi = [
    ...['p1', 'p2', 'p3', 'p4'].map(p => fail('req-multi', p, 'SERVER', 'x')),
    ...['p1', 'p2', 'p3', 'p4'].map(p => fail('req-multi', p, 'RATE_LIMIT', 'y')),
    fail('req-multi', 'p5', 'QUOTA', 'balance'),
    { request_id: 'req-multi', actual_provider: 'p1', failure_code: null },
  ]
  // 3 providers is below the threshold (per-route evidence is plausible).
  const three = ['p1', 'p2', 'p3'].map(p => fail('req-three', p))
  // Two signatures x 2 providers: neither signature is request-level.
  const mixed = [
    fail('req-mixed', 'p1', 'SERVER', 'a'),
    fail('req-mixed', 'p2', 'SERVER', 'b'),
    fail('req-mixed', 'p3', 'SERVER', 'a'),
    fail('req-mixed', 'p4', 'SERVER', 'b'),
  ]
  // The SAME provider repeated counts once.
  const repeated = ['p1', 'p1', 'p2', 'p3'].map(p => fail('req-dup', p))
  // Historical rows: no id (kept) or a unique id each (grouped alone).
  const legacy = [
    { actual_provider: 'p1', failure_code: 'SERVER', failure_message: 'same' },
    fail('req-unique-1', 'p1'),
    fail('req-unique-2', 'p2'),
  ]
  const legacySnapshot = JSON.parse(JSON.stringify(legacy))
  const rows = [...storm, stormSuccess, stormQuota, ...multi, ...three, ...mixed, ...repeated, ...legacy]

  const out = dropRequestLevelFailures(rows)
  assert.notEqual(out, rows, 'a new array is returned')
  assert.equal(out.length, rows.length - 12,
    'the 4 storm SERVER rows + the 8 multi-signature rows are dropped')
  const stormKept = out.filter(row => row.request_id === 'req-storm')
  assert.equal(stormKept.length, 2, 'the success row AND the single-provider QUOTA survive')
  assert.equal(stormKept.find(row => row.failure_code === null)?.failure_code, null)
  assert.deepEqual(stormKept.find(row => row.failure_code === 'QUOTA'),
    stormQuota, 'QUOTA on one provider is still account-level evidence')
  const multiKept = out.filter(row => row.request_id === 'req-multi')
  assert.equal(multiKept.length, 2, 'both request-level signatures go, QUOTA + success stay')
  assert.equal(multiKept.find(row => row.failure_code === 'QUOTA')?.failure_message, 'balance')
  assert.equal(out.filter(row => row.request_id === 'req-three').length, 3, '3 providers stay')
  assert.equal(out.filter(row => row.request_id === 'req-mixed').length, 4,
    'different signatures never reach the threshold')
  assert.equal(out.filter(row => row.request_id === 'req-dup').length, 4,
    'the same provider repeated counts as ONE provider')
  assert.equal(out.filter(row => row.request_id == null).length, 1, 'id-less legacy rows stay')
  assert.deepEqual(legacy, legacySnapshot, 'input rows are not mutated')

  assert.deepEqual(dropRequestLevelFailures(null), [])
  assert.deepEqual(dropRequestLevelFailures(undefined), [])
  const untouched = [null, 'x', 3, { request_id: '', failure_code: 'SERVER' }]
  assert.deepEqual(dropRequestLevelFailures(untouched), untouched,
    'rows without a non-empty request_id pass through untouched')
  assert.equal(dropRequestLevelFailures([fail('req-two', 'p1'), fail('req-two', 'p2')],
    { minProviders: 2 }).length, 0, 'minProviders is honored')
})

test('observedReliability aggregates failRate over successes and slowRate over successes only', () => {
  // 20 rows for acc-a: 10 success (4 slow: >30000ms) + 10 failures;
  // 20 rows for acc-b: 20 success, none slow.
  const rowsA = Array.from({ length: 20 }, (_, i) =>
    REL_ROW('acc-a', i < 10 ? null : 'ETIMEDOUT', i < 4 ? 45000 : 1200))
  const rowsB = Array.from({ length: 20 }, () => REL_ROW('acc-b', null, 500))
  const result = observedReliability([...rowsA, ...rowsB])
  assert.deepEqual(Object.keys(result).sort(), ['acc-a', 'acc-b'])
  assert.equal(result['acc-a'].samples, 20)
  assert.equal(result['acc-a'].failRate, 0.5)
  // 4 slow / 10 successes = 0.4 (failures must NOT be counted here)
  assert.equal(result['acc-a'].slowRate, 0.4)
  assert.equal(result['acc-b'].failRate, 0)
  assert.equal(result['acc-b'].slowRate, 0)
})

test('observedReliability skips timeout_truncated rows (our own deadline is not evidence)', () => {
  const rows = [
    ...Array.from({ length: 20 }, () => REL_ROW('acc', null, 500)),
    ...Array.from({ length: 10 }, () => REL_ROW('acc', 'SERVER', 5000)),
    ...Array.from({ length: 10 }, () => ({ ...REL_ROW('acc', 'SERVER', 5000), timeout_truncated: true })),
    // A marked SUCCESS must be skipped too (neither sample nor slow success).
    { ...REL_ROW('acc', null, 60_000), timeout_truncated: true },
  ]
  const result = observedReliability(rows)
  assert.equal(result.acc.samples, 30, 'marked rows are not samples')
  assert.equal(result.acc.failRate, 10 / 30, 'failRate only counts real failures')
  assert.equal(result.acc.slowRate, 0, 'a marked slow success must not raise slowRate')
})

test('failureSignature shares the ledger bound and is idempotent', () => {
  const long = 'a'.repeat(400)
  const expected = `SERVER\u0000${'a'.repeat(300)}…[truncated]`
  assert.equal(failureSignature('SERVER', long), expected)
  // Already-sanitized ledger text is bounded the same way (no double marker).
  assert.equal(failureSignature('SERVER', `${'a'.repeat(300)}…[truncated]`), expected)
  // 160-char prefix equality is NOT signature equality any more.
  assert.notEqual(failureSignature('SERVER', `${'b'.repeat(160)}X`),
    failureSignature('SERVER', `${'b'.repeat(160)}Y`))
  assert.equal(failureSignature(null, null), 'UNKNOWN\u0000')
})

test('dropRequestLevelFailures uses the bounded signature from the early stop', () => {
  // 300+ marker: the exact text the ledger stores. Four providers, one request.
  const message = `${'x'.repeat(300)}…[truncated]`
  const rows = ['p1', 'p2', 'p3', 'p4'].map(provider => ({
    request_id: 'req-long', actual_provider: provider,
    failure_code: 'SERVER', failure_message: message,
  }))
  assert.equal(dropRequestLevelFailures(rows).length, 0,
    'the bounded long signature is request-level -> all four dropped')

  // Same first 160 chars, different tails -> two signatures x 2 providers.
  const prefix = 'y'.repeat(160)
  const split = ['p1', 'p2', 'p3', 'p4'].map((provider, i) => ({
    request_id: 'req-split', actual_provider: provider, failure_code: 'SERVER',
    failure_message: prefix + (i % 2 === 0 ? 'A' : 'B'),
  }))
  assert.equal(dropRequestLevelFailures(split).length, 4,
    'prefix-only equality must not be treated as one signature')
})

test('filterRecentRows drops far-future rows but keeps recent and undated ones', () => {
  const now = Date.UTC(2026, 0, 10)
  const HOUR = 60 * 60 * 1000
  const rows = [
    { id: 'future-2h', timestamp: new Date(now + 2 * HOUR).toISOString() },
    { id: 'future-5m', timestamp: new Date(now + 5 * 60 * 1000).toISOString() },
    { id: 'undated' },
    { id: 'old', timestamp: new Date(now - 4 * 24 * HOUR).toISOString() },
    { id: 'now', timestamp: new Date(now).toISOString() },
  ]
  assert.deepEqual(filterRecentRows(rows, { now }).map(row => row.id),
    ['future-5m', 'undated', 'now'])
  // The bound is configurable; 0 drops anything in the future.
  assert.deepEqual(filterRecentRows(rows, { now, maxFutureMs: 0 }).map(row => row.id),
    ['undated', 'now'])
})

test('publicRankingView strips internal evidence and keeps user-visible fields', () => {
  const ranking = {
    enabled: true,
    strategy: 'balanced',
    tokenMix: { input: 10, output: 1 },
    tokenMixExplicit: false,
    effectiveMix: { input: 1 },
    reliabilityEvidence: { a: {} },
    speedEvidence: { a: {} },
    outcomeEvidence: { a: {} },
    speedSlaEvidence: { a: {} },
    cacheShareEvidence: { a: {} },
    speedSla: { fastMs: 1 },
  }
  const view = publicRankingView(ranking)
  assert.deepEqual(Object.keys(view).sort(),
    ['accountDimensions', 'enabled', 'speedSla', 'strategy', 'tokenMix'])
  assert.deepEqual(view.accountDimensions, {},
    'no injected dimensions -> stable empty object (no internal keys leak)')
  assert.equal(view.tokenMix.input, 10, 'user fields survive untouched')
  const withDims = publicRankingView({ ...ranking, accountDimensions: { a: { attempts: 5, failures: 0 } } })
  assert.deepEqual(withDims.accountDimensions, { a: { attempts: 5, failures: 0 } })
  assert.equal(Object.hasOwn(withDims, 'tokenMixExplicit'), false)
  assert.deepEqual(publicRankingView(null), {})
  assert.deepEqual(publicRankingView('ranking'), {})
})

test('observedOutcomes keys explicit-account rows by hop (adapter contract)', () => {
  const rows = [
    { account_id: 'user-acct-1', actual_provider: 'prov-a', actual_model: 'model-x', failure_code: null },
    { account_id: 'user-acct-1', actual_provider: 'prov-a', actual_model: 'model-x', failure_code: 'QUOTA' },
    { account_id: 'user-acct-2', actual_provider: 'prov-a', actual_model: 'model-x', failure_code: null },
    // Legacy/implicit row: no provider/model -> falls back to account_id, which
    // is already the hop key the adapter asks for.
    { account_id: 'hop:prov-b/model-y', failure_code: null },
  ]
  assert.deepEqual(observedOutcomes(rows), {
    'hop:prov-a/model-x': { ok: 2, fail: 1 },
    'hop:prov-b/model-y': { ok: 1, fail: 0 },
  }, 'configured accounts must aggregate under the hop key the adapter reads')
})

test('ABORTED is user cancellation, not route evidence (reliability + outcomes)', () => {
  const rows = [
    ...Array.from({ length: 20 }, () => REL_ROW('acc', null, 500)),
    ...Array.from({ length: 3 }, () => REL_ROW('acc', 'ABORTED', 5000)),
  ]
  const rel = observedReliability(rows)
  assert.equal(rel.acc.samples, 20, 'ABORTED rows are excluded from the denominator')
  assert.equal(rel.acc.failRate, 0, 'a user cancel is not a route failure')
  assert.equal(rel.acc.slowRate, 0)
  assert.deepEqual(observedOutcomes(rows).acc, { ok: 20, fail: 0 },
    'ABORTED is neither ok nor fail for ordering evidence')

  // Other failure codes are untouched: they still count (and their durations
  // still never enter slowRate).
  const mixed = observedReliability([
    ...rows,
    ...Array.from({ length: 5 }, () => REL_ROW('acc', 'SERVER', 9_999_999)),
  ])
  assert.equal(mixed.acc.samples, 25)
  assert.equal(mixed.acc.failRate, 5 / 25)
  assert.equal(mixed.acc.slowRate, 0)
})

test('observedReliability never mixes failed-request durations into slowRate (D2 red line)', () => {
  // Every failed row has an enormous duration; if a wrong implementation
  // counted them as slow successes slowRate would be 0.5 instead of 0.
  const rows = Array.from({ length: 20 }, (_, i) =>
    REL_ROW('acc', i < 10 ? null : 'EFAIL', i < 10 ? 100 : 9_999_999))
  const result = observedReliability(rows)
  assert.equal(result.acc.failRate, 0.5)
  assert.equal(result.acc.slowRate, 0)
})

test('observedReliability skips under-sampled accounts and returns null when all are sparse', () => {
  const sparse = Array.from({ length: 19 }, () => REL_ROW('sparse', null, 100))
  assert.equal(observedReliability(sparse), null)
  const rows = [...sparse, ...Array.from({ length: 20 }, () => REL_ROW('rich', null, 100))]
  const result = observedReliability(rows)
  assert.deepEqual(Object.keys(result), ['rich'])
})

test('observedReliability honors the near-window bound (tail rows only)', () => {
  // 20 ancient failures then 20 recent successes: window=20 sees only successes.
  const rows = [
    ...Array.from({ length: 20 }, () => REL_ROW('acc', 'EOLD', 100)),
    ...Array.from({ length: 20 }, () => REL_ROW('acc', null, 100)),
  ]
  const recent = observedReliability(rows, { window: 20 })
  assert.equal(recent.acc.failRate, 0)
  assert.equal(recent.acc.samples, 20)
  const all = observedReliability(rows, { window: 200 })
  assert.equal(all.acc.failRate, 0.5)
  assert.equal(all.acc.samples, 40)
})

// ---------------------------------------------------------------------------
// task-13 (efficiency): observedSpeed — ledger-derived ttft/tps evidence
// ---------------------------------------------------------------------------

const SPEED_ROW = (accountId, failureCode, ttftMs, tps) => ({
  account_id: accountId,
  failure_code: failureCode,
  ttft_ms: ttftMs,
  tokens_per_second: tps,
  input_tokens: 10,
  output_tokens: 10,
})

test('observedSpeed aggregates the median ttft/tps of SUCCESS rows only', () => {
  const rows = [100, 200, 300, 400, 500].map((ttft, i) =>
    SPEED_ROW('acc-a', null, ttft, 10 + i * 10))
  const result = observedSpeed(rows, { minSamples: 5 })
  assert.deepEqual(Object.keys(result), ['acc-a'])
  assert.equal(result['acc-a'].samples, 5)
  assert.equal(result['acc-a'].ttftMs, 300, 'median ttft')
  assert.equal(result['acc-a'].tokensPerSecond, 30, 'median tps')
})

test('observedSpeed never lets a failed row into the speed evidence (red line)', () => {
  // Failures carry absurd ttft/tps; if counted, the median would be corrupted.
  const rows = [
    SPEED_ROW('acc', null, 200, 40),
    SPEED_ROW('acc', null, 300, 50),
    SPEED_ROW('acc', 'ETIMEDOUT', 9_999_999, 999),
    SPEED_ROW('acc', 'EFAIL', 9_999_999, 999),
    SPEED_ROW('acc', 'ECONNRESET', 9_999_999, 999),
  ]
  const result = observedSpeed(rows, { minSamples: 2 })
  assert.equal(result.acc.samples, 2, 'only the two successes counted')
  assert.equal(result.acc.ttftMs, 250)
  assert.equal(result.acc.tokensPerSecond, 45)
})

test('observedSpeed skips under-sampled accounts and returns null when all sparse', () => {
  const few = [100, 200, 300].map(ttft => SPEED_ROW('sparse', null, ttft, 20))
  assert.equal(observedSpeed(few, { minSamples: 5 }), null)
  const rows = [...few, ...[400, 500, 600, 700, 800].map(ttft => SPEED_ROW('rich', null, ttft, 30))]
  const result = observedSpeed(rows, { minSamples: 5 })
  assert.deepEqual(Object.keys(result), ['rich'])
  assert.equal(result.rich.samples, 5)
})

test('observedSpeed honors the near-window bound (tail rows only)', () => {
  const ancient = Array.from({ length: 4 }, () => SPEED_ROW('acc', null, 50, 100))
  const recent = [100, 200, 300, 400, 500].map(ttft => SPEED_ROW('acc', null, ttft, 20))
  const tail = observedSpeed([...ancient, ...recent], { minSamples: 5, window: 5 })
  assert.equal(tail.acc.ttftMs, 300, 'only the tail window counted')
  const all = observedSpeed([...ancient, ...recent], { minSamples: 5, window: 200 })
  assert.equal(all.acc.ttftMs, 100, 'all nine rows: median of 50s and 100..500')
})

test('observedSpeed tolerates missing per-metric values and invalid numbers', () => {
  const rows = [
    SPEED_ROW('acc', null, 100, null),
    SPEED_ROW('acc', null, 300, null),
    SPEED_ROW('acc', null, Number.NaN, 30),
    SPEED_ROW('acc', null, 0, 50),
  ]
  const result = observedSpeed(rows, { minSamples: 2 })
  assert.equal(result.acc.ttftMs, 200, 'median of the two valid ttft values')
  assert.equal(result.acc.tokensPerSecond, 40, 'median of the two valid tps values')
  assert.equal(result.acc.samples, 4, 'all four successful rows counted')
})

// task-13 (efficiency): ttft-dominant speed banding. The old OR banding let a
// high tps whitewash a slow first token (~55% of real samples), inflating the
// "fast" band. A slow ttft now caps the score; tps alone still bands as before.
test('measuredSpeedScore: high tps cannot whitewash a slow ttft', () => {
  assert.equal(measuredSpeedScore({ ttftMs: 5000, tokensPerSecond: 60 }), 0.6,
    'ttft>2500 with high tps is at most normal, never fast (the OR bug)')
  assert.equal(measuredSpeedScore({ ttftMs: 9000, tokensPerSecond: 60 }), 0.2,
    'extremely slow ttft stays slow even with high tps')
  assert.equal(measuredSpeedScore({ ttftMs: 1200, tokensPerSecond: 60 }), 0.6,
    'ttft in the normal band caps at normal even when tps is fast')
  assert.equal(measuredSpeedScore({ ttftMs: 300, tokensPerSecond: 5 }), 1,
    'ttft stays dominant: a fast first token is not demoted by low tps')
})
test('measuredSpeedScore: tps-only and no-data paths stay identical to before', () => {
  assert.equal(measuredSpeedScore({ tokensPerSecond: 60 }), 1)
  assert.equal(measuredSpeedScore({ tokensPerSecond: 20 }), 0.6)
  assert.equal(measuredSpeedScore({ tokensPerSecond: 5 }), 0.2)
  assert.equal(measuredSpeedScore({ ttftMs: 300 }), 1)
  assert.equal(measuredSpeedScore({ ttftMs: 5000 }), 0.2)
  assert.equal(measuredSpeedScore(null), null)
  assert.equal(measuredSpeedScore({}), null)
})

// task-13 (efficiency): ledger-derived speed evidence in ranking config (C).
// Mirror of the D1 reliability channel: explicit `speed` wins over the
// ledger-derived `speedEvidence`; the in-process EWMA (ctx.speedEvidence)
// always wins over both when present.
test('ranking config: ledger speedEvidence normalizes and drives the speed factor as fallback', () => {
  const A = account('A', { tier: 'premium', speedTier: 'slow', priceTier: 'high' })
  const B = account('B', { tier: 'premium', speedTier: 'slow', priceTier: 'high' })
  const ctx = { domain: [A, B], usage: new Map([['A', 0], ['B', 0]]) }
  const cfg = normalizeRankingConfig({
    enabled: true, strategy: 'balanced',
    speedEvidence: { A: { ttftMs: 200, tokensPerSecond: 50, samples: 20 } },
  })
  assert.deepEqual(cfg.speed, { A: { ttftMs: 200, tokensPerSecond: 50, samples: 20 } })
  const scored = scoreAccounts([A, B], 'm1', cfg, ctx)
  const scoreA = scored.find(x => x.account.id === 'A').score
  const scoreB = scored.find(x => x.account.id === 'B').score
  assert.equal(scored.find(x => x.account.id === 'A').factors.speed, 1, 'fast ledger ttft -> fast band')
  assert.equal(scored.find(x => x.account.id === 'B').factors.speed, 0.2, 'no evidence -> manual slow tier')
  // balanced speed weight 0.25; ledger 1.0 vs tier 0.2 => +0.2
  assert.ok(Math.abs(scoreA - scoreB - 0.2) < 1e-9, `diff=${scoreA - scoreB}`)
  assert.deepEqual(rankAccountsForHop([A, B], [A, B], 'm1', { provider: 'p' }, cfg, ctx).map(x => x.id), ['A', 'B'])
})

test('ranking config: in-process EWMA beats ledger evidence; explicit speed beats derived', () => {
  const A = account('A', { tier: 'premium', speedTier: 'slow' })
  const ctx = { domain: [A], usage: new Map() }
  const derived = normalizeRankingConfig({
    enabled: true, strategy: 'balanced',
    speedEvidence: { A: { ttftMs: 200, samples: 20 } },
  })
  // EWMA (slow) must win over the fast ledger value in config.
  const withEwma = scoreAccounts([A], 'm1', derived, { ...ctx, speedEvidence: { A: { ttftMs: 5000 } } })[0]
  assert.equal(withEwma.factors.speed, 0.2)
  const explicitCfg = normalizeRankingConfig({
    enabled: true, strategy: 'balanced',
    speed: { A: { ttftMs: 5000, samples: 3 } },
    speedEvidence: { A: { ttftMs: 200, samples: 20 } },
  })
  assert.deepEqual(explicitCfg.speed, { A: { ttftMs: 5000, samples: 3 } }, 'explicit wins over derived')
  assert.equal(scoreAccounts([A], 'm1', explicitCfg, ctx)[0].factors.speed, 0.2)
  // EWMA wins over the explicit config too.
  assert.equal(scoreAccounts([A], 'm1', explicitCfg, { ...ctx, speedEvidence: { A: { ttftMs: 200 } } })[0].factors.speed, 1)
})

test('ranking config: invalid speed entries are dropped; no evidence leaves the key absent', () => {
  const none = normalizeRankingConfig({ enabled: true, strategy: 'balanced' })
  assert.equal('speed' in none, false)
  const empty = normalizeRankingConfig({ enabled: true, strategy: 'balanced', speedEvidence: {} })
  assert.equal('speed' in empty, false)
  const invalid = normalizeRankingConfig({
    enabled: true, strategy: 'balanced',
    speedEvidence: { A: { ttftMs: -1, tokensPerSecond: 0 }, B: null, __meta: { ttftMs: 100 } },
  })
  assert.equal('speed' in invalid, false, 'all-invalid / private-key evidence must be dropped wholesale')
  const mixed = normalizeRankingConfig({
    enabled: true, strategy: 'balanced',
    speedEvidence: { bad: { ttftMs: Number.NaN }, ok: { tokensPerSecond: 45, samples: 7 } },
  })
  assert.deepEqual(mixed.speed, { ok: { tokensPerSecond: 45, samples: 7 } })
})

test('byte-equivalence: no reliability evidence keeps scoreAccounts/rankAccountsForHop identical', () => {
  const A = account('A', { tier: 'premium', speedTier: 'fast', priceTier: 'high' })
  const B = account('B', { tier: 'standard', speedTier: 'normal', priceTier: 'mid' })
  const cfg = normalizeRankingConfig({ enabled: true, strategy: 'balanced' })
  const ctx = { domain: [A, B], usage: new Map([['A', 0], ['B', 1]]) }
  const scored = scoreAccounts([A, B], 'm1', cfg, ctx)
  // Pinned values from the pre-D1/D2 code — must remain byte-for-byte equal.
  assert.equal(scored.find(x => x.account.id === 'A').score, 0.75)
  assert.equal(scored.find(x => x.account.id === 'B').score, 0.55)
  const ranked = rankAccountsForHop([A, B], [A, B], 'm1', { provider: 'p' }, cfg, ctx)
  assert.deepEqual(ranked.map(x => x.id), ['A', 'B'])
  // Passing an empty evidence object also keeps the same path.
  const withEmpty = normalizeRankingConfig({ enabled: true, strategy: 'balanced', reliabilityEvidence: {} })
  const scoredEmpty = scoreAccounts([A, B], 'm1', withEmpty, ctx)
  assert.deepEqual(scoredEmpty.map(x => x.score), scored.map(x => x.score))
  assert.deepEqual(scoredEmpty.map(x => x.factors), scored.map(x => x.factors))
  assert.deepEqual(scoredEmpty.map(x => x.contributions), scored.map(x => x.contributions))
})

test('reliability penalty multiplies the score and reorders equally-configured accounts', () => {
  // A and B are identical except for reliability evidence: A has a 50%
  // failure rate and 0 slow rate; B has no evidence (penalty = 1).
  const A = account('A', { tier: 'premium', speedTier: 'fast', priceTier: 'high' })
  const B = account('B', { tier: 'premium', speedTier: 'fast', priceTier: 'high' })
  const ctx = { domain: [A, B], usage: new Map([['A', 0], ['B', 0]]) }
  const baseCfg = normalizeRankingConfig({ enabled: true, strategy: 'balanced' })
  const base = scoreAccounts([A, B], 'm1', baseCfg, ctx)
  const baseScore = base[0].score
  assert.equal(base[0].score, base[1].score)

  const reliability = { A: { failRate: 0.5, slowRate: 0, samples: 20 } }
  const penalizedCfg = normalizeRankingConfig({ enabled: true, strategy: 'balanced', reliabilityEvidence: reliability })
  const penalized = scoreAccounts([A, B], 'm1', penalizedCfg, ctx)
  const scoreA = penalized.find(x => x.account.id === 'A').score
  const scoreB = penalized.find(x => x.account.id === 'B').score
  // penalty(A) = (1-0.5)*(1-0) = 0.5; B keeps base score.
  assert.equal(scoreA, baseScore * 0.5)
  assert.equal(scoreB, baseScore)
  // contributors/factors untouched by the penalty.
  assert.deepEqual(penalized.find(x => x.account.id === 'A').factors, base[0].factors)
  assert.deepEqual(penalized.find(x => x.account.id === 'A').contributions, base[0].contributions)

  // Both score paths agree: B ranks ahead of A once A is penalized.
  const hop = { provider: 'p' }
  const ranked = rankAccountsForHop([A, B], [A, B], 'm1', hop, penalizedCfg, ctx)
  assert.deepEqual(ranked.map(x => x.id), ['B', 'A'])
})

test('reliability penalty combines both factors and clamps explicit values to [0,1]', () => {
  const A = account('A', { tier: 'premium', speedTier: 'fast', priceTier: 'high' })
  const cfgBase = normalizeRankingConfig({ enabled: true, strategy: 'balanced' })
  const base = scoreAccounts([A], 'm1', cfgBase, { domain: [A], usage: new Map() })[0].score
  // Explicit config wins over the evidence channel; invalid values are dropped.
  const cfg = normalizeRankingConfig({
    enabled: true, strategy: 'balanced',
    reliability: { A: { failRate: 0.2, slowRate: 0.5, samples: 20 } },
    reliabilityEvidence: { A: { failRate: 0, slowRate: 0, samples: 20 } },
  })
  const scored = scoreAccounts([A], 'm1', cfg, { domain: [A], usage: new Map() })[0].score
  // (1-0.2)*(1-0.5) = 0.4
  assert.equal(scored, base * 0.4)
  const invalid = normalizeRankingConfig({
    enabled: true, strategy: 'balanced',
    // Out-of-range / non-finite entries are rejected wholesale (no partial
    // evidence): both rates must be finite numbers in [0,1].
    reliability: { A: { failRate: 7, slowRate: -1, samples: 20 } },
  })
  const invalidScore = scoreAccounts([A], 'm1', invalid, { domain: [A], usage: new Map() })[0].score
  assert.equal(invalidScore, base, 'invalid evidence must be dropped -> penalty 1')
})

test('v2.24: normalizeAccountRanking keeps only valid poolStrategy values', () => {
  for (const value of ['auto', 'rotate', 'failover', 'cost-perf']) {
    assert.equal(normalizeAccountRanking({ poolStrategy: value }).poolStrategy, value)
  }
  for (const value of ['AUTO', 'pool', '', null, 3, {}, ['rotate']]) {
    assert.equal(Object.hasOwn(normalizeAccountRanking({ poolStrategy: value }), 'poolStrategy'), false,
      'invalid poolStrategy must be omitted, never thrown: ' + String(value))
  }
  assert.equal(Object.hasOwn(normalizeAccountRanking({}), 'poolStrategy'), false,
    'an unannotated account keeps the byte-identical global path')
  assert.ok(ACCOUNT_RANKING_FIELDS.some(field => field.id === 'poolStrategy'),
    'the settings metadata must expose the poolStrategy field')
})

test('v2.24: poolStrategy does not change the hop comparator itself', () => {
  const base = [
    { id: 'a', provider: 'p1', ranking: { speedTier: 'slow' } },
    { id: 'b', provider: 'p1', ranking: { speedTier: 'fast' } },
  ]
  const annotated = base.map(account => ({
    ...account,
    ranking: { ...account.ranking, poolStrategy: 'rotate' },
  }))
  const cfg = { enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 } }
  const order = accounts => rankAccountsForHop(accounts, accounts, 'm1', { provider: 'p1', model: 'm1' }, cfg)
    .map(account => account.id)
  assert.deepEqual(order(annotated), order(base),
    'rankAccountsForHop ignores poolStrategy (plan() consumes it)')
})

test('v2.24: observedAccountAttempts aggregates attempts/429/cooldown/retry/success', () => {
  const rows = [
    // account a: 5 successes across 5 requests + one 429 failure.
    { account_id: 'a', failure_code: null, request_id: 'r1', attempt_index: 1 },
    { account_id: 'a', failure_code: null, request_id: 'r2', attempt_index: 2 },
    { account_id: 'a', failure_code: null, request_id: 'r3', attempt_index: 3 },
    { account_id: 'a', failure_code: null, request_id: 'r4', attempt_index: 1 },
    { account_id: 'a', failure_code: null, request_id: 'r5', attempt_index: 2 },
    { account_id: 'a', failure_code: '429', request_id: 'r6', attempt_index: 1,
      cooldown_until_ms: 500, retry_after_ms: 100 },
    // account e: even count of cooldowns -> median of the two middle values.
    { account_id: 'e', failure_code: '429', cooldown_until_ms: 100, retry_after_ms: 10 },
    { account_id: 'e', failure_code: '429', cooldown_until_ms: 300, retry_after_ms: 20 },
    { account_id: 'e', failure_code: null },
    { account_id: 'e', failure_code: null },
    { account_id: 'e', failure_code: null },
    // account d: every optional value invalid -> dimensions omitted, row counts kept.
    { account_id: 'd', failure_code: '429', cooldown_until_ms: 'abc', retry_after_ms: 'x' },
    { account_id: 'd', failure_code: '429', cooldown_until_ms: Number.NaN, retry_after_ms: -5 },
    { account_id: 'd', failure_code: '429', cooldown_until_ms: -1, retry_after_ms: Number.POSITIVE_INFINITY },
    { account_id: 'd', failure_code: null, attempt_index: 0 },
    { account_id: 'd', failure_code: null, attempt_index: 'x' },
  ]
  const out = observedAccountAttempts(rows)
  assert.deepEqual(out.a, {
    attempts: 6,
    failures: 1,
    rate429: 1 / 6,
    cooldownUntilMs: { median: 500, max: 500 },
    retryAfterMs: 100,
    attemptsToSuccess: 2, // median of [1,2,3,1,2]
    firstTrySuccessRate: 2 / 5,
  })
  assert.deepEqual(out.e, {
    attempts: 5,
    failures: 2,
    rate429: 2 / 5,
    cooldownUntilMs: { median: 200, max: 300 },
    retryAfterMs: 15,
  }, 'no successful attempt_index -> success metrics omitted')
  assert.deepEqual(out.d, {
    attempts: 5,
    failures: 3,
    rate429: 3 / 5,
  }, 'invalid cooldown/retry/attempt values are dropped, never NaN')
  assert.equal(Number.isFinite(out.a.attemptsToSuccess), true)
  // minSamples: default 5 drops the 4-row account; the injection can include it.
  const short = [
    { account_id: 'short', failure_code: null },
    { account_id: 'short', failure_code: null },
    { account_id: 'short', failure_code: null },
    { account_id: 'short', failure_code: null },
  ]
  assert.deepEqual(observedAccountAttempts(short), {},
    'below the default minSamples threshold the account is omitted')
  assert.deepEqual(observedAccountAttempts(short, { minSamples: 4 }).short,
    { attempts: 4, failures: 0, rate429: 0 })
})

test('v2.24: observedAccountAttempts handles request grouping, empty and malformed input', () => {
  const rows = [
    // Same request answered on attempt 3; the duplicate later row must not
    // replace the FIRST success attempt for that request.
    { account_id: 'grp', failure_code: null, request_id: 'same', attempt_index: 3 },
    { account_id: 'grp', failure_code: null, request_id: 'same', attempt_index: 1 },
    { account_id: 'grp', failure_code: null, request_id: 'second', attempt_index: 1 },
    { account_id: 'grp', failure_code: '429', request_id: 'third', attempt_index: 1 },
    { account_id: 'grp', failure_code: null, request_id: 'fourth', attempt_index: 2 },
  ]
  const out = observedAccountAttempts(rows)
  assert.equal(out.grp.attemptsToSuccess, 2,
    'per-request first success [3,1,2] -> median 2')
  assert.equal(out.grp.firstTrySuccessRate, 1 / 3,
    'only the request whose attempt_index === 1 counts as first-try')
  assert.equal(out.grp.rate429, 1 / 5)

  assert.deepEqual(observedAccountAttempts([]), {})
  assert.deepEqual(observedAccountAttempts(null), {})
  assert.deepEqual(observedAccountAttempts([null, 'x', { failure_code: '429' }]), {},
    'rows without account_id and malformed entries are skipped')
})
