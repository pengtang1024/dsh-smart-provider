/**
 * Single-chain ordering tests for lib/chains.js.
 *
 * Contract under test: deriveOrderedChain is a PURE function. It receives the
 * neutral hops produced by discoverAutoChain, a ranking strategy, and injected
 * signal predicates (isFree / ttftFor). Balanced (default/missing) keeps the
 * neutral order; cost-first and speed-first only reorder hops inside that one
 * chain. It must NEVER inspect hop names itself: "free" in a model id is not
 * evidence (C4 — no preinstalled free chain head).
 *
 * Pure logic only (no DSH packages, no app.asar): runs under any Node.
 * Run: node --test test/chain-tier.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { buildAutoChain, deriveOrderedChain, discoverAutoChain, EVIDENCE_CHAIN_LIMIT } from '../lib/chains.js'

const key = hop => `${hop.provider}/${hop.model}`

// ---------------------------------------------------------------------------
// 1) cost-first: an injected exact-free signal promotes that hop, nothing else
// changes
// ---------------------------------------------------------------------------

test('cost-first: a hop reported free by isFree moves to the front', () => {
  const hops = [
    { provider: 'alpha', model: 'm1' },
    { provider: 'beta', model: 'm2' },
    { provider: 'gamma', model: 'm3' },
  ]
  const ordered = deriveOrderedChain(hops, 'cost-first', {
    isFree: hop => hop.provider === 'gamma',
    ttftFor: () => undefined,
  })
  assert.deepEqual(ordered.map(key), ['gamma/m3', 'alpha/m1', 'beta/m2'])
})

test('cost-first: a model named "free" is NOT promoted when isFree says false (C4)', () => {
  const hops = [
    { provider: 'alpha', model: 'free-chat' },
    { provider: 'beta', model: 'm2' },
  ]
  const ordered = deriveOrderedChain(hops, 'cost-first', {
    isFree: () => false,
    ttftFor: () => undefined,
  })
  assert.deepEqual(ordered.map(key), ['alpha/free-chat', 'beta/m2'])
})

// ---------------------------------------------------------------------------
// 2) speed-first: measured TTFT ascends; unmeasured hops keep stable original
// order
// ---------------------------------------------------------------------------

test('speed-first: hops with measured ttft ascend, unmeasured hops stay in original order', () => {
  const hops = [
    { provider: 'alpha', model: 'm1' },  // no measurement
    { provider: 'beta', model: 'm2' },   // ttft 500
    { provider: 'gamma', model: 'm3' },  // ttft 100
    { provider: 'delta', model: 'm4' },  // no measurement
  ]
  const ttft = { 'beta/m2': 500, 'gamma/m3': 100 }
  const ordered = deriveOrderedChain(hops, 'speed-first', {
    isFree: () => false,
    ttftFor: hop => ttft[key(hop)],
  })
  assert.deepEqual(ordered.map(key), ['gamma/m3', 'beta/m2', 'alpha/m1', 'delta/m4'])
})

// ---------------------------------------------------------------------------
// 3) balanced default: neutral discoverAutoChain order, no signals leak
// ---------------------------------------------------------------------------

test('discoverAutoChain neutral order is stable across providers/models', () => {
  const routes = [
    { provider: 'zeta', models: ['free-model', 'm2'] },
    { provider: 'smart', models: ['should-be-skipped'] },
    { provider: 'alpha', models: ['m1'] },
  ]
  assert.deepEqual(discoverAutoChain(routes).map(key), ['alpha/m1', 'zeta/free-model', 'zeta/m2'])
})

for (const strategy of ['balanced', 'legacy', 'tier-first', 'custom', undefined, null, 'unknown']) {
  test(`${String(strategy)} keeps the neutral order regardless of signals`, () => {
    const hops = [
      { provider: 'alpha', model: 'm1' },
      { provider: 'gamma', model: 'free-chat' },
      { provider: 'beta', model: 'm2' },
    ]
    const neutral = deriveOrderedChain(hops, strategy, {
      isFree: () => true,
      ttftFor: () => 1,
    })
    assert.deepEqual(neutral.map(key), ['alpha/m1', 'gamma/free-chat', 'beta/m2'])
  })
}

// ---------------------------------------------------------------------------
// 4) edges: empty pool, single hop, and the optional per-chain limit
// ---------------------------------------------------------------------------

test('empty pool yields an empty chain', () => {
  assert.deepEqual(deriveOrderedChain([], 'cost-first', {
    isFree: () => true,
    ttftFor: () => 1,
  }), [])
})

test('single hop is identical under every strategy', () => {
  const hops = [{ provider: 'solo', model: 'only' }]
  for (const strategy of ['balanced', 'cost-first', 'speed-first']) {
    assert.deepEqual(deriveOrderedChain(hops, strategy, {
      isFree: () => true,
      ttftFor: () => 42,
    }).map(key), ['solo/only'], strategy)
  }
})

test('limit caps the ordered chain and keeps the strategy ordering', () => {
  const hops = [
    { provider: 'alpha', model: 'm1' },
    { provider: 'beta', model: 'm2' },
    { provider: 'gamma', model: 'm3' },
  ]
  assert.deepEqual(deriveOrderedChain(hops, 'balanced', { limit: 2 }).map(key), ['alpha/m1', 'beta/m2'])
  assert.deepEqual(deriveOrderedChain(hops, 'cost-first', {
    isFree: hop => hop.provider === 'gamma',
    limit: 2,
  }).map(key), ['gamma/m3', 'alpha/m1'])
  assert.deepEqual(deriveOrderedChain(hops, 'speed-first', {
    ttftFor: hop => ({ beta: 10, gamma: 20 })[hop.provider],
    limit: 2,
  }).map(key), ['beta/m2', 'gamma/m3'])
})

// ---------------------------------------------------------------------------
// 5) buildAutoChain: full pool first, budget last
// ---------------------------------------------------------------------------

const poolOf = count => Array.from({ length: count }, (_, i) => ({
  provider: `p${i + 1}`,
  models: ['m'],
}))

test('discoverAutoChain default is the full pool, not a 4-hop pre-truncation', () => {
  assert.equal(discoverAutoChain(poolOf(6)).length, 6)
})

test('buildAutoChain orders the FULL pool before the budget: the best route past hop 4 still leads', () => {
  // The old path truncated to the 4 alphabetically-first hops BEFORE ordering,
  // so p6 (the only proven-good route) could never be tried first.
  const evidence = {
    'hop:p1/m': { ok: 0, fail: 9 }, // proven dead AND alphabetically first
    'hop:p6/m': { ok: 5, fail: 0 }, // best route AND alphabetically last
  }
  const chain = buildAutoChain(poolOf(6), { outcomeEvidence: evidence })
  assert.equal(key(chain[0]), 'p6/m')
  assert.ok(!chain.some(hop => key(hop) === 'p1/m'), 'proven-dead route is excluded')
})

test('buildAutoChain applies the attempt budget AFTER ordering', () => {
  const evidence = { 'hop:p6/m': { ok: 5, fail: 0 } }
  const chain = buildAutoChain(poolOf(6), { outcomeEvidence: evidence, limit: 2 })
  // p6 leads on evidence; p1 has no history, so it keeps its neutral position
  // in the unproven group. The point is that the budget cuts AFTER that order.
  assert.deepEqual(chain.map(key), ['p6/m', 'p1/m'])
})

test('buildAutoChain: limit 0 means no cap, an absent limit keeps the default budget', () => {
  const routes = poolOf(20)
  assert.equal(buildAutoChain(routes, { limit: 0 }).length, 20, '0 = explicit no-boundary choice')
  assert.equal(buildAutoChain(routes, {}).length, EVIDENCE_CHAIN_LIMIT, 'default stays bounded')
})

test('buildAutoChain keeps a non-empty chain when every route is proven dead (safety valve)', () => {
  const evidence = {
    'hop:p1/m': { ok: 0, fail: 9 },
    'hop:p2/m': { ok: 0, fail: 9 },
  }
  const chain = buildAutoChain(poolOf(2), { outcomeEvidence: evidence })
  assert.equal(chain.length, 2, 'zero candidates would be worse than a hopeless attempt')
})

test('buildAutoChain applies the strategy bias on top of the evidence order', () => {
  const routes = poolOf(3) // p1, p2, p3
  const evidence = { 'hop:p3/m': { ok: 5, fail: 0 } }
  const neutral = buildAutoChain(routes, { outcomeEvidence: evidence })
  assert.deepEqual(neutral.map(key), ['p3/m', 'p1/m', 'p2/m'])
  const speedFirst = buildAutoChain(routes, {
    outcomeEvidence: evidence,
    strategy: 'speed-first',
    ttftFor: hop => ({ 'p1/m': 10, 'p2/m': 20, 'p3/m': 30 })[key(hop)],
  })
  assert.deepEqual(speedFirst.map(key), ['p1/m', 'p2/m', 'p3/m'])
})

test('buildAutoChain follows the live registry: additions appear, removals disappear', () => {
  // refreshDiscoveredChains() rebuilds from the current registry on
  // llm/adapters-updated / llm/models-updated, and lateChains is replaced
  // wholesale. This pins that a removed hop cannot survive and a new one is
  // not hidden behind an old alphabetical cutoff.
  const before = buildAutoChain([
    { provider: 'a', models: ['m'] },
    { provider: 'b', models: ['m'] },
  ])
  assert.deepEqual(before.map(key), ['a/m', 'b/m'])
  const after = buildAutoChain([
    { provider: 'b', models: ['m'] },
    { provider: 'c', models: ['m'] },
  ])
  assert.deepEqual(after.map(key), ['b/m', 'c/m'])
})

test('buildAutoChain is empty for an empty registry (no fabricated hops)', () => {
  assert.deepEqual(buildAutoChain([], { outcomeEvidence: {} }), [])
})
