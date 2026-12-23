/**
 * Evidence-ranked smart chain tests (task-7).
 *
 * Why this suite exists: `smart` is the only channel and balanced/cost/speed
 * are merely biases on top of it, so a `smart` chain that resolves to one hop
 * the ledger proves dead turned every request into one guaranteed-wasted hop
 * plus a brute-force fallback round (real ledger: 5231 attempts / 0 successes
 * on that head alone). deriveEvidenceChain() derives the chain from per-hop
 * outcome history instead.
 *
 * Two layers, mirroring test/dead-route-skip.test.mjs:
 *  - sections 1-4 are PURE (lib/chains.js only: no Electron, no DSH runtime, no
 *    fs, no clock) and run under any Node. They pin the ordering contract, the
 *    proven-dead exclusion, the honest empty result, and the purity the adapter
 *    relies on (both arguments are read-only);
 *  - section 5 constructs a SmartAdapter, which needs the Electron runtime
 *    because SmartAdapter extends the real LlmAdapter loaded from the DSH
 *    app.asar. Those cases self-skip under plain Node instead of failing to
 *    resolve @deepseek-ai/*. They pin the two narrow interventions into user
 *    config (empty chain, single proven-dead hop) and, more importantly, that a
 *    multi-hop configured chain is never touched.
 *
 *   node --test test/evidence-chain.test.mjs
 *   ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" --test test/evidence-chain.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { format } from 'node:util'

import {
  deriveEvidenceChain, buildAutoChain, isProvenDeadHop, EVIDENCE_CHAIN_LIMIT, EVIDENCE_DEAD_MIN_FAILURES,
  resolveChain,
} from '../lib/chains.js'

const routes = (...providers) => providers.map(([provider, models]) => ({ provider, models }))
const id = hop => `${hop.provider}/${hop.model}`

// ---------------------------------------------------------------------------
// 1. Proven-dead exclusion
// ---------------------------------------------------------------------------

test('routes the ledger proves have never worked are dropped entirely', () => {
  // The four real dead routes from the ledger (0 successes, thousands of
  // failures) must not appear at ANY position, not merely last: ordering them
  // last still spends a real request on each of them.
  const pool = routes(
    ['p-dead', ['never-worked']],
    ['p-live', ['works']],
    ['p-unproven', ['untried']],
  )
  const evidence = {
    'hop:p-dead/never-worked': { ok: 0, fail: 5000 },
    'hop:p-live/works': { ok: 9, fail: 1 },
  }

  const chain = deriveEvidenceChain(pool, evidence)

  assert.deepEqual(chain.map(id), ['p-live/works', 'p-unproven/untried'],
    'the dead route is absent and the healthy one leads')
})

test('the dead threshold is "0 successes AND >= 3 failures", not a low success rate', () => {
  const pool = routes(['p', ['one-ok', 'two-fail', 'exactly-three', 'four-fail']])
  const evidence = {
    'hop:p/one-ok': { ok: 1, fail: 9000 },   // terrible rate, but it HAS worked
    'hop:p/two-fail': { ok: 0, fail: 2 },    // unproven: below the threshold
    'hop:p/exactly-three': { ok: 0, fail: 3 }, // dead (boundary inclusive)
    'hop:p/four-fail': { ok: 0, fail: 4 },   // dead
  }

  const chain = deriveEvidenceChain(pool, evidence)

  assert.deepEqual(chain.map(id), ['p/one-ok', 'p/two-fail'],
    'a 1/9001 route is merely unreliable (still tried); 0/3 is proven dead')
  assert.equal(EVIDENCE_DEAD_MIN_FAILURES, 3, 'the threshold matches adapter.js DEAD_ROUTE_MIN_FAILURES')
})

test('isProvenDeadHop() agrees with the derivation, so the two callers cannot drift', () => {
  const evidence = { 'hop:p/dead': { ok: 0, fail: 3 }, 'hop:p/alive': { ok: 0, fail: 2 } }

  assert.equal(isProvenDeadHop({ provider: 'p', model: 'dead' }, evidence), true)
  assert.equal(isProvenDeadHop({ provider: 'p', model: 'alive' }, evidence), false,
    'fail=2 is unproven, not proven dead')
  assert.equal(isProvenDeadHop({ provider: 'p', model: 'unknown' }, evidence), false,
    'no history is never "proven dead"')
  assert.equal(isProvenDeadHop({ provider: 'p', model: 'dead' }, evidence, { deadMinFailures: 9 }), false,
    'an explicit threshold is honoured')
})

// ---------------------------------------------------------------------------
// 2. Ordering: successes > no history > only failures
// ---------------------------------------------------------------------------

test('orders by success rate, then absolute sample size, then discovery order', () => {
  const pool = routes(['p', ['best', 'bulk', 'worst', 'untried', 'flaky']])
  const evidence = {
    'hop:p/best': { ok: 9, fail: 1 },     // 0.900
    'hop:p/bulk': { ok: 900, fail: 100 }, // 0.900 — same rate, 10x the sample
    'hop:p/worst': { ok: 1, fail: 1 },    // 0.500
    'hop:p/flaky': { ok: 0, fail: 1 },    // only failures: last group
  }

  const chain = deriveEvidenceChain(pool, evidence)

  assert.deepEqual(chain.map(id), [
    'p/bulk',  // 0.900 with the larger sample beats the same rate on 10 samples
    'p/best',  // 0.900
    'p/worst', // 0.500
    'p/untried', // no history sits between successes and failures-only
    'p/flaky',   // failures only
  ], 'rate desc, then ok desc, then the group ladder')
})

test('no-history hops sit strictly between proven-good and failures-only hops', () => {
  const pool = routes(['p', ['only-fail', 'no-history', 'has-ok']])
  const evidence = {
    'hop:p/only-fail': { ok: 0, fail: 2 },
    'hop:p/has-ok': { ok: 1, fail: 5 },
  }

  const chain = deriveEvidenceChain(pool, evidence)

  assert.deepEqual(chain.map(id), ['p/has-ok', 'p/no-history', 'p/only-fail'],
    'one success outranks no history, which outranks failures only — even at a worse rate')
})

test('minSamples demotes a thin sample to "no history" so one lucky call cannot lead', () => {
  const pool = routes(['p', ['lucky', 'proven']])
  const evidence = {
    'hop:p/lucky': { ok: 1, fail: 0 },     // 1/1 — thin
    'hop:p/proven': { ok: 8, fail: 2 },    // 8/10 — established
  }

  assert.deepEqual(deriveEvidenceChain(pool, evidence).map(id), ['p/lucky', 'p/proven'],
    'by default every recorded sample counts')
  assert.deepEqual(deriveEvidenceChain(pool, evidence, { minSamples: 5 }).map(id), ['p/proven', 'p/lucky'],
    'with minSamples=5 the 1-sample route has no usable history and falls behind')
})

// ---------------------------------------------------------------------------
// 3. Honest empty results and limits
// ---------------------------------------------------------------------------

test('no routes, no evidence and garbage input all yield an empty chain', () => {
  assert.deepEqual(deriveEvidenceChain([], {}), [], 'no routes -> nothing to derive')
  assert.deepEqual(deriveEvidenceChain(undefined, undefined), [], 'missing args are tolerated')
  assert.deepEqual(deriveEvidenceChain(null, null), [], 'null args are tolerated')
  assert.deepEqual(deriveEvidenceChain('not-an-array', 42), [], 'non-array routes are tolerated')
  assert.deepEqual(deriveEvidenceChain(routes(['p', ['a']]), 'not-an-object').map(id), ['p/a'],
    'malformed evidence degrades to "no history", never to a throw')
})

test('the self route "smart" is never derived as a hop', () => {
  const chain = deriveEvidenceChain(routes(['smart', ['self']], ['p', ['m']]), {})
  assert.deepEqual(chain.map(id), ['p/m'], 'routing smart to itself is excluded at the source')
})

test('limit truncates the ranked list, defaulting to a bounded cap', () => {
  const pool = routes(['p', ['m1', 'm2', 'm3', 'm4', 'm5']])
  const evidence = {
    'hop:p/m1': { ok: 5, fail: 0 },
    'hop:p/m2': { ok: 4, fail: 0 },
    'hop:p/m3': { ok: 3, fail: 0 },
    'hop:p/m4': { ok: 2, fail: 0 },
    'hop:p/m5': { ok: 1, fail: 0 },
  }

  assert.deepEqual(deriveEvidenceChain(pool, evidence, { limit: 2 }).map(id), ['p/m1', 'p/m2'],
    'the cap keeps the BEST hops, never the first discovered')
  assert.equal(deriveEvidenceChain(routes(['p', ['a', 'b']]), {}).length, 2,
    'a short pool is returned whole')
  assert.ok(EVIDENCE_CHAIN_LIMIT > 0 && EVIDENCE_CHAIN_LIMIT < 300,
    'the default cap is bounded: one request must never walk the whole catalog')
})

test('duplicate provider/model pairs are collapsed and both entry shapes are accepted', () => {
  const pool = [
    { provider: 'p', models: ['m', { id: 'm' }, { id: 'other' }] },
    { provider: 'p', models: ['m'] }, // same pair via a second route object
  ]
  const evidence = { 'hop:p/m': { ok: 2, fail: 0 }, 'hop:p/other': { ok: 1, fail: 0 } }

  assert.deepEqual(deriveEvidenceChain(pool, evidence).map(id), ['p/m', 'p/other'],
    'string and {id} entries resolve to the same hop, listed once')
})

// ---------------------------------------------------------------------------
// 4. Purity (the adapter relies on both arguments staying read-only)
// ---------------------------------------------------------------------------

test('is pure: inputs are not mutated and the result never aliases them', () => {
  const pool = routes(['p', ['a', 'b']])
  const evidence = { 'hop:p/a': { ok: 1, fail: 0 } }
  const poolSnapshot = structuredClone(pool)
  const evidenceSnapshot = structuredClone(evidence)

  const chain = deriveEvidenceChain(pool, evidence)
  chain[0].model = 'mutated-by-caller'
  chain.push({ provider: 'injected', model: 'hop' })

  assert.deepEqual(pool, poolSnapshot, 'the routes array is untouched')
  assert.deepEqual(evidence, evidenceSnapshot, 'the evidence map is untouched')
  assert.deepEqual(deriveEvidenceChain(pool, evidence).map(id), ['p/a', 'p/b'],
    'a mutated result cannot poison the next derivation (fresh hop objects)')
})

test('is deterministic: the same inputs always produce the same order', () => {
  const pool = routes(['p-b', ['m1', 'm2']], ['p-a', ['m3']])
  const evidence = { 'hop:p-b/m1': { ok: 2, fail: 1 } }

  const first = deriveEvidenceChain(pool, evidence).map(id)
  const second = deriveEvidenceChain(pool, evidence).map(id)

  assert.deepEqual(first, second, 'no clock, no randomness, no fs: byte-identical runs')
  assert.deepEqual(first, ['p-b/m1', 'p-a/m3', 'p-b/m2'],
    'evidence first, then the neutral discovery order (provider, then model)')
})

test('non-integer counts never reach the comparator as NaN', () => {
  const pool = routes(['p', ['string-ok', 'string-fail', 'healthy']])
  const evidence = {
    'hop:p/string-ok': { ok: '0', fail: 5000 },   // ok '0' -> 0, fail 5000 -> dead shape
    'hop:p/string-fail': { ok: 0, fail: 'many' }, // fail 'many' -> 0 -> no history
    'hop:p/healthy': { ok: 2, fail: 0 },
  }

  const chain = deriveEvidenceChain(pool, evidence)

  assert.deepEqual(chain.map(id), ['p/healthy', 'p/string-fail'],
    'a non-integer count means "no history"; the dead shape is still excluded')
  assert.ok(chain.every(hop => typeof hop.provider === 'string' && typeof hop.model === 'string'))
})

test('cost-first applies to the derived chain: a real free route outranks a proven paid one', () => {
  // Pure seam behind SmartAdapter.#effectiveChain/#deriveEvidenceChain
  // (lib/adapter.js:2138-2143): the adapter gathers routes + ledger evidence +
  // isFree, then buildAutoChain adds the strategy bias. The default posture is
  // cost-first, so a chain derived for an unconfigured user must promote a
  // genuinely free hop even when the ledger favours a paid one.
  const pool = routes(['p-free', ['m-free']], ['p-paid', ['m-paid']])
  const evidence = {
    'hop:p-free/m-free': { ok: 0, fail: 0 },   // unproven, but truly free
    'hop:p-paid/m-paid': { ok: 9, fail: 1 },   // reliable, but paid
  }
  const isFree = hop => hop.provider === 'p-free'
  const neutral = deriveEvidenceChain(pool, evidence).map(id)

  assert.deepEqual(neutral, ['p-paid/m-paid', 'p-free/m-free'],
    'the evidence-only chain puts the proven paid hop first (precondition)')
  assert.deepEqual(
    buildAutoChain(pool, { outcomeEvidence: evidence, strategy: 'cost-first', isFree }).map(id),
    ['p-free/m-free', 'p-paid/m-paid'],
    'cost-first must promote the real free route to the head of the derived chain',
  )
  assert.deepEqual(
    buildAutoChain(pool, { outcomeEvidence: evidence, strategy: 'balanced', isFree }).map(id),
    neutral,
    'a neutral preset must not reorder the evidence chain',
  )
})

// ---------------------------------------------------------------------------
// 5. Adapter wiring (needs the Electron runtime: SmartAdapter extends the real
//    LlmAdapter loaded from the DSH app.asar, so these cases self-skip under
//    plain Node and the full gate exercises them).
// ---------------------------------------------------------------------------

const hasDshRuntime = !!process.versions.electron
const adapterOnly = hasDshRuntime
  ? {}
  : { skip: 'needs Electron runtime (DSH app.asar) to construct SmartAdapter' }

/** Loaded lazily: lib/adapter.js pulls in the DSH runtime modules, so a plain
 *  Node run must not fail on the import itself — the cases below self-skip. */
const { SmartAdapter } = await import('../lib/adapter.js')

/** Runtime whose every hop fails with a UNIQUE message, so the shared-signature
 *  early stop can never truncate a round and the planned order stays visible. */
function fakeRuntime() {
  const calls = []
  return {
    calls,
    stream(options) {
      calls.push(`${options.provider}/${options.model}`)
      return (async function* () {
        yield {
          type: 'finish',
          reason: { kind: 'error', failure: { code: 'SERVER', message: `down-${options.provider}-${options.model}` } },
        }
      })()
    },
    resolveRetryPolicy(config) { return config },
    resolveModelInfo(provider, model) { return Promise.resolve({ provider, id: model, name: model }) },
    imageRequestPricing() { return undefined },
  }
}

function makeAdapter({ chains, hops, outcomeEvidence, accounts }) {
  const warnings = []
  const runtime = fakeRuntime()
  const adapter = new SmartAdapter({
    runtime,
    chains,
    ...(accounts === undefined ? {} : { accounts }),
    meter: { record() {}, close: async () => {} },
    logger: { warn: (...args) => warnings.push(format(...args)), error: () => {} },
    ...(outcomeEvidence === undefined ? {} : { ranking: { outcomeEvidence } }),
  })
  adapter.routes = hops.map(hop => ({ provider: hop.provider, models: [hop.model] }))
  return { runtime, adapter, warnings }
}

/** One explicit account per hop: a derived chain is a set of provider/model
 *  pairs that exist in the registry, so a real install serves them from its
 *  configured accounts. In implicit-pool mode (accounts: []) the pool only
 *  materialises accounts for hops listed in `chains`, which a derived chain
 *  by definition is not — providing accounts keeps this suite about the
 *  derivation instead of testing that artifact. */
function accountsFor(hops) {
  return hops.map(hop => ({
    id: `acct-${hop.provider}-${hop.model}`,
    provider: hop.provider,
    models: [hop.model],
  }))
}

async function collect(adapter) {
  const chunks = []
  for await (const chunk of adapter.stream({ model: 'smart', sessionId: 's1' })) chunks.push(chunk)
  return chunks
}

test('an empty smart chain derives hops instead of failing UNKNOWN_MODEL', adapterOnly, async () => {
  const hops = [
    { provider: 'p-dead', model: 'm-dead' },   // 0 ok / 900 fail -> excluded
    { provider: 'p-good', model: 'm-good' },   // 5 ok / 0 fail
    { provider: 'p-new', model: 'm-new' },     // no history
  ]
  const { runtime, adapter, warnings } = makeAdapter({
    chains: { smart: [] },
    hops,
    accounts: accountsFor(hops),
    outcomeEvidence: {
      'hop:p-dead/m-dead': { ok: 0, fail: 900 },
      'hop:p-good/m-good': { ok: 5, fail: 0 },
    },
  })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, ['p-good/m-good', 'p-new/m-new'],
    'the derived chain is dispatched best-first, without the proven-dead route')
  assert.ok(!chunks.some(c => c.type === 'finish' && c.reason?.kind === 'error'
    && c.reason.failure?.code === 'UNKNOWN_MODEL'), 'the dead end is gone')
  assert.ok(warnings.some(w => w.includes('no configured chain') && w.includes('derived 2 evidence-ranked hop(s)')),
    'the derivation is announced, not silent')
})

test('an empty chain with no discovered routes still reports UNKNOWN_MODEL honestly', adapterOnly, async () => {
  const { runtime, adapter } = makeAdapter({ chains: { smart: [] }, hops: [] })

  const chunks = await collect(adapter)

  assert.deepEqual(runtime.calls, [], 'no hop is fabricated')
  const finish = chunks.at(-1)
  assert.equal(finish.reason.kind, 'error')
  assert.equal(finish.reason.failure.code, 'UNKNOWN_MODEL', 'the honest error survives')
})

test('a single hop the ledger proves dead is replaced by the derived chain', adapterOnly, async () => {
  // cfg-dead is still the configured hop and still carries the ledger evidence
  // that condemns it, but the HOST no longer discovers it: a stale config hop
  // the registry dropped. That keeps the last-resort round empty after p-good
  // fails (its all-dead safety valve would otherwise retry the condemned hop).
  const hops = [
    { provider: 'p-good', model: 'm-good' },      // 2 ok / 0 fail
    { provider: 'p-other', model: 'm-other' },    // no history
  ]
  const { runtime, adapter, warnings } = makeAdapter({
    chains: { smart: [{ provider: 'cfg-dead', model: 'cfg-model' }] },
    hops,
    accounts: accountsFor(hops),
    outcomeEvidence: {
      'hop:cfg-dead/cfg-model': { ok: 0, fail: 5231 },
      'hop:p-good/m-good': { ok: 2, fail: 0 },
    },
  })

  await collect(adapter)

  assert.equal(runtime.calls[0], 'p-good/m-good',
    'the guaranteed-wasted first hop is skipped entirely')
  assert.ok(!runtime.calls.includes('cfg-dead/cfg-model'), 'the dead configured hop is never dispatched')
  assert.ok(warnings.some(w => w.includes('single hop the ledger proves dead')),
    'the override of explicit config is announced loudly')
})

test('a TWO-hop configured chain is respected verbatim even when the head is dead', adapterOnly, async () => {
  // The one case where derivation must NOT win: two or more hops are a
  // deliberate user choice (cost cap, capability, vendor order) and evidence
  // cannot know what the later hops are for.
  const { runtime, adapter, warnings } = makeAdapter({
    chains: { smart: [
      { provider: 'cfg-dead', model: 'cfg-model' },
      { provider: 'cfg-keep', model: 'cfg-keep-model' },
    ] },
    hops: [
      { provider: 'cfg-dead', model: 'cfg-model' },
      { provider: 'cfg-keep', model: 'cfg-keep-model' },
      { provider: 'p-good', model: 'm-good' },
    ],
    outcomeEvidence: {
      'hop:cfg-dead/cfg-model': { ok: 0, fail: 5231 },
      'hop:cfg-keep/cfg-keep-model': { ok: 0, fail: 5231 },
      'hop:p-good/m-good': { ok: 9, fail: 0 },
    },
  })

  await collect(adapter)

  assert.deepEqual(runtime.calls.slice(0, 2), ['cfg-dead/cfg-model', 'cfg-keep/cfg-keep-model'],
    'explicit multi-hop config is dispatched in the configured order, byte-for-byte')
  assert.ok(!warnings.some(w => w.includes('derived') || w.includes('proves dead')),
    'multi-hop config triggers no derivation and no override warning')
})

test('a single hop with fail<3 is unproven, so it is kept as configured', adapterOnly, async () => {
  const { runtime, adapter } = makeAdapter({
    chains: { smart: [{ provider: 'cfg-jitter', model: 'cfg-model' }] },
    hops: [
      { provider: 'cfg-jitter', model: 'cfg-model' }, // 0 ok / 2 fail: below the threshold
      { provider: 'p-good', model: 'm-good' },
    ],
    outcomeEvidence: {
      'hop:cfg-jitter/cfg-model': { ok: 0, fail: 2 },
      'hop:p-good/m-good': { ok: 9, fail: 0 },
    },
  })

  await collect(adapter)

  assert.equal(runtime.calls[0], 'cfg-jitter/cfg-model',
    'fail=2 is one bad day, not proof: the user config is kept')
})

test('a single hop with no evidence at all is kept as configured', adapterOnly, async () => {
  const { runtime, adapter } = makeAdapter({
    chains: { smart: [{ provider: 'cfg-new', model: 'cfg-model' }] },
    hops: [
      { provider: 'cfg-new', model: 'cfg-model' },
      { provider: 'p-good', model: 'm-good' },
    ],
  })

  await collect(adapter)

  assert.equal(runtime.calls[0], 'cfg-new/cfg-model',
    'no history is never "proven dead": a brand-new route is tried, not replaced')
})

test('resolveChain tolerates a missing chains object instead of throwing', () => {
  // Public export: `Object.hasOwn(undefined, ...)` used to be a TypeError.
  for (const chains of [undefined, null]) {
    assert.deepEqual(resolveChain('smart', chains), [])
    assert.deepEqual(resolveChain('vendor/model', chains), [{ provider: 'vendor', model: 'model' }])
  }
})
