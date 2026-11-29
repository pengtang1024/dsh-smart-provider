/**
 * Tier-specific auto-chain derivation tests for lib/chains.js (P1-1).
 *
 * Contract under test: deriveTierChains is a PURE function. It receives the
 * neutral hops produced by discoverAutoChain plus injected signal predicates
 * (isFree / ttftFor) and derives cost/speed chains that actually differ from
 * the neutral smart/balanced chain. It must NEVER inspect hop names itself:
 * "free" in a model id is not evidence (C4 — no preinstalled free chain head).
 *
 * Pure logic only (no DSH packages, no app.asar): runs under any Node.
 * Run: node --test test/chain-tier.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { deriveTierChains, discoverAutoChain } from '../lib/chains.js'

const key = hop => `${hop.provider}/${hop.model}`

// ---------------------------------------------------------------------------
// 1) cost: an injected free signal promotes that hop, nothing else changes
// ---------------------------------------------------------------------------

test('cost chain: a hop reported free by isFree moves to the front', () => {
  const hops = [
    { provider: 'alpha', model: 'm1' },
    { provider: 'beta', model: 'm2' },
    { provider: 'gamma', model: 'm3' },
  ]
  const { cost } = deriveTierChains(hops, {
    isFree: hop => hop.provider === 'gamma',
    ttftFor: () => undefined,
  })
  assert.deepEqual(cost.map(key), ['gamma/m3', 'alpha/m1', 'beta/m2'])
})

test('cost chain: a model named "free" is NOT promoted when isFree says false (C4)', () => {
  const hops = [
    { provider: 'alpha', model: 'free-chat' },
    { provider: 'beta', model: 'm2' },
  ]
  const { cost } = deriveTierChains(hops, {
    isFree: () => false,
    ttftFor: () => undefined,
  })
  assert.deepEqual(cost.map(key), ['alpha/free-chat', 'beta/m2'])
})

// ---------------------------------------------------------------------------
// 2) speed: measured TTFT ascends; unmeasured hops keep stable original order
// ---------------------------------------------------------------------------

test('speed chain: hops with measured ttft ascend, unmeasured hops stay in original order', () => {
  const hops = [
    { provider: 'alpha', model: 'm1' },  // no measurement
    { provider: 'beta', model: 'm2' },   // ttft 500
    { provider: 'gamma', model: 'm3' },  // ttft 100
    { provider: 'delta', model: 'm4' },  // no measurement
  ]
  const ttft = { 'beta/m2': 500, 'gamma/m3': 100 }
  const { speed } = deriveTierChains(hops, {
    isFree: () => false,
    ttftFor: hop => ttft[key(hop)],
  })
  assert.deepEqual(speed.map(key), ['gamma/m3', 'beta/m2', 'alpha/m1', 'delta/m4'])
})

// ---------------------------------------------------------------------------
// 3) smart/balanced: always the neutral discoverAutoChain order, no signals leak
// ---------------------------------------------------------------------------

test('smart and balanced chains equal discoverAutoChain neutral order regardless of signals', () => {
  const routes = [
    { provider: 'zeta', models: ['free-model', 'm2'] },
    { provider: 'smart', models: ['should-be-skipped'] },
    { provider: 'alpha', models: ['m1'] },
  ]
  const neutral = discoverAutoChain(routes)
  assert.deepEqual(neutral.map(key), ['alpha/m1', 'zeta/free-model', 'zeta/m2'])

  const { smart, balanced } = deriveTierChains(neutral, {
    isFree: () => true,
    ttftFor: () => 1,
  })
  assert.deepEqual(smart.map(key), neutral.map(key))
  assert.deepEqual(balanced.map(key), neutral.map(key))
})

// ---------------------------------------------------------------------------
// 4) edges: empty pool, single hop, and the optional per-chain limit
// ---------------------------------------------------------------------------

test('empty pool yields four empty chains', () => {
  const chains = deriveTierChains([], {
    isFree: () => true,
    ttftFor: () => 1,
  })
  assert.deepEqual(chains.balanced, [])
  assert.deepEqual(chains.cost, [])
  assert.deepEqual(chains.speed, [])
  assert.deepEqual(chains.smart, [])
})

test('single hop is identical in all four chains', () => {
  const hops = [{ provider: 'solo', model: 'only' }]
  const chains = deriveTierChains(hops, {
    isFree: () => true,
    ttftFor: () => 42,
  })
  for (const name of ['balanced', 'cost', 'speed', 'smart']) {
    assert.deepEqual(chains[name].map(key), ['solo/only'], name)
  }
})

test('limit caps every derived chain and keeps the tier ordering', () => {
  const hops = [
    { provider: 'alpha', model: 'm1' },
    { provider: 'beta', model: 'm2' },
    { provider: 'gamma', model: 'm3' },
  ]
  const chains = deriveTierChains(hops, {
    isFree: hop => hop.provider === 'gamma',
    ttftFor: hop => ({ beta: 10, gamma: 20 })[hop.provider],
    limit: 2,
  })
  assert.deepEqual(chains.smart.map(key), ['alpha/m1', 'beta/m2'])
  assert.deepEqual(chains.cost.map(key), ['gamma/m3', 'alpha/m1'])
  assert.deepEqual(chains.speed.map(key), ['beta/m2', 'gamma/m3'])
})
