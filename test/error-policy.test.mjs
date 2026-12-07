/**
 * Error-policy regression tests (E0A2, v2.26): "根据不同的错误有不同的处理方案".
 *
 * Three one-size-fits-all gaps in the routing layer, each now driven by the
 * single-source taxonomy (lib/health-taxonomy.js):
 *   1. an ACCOUNT-layer failure (QUOTA/AUTH/RATE_LIMIT) skips every later hop
 *      that resolves to the SAME account inside the current request — recorded
 *      honestly as skipped, never as an attempt (no meter row, no cooldown or
 *      health write);
 *   2. CONCLUSIVE model-gone evidence (bare 404/410 status, `ModelDeprecated`,
 *      "not included in <plan>") demotes the route health on the FIRST failure
 *      instead of the old shared 3-streak, and the L1 verdict is what the
 *      chain derivation / fallback eviction read (no parallel structure);
 *   3. taxonomy `retryable:false` kinds (AUTH/OFFLINE/RENAMED/INVALID_CREDENTIAL)
 *      no longer re-enter the fallback round for the SAME (provider, model)
 *      target; retryable kinds (QUOTA/RATE_LIMIT/SERVER…) keep retrying.
 *
 * Compatibility contract (pinned below): with health disabled the legacy path
 * stays byte-for-byte for every COOLDOWN/HEALTH write — the skip is a
 * request-scoped scheduling decision only, and it works identically on both
 * paths. Cross-request memory stays in the cooldown map / L2 registry.
 *
 * Layering mirrors test/fallback-intelligence.test.mjs:
 *  - pure cases run under any Node;
 *  - SmartAdapter cases need the Electron runtime (the real LlmAdapter from
 *    the DSH app.asar) and self-skip under plain Node.
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/error-policy.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { format } from 'node:util'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  CREDENTIAL_KINDS, NON_RETRYABLE_KINDS, FAILURE_TAXONOMY,
} from '../lib/health-taxonomy.js'
import {
  FAILURE_STREAK_THRESHOLDS, OFFLINE_THRESHOLD,
  HEALTH, FAILURE_KIND, registryKey,
  classifyFailure, updateHealth, healthOf, isConclusiveModelGone,
} from '../lib/availability.js'
import { accountIdentityKeys, implicitAccountId } from '../lib/account-pool.js'
import { buildHealthDeps } from '../lib/health-setup.js'
import { SmartAdapter } from '../lib/adapter.js'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))

// `process.versions.electron` is the only reliable signal: ELECTRON_RUN_AS_NODE
// may be exported in a plain Node shell too, so it cannot distinguish.
const hasDshRuntime = !!process.versions.electron
const adapterOnly = hasDshRuntime ? {} : { skip: 'needs Electron runtime (DSH app.asar) to construct SmartAdapter' }

// ===========================================================================
// 0. Taxonomy single-source: no literal table may appear in a consumer
// ===========================================================================

test('CREDENTIAL_KINDS: exactly the account-layer kinds with no model-health signal', () => {
  assert.ok(CREDENTIAL_KINDS.includes('QUOTA'), true)
  assert.ok(CREDENTIAL_KINDS.includes('ACCOUNT_QUOTA'), true)
  assert.ok(CREDENTIAL_KINDS.includes('AUTH'), true)
  assert.ok(CREDENTIAL_KINDS.includes('INVALID_CREDENTIAL'), true)
  assert.ok(CREDENTIAL_KINDS.includes('RATE_LIMIT'), true)
  // SERVER_JITTER is account-layer for cooldown but affects model health, and
  // a 5xx on one model says nothing about the provider's other models.
  assert.equal(CREDENTIAL_KINDS.includes('SERVER_JITTER'), false)
  // Request-shape / model-layer kinds are never credential-scoped.
  for (const kind of ['SESSION_HEADER', 'PARAM_COMPAT', 'RENAMED', 'OFFLINE', 'UNKNOWN']) {
    assert.equal(CREDENTIAL_KINDS.includes(kind), false, kind)
  }
  // Derived, not restated: matches the taxonomy derivation exactly.
  const derived = Object.keys(FAILURE_TAXONOMY).filter(kind =>
    FAILURE_TAXONOMY[kind].layer === 'account' && FAILURE_TAXONOMY[kind].affectsModelHealth === false)
  assert.deepEqual([...CREDENTIAL_KINDS].sort(), derived.sort())
})

test('NON_RETRYABLE_KINDS: retryable:false kinds minus UNKNOWN/VIRTUAL', () => {
  assert.deepEqual([...NON_RETRYABLE_KINDS].sort(),
    ['AUTH', 'INVALID_CREDENTIAL', 'OFFLINE', 'RENAMED'].sort())
  // UNKNOWN lives on layer 'none' (no verdict at all) and VIRTUAL is never an
  // attempt — neither is a "decided target".
  assert.equal(NON_RETRYABLE_KINDS.includes('UNKNOWN'), false)
  assert.equal(NON_RETRYABLE_KINDS.includes('VIRTUAL'), false)
})

test('FAILURE_STREAK_THRESHOLDS: conclusive OFFLINE demotes on 1, others keep 3', () => {
  assert.equal(FAILURE_STREAK_THRESHOLDS.OFFLINE, 3)
  assert.equal(FAILURE_STREAK_THRESHOLDS.OFFLINE_CONCLUSIVE, 1)
  assert.equal(FAILURE_STREAK_THRESHOLDS.SERVER_JITTER, 3)
  assert.equal(OFFLINE_THRESHOLD, 3, 'the canonical export keeps its historical value')
})

test('accountIdentityKeys: provider route key for implicit, id + ref for explicit', () => {
  // Explicit account with a credentialRef: pool id + the key it runs on.
  assert.deepEqual(accountIdentityKeys({ id: 'acctA', provider: 'p1', credentialRef: 'KEY_A' }),
    ['account:acctA', 'credential:p1::KEY_A'])
  // Implicit accounts (no `accounts` config): one key PER PROVIDER ROUTE — this
  // is what makes two models of the same vendor (two implicit accounts) skip
  // together after a credential-level failure.
  assert.deepEqual(accountIdentityKeys({ id: implicitAccountId('p2', 'm'), provider: 'p2', implicit: true }),
    [`account:${implicitAccountId('p2', 'm')}`, 'credential:p2::'])
  // An explicit account WITHOUT a credentialRef gets no provider-wide key:
  // without a declared ref we cannot prove two entries share a key.
  assert.deepEqual(accountIdentityKeys({ id: 'acctC', provider: 'p3', implicit: false }),
    ['account:acctC'])
  assert.deepEqual(accountIdentityKeys(undefined), [])
  assert.deepEqual(accountIdentityKeys({}), [])
})

// ===========================================================================
// 1. Gap 2 (pure): conclusive model-gone evidence demotes on the FIRST failure
// ===========================================================================

const KEY = { provider: 'route-a', modelId: 'model-x' }

/** The real upstream bodies from the 148k ledger, verbatim. */
const GONE = {
  deprecated410: {
    code: 'PI_AI_ERROR',
    message: '410: {"type":"ModelDeprecated","message":"Model hungerg-free has been deprecated."}',
  },
  notInPlan: {
    code: 'INVALID_REQUEST',
    message: '400: {"type":"server_error","message":"Model hy4-flash-free isn\'t included in OpenCode Go."}',
  },
}

test('classifyFailure marks conclusive verdicts and lets text-inferred codes stay streaked', () => {
  // Bare HTTP status: the status line IS the life-cycle fact.
  assert.equal(classifyFailure({ code: '410' }).conclusive, true)
  assert.equal(classifyFailure({ code: '404' }).conclusive, true)
  // Real fingerprint bodies.
  assert.equal(classifyFailure(GONE.deprecated410).conclusive, true)
  assert.equal(classifyFailure(GONE.notInPlan).conclusive, true)
  // A symbolic UNKNOWN_MODEL (inferred from bare text) stays streak-governed.
  const inferred = classifyFailure(
    { code: 'UNKNOWN_MODEL' },
    { currentIdList: ['other-model'], requestedId: 'gone-model' },
  )
  assert.equal(inferred.kind, FAILURE_KIND.OFFLINE)
  assert.equal(inferred.conclusive, false)
  // A remap (RENAMED) is not a dead identity: it is a new name to use.
  const renamed = classifyFailure(
    { code: '410' },
    { currentIdList: ['model-x'], requestedId: 'model-x-free' },
  )
  assert.equal(renamed.kind, FAILURE_KIND.RENAMED)
  assert.equal(renamed.conclusive, false)
  // Non-model-gone kinds never carry the flag.
  for (const failure of [
    { code: 'QUOTA', message: 'insufficient balance' },
    { code: 'AUTH', message: 'unauthorized' },
    { code: 'SERVER', message: '502 bad gateway' },
    { code: 'INVALID_REQUEST', message: 'missing x-opencode-session' },
  ]) {
    assert.equal(classifyFailure(failure).conclusive, undefined, failure.code)
  }
})

test('isConclusiveModelGone: mirrors the classifier, is pure and never throws', () => {
  assert.equal(isConclusiveModelGone({ code: '410' }), true)
  assert.equal(isConclusiveModelGone(GONE.deprecated410), true)
  assert.equal(isConclusiveModelGone(GONE.notInPlan), true)
  assert.equal(isConclusiveModelGone({ code: 'UNKNOWN_MODEL', message: 'not supported' }), false)
  assert.equal(isConclusiveModelGone({ code: 'QUOTA' }), false)
  assert.equal(isConclusiveModelGone({}), false)
  assert.equal(isConclusiveModelGone(null), false)
  assert.equal(isConclusiveModelGone(undefined), false)
  assert.equal(isConclusiveModelGone('junk'), false)
  // digits inside ids/counts are not a 410 status position
  assert.equal(isConclusiveModelGone({ code: 'PI_AI_ERROR', message: 'model-410 returned bad JSON' }), false)
})

test('one conclusive failure drives the route to HEALTH.DEPRECATED immediately', () => {
  for (const failure of [{ code: '410' }, { code: '404' }, GONE.deprecated410, GONE.notInPlan]) {
    const registry = {}
    const record = updateHealth(registry, { ...KEY, failure })
    registry[registryKey(KEY)] = record
    assert.equal(record.health, HEALTH.DEPRECATED, JSON.stringify(failure))
    assert.equal(record.failureKinds[FAILURE_KIND.OFFLINE], 1)
    assert.equal(healthOf(registry, KEY).health, HEALTH.DEPRECATED)
  }
})

test('a text-inferred UNKNOWN_MODEL still needs the full 3-streak (conservative path kept)', () => {
  let registry = {}
  let record
  for (let i = 1; i <= 3; i++) {
    record = updateHealth(registry, {
      ...KEY,
      failure: { code: 'UNKNOWN_MODEL', message: 'unknown model' },
      currentIdList: ['unrelated-model'],
    })
    registry = { [registryKey(KEY)]: record }
    assert.equal(record.health, i >= 3 ? HEALTH.DEPRECATED : HEALTH.UNKNOWN, `streak ${i}`)
  }
})

test('server jitter keeps its own 3-streak: the threshold change is OFFLINE-scoped', () => {
  let registry = {}
  let record
  for (let i = 1; i <= 3; i++) {
    record = updateHealth(registry, { ...KEY, failure: { code: '502', message: '502 Bad Gateway' } })
    registry = { [registryKey(KEY)]: record }
    assert.equal(record.health, i >= 3 ? HEALTH.DEGRADED : HEALTH.UNKNOWN, `streak ${i}`)
  }
})

// ===========================================================================
// 2. Adapter-level: the two dispatch rules and the honest skipped record
// ===========================================================================

/** A minimal fake runtime routed by (provider, model) script. */
function fakeRuntime(scripts) {
  const calls = []
  return {
    calls,
    stream(options) {
      calls.push(`${options.provider}/${options.model}`)
      const chunks = scripts[`${options.provider}/${options.model}`] ?? [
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

function failureChunk(code, message = code) {
  return { type: 'finish', reason: { kind: 'error', failure: { code, message } } }
}

/** A fake meter mirroring the CostMeter row shape the assertions read. */
function fakeMeter() {
  const rows = []
  return {
    rows,
    record: ({ accountId, failureCode, ...row }) => {
      rows.push({ ...row, account_id: accountId, failure_code: failureCode })
    },
    close: async () => {},
  }
}

async function collect(adapter) {
  const chunks = []
  for await (const chunk of adapter.stream({ model: 'auto', sessionId: 's1' })) chunks.push(chunk)
  return chunks
}

const CONFIGURED_CHAIN = { smart: [{ provider: 'cfg-provider', model: 'cfg-model' }] }
const CONFIGURED_HOP = 'cfg-provider/cfg-model'

/**
 * Build one adapter over CONFIGURED_CHAIN + `accounts`. `chain` overrides the
 * smart chain (multi-hop configured requests are the policy's home ground);
 * every route that is not scripted fails UNIQUELY (message includes the
 * provider) so the shared-signature early stop can never mask the policy.
 */
function makeAdapter({ accounts, chains = CONFIGURED_CHAIN, scripts = {}, routes = [], health } = {}) {
  const runtime = fakeRuntime(scripts)
  const meter = fakeMeter()
  const warnings = []
  // Admission contract (2026-12 redesign): the automatic last-resort round
  // plans ONLY hops declared in a configured chain. These cases are about the
  // fallback round, so every fabricated discovered route is declared as a
  // configured backup in a non-active chain while `smart` stays the one the
  // request walks first.
  const configuredChains = {
    ...chains,
    balanced: [
      ...(chains.balanced ?? []),
      ...routes.map(route => ({
        provider: route.provider,
        model: typeof route.models[0] === 'string' ? route.models[0] : route.models[0].id,
      })),
    ],
  }
  const adapter = new SmartAdapter({
    runtime,
    chains: configuredChains,
    accounts,
    meter,
    logger: { warn: (...args) => warnings.push(format(...args)), error: () => {} },
    ...(health === undefined ? {} : { health }),
  })
  adapter.routes = routes
  return { runtime, meter, adapter, warnings }
}

// --- Gap 1: same account, later hops are skipped (with health OFF = legacy) --

test('gap1: a QUOTA on one hop skips the LATER hop served by the SAME credential', adapterOnly, async () => {
  // Two configured hops on the SAME provider (the common implicit-pool case:
  // one api key per route, two models of one vendor = two implicit accounts
  // sharing one credential). A 402 on the first hop must skip the second.
  const chains = {
    smart: [
      { provider: 'p-quota', model: 'm1' },
      { provider: 'p-quota', model: 'm2' },
    ],
  }
  const { runtime, meter, adapter } = makeAdapter({
    chains,
    scripts: {
      'p-quota/m1': [failureChunk('QUOTA', 'insufficient balance')],
      // p-quota/m2 resolves to the SAME implicit credential key: must be
      // skipped, never called.
      'p-quota/m2': [failureChunk('SERVER', 'must never be reached')],
    },
  })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, ['p-quota/m1'],
    'the same-credential hop is skipped inside the request, not really attempted')
  assert.equal(meter.rows.length, 1, 'a skipped hop writes NO ledger row (honest accounting)')
  assert.equal(meter.rows[0].failure_code, 'QUOTA')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'QUOTA', 'the real failure stays the final error')
  // The REAL failure still cools its own account (legacy semantics untouched),
  // but the SKIPPED hop must not have produced any cooldown of its own.
  assert.deepEqual([...adapter.cooldowns.keys()], [implicitAccountId('p-quota', 'm1')],
    'only the really-attempted hop cooled; the skipped hop wrote nothing')
})

test('gap1: a DIFFERENT credential on the same model is still really attempted', adapterOnly, async () => {
  const chains = {
    smart: [
      { provider: 'p-quota', model: 'm1' },
      { provider: 'p-alt', model: 'm1' },
    ],
  }
  const accounts = [
    { id: 'acctA', provider: 'p-quota', credentialRef: 'KEY_A', models: ['m1'] },
    { id: 'acctB', provider: 'p-alt', credentialRef: 'KEY_B', models: ['m1'] },
  ]
  const { runtime, meter, adapter } = makeAdapter({
    accounts,
    chains,
    scripts: {
      'p-quota/m1': [failureChunk('QUOTA', 'insufficient balance')],
      'p-alt/m1': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
    },
  })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, ['p-quota/m1', 'p-alt/m1'],
    'another credential is a different account: no skip')
  assert.deepEqual(meter.rows.map(row => row.account_id), ['acctA', 'acctB'])
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  // The REAL QUOTA failure still wrote its own cooldown (legacy semantics).
  assert.equal(adapter.cooldowns.get('acctA')?.reason, 'QUOTA')
})

test('gap1: health ON — L2 noteFailure cools the account and the skip still fires', adapterOnly, async () => {
  // With health enabled (default-on in production) the L2 registry is the
  // account authority; the request-scoped skip is an additional, identical
  // gate on both paths (compatibility note in the task).
  const chains = {
    smart: [
      { provider: 'p-quota', model: 'm1' },
      { provider: 'p-quota', model: 'm2' },
    ],
  }
  const { runtime, meter, adapter } = makeAdapter({
    chains,
    scripts: {
      'p-quota/m1': [failureChunk('QUOTA', 'insufficient balance')],
      'p-quota/m2': [failureChunk('SERVER', 'must never be reached')],
    },
    health: buildHealthDeps({}),
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, ['p-quota/m1'], 'the same-credential hop is skipped with health ON too')
  assert.equal(meter.rows.length, 1)
  // L2 received the REAL failure exactly once (implicit account id).
  const acctId = implicitAccountId('p-quota', 'm1')
  const record = adapter.accountHealth.records.get(acctId)
  assert.ok(record, 'the real failure reached L2')
  assert.equal(record.reason, 'QUOTA')
  assert.equal(record.state, 'COOLING')
  // And the skipped hop never produced L2 evidence of its own.
  assert.equal(adapter.accountHealth.records.get(implicitAccountId('p-quota', 'm2')), undefined,
    'a skipped hop writes no account-health record')
})

test('gap1: SERVER_JITTER never arms the same-account skip (model-agnostic jitter)', adapterOnly, async () => {
  const chains = {
    smart: [
      { provider: 'p-jitter', model: 'm1' },
      { provider: 'p-jitter', model: 'm2' },
    ],
  }
  const { runtime, adapter } = makeAdapter({
    chains,
    scripts: {
      'p-jitter/m1': [failureChunk('SERVER', '502 bad gateway')],
      'p-jitter/m2': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
    },
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, ['p-jitter/m1', 'p-jitter/m2'],
    'a 5xx on one model of an account says nothing about its other models')
})

test('gap1: cross-request memory stays in the cooldown map (skip is request-scoped)', adapterOnly, async () => {
  const { runtime, meter, adapter } = makeAdapter({
    scripts: {
      'cfg-provider/cfg-model': [failureChunk('QUOTA', 'insufficient balance')],
    },
  })

  // Request 1: the configured hop fails with QUOTA.
  await collect(adapter)
  assert.equal(runtime.calls.length, 1)
  const acctId = implicitAccountId('cfg-provider', 'cfg-model')
  assert.ok(adapter.cooldowns.get(acctId), 'the REAL failure cooled the account (legacy semantics)')

  // Request 2, AFTER the cooldown expired: the account is legitimately
  // retried — the skip set must never persist across requests.
  adapter.cooldowns.delete(acctId)
  runtime.calls.length = 0
  meter.rows.length = 0
  await collect(adapter)
  assert.deepEqual(runtime.calls, [CONFIGURED_HOP], 'a fresh request re-attempts the account')
})

// --- Gap 3: retryable:false keeps the same target out of the fallback round --

test('gap3: an AUTH failure does not re-enter the fallback round for the same (provider, model)', adapterOnly, async () => {
  const { runtime, meter, adapter, warnings } = makeAdapter({
    scripts: {
      // The configured hop fails AUTH (non-retryable), the discovered route on
      // the SAME provider/model would fail too — must be excluded from the
      // round instead of being re-attempted.
      [CONFIGURED_HOP]: [failureChunk('AUTH', 'unauthorized')],
    },
    routes: [
      // Same pair as the configured hop (a discovered copy of the same route).
      { provider: 'cfg-provider', models: ['cfg-model'] },
      { provider: 'p-good', models: ['m-good'] },
    ],
  })
  // p-good succeeds so the round ends there.
  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-good/m-good'],
    'the decided (provider, model) is not re-planned, other hops stay reachable')
  assert.equal(meter.rows.length, 2)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  // The round is still PLANNED (the legacy log line lists remaining hops), but
  // the decided (provider, model) is not among the dispatched calls.
  assert.ok(warnings.some(w => w.includes('falling back')),
    'the fallback round is planned from the remaining discovered hops')
})

test('gap3: a RENAMED/OFFLINE target is excluded from the fallback round', adapterOnly, async () => {
  const scripts = {
    [CONFIGURED_HOP]: [failureChunk('UNKNOWN_MODEL', 'unknown model xyz')],
  }
  const { runtime, adapter, warnings } = makeAdapter({
    scripts,
    routes: [
      { provider: 'cfg-provider', models: ['cfg-model'] }, // same dead pair
      { provider: 'p-free', models: ['m-free'] },
    ],
  })
  // Health ON so the conclusive verdict reaches L1 (the eviction reads L1).
  const health = buildHealthDeps({})
  adapter.health = health
  adapter.availabilityRegistry = health.availabilityRegistry
  adapter.accountHealth = health.accountHealth
  adapter.healthSingleCooldown = health.healthSingleCooldown === true

  // First request: walks the configured hop (UNKNOWN_MODEL, text-inferred, no
  // id list -> stays UNKNOWN kind, no L1 verdict). The fallback round then
  // tries p-free/m-free, which SUCCEEDS, so the request completes.
  runtime.calls.length = 0
  const chunks = await collect(adapter)
  assert.equal(chunks.at(-1).reason.kind, 'stop', 'the fallback reached the working hop')

  // Second request with the working hop gone: the configured hop fails again
  // and the fallback now only holds the dead pair — it must be excluded by the
  // non-retryable-target rule (and L1 has no DEPRECATED verdict for the
  // text-inferred code), so the round is empty and the legacy final error is
  // kept instead of re-attempting the decided target.
  adapter.routes = [{ provider: 'cfg-provider', models: ['cfg-model'] }]
  runtime.calls.length = 0
  const chunks2 = await collect(adapter)
  assert.deepEqual(runtime.calls, [CONFIGURED_HOP],
    'the decided target is never re-attempted in the fallback round')
  assert.equal(chunks2.at(-1).reason.kind, 'error')
})

test('gap3: retryable kinds (QUOTA/RATE_LIMIT) keep re-entering the fallback round', adapterOnly, async () => {
  for (const code of ['QUOTA', 'RATE_LIMIT']) {
    const { runtime, adapter } = makeAdapter({
      scripts: {
        [CONFIGURED_HOP]: [failureChunk(code, `${code} limit hit`)],
        'p-fb/m-fb': [failureChunk('SERVER', 'unique fallback jitter')],
      },
      routes: [{ provider: 'p-fb', models: ['m-fb'] }],
    })

    await collect(adapter)

    assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-fb/m-fb'],
      `${code} is retryable: the fallback round still reaches other hops`)
  }
})

test('gap3: an AUTH failure never abandons the round — other hops stay reachable', adapterOnly, async () => {
  // hop 1 (same provider, different model) skips via the AUTH credential rule;
  // hop 2 is a DIFFERENT provider and must still be really attempted.
  const chains = {
    smart: [
      { provider: 'p-auth', model: 'm1' },
      { provider: 'p-auth', model: 'm2' },
      { provider: 'p-other', model: 'm3' },
    ],
  }
  const { runtime, adapter } = makeAdapter({
    chains,
    scripts: {
      'p-auth/m1': [failureChunk('AUTH', 'unauthorized')],
      'p-auth/m2': [failureChunk('SERVER', 'must never be reached (same credential)')],
      'p-other/m3': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
    },
  })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, ['p-auth/m1', 'p-other/m3'],
    'the skip covers only the failed credential; the round itself never gives up')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

// --- Gap 2 at the adapter: a conclusive 410 reaches the pool eviction --------

test('gap2: a conclusive 410 on the single configured hop replaces the chain immediately', adapterOnly, async () => {
  // One configured hop whose L1 verdict is DEPRECATED with 0 successes: the
  // derived chain replaces it without waiting for the ledger's fail>=3 counter.
  const { runtime, adapter } = makeAdapter({
    scripts: {
      'p-dead/m-dead': [failureChunk('410', 'Gone')],
      'p-live/m-live': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
    },
    routes: [{ provider: 'p-live', models: ['m-live'] }],
    health: buildHealthDeps({}),
  })
  // Seed the L1 registry exactly as updateHealth would after ONE conclusive
  // failure (this is the object the eviction reads — no parallel structure).
  const deadRecord = updateHealth(adapter.availabilityRegistry, {
    provider: 'p-dead', modelId: 'm-dead', failure: { code: '410' },
  })
  adapter.availabilityRegistry[registryKey({ provider: 'p-dead', modelId: 'm-dead' })] = deadRecord
  assert.equal(deadRecord.health, HEALTH.DEPRECATED, 'one conclusive failure demotes L1')
  assert.equal(runtime.calls.length, 0, 'nothing dispatched yet')

  const chains = { smart: [{ provider: 'p-dead', model: 'm-dead' }] }
  adapter.chains = chains
  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, ['p-live/m-live'],
    'the conclusively dead single hop is replaced by the derived chain at once')
  assert.equal(chunks.at(-1).reason.kind, 'stop')
})

test('gap2: a conclusive 410 route is evicted from the fallback round on ONE strike', adapterOnly, async () => {
  const { runtime, adapter } = makeAdapter({
    scripts: {
      [CONFIGURED_HOP]: [failureChunk('SERVER', 'configured down uniquely')],
      'p-dead/m-dead': [failureChunk('410', 'Gone')],
      'p-live/m-live': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
    },
    routes: [
      { provider: 'p-dead', models: ['m-dead'] },
      { provider: 'p-live', models: ['m-live'] },
    ],
    health: buildHealthDeps({}),
  })
  // A PRIOR request already produced one conclusive 410 on p-dead (via L1).
  const deadRecord = updateHealth(adapter.availabilityRegistry, {
    provider: 'p-dead', modelId: 'm-dead', failure: { code: '410' },
  })
  adapter.availabilityRegistry[registryKey({ provider: 'p-dead', modelId: 'm-dead' })] = deadRecord

  await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-live/m-live'],
    'the 410 route is never dispatched in the fallback round (1 conclusive strike)')
})

test('gap2: health OFF keeps the legacy path — no conclusive eviction without L1', adapterOnly, async () => {
  const { runtime, adapter } = makeAdapter({
    scripts: {
      [CONFIGURED_HOP]: [failureChunk('SERVER', 'configured down uniquely')],
      'p-live/m-live': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
    },
    routes: [{ provider: 'p-live', models: ['m-live'] }],
  // health OFF: #isConclusivelyDeadHop must be a no-op (no registry).
  })
  // Even if a stale DEPRECATED record existed in the ranking evidence shape,
  // without health there is no L1 registry and no demotion anywhere.
  await collect(adapter)
  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-live/m-live'],
    'health off = the legacy fallback ordering, untouched')
})

// ===========================================================================
// 3. Compatibility: health off = legacy byte-for-byte on the WRITE paths
// ===========================================================================

test('compat: the skip gate is not part of the cooldown/health write path (source-level pin)', () => {
  const src = readFileSync(join(PKG, 'lib', 'adapter.js'), 'utf8')
  // The dispatch gate must hand back a reserved HALF_OPEN permit for a skipped
  // hop and record the skip — never write cooldowns or call the health layers.
  const gate = src.slice(src.indexOf('const skipVerdict = requestSkipVerdict'),
    src.indexOf('attemptIndex += 1', src.indexOf('const skipVerdict')))
  assert.ok(gate.includes('this.#releaseReservedPermit(account, halfOpenReserved)'),
    'a skipped hop returns the half-open permit it reserved')
  assert.ok(gate.includes('skippedHops.push'), 'skips are recorded, not silently dropped')
  assert.ok(!gate.includes('#noteAttemptOutcome') && !gate.includes('#setCooldown')
    && !gate.includes('#armSkipSets'),
    'the gate itself never writes evidence')
  // Arming happens ONLY next to a real outcome write, guarded by
  // `!requestLevelFailure` (a 4-provider storm never widens the skip): the
  // enclosing `if (!requestLevelFailure) {` block must contain the arm.
  const arms = [...src.matchAll(/this\.#armSkipSets\(hop, account, failure/g)]
  assert.equal(arms.length, 2, 'exactly the two real-failure branches arm the skip sets')
  for (const armAt of arms.map(m => m.index)) {
    // Walk back to the innermost enclosing `if (!requestLevelFailure) {` and
    // assert the block is still open (brace balance > 0) at the arm.
    const before = src.slice(0, armAt)
    const guardAt = before.lastIndexOf('if (!requestLevelFailure) {')
    assert.ok(guardAt !== -1, 'every arm sits inside a !requestLevelFailure guard')
    const guardBody = src.slice(guardAt, armAt)
    const open = (guardBody.match(/\{/g) ?? []).length
    const close = (guardBody.match(/\}/g) ?? []).length
    assert.ok(open > close, 'the guard block is still open at the arm')
  }
})

test('compat: pure requestSkipVerdict helpers classify per the taxonomy only', () => {
  const src = readFileSync(join(PKG, 'lib', 'adapter.js'), 'utf8')
  // No literal kind table may be duplicated into the adapter.
  assert.ok(!/['"]SESSION_HEADER['"]\s*:|QUOTA:\s*new Set|CREDENTIAL_KINDS\s*=\s*new Set/.test(src.replace(/const QUOTA_CODES = new Set\(\['QUOTA', 'ACCOUNT_QUOTA'\]\)/, '')),
    'the policy reads the taxonomy import, not a restated table')
  assert.match(src, /import \{ CREDENTIAL_KINDS, NON_RETRYABLE_KINDS(?:, COOLDOWN_MS)? \} from '\.\/health-taxonomy\.js'/)
})

// ===========================================================================
// 4. Fallback-round early-stop is taxonomy-layer gated
// ===========================================================================

test('fallback early stop: QUOTA (account-layer) on 4 distinct providers does NOT stop the round', adapterOnly, async () => {
  // Regression for the original bug: the fallback round counted every
  // provider's QUOTA toward the request-level early-stop threshold, stopping
  // at 4 even when provider 5 (the PI_AI free route) would have succeeded.
  // Only taxonomy layer 'request' kinds (SESSION_HEADER / PARAM_COMPAT)
  // qualify for the early stop — account-layer kinds never do.
  //
  // Use the discovered-routes ordering from fallback-intelligence.test.mjs
  // (5 providers all fallback the same QUOTA code):
  //   configured hop (SERVER) → prov-0 (QUOTA) → prov-1 (QUOTA) → prov-2 (QUOTA)
  //   → prov-3 (QUOTA) → prov-4 (QUOTA) → 全部 5 个都跑，不早停
  const { runtime, adapter, warnings } = makeAdapter({
    scripts: {
      [CONFIGURED_HOP]: [failureChunk('SERVER', 'configured down')],
      'p-quota-0/m-0': [failureChunk('QUOTA', 'insufficient balance')],
      'p-quota-1/m-1': [failureChunk('QUOTA', 'out of credits')],
      'p-quota-2/m-2': [failureChunk('QUOTA', 'no budget')],
      'p-quota-3/m-3': [failureChunk('QUOTA', 'spent all')],
      'p-quota-4/m-4': [failureChunk('QUOTA', 'empty account')],
    },
    routes: [
      { provider: 'p-quota-0', models: ['m-0'] },
      { provider: 'p-quota-1', models: ['m-1'] },
      { provider: 'p-quota-2', models: ['m-2'] },
      { provider: 'p-quota-3', models: ['m-3'] },
      { provider: 'p-quota-4', models: ['m-4'] },
    ],
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 6,
    `configured + 5 fallback providers all run (got ${runtime.calls.length}: ${JSON.stringify(runtime.calls)})`)
  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'p-quota-0/m-0', 'p-quota-1/m-1', 'p-quota-2/m-2', 'p-quota-3/m-3', 'p-quota-4/m-4',
  ], 'every provider runs — account-layer QUOTA failures do not qualify for request-level early stop')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'QUOTA')
  assert.ok(!warnings.some(w => w.includes('fallback stopped early')),
    'no request-level early-stop warning for account-layer QUOTA')
})

test('fallback early stop: PARAM_COMPAT (request-layer) on 4 distinct providers DOES stop the round', adapterOnly, async () => {
  // PARAM_COMPAT (taxonomy layer 'request') is the one kind that legitimately
  // triggers the early stop: the REQUEST SHAPE itself cannot be fixed by
  // switching providers.
  const compatMsg = 'unsupported parameter: max_completion_tokens required'
  const { runtime, adapter, warnings } = makeAdapter({
    scripts: {
      [CONFIGURED_HOP]: [failureChunk('SERVER', 'configured down')],
      'p-compat-0/m-0': [failureChunk('422', compatMsg)],
      'p-compat-1/m-1': [failureChunk('422', compatMsg)],
      'p-compat-2/m-2': [failureChunk('422', compatMsg)],
      'p-compat-3/m-3': [failureChunk('422', compatMsg)],
      'p-compat-4/m-4': [{ type: 'text-delta', text: 'ok' }, { type: 'finish', reason: { kind: 'stop' } }],
    },
    routes: [
      { provider: 'p-compat-0', models: ['m-0'] },
      { provider: 'p-compat-1', models: ['m-1'] },
      { provider: 'p-compat-2', models: ['m-2'] },
      { provider: 'p-compat-3', models: ['m-3'] },
      { provider: 'p-compat-4', models: ['m-4'] },
    ],
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 5,
    `configured + 4 compat providers dispatched (got ${runtime.calls.length})`)
  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'p-compat-0/m-0', 'p-compat-1/m-1', 'p-compat-2/m-2', 'p-compat-3/m-3',
  ], 'the 4th PARAM_COMPAT provider triggers the request-level early stop')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.ok(warnings.some(w => w.includes('fallback stopped early')),
    'the request-level early-stop warning is logged')
  assert.ok(!runtime.calls.includes('p-compat-4/m-4'),
    'later providers (even if they would have succeeded) are never dispatched')
})
