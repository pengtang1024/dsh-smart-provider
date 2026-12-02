/**
 * task-8: the implicit account pool (accounts: []) must consume `ranking`.
 *
 * Why this suite exists: with `accounts: []` — the common user config —
 * AccountPool.plan() took the `!this.configured` branch, which emitted one
 * attempt per chain hop in CHAIN ORDER with no scoring at all. `ranking.enabled`
 * / `strategy` / `weights` / ledger `reliability` were therefore dead config:
 * written by the user, read by nobody.
 *
 * The fix reorders ONLY the already-built attempts (stable, score DESC). It must
 * never change which attempts exist: tierProviders filtering, health gating and
 * HALF_OPEN permits are decided before the reorder and are pinned here.
 *
 * Pure logic — runs under plain Node (no @deepseek-ai/* import).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { AccountPool, implicitAccountId } from '../lib/account-pool.js'
import {
  createAccountHealthRegistry, noteFailure, stateOf, getRecord, reserveHalfOpen,
  ACCOUNT_STATES,
} from '../lib/account-health.js'
import { rankHopEntriesByScore } from '../lib/ranking.js'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

/**
 * Five implicit hops in a fixed input order. Reliability evidence is assigned
 * so the expected order is unambiguous:
 *   idx0 high (0.98 * 0.95)   idx1 low (0.45 * 0.55)
 *   idx2 high (0.99 * 0.98)   idx3 low (0.40 * 0.50)
 *   idx4 NO EVIDENCE
 * All hops share the same (unknown) price tier and neutral tier/load factors,
 * so reliability is the only differing dimension.
 */
const HOPS = [
  { provider: 'prov-a', model: 'model-a' },
  { provider: 'prov-b', model: 'model-b' },
  { provider: 'prov-c', model: 'model-c' },
  { provider: 'prov-d', model: 'model-d' },
  { provider: 'prov-e', model: 'model-e' },
]
const CHAINS = { smart: HOPS }
const ids = HOPS.map(hop => implicitAccountId(hop.provider, hop.model))
const HIGH = [ids[2], ids[0]]          // highest reliability first
const LOW = [ids[1], ids[3]]
const NO_EVIDENCE = ids[4]

const RANKING = {
  enabled: true,
  strategy: 'cost-first',
  weights: { cost: 0.7, speed: 0.05, tier: 0.1, load: 0.15 },
  reliability: {
    [ids[0]]: { failRate: 0.02, slowRate: 0.05 }, // 0.98 * 0.95 = 0.931
    [ids[1]]: { failRate: 0.55, slowRate: 0.45 }, // 0.45 * 0.55 = 0.2475
    [ids[2]]: { failRate: 0.01, slowRate: 0.02 }, // 0.99 * 0.98 = 0.9702
    [ids[3]]: { failRate: 0.60, slowRate: 0.50 }, // 0.40 * 0.50 = 0.20
  },
}

const planIds = (pool, chain = CHAINS.smart, ...rest) =>
  pool.plan(chain, 1_700_000_000_000, ...rest).map(attempt => attempt.account.id)

// ---------------------------------------------------------------------------
// The acceptance scenario
// ---------------------------------------------------------------------------

test('implicit pool ranks by reliability: high -> no evidence -> low', () => {
  const pool = new AccountPool({ chains: CHAINS, ranking: RANKING })
  assert.equal(pool.configured, false, 'accounts: [] must stay the implicit branch')
  const order = planIds(pool)

  assert.deepEqual(order, [...HIGH, NO_EVIDENCE, ...LOW],
    'expected: proven-good first, unmeasured in the middle, proven-bad last')
  assert.equal(order.length, HOPS.length, 'reordering must not drop or add attempts')
})

test('implicit ranking keeps every chain hop exactly once (membership unchanged)', () => {
  const pool = new AccountPool({ chains: CHAINS, ranking: RANKING })
  const order = planIds(pool)
  assert.deepEqual([...order].sort(), [...ids].sort(), 'same set of accounts, only reordered')
  // hopIndex must travel with its own attempt, not be renumbered by the sort.
  const byId = new Map(pool.plan(CHAINS.smart, 1).map(a => [a.account.id, a.hopIndex]))
  for (const [index, id] of ids.entries()) {
    assert.equal(byId.get(id), index, `${id} must keep hopIndex ${index}`)
  }
})

// ---------------------------------------------------------------------------
// Regression: the no-evidence path is byte-for-byte unchanged
// ---------------------------------------------------------------------------

test('regression: ranking absent -> exact input order', () => {
  const pool = new AccountPool({ chains: CHAINS })
  assert.deepEqual(planIds(pool), ids, 'no ranking config = legacy 1:1 chain echo')
})

test('regression: ranking.enabled=false -> exact input order', () => {
  const pool = new AccountPool({ chains: CHAINS, ranking: { ...RANKING, enabled: false } })
  assert.deepEqual(planIds(pool), ids)
})

test('regression: strategy "legacy" -> exact input order even with evidence', () => {
  const pool = new AccountPool({ chains: CHAINS, ranking: { ...RANKING, strategy: 'legacy' } })
  assert.deepEqual(planIds(pool), ids)
})

test('regression: enabled ranking but NO evidence at all -> input order', () => {
  // All factors neutral (same unknown price, no tier/load/speed/reliability
  // difference) => every score ties, and the stable sort must keep chain order.
  const pool = new AccountPool({
    chains: CHAINS,
    ranking: { enabled: true, strategy: 'balanced', weights: { cost: 0.25, speed: 0.25, tier: 0.25, load: 0.25 } },
  })
  assert.deepEqual(planIds(pool), ids)
})

test('regression: per-request override absent still uses the pool ranking', () => {
  // rankingOverride === undefined must not disable the configured ranking.
  const pool = new AccountPool({ chains: CHAINS, ranking: RANKING })
  assert.deepEqual(planIds(pool, CHAINS.smart, undefined, undefined), [...HIGH, NO_EVIDENCE, ...LOW])
})

test('regression: a single-hop chain is returned untouched', () => {
  const chain = [{ provider: 'solo', model: 'only' }]
  const pool = new AccountPool({ chains: { smart: chain }, ranking: RANKING })
  assert.deepEqual(planIds(pool, chain), [implicitAccountId('solo', 'only')])
})

// ---------------------------------------------------------------------------
// Existing priority layers must survive the reorder
// ---------------------------------------------------------------------------

test('tierProviders filter still decides membership, ranking only orders survivors', () => {
  const pool = new AccountPool({ chains: CHAINS, ranking: RANKING })
  const order = planIds(pool, CHAINS.smart, new Set([HOPS[1].provider, HOPS[3].provider]))
  assert.deepEqual(order, LOW, 'only the allowed providers, still ranked among themselves')
})

test('constructor-level allowedProviders still applies with ranking on', () => {
  const pool = new AccountPool({
    chains: CHAINS,
    ranking: RANKING,
    allowedProviders: new Set([HOPS[2].provider, HOPS[4].provider]),
  })
  assert.deepEqual(planIds(pool), [HIGH[0], NO_EVIDENCE])
})

test('virtual smart copies are never attempted, ranked or not', () => {
  const pool = new AccountPool({
    chains: CHAINS,
    ranking: RANKING,
    virtualProviders: new Set([HOPS[2].provider]), // the best-ranked hop
  })
  const order = planIds(pool)
  assert.ok(!order.includes(ids[2]), 'the virtual provider must be excluded before ranking')
  assert.deepEqual(order, [ids[0], NO_EVIDENCE, ...LOW])
})

test('health gating (cooldown predicate) still removes cooled hops before ranking', () => {
  const cooled = new Set([ids[2]]) // the highest-reliability hop
  const pool = new AccountPool({
    chains: CHAINS,
    ranking: RANKING,
    isHealthy: accountId => !cooled.has(accountId),
  })
  assert.deepEqual(planIds(pool), [ids[0], NO_EVIDENCE, ...LOW])
})

test('HALF_OPEN permits: a spent permit still skips the account under ranking', () => {
  const registry = createAccountHealthRegistry({ halfOpenPermits: 1 })
  const t0 = 1_700_000_000_000
  noteFailure(registry, ids[2], 'SERVER', t0) // best hop -> HALF_OPEN
  stateOf(registry, ids[2], getRecord(registry, ids[2]).until)
  assert.equal(reserveHalfOpen(registry, ids[2]), true, 'the probe spends the only permit')

  const pool = new AccountPool({ chains: CHAINS, ranking: RANKING, accountHealth: registry })
  const order = planIds(pool)
  assert.ok(!order.includes(ids[2]), 'a spent HALF_OPEN permit still excludes the account')
  assert.deepEqual(order, [ids[0], NO_EVIDENCE, ...LOW])

  // Opt-in keeps it as an attempt, and it must be ranked (not appended blindly).
  const queued = planIds(pool, CHAINS.smart, undefined, undefined, {
    allowHalfOpenWhenPermitsSpent: true,
  })
  assert.equal(queued.length, HOPS.length, 'the queued account is still an attempt')
  assert.equal(getRecord(registry, ids[2]).halfOpenPermits, 0, 'no second permit is spent')
})

test('HALF_OPEN account admitted by opt-in keeps its own halfOpenReserved flag', () => {
  const registry = createAccountHealthRegistry({ halfOpenPermits: 1 })
  const t0 = 1_700_000_000_000
  noteFailure(registry, ids[0], 'SERVER', t0) // hop 0, second-best
  stateOf(registry, ids[0], getRecord(registry, ids[0]).until)
  reserveHalfOpen(registry, ids[0])

  const pool = new AccountPool({ chains: CHAINS, ranking: RANKING, accountHealth: registry })
  const attempts = pool.plan(CHAINS.smart, 1, undefined, undefined, {
    allowHalfOpenWhenPermitsSpent: true,
  })
  const queued = attempts.find(attempt => attempt.account.id === ids[0])
  assert.ok(queued, 'the spent-permit account is still attempted')
  assert.equal(queued.halfOpenReserved, false, 'it owns no permit, so it must not release one')
})

// ---------------------------------------------------------------------------
// The other reused factors
// ---------------------------------------------------------------------------

test('measured speed evidence reorders the implicit pool (speed-first)', () => {
  const pool = new AccountPool({
    chains: CHAINS,
    ranking: { enabled: true, strategy: 'speed-first', weights: { cost: 0.1, speed: 0.65, tier: 0.1, load: 0.15 } },
  })
  pool.recordLatency(ids[4], { ttftMs: 180 })  // the unmeasured one is now fastest
  pool.recordLatency(ids[0], { ttftMs: 12000 }) // and this one is slow
  const order = planIds(pool)
  assert.equal(order[0], ids[4], 'the fast measured hop leads')
  assert.equal(order.at(-1), ids[0], 'the slow measured hop trails')
})

test('usage load is consumed: the least-used hop wins an otherwise tied list', () => {
  const pool = new AccountPool({
    chains: CHAINS,
    ranking: { enabled: true, strategy: 'balanced', weights: { cost: 0, speed: 0, tier: 0, load: 1 } },
  })
  for (let i = 0; i < 3; i += 1) {
    for (const id of ids.slice(0, 4)) pool.noteAttempt(id) // ids[4] stays unused
  }
  assert.equal(planIds(pool)[0], ids[4], 'the never-used hop has the lowest load')
})

test('rankHopEntriesByScore is pure and stable on ties', () => {
  const entries = HOPS.map((hop, index) => ({ account: { id: ids[index], provider: hop.provider }, model: hop.model }))
  const snapshot = entries.map(entry => entry.account.id)
  const ranked = rankHopEntriesByScore(entries, { enabled: true, strategy: 'balanced' }, {})
  assert.deepEqual(entries.map(entry => entry.account.id), snapshot, 'input array is not mutated')
  assert.deepEqual(ranked.map(entry => entry.account.id), snapshot, 'all-neutral ties keep input order')
  assert.notEqual(ranked, entries, 'returns a new array')
})
