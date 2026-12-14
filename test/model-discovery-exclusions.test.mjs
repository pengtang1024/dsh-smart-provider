import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  discoverAutoChain,
  deriveEvidenceChain,
  buildAutoChain,
  isProvenDeadHop,
  EVIDENCE_DEAD_MIN_FAILURES,
} from '../lib/chains.js'

const routes = [
  { provider: 'zeta', models: ['m2', 'm1'] },
  { provider: 'alpha', models: ['m3', 'm1'] },
  { provider: 'beta', models: [{ id: 'm4' }, { id: 'm1' }] },
]

test('auto discovery is on by default: every live route is discovered (no hidden cap)', () => {
  const discovered = discoverAutoChain(routes)
  assert.equal(discovered.length, 6, 'all provider/model pairs are discovered')
  // neutral, deterministic ordering
  assert.deepEqual(discovered.map(h => h.provider + '/' + h.model), [
    'alpha/m1', 'alpha/m3', 'beta/m1', 'beta/m4', 'zeta/m1', 'zeta/m2',
  ])
})

test('duplicate provider/model pairs are collapsed to one entry', () => {
  const dupRoutes = [
    { provider: 'p', models: ['m', 'm', { id: 'm' }, { id: 'other' }] },
  ]
  const discovered = discoverAutoChain(dupRoutes)
  // discoverAutoChain itself keeps raw entries; dedup happens in the derived chain.
  const derived = deriveEvidenceChain(dupRoutes, {})
  assert.deepEqual(derived.map(h => h.provider + '/' + h.model), ['p/m', 'p/other'])
})

test('stable sort: input order does not change the discovered chain', () => {
  const a = discoverAutoChain(routes)
  const b = discoverAutoChain([...routes].reverse().map(r => ({ provider: r.provider, models: [...r.models].reverse() })))
  assert.deepEqual(b, a)
})

test('exclusion is effective: proven-dead routes are dropped from the derived chain', () => {
  const evidence = { 'hop:alpha/m1': { ok: 0, fail: EVIDENCE_DEAD_MIN_FAILURES } }
  const derived = deriveEvidenceChain(routes, evidence)
  assert.ok(!derived.some(h => h.provider === 'alpha' && h.model === 'm1'),
    'a proven-dead route must be excluded')
  assert.ok(isProvenDeadHop({ provider: 'alpha', model: 'm1' }, evidence))
})

test('reset clears exclusions and restores the full pool', () => {
  const evidence = { 'hop:alpha/m1': { ok: 0, fail: EVIDENCE_DEAD_MIN_FAILURES } }
  const excluded = deriveEvidenceChain(routes, evidence)
  assert.ok(excluded.length < 6, 'exclusions reduce the pool')
  const reset = deriveEvidenceChain(routes, {})
  assert.equal(reset.length, 6, 'reset restores every discovered route')
  // buildAutoChain follows the same restore contract.
  const auto = buildAutoChain(routes, { outcomeEvidence: {} })
  assert.equal(auto.length, 6, 'auto discovery with no exclusions keeps the full pool')
})
