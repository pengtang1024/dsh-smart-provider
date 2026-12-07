/**
 * Fallback-round intelligence tests (task-1).
 *
 * Two layers, mirroring test/d1d2-wiring.test.mjs:
 *  - pure ledger/normalization tests, runnable under any Node;
 *  - SmartAdapter behaviour tests, which need the Electron runtime because
 *    SmartAdapter extends the real LlmAdapter loaded from the DSH app.asar.
 *    They self-skip under plain Node instead of failing to resolve
 *    @deepseek-ai/*.
 *
 * Covered contract:
 *  1. a configured fallback budget truncates the discovered round;
 *  2. with no budget the full discovered round is unchanged (6 hops);
 *  3. ledger outcome history orders the round (successes > no history > only
 *     failures), free-first stays the primary key, no evidence = discovery order;
 *  4. the same failure code on 4 distinct providers stops a fallback round;
 *  5. alternating codes never trigger that stop;
 *  6. the configured chain is never subject to the early stop;
 *  7. ABORTED / already-emitted paths are unaffected;
 *  8. normalizeRankingConfig keeps valid outcomeEvidence and drops garbage.
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/fallback-intelligence.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { format } from 'node:util'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { observedOutcomes, normalizeRankingConfig, dropRequestLevelFailures } from '../lib/ranking.js'
import { SmartAdapter, sanitizeFailureMessage } from '../lib/adapter.js'
import { CostMeter, readLedgerRows } from '../lib/cost-meter.js'
import { implicitAccountId } from '../lib/account-pool.js'
import { buildHealthDeps } from '../lib/health-setup.js'

// `process.versions.electron` is the only reliable signal: ELECTRON_RUN_AS_NODE
// may be exported in a plain Node shell too, so it cannot distinguish.
const hasDshRuntime = !!process.versions.electron
const adapterOnly = hasDshRuntime ? {} : { skip: 'needs Electron runtime (DSH app.asar) to construct SmartAdapter' }

/** A minimal fake runtime: stream routes to a per-(provider,model) script. */
function fakeRuntime(scripts) {
  const calls = []
  return {
    calls,
    stream(options) {
      calls.push(`${options.provider}/${options.model}`)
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

/** A fake meter that mirrors CostMeter's accountId -> account_id mapping and
 *  derives the ledger's duration_ms from the attempt's latency timeline, so
 *  budget-truncation tests can assert on the real per-attempt duration. */
function fakeMeter() {
  const rows = []
  return {
    rows,
    record: ({ accountId, failureCode, latency, timeoutTruncated, ...row }) => {
      const startedAt = Number(latency?.startedAt)
      const finishedAt = Number(latency?.finishedAt)
      const durationMs = Number.isFinite(startedAt) && Number.isFinite(finishedAt)
        ? finishedAt - startedAt
        : undefined
      rows.push({
        ...row,
        account_id: accountId,
        failure_code: failureCode,
        ...(durationMs === undefined ? {} : { duration_ms: durationMs }),
        // Mirror CostMeter: the key exists ONLY for budget-truncated rows.
        ...(timeoutTruncated === true ? { timeout_truncated: true } : {}),
        latency,
      })
    },
    close: async () => {},
  }
}

/**
 * Sleep that settles at `ms`, or rejects with the abort reason when the
 * per-attempt AbortSignal fires — mirroring a real host adapter that settles
 * promptly on cancellation. Plain timers only: no mock timers, no dependency.
 */
function delayWithSignal(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('aborted'))
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('aborted'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function failureChunk(code, message = code) {
  return { type: 'finish', reason: { kind: 'error', failure: { code, message } } }
}

async function collect(adapter) {
  const chunks = []
  for await (const chunk of adapter.stream({ model: 'auto', sessionId: 's1' })) chunks.push(chunk)
  return chunks
}

const CONFIGURED_CHAIN = { smart: [{ provider: 'x-opencode-free', model: 'hy4-flash-free' }] }
const CONFIGURED_HOP = 'x-opencode-free/hy4-flash-free'

/**
 * Build one adapter over CONFIGURED_CHAIN with the given discovered routes.
 * Every route that is not overridden fails with `fallbackCodes[i % length]`
 * (and `fallbackMessages[i % length]`, defaulting to the code) so a test can
 * deliberately avoid (or provoke) the repeated-signature early stop.
 * `scriptOverrides` lets a test replace a route's chunk list entirely (e.g. an
 * empty array for the EMPTY_RESPONSE path).
 */
function makeAdapter({ routes, routeCount = 0, prefix = 'prov', modelPrefix = 'model',
  chains = CONFIGURED_CHAIN, configuredCode = 'SERVER', configuredMessage,
  fallbackCodes = ['SERVER'], fallbackMessages, scriptOverrides, config, ranking,
  delayMs = 0, health } = {}) {
  const hops = Array.isArray(routes)
    ? routes
    : Array.from({ length: routeCount }, (_, i) => ({ provider: `${prefix}-${i}`, model: `${modelPrefix}-${i}` }))
  const scripts = { [CONFIGURED_HOP]: [failureChunk(configuredCode, configuredMessage)] }
  const discovered = hops.map((hop, i) => {
    const code = fallbackCodes[i % fallbackCodes.length]
    const message = fallbackMessages === undefined
      ? code
      : fallbackMessages[i % fallbackMessages.length]
    scripts[`${hop.provider}/${hop.model}`] = [failureChunk(code, message)]
    return { provider: hop.provider, models: [hop.model] }
  })
  Object.assign(scripts, scriptOverrides)
  const warnings = []
  const baseRuntime = fakeRuntime(scripts)
  // Wall-clock budget tests need a real (small) delay and a real AbortSignal
  // response: no fake timers, no new dependency. When the adapter truncates an
  // attempt's deadline to the remaining budget, this rejects at that deadline.
  const runtime = delayMs > 0
    ? {
        ...baseRuntime,
        stream(options) {
          const inner = baseRuntime.stream(options)
          return (async function* () {
            await delayWithSignal(delayMs, options.signal)
            for await (const chunk of inner) yield chunk
          })()
        },
      }
    : baseRuntime
  const meter = fakeMeter()
  // Admission contract (2026-12 redesign): the automatic last-resort round may
  // plan ONLY hops declared in the user's `chains` — configured vs discovered is
  // the judge, not free vs paid. These cases exercise the ROUND mechanics
  // (budget, ordering, early stop), so every fabricated discovered route is
  // ALSO declared in a non-active chain: an explicit configured backup, while
  // `model: 'auto'` still walks the `smart` chain first.
  const effectiveChains = {
    ...chains,
    balanced: [...(chains.balanced ?? []), ...hops],
  }
  const adapter = new SmartAdapter({
    runtime,
    chains: effectiveChains,
    meter,
    logger: { warn: (...args) => warnings.push(format(...args)), error: () => {} },
    ...(config === undefined ? {} : { config }),
    ...(ranking === undefined ? {} : { ranking }),
    ...(health === undefined ? {} : { health }),
  })
  adapter.routes = discovered
  return { runtime, meter, adapter, warnings }
}

// ---------------------------------------------------------------------------
// Pure ledger / normalization contract
// ---------------------------------------------------------------------------

test('CostMeter.record shares an explicit requestId and defaults to a fresh UUID', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reqid-meter-'))
  try {
    const meter = new CostMeter({ dir, batchSize: 16 })
    const base = {
      outerModel: 'auto', actualProvider: 'p', actualModel: 'm',
      accountId: 'a', usage: {}, hopIndex: 0,
    }
    meter.record({ ...base, requestId: 'req-1' })
    meter.record({ ...base, requestId: 'req-1' })
    meter.record({ ...base, requestId: '' }) // empty -> fall back to a UUID
    meter.record({ ...base })                 // omitted -> fresh UUID
    await meter.close()
    const rows = (await readLedgerRows(dir)).rows
    assert.equal(rows.length, 4)
    assert.equal(rows[0].request_id, 'req-1')
    assert.equal(rows[1].request_id, 'req-1')
    assert.match(rows[2].request_id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      'an empty requestId falls back to a real UUID')
    assert.notEqual(rows[2].request_id, rows[3].request_id,
      'omitted request ids stay unique (legacy one-row-one-uuid behaviour)')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('one request stamps every attempt row with the same request_id', adapterOnly, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'reqid-e2e-'))
  try {
    const scripts = {
      [CONFIGURED_HOP]: [failureChunk('SERVER')],
      'r1/m1': [failureChunk('RATE_LIMIT')],
      'r2/m2': [failureChunk('TIMEOUT')],
    }
    const meter = new CostMeter({ dir, batchSize: 16 })
    const adapter = new SmartAdapter({
      runtime: fakeRuntime(scripts),
      // r1/m1 + r2/m2 are declared as configured backups: the fallback round
      // only plans hops the user configured (configured vs discovered).
      chains: {
        ...CONFIGURED_CHAIN,
        balanced: [{ provider: 'r1', model: 'm1' }, { provider: 'r2', model: 'm2' }],
      },
      meter,
      logger: { warn() {}, error() {} },
    })
    adapter.routes = [
      { provider: 'r1', models: ['m1'] },
      { provider: 'r2', models: ['m2'] },
    ]
    await collect(adapter)
    await meter.close()
    const rows = (await readLedgerRows(dir)).rows
    assert.equal(rows.length, 3, 'configured hop + 2 fallback hops are metered')
    const ids = new Set(rows.map(row => row.request_id))
    assert.equal(ids.size, 1, 'all attempts of ONE request share one request_id')
    assert.equal(typeof [...ids][0], 'string')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('observedOutcomes aggregates ok/fail per account and honors the window', () => {
  const rows = [
    { account_id: 'a', failure_code: null },
    { account_id: 'a', failure_code: '' },
    { account_id: 'a', failure_code: 'SERVER' },
    { account_id: 'b', failure_code: 'PI_AI_ERROR' },
    { account_id: '' },       // no account id -> not evidence
    null,                     // corrupt row -> not evidence
  ]
  assert.deepEqual(observedOutcomes(rows), {
    a: { ok: 2, fail: 1 },
    b: { ok: 0, fail: 1 },
  }, 'null/empty failure_code is success; any code is a failure')

  // A row our own budget-capped deadline produced is NOT route evidence: it
  // counts as neither success nor failure (the row still exists for cost).
  const truncated = [
    { account_id: 'a', failure_code: null },
    { account_id: 'a', failure_code: 'SERVER' },
    { account_id: 'a', failure_code: 'SERVER', timeout_truncated: true },
    { account_id: 'b', failure_code: 'SERVER', timeout_truncated: false },
  ]
  assert.deepEqual(observedOutcomes(truncated), {
    a: { ok: 1, fail: 1 },
    b: { ok: 0, fail: 1 },
  }, 'timeout_truncated rows are skipped (neither ok nor fail)')

  const windowed = [
    { account_id: 'a', failure_code: null },
    { account_id: 'a', failure_code: null },
    { account_id: 'b', failure_code: 'SERVER' },
  ]
  assert.deepEqual(observedOutcomes(windowed, { window: 1 }), { b: { ok: 0, fail: 1 } },
    'window > 0 keeps only the last N rows')
  assert.deepEqual(observedOutcomes(windowed, { window: 2 }), {
    a: { ok: 1, fail: 0 }, b: { ok: 0, fail: 1 },
  })
  assert.deepEqual(observedOutcomes(windowed, { window: 0 }), {
    a: { ok: 2, fail: 0 }, b: { ok: 0, fail: 1 },
  }, 'window 0 aggregates the whole ledger')

  assert.equal(observedOutcomes(null), null, 'non-array input is invalid')
  assert.equal(observedOutcomes('rows'), null)
  assert.equal(observedOutcomes([]), null, 'no valid rows -> null')
  assert.equal(observedOutcomes([{ account_id: '' }]), null)
  assert.equal(observedOutcomes(windowed, { window: -1 }), null, 'negative window is invalid')
  assert.equal(observedOutcomes(windowed, { window: NaN }), null, 'non-finite window is invalid')
})

test('normalizeRankingConfig preserves valid outcomeEvidence and drops invalid entries', () => {
  const normalized = normalizeRankingConfig({
    enabled: true,
    outcomeEvidence: {
      'hop:p/m': { ok: 5, fail: 2 },
      'hop:q/m': { ok: -1, fail: 2 },      // negative -> dropped
      'hop:r/m': { ok: 1.5, fail: 0 },     // non-integer -> dropped
      'hop:s/m': { ok: 0, fail: 3 },       // valid all-fail
      '__private': { ok: 1, fail: 0 },     // private key -> dropped
      'hop:t/m': { ok: 2 },                // half entry -> dropped
    },
  })
  assert.deepEqual(normalized.outcomeEvidence, {
    'hop:p/m': { ok: 5, fail: 2 },
    'hop:s/m': { ok: 0, fail: 3 },
  })
  // Idempotent: a second normalization keeps the same evidence.
  assert.deepEqual(normalizeRankingConfig(normalized).outcomeEvidence, normalized.outcomeEvidence)

  assert.equal('outcomeEvidence' in normalizeRankingConfig({ enabled: true }), false,
    'absent evidence keeps the key omitted (byte-identical no-evidence path)')
  assert.equal('outcomeEvidence' in normalizeRankingConfig({ enabled: true, outcomeEvidence: 'nope' }), false,
    'malformed evidence is dropped wholesale')
  assert.equal('outcomeEvidence' in normalizeRankingConfig({ enabled: true, outcomeEvidence: {} }), false,
    'empty evidence is dropped')
})

// ---------------------------------------------------------------------------
// Fallback budget
// ---------------------------------------------------------------------------

test('fallback budget truncates the discovered round (32 routes, cap 5)', adapterOnly, async () => {
  const { runtime, meter, adapter, warnings } = makeAdapter({
    routeCount: 32,
    fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT'],
    config: { fallbackMaxAttempts: 5 },
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 6, 'one configured hop + exactly 5 fallback hops')
  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'prov-0/model-0', 'prov-1/model-1', 'prov-2/model-2', 'prov-3/model-3', 'prov-4/model-4',
  ], 'the budget keeps the leading discovered hops and drops the rest')
  assert.equal(meter.rows.length, 6, '1 + 5 metered attempts')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'RATE_LIMIT',
    'the final error is the last attempted hop failure')
  assert.ok(warnings.some(w => w.includes('falling back to 5 of 32 discovered hop(s) (cap 5)')),
    'the observability line reports attempted/total/cap')
})

test('default attempt cap exceeds a 6-hop round, so all six discovered hops are tried', adapterOnly, async () => {
  const { runtime, meter, adapter, warnings } = makeAdapter({
    routeCount: 6,
    fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED', 'PI_AI_ERROR'],
  })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'prov-0/model-0', 'prov-1/model-1', 'prov-2/model-2',
    'prov-3/model-3', 'prov-4/model-4', 'prov-5/model-5',
  ], 'the default attempt cap (32) is above 6, so the whole round is dispatched')
  assert.equal(meter.rows.length, 7)
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'PI_AI_ERROR',
    'the final error is the LAST failure (the whole round is kept)')
  assert.ok(warnings.some(w => w.includes('falling back to 6 of 6 discovered hop(s) (cap 32)')),
    'the observability line names the default cap, not "unlimited"')
  assert.ok(!warnings.some(w => w.includes('fallback budget')),
    'an unconfigured budget keeps the default 60s, which this fast round never reaches')
})

test('reconfigure syncs the budget and invalid values keep the default', adapterOnly, async () => {
  // A settings-page edit (reconfigure) must reach the live adapter.
  const first = makeAdapter({ routeCount: 10, fallbackCodes: ['SERVER', 'RATE_LIMIT'] })
  // The reconfigure payload replaces the chain table, so it must carry the
  // configured backups too — the fallback round plans configured hops only.
  first.adapter.reconfigure({
    chains: {
      ...CONFIGURED_CHAIN,
      balanced: Array.from({ length: 10 }, (_, i) => ({ provider: `prov-${i}`, model: `model-${i}` })),
    },
    config: { fallbackMaxAttempts: 2 },
  })
  const chunks = await collect(first.adapter)
  assert.equal(first.runtime.calls.length, 3, 'reconfigured cap 2 -> configured hop + 2 fallbacks')
  assert.equal(chunks.at(-1).reason.kind, 'error')

  // 0 / negative are config errors, not "disable fallback": keep the default.
  for (const value of [0, -5, NaN]) {
    const { runtime, adapter } = makeAdapter({
      routeCount: 4,
      fallbackCodes: ['SERVER', 'RATE_LIMIT'],
      config: { fallbackMaxAttempts: value },
    })
    await collect(adapter)
    assert.equal(runtime.calls.length, 5, `fallbackMaxAttempts=${String(value)} must use the default cap`)
  }

  // A fractional value floors to a whole attempt count.
  const fractional = makeAdapter({
    routeCount: 10,
    fallbackCodes: ['SERVER', 'RATE_LIMIT'],
    config: { fallbackMaxAttempts: 2.9 },
  })
  await collect(fractional.adapter)
  assert.equal(fractional.runtime.calls.length, 3, 'floor(2.9) = 2 fallback attempts')
})

test('cap ceiling: a 10000 setting is clamped to 500 hops (600 discovered routes)', adapterOnly, async () => {
  const fallbackMessages = Array.from({ length: 600 }, (_, i) => `msg-${i}`)
  const { runtime, meter, adapter, warnings } = makeAdapter({
    routeCount: 600,
    fallbackMessages,
    config: { fallbackMaxAttempts: 10000 },
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 501, 'configured hop + at most 500 fallback hops')
  assert.equal(runtime.calls.at(-1), 'prov-499/model-499', 'the ceiling keeps the leading hops only')
  assert.equal(meter.rows.length, 501)
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.ok(warnings.some(w => w.includes('falling back to 500 of 600 discovered hop(s) (cap 500)')),
    'the warn line names the 500 ceiling')
})

test('default budget: 40 discovered routes without config -> 32 hops', adapterOnly, async () => {
  const fallbackMessages = Array.from({ length: 40 }, (_, i) => `msg-${i}`)
  const { runtime, adapter, warnings } = makeAdapter({ routeCount: 40, fallbackMessages })

  await collect(adapter)

  assert.equal(runtime.calls.length, 33, 'configured hop + the default 32 fallback hops')
  assert.equal(runtime.calls.at(-1), 'prov-31/model-31')
  assert.ok(warnings.some(w => w.includes('falling back to 32 of 40 discovered hop(s) (cap 32)')),
    'the warn line names the default 32')
})

// ---------------------------------------------------------------------------
// Wall-clock budget (fallback round only)
//
// Timing margins: each attempt takes 160ms, the budget is 240ms. The 2nd
// attempt starts at ~160ms (80ms below the budget) and the 3rd would start at
// ~320ms (80ms past it) — 2x the previous 40ms margin on both boundaries — and
// the assertions accept 1..2 fallback attempts so a stalled CI scheduler cannot
// turn the test flaky. No mock timers, no new dependencies.
// ---------------------------------------------------------------------------

const BUDGET_DELAY_MS = 160
const BUDGET_MS = 240

test('wall-clock budget stops the fallback round before the cap is exhausted', adapterOnly, async () => {
  const { runtime, meter, adapter, warnings } = makeAdapter({
    routeCount: 3,
    fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT'],
    delayMs: BUDGET_DELAY_MS,
    config: { fallbackBudgetMs: BUDGET_MS },
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls[0], CONFIGURED_HOP, 'the configured hop runs first, outside the budget')
  const fallbackCalls = runtime.calls.slice(1)
  assert.ok(fallbackCalls.length >= 1 && fallbackCalls.length <= 2,
    'the budget stops the round before the 3rd fallback hop is dispatched')
  assert.ok(fallbackCalls.length < 3, 'the whole 3-hop round was NOT run (budget really fired)')
  assert.equal(meter.rows.length, 1 + fallbackCalls.length, 'configured hop + fallback attempts are metered')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'SERVER',
    'the last attempt was cut at the remaining budget, so its timeout (SERVER) is the final error')
  assert.ok(warnings.some(w => w.includes('fallback budget exhausted') && w.includes(`${BUDGET_MS}ms`)),
    'the warn names the budget that fired')
})

test('remaining budget truncates the last fallback attempt deadline', adapterOnly, async () => {
  // 160ms per attempt, 240ms budget: the 1st fallback hop fails at 160ms; the
  // 2nd is dispatched with only ~80ms left, so ITS deadline fires at ~80ms
  // (not the scripted 160ms) and it is classified as a SERVER timeout.
  const { runtime, meter, adapter, warnings } = makeAdapter({
    routeCount: 3,
    fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT'],
    delayMs: BUDGET_DELAY_MS,
    config: { fallbackBudgetMs: BUDGET_MS },
    health: { enabled: true },
  })

  const started = Date.now()
  const chunks = await collect(adapter)
  const totalMs = Date.now() - started

  assert.equal(runtime.calls[0], CONFIGURED_HOP, 'the configured hop runs first, outside the budget')
  const fallbackCalls = runtime.calls.slice(1)
  // >=2 calls = configured hop + at least one fallback attempt. An extreme
  // scheduler stall can consume the whole budget inside the 1st fallback hop,
  // in which case the 2nd dispatch is legitimately skipped and the truncation
  // evidence below is unavailable by construction.
  assert.ok(runtime.calls.length >= 2 && runtime.calls.length <= 3,
    `configured hop + 1..2 fallback hops (got ${runtime.calls.length})`)
  assert.equal(meter.rows.length, runtime.calls.length)

  if (fallbackCalls.length === 2) {
    // Normal path: the 2nd fallback hop was cut to the remaining budget.
    const firstFallback = meter.rows[1]
    const truncated = meter.rows[2]
    assert.ok(firstFallback.duration_ms >= 120, 'the 1st fallback hop ran its full 160ms')
    assert.ok(truncated.duration_ms >= 50 && truncated.duration_ms < 140,
      `the 2nd fallback hop was cut to the remaining budget (~80ms), got ${truncated.duration_ms}ms`)
    assert.equal(truncated.failure_code, 'SERVER', 'the cut attempt is classified as a timeout (SERVER)')

    const fallbackRoundMs = truncated.latency.finishedAt - firstFallback.latency.startedAt
    assert.ok(fallbackRoundMs >= 180 && fallbackRoundMs < 320,
      `the fallback round stops near the 240ms budget, not budget + a full timeout (got ${fallbackRoundMs}ms)`)
    // Total includes the configured hop's own 160ms delay.
    assert.ok(totalMs < BUDGET_DELAY_MS + 320,
      `total wait ≈ configured hop + budget, not + an extra full timeout (got ${totalMs}ms)`)

    // Our own deadline must not poison route evidence: no cooldown, no health
    // failure, and the ledger row carries the truncation marker.
    const truncatedAccount = implicitAccountId('prov-1', 'model-1')
    assert.equal(adapter.cooldowns.has(truncatedAccount), false,
      'a budget-truncated deadline must not cool the account down')
    assert.equal(adapter.availabilityRegistry['prov-1::model-1'], undefined,
      'a budget-truncated deadline must not write route health')
    assert.equal(truncated.timeout_truncated, true,
      'the ledger row is marked timeout_truncated')
    // Control: the REAL failure on the 1st fallback hop still writes evidence.
    assert.ok(adapter.cooldowns.has(implicitAccountId('prov-0', 'model-0')),
      'a real failure still cools the account down')
    assert.ok(adapter.availabilityRegistry['prov-0::model-0'],
      'a real failure still writes route health')
  }

  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'SERVER')
  assert.ok(warnings.some(w => w.includes('fallback budget exhausted') && w.includes(`${BUDGET_MS}ms`)),
    'the budget warn still fires before the would-be 3rd hop')
})

test('a normal per-attempt timeout still writes cooldown and health evidence', adapterOnly, async () => {
  // Budget far above the deadline: the 100ms per-attempt timeout fires, which
  // is a REAL timeout (not our budget), so it must keep the normal evidence
  // path and must NOT carry the truncation marker.
  const { runtime, meter, adapter } = makeAdapter({
    routeCount: 2,
    fallbackCodes: ['SERVER'],
    delayMs: 300,
    config: { timeoutMs: 100, fallbackBudgetMs: 5000 },
    health: { enabled: true },
  })

  await collect(adapter)

  assert.equal(runtime.calls.length, 3, 'configured hop + 2 fallback hops')
  const fallbackRow = meter.rows[1]
  assert.equal(fallbackRow.failure_code, 'SERVER')
  assert.equal(fallbackRow.timeout_truncated, undefined,
    'an ordinary timeout carries no timeout_truncated marker')
  const fallbackAccount = implicitAccountId('prov-0', 'model-0')
  assert.ok(adapter.cooldowns.has(fallbackAccount),
    'an ordinary timeout still cools the account down')
  assert.ok(adapter.availabilityRegistry['prov-0::model-0'],
    'an ordinary timeout still writes route health')
})

test('a budget far above the round does not truncate any attempt', adapterOnly, async () => {
  const { runtime, meter, adapter, warnings } = makeAdapter({
    routeCount: 3,
    fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT'],
    delayMs: 50,
    config: { fallbackBudgetMs: 500 },
  })

  await collect(adapter)

  assert.equal(runtime.calls.length, 4, 'configured hop + all 3 fallback hops')
  assert.equal(meter.rows.length, 4)
  for (const row of meter.rows) {
    assert.ok(row.duration_ms >= 30 && row.duration_ms < 150,
      `no attempt was cut to the remaining budget (~50ms each), got ${row.duration_ms}ms`)
  }
  assert.equal(meter.rows.at(-1).failure_code, 'TIMEOUT', 'the last scripted failure is the final error')
  assert.ok(!warnings.some(w => w.includes('fallback budget exhausted')), 'the budget never fired')
})

test('wall-clock budget never applies to the configured chain', adapterOnly, async () => {
  const chains = { smart: [{ provider: 'p0', model: 'm0' }, { provider: 'p1', model: 'm1' }] }
  const { runtime, adapter, warnings } = makeAdapter({
    chains,
    scriptOverrides: {
      'p0/m0': [failureChunk('SERVER')],
      'p1/m1': [failureChunk('RATE_LIMIT')],
    },
    // Each configured hop alone (100ms) exceeds the 50ms budget: if the budget
    // were ever consulted here, the 2nd hop would be skipped.
    delayMs: BUDGET_DELAY_MS,
    config: { fallbackBudgetMs: 50 },
  })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, ['p0/m0', 'p1/m1'],
    'both configured hops run even though each alone exceeds the 50ms budget')
  assert.equal(chunks.at(-1).reason.failure.code, 'RATE_LIMIT')
  assert.ok(!warnings.some(w => w.includes('fallback budget')),
    'the configured chain never consults the fallback budget')
})

test('cap and budget are independent: whichever fires first ends the round, no duplicates', adapterOnly, async () => {
  // Cap wins: 2 attempts fit comfortably inside a 1000ms budget.
  const capFirst = makeAdapter({
    routeCount: 6,
    fallbackCodes: ['SERVER', 'RATE_LIMIT'],
    delayMs: 60,
    config: { fallbackMaxAttempts: 2, fallbackBudgetMs: 1000 },
  })
  await collect(capFirst.adapter)
  assert.equal(capFirst.runtime.calls.length, 3, 'cap 2 -> configured hop + 2 fallback hops')
  assert.equal(new Set(capFirst.runtime.calls).size, capFirst.runtime.calls.length, 'no hop is retried')
  assert.ok(!capFirst.warnings.some(w => w.includes('fallback budget')), 'the budget did not fire')

  // Budget wins: the cap allows 6, but the 3rd hop would start past 240ms.
  const budgetFirst = makeAdapter({
    routeCount: 6,
    fallbackCodes: ['SERVER', 'RATE_LIMIT'],
    delayMs: BUDGET_DELAY_MS,
    config: { fallbackMaxAttempts: 6, fallbackBudgetMs: BUDGET_MS },
  })
  await collect(budgetFirst.adapter)
  const fallbackCalls = budgetFirst.runtime.calls.slice(1)
  assert.ok(fallbackCalls.length >= 1 && fallbackCalls.length <= 2,
    `budget ${BUDGET_MS}ms -> 1..2 fallback hops, not the 6 the cap allows`)
  assert.equal(new Set(budgetFirst.runtime.calls).size, budgetFirst.runtime.calls.length, 'no hop is retried')
  assert.ok(budgetFirst.warnings.some(w => w.includes('fallback budget exhausted')))
})

test('zero-dispatchable-account fallback also starts and honors the wall-clock budget', adapterOnly, async () => {
  // The configured chain has no dispatchable account, so the round enters via
  // zeroAttemptFallback — the branch must set fallbackStartedAt itself.
  const { runtime, adapter, warnings } = makeAdapter({
    routeCount: 3,
    fallbackCodes: ['SERVER'],
    delayMs: BUDGET_DELAY_MS,
    config: { fallbackBudgetMs: BUDGET_MS },
  })
  adapter.cooldowns.set(implicitAccountId('x-opencode-free', 'hy4-flash-free'), {
    until: Date.now() + 60_000,
    reason: 'QUOTA',
  })

  const chunks = await collect(adapter)

  // Nothing configured is dispatched here: every recorded call IS a fallback hop.
  const fallbackCalls = runtime.calls
  assert.ok(!runtime.calls.includes(CONFIGURED_HOP), 'the cooling configured account is never dispatched')
  assert.ok(fallbackCalls.length >= 1 && fallbackCalls.length <= 2,
    'the zero-attempt fallback round is budget-bounded too (not all 3 hops)')
  assert.ok(fallbackCalls.length < 3, 'the whole 3-hop round was NOT run (budget really fired)')
  assert.equal(new Set(runtime.calls).size, runtime.calls.length, 'no hop is retried')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'SERVER', 'the last failure is kept')
  assert.ok(warnings.some(w => w.includes('no dispatchable account') && w.includes('falling back')),
    'the zero-attempt path is still reported')
  assert.ok(warnings.some(w => w.includes('fallback budget exhausted') && w.includes(`${BUDGET_MS}ms`)),
    'the budget warn proves fallbackStartedAt was set on this branch')
})

test('invalid fallbackBudgetMs values fall back to the 60s default (not disabled)', adapterOnly, async () => {
  for (const value of [0, -5, NaN]) {
    const { runtime, adapter, warnings } = makeAdapter({
      routeCount: 3,
      fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT'],
      config: { fallbackBudgetMs: value },
    })
    await collect(adapter)
    assert.equal(runtime.calls.length, 4,
      `fallbackBudgetMs=${String(value)} must use the 60s default, so all 3 fallback hops run`)
    assert.ok(!warnings.some(w => w.includes('fallback budget')),
      'the default budget is far above this fast round')
  }
})

// ---------------------------------------------------------------------------
// Outcome-history ordering
// ---------------------------------------------------------------------------

test('outcome history orders the fallback: successes > no history > only failures', adapterOnly, async () => {
  // All five candidates are weak-free by name, so the PRIMARY free key ties and
  // the outcome key decides. A paid route with a strong history must still
  // stay behind every free one (free-first is an ORDERING preference inside the
  // configured set, never an admission rule).
  //
  // p-bad has 0 successes and 7 failures: that is a PROVEN-DEAD route, so
  // DEAD_ROUTE_MIN_FAILURES evicts it from the candidate set entirely instead
  // of merely ordering it last. Ordering it last still let the capped budget
  // spend real requests on it, which the ledger already proves will fail.
  const ranking = {
    outcomeEvidence: {
      'hop:p-good/m-free-good': { ok: 5, fail: 0 },
      'hop:p-tie/m-free-tie': { ok: 2, fail: 0 },
      'hop:p-late/m-free-late': { ok: 2, fail: 2 },
      'hop:p-bad/m-free-bad': { ok: 0, fail: 7 },
      'hop:p-paid-good/m-paid-good': { ok: 9, fail: 0 },
    },
  }
  const { runtime, adapter, warnings } = makeAdapter({
    configuredCode: 'SERVER',
    fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED', 'QUOTA'],
    ranking,
    routes: [
      { provider: 'p-none', model: 'm-free-none' },        // free, no history
      { provider: 'p-bad', model: 'm-free-bad' },          // free, only failures -> evicted
      { provider: 'p-good', model: 'm-free-good' },        // free, ok 5
      { provider: 'p-late', model: 'm-free-late' },        // free, ok 2 / fail 2
      { provider: 'p-tie', model: 'm-free-tie' },          // free, ok 2 / fail 0
      { provider: 'p-paid-good', model: 'm-paid-good' },   // paid, ok 9
    ],
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'p-good/m-free-good',   // ok 5, failure rate 0
    'p-tie/m-free-tie',     // ok 2, failure rate 0
    'p-late/m-free-late',   // ok 2, failure rate 0.5
    'p-none/m-free-none',   // no history
    'p-paid-good/m-paid-good', // paid: free-first still wins over history
  ], 'the 0-success/7-failure route is never dispatched')
  assert.ok(warnings.some(w => w.includes('falling back to 5 of 5')),
    'five candidates survive eviction (p-bad is not planned)')
})

test('discovered routes never enter the last-resort round unless configured', adapterOnly, async () => {
  // The 2026-12 billing incident: two configured free x-opencode-free hops were
  // not dispatchable, the round fell back to the DISCOVERED pool, and the one
  // provider with a live account was the paid deepseek-account route — 122 of
  // 131 calls were billed while the user believed he was on a free model.
  // The root cause was the admission rule itself: "free vs paid" treated an
  // unconfigured route as a special permit. The judge is configured vs
  // discovered, so a route the user never mentioned is not a candidate at all.
  const freeHops = [
    { provider: 'x-opencode-free', model: 'hy4-flash-free' },
    { provider: 'x-opencode-free', model: 'beam-free' },
  ]
  const scripts = {
    'x-opencode-free/hy4-flash-free': [failureChunk('SERVER', 'a')],
    'x-opencode-free/beam-free': [failureChunk('SERVER', 'b')],
    'deepseek-account/deepseek-flash': [failureChunk('SERVER', 'c')],
  }
  const warnings = []
  const adapter = new SmartAdapter({
    runtime: fakeRuntime(scripts),
    chains: { smart: freeHops },
    meter: fakeMeter(),
    logger: { warn: (...args) => warnings.push(format(...args)), error: () => {} },
  })
  adapter.routes = [
    { provider: 'x-opencode-free', models: ['hy4-flash-free', 'beam-free'] },
    { provider: 'deepseek-account', models: ['deepseek-flash'] },
  ]

  const chunks = await collect(adapter)

  assert.deepEqual(adapter.runtime.calls, ['x-opencode-free/hy4-flash-free', 'x-opencode-free/beam-free'],
    'only the configured hops are dispatched; deepseek-account is never reached')
  assert.equal(chunks.at(-1)?.reason?.kind, 'error', 'no attempt -> the honest final error')
  assert.ok(warnings.some(w => w.includes('not part of the configured chains')),
    'the empty round is explained honestly instead of silently widening the pool')
})

test('a configured backup hop is reachable even when the active chain is dead', adapterOnly, async () => {
  // Same catalog, same failing active chain — the ONLY difference is that
  // deepseek-account/deepseek-flash is now declared in a chain. Configured
  // therefore means dispatchable, no extra switch required.
  const scripts = {
    'x-opencode-free/hy4-flash-free': [failureChunk('SERVER', 'a')],
    'deepseek-account/deepseek-flash': [failureChunk('SERVER', 'c')],
  }
  const adapter = new SmartAdapter({
    runtime: fakeRuntime(scripts),
    chains: {
      smart: [{ provider: 'x-opencode-free', model: 'hy4-flash-free' }],
      // A non-active chain still counts: the user declared this hop.
      balanced: [{ provider: 'deepseek-account', model: 'deepseek-flash' }],
    },
    meter: fakeMeter(),
    logger: { warn() {}, error() {} },
  })
  adapter.routes = [
    { provider: 'x-opencode-free', models: ['hy4-flash-free'] },
    { provider: 'deepseek-account', models: ['deepseek-flash'] },
  ]

  await collect(adapter)

  assert.deepEqual(adapter.runtime.calls,
    ['x-opencode-free/hy4-flash-free', 'deepseek-account/deepseek-flash'],
    'a hop the user configured is planned as a fallback')
})

test('no outcome evidence keeps the exact discovery order (free-first, then index)', adapterOnly, async () => {
  const { runtime, adapter } = makeAdapter({
    fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT', 'TRANSPORT'],
    routes: [
      { provider: 'p-paid-1', model: 'm-1' },      // paid, discovered first
      { provider: 'p-free-a', model: 'm-free-a' }, // free
      { provider: 'p-paid-2', model: 'm-2' },      // paid
      { provider: 'p-free-b', model: 'm-free-b' }, // free
    ],
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'p-free-a/m-free-a', 'p-free-b/m-free-b', // free group keeps discovery order
    'p-paid-1/m-1', 'p-paid-2/m-2',           // paid group keeps discovery order
  ], 'without evidence the comparator is byte-identical to the pre-task-1 one')
})

// ---------------------------------------------------------------------------
// Provider round-robin (P1-2)
// The real ledger's x-opencode-free serves dozens of models, so the sorted list
// put 31 of its routes in the first 32 hops: the capped round covered 2/14
// providers and the early stop / cross-vendor fallback could never trigger.
// ---------------------------------------------------------------------------

test('early stop and ledger drop share one bounded signature (long messages too)', adapterOnly, async () => {
  // SIX providers: if the early stop did NOT fire the round would run all 6,
  // so "attempts < 6" is only possible when the shared signature actually
  // stopped it (4 was inconclusive: a 4-hop round always runs 4 times).
  //
  // Only taxonomy layer 'request' kinds (SESSION_HEADER / PARAM_COMPAT)
  // qualify for the request-level early stop. Account-layer kinds (QUOTA/…)
  // and UNKNOWN never do — provider B being poor says nothing about C's free
  // route. So we drive the signature storm with PARAM_COMPAT (message matches
  // PARAM_COMPAT_RE = /max_completion_tokens|developer role|invalid parameter|unsupported parameter/i).
  const long = 'max_completion_tokens parameter is required: ' + 'z'.repeat(380)
  const same = makeAdapter({
    routeCount: 6,
    fallbackCodes: ['422'],
    fallbackMessages: [long, long, long, long, long, long],
  })
  await collect(same.adapter)
  const sameAttempts = same.runtime.calls.slice(1)
  assert.ok(sameAttempts.length < 6,
    `the early stop must cut the 6-hop round short (attempts=${sameAttempts.length})`)
  assert.equal(sameAttempts.length, 4,
    'the 4th distinct provider carries the same 300-char signature -> stop')
  assert.ok(same.warnings.some(w => w.includes('fallback stopped early')),
    'the adapter logs the request-level early stop')
  const sameRows = sameAttempts.map(call => {
    const [provider, model] = call.split('/')
    return {
      request_id: 'req-same', actual_provider: provider, actual_model: model,
      failure_code: '422', failure_message: sanitizeFailureMessage(long),
    }
  })
  assert.equal(dropRequestLevelFailures(sameRows).length, 0,
    'the very same attempted rows are dropped as request-level failures')

  // Identical first 160 chars, different tails: under the OLD 160-char prefix
  // these were one signature (early stop after 4 of 6); the shared 300-char
  // signature must keep them split: no early stop, no row dropped.
  const prefix = 'max_completion_tokens parameter: ' + 'q'.repeat(140)
  const split = makeAdapter({
    routeCount: 6,
    fallbackCodes: ['422'],
    fallbackMessages: [`${prefix}A`, `${prefix}B`],
  })
  await collect(split.adapter)
  assert.equal(split.runtime.calls.length - 1, 6,
    'prefix-only equality must not trigger the early stop (all 6 attempts run)')
  assert.ok(!split.warnings.some(w => w.includes('fallback stopped early')),
    'no request-level early stop may be logged')
  const splitRows = ['prov-0', 'prov-1', 'prov-2', 'prov-3', 'prov-4', 'prov-5'].map((provider, i) => ({
    request_id: 'req-split', actual_provider: provider, actual_model: `model-${i}`,
    failure_code: '422',
    failure_message: sanitizeFailureMessage(i % 2 === 0 ? `${prefix}A` : `${prefix}B`),
  }))
  assert.equal(dropRequestLevelFailures(splitRows).length, 6,
    'two signatures on three providers each are not request-level')
})

test('request-level failures stop at the 4th provider', adapterOnly, async () => {
  // Six providers, one identical PARAM_COMPAT signature (taxonomy layer
  // 'request'): the first three failures accumulate toward the threshold, the
  // 4th reaches it and the round stops. This is the request-level early stop
  // we still want: the REQUEST SHAPE itself cannot be fixed across providers.
  //
  // Account-layer kinds (QUOTA/RATE_LIMIT/AUTH/…) and UNKNOWN never qualify
  // for this stop — provider B being out of budget says nothing about
  // provider C's free route, and the round must keep trying.
  const long = 'max_completion_tokens parameter missing: ' + 'r'.repeat(380)
  const { runtime, adapter, warnings } = makeAdapter({
    routeCount: 6,
    fallbackCodes: ['422'],
    fallbackMessages: Array.from({ length: 6 }, () => long),
    health: buildHealthDeps({}),
  })
  await collect(adapter)

  const attempts = runtime.calls.slice(1)
  assert.equal(attempts.length, 4,
    'early stop fires on the 4th request-layer provider; 5th and 6th never dispatched')
  assert.ok(warnings.some(w => w.includes('fallback stopped early')),
    'the request-level early stop is logged')
})

test('provider rotation runs per layer: a paid route never precedes a free route', adapterOnly, async () => {
  const { runtime, adapter } = makeAdapter({
    fallbackCodes: ['SERVER', 'RATE_LIMIT', 'TIMEOUT', 'TRANSPORT'],
    routes: [
      { provider: 'p-free-a', model: 'm-free-a1' },
      { provider: 'p-free-a', model: 'm-free-a2' },
      { provider: 'p-paid', model: 'm-paid' },
      { provider: 'p-free-b', model: 'm-free-b' },
    ],
  })
  await collect(adapter)
  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'p-free-a/m-free-a1', 'p-free-b/m-free-b', // free layer, provider rotation
    'p-free-a/m-free-a2',
    'p-paid/m-paid', // every paid route stays after the whole free layer
  ])
})

test('provider rotation: every provider’s first route precedes any provider’s second route', adapterOnly, async () => {
  const routes = []
  for (const provider of ['p1', 'p2', 'p3', 'p4']) {
    routes.push({ provider, model: 'a' }, { provider, model: 'b' })
  }
  const { runtime, adapter } = makeAdapter({
    routes,
    fallbackMessages: ['m-0', 'm-1', 'm-2', 'm-3', 'm-4', 'm-5', 'm-6', 'm-7'],
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'p1/a', 'p2/a', 'p3/a', 'p4/a',
    'p1/b', 'p2/b', 'p3/b', 'p4/b',
  ], 'round 1 = each provider’s best route; round 2 = each provider’s second route')
})

test('provider rotation under cap=32: 14 providers x 3 routes still covers all 14', adapterOnly, async () => {
  const routes = []
  for (let p = 0; p < 14; p++) {
    for (const model of ['a', 'b', 'c']) routes.push({ provider: `p${p}`, model })
  }
  const fallbackMessages = Array.from({ length: 42 }, (_, i) => `m-${i}`)
  const { runtime, adapter, warnings } = makeAdapter({
    routes,
    fallbackMessages,
    config: { fallbackMaxAttempts: 32 },
  })

  await collect(adapter)

  const fallbackCalls = runtime.calls.slice(1)
  assert.equal(fallbackCalls.length, 32, 'cap 32 is filled entirely')
  assert.equal(new Set(fallbackCalls.map(key => key.split('/')[0])).size, 14,
    'the capped round covers all 14 providers instead of one multi-model provider')
  assert.deepEqual(fallbackCalls.slice(0, 4).map(key => key.split('/')[0]), ['p0', 'p1', 'p2', 'p3'],
    'the first four hops come from four different providers (early stop is reachable)')
  assert.deepEqual(fallbackCalls.slice(0, 14), Array.from({ length: 14 }, (_, p) => `p${p}/a`),
    'round 1 is every provider’s best route before any second route')
  assert.ok(warnings.some(w => w.includes('falling back to 32 of 42 discovered hop(s) (cap 32)')))
})

// ---------------------------------------------------------------------------
// Repeated-failure early stop (fallback rounds only)
// ---------------------------------------------------------------------------

test('account-layer kinds (RATE_LIMIT/QUOTA) NEVER trigger the request-level early stop', adapterOnly, async () => {
  // RATE_LIMIT / QUOTA are taxonomy layer 'account': provider B being out of
  // budget says NOTHING about provider C's free route, so a 4-provider storm
  // must NOT break the fallback round. This is the bug we just fixed.
  const { runtime, meter, adapter, warnings } = makeAdapter({
    routeCount: 5,
    configuredCode: 'SERVER',
    fallbackCodes: ['PI_AI_ERROR'],
    fallbackMessages: [''], // the old buggy path would early-stop on UNKNOWN too
  })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'prov-0/model-0', 'prov-1/model-1', 'prov-2/model-2', 'prov-3/model-3', 'prov-4/model-4',
  ], 'account-layer / UNKNOWN failures never early-stop: every hop gets tried')
  assert.equal(meter.rows.length, 6, 'every attempted hop is still metered')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'PI_AI_ERROR')
  assert.ok(!warnings.some(w => w.includes('repeated on')),
    'no early-stop warning for account-layer / UNKNOWN storms')
})

test('same code with different messages does NOT stop the round', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter({
    routeCount: 5,
    fallbackCodes: ['RATE_LIMIT'],
    fallbackMessages: ['free-tier exhausted', 'rate window 1', 'rate window 2', 'burst limit', 'slow down'],
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 6,
    'five different messages are five different signatures: the 5th provider is still tried')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'RATE_LIMIT')
  assert.ok(!warnings.some(w => w.includes('repeated on')),
    'a shared code alone is not a request-level signature')
})

test('same code and same message on account-layer kinds (RATE_LIMIT) does NOT stop the round', adapterOnly, async () => {
  // RATE_LIMIT is layer 'account': four providers returning the same RATE_LIMIT
  // are four independent account out-of-budget facts, not one request-shape fact.
  // The fallback round must keep trying every discovered hop.
  const { runtime, adapter, warnings } = makeAdapter({
    routeCount: 5,
    fallbackCodes: ['RATE_LIMIT'],
    fallbackMessages: ['upstream overloaded'],
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 6,
    'every hop runs — account-layer failures do not qualify for request-level early stop')
  assert.equal(chunks.at(-1).reason.failure.code, 'RATE_LIMIT')
  assert.ok(!warnings.some(w => w.includes('repeated on')),
    'no request-level early-stop warning for RATE_LIMIT')
})

test('EMPTY_RESPONSE (layer none, kind UNKNOWN) does NOT trigger the request-level early stop', adapterOnly, async () => {
  // EMPTY_RESPONSE falls through to kind UNKNOWN (layer 'none') — it is not a
  // request-shape fact. The old bug counted it toward the early-stop threshold
  // which was wrong. Every discovered hop still gets tried end-to-end.
  const empty = { [CONFIGURED_HOP]: [] }
  for (let i = 0; i < 6; i++) empty[`prov-${i}/model-${i}`] = []
  const { runtime, adapter, warnings } = makeAdapter({ routeCount: 6, scriptOverrides: empty })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'prov-0/model-0', 'prov-1/model-1', 'prov-2/model-2', 'prov-3/model-3',
    'prov-4/model-4', 'prov-5/model-5',
  ], 'UNKNOWN layer empty responses never early-stop: every hop dispatched')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'EMPTY_RESPONSE',
    'the last failure stays EMPTY_RESPONSE')
  assert.ok(!warnings.some(w => w.includes('repeated on')),
    'no request-level early-stop warning fired')
})

test('alternating codes never trigger the early stop', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter({
    routeCount: 6,
    fallbackCodes: ['SERVER', 'RATE_LIMIT'], // 3 providers each, below the threshold
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 7, 'all six discovered hops are still attempted')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'RATE_LIMIT', 'last failure kept')
  assert.ok(!warnings.some(w => w.includes('repeated on')), 'no early-stop warning fired')
})

test('configured-chain failures are never subject to the early stop', adapterOnly, async () => {
  const chains = {
    smart: [0, 1, 2, 3].map(i => ({ provider: `p${i}`, model: `m${i}` })),
  }
  const runtime = fakeRuntime({
    'p0/m0': [failureChunk('PI_AI_ERROR', '')],
    'p1/m1': [failureChunk('PI_AI_ERROR', '')],
    'p2/m2': [failureChunk('PI_AI_ERROR', '')],
    'p3/m3': [failureChunk('PI_AI_ERROR', '')],
  })
  const warnings = []
  const adapter = new SmartAdapter({
    runtime,
    chains,
    meter: fakeMeter(),
    logger: { warn: (...args) => warnings.push(format(...args)), error: () => {} },
  })
  adapter.routes = []

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, ['p0/m0', 'p1/m1', 'p2/m2', 'p3/m3'],
    'the configured chain walks every hop even with the same code everywhere')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'PI_AI_ERROR')
  assert.ok(!warnings.some(w => w.includes('repeated on')), 'configured-chain semantics unchanged')
})

// ---------------------------------------------------------------------------
// Establishment boundaries are unaffected
// ---------------------------------------------------------------------------

test('ABORTED on a fallback hop is user cancellation: no further hop, no early stop', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter({
    routeCount: 5,
    fallbackCodes: ['PI_AI_ERROR'], // hops 2..5 would repeat the code
  })
  // First discovered hop cancels; the rest must never run.
  const scripts = {
    'prov-0/model-0': [{ type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'user cancelled' } } }],
  }
  const base = adapter.runtime
  adapter.runtime = {
    ...base,
    stream(options) {
      const key = `${options.provider}/${options.model}`
      if (scripts[key]) {
        base.calls.push(key)
        return (async function* () { for (const chunk of scripts[key]) yield chunk })()
      }
      return base.stream(options)
    },
  }

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'prov-0/model-0'],
    'a cancellation never falls back further')
  assert.equal(chunks.at(-1).reason.kind, 'aborted')
  assert.ok(!warnings.some(w => w.includes('repeated on')))
})

test('content already emitted on a fallback hop is committed, no early stop', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter({
    routeCount: 5,
    fallbackCodes: ['PI_AI_ERROR'],
  })
  const scripts = {
    'prov-0/model-0': [
      { type: 'text-delta', text: 'partial' },
      failureChunk('PI_AI_ERROR', ''),
    ],
  }
  const base = adapter.runtime
  adapter.runtime = {
    ...base,
    stream(options) {
      const key = `${options.provider}/${options.model}`
      if (scripts[key]) {
        base.calls.push(key)
        return (async function* () { for (const chunk of scripts[key]) yield chunk })()
      }
      return base.stream(options)
    },
  }

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'prov-0/model-0'],
    'the establishment boundary stops any retry after visible content')
  assert.equal(chunks[0].type, 'text-delta')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'PI_AI_ERROR')
  assert.ok(!warnings.some(w => w.includes('repeated on')))
})

test('zero-dispatchable-account fallback runs every hop (UNKNOWN/account kinds do NOT early-stop)', adapterOnly, async () => {
  // The configured account is cooling down, so planning returns [] and the
  // zero-attempt path spends the fallback round instead of returning early.
  // PI_AI_ERROR falls through to kind UNKNOWN (layer 'none'), so it MUST NOT
  // trigger the request-level early stop — every discovered hop still runs.
  const { runtime, adapter, warnings } = makeAdapter({
    routeCount: 6,
    fallbackCodes: ['PI_AI_ERROR'],
  })
  adapter.cooldowns.set(implicitAccountId('x-opencode-free', 'hy4-flash-free'), {
    until: Date.now() + 60_000,
    reason: 'QUOTA',
  })

  const chunks = await collect(adapter)

  assert.equal(runtime.calls.length, 6,
    'zero-attempt path is a fallback round too: all 6 discovered hops run (configured hop was cooled away)')
  assert.equal(chunks.at(-1).reason.kind, 'error')
  assert.equal(chunks.at(-1).reason.failure.code, 'PI_AI_ERROR')
  assert.ok(warnings.some(w => w.includes('no dispatchable account') && w.includes('falling back to')),
    'the zero-attempt observability line is preserved')
  assert.ok(!warnings.some(w => w.includes('repeated on')),
    'UNKNOWN fallback errors do NOT trigger request-level early-stop')
})
