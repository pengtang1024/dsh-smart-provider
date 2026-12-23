/**
 * Regression tests for the dsh-smart-provider account-pool refactor.
 *
 * Run with the DSH asar-aware runtime (SmartAdapter extends the real LlmAdapter
 * loaded from the DSH installation):
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" \
 *     --test test/account-pool.test.mjs
 *
 * No real network calls: `runtime.stream` is stubbed with scripted chunks.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { SmartAdapter } from '../lib/adapter.js'
import { AccountPool, normalizeAccounts, implicitAccountId } from '../lib/account-pool.js'
import {
  createAccountHealthRegistry, noteFailure, stateOf, getRecord, reserveHalfOpen,
  ACCOUNT_STATES,
} from '../lib/account-health.js'
import { loadDshPackage } from '../lib/dsh.js'

// Reuse the SAME anchor resolution the plugin uses at runtime instead of
// hard-coding one vendor install path. lib/dsh.js derives the location from
// DSH_NODE_EXECUTABLE / DSH_PROFILE_DIR and falls back per platform, so the
// suite keeps working on any machine where DSH is installed.
const dshRequire = name => loadDshPackage(name)

/** A minimal fake runtime: stream routes to a per-(provider,model) script. */
function fakeRuntime(scripts) {
  const calls = []
  return {
    calls,
    stream(options) {
      calls.push({ provider: options.provider, model: options.model, sessionId: options.sessionId })
      const script = scripts[`${options.provider}/${options.model}`]
      const chunks = script ? [...script] : [
        { type: 'text-delta', text: 'ok' },
        { type: 'finish', reason: { kind: 'stop' } },
      ]
      return (async function* () {
        for (const chunk of chunks) yield chunk
      })()
    },
    resolveRetryPolicy(config) { return config },
    resolveModelInfo(provider, model) { return Promise.resolve({ provider, id: model, name: model }) },
    imageRequestPricing() { return undefined },
  }
}

/** A fake meter that mirrors CostMeter's accountId -> account_id field mapping. */
function fakeMeter() {
  const rows = []
  return {
    rows,
    record: ({ accountId, failureCode, attemptIndex, retryAfterMs, cooldownUntilMs, ...row }) =>
      rows.push({
        ...row,
        account_id: accountId,
        failure_code: failureCode,
        ...(attemptIndex ? { attempt_index: attemptIndex } : {}),
        ...(retryAfterMs ? { retry_after_ms: retryAfterMs } : {}),
        ...(cooldownUntilMs ? { cooldown_until_ms: cooldownUntilMs } : {}),
      }),
    close: async () => {},
  }
}

function failureChunk(code) {
  return { type: 'finish', reason: { kind: 'error', failure: { code, message: code } } }
}

async function collect(adapter, options = {}) {
  const chunks = []
  for await (const chunk of adapter.stream({ model: 'auto', sessionId: 's1', ...options })) {
    chunks.push(chunk)
  }
  return chunks
}

// ---------------------------------------------------------------------------
// AccountPool pure-logic tests
// ---------------------------------------------------------------------------

test('normalizeAccounts keeps valid accounts and drops invalid ones', () => {
  const accounts = normalizeAccounts([
    { id: 'a', provider: 'opencode-go', credentialRef: 'KEY_A', models: ['m1', 'm2'] },
    { id: 'a', provider: 'opencode-go', models: ['m3'] }, // duplicate id -> dropped
    { id: 'b', provider: 'opencode-alt', models: [] },    // no models -> dropped
    { id: '', provider: 'x', models: ['m1'] },            // no id -> dropped
  ])
  assert.deepEqual(accounts.map(a => a.id), ['a'])
  assert.deepEqual(accounts[0].models, ['m1', 'm2'])
})

test('accounts default to enabled and preserve explicit enabled flag', () => {
  const accounts = normalizeAccounts([
    { id: 'default', provider: 'p', models: ['m'] },
    { id: 'disabled', provider: 'p', models: ['m'], enabled: false },
    { id: 'enabled', provider: 'p', models: ['m'], enabled: true },
  ])
  assert.equal(accounts.find(a => a.id === 'default').enabled, true)
  assert.equal(accounts.find(a => a.id === 'disabled').enabled, false)
  assert.equal(accounts.find(a => a.id === 'enabled').enabled, true)
})

test('explicitly disabled accounts are skipped while enabled accounts remain dispatchable', () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }] }
  const accounts = [
    { id: 'disabled', provider: 'p', models: ['m'], enabled: false },
    { id: 'other', provider: 'p2', models: ['m'] },
  ]
  const pool = new AccountPool({ chains, accounts })
  assert.deepEqual(pool.plan(chains.auto).map(a => a.account.id), ['other'])
  assert.equal(pool.get('disabled').enabled, false, 'disabled config remains observable')
})

test('restoring an account to enabled makes it participate again', () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }] }
  const pool = new AccountPool({ chains, accounts: [
    { id: 'restored', provider: 'p', models: ['m'], enabled: true },
  ] })
  assert.deepEqual(pool.plan(chains.auto).map(a => a.account.id), ['restored'])
})

test('a disabled account never counts as live topology evidence', () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }] }
  // An aggregator (declared internal pool) whose only local entry is disabled:
  // a disabled entry is not a live account, so it must not be reported as an
  // ignored local account and the whole route stays a single implicit account.
  const pool = new AccountPool({
    chains,
    accounts: [{ id: 'off', provider: 'p', models: ['m'], enabled: false }],
    topologyOpts: { declaration: { accounts: ['internal-a'] } },
  })
  assert.deepEqual(pool.plan(chains.auto).map(a => a.account.id), [implicitAccountId('p', 'm')])
  assert.equal(pool.topologyByProvider.get('p').transparent, true)
  assert.equal(pool.topologyByProvider.get('p').ignoredAccounts, 0,
    'the disabled entry is not a live account, so nothing is "ignored"')
  assert.deepEqual(pool.topologyByProvider.get('p').warnings, [])
})

test('implicit pool is 1:1 with chain hops (backward compatible shape)', () => {
  const chains = { auto: [{ provider: 'p1', model: 'm1' }, { provider: 'p2', model: 'm2' }] }
  const pool = new AccountPool({ chains })
  assert.equal(pool.configured, false)
  assert.equal(pool.accountsFor('m1').length, 1)
  assert.equal(pool.accountsFor('m1')[0].id, implicitAccountId('p1', 'm1'))
  const plan = pool.plan(chains.auto)
  assert.deepEqual(plan.map(a => a.account.id), ['hop:p1/m1', 'hop:p2/m2'])
})

test('explicit pool groups multiple accounts under one model', () => {
  const chains = { auto: [{ provider: 'opencode-go', model: 'm1' }] }
  const accounts = [
    { id: 'acctA', provider: 'opencode-go', models: ['m1'] },
    { id: 'acctB', provider: 'opencode-go-alt', models: ['m1'] },
  ]
  const pool = new AccountPool({ chains, accounts })
  assert.equal(pool.configured, true)
  const plan = pool.plan(chains.auto)
  assert.deepEqual(plan.map(a => a.account.id), ['acctA', 'acctB'])
})

test('partial pool: models without configured accounts keep an implicit fallback', () => {
  const chains = {
    auto: [
      { provider: 'opencode-go', model: 'm1' },
      { provider: 'opencode-go', model: 'm2' },
    ],
  }
  const accounts = [{ id: 'acctA', provider: 'opencode-go', models: ['m1'] }]
  const pool = new AccountPool({ chains, accounts })
  const plan = pool.plan(chains.auto)
  assert.deepEqual(plan.map(a => a.account.id), ['acctA', 'hop:opencode-go/m2'])
})

// ---------------------------------------------------------------------------
// SmartAdapter integration tests
// ---------------------------------------------------------------------------

const POOL_CHAINS = { auto: [{ provider: 'opencode-go', model: 'm1' }] }
const POOL_ACCOUNTS = [
  { id: 'acctA', provider: 'opencode-go', credentialRef: 'KEY_A(masked)', models: ['m1'] },
  { id: 'acctB', provider: 'opencode-go-alt', credentialRef: 'KEY_B(masked)', models: ['m1'] },
]

test('listModels exposes exactly the default smart model', async () => {
  const adapter = new SmartAdapter({ runtime: fakeRuntime({}), chains: POOL_CHAINS, meter: fakeMeter() })
  const models = await adapter.listModels('smart')
  assert.deepEqual(models.map(m => m.id), ['smart'],
    'legacy tier ids remain requestable biases but are not listed')
})

test('A fails (402) then B succeeds — account failover within the same model', async () => {
  const runtime = fakeRuntime({
    'opencode-go/m1': [failureChunk('QUOTA')],
    'opencode-go-alt/m1': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
  })
  const meter = fakeMeter()
  const adapter = new SmartAdapter({ runtime, chains: POOL_CHAINS, accounts: POOL_ACCOUNTS, meter })
  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls.map(c => c.provider), ['opencode-go', 'opencode-go-alt'])
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(meter.rows.map(r => r.account_id), ['acctA', 'acctB'])
  assert.deepEqual(meter.rows.map(r => r.failure_code), ['QUOTA', null])
})


test('v2.24: adapter rows carry attempt_index and the written cooldown', async () => {
  const runtime = fakeRuntime({
    'opencode-go/m1': [failureChunk('QUOTA')],
    'opencode-go-alt/m1': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
  })
  const meter = fakeMeter()
  const adapter = new SmartAdapter({ runtime, chains: POOL_CHAINS, accounts: POOL_ACCOUNTS, meter })
  await collect(adapter)
  assert.deepEqual(meter.rows.map(row => row.attempt_index), [1, 2],
    'attempt_index counts attempts inside one request')
  assert.equal(meter.rows[0].failure_code, 'QUOTA')
  assert.ok(Number.isFinite(meter.rows[0].retry_after_ms) && meter.rows[0].retry_after_ms > 0,
    'failover failures record the retry delay')
  assert.ok(Number.isFinite(meter.rows[0].cooldown_until_ms) && meter.rows[0].cooldown_until_ms > Date.now(),
    'failover failures record the cooldown expiry actually written')
  assert.equal(Object.hasOwn(meter.rows[1], 'retry_after_ms'), false,
    'success rows omit failure-only dimensions')
  assert.equal(Object.hasOwn(meter.rows[1], 'cooldown_until_ms'), false)
})

test('hop 1 stream() throws synchronously — failover still reaches hop 2', async () => {
  const chains = {
    auto: [
      { provider: 'p1', model: 'm1' },
      { provider: 'p2', model: 'm2' },
    ],
  }
  const base = fakeRuntime({})
  const runtime = {
    ...base,
    stream(options) {
      const stream = base.stream(options) // records every hop in runtime.calls
      if (options.provider === 'p1') throw new Error('BOOM sync from stream')
      return stream
    },
  }
  const meter = fakeMeter()
  const adapter = new SmartAdapter({ runtime, chains, meter })
  const chunks = await collect(adapter)

  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`), ['p1/m1', 'p2/m2'])
  assert.equal(meter.rows.length, 2)
  assert.equal(meter.rows[0].account_id, 'hop:p1/m1')
  assert.ok(meter.rows[0].failure_code, 'hop 1 sync throw must be recorded with a failure code')
  assert.equal(meter.rows[1].failure_code, null)
})

test('account-level cooldown: a 402 on A does not freeze B on a later request', async () => {
  const runtime = fakeRuntime({ 'opencode-go/m1': [failureChunk('QUOTA')] })
  const meter = fakeMeter()
  const adapter = new SmartAdapter({ runtime, chains: POOL_CHAINS, accounts: POOL_ACCOUNTS, meter })

  // First request: A 402s, B succeeds. A now has an account-level cooldown.
  const first = await collect(adapter)
  assert.equal(first.at(-1).reason.kind, 'stop')
  assert.deepEqual([...adapter.cooldowns.keys()], ['acctA'])

  // Second request: A is cooled down and must be skipped entirely; B used.
  runtime.calls.length = 0
  const second = await collect(adapter)
  assert.deepEqual(runtime.calls.map(c => c.provider), ['opencode-go-alt'])
  assert.equal(second.at(-1).reason.kind, 'stop')
  assert.ok(adapter.cooldowns.get('acctA').until > Date.now())
})

test('model-level fallback still works without a pool (legacy behavior)', async () => {
  const chains = {
    auto: [
      { provider: 'opencode-go', model: 'm1' },
      { provider: 'opencode-go', model: 'm2' },
    ],
  }
  const runtime = fakeRuntime({ 'opencode-go/m1': [failureChunk('UNKNOWN_MODEL')] })
  const meter = fakeMeter()
  const adapter = new SmartAdapter({ runtime, chains, meter })

  const chunks = await collect(adapter)
  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`), ['opencode-go/m1', 'opencode-go/m2'])
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  // Implicit account ids retain the legacy hop identity.
  assert.deepEqual(meter.rows.map(r => r.account_id), ['hop:opencode-go/m1', 'hop:opencode-go/m2'])
})

test('no pool config: single-account chain behaves exactly as before', async () => {
  const runtime = fakeRuntime({})
  const meter = fakeMeter()
  const adapter = new SmartAdapter({ runtime, chains: { auto: [{ provider: 'p', model: 'm' }] }, meter })
  const chunks = await collect(adapter)
  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`), ['p/m'])
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(meter.rows.length, 1)
  assert.equal(meter.rows[0].account_id, 'hop:p/m')
})

test('hop-selected session record includes accountId', async () => {
  // Newer hosts split session storage into @deepseek-ai/dsh-session-store;
  // the old @deepseek-ai/dsh-session no longer exports Session / pluginRecordOf.
  const { Session, pluginRecordOf } = dshRequire('@deepseek-ai/dsh-session-store')
  const events = []
  const data = {
    header: { id: 'test-session', version: 4, createdAt: Date.now(), isSeeded: false },
    inheritedEventCount: 0,
    snapshotEvents: () => [],
    append: event => { events.push(event); return event },
  }
  const session = new Session(data, 'create')
  const sessions = { get: id => (id === 'test-session' ? session : undefined) }
  const runtime = fakeRuntime({})
  const adapter = new SmartAdapter({
    runtime, chains: POOL_CHAINS, accounts: POOL_ACCOUNTS, sessions, meter: fakeMeter(),
  })

  await collect(adapter, { sessionId: 'test-session' })
  const records = session.log.map(pluginRecordOf).filter(Boolean)
  assert.equal(records.length, 1)
  assert.equal(records[0].data.accountId, 'acctA')
  assert.equal(records[0].data.provider, 'opencode-go')
  assert.equal(records[0].data.model, 'm1')
})

test('all accounts cooling down yields a RATE_LIMIT error without any call', async () => {
  const runtime = fakeRuntime({})
  const adapter = new SmartAdapter({ runtime, chains: POOL_CHAINS, accounts: POOL_ACCOUNTS, meter: fakeMeter() })
  const future = Date.now() + 60_000
  adapter.cooldowns.set('acctA', { until: future, reason: 'QUOTA' })
  adapter.cooldowns.set('acctB', { until: future, reason: 'QUOTA' })

  const chunks = await collect(adapter)
  assert.equal(runtime.calls.length, 0)
  assert.equal(chunks.at(-1).reason.failure.code, 'RATE_LIMIT')
})

// ---------------------------------------------------------------------------
// P1 (task-9): measured speed evidence must actually reach account selection.
// Before this task ctx.speedEvidence had no producer, so the documented
// "measured > speedTier > neutral" chain always fell through to a speedTier
// most users never set (0.5 forever).
// ---------------------------------------------------------------------------

const SPEED_CHAINS = { auto: [{ provider: 'p1', model: 'm1' }] }
const SPEED_ACCOUNTS = [
  { id: 'acctA', provider: 'p1', models: ['m1'] },
  { id: 'acctB', provider: 'p1', models: ['m1'] },
]
// Only the speed factor can move these two accounts: same provider (so the
// respectHopRoute layer ties), same model/prices, same usage, no tiers.
const SPEED_ONLY_RANKING = { enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 } }

test('P1: without measurement the ordering is exactly the legacy comparator order', () => {
  const ranked = new AccountPool({ chains: SPEED_CHAINS, accounts: SPEED_ACCOUNTS, ranking: SPEED_ONLY_RANKING })
  const legacy = new AccountPool({ chains: SPEED_CHAINS, accounts: SPEED_ACCOUNTS })
  assert.deepEqual(ranked.readSpeedEvidence(), {}, 'a fresh pool has no evidence')
  const rankedIds = ranked.plan(SPEED_CHAINS.auto).map(a => a.account.id)
  assert.deepEqual(rankedIds, legacy.plan(SPEED_CHAINS.auto).map(a => a.account.id),
    'no evidence -> byte-identical to the pre-task-9 legacy order')
  assert.deepEqual(rankedIds, ['acctA', 'acctB'])
})

test('P1: a faster measured ttft moves that account to the front of the same hop', () => {
  const pool = new AccountPool({ chains: SPEED_CHAINS, accounts: SPEED_ACCOUNTS, ranking: SPEED_ONLY_RANKING })
  pool.recordLatency('acctB', { ttftMs: 300, tokensPerSecond: 45 })   // fast band
  pool.recordLatency('acctA', { ttftMs: 5000, tokensPerSecond: 4 })   // slow band
  assert.deepEqual(pool.plan(SPEED_CHAINS.auto).map(a => a.account.id), ['acctB', 'acctA'],
    'measured fast account wins the hop')
  // Real evidence now overrides a pessimistic manual speedTier as well.
  const tiered = new AccountPool({
    chains: SPEED_CHAINS,
    accounts: [
      { id: 'measured', provider: 'p1', models: ['m1'], ranking: { speedTier: 'slow' } },
      { id: 'manual', provider: 'p1', models: ['m1'], ranking: { speedTier: 'normal' } },
    ],
    ranking: SPEED_ONLY_RANKING,
  })
  assert.deepEqual(tiered.plan(SPEED_CHAINS.auto).map(a => a.account.id), ['manual', 'measured'],
    'baseline: manual normal tier (0.6) beats the manual slow tier (0.2) before any measurement')
  tiered.recordLatency('measured', { ttftMs: 250 })
  assert.deepEqual(tiered.plan(SPEED_CHAINS.auto).map(a => a.account.id), ['measured', 'manual'],
    'measured ttft overrides the hand-set tier end to end')
})

test('P1: bad samples (0 / NaN / negative / missing / non-numeric) are ignored', () => {
  const pool = new AccountPool({ chains: SPEED_CHAINS, accounts: SPEED_ACCOUNTS, ranking: SPEED_ONLY_RANKING })
  for (const sample of [{ ttftMs: 0 }, { ttftMs: Number.NaN }, { ttftMs: -5 }, { ttftMs: Infinity },
    {}, { ttftMs: 'abc' }, null, undefined]) {
    assert.equal(pool.recordLatency('acctA', sample), false, 'rejected: ' + JSON.stringify(sample))
  }
  assert.equal(pool.recordLatency('', { ttftMs: 120 }), false, 'empty account id rejected')
  assert.deepEqual(pool.readSpeedEvidence(), {}, 'no evidence recorded from bad samples')
  assert.deepEqual(pool.plan(SPEED_CHAINS.auto).map(a => a.account.id), ['acctA', 'acctB'],
    'ordering unchanged by rejected samples')
})

test('P1: EWMA smooths samples (one outlier cannot pin the account) and stays bounded by 5', () => {
  const pool = new AccountPool({ chains: SPEED_CHAINS, accounts: SPEED_ACCOUNTS, ranking: SPEED_ONLY_RANKING })
  pool.recordLatency('acctA', { ttftMs: 200 })
  assert.equal(pool.readSpeedEvidence().acctA.ttftMs, 200, 'first sample is stored as measured')
  pool.recordLatency('acctA', { ttftMs: 4000 })
  assert.equal(pool.readSpeedEvidence().acctA.ttftMs, 2100, 'second sample averages (alpha 1/2)')
  for (let i = 0; i < 8; i += 1) pool.recordLatency('acctA', { ttftMs: 4000 })
  const smoothed = pool.readSpeedEvidence().acctA.ttftMs
  assert.ok(smoothed > 3000 && smoothed < 4000, 'converges toward recent samples, got ' + smoothed)
})

test('P1: the evidence table can be handed to a rebuilt pool (hot reload safety)', () => {
  const pool = new AccountPool({ chains: SPEED_CHAINS, accounts: SPEED_ACCOUNTS, ranking: SPEED_ONLY_RANKING })
  pool.recordLatency('acctA', { ttftMs: 300 })
  const rebuilt = new AccountPool({
    chains: SPEED_CHAINS, accounts: SPEED_ACCOUNTS, ranking: SPEED_ONLY_RANKING,
    speedEvidence: pool.speedEvidence,
  })
  assert.deepEqual(rebuilt.readSpeedEvidence(), { acctA: { ttftMs: 300 } })
  assert.deepEqual(rebuilt.plan(SPEED_CHAINS.auto).map(a => a.account.id), ['acctA', 'acctB'])
})

// ---------------------------------------------------------------------------
// Half-open permit starvation (live bug fix, 2026-11-28)
// A single recovering account spends its only HALF_OPEN permit on a long
// upstream probe; concurrent requests must reach the runtime instead of
// failing in a few milliseconds with a misleading "cooling down" RATE_LIMIT.
// ---------------------------------------------------------------------------

function registryWithSpentHalfOpenPermit(accountId) {
  const registry = createAccountHealthRegistry({ halfOpenPermits: 1 })
  const t0 = 1_700_000_000_000
  noteFailure(registry, accountId, 'SERVER', t0) // short cooldown
  stateOf(registry, accountId, getRecord(registry, accountId).until) // -> HALF_OPEN
  assert.equal(reserveHalfOpen(registry, accountId), true, 'the probe consumes the only permit')
  assert.equal(getRecord(registry, accountId).halfOpenPermits, 0)
  return registry
}

test('half-open permit starvation: plan() skips by default, opt-in keeps the attempt', () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }] }
  const accountId = implicitAccountId('p', 'm')
  const registry = registryWithSpentHalfOpenPermit(accountId)
  const pool = new AccountPool({ chains, accountHealth: registry })

  assert.deepEqual(pool.plan(chains.auto, Date.now()).map(a => a.account.id), [],
    'default planning is byte-for-byte unchanged')
  assert.deepEqual(pool.plan(chains.auto, Date.now(), undefined, undefined, {
    allowHalfOpenWhenPermitsSpent: true,
  }).map(a => a.account.id), [accountId])
  assert.equal(getRecord(registry, accountId).halfOpenPermits, 0,
    'the failed reserve spends no second permit')
})

test('half-open permit starvation: adapter.stream() calls the runtime and succeeds', async () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }] }
  const accountId = implicitAccountId('p', 'm')
  const registry = registryWithSpentHalfOpenPermit(accountId)
  const runtime = fakeRuntime({}) // default script: text-delta + stop
  const meter = fakeMeter()
  const adapter = new SmartAdapter({
    runtime, chains, meter,
    health: { enabled: true, accountHealth: registry },
    logger: { warn: () => {}, error: () => {} },
  })

  const chunks = await collect(adapter)
  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`), ['p/m'],
    'the recovering account actually reached the upstream runtime')
  assert.equal(chunks.at(-1).reason.kind, 'stop', 'no RATE_LIMIT starvation error')
  assert.equal(getRecord(registry, accountId).state, ACCOUNT_STATES.ACTIVE,
    'the real user request is the recovery evidence')
  assert.deepEqual(meter.rows.map(r => r.account_id), [accountId])
})

function abortedRuntime() {
  let calls = 0
  return {
    get calls() { return calls },
    stream() {
      calls += 1
      return (async function* () {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'user cancelled' } } }
      })()
    },
  }
}

test('half-open permit starvation: an ABORTED fallback must not re-arm the in-flight probe', async () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }] }
  const accountId = implicitAccountId('p', 'm')
  const registry = registryWithSpentHalfOpenPermit(accountId)
  const runtime = abortedRuntime()
  const adapter = new SmartAdapter({
    runtime, chains, meter: fakeMeter(),
    health: { enabled: true, accountHealth: registry },
    logger: { warn: () => {}, error: () => {} },
  })

  const chunks = await collect(adapter)
  assert.equal(runtime.calls, 1, 'the fallback still reached the runtime')
  assert.equal(chunks.at(-1).reason.kind, 'aborted')
  assert.equal(getRecord(registry, accountId).state, ACCOUNT_STATES.HALF_OPEN)
  assert.equal(getRecord(registry, accountId).halfOpenPermits, 0,
    'an attempt that reserved no permit must not release the original probe permit')
})

test('half-open permit: a genuinely reserved ABORTED attempt still returns its permit', async () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }] }
  const accountId = implicitAccountId('p', 'm')
  const registry = createAccountHealthRegistry({ halfOpenPermits: 1 })
  const t0 = 1_700_000_000_000
  noteFailure(registry, accountId, 'SERVER', t0)
  stateOf(registry, accountId, getRecord(registry, accountId).until) // HALF_OPEN, permit intact
  const runtime = abortedRuntime()
  const adapter = new SmartAdapter({
    runtime, chains, meter: fakeMeter(),
    health: { enabled: true, accountHealth: registry },
    logger: { warn: () => {}, error: () => {} },
  })

  const chunks = await collect(adapter)
  assert.equal(runtime.calls, 1)
  assert.equal(chunks.at(-1).reason.kind, 'aborted')
  assert.equal(getRecord(registry, accountId).state, ACCOUNT_STATES.HALF_OPEN)
  assert.equal(getRecord(registry, accountId).halfOpenPermits, 1, 'the reserved permit is handed back')
})

test('half-open permit: a hop dropped by the evidence ranker is handed back', () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }, { provider: 'q', model: 'other' }] }
  const accountId = implicitAccountId('p', 'm')
  const registry = createAccountHealthRegistry({ halfOpenPermits: 1 })
  const t0 = 1_700_000_000_000
  noteFailure(registry, accountId, 'SERVER', t0)
  const until = getRecord(registry, accountId).until
  stateOf(registry, accountId, until) // -> HALF_OPEN, one permit
  const now = until + 1
  const rankingCfg = {
    enabled: true,
    strategy: 'balanced',
    hopEvidence: {
      // An open rate-limit window: rankHopGroups removes this hop entirely.
      'hop:p/m': {
        ok: 1, fail: 0, successRate: 1, effectiveSamples: 1,
        rateLimit: { lastLimitAt: now - 1000, recoveryMs: 60_000 },
      },
      'hop:q/other': { ok: 3, fail: 0, successRate: 1, effectiveSamples: 3 },
    },
  }
  const pool = new AccountPool({ chains, accountHealth: registry })
  const planned = pool.plan(chains.auto, now, undefined, rankingCfg)
  assert.deepEqual(planned.map(a => `${a.hop.provider}/${a.hop.model}`), ['q/other'],
    'the gated hop is dropped from the plan')
  assert.equal(getRecord(registry, accountId).halfOpenPermits, 1,
    'a dropped attempt must not keep the permit plan() reserved for it')
})

// ---------------------------------------------------------------------------
// Chain-exhaustion fallback (2026-11-29)
// The user's contract: smart routing must still succeed as long as ANY
// discovered provider/model works, even when the configured chain is a single
// dead hop. `adapter.routes` holds the live discovery result (index.js:387),
// so the fallback needs no extra I/O and is attempted exactly once.
// ---------------------------------------------------------------------------

const FALLBACK_CHAINS = { smart: [{ provider: 'x-opencode-free', model: 'hy4-flash-free' }] }

/**
 * The 2026-12 admission contract: the automatic last-resort round plans ONLY
 * hops declared in the user's chains (configured vs discovered is the judge,
 * not free vs paid). These cases exercise fallback reachability, so the hop
 * they expect the round to reach is declared as a configured backup in a
 * non-active chain while `model: 'auto'` still walks `smart` first.
 */
function fallbackChains(...hops) {
  return { ...FALLBACK_CHAINS, balanced: hops.map(hop => ({ ...hop })) }
}

test('configured chain exhausted: falls back to the configured backup hops and succeeds', async () => {
  const runtime = fakeRuntime({
    'x-opencode-free/hy4-flash-free': [failureChunk('SERVER')],
    'p3/free-model': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
  })
  const meter = fakeMeter()
  const warnings = []
  const adapter = new SmartAdapter({
    runtime,
    chains: fallbackChains(
      { provider: 'p2', model: 'paid-model' },
      { provider: 'p3', model: 'free-model' },
    ),
    meter,
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')), error: () => {} },
  })
  adapter.routes = [
    { provider: 'smart', models: ['never-self'] },                          // self-reference: excluded
    { provider: 'x-opencode-free', models: [{ id: 'hy4-flash-free' }] },    // already tried: excluded
    { provider: 'p2', models: [{ id: 'paid-model' }] },                     // paid, discovered later
    { provider: 'p3', models: ['free-model'] },                             // free: cost-first
  ]

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`),
    ['x-opencode-free/hy4-flash-free', 'p3/free-model'],
    'configured hop first, then the free configured hop; paid hop not reached')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(meter.rows.map(r => r.failure_code), ['SERVER', null],
    'both attempts are metered through the existing loop body')
  assert.equal(meter.rows.length, 2)
  assert.ok(warnings.some(w => w.includes('falling back to') && w.includes('2')),
    'one observability line names the fallback hop count')
})

// ---------------------------------------------------------------------------
// Fallback free-signal unification (free-signal-v2)
// The fallback sorter must use the SAME policy as the UI/probe surface: exact
// (provider, model) prices only, plus this route's own ledger evidence. The
// price module memoizes its index on first lookup, so scenarios that need a
// custom table run in a fresh child process with DSH_SMART_PRICING_FILE set
// BEFORE module load. No temp script is left in the repo — the driver is an
// inline `-e` module and its price table lives in a cleaned-up temp dir.
// ---------------------------------------------------------------------------

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const ADAPTER_URL = new URL('../lib/adapter.js', import.meta.url).href

/**
 * Run one collect() in a fresh process under a temporary pricing table.
 * @returns {string[]} `${provider}/${model}` call order from the fake runtime
 */
function fallbackOrderWithTable({ entries, routes, registry }) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-free-sort-'))
  const pricingFile = join(dir, 'pricing.json')
  writeFileSync(pricingFile, JSON.stringify({ entries }))
  const driver = `
import { SmartAdapter } from ${JSON.stringify(ADAPTER_URL)}
const routes = JSON.parse(process.env.TEST_ROUTES)
const availabilityRegistry = process.env.TEST_REGISTRY ? JSON.parse(process.env.TEST_REGISTRY) : undefined
const calls = []
const runtime = {
  stream(options) {
    const key = options.provider + '/' + options.model
    calls.push(key)
    return (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'SERVER' } } }
    })()
  },
  resolveRetryPolicy(config) { return config },
  resolveModelInfo(provider, model) { return Promise.resolve({ provider, id: model, name: model }) },
  imageRequestPricing() { return undefined },
}
const meter = { rows: [], record() {}, close: async () => {} }
const adapter = new SmartAdapter({
  runtime,
  // The round plans configured hops only: the fabricated routes are declared as
  // configured backups in a non-active chain.
  chains: {
    smart: [{ provider: 'x-opencode-free', model: 'hy4-flash-free' }],
    balanced: routes.map(r => ({ provider: r.provider, model: r.model })),
  },
  meter,
  logger: { warn() {}, error() {} },
  ...(availabilityRegistry ? { health: { enabled: true, availabilityRegistry } } : {}),
})
adapter.routes = routes.map(r => ({ provider: r.provider, models: [r.model] }))
for await (const chunk of adapter.stream({ model: 'auto', sessionId: 'child' })) { void chunk }
process.stdout.write('RESULT:' + JSON.stringify(calls) + '\\n')
`
  try {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', driver], {
      cwd: PKG,
      encoding: 'utf8',
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        DSH_SMART_PRICING_FILE: pricingFile,
        TEST_ROUTES: JSON.stringify(routes),
        TEST_REGISTRY: registry ? JSON.stringify(registry) : '',
      },
    })
    assert.equal(result.status, 0, `child process failed: ${result.stderr}`)
    const line = result.stdout.split('\n').find(s => s.startsWith('RESULT:'))
    assert.ok(line, `child process produced no result: ${result.stdout}`)
    return JSON.parse(line.slice('RESULT:'.length))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('fallback free sort: exact tuple isolation, no cross-provider bare-model leak', async () => {
  // Same bare model id, two providers with opposite exact rows. The paid route
  // is listed FIRST so the old bare-model fallback (cheapest zero row wins for
  // both) would have kept it first; exact lookup must sort the zero-price
  // provider's hop ahead of it.
  const calls = fallbackOrderWithTable({
    entries: [
      { provider: 'pA', model: 'shared-model', input: 0, output: 0 },
      { provider: 'pB', model: 'shared-model', input: 0.000002, output: 0.000003 },
    ],
    routes: [
      { provider: 'pB', model: 'shared-model' },
      { provider: 'pA', model: 'shared-model' },
    ],
  })
  assert.deepEqual(calls, [
    'x-opencode-free/hy4-flash-free', 'pA/shared-model', 'pB/shared-model',
  ], 'only the provider with the exact zero-price row is free; paid hop is not promoted')
})

test('fallback free sort: 20+ provenance zero-cost samples no longer promote a hop', async () => {
  // Neutral provider/model names (no "free" substring) and an EMPTY price
  // table, so the ONLY evidence is the ledger's confirmedFree counter (25).
  // Before v2.28.2 that counter made prov-confirmed a `measured` free hop; the
  // free-signal policy no longer reads it (user口径: 账本只能否决，不能授予免费).
  // Both hops are configured, so both are dispatchable — the counter must buy
  // no ORDERING privilege either: the plain paid hop is planned first.
  const calls = fallbackOrderWithTable({
    entries: [],
    routes: [
      { provider: 'prov-paid', model: 'plain-model' },
      { provider: 'prov-confirmed', model: 'mid-model' },
    ],
    registry: {
      'prov-confirmed::mid-model': {
        key: { provider: 'prov-confirmed', modelId: 'mid-model' },
        billing: {
          freeSamples: 25, meteredSamples: 0, confirmedFree: 25,
          upstreamFree: false, upstreamMetered: false,
        },
      },
    },
  })
  assert.deepEqual(calls, [
    'x-opencode-free/hy4-flash-free', 'prov-paid/plain-model', 'prov-confirmed/mid-model',
  ], 'ledger zero-cost samples neither grant free nor jump the queue')
})

test('fallback free sort: real positive price vetoes a free-looking name', async () => {
  // Model name contains "free" (weak signal) but the exact price row is a
  // real positive price -> paid veto wins; a weak name-only hop elsewhere is
  // still free and must be tried first.
  const calls = fallbackOrderWithTable({
    entries: [
      { provider: 'pPaid', model: 'free-but-paid', input: 0.000001, output: 0.000002 },
    ],
    routes: [
      { provider: 'pPaid', model: 'free-but-paid' },
      { provider: 'pWeak', model: 'weak-free' },
    ],
  })
  assert.deepEqual(calls, [
    'x-opencode-free/hy4-flash-free', 'pWeak/weak-free', 'pPaid/free-but-paid',
  ], 'a real positive price vetoes the free name; weak name-only hop leads')
})

test('fallback free sort: health disabled still sorts without availabilityRegistry', async () => {
  const runtime = fakeRuntime({
    'x-opencode-free/hy4-flash-free': [failureChunk('SERVER')],
    'pWeak/weak-free': [failureChunk('SERVER')],
    'pPlain/plain-model': [failureChunk('SERVER')],
  })
  const adapter = new SmartAdapter({
    runtime,
    chains: fallbackChains(
      { provider: 'pPlain', model: 'plain-model' },
      { provider: 'pWeak', model: 'weak-free' },
    ),
    meter: fakeMeter(),
  })
  assert.equal(adapter.availabilityRegistry, undefined, 'health opt-in is off by default')
  adapter.routes = [
    { provider: 'pPlain', models: ['plain-model'] },
    { provider: 'pWeak', models: ['weak-free'] },
  ]

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`), [
    'x-opencode-free/hy4-flash-free', 'pWeak/weak-free', 'pPlain/plain-model',
  ], 'name-only weak signal still leads; no registry access throws when health is off')
  assert.equal(chunks.at(-1).reason.kind, 'error', 'the bounded round still ends cleanly')
})

test('configured chain and every configured backup hop fail: bounded single round, final error', async () => {
  const runtime = fakeRuntime({
    'x-opencode-free/hy4-flash-free': [failureChunk('SERVER')],
    'p2/m2': [failureChunk('SERVER')],
    'p3/m3': [failureChunk('RATE_LIMIT')],
  })
  const meter = fakeMeter()
  const adapter = new SmartAdapter({
    runtime,
    chains: fallbackChains({ provider: 'p2', model: 'm2' }, { provider: 'p3', model: 'm3' }),
    meter,
  })
  adapter.routes = [
    { provider: 'p2', models: ['m2'] },
    { provider: 'p3', models: [{ id: 'm3' }] },
  ]

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`),
    ['x-opencode-free/hy4-flash-free', 'p2/m2', 'p3/m3'],
    'exactly one configured round + one fallback round, no pair repeated')
  assert.equal(runtime.calls.length, 3, 'call count equals the candidate count (no loop)')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'RATE_LIMIT',
    'the final error is the LAST failure (fallback failure kept)')
  assert.equal(meter.rows.length, 3)
})

test('empty routes keep the legacy error path byte-for-byte (no fallback work)', async () => {
  const runtime = fakeRuntime({ 'x-opencode-free/hy4-flash-free': [failureChunk('QUOTA')] })
  const meter = fakeMeter()
  const adapter = new SmartAdapter({ runtime, chains: FALLBACK_CHAINS, meter })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`), ['x-opencode-free/hy4-flash-free'])
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'QUOTA')
  assert.equal(meter.rows.length, 1)
})

test('ABORTED is user cancellation: no fallback round is attempted', async () => {
  const runtime = abortedRuntime()
  const adapter = new SmartAdapter({
    runtime,
    chains: fallbackChains({ provider: 'p2', model: 'm2' }),
    meter: fakeMeter(),
  })
  adapter.routes = [{ provider: 'p2', models: ['m2'] }]

  const chunks = await collect(adapter)

  assert.equal(runtime.calls, 1, 'the discovered route is never tried after a cancellation')
  assert.equal(chunks.at(-1).reason.kind, 'aborted')
})

test('content already emitted: a late failure is committed, no fallback round', async () => {
  const runtime = fakeRuntime({
    'x-opencode-free/hy4-flash-free': [
      { type: 'text-delta', text: 'partial' },
      failureChunk('SERVER'),
    ],
  })
  const adapter = new SmartAdapter({
    runtime,
    chains: fallbackChains({ provider: 'p2', model: 'm2' }),
    meter: fakeMeter(),
  })
  adapter.routes = [{ provider: 'p2', models: ['m2'] }]

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 1, 'establishment boundary: committed content is never retried')
  assert.equal(chunks[0].type, 'text-delta')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'SERVER')
})

// ---------------------------------------------------------------------------
// Zero dispatchable account (2026-11-29)
// The fallback round above only ran AFTER a configured attempt failed. When the
// configured chain has no dispatchable account at all (every account cooling,
// or the routing tier filter excluded every hop) planning returned [] and the
// request failed without ever entering the while loop — even though
// `this.routes` still held usable hops.
// ---------------------------------------------------------------------------

test('zero dispatchable account: falls back to a configured backup hop and succeeds', async () => {
  const runtime = fakeRuntime({
    'p3/free-model': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
  })
  const meter = fakeMeter()
  const warnings = []
  const adapter = new SmartAdapter({
    runtime,
    chains: fallbackChains({ provider: 'p3', model: 'free-model' }),
    meter,
    logger: { warn: (...args) => warnings.push(args.map(String).join(' ')), error: () => {} },
  })
  adapter.routes = [
    { provider: 'smart', models: ['never-self'] },              // self-reference: excluded
    { provider: 'p3', models: ['free-model'] },                 // live configured backup hop
  ]
  // The configured chain's only account is cooling down -> attempts.length === 0.
  adapter.cooldowns.set(implicitAccountId('x-opencode-free', 'hy4-flash-free'), {
    until: Date.now() + 60_000,
    reason: 'QUOTA',
  })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls.map(c => `${c.provider}/${c.model}`), ['p3/free-model'],
    'the cooling configured account is skipped; the configured backup hop is really dispatched')
  assert.equal(chunks.at(-1).reason.kind, 'stop', 'no RATE_LIMIT early return while a route works')
  assert.deepEqual(meter.rows.map(r => `${r.actualProvider}/${r.actualModel}`), ['p3/free-model'],
    'the fallback attempt is metered through the existing loop body')
  assert.ok(warnings.some(w => w.includes('no dispatchable account') && w.includes('falling back')),
    'one observability line explains the zero-attempt fallback')
})

test('zero dispatchable account with no discovered route: legacy RATE_LIMIT early return', async () => {
  const runtime = fakeRuntime({})
  const meter = fakeMeter()
  const adapter = new SmartAdapter({ runtime, chains: FALLBACK_CHAINS, meter })
  adapter.routes = []
  adapter.cooldowns.set(implicitAccountId('x-opencode-free', 'hy4-flash-free'), {
    until: Date.now() + 60_000,
    reason: 'QUOTA',
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 0, 'nothing was dispatchable and no fallback existed')
  assert.deepEqual(chunks, [{
    type: 'finish',
    reason: {
      kind: 'error',
      failure: { code: 'RATE_LIMIT', message: 'smart: all accounts cooling down (QUOTA)' },
    },
  }], 'the early-return message stays byte-for-byte identical')
  assert.equal(meter.rows.length, 0, 'no attempt means no cost row')
})

// ---------------------------------------------------------------------------
// P0-1: per-attempt configurable timeout (2026-11-29)
// The host contract is `GenerateOptions.signal?: AbortSignal` and providers
// settle promptly after it aborts. A hung attempt must be cut off at the
// configured deadline and treated as SERVER_JITTER (cooldown + one bounded
// fallback round), without ever aborting after content was emitted.
// ---------------------------------------------------------------------------

/** Runtime whose first hop hangs until its per-attempt signal aborts. */
function hangingRuntime() {
  const base = fakeRuntime({})
  const calls = []
  const signals = []
  return {
    calls,
    signals,
    stream(options) {
      calls.push(`${options.provider}/${options.model}`)
      signals.push(options.signal)
      if (options.provider === 'x-opencode-free') {
        return (async function* () {
          // Mimic a host adapter: reject promptly when the per-attempt signal
          // aborts. The bounded safety timer makes the test FAIL FAST (rather
          // than hang) when the adapter does not pass a signal at all.
          await new Promise((resolve, reject) => {
            const signal = options.signal
            if (!signal) return setTimeout(resolve, 150)
            if (signal.aborted) return reject(new Error('aborted'))
            const safety = setTimeout(resolve, 500)
            signal.addEventListener('abort', () => {
              clearTimeout(safety)
              reject(new Error('aborted'))
            }, { once: true })
          })
          yield { type: 'text-delta', text: 'unexpected late success' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      }
      return (async function* () {
        yield { type: 'text-delta', text: 'ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
    resolveRetryPolicy: base.resolveRetryPolicy,
    resolveModelInfo: base.resolveModelInfo,
    imageRequestPricing: base.imageRequestPricing,
  }
}

test('timeout aborts the attempt, classifies it as SERVER jitter, and tries the fallback', async () => {
  const runtime = hangingRuntime()
  const meter = fakeMeter()
  const adapter = new SmartAdapter({
    runtime,
    chains: fallbackChains({ provider: 'p2', model: 'm2' }),
    meter,
    config: { timeoutMs: 15 },
  })
  adapter.routes = [{ provider: 'p2', models: ['m2'] }]

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, ['x-opencode-free/hy4-flash-free', 'p2/m2'],
    'the hung configured hop is cut off and the discovered fallback is dispatched')
  assert.equal(runtime.signals[0]?.aborted, true,
    'a per-attempt AbortSignal is passed to runtime.stream and fires at the deadline')
  assert.equal(chunks.at(-1).reason.kind, 'stop',
    'the discovered fallback replies, so the request still completes')
  assert.ok(!chunks.some(c => c.type === 'text-delta' && /late success/.test(c.text)),
    'the aborted hop never emits its late success after the deadline')
  const cool = adapter.cooldowns.get(implicitAccountId('x-opencode-free', 'hy4-flash-free'))
  assert.ok(cool, 'the timed-out hop gets a cooldown')
  assert.equal(cool.reason, 'SERVER',
    'timeout is SERVER_JITTER, never ABORTED (which would skip cooldown/fallback)')
  assert.ok(cool.until > Date.now())
  assert.deepEqual(meter.rows.map(r => r.failure_code), ['SERVER', null],
    'both attempts are metered through the existing loop body')
})

test('timeout reported as a finish/aborted chunk still cooldowns and falls back', async () => {
  // Some host adapters report cancellation as a terminal finish chunk instead
  // of throwing. Our own deadline in that shape must NOT be mistaken for user
  // cancellation: SERVER jitter => cooldown + fallback dispatch.
  const base = fakeRuntime({})
  const calls = []
  const runtime = {
    ...base,
    stream(options) {
      calls.push(`${options.provider}/${options.model}`)
      if (options.provider === 'x-opencode-free') {
        return (async function* () {
          await new Promise(resolve => {
            const signal = options.signal
            if (!signal) return setTimeout(resolve, 150)
            if (signal.aborted) return resolve()
            const safety = setTimeout(resolve, 500)
            signal.addEventListener('abort', () => { clearTimeout(safety); resolve() }, { once: true })
          })
          yield { type: 'finish', reason: { kind: 'aborted' } }
        })()
      }
      return (async function* () {
        yield { type: 'text-delta', text: 'ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const adapter = new SmartAdapter({
    runtime,
    chains: fallbackChains({ provider: 'p2', model: 'm2' }),
    meter: fakeMeter(),
    config: { timeoutMs: 15 },
  })
  adapter.routes = [{ provider: 'p2', models: ['m2'] }]

  const chunks = await collect(adapter)

  assert.deepEqual(calls, ['x-opencode-free/hy4-flash-free', 'p2/m2'],
    'finish/aborted from our own timeout must not short-circuit the fallback')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  const cool = adapter.cooldowns.get(implicitAccountId('x-opencode-free', 'hy4-flash-free'))
  assert.ok(cool, 'the timed-out hop gets a cooldown')
  assert.equal(cool.reason, 'SERVER', 'timeout is SERVER_JITTER, never ABORTED')
})

test('timeout without a fallback surfaces SERVER_JITTER, and no further attempt follows', async () => {
  const runtime = hangingRuntime()
  const adapter = new SmartAdapter({
    runtime,
    chains: FALLBACK_CHAINS,
    meter: fakeMeter(),
    config: { timeoutMs: 15 },
  })
  // No adapter.routes -> no fallback round: the timeout itself is the result.
  const chunks = await collect(adapter)
  assert.deepEqual(runtime.calls, ['x-opencode-free/hy4-flash-free'],
    'no hop is retried after the deadline with nowhere left to fall back')
  assert.equal(runtime.signals[0]?.aborted, true)
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'SERVER',
    'the final failure keeps the SERVER_JITTER code')
  assert.match(chunks.at(-1).reason.failure.message, /timed out|timeout/i)
})

test('emitted content disarms the deadline: the stream is never aborted mid-response', async () => {
  const base = fakeRuntime({})
  const signals = []
  const runtime = {
    ...base,
    stream(options) {
      callsRecord.push(`${options.provider}/${options.model}`)
      signals.push(options.signal)
      return (async function* () {
        yield { type: 'text-delta', text: 'hello' }
        // Stay open past the deadline; a real host adapter keeps streaming.
        await new Promise(resolve => setTimeout(resolve, 60))
        yield { type: 'text-delta', text: ' world' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const callsRecord = []
  const adapter = new SmartAdapter({
    runtime,
    chains: FALLBACK_CHAINS,
    meter: fakeMeter(),
    config: { timeoutMs: 10 },
  })
  const chunks = await collect(adapter)
  assert.deepEqual(callsRecord, ['x-opencode-free/hy4-flash-free'],
    'no fallback: the response completed on the first hop')
  assert.equal(signals[0]?.aborted, false,
    'once content is emitted the attempt signal must never be aborted')
  assert.equal(chunks.filter(c => c.type === 'text-delta').map(c => c.text).join(''), 'hello world')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

test('timeoutTier object config selects the interactive/background deadline', async () => {
  const base = fakeRuntime({})
  const seen = []
  const runtime = {
    ...base,
    stream(options) {
      seen.push({ signal: options.signal, tier: options.timeoutTier })
      const wait = new Promise((resolve, reject) => {
        const signal = options.signal
        if (signal.aborted) return reject(new Error('aborted'))
        const safety = setTimeout(resolve, 300)
        signal.addEventListener('abort', () => { clearTimeout(safety); reject(new Error('aborted')) }, { once: true })
      })
      return (async function* () {
        await wait
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  // Fresh adapter per tier: the interactive timeout legitimately cooldowns the
  // account, which would suppress a second dispatch on the same adapter.
  const makeAdapter = () => new SmartAdapter({
    runtime,
    chains: FALLBACK_CHAINS,
    meter: fakeMeter(),
    config: { timeoutMs: { default: 30_000, interactive: 8, background: 400 } },
  })
  // Interactive tier aborts quickly; background tier outlives the interactive
  // deadline and therefore finishes without ever aborting.
  const interactive = await collect(makeAdapter(), { timeoutTier: 'interactive' })
  assert.equal(seen[0].signal.aborted, true, 'interactive tier uses the short deadline')
  assert.equal(interactive.at(-1).reason.failure.code, 'SERVER')
  seen.length = 0
  const background = await collect(makeAdapter(), { timeoutTier: 'background' })
  assert.equal(seen[0].signal.aborted, false, 'background tier uses the long deadline')
  assert.equal(background.at(-1).reason.kind, 'stop')
})

// ---------------------------------------------------------------------------
// v2.24 per-account pool strategies
// ---------------------------------------------------------------------------

const POOL_STRATEGY_CHAIN = { auto: [{ provider: 'p1', model: 'm1' }] }
const strategyAccount = (id, ranking) => ({ id, provider: 'p1', models: ['m1'], ranking })

function poolWith(accounts, ranking) {
  return new AccountPool({
    chains: POOL_STRATEGY_CHAIN,
    accounts,
    ...(ranking === undefined ? {} : { ranking }),
  })
}

const planIds = pool => pool.plan(POOL_STRATEGY_CHAIN.auto).map(attempt => attempt.account.id)

test('poolStrategy rotate: least-used first, config order breaks ties', () => {
  const pool = poolWith([
    strategyAccount('A', { poolStrategy: 'rotate' }),
    strategyAccount('B', { poolStrategy: 'rotate' }),
    strategyAccount('C', { poolStrategy: 'rotate' }),
  ])
  pool.usage.set('A', 5)
  pool.usage.set('C', 2)
  assert.deepEqual(planIds(pool), ['B', 'C', 'A'])
  const tie = poolWith([
    strategyAccount('A', { poolStrategy: 'rotate' }),
    strategyAccount('B', { poolStrategy: 'rotate' }),
  ])
  assert.deepEqual(planIds(tie), ['A', 'B'], 'equal usage keeps configuration order')
})

test('poolStrategy failover: this account priority only, global legacy ignored', () => {
  const pool = poolWith([
    strategyAccount('A', { poolStrategy: 'failover', priority: 1 }),
    strategyAccount('B', { poolStrategy: 'failover', priority: 5 }),
  ])
  // Usage would put B first under the legacy comparator; failover must not care.
  pool.usage.set('A', 99)
  pool.usage.set('B', 0)
  assert.deepEqual(planIds(pool), ['A', 'B'])
})

test('poolStrategy cost-perf: cost-first score desc (quotaCost aware)', () => {
  const ranking = { enabled: true, strategy: 'legacy' } // global strategy must not decide
  const pricey = poolWith([
    strategyAccount('A', { poolStrategy: 'cost-perf', priceMultiplier: 1 }),
    strategyAccount('B', { poolStrategy: 'cost-perf', priceMultiplier: 0.1 }),
  ], ranking)
  assert.deepEqual(planIds(pricey), ['B', 'A'])
  // Subscription accounts are priced by quotaCost; among them the lower quota
  // cost wins the cost-first score (both are the same cost model, so the proxy
  // is compared like-for-like).
  const quota = poolWith([
    strategyAccount('EXP', { poolStrategy: 'cost-perf', costModel: 'subscription', quotaCost: 0.9 }),
    strategyAccount('CHEAP', { poolStrategy: 'cost-perf', costModel: 'subscription', quotaCost: 0.01 }),
  ])
  assert.deepEqual(planIds(quota), ['CHEAP', 'EXP'])
})

test('poolStrategy auto: the full global comparator decides', () => {
  const ranking = { enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 } }
  const pool = poolWith([
    strategyAccount('A', { poolStrategy: 'auto', speedTier: 'slow' }),
    strategyAccount('B', { poolStrategy: 'auto', speedTier: 'fast' }),
  ], ranking)
  assert.deepEqual(planIds(pool), ['B', 'A'], 'auto uses score (measured/manual speed), not config order')
})

test('poolStrategy grouping: hard priority layers, consecutive groups, config order', () => {
  const ranking = { enabled: true, strategy: 'legacy', priorityMode: 'hard' }
  const pool = poolWith([
    strategyAccount('A', { poolStrategy: 'rotate', priority: 0 }),
    strategyAccount('B', { poolStrategy: 'rotate', priority: 1 }),
    strategyAccount('C', { poolStrategy: 'failover', priority: 0 }),
    strategyAccount('D', { poolStrategy: 'rotate', priority: 0 }),
  ], ranking)
  pool.usage.set('A', 2)
  pool.usage.set('D', 1)
  // priority 0 layer = A,C,D (config order) -> groups rotate[A], failover[C],
  // rotate[D] (consecutive same-strategy only) -> A,C,D; then priority 1 -> B.
  assert.deepEqual(planIds(pool), ['A', 'C', 'D', 'B'])
  const soft = poolWith([
    strategyAccount('A', { poolStrategy: 'rotate' }),
    strategyAccount('B', { poolStrategy: 'rotate', priority: 9 }),
    strategyAccount('C', { poolStrategy: 'failover' }),
  ], { enabled: true, strategy: 'legacy', priorityMode: 'soft' })
  soft.usage.set('A', 4)
  soft.usage.set('B', 0)
  // soft mode does not pre-layer: one layer, groups rotate[A], rotate[B]? A and
  // B are NOT adjacent (C sits between? order is A,B,C) -> rotate group [A,B]
  // then failover [C]; rotate by usage puts B before A.
  assert.deepEqual(planIds(soft), ['B', 'A', 'C'])
})

test('no poolStrategy annotation: plan() stays on the historical path', () => {
  const accounts = [
    strategyAccount('A', { speedTier: 'slow' }),
    strategyAccount('B', { speedTier: 'fast' }),
  ]
  const ranked = new AccountPool({
    chains: POOL_STRATEGY_CHAIN,
    accounts,
    ranking: { enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 } },
  })
  const legacy = new AccountPool({
    chains: POOL_STRATEGY_CHAIN,
    accounts,
    ranking: { enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 } },
  })
  assert.deepEqual(planIds(ranked), planIds(legacy))
})

test('poolStrategy scope: annotations on NON-hop providers are ignored', () => {
  const accounts = [
    strategyAccount('A', {}),
    { id: 'B', provider: 'p2', models: ['m1'], ranking: { poolStrategy: 'failover', priority: -9 } },
  ]
  const annotated = poolWith(accounts)
  const plain = poolWith(accounts.map(account => ({
    ...account,
    ranking: { ...account.ranking, poolStrategy: undefined },
  })))
  assert.deepEqual(planIds(annotated), planIds(plain),
    'p2 annotations must not reorder the p1 hop')
})

test('poolStrategy scope: reordering the hop subsequence keeps other providers fixed', () => {
  const chain = { auto: [{ provider: 'p1', model: 'm1' }] }
  const pool = new AccountPool({
    chains: chain,
    accounts: [
      strategyAccount('A', { poolStrategy: 'rotate' }),
      { id: 'X', provider: 'p2', models: ['m1'] },
      strategyAccount('B', { poolStrategy: 'rotate' }),
      { id: 'Y', provider: 'p3', models: ['m1'] },
    ],
  })
  pool.usage.set('A', 5)
  // Baseline (legacy): hop provider first, then p2/p3 by usage -> A,B,X,Y.
  // Only the p1 slots (0,1) may swap; X/Y keep their relative order/positions.
  assert.deepEqual(pool.plan(chain.auto).map(a => a.account.id), ['B', 'A', 'X', 'Y'])
  const twin = new AccountPool({
    chains: chain,
    accounts: [
      strategyAccount('A', {}),
      { id: 'X', provider: 'p2', models: ['m1'] },
      strategyAccount('B', {}),
      { id: 'Y', provider: 'p3', models: ['m1'] },
    ],
  })
  twin.usage.set('A', 5)
  const baseline = twin.plan(chain.auto).map(a => a.account.id)
  assert.deepEqual(baseline.slice(2), ['X', 'Y'],
    'control: without annotations the non-hop accounts sit in baseline order')
  assert.deepEqual(pool.plan(chain.auto).map(a => a.account.id).slice(2), ['X', 'Y'],
    'the reordered hop subsequence never moves other providers')
})

test('poolStrategy scope: no annotation on the hop provider -> baseline untouched', () => {
  const ranking = { enabled: true, strategy: 'custom', weights: { cost: 0, speed: 1, tier: 0, load: 0 } }
  const account = (id, provider, extra) => ({
    id, provider, models: ['m1'], ranking: extra,
  })
  const withOthers = [
    account('A', 'p1', { speedTier: 'slow' }),
    account('B', 'p2', { poolStrategy: 'rotate' }),
    account('C', 'p1', { speedTier: 'fast' }),
  ]
  const control = withOthers.map(item => ({
    ...item,
    ranking: { ...item.ranking, poolStrategy: undefined },
  }))
  const annotated = new AccountPool({ chains: POOL_STRATEGY_CHAIN, accounts: withOthers, ranking })
  const baseline = new AccountPool({ chains: POOL_STRATEGY_CHAIN, accounts: control, ranking })
  assert.deepEqual(planIds(annotated), planIds(baseline),
    'non-hop annotations alone must not trigger any reordering')
})

test('explicit accounts keep forceAccountLayer so the topology override reaches the pool', () => {
  const pool = new AccountPool({
    chains: { auto: [{ provider: 'p', model: 'm' }] },
    accounts: [{ id: 'a', provider: 'p', models: ['m'], forceAccountLayer: true }],
  })
  assert.equal(pool.get('a')?.forceAccountLayer, true,
    'the adapter resolves topology from RAW accounts; the pool must see the same flag')
})

test('E2A: the ledger records the cooldown L2 actually applied', async () => {
  const chains = { auto: [{ provider: 'p', model: 'm' }] }
  const registry = createAccountHealthRegistry()
  const runtime = fakeRuntime({ 'p/m': [failureChunk('QUOTA')] })
  const meter = fakeMeter()
  const adapter = new SmartAdapter({
    runtime, chains, meter,
    health: { enabled: true, accountHealth: registry, healthSingleCooldown: true },
    logger: { warn: () => {}, error: () => {} },
  })
  await collect(adapter)
  const row = meter.rows.find(r => r.failure_code === 'QUOTA')
  assert.ok(row, 'the failed attempt is in the ledger')
  // E2A: the legacy Map is not written, but L2 did cool the account, and the
  // ledger must describe that real cooldown instead of 0.
  assert.ok(Number(row.cooldown_until_ms) > Date.now(), `cooldown_until_ms=${row.cooldown_until_ms}`)
  assert.equal(adapter.cooldowns.size, 0, 'the legacy map stays untouched under E2A')
})
