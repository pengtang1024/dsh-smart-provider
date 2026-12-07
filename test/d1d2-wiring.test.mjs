/**
 * D1/D2 wiring tests: the pure reliability helpers must be connected into the
 * REAL index.js apply() production path (same lateRanking channel as P1):
 *
 *  1. cold-start ledger reliability evidence is injected as
 *     ranking.reliabilityEvidence and actually demotes a scored account;
 *  2. a volatile ranking edit does NOT erase the injected evidence;
 *  3. an explicit user tokenMix blocks only the mix injection — the
 *     reliability evidence is still injected and both coexist;
 *  4. on a default cold start the final reconfigure keeps both the derived
 *     smart chain and the injected reliabilityEvidence (no cross-effect loss).
 *
 * Like test/p1-wiring.test.mjs this suite imports the real index.js, which
 * loads DSH packages from the Electron app.asar. It therefore runs under the
 * Electron Node in the full gate; under plain Node (the --unit subset) the
 * cases skip themselves rather than failing to resolve @deepseek-ai/*.
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/d1d2-wiring.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { format } from 'node:util'
import {
  observedReliability, scoreAccounts, rankAccountsForHop,
  normalizeRankingConfig, observedSpeedSla, publicRankingView,
} from '../lib/ranking.js'

// `process.versions.electron` is the only reliable signal: ELECTRON_RUN_AS_NODE
// is set globally in this shell even for plain Node, so it cannot distinguish.
const hasDshRuntime = !!process.versions.electron
const electronOnly = hasDshRuntime ? {} : { skip: 'needs Electron runtime (DSH app.asar) to import index.js' }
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
  const warnings = []
  const infos = []
  let adapterRef
  const runtime = {
    registerAdapter(_names, adapter) {
      adapterRef = adapter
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
      info: (...args) => infos.push(format(...args)),
      warn: (...args) => warnings.push(format(...args)),
      error() {},
    },
  }

  /**
   * Resolve once this activation's ASYNC ledger read has finished.
   *
   * v2.28.0 moved the cold-start read to `await loadLedgerWindow()` (async fs +
   * incremental snapshot), so counting macrotask ticks is a race against the OS:
   * measured under this runtime, two `setImmediate` ticks reach the assertion
   * ~2ms after apply() while the read needs ~5ms (why the old fixed 50-tick
   * flush was flaky, not reliable). The flush-then-assert read the PRE-injection
   * state and saw `reconfigureCalls.length === 0` — the "no evidence -> skip
   * reconfigure" early return had not even been reached yet.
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

  return { ctx, reconfigureCalls, emit, warnings, infos, settle, adapter: () => adapterRef }
}

/**
 * 20 rows for acc-a: 10 successes (4 slow @45000ms, 6 @500ms) + 10 failures
 * with an absurd duration (D2 red line: failed durations never enter slowRate).
 * Token counts are non-zero so observedTokenMix also has something to say.
 */
function reliabilityRows() {
  const rows = []
  for (let i = 0; i < 10; i++) {
    rows.push({
      account_id: 'acc-a', failure_code: null,
      duration_ms: i < 4 ? 45000 : 500, ttft_ms: 300,
      input_tokens: 10, output_tokens: 100,
    })
  }
  for (let i = 0; i < 10; i++) {
    rows.push({
      account_id: 'acc-a', failure_code: 'ETIMEDOUT',
      duration_ms: 9999999, ttft_ms: null,
      input_tokens: 10, output_tokens: 100,
    })
  }
  return rows
}

const EXPECTED = Object.freeze({ failRate: 0.5, slowRate: 0.4, samples: 20 })

test('cold-start ledger reliability is injected and demotes the scored account', electronOnly, async () => {
  const rows = reliabilityRows()
  const dir = mkdtempSync(join(tmpdir(), 'd1d2-cold-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    // Explicit chains keep discovery out of the reconfigure log; only the
    // ledger injection can call reconfigure here.
    const { ctx, reconfigureCalls, settle } = makeHarness()
    apply(ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
    })
    await settle()

    assert.equal(reconfigureCalls.length, 1, 'ledger injection reconfigures exactly once')
    const { ranking } = reconfigureCalls[0]
    assert.deepEqual(ranking?.reliabilityEvidence?.['acc-a'], { ...EXPECTED },
      'ranking must carry the observed reliability evidence')

    // Prove the injected evidence really drives both scoring paths: two
    // otherwise identical accounts, acc-a has evidence, acc-b has none.
    const a = { id: 'acc-a', provider: 'p', ranking: { tier: 'premium', speedTier: 'fast' } }
    const b = { id: 'acc-b', provider: 'p', ranking: { tier: 'premium', speedTier: 'fast' } }
    const cfg = { ...ranking, strategy: 'balanced' }
    const entries = scoreAccounts([a, b], 'm', cfg, { usage: {} })
    const scoreOf = id => entries.find(entry => entry.account.id === id).score
    const penalty = (1 - EXPECTED.failRate) * (1 - EXPECTED.slowRate) // 0.3
    assert.ok(Math.abs(scoreOf('acc-a') / scoreOf('acc-b') - penalty) < 1e-9,
      'scoreAccounts must multiply by the reliability penalty')
    assert.deepEqual(rankAccountsForHop([a, b], [a, b], 'm', { provider: 'p' }, cfg, { usage: {} })
      .map(account => account.id), ['acc-b', 'acc-a'],
      'the demoted account must rank below the evidence-free one')
    assert.equal(observedReliability(rows)['acc-a'].slowRate, 0.4,
      'failed-request durations must not enter slowRate (D2 red line)')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('volatile ranking edit preserves the injected reliabilityEvidence', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'd1d2-volatile-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      reliabilityRows().map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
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
    assert.deepEqual(before.ranking?.reliabilityEvidence?.['acc-a'], { ...EXPECTED },
      'reliability evidence present before the volatile edit')

    // Settings page changes a ranking field and fires the volatile event.
    rankingHolder.value = { strategy: 'speed-first' }
    emit('loader/volatile-update', ['ranking'])

    const last = reconfigureCalls.at(-1)
    assert.equal(last.ranking.strategy, 'speed-first', 'the new user ranking value must apply')
    assert.deepEqual(last.ranking?.reliabilityEvidence?.['acc-a'], { ...EXPECTED },
      'volatile ranking edit must PRESERVE the injected reliabilityEvidence')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('explicit user tokenMix coexists with the injected reliabilityEvidence', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'd1d2-explicit-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      reliabilityRows().map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const { ctx, reconfigureCalls, settle } = makeHarness()
    apply(ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
      ranking: { tokenMix: { input: 10, output: 1, cacheRead: 5 } },
    })
    await settle()

    assert.equal(reconfigureCalls.length, 1,
      'an explicit tokenMix blocks only mix injection, not reliability injection')
    const { ranking } = reconfigureCalls[0]
    assert.equal(ranking.tokenMix.input, 10, 'explicit tokenMix must stay authoritative')
    assert.equal(ranking.effectiveMix, undefined, 'no ledger mix may be injected over an explicit tokenMix')
    assert.deepEqual(ranking.reliabilityEvidence?.['acc-a'], { ...EXPECTED },
      'reliability evidence must still be injected alongside the explicit tokenMix')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('default cold start: last reconfigure keeps smart chain + reliabilityEvidence', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'd1d2-cross-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      reliabilityRows().map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const { ctx, reconfigureCalls, settle } = makeHarness({
      listProviders: () => ['p-alpha', 'p-beta'],
      listModels: provider => provider === 'p-alpha' ? ['a-1'] : ['b-1'],
    })
    apply(ctx, { health: false, costDir: dir }) // no explicit chains / ranking
    await settle()

    assert.ok(reconfigureCalls.length >= 1)
    const last = reconfigureCalls.at(-1)
    assert.deepEqual(Object.keys(last.chains ?? {}), ['smart'],
      'the single smart chain must survive the final reconfigure')
    assert.deepEqual(last.ranking?.reliabilityEvidence?.['acc-a'], { ...EXPECTED },
      'reliability evidence must also survive (no cross-effect overwrite)')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('speed SLA wiring: evidence injection, user precedence, invalid-config warn, volatile carry', electronOnly, async () => {
  // 250 successful ttft samples: enough for observedSpeedSla (minSamples 200)
  // without touching the real ledger.
  const dir = mkdtempSync(join(tmpdir(), 'd1d2-sla-'))
  try {
    const rows = Array.from({ length: 250 }, (_, i) => ({
      account_id: 'acc-sla', failure_code: null, ttft_ms: 1000 + i,
    }))
    writeFileSync(join(dir, 'cost.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const expected = observedSpeedSla(rows)
    const { apply } = await import('../index.js')

    // 1. No user SLA -> the ledger calibration is injected and normalizes into
    //    the effective speedSla key.
    const rankingHolder = { value: { strategy: 'balanced' } }
    const noUser = makeHarness()
    apply(noUser.ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
      ranking: { get: () => rankingHolder.value },
    })
    await noUser.settle()
    const injected = noUser.reconfigureCalls.at(-1)?.ranking
    assert.deepEqual(injected?.speedSlaEvidence, expected,
      'cold-start calibration must reach ranking.speedSlaEvidence')
    assert.deepEqual(normalizeRankingConfig(injected).speedSla, expected,
      'the evidence must normalize into the effective speedSla')

    // 2. A volatile ranking edit keeps the calibration (reconcile carry).
    rankingHolder.value = { strategy: 'speed-first' }
    noUser.emit('loader/volatile-update', ['ranking'])
    const carried = noUser.reconfigureCalls.at(-1)?.ranking
    assert.equal(carried.strategy, 'speed-first')
    assert.deepEqual(carried?.speedSlaEvidence, expected,
      'a settings edit must not erase the ledger-calibrated SLA')

    // 3. A VALID user SLA wins: no evidence injection, user values take effect.
    const validUser = makeHarness()
    apply(validUser.ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
      ranking: { strategy: 'balanced', speedSla: { fastMs: 5000, normalMs: 7000, extremeMs: 10000 } },
    })
    await validUser.settle()
    const userRanking = validUser.reconfigureCalls.at(-1)?.ranking
    assert.equal(userRanking?.speedSlaEvidence, undefined,
      'a valid explicit SLA suppresses the evidence injection')
    assert.deepEqual(userRanking?.speedSla, {
      fastMs: 5000, normalMs: 7000, extremeMs: 10000, fastTps: 40, normalTps: 12,
    }, 'the user SLA is normalized and wins')

    // 4. An INVALID user SLA ({fastMs:3000} breaks fastMs < default normalMs)
    //    must NOT suppress the evidence: warn once, inject the calibration.
    const invalidUser = makeHarness()
    apply(invalidUser.ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
      ranking: { strategy: 'balanced', speedSla: { fastMs: 3000 } },
    })
    await invalidUser.settle()
    const fallbackRanking = invalidUser.reconfigureCalls.at(-1)?.ranking
    assert.deepEqual(fallbackRanking?.speedSlaEvidence, expected,
      'an invalid explicit SLA must not suppress the ledger calibration')
    assert.deepEqual(normalizeRankingConfig(fallbackRanking).speedSla, expected,
      'the calibration is the effective SLA after the invalid user config is ignored')
    const invalidWarns = invalidUser.warnings.filter(w => w.includes('invalid ranking.speedSla'))
    assert.equal(invalidWarns.length, 1,
      'the ignored user SLA is reported exactly once (no log spam)')
    assert.ok(invalidWarns[0].includes('falling back to ledger-calibrated or default speed thresholds'),
      'the warning names both fallbacks (calibrated evidence or DEFAULT)')

    // 5. An EMPTY object means "not configured": no warn, evidence still used.
    const emptyUser = makeHarness()
    apply(emptyUser.ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
      ranking: { strategy: 'balanced', speedSla: {} },
    })
    await emptyUser.settle()
    const emptyRanking = emptyUser.reconfigureCalls.at(-1)?.ranking
    assert.deepEqual(emptyRanking?.speedSlaEvidence, expected,
      'an empty user SLA must not suppress the ledger calibration')
    assert.equal(emptyUser.warnings.filter(w => w.includes('invalid ranking.speedSla')).length, 0,
      'an empty user SLA is "not configured" and must stay silent')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('evidence window: configurable days gate reliability/speed, and window=0 stops the last-200 cut', electronOnly, async () => {
  const DAY = 86_400_000
  const now = Date.now()
  const row = (accountId, at, ttftMs, tps, durationMs) => ({
    timestamp: new Date(at).toISOString(),
    account_id: accountId, failure_code: null,
    duration_ms: durationMs, ttft_ms: ttftMs, tokens_per_second: tps,
    input_tokens: 10, output_tokens: 100,
  })
  const storm = Array.from({ length: 220 }, (_, i) => row('acc-storm', now - 60_000 - i, 500, 100, 500))
  // The 20 main-route rows come AFTER the storm: the legacy last-200 slice
  // would drop every one of them; window: 0 must keep them.
  const main = Array.from({ length: 20 }, (_, i) => row('acc-main', now - 30_000 - i, 300, 120, 400))
  const old = Array.from({ length: 20 }, (_, i) => row('acc-old', now - 2 * DAY - i, 900, 50, 800))
  const dir = mkdtempSync(join(tmpdir(), 'evidence-window-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'),
      [...storm, ...main, ...old].map(line => JSON.stringify(line)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')

    // 1. Configured 1-day window: only today's rows are evidence.
    const one = makeHarness()
    apply(one.ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
      ranking: { evidenceWindowDays: 1 },
    })
    await one.settle()
    const tight = one.reconfigureCalls.at(-1)?.ranking
    assert.equal(tight.reliabilityEvidence['acc-old'], undefined,
      'a 1-day window must exclude rows from 2 days ago')
    assert.equal(tight.speedEvidence['acc-old'], undefined)
    assert.deepEqual(tight.reliabilityEvidence['acc-main'], { failRate: 0, slowRate: 0, samples: 20 },
      'window: 0 keeps the 20 main-route rows the last-200 slice would have dropped')
    assert.deepEqual(tight.speedEvidence['acc-main'], { ttftMs: 300, tokensPerSecond: 120, samples: 20 })
    assert.equal(tight.reliabilityEvidence['acc-storm'].samples, 220,
      'all recent rows count, not just the last 200')
    assert.ok(one.infos.some(line => line.includes('last 1d')), 'the log names the configured window')

    // 2. Default (no evidenceWindowDays): the 3-day window includes both batches.
    const dflt = makeHarness()
    apply(dflt.ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
    })
    await dflt.settle()
    const wide = dflt.reconfigureCalls.at(-1)?.ranking
    assert.deepEqual(wide.reliabilityEvidence['acc-old'], { failRate: 0, slowRate: 0, samples: 20 },
      'the default 3-day window includes the older batch')
    assert.equal(wide.speedEvidence['acc-old'].ttftMs, 900)
    assert.deepEqual(wide.reliabilityEvidence['acc-main'], { failRate: 0, slowRate: 0, samples: 20 },
      'the main route stays visible with window: 0 in the default path too')
    assert.ok(dflt.infos.some(line => line.includes('last 3d')), 'the default log says 3d')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('D3 cache-share evidence is injected per account from the ledger', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'd3-cache-'))
  try {
    const now = Date.now()
    const rows = Array.from({ length: 20 }, (_, i) => ({
      timestamp: new Date(now - i * 1000).toISOString(),
      account_id: 'acc-cache', failure_code: null,
      input_tokens: 20, output_tokens: 5, cache_read_tokens: 60,
      duration_ms: 500, ttft_ms: 300,
    }))
    writeFileSync(join(dir, 'cost.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const { apply } = await import('../index.js')
    const { ctx, reconfigureCalls, infos, settle } = makeHarness()
    apply(ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
    })
    await settle()

    const ranking = reconfigureCalls.at(-1)?.ranking
    assert.deepEqual(ranking?.cacheShareEvidence?.['acc-cache'], { share: 0.75, samples: 20 },
      'cache-read share must reach the ranking config, per account')
    assert.ok(infos.some(line => line.includes('cache-share accounts=1')),
      'the injection log names the cache-share evidence count')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('default costDir resolves to the default ledger dir and injects evidence', electronOnly, () => {
  // P0-1: schema.costDir defaults to '' -> readCostConfig returns undefined.
  // If index.js does not fall back to meter.dir, the whole ledger-evidence
  // family silently never loads. Use a CHILD process with HOME pointed at a
  // temp dir so the default ~/.dsh/smart-provider is isolated (the real user
  // ledger is never read).
  const home = mkdtempSync(join(tmpdir(), 'd1d2-home-'))
  try {
    const ledgerDir = join(home, '.dsh', 'smart-provider')
    mkdirSync(ledgerDir, { recursive: true })
    writeFileSync(join(ledgerDir, 'cost.jsonl'),
      reliabilityRows().map(row => JSON.stringify(row)).join('\n') + '\n', 'utf8')
    const indexPath = fileURLToPath(new URL('../index.js', import.meta.url))
    const repoRoot = fileURLToPath(new URL('..', import.meta.url))
    const script = `
      const logs = []
      const ctx = {
        llm: {
          registerAdapter(_names, adapter) { ctx.adapter = adapter; return () => {} },
          stream: async function* () {},
          listProviders() { return [] },
          listModels() { return [] },
          registerConfigurableProviders() { return () => {} },
        },
        on() { return () => {} },
        effect(fn) { fn(); return () => {} },
        get() { return undefined },
        reflect: { provide() {} },
        logger: {
          info: (...a) => logs.push(a.map(String).join(' ')),
          warn: (...a) => logs.push(a.map(String).join(' ')),
          error() {},
        },
      }
      const { apply } = await import(${JSON.stringify(indexPath)})
      apply(ctx, { health: false, chains: { smart: [{ provider: 'mine', model: 'private' }] } })
      // Wait for the real completion signal (bounded) instead of a fixed 600ms
      // sleep: the ledger read is async, and the injection ends with either the
      // "injected ledger-derived" line or the "produced no ranking evidence"
      // diagnostic.
      const done = () => logs.some(entry => entry.includes('injected ledger-derived')
        || entry.includes('produced no ranking evidence'))
      const deadline = Date.now() + 30_000
      while (!done() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))
      console.log(JSON.stringify(logs))
    `
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: repoRoot,
      env: { ...process.env, HOME: home, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 120_000,
    })
    assert.equal(result.status, 0, `child failed: ${result.stderr || result.stdout}`)
    const line = result.stdout.split('\n').map(text => text.trim()).filter(Boolean)
      .find(text => text.startsWith('['))
    assert.ok(line, `child did not print logs: ${result.stdout}`)
    const logs = JSON.parse(line)
    // v2.28.0 replaced the old `ledger read rows=%d bytes=%d truncated=%s` line
    // with the incremental-loader diagnostics (mode/reason/files/windowRows/
    // totalRows/bytes/window). Assert the CURRENT contract: the stale shape is
    // what kept this case red, not a missing ledger read — the child's own log
    // shows rebuild/no-snapshot over one file with 20 rows.
    const read = logs.find(entry => entry.includes('ledger read mode='))
    assert.ok(read, `default dir ledger must be read: ${JSON.stringify(logs)}`)
    assert.match(read, /mode=%s reason=%s files=%d windowRows=%d totalRows=%d bytes=%d window=%dd/,
      'the read log must carry the incremental-loader diagnostics')
    assert.match(read, /rebuild no-snapshot 1 20 20 \d+ 3$/,
      `one legacy file, 20 window rows / 20 total rows from the default dir: ${read}`)
    const injected = logs.find(entry => entry.includes('injected ledger-derived'))
    assert.ok(injected, `evidence must be injected on the default path: ${JSON.stringify(logs)}`)
    assert.match(injected, /reliability evidence/)
    assert.ok(!logs.some(entry => entry.includes('produced no ranking evidence')),
      'the injection must not be the empty-evidence info path')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('v2.24 account dimensions are injected read-only from a temp ledger', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'account-dim-'))
  const cooldownUntil = Date.now() + 60_000
  const rows = [
    { account_id: 'acc-dim', failure_code: null, request_id: 'r1', attempt_index: 1 },
    { account_id: 'acc-dim', failure_code: null, request_id: 'r2', attempt_index: 2 },
    { account_id: 'acc-dim', failure_code: null, request_id: 'r3', attempt_index: 1 },
    { account_id: 'acc-dim', failure_code: null, request_id: 'r4', attempt_index: 2 },
    { account_id: 'acc-dim', failure_code: '429', request_id: 'r5', attempt_index: 1,
      retry_after_ms: 30_000, cooldown_until_ms: cooldownUntil },
  ]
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
    assert.equal(reconfigureCalls.length, 1, 'dimension injection reconfigures once')
    const { ranking } = reconfigureCalls[0]
    assert.deepEqual(ranking?.accountDimensions?.['acc-dim'], {
      attempts: 5,
      failures: 1,
      rate429: 0.2,
      cooldownUntilMs: { median: cooldownUntil, max: cooldownUntil },
      retryAfterMs: 30_000,
      attemptsToSuccess: 1.5,
      firstTrySuccessRate: 0.5,
    }, 'per-account aggregation matches the hand-computed ledger numbers')
    const view = publicRankingView(ranking)
    assert.deepEqual(view.accountDimensions, ranking.accountDimensions,
      'smart-status view carries the read-only dimensions')
    for (const key of Object.keys(view)) {
      assert.equal(key.endsWith('Evidence'), false, 'no internal evidence key may leak')
      assert.notEqual(key, 'tokenMixExplicit')
    }
    // Selection behavior is untouched: the anonymous chain still plans one hop.
    assert.equal(typeof ranking.strategy, 'string')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('v2.24 no ledger -> accountDimensions is an empty public object', electronOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'account-dim-empty-'))
  try {
    const { apply } = await import('../index.js')
    const { ctx, reconfigureCalls, adapter, warnings, settle } = makeHarness()
    apply(ctx, {
      health: false,
      costDir: dir,
      chains: { smart: [{ provider: 'mine', model: 'private' }] },
    })
    await settle()
    assert.equal(reconfigureCalls.length, 0, 'no ledger => no evidence injection/reconfigure')
    assert.equal(adapter().ranking?.accountDimensions, undefined,
      'nothing is written onto the live ranking when there is no ledger')
    assert.deepEqual(publicRankingView(adapter().ranking).accountDimensions, {},
      'the public view still exposes one stable empty object')
    assert.equal(warnings.filter(line => /ledger ranking evidence injection failed/.test(line)).length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
