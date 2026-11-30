/**
 * task-13 E: account-pool's ctx.speedEvidence producer must prefer fresh
 * in-process EWMA but fall back to the ranking config's ledger-derived speed
 * evidence for accounts that were never measured this session.
 *
 * Cases:
 *  - ledger fallback promotes an unmeasured account;
 *  - a fresh EWMA sample for the SAME account outranks its ledger evidence;
 *  - no evidence anywhere -> ctx.speedEvidence key absent (byte-identical).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AccountPool } from '../lib/account-pool.js'

const CHAINS = { auto: [{ provider: 'p1', model: 'm1' }] }
const ACCOUNTS = [
  { id: 'acctA', provider: 'p1', models: ['m1'] },
  { id: 'acctB', provider: 'p1', models: ['m1'] },
]
const SPEED_ONLY_RANKING = { enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 } }

function pool({ ranking = SPEED_ONLY_RANKING, speedEvidence } = {}) {
  return new AccountPool({ chains: CHAINS, accounts: ACCOUNTS, ranking, speedEvidence })
}

test('task-13: ledger speed evidence from ranking config is the cold-start fallback', () => {
  // acctB is measured-fast by the ledger; acctA has no ledger sample.
  const ranking = {
    ...SPEED_ONLY_RANKING,
    speedEvidence: { acctB: { ttftMs: 200, tokensPerSecond: 50, samples: 20 } },
  }
  const ranked = pool({ ranking })
  assert.deepEqual(ranked.plan(CHAINS.auto).map(a => a.account.id), ['acctB', 'acctA'],
    'ledger evidence must promote the unmeasured fast account')

  // Sanity: without the fallback the two are tied (legacy order).
  const legacy = pool()
  assert.deepEqual(legacy.plan(CHAINS.auto).map(a => a.account.id), ['acctA', 'acctB'])
})

test('task-13: fresh EWMA beats ledger evidence for the same account', () => {
  const ranking = {
    ...SPEED_ONLY_RANKING,
    speedEvidence: {
      acctA: { ttftMs: 200, tokensPerSecond: 50, samples: 20 },  // ledger fast
      acctB: { ttftMs: 200, tokensPerSecond: 50, samples: 20 },  // ledger fast
    },
  }
  const measured = pool({ ranking })
  // A fresh slow measurement must win over the ledger's fast reading.
  measured.recordLatency('acctA', { ttftMs: 9000, tokensPerSecond: 1 })
  assert.deepEqual(measured.plan(CHAINS.auto).map(a => a.account.id), ['acctB', 'acctA'],
    'in-process EWMA must outrank the ledger fallback')
})

test('task-13: no evidence anywhere leaves ctx.speedEvidence absent (byte-identical)', () => {
  const ranked = pool()
  const legacy = new AccountPool({ chains: CHAINS, accounts: ACCOUNTS })
  assert.deepEqual(ranked.plan(CHAINS.auto).map(a => a.account.id),
    legacy.plan(CHAINS.auto).map(a => a.account.id),
    'no EWMA and no ledger evidence -> exactly the legacy order')
  assert.deepEqual(ranked.readSpeedEvidence(), {}, 'pool-local EWMA table stays empty')
})

test('task-13: an explicit speed config outranks ledger speedEvidence at the pool layer', () => {
  // Explicit speed puts acctA in the "normal" band (2000ms -> 0.6). The
  // ledger-derived evidence would put acctB in the fast band (200ms -> 1.0),
  // but it must NOT be used because an explicit `speed` config exists.
  // Expected: acctA stays ahead (0.6 > acctB's neutral tier 0.5).
  const ranking = {
    ...SPEED_ONLY_RANKING,
    speed: { acctA: { ttftMs: 2000, tokensPerSecond: 1 } },
    speedEvidence: { acctB: { ttftMs: 200, tokensPerSecond: 50, samples: 20 } },
  }
  assert.deepEqual(pool({ ranking }).plan(CHAINS.auto).map(a => a.account.id), ['acctA', 'acctB'],
    'explicit speed must win; ledger fallback must not leak past it')
})
