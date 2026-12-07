/**
 * task-13 wiring tests: the ledger-derived SPEED helper (observedSpeed) must be
 * connected into the REAL index.js apply() path, mirroring the D1/D2 reliability
 * wiring suite:
 *
 *  1. cold-start ledger speed evidence is injected as ranking.speedEvidence
 *     and actually promotes/demotes an account's speed factor;
 *  2. a volatile ranking edit does NOT erase the injected evidence;
 *  3. an explicit user `speed` map blocks only the speed injection (the user
 *     value stays authoritative — explicit wins);
 *  4. failed ledger rows never enter the injected speed evidence (red line).
 *
 * Like test/d1d2-wiring.test.mjs this imports the real index.js, which loads
 * DSH packages from Electron. It skips under plain Node (--unit subset).
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/efficiency-wiring.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { observedSpeed, scoreAccounts, rankAccountsForHop } from '../lib/ranking.js'

const hasDshRuntime = !!process.versions.electron
const electronOnly = hasDshRuntime ? {} : { skip: 'needs Electron runtime (DSH app.asar) to import index.js' }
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
  const infos = []
  const runtime = {
    registerAdapter(_names, adapter) {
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
    get() { return undefined },
    reflect: { provide() {} },
    logger: {
      info: (...args) => infos.push(args.map(String).join(' ')),
      warn: (...args) => infos.push(args.map(String).join(' ')),
      error() {},
    },
  }

  /**
   * Resolve once this activation's ASYNC ledger read has finished.
   *
   * v2.28.0 moved the cold-start read to `await loadLedgerWindow()` (async fs +
   * incremental snapshot), so counting macrotask ticks is a race against the OS:
   * measured under this runtime, two `setImmediate` ticks reach the assertion
   * ~2ms after apply() while the read needs ~5ms. The old flush-then-assert read
   * the PRE-injection state and saw `reconfigureCalls.length === 0` — the "no
   * evidence -> skip reconfigure" early return had not even been reached yet.
   *
   * Wait on the real completion signal instead of a duration: apply() logs
   * `ledger read …` immediately after that await resolves, and the injection +
   * reconfigure run synchronously in the same continuation. The second loop then
   * drains the concurrent chain-discovery path (microtask-only) until the
   * reconfigure log stops growing. Both loops are bounded, so a regression fails
   * loudly instead of hanging.
   */
  async function settle({ timeoutMs = 10_000 } = {}) {
    const deadline = Date.now() + timeoutMs
    while (!infos.some(line => line.includes('ledger read '))) {
      if (Date.now() > deadline) {
        throw new Error(`ledger read did not settle within ${timeoutMs}ms; last log lines: ${JSON.stringify(infos.slice(-3))}`)
      }
      await new Promise(resolve => setTimeout(resolve, 1))
    }
    let previous = -1
    let stable = 0
    while (stable < 3 && Date.now() <= deadline) {
      await new Promise(resolve => setTimeout(resolve, 1))
      const seen = reconfigureCalls.length
      stable = seen === previous ? stable + 1 : 0
      previous = seen
    }
  }

  return { ctx, reconfigureCalls, emit, infos, settle }
}

/** 20 successes for acc-a (ttft=200, tps=50) + failed rows with absurd values. */
function speedRows() {
  const rows = []
  for (let i = 0; i < 20; i++) {
    rows.push({
      account_id: 'acc-a', failure_code: null,
      ttft_ms: 200, tokens_per_second: 50, duration_ms: 900,
      input_tokens: 10, output_tokens: 100,
    })
  }
  for (let i = 0; i < 5; i++) {
    rows.push({
      account_id: 'acc-a', failure_code: 'ETIMEDOUT',
      ttft_ms: 9999999, tokens_per_second: 999, duration_ms: 9999999,
      input_tokens: 10, output_tokens: 100,
    })
  }
  return rows
}

const EXPECTED = Object.freeze({ ttftMs: 200, tokensPerSecond: 50, samples: 20 })

test('cold-start ledger speed evidence is injected and drives the speed factor', electronOnly, async () => {
  const rows = speedRows()
  const dir = mkdtempSync(join(tmpdir(), 'eff-cold-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const { ctx, reconfigureCalls, settle } = makeHarness()
    apply(ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
    })
    await settle()

    assert.equal(reconfigureCalls.length, 1, 'ledger injection reconfigures exactly once')
    const { ranking } = reconfigureCalls[0]
    assert.deepEqual(ranking?.speedEvidence?.['acc-a'], { ...EXPECTED },
      'ranking must carry the observed ledger speed evidence')

    // acc-a has measured (fast) evidence; acc-b has none but a slow manual tier.
    const a = { id: 'acc-a', provider: 'p', ranking: { tier: 'premium', speedTier: 'slow' } }
    const b = { id: 'acc-b', provider: 'p', ranking: { tier: 'premium', speedTier: 'slow' } }
    const cfg = { ...ranking, strategy: 'speed-first' }
    const entries = scoreAccounts([a, b], 'm', cfg, { usage: {} })
    const speedOf = id => entries.find(entry => entry.account.id === id).factors.speed
    assert.equal(speedOf('acc-a'), 1, 'ledger evidence must promote the measured account to fast')
    assert.equal(speedOf('acc-b'), 0.2, 'the evidence-free account keeps its slow manual tier')
    assert.deepEqual(rankAccountsForHop([a, b], [a, b], 'm', { provider: 'p' }, cfg, { usage: {} })
      .map(account => account.id), ['acc-a', 'acc-b'],
      'the measured-fast account must rank above the evidence-free slow one')

    // Red line: failed rows (ttft 9999999) never entered the evidence.
    assert.equal(observedSpeed(rows)['acc-a'].ttftMs, 200,
      'failed-request ttft must not enter the speed evidence')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('volatile ranking edit preserves the injected speedEvidence', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eff-volatile-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      speedRows().map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const rankingHolder = { value: { strategy: 'balanced' } }
    const config = {
      health: false,
      costDir: dir,
      ranking: { get: () => rankingHolder.value },
    }
    const { ctx, reconfigureCalls, emit, settle } = makeHarness({
      listProviders: () => ['p-alpha', 'p-beta'],
      listModels: provider => provider === 'p-alpha' ? ['a-1'] : ['b-1'],
    })
    apply(ctx, config)
    await settle()

    const before = reconfigureCalls.at(-1)
    assert.deepEqual(before.ranking?.speedEvidence?.['acc-a'], { ...EXPECTED },
      'speed evidence present before the volatile edit')

    rankingHolder.value = { strategy: 'speed-first' }
    emit('loader/volatile-update', ['ranking'])

    const last = reconfigureCalls.at(-1)
    assert.equal(last.ranking.strategy, 'speed-first', 'the new user ranking value must apply')
    assert.deepEqual(last.ranking?.speedEvidence?.['acc-a'], { ...EXPECTED },
      'volatile ranking edit must PRESERVE the injected speedEvidence')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('explicit user speed config blocks only the ledger speed injection', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'eff-explicit-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      speedRows().map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const { ctx, reconfigureCalls, settle } = makeHarness()
    apply(ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
      ranking: { speed: { 'acc-a': { ttftMs: 9000, samples: 3 } } },
    })
    await settle()

    assert.equal(reconfigureCalls.length, 1,
      'an explicit speed config blocks only speed injection, not other signals')
    const { ranking } = reconfigureCalls[0]
    assert.equal(ranking.speedEvidence, undefined,
      'no ledger speedEvidence may be injected over an explicit speed config')
    assert.equal(ranking.speed['acc-a'].ttftMs, 9000,
      'the explicit user speed value must stay authoritative')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
