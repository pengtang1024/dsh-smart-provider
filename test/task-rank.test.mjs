/**
 * Task-aware route ORDERING tests for `rankRoutesForTask` (lib/routing.js).
 *
 * The contract under test: classification must change the ORDER in which
 * candidate routes are tried, not just which ones are allowed. Before this
 * function existed, `selectTiers` filtered and the adapter collapsed the result
 * into a Set — a Set has no order — so a reasoning request and a cheap request
 * walked the exact same route order.
 *
 * The regression contract is the load-bearing half of this suite:
 *   • a `general` (or absent) task must return the input order VERBATIM,
 *   • no-match must also return the input order verbatim,
 *   • routes are never dropped (the relax-to-all semantics stay intact).
 *
 * Pure logic only (no DSH packages, no app.asar): runs under any Node.
 * Run: node --test test/task-rank.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { classifyTask, rankRoutesForTask, selectTiers } from '../lib/routing.js'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))

/** Four routes, one per task family, in a deliberately "wrong" input order. */
function fourRoutes() {
  return new Map([
    ['general-route', { tags: ['general', 'tool'] }],
    ['vision-route', { tags: ['vision', 'general'] }],
    ['longctx-route', { tags: ['longctx', 'general'] }],
    ['reasoning-route', { tags: ['reasoning', 'general'] }],
  ])
}

const INPUT_ORDER = ['general-route', 'vision-route', 'longctx-route', 'reasoning-route']

/** classifyTask output for a reasoning request (reasoningEffort is the signal). */
function reasoningTask() {
  return classifyTask({ messages: [{ content: 'think hard' }], reasoningEffort: 'high' })
}

/** classifyTask output for a vision request (an image block is the signal). */
function visionTask() {
  return classifyTask({
    messages: [{
      content: [
        { type: 'text', text: 'what is this?' },
        { type: 'image', source: { type: 'base64', data: 'AA==' } },
      ],
    }],
  })
}

/** classifyTask output for a plain request: kind === 'general', no secondary. */
function generalTask() {
  return classifyTask({ messages: [{ content: 'hello' }] })
}

// ---------------------------------------------------------------------------
// 1) The classification actually reorders — the whole point of the task
// ---------------------------------------------------------------------------

test('reasoning task puts the reasoning route first', () => {
  const task = reasoningTask()
  assert.equal(task.kind, 'reasoning')
  const ranked = rankRoutesForTask(task, fourRoutes(), INPUT_ORDER)
  assert.equal(ranked[0], 'reasoning-route')
  assert.deepEqual(ranked, ['reasoning-route', 'general-route', 'vision-route', 'longctx-route'])
})

test('vision task puts the vision route first', () => {
  const task = visionTask()
  assert.equal(task.kind, 'vision')
  const ranked = rankRoutesForTask(task, fourRoutes(), INPUT_ORDER)
  assert.equal(ranked[0], 'vision-route')
  assert.deepEqual(ranked, ['vision-route', 'general-route', 'longctx-route', 'reasoning-route'])
})

test('longctx task puts the longctx route first', () => {
  const task = classifyTask({
    messages: [{ content: 'x'.repeat(4 * 200001) }],
  })
  assert.equal(task.kind, 'longctx')
  assert.equal(rankRoutesForTask(task, fourRoutes(), INPUT_ORDER)[0], 'longctx-route')
})

test('a secondary kind ranks above a general-only route but below the primary', () => {
  // Primary reasoning, secondary vision: reasoning-route, then vision-route,
  // then the general fallbacks in input order.
  const task = { kind: 'reasoning', secondary: ['vision'], signals: [] }
  const ranked = rankRoutesForTask(task, fourRoutes(), INPUT_ORDER)
  assert.deepEqual(ranked, ['reasoning-route', 'vision-route', 'general-route', 'longctx-route'])
})

test('a route carrying the primary tag outranks one carrying a secondary tag', () => {
  const positions = new Map([
    ['both-route', { tags: ['reasoning', 'vision', 'general'] }],
    ['vision-only', { tags: ['vision', 'general'] }],
    ['reasoning-only', { tags: ['reasoning', 'general'] }],
  ])
  const task = { kind: 'reasoning', secondary: ['vision'], signals: [] }
  // Both primary matches share bucket 0 (a route is ranked by its BEST tag,
  // not by how many tags it has), so the stable tie-break keeps the caller's
  // order; vision-only follows, general fallbacks last.
  assert.deepEqual(
    rankRoutesForTask(task, positions, ['vision-only', 'reasoning-only', 'both-route']),
    ['reasoning-only', 'both-route', 'vision-only'],
  )
  // Reversing the input flips only the tie inside bucket 0, never the buckets.
  assert.deepEqual(
    rankRoutesForTask(task, positions, ['vision-only', 'both-route', 'reasoning-only']),
    ['both-route', 'reasoning-only', 'vision-only'],
  )
})

// ---------------------------------------------------------------------------
// 2) REGRESSION: general / no-signal tasks must not reorder anything
// ---------------------------------------------------------------------------

test('general task returns the input order verbatim', () => {
  const task = generalTask()
  assert.equal(task.kind, 'general')
  assert.deepEqual(rankRoutesForTask(task, fourRoutes(), INPUT_ORDER), INPUT_ORDER)
})

test('general task is a no-op even when routes carry task-specific tags', () => {
  // The input order deliberately puts every specialist BEFORE the general route.
  const positions = new Map([
    ['a', { tags: ['reasoning', 'general'] }],
    ['b', { tags: ['vision', 'general'] }],
    ['c', { tags: ['general'] }],
  ])
  assert.deepEqual(rankRoutesForTask(generalTask(), positions, ['a', 'b', 'c']), ['a', 'b', 'c'])
  assert.deepEqual(rankRoutesForTask(generalTask(), positions, ['c', 'b', 'a']), ['c', 'b', 'a'])
})

test('no route matches any wanted tag: input order preserved (relax semantics)', () => {
  const positions = new Map([
    ['alpha', { tags: ['thrifty'] }],
    ['beta', { tags: ['swift'] }],
  ])
  const task = { kind: 'reasoning', secondary: [], signals: [] }
  assert.deepEqual(rankRoutesForTask(task, positions, ['alpha', 'beta']), ['alpha', 'beta'])
  assert.deepEqual(rankRoutesForTask(task, positions, ['beta', 'alpha']), ['beta', 'alpha'])
})

test('routes with no position metadata at all keep their relative order at the end', () => {
  const positions = new Map([
    ['known-reasoning', { tags: ['reasoning', 'general'] }],
  ])
  const task = { kind: 'reasoning', secondary: [], signals: [] }
  assert.deepEqual(
    rankRoutesForTask(task, positions, ['orphan-1', 'known-reasoning', 'orphan-2']),
    ['known-reasoning', 'orphan-1', 'orphan-2'],
  )
})

test('missing/garbage task and positions never throw and never reorder', () => {
  const routes = ['alpha', 'beta', 'gamma']
  assert.deepEqual(rankRoutesForTask(undefined, undefined, routes), routes)
  assert.deepEqual(rankRoutesForTask(null, null, routes), routes)
  assert.deepEqual(rankRoutesForTask({}, undefined, routes), routes)
  assert.deepEqual(rankRoutesForTask({ kind: 'nonsense' }, {}, routes), routes)
  assert.deepEqual(rankRoutesForTask(undefined, undefined, []), [])
  assert.deepEqual(rankRoutesForTask(undefined, undefined, undefined), [])
})

// ---------------------------------------------------------------------------
// 3) Purity and totality
// ---------------------------------------------------------------------------

test('output is always a permutation of the input: nothing is dropped or invented', () => {
  const positions = fourRoutes()
  for (const task of [reasoningTask(), visionTask(), generalTask(), { kind: 'tool', secondary: ['thrifty'] }]) {
    const ranked = rankRoutesForTask(task, positions, INPUT_ORDER)
    assert.equal(ranked.length, INPUT_ORDER.length)
    assert.deepEqual([...ranked].sort(), [...INPUT_ORDER].sort())
  }
})

test('the inputs are not mutated', () => {
  const positions = fourRoutes()
  const tagsBefore = JSON.stringify([...positions])
  const routes = INPUT_ORDER.slice()
  const routesBefore = JSON.stringify(routes)
  const task = reasoningTask()
  const taskBefore = JSON.stringify(task)

  rankRoutesForTask(task, positions, routes)

  assert.equal(JSON.stringify([...positions]), tagsBefore)
  assert.equal(JSON.stringify(routes), routesBefore)
  assert.equal(JSON.stringify(task), taskBefore)
})

test('accepts a plain object for positions as well as a Map', () => {
  const positions = {
    'general-route': { tags: ['general'] },
    'reasoning-route': { tags: ['reasoning', 'general'] },
  }
  assert.deepEqual(
    rankRoutesForTask(reasoningTask(), positions, ['general-route', 'reasoning-route']),
    ['reasoning-route', 'general-route'],
  )
})

test('stable inside a bucket: ties keep the caller-supplied order', () => {
  const positions = new Map([
    ['r1', { tags: ['reasoning', 'general'] }],
    ['r2', { tags: ['reasoning', 'general'] }],
    ['r3', { tags: ['reasoning', 'general'] }],
  ])
  assert.deepEqual(
    rankRoutesForTask({ kind: 'reasoning', secondary: [] }, positions, ['r3', 'r1', 'r2']),
    ['r3', 'r1', 'r2'],
  )
})

// ---------------------------------------------------------------------------
// 4) tierLimit: an optional cap on how many distinct positions lead
// ---------------------------------------------------------------------------

test('tierLimit collapses the trailing wanted buckets but never demotes a match below general', () => {
  const task = { kind: 'reasoning', secondary: ['vision', 'longctx'], signals: [] }
  const positions = new Map([
    ['gen', { tags: ['general'] }],
    ['lc', { tags: ['longctx', 'general'] }],
    ['vis', { tags: ['vision', 'general'] }],
    ['rea', { tags: ['reasoning', 'general'] }],
  ])
  // Without a cap: one bucket per wanted tag.
  assert.deepEqual(
    rankRoutesForTask(task, positions, ['gen', 'lc', 'vis', 'rea']),
    ['rea', 'vis', 'lc', 'gen'],
  )
  // With tierLimit 1 every matched route shares the top bucket and the original
  // order decides inside it; `gen` still trails every match.
  assert.deepEqual(
    rankRoutesForTask(task, positions, ['gen', 'lc', 'vis', 'rea'], { tierLimit: 1 }),
    ['lc', 'vis', 'rea', 'gen'],
  )
  // A non-positive / non-numeric limit is ignored rather than disabling ranking.
  assert.deepEqual(
    rankRoutesForTask(task, positions, ['gen', 'lc', 'vis', 'rea'], { tierLimit: 0 }),
    ['rea', 'vis', 'lc', 'gen'],
  )
  assert.deepEqual(
    rankRoutesForTask(task, positions, ['gen', 'lc', 'vis', 'rea'], { tierLimit: -3 }),
    ['rea', 'vis', 'lc', 'gen'],
  )
})

// ---------------------------------------------------------------------------
// 5) Agreement with selectTiers — same candidates, now ordered
// ---------------------------------------------------------------------------

test('the ranked head is exactly the route selectTiers would pick for the same task', () => {
  const positions = fourRoutes()
  for (const task of [reasoningTask(), visionTask()]) {
    const tiers = selectTiers(task, positions, INPUT_ORDER, { warn: () => {} })
    const ranked = rankRoutesForTask(task, positions, INPUT_ORDER)
    assert.deepEqual(ranked[0], tiers[0].routes[0], `${task.kind}: head must agree with tier 1`)
    // Every tier-selected route is still present in the ranking (filter ⊆ order).
    for (const tier of tiers) {
      for (const route of tier.routes) assert.ok(ranked.includes(route), `${task.kind}: ${route} lost`)
    }
  }
})

// ---------------------------------------------------------------------------
// 6) The adapter actually consumes the ranking (wiring, not just a pure helper)
// ---------------------------------------------------------------------------

const ADAPTER_SRC = readFileSync(join(PKG, 'lib', 'adapter.js'), 'utf8')

test('lib/adapter.js imports and calls rankRoutesForTask on the chain it plans', () => {
  assert.match(
    ADAPTER_SRC,
    /import\s*\{[^}]*\brankRoutesForTask\b[^}]*\}\s*from\s*'\.\/routing\.js'/,
    'adapter must import the ranker from ./routing.js',
  )
  assert.ok(
    /chain\.map\(hop => hop\.provider\)/.test(ADAPTER_SRC),
    'the ranker must be fed the planned chain hop providers',
  )
  assert.ok(
    /chain = reordered/.test(ADAPTER_SRC),
    'the planned chain must be replaced by the ranked order',
  )
})

test('the adapter only adopts a ranking that actually changed the order', () => {
  // The guard is what keeps general/no-match tasks on the byte-for-byte legacy
  // path: `changed` is true when the ranking reproduces the input order, and
  // the assignment is skipped in that case.
  assert.match(
    ADAPTER_SRC,
    /const changed = reordered\.length === chain\.length\s*&&\s*reordered\.every\(\(hop, index\) => hop === chain\[index\]\)/,
    'adapter must detect an unchanged ranking',
  )
  assert.match(ADAPTER_SRC, /if \(!changed\) \{\s*chain = reordered/, 'unchanged ranking must not reassign chain')
})

test('the chain is reordered BEFORE the first-hop effort is resolved', () => {
  // supportedEfforts/resolveEffort read chain[0]; ranking after them would
  // advertise an effort the dispatched head may not support.
  const rankAt = ADAPTER_SRC.indexOf('const reordered = chain')
  const supportAt = ADAPTER_SRC.indexOf('const support = supportedEfforts(this.routes, chain)')
  assert.notEqual(rankAt, -1, 'ranking block must exist')
  assert.notEqual(supportAt, -1, 'supportedEfforts call must exist')
  assert.ok(rankAt < supportAt, 'chain must be ranked before the effort is resolved from its head')
})

// ---------------------------------------------------------------------------
// 7) REAL adapter regression: a general task must walk the legacy order
//
// The pure-function contract above proves rankRoutesForTask is a no-op for
// general tasks. That is necessary but not sufficient: the wiring in
// lib/adapter.js must ALSO leave the chain untouched. These cases build the
// real SmartAdapter (which extends LlmAdapter from the DSH app.asar) and
// record the dispatch order. Under plain Node the DSH packages cannot load, so
// they self-skip exactly like the other Electron-only suites; the full gate
// always runs them.
// ---------------------------------------------------------------------------

let SmartAdapterClass
let dshLoadError
try {
  // Importing the adapter is not enough: it loads @deepseek-ai/dsh-llm from the
  // DSH app.asar LAZILY, inside the constructor. Probe the real constructor
  // path so a plain-Node run skips instead of failing.
  ({ SmartAdapter: SmartAdapterClass } = await import('../lib/adapter.js'))
  const { llmLib } = await import('../lib/dsh.js')
  const { LlmAdapter } = llmLib()
  if (typeof LlmAdapter !== 'function') throw new Error('LlmAdapter is not a constructor')
} catch (error) {
  dshLoadError = error
  SmartAdapterClass = undefined
}
const ADAPTER_SKIP = dshLoadError
  ? `needs the DSH runtime (${dshLoadError.message})`
  : false

function runtimeRecording(calls) {
  return {
    stream(options) {
      calls.push(`${options.provider}/${options.model}`)
      return (async function* () {
        yield { type: 'text-delta', text: 'ok' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
    resolveRetryPolicy: config => config,
    resolveModelInfo: (provider, model) => Promise.resolve({ provider, id: model, name: model }),
    imageRequestPricing: () => undefined,
  }
}

const silentMeter = () => ({ record() {}, close: async () => {} })

async function walkOrder({ chain, routes, routing, options }) {
  const calls = []
  const adapter = new SmartAdapterClass({
    runtime: runtimeRecording(calls),
    chains: { smart: chain },
    routes,
    meter: silentMeter(),
    // Layer-1 routing is read from deps.ranking.routing (#applyRouting), NOT
    // from config — passing it under config silently disables the whole path.
    ...(routing ? { ranking: { routing } } : {}),
    config: { timeoutMs: 5_000 },
  })
  for await (const _chunk of adapter.stream({ model: 'smart', sessionId: 's1', ...options })) {
    // drain
  }
  return calls
}

// A 4-route catalog: one reasoning, one vision, one longctx, one plain chat.
const CATALOG = [
  { provider: 'general-route', models: [{ id: 'g1' }, { id: 'g2' }] },
  { provider: 'vision-route', models: [{ id: 'v1', input: ['image'] }, { id: 'v2', input: ['image'] }] },
  { provider: 'longctx-route', models: [{ id: 'l1', contextWindow: 400000 }, { id: 'l2', contextWindow: 400000 }] },
  { provider: 'reasoning-route', models: [{ id: 'r1', reasoning: true }, { id: 'r2', reasoning: true }] },
]

test('general request walks the configured chain order unchanged', { skip: ADAPTER_SKIP }, async () => {
  const chain = [
    { provider: 'general-route', model: 'g1' },
    { provider: 'vision-route', model: 'v1' },
    { provider: 'longctx-route', model: 'l1' },
    { provider: 'reasoning-route', model: 'r1' },
  ]
  const order = await walkOrder({
    chain,
    routes: CATALOG,
    routing: { enabled: true, tierLimit: 4 },
    options: { messages: [{ content: 'hello' }] },
  })
  // The FIRST dispatch is what proves ordering; general must not be reordered.
  assert.deepEqual(order.slice(0, 1), ['general-route/g1'])
})

test('a reasoning request dispatches the reasoning route first', { skip: ADAPTER_SKIP }, async () => {
  const chain = [
    { provider: 'general-route', model: 'g1' },
    { provider: 'vision-route', model: 'v1' },
    { provider: 'longctx-route', model: 'l1' },
    { provider: 'reasoning-route', model: 'r1' },
  ]
  const order = await walkOrder({
    chain,
    routes: CATALOG,
    routing: { enabled: true, tierLimit: 4 },
    options: { messages: [{ content: 'think' }], reasoningEffort: 'high' },
  })
  assert.deepEqual(order.slice(0, 1), ['reasoning-route/r1'],
    'task classification must change WHICH route is tried first')
})

test('a vision request dispatches the vision route first', { skip: ADAPTER_SKIP }, async () => {
  const chain = [
    { provider: 'general-route', model: 'g1' },
    { provider: 'vision-route', model: 'v1' },
    { provider: 'longctx-route', model: 'l1' },
    { provider: 'reasoning-route', model: 'r1' },
  ]
  const order = await walkOrder({
    chain,
    routes: CATALOG,
    routing: { enabled: true, tierLimit: 4 },
    options: {
      messages: [{
        content: [
          { type: 'text', text: 'what is this?' },
          { type: 'image', source: { type: 'base64', data: 'AA==' } },
        ],
      }],
    },
  })
  assert.deepEqual(order.slice(0, 1), ['vision-route/v1'])
})
