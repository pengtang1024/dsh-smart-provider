/**
 * Dead-route eviction tests (task-4): a discovered route with ZERO recorded
 * successes and enough failures is PROVEN DEAD and must not be planned at all.
 *
 * Why this suite exists: the outcome rank only split candidates into
 * has-succeeded / no-history / only-failures. Inside "only failures" a route
 * that failed once and a route that failed 4721 times with no success were
 * equals, ordered purely by discovery index. The real ledger shows 302 routes
 * with 0 successes absorbing 15264 attempts (12885 of 28848 attempts, 44.67%,
 * landed on routes that had never succeeded). Ordering those routes last is not
 * enough: the capped round still spends real requests on them, so they are
 * evicted from the candidate set — with a safety valve that keeps the round
 * from ever becoming zero candidates.
 *
 * Layering, mirroring test/fallback-intelligence.test.mjs:
 *  - pure cases run under any Node;
 *  - SmartAdapter cases need the Electron runtime because SmartAdapter extends
 *    the real LlmAdapter loaded from the DSH app.asar, and self-skip under
 *    plain Node.
 *
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/dead-route-skip.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { format } from 'node:util'

import { SmartAdapter } from '../lib/adapter.js'

// `process.versions.electron` is the only reliable signal: ELECTRON_RUN_AS_NODE
// may be exported in a plain Node shell too, so it cannot distinguish.
const hasDshRuntime = !!process.versions.electron
const adapterOnly = hasDshRuntime ? {} : { skip: 'needs Electron runtime (DSH app.asar) to construct SmartAdapter' }

const CONFIGURED_CHAIN = { smart: [{ provider: 'cfg-provider', model: 'cfg-model' }] }
const CONFIGURED_HOP = 'cfg-provider/cfg-model'

/** Every hop fails with a UNIQUE message so the shared-signature early stop can
 *  never truncate a round — these tests assert on the planned hop list. */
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

/**
 * Build one adapter over CONFIGURED_CHAIN whose discovered routes are `hops`.
 * Every discovered hop fails with its own message (never a shared signature).
 * The hops are ALSO declared in a non-active chain: the last-resort round only
 * plans hops the user configured (configured vs discovered), so these cases
 * declare them as explicit backups while `model: 'auto'` walks `smart` first.
 */
function makeAdapter(hops, ranking) {
  const scripts = { [CONFIGURED_HOP]: [{ type: 'finish', reason: { kind: 'error', failure: { code: 'SERVER', message: 'configured-down' } } }] }
  const routes = hops.map((hop, i) => {
    scripts[`${hop.provider}/${hop.model}`] = [{
      type: 'finish',
      reason: { kind: 'error', failure: { code: 'SERVER', message: `down-${hop.provider}-${i}` } },
    }]
    return { provider: hop.provider, models: [hop.model] }
  })
  const warnings = []
  const runtime = fakeRuntime(scripts)
  const adapter = new SmartAdapter({
    runtime,
    chains: { ...CONFIGURED_CHAIN, balanced: hops.map(hop => ({ ...hop })) },
    meter: { record() {}, close: async () => {} },
    logger: { warn: (...args) => warnings.push(format(...args)), error: () => {} },
    ...(ranking === undefined ? {} : { ranking }),
  })
  adapter.routes = routes
  return { runtime, adapter, warnings }
}

/** Run one request to completion; the fallback round's dispatch order is
 *  `runtime.calls.slice(1)` (index 0 is the configured hop). */
async function collect(adapter) {
  const chunks = []
  for await (const chunk of adapter.stream({ model: 'auto', sessionId: 's1' })) chunks.push(chunk)
  return chunks
}

/** The observability line names the PLANNED round size: "N of M discovered hop(s)". */
function plannedRound(warnings) {
  const line = warnings.find(w => w.includes('discovered hop(s)'))
  assert.ok(line, `expected a fallback warn line, got: ${JSON.stringify(warnings)}`)
  const match = /falling back to (\d+) of (\d+) discovered hop\(s\)/.exec(line)
  assert.ok(match, `unparseable fallback warn line: ${line}`)
  return { attempts: Number(match[1]), total: Number(match[2]) }
}

// ---------------------------------------------------------------------------
// 1. Dead routes are evicted; survivors keep their order
// ---------------------------------------------------------------------------

test('evicts 0-success/fail>=3 routes: 3 dead + 1 healthy + 1 new -> 2 candidates', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter([
    { provider: 'p-dead-a', model: 'm-a' },   // 0 ok / 12 fail -> dead
    { provider: 'p-healthy', model: 'm-h' },  // 5 ok / 1 fail  -> group 0
    { provider: 'p-dead-b', model: 'm-b' },   // 0 ok / 3 fail  -> dead (threshold)
    { provider: 'p-new', model: 'm-n' },      // no history     -> group 1
    { provider: 'p-dead-c', model: 'm-c' },   // 0 ok / 900 fail -> dead
  ], {
    outcomeEvidence: {
      'hop:p-dead-a/m-a': { ok: 0, fail: 12 },
      'hop:p-healthy/m-h': { ok: 5, fail: 1 },
      'hop:p-dead-b/m-b': { ok: 0, fail: 3 },
      'hop:p-dead-c/m-c': { ok: 0, fail: 900 },
    },
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    'p-healthy/m-h', // the only route with a success leads
    'p-new/m-n',     // no history outranks nothing
  ], 'no dead route is dispatched')
  assert.deepEqual(plannedRound(warnings), { attempts: 2, total: 2 },
    'the round is planned from the 2 surviving candidates only')
})

test('keeps a route with any success even when it has many failures', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter([
    { provider: 'p-ok-rare', model: 'm-rare' }, // 1 ok / 400 fail -> group 0, never evicted
    { provider: 'p-dead', model: 'm-dead' },    // 0 ok / 400 fail -> dead
  ], {
    outcomeEvidence: {
      'hop:p-ok-rare/m-rare': { ok: 1, fail: 400 },
      'hop:p-dead/m-dead': { ok: 0, fail: 400 },
    },
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-ok-rare/m-rare'],
    'one success is evidence the route works; a bad rate alone never condemns it')
  assert.deepEqual(plannedRound(warnings), { attempts: 1, total: 1 })
})

test('inside the only-failures group, fewer failures win (below the threshold)', adapterOnly, async () => {
  // fail 1 and fail 2 both survive (threshold is 3), so this pins the
  // group-2 ordering: absolute failure count ascending, NOT discovery order.
  const { runtime, adapter, warnings } = makeAdapter([
    { provider: 'p-fail-two', model: 'm-2' },   // discovered first
    { provider: 'p-fail-one', model: 'm-1' },   // discovered second
  ], {
    outcomeEvidence: {
      'hop:p-fail-two/m-2': { ok: 0, fail: 2 },
      'hop:p-fail-one/m-1': { ok: 0, fail: 1 },
    },
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-fail-one/m-1', 'p-fail-two/m-2'],
    'the once-failed route is tried before the twice-failed one')
  assert.deepEqual(plannedRound(warnings), { attempts: 2, total: 2 })
})

test('a failure count below the threshold is not evicted', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter([
    { provider: 'p-fail-2', model: 'm-2' },
  ], {
    outcomeEvidence: { 'hop:p-fail-2/m-2': { ok: 0, fail: 2 } },
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-fail-2/m-2'],
    'fail=2 < DEAD_ROUTE_MIN_FAILURES(3) is merely unproven, not proven dead')
  assert.deepEqual(plannedRound(warnings), { attempts: 1, total: 1 })
})

// ---------------------------------------------------------------------------
// 2. Safety valve: exclusion must never empty the round
// ---------------------------------------------------------------------------

test('all-dead round falls back to the unfiltered list (5 of 5, discovery order)', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter([
    { provider: 'p-d1', model: 'm-1' }, // 0 ok / 9 fail
    { provider: 'p-d2', model: 'm-2' }, // 0 ok / 3 fail
    { provider: 'p-d3', model: 'm-3' }, // 0 ok / 40 fail
    { provider: 'p-d4', model: 'm-4' }, // 0 ok / 5 fail
    { provider: 'p-d5', model: 'm-5' }, // 0 ok / 7 fail
  ], {
    outcomeEvidence: {
      'hop:p-d1/m-1': { ok: 0, fail: 9 },
      'hop:p-d2/m-2': { ok: 0, fail: 3 },
      'hop:p-d3/m-3': { ok: 0, fail: 40 },
      'hop:p-d4/m-4': { ok: 0, fail: 5 },
      'hop:p-d5/m-5': { ok: 0, fail: 7 },
    },
  })

  await collect(adapter)

  assert.deepEqual(plannedRound(warnings), { attempts: 5, total: 5 },
    'zero candidates would drop straight to the legacy final error, so the valve restores all 5')
  assert.deepEqual(runtime.calls, [
    CONFIGURED_HOP,
    // Restored list still uses the group-2 ordering: absolute failures ascending.
    'p-d2/m-2', // 3
    'p-d4/m-4', // 5
    'p-d5/m-5', // 7
    'p-d1/m-1', // 9
    'p-d3/m-3', // 40
  ], 'the valve restores the full list in evidence order, not discovery order')
})

test('no evidence at all keeps the byte-identical discovery order', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter([
    { provider: 'p-1', model: 'm-1' },
    { provider: 'p-2', model: 'm-2' },
    { provider: 'p-3', model: 'm-3' },
  ])

  await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-1/m-1', 'p-2/m-2', 'p-3/m-3'],
    'with no ledger evidence nothing is evicted and nothing is reordered')
  assert.deepEqual(plannedRound(warnings), { attempts: 3, total: 3 })
})

test('a single dead route still yields one candidate (valve, never zero)', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter([
    { provider: 'p-only-dead', model: 'm-only' }, // 0 ok / 5000 fail -> dead
  ], {
    outcomeEvidence: { 'hop:p-only-dead/m-only': { ok: 0, fail: 5000 } },
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-only-dead/m-only'],
    'the last resort still tries the only discovered route instead of giving up untried')
  assert.deepEqual(plannedRound(warnings), { attempts: 1, total: 1 })
})

test('non-integer counts are coerced to 0 without NaN reaching the comparator', adapterOnly, async () => {
  const { runtime, adapter, warnings } = makeAdapter([
    { provider: 'p-string-ok', model: 'm-string' }, // ok '0' -> 0, fail 5000 -> dead shape
    { provider: 'p-string-fail', model: 'm-string-fail' }, // fail 'many' -> 0 -> no history
    { provider: 'p-healthy', model: 'm-healthy' },
  ], {
    outcomeEvidence: {
      'hop:p-string-ok/m-string': { ok: '0', fail: 5000 },
      'hop:p-string-fail/m-string-fail': { ok: 0, fail: 'many' },
      'hop:p-healthy/m-healthy': { ok: 2, fail: 0 },
    },
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls, [CONFIGURED_HOP, 'p-healthy/m-healthy', 'p-string-fail/m-string-fail'],
    'a non-integer fail count means "no history" (group 1), never a NaN comparator')
  assert.deepEqual(plannedRound(warnings), { attempts: 2, total: 2 })
})
