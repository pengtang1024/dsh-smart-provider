/**
 * P1 stage-3 wiring tests: the two already-delivered pure helpers must be
 * connected into the REAL index.js apply() production path.
 *
 *  1. discovered chains -> deriveTierChains -> reconfigure({chains}) carries
 *     all four virtual tier keys (balanced/cost/speed/smart);
 *  2. isFree comes from priceForExact's exact price evidence, never from a
 *     model name containing "free" (SPEC C4 regression guard);
 *  3. an explicitly configured `chains` block stays authoritative;
 *  4. the cold-start ledger token mix is injected as ranking.effectiveMix and
 *     actually changes scoreAccounts' cost factor, unless the user configured
 *     an explicit tokenMix.
 *
 * index.js imports DSH packages from the Electron app.asar, so this suite must
 * run under the Electron Node (like test/loading.test.mjs):
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/p1-wiring.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { priceForExact } from '../lib/pricing.js'
import { observedTokenMix, scoreAccounts } from '../lib/ranking.js'
import { noteFailure } from '../lib/account-health.js'

const flush = () => new Promise(resolve => setImmediate(resolve))

/** Minimal cordis-shaped ctx; captures every adapter.reconfigure() argument. */
function makeHarness({ listProviders = () => [], listModels = () => [] } = {}) {
  const handlers = new Map()
  const on = (event, fn) => {
    if (!handlers.has(event)) handlers.set(event, [])
    handlers.get(event).push(fn)
    return () => {}
  }
  const emit = (event, payload) => {
    for (const fn of [...(handlers.get(event) ?? [])]) fn(payload)
  }
  const reconfigureCalls = []
  const adapters = []
  const commands = new Map()
  const runtime = {
    registerAdapter(_names, adapter) {
      adapters.push(adapter)
      const original = adapter.reconfigure.bind(adapter)
      adapter.reconfigure = arg => {
        reconfigureCalls.push(arg)
        return original(arg)
      }
      return () => {}
    },
    stream: async function* () {},
    listProviders,
    listModels,
    registerConfigurableProviders() { return () => {} },
  }
  const ctx = {
    llm: runtime,
    on,
    effect(fn) { fn(); return () => {} },
    get(name) {
      if (name === 'commands') {
        return {
          register: entry => {
            commands.set(entry.name, entry.handler)
            return () => {}
          },
        }
      }
      return undefined
    },
    reflect: { provide() {} },
    logger: { info() {}, warn() {}, error() {} },
  }
  return { ctx, reconfigureCalls, emit, adapters, commands }
}

function ledgerRows(count, input, output) {
  return Array.from({ length: count }, () => ({ input_tokens: input, output_tokens: output }))
}

test('auto-chain discovery reconfigure carries all four derived tier chains', async () => {
  // Hermetic costDir: a default one would read the user's real ~70MB ledger.
  const dir = mkdtempSync(join(tmpdir(), 'p1-hermetic-'))
  try {
  const { apply } = await import('../index.js')
  const { ctx, reconfigureCalls } = makeHarness({
    listProviders: () => ['p-alpha', 'p-beta'],
    listModels: provider => provider === 'p-alpha' ? ['a-1'] : ['b-1'],
  })
  apply(ctx, { health: false, costDir: dir })
  await flush(); await flush()

  assert.ok(reconfigureCalls.length >= 1, 'discovery must reach adapter.reconfigure()')
  const { chains } = reconfigureCalls.at(-1)
  assert.ok(chains, 'reconfigure must receive a chains object')
  assert.deepEqual(Object.keys(chains).sort(), ['balanced', 'cost', 'smart', 'speed'],
    'all four virtual models must get their own derived chain')
  assert.deepEqual(chains.smart, [
    { provider: 'p-alpha', model: 'a-1' },
    { provider: 'p-beta', model: 'b-1' },
  ])
  // Cold start has no measured TTFT, so the speed chain must honestly equal
  // the neutral chain (documented limitation, not a defect).
  assert.deepEqual(chains.speed, chains.smart)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('free chain head needs exact price evidence, not a "free" model name (C4)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p1-hermetic-'))
  try {
  const { apply } = await import('../index.js')
  const { ctx, reconfigureCalls } = makeHarness({
    listProviders: () => ['workbuddy', 'x-opencode-free'],
    listModels: provider => provider === 'workbuddy'
      ? ['hy4flash-free', 'alpha-model']
      : ['hy4-flash-free'],
  })
  apply(ctx, { health: false, costDir: dir })
  await flush(); await flush()

  const { chains } = reconfigureCalls.at(-1)
  assert.equal(chains.cost[0].provider, 'x-opencode-free',
    'only the exact zero-price row may lead the cost chain')
  assert.notEqual(chains.cost[0].model, 'hy4flash-free',
    'a name-only "free" hop must not be promoted to the cost head')

  // Ground the assertion in the real price evidence the wiring must consult.
  const nameOnly = priceForExact('workbuddy', 'hy4flash-free')
  assert.equal(nameOnly.priceTier, 'free', 'the coarse tier hint still says free')
  assert.equal(nameOnly.estimated, true, 'but it is a name-based estimate, not a declaration')
  const measured = priceForExact('x-opencode-free', 'hy4-flash-free')
  assert.equal(measured.estimated, false, 'the exact zero-price row is real evidence')
  assert.equal(measured.priceTier, 'free')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('explicitly configured chains stay authoritative: discovery does not reconfigure', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p1-hermetic-'))
  try {
  const { apply } = await import('../index.js')
  const { ctx, reconfigureCalls } = makeHarness({
    listProviders: () => ['p-alpha'],
    listModels: () => ['a-1'],
  })
  apply(ctx, {
    health: false,
    costDir: dir,
    chains: { smart: [{ provider: 'mine', model: 'private' }] },
  })
  await flush(); await flush()

  assert.equal(reconfigureCalls.length, 0,
    'discovery must skip reconfigure entirely when the user configured chains')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('cold-start ledger mix is injected as effectiveMix and reaches scoreAccounts', async () => {
  const rows = ledgerRows(24, 10, 100)
  const expectedMix = observedTokenMix(rows)
  assert.ok(expectedMix, '24 sampled rows must produce an observed mix')

  const dir = mkdtempSync(join(tmpdir(), 'p1-mix-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    // Explicit chains keep discovery out of the reconfigure log; only the
    // ledger injection can call reconfigure here.
    const { ctx, reconfigureCalls } = makeHarness()
    apply(ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
    })
    await flush(); await flush()

    assert.equal(reconfigureCalls.length, 1, 'ledger injection reconfigures exactly once')
    const { ranking } = reconfigureCalls[0]
    assert.ok(ranking?.effectiveMix, 'ranking must carry the observed token mix')
    assert.equal(ranking.effectiveMix.input, expectedMix.input)
    assert.equal(ranking.effectiveMix.output, expectedMix.output)

    // Prove the injected mix really drives scoreAccounts' cost factor.
    // Account a: cheap input / expensive output. Account b: the reverse.
    // Default mix (input-heavy) favors a; the observed output-heavy mix favors b.
    const a = { id: 'a', provider: 'p', ranking: { priceOverrides: { input: 0, output: 1 } } }
    const b = { id: 'b', provider: 'p', ranking: { priceOverrides: { input: 1, output: 0 } } }
    const costOnly = { strategy: 'custom', weights: { cost: 1, speed: 0, tier: 0, load: 0 } }
    // scoreAccounts returns entries in input order (it maps, not sorts), so
    // compare per-account scores rather than array position.
    const scoreOf = (entries, id) => entries.find(entry => entry.account.id === id).score
    const baseline = scoreAccounts([a, b], 'm', costOnly)
    const injected = scoreAccounts([a, b], 'm', { ...ranking, ...costOnly })
    assert.ok(scoreOf(baseline, 'a') > scoreOf(baseline, 'b'),
      'without injection the default input-heavy mix favors a')
    assert.ok(scoreOf(injected, 'b') > scoreOf(injected, 'a'),
      'the injected output-heavy mix must flip the cost ranking to favor b')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('explicit tokenMix blocks the cold-start ledger injection', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p1-mix-explicit-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      ledgerRows(24, 10, 100).map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const { ctx, reconfigureCalls } = makeHarness()
    apply(ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
      ranking: { tokenMix: { input: 10, output: 1, cacheRead: 5 } },
    })
    await flush(); await flush()

    assert.equal(reconfigureCalls.length, 0,
      'an explicitly configured tokenMix must win over ledger evidence')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('default startup: last reconfigure carries BOTH 4 tier chains and effectiveMix', async () => {
  // Realistic cold start: no explicit chains, no explicit tokenMix, a ledger
  // with >=20 samples, AND live providers for chain discovery. Both effects
  // fire; reconfigure() is a FULL replacement, so the later one must not
  // drop what the earlier one wrote (lead-found cross-effect overwrite bug).
  const dir = mkdtempSync(join(tmpdir(), 'p1-cross-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      ledgerRows(24, 10, 100).map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const { ctx, reconfigureCalls } = makeHarness({
      listProviders: () => ['p-alpha', 'p-beta'],
      listModels: provider => provider === 'p-alpha' ? ['a-1'] : ['b-1'],
    })
    apply(ctx, { health: false, costDir: dir }) // NO chains, NO ranking overrides
    await flush(); await flush(); await flush()

    assert.ok(reconfigureCalls.length >= 1, 'at least one reconfigure must happen')
    const last = reconfigureCalls.at(-1) // final live adapter state
    assert.deepEqual(Object.keys(last.chains ?? {}).sort(),
      ['balanced', 'cost', 'smart', 'speed'],
      'final state must hold the 4 differentiated tier chains')
    assert.ok(last.ranking?.effectiveMix,
      'final state must ALSO hold the ledger-derived effectiveMix (not overwritten)')
    assert.equal(last.ranking.effectiveMix.input, 0.1)
    assert.equal(last.ranking.effectiveMix.output, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('volatile update preserves tierChains + effectiveMix (no explicit config)', async () => {
  // A settings-page volatile edit (e.g. changing strategy/weights/routing)
  // must NOT erase the P1 state. The volatile handler reconfigures from raw
  // config values; without converging on the late state it pushes nextChains=
  // undefined (user never configured chains) and a ranking lacking effectiveMix.
  const dir = mkdtempSync(join(tmpdir(), 'p1-volatile-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      ledgerRows(24, 10, 100).map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    // ranking is a volatile {get()} ref the settings page commits into.
    const rankingHolder = { value: { strategy: 'balanced' } }
    const config = {
      health: false,
      costDir: dir,
      ranking: { get: () => rankingHolder.value },
    }
    const { ctx, reconfigureCalls, emit } = makeHarness({
      listProviders: () => ['p-alpha', 'p-beta'],
      listModels: provider => provider === 'p-alpha' ? ['a-1'] : ['b-1'],
    })
    apply(ctx, config)
    await flush(); await flush(); await flush()

    // Sanity: before the edit, both P1 pieces are present.
    const before = reconfigureCalls.at(-1)
    assert.deepEqual(Object.keys(before.chains ?? {}).sort(),
      ['balanced', 'cost', 'smart', 'speed'], 'tier chains present before edit')
    assert.ok(before.ranking?.effectiveMix, 'effectiveMix present before edit')

    // Settings page changes a ranking field and fires the volatile event.
    rankingHolder.value = { strategy: 'speed-first' }
    emit('loader/volatile-update', ['ranking'])

    const last = reconfigureCalls.at(-1)
    assert.deepEqual(Object.keys(last.chains ?? {}).sort(),
      ['balanced', 'cost', 'smart', 'speed'],
      'volatile ranking edit must NOT drop the derived tier chains')
    assert.ok(last.ranking?.effectiveMix,
      'volatile ranking edit must PRESERVE the injected effectiveMix')
    assert.equal(last.ranking.effectiveMix.input, 0.1)
    assert.equal(last.ranking.strategy, 'speed-first', 'the new user ranking value must still apply')
    // injected mix must remain effective: withRouting materializes a default
    // tokenMix which would suppress it, so it must be stripped at commit time.
    assert.equal(Object.hasOwn(last.ranking, 'tokenMix'), false,
      'default tokenMix must stay stripped so effectiveMix keeps working')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('volatile update: explicit user chains / tokenMix stay authoritative', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'p1-hermetic-'))
  try {
  const { apply } = await import('../index.js')
  // User explicitly configured chains via a volatile ref; a volatile edit must
  // follow the NEW user value, not the derived tier chains.
  const chainsHolder = { value: { smart: [{ provider: 'mine', model: 'private' }] } }
  const rankingHolder = { value: { tokenMix: { input: 3, output: 7 } } }
  const config = {
    health: false,
    costDir: dir,
    chains: { get: () => chainsHolder.value },
    ranking: { get: () => rankingHolder.value },
  }
  const { ctx, reconfigureCalls, emit } = makeHarness({
    listProviders: () => ['p-alpha'],
    listModels: () => ['a-1'],
  })
  apply(ctx, config)
  await flush(); await flush()

  chainsHolder.value = { smart: [{ provider: 'new-mine', model: 'new-private' }] }
  rankingHolder.value = { tokenMix: { input: 9, output: 2 } }
  emit('loader/volatile-update', ['chains', 'ranking'])

  const last = reconfigureCalls.at(-1)
  assert.deepEqual(last.chains.smart, [{ provider: 'new-mine', model: 'new-private' }],
    'explicit chains: volatile edit must follow the new user value')
  assert.deepEqual(Object.keys(last.chains).sort(), ['smart'],
    'explicit chains must NOT be augmented with derived tier keys')
  assert.equal(last.ranking.tokenMix.input, 9,
    'explicit tokenMix: volatile edit must follow the new user tokenMix')
  assert.equal(last.ranking.effectiveMix, undefined,
    'explicit tokenMix must NOT carry an injected effectiveMix')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('volatile accounts edit survives a later chain discovery (single late state)', async () => {
  // The settings page can edit accounts via a volatile ref. A later registry
  // refresh (llm/models-updated -> refreshDiscoveredChains -> commitLateState)
  // must NOT revert accounts to the startup snapshot. All P1 pieces must
  // survive together: the 4 tier chains and the ledger-injected effectiveMix.
  const dir = mkdtempSync(join(tmpdir(), 'p1-accounts-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      ledgerRows(24, 10, 100).map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const startupAccounts = [{ provider: 'p-alpha', model: 'a-1' }]
    const userAccounts = [{ provider: 'p-beta', model: 'b-1' }]
    const accountsHolder = { value: startupAccounts }
    const config = {
      health: false,
      costDir: dir,
      accounts: { get: () => accountsHolder.value },
    }
    const { ctx, reconfigureCalls, emit } = makeHarness({
      listProviders: () => ['p-alpha', 'p-beta'],
      listModels: provider => provider === 'p-alpha' ? ['a-1'] : ['b-1'],
    })
    apply(ctx, config)
    await flush(); await flush(); await flush()

    // Sanity: startup state holds the startup accounts + all P1 pieces.
    const before = reconfigureCalls.at(-1)
    assert.deepEqual(before.accounts, startupAccounts, 'startup accounts present before edit')
    assert.deepEqual(Object.keys(before.chains ?? {}).sort(),
      ['balanced', 'cost', 'smart', 'speed'], 'tier chains present before edit')
    assert.ok(before.ranking?.effectiveMix, 'effectiveMix present before edit')

    // 1) settings page changes accounts, fires the volatile event.
    accountsHolder.value = userAccounts
    emit('loader/volatile-update', ['accounts'])
    assert.deepEqual(reconfigureCalls.at(-1).accounts, userAccounts,
      'volatile accounts edit must reach the adapter')

    // 2) a later registry refresh re-runs chain discovery (async).
    emit('llm/models-updated')
    await flush(); await flush()

    const last = reconfigureCalls.at(-1)
    assert.deepEqual(last.accounts, userAccounts,
      'chain discovery must NOT revert accounts to the startup snapshot')
    assert.deepEqual(Object.keys(last.chains ?? {}).sort(),
      ['balanced', 'cost', 'smart', 'speed'],
      'the 4 tier chains must still be present after discovery')
    assert.ok(last.ranking?.effectiveMix,
      'the ledger-injected effectiveMix must still be present after discovery')
    assert.equal(last.ranking.effectiveMix.input, 0.1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('smart-health reads the authoritative health layer when singleCooldown is on', async () => {
  // E2A: with healthSingleCooldown the legacy adapter.cooldowns Map is never
  // written. The commands must report the L2 account-health state, otherwise
  // they contradict the settings page (health-snapshot).
  const dir = mkdtempSync(join(tmpdir(), 'p1-health-'))
  try {
    const { apply } = await import('../index.js')
    const { ctx, adapters, commands } = makeHarness()
    apply(ctx, {
      health: { healthSingleCooldown: true },
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
    })
    await flush()

    const adapter = adapters.at(-1)
    assert.ok(adapter?.accountHealth, 'the health layer must be constructed')
    const accountId = [...adapter.accountPool.byId.keys()][0]
    assert.ok(accountId, 'the configured chain yields one implicit account')

    noteFailure(adapter.accountHealth, accountId, { kind: 'QUOTA' }, Date.now())
    assert.equal(adapter.cooldowns.size, 0,
      'the legacy cooldown Map stays empty on the singleCooldown branch')

    const health = JSON.parse(commands.get('smart-health')().text)
    const row = health.accounts.find(account => account.id === accountId)
    assert.ok(row, 'smart-health must report the account')
    assert.equal(row.healthy, false, 'L2 COOLING must surface as unhealthy')
    assert.equal(row.state, 'COOLING')
    assert.ok(row.coolRemainingMs > 0, 'the remaining cooldown comes from the L2 record')

    const status = JSON.parse(commands.get('smart-status')().text)
    assert.ok(status.cooldowns.some(entry => entry.id === accountId),
      'smart-status must list the L2 cooling account')
    assert.equal(status.health.cooling >= 1, true)
    assert.equal(status.health.enabled, true)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
