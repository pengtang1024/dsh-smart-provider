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

import { deriveOrderedChain, discoverAutoChain } from '../lib/chains.js'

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
