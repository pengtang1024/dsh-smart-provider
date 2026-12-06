/**
 * Ledger task_kind (replay prerequisite).
 *
 *  - the row carries the classifyTask ENUM plus its signal TAG list only;
 *  - a missing/broken classification never costs the row (optional metadata);
 *  - free text cannot reach the ledger through the signal channel;
 *  - old rows without the field read back as unknown (no back-fill);
 *  - all attempts of one request share the same classification.
 *
 *   node --test test/ledger-task-kind.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { CostMeter, readLedgerRows } from '../lib/cost-meter.js'
import { groupRequests } from '../lib/replay-dataset.mjs'
import { SmartAdapter } from '../lib/adapter.js'

// `process.versions.electron` is the only reliable signal: ELECTRON_RUN_AS_NODE
// may be exported in a plain Node shell too.
const hasDshRuntime = !!process.versions.electron
const adapterOnly = hasDshRuntime ? {} : { skip: 'needs Electron runtime (DSH app.asar) to construct SmartAdapter' }

async function readBack(meter) {
  await meter.close()
  return (await readLedgerRows(meter.dir)).rows
}

function runtimeOf(script, calls = []) {
  return {
    calls,
    async *stream(options) {
      calls.push({ provider: options.provider, model: options.model })
      for (const chunk of script) yield chunk
    },
    resolveRetryPolicy(config) { return config },
    resolveModelInfo(provider, model) { return Promise.resolve({ provider, id: model, name: model }) },
    imageRequestPricing() { return undefined },
  }
}

async function collect(adapter, options) {
  const chunks = []
  for await (const chunk of adapter.stream(options)) chunks.push(chunk)
  return chunks
}

test('CostMeter writes task_kind and task_signals when supplied', async () => {
  const meter = new CostMeter({ dir: mkdtempSync(join(tmpdir(), 'task-kind-1-')) })
  meter.record({
    outerModel: 'auto', actualProvider: 'p', actualModel: 'm',
    usage: { inputTokens: 1, outputTokens: 2 }, hopIndex: 0, requestId: 'r1',
    taskKind: 'tool', taskSignals: ['tools', 'image'],
  })
  const rows = await readBack(meter)
  assert.equal(rows[0].task_kind, 'tool')
  assert.deepEqual(rows[0].task_signals, ['tools', 'image'])
})

test('metadata problems never cost the row; free text can never reach signals', async () => {
  const meter = new CostMeter({ dir: mkdtempSync(join(tmpdir(), 'task-kind-2-')) })
  const base = {
    outerModel: 'auto', actualProvider: 'p', actualModel: 'm',
    usage: { inputTokens: 1, outputTokens: 2 }, hopIndex: 0,
  }
  // No classification at all (old caller / skipped metadata).
  meter.record({ ...base, requestId: 'r1' })
  // Malformed classification: wrong types + a prompt-like string in the tag list.
  meter.record({
    ...base, requestId: 'r2', taskKind: 42,
    taskSignals: ['tools', 'my secret prompt text here', { x: 1 }, null, 'vision'],
  })
  const rows = await readBack(meter)
  assert.equal(rows.length, 2, 'both rows are written')
  for (const key of ['task_kind', 'task_signals']) {
    assert.ok(!(key in rows[0]), key + ' omitted when metadata is absent')
  }
  assert.ok(!('task_kind' in rows[1]), 'non-string kind is dropped, never stringified')
  assert.deepEqual(rows[1].task_signals, ['tools', 'vision'],
    'only tag-shaped values survive; free text is discarded')
})

test('adapter records the classifyTask result (enum + tags) for a real request', adapterOnly, async () => {
  const meter = new CostMeter({ dir: mkdtempSync(join(tmpdir(), 'task-kind-3-')) })
  const adapter = new SmartAdapter({
    runtime: runtimeOf([
      { type: 'text-delta', text: 'ok' },
      { type: 'usage', usage: { inputTokens: 3, outputTokens: 2 } },
      { type: 'finish', reason: { kind: 'stop' } },
    ]),
    chains: { auto: [{ provider: 'p1', model: 'm1' }] },
    meter,
  })
  await collect(adapter, {
    model: 'auto', sessionId: 's1', tools: [{ name: 't', inputSchema: {} }],
  })
  const rows = await readBack(meter)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].task_kind, 'tool')
  assert.deepEqual(rows[0].task_signals, ['tools'])
})

test('every attempt of one request carries the same classification', adapterOnly, async () => {
  const failing = runtimeOf([
    { type: 'finish', reason: { kind: 'error', failure: { code: 'QUOTA', message: '402 exhausted' } } },
  ])
  const healthy = runtimeOf([
    { type: 'text-delta', text: 'ok' },
    { type: 'finish', reason: { kind: 'stop' } },
  ])
  let hop = 0
  const streams = [failing, healthy]
  const switching = {
    get stream() {
      return options => {
        const picked = streams[Math.min(hop, streams.length - 1)]
        hop += 1
        return picked.stream(options)
      }
    },
    resolveRetryPolicy(config) { return config },
    resolveModelInfo(provider, model) { return Promise.resolve({ provider, id: model, name: model }) },
    imageRequestPricing() { return undefined },
  }
  const meter = new CostMeter({ dir: mkdtempSync(join(tmpdir(), 'task-kind-4-')) })
  const adapter = new SmartAdapter({
    runtime: switching,
    chains: { auto: [{ provider: 'p1', model: 'm1' }, { provider: 'p2', model: 'm1' }] },
    meter,
  })
  await collect(adapter, {
    model: 'auto', sessionId: 's1',
    messages: [{ role: 'user', content: [{ type: 'image', image: 'x' }] }],
  })
  const rows = await readBack(meter)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(row => row.task_kind), ['vision', 'vision'])
  assert.deepEqual(rows.map(row => row.task_signals), [['image'], ['image']])
})

test('replay dataset keeps labels and treats unlabelled old rows as unknown', () => {
  const t = Date.parse('2026-12-06T00:00:00.000Z')
  const rows = [
    { request_id: 'a', seq: 1, timestamp: new Date(t).toISOString(),
      actual_provider: 'p1', actual_model: 'm', failure_code: 'RATE_LIMIT' },
    { request_id: 'a', seq: 2, timestamp: new Date(t + 1000).toISOString(),
      actual_provider: 'p2', actual_model: 'm', failure_code: null, task_kind: 'tool' },
    { request_id: 'b', seq: 3, timestamp: new Date(t + 2000).toISOString(),
      actual_provider: 'p3', actual_model: 'm', failure_code: 'RATE_LIMIT' },
    { request_id: 'b', seq: 4, timestamp: new Date(t + 3000).toISOString(),
      actual_provider: 'p4', actual_model: 'm', failure_code: null },
  ]
  const requests = groupRequests(rows)
  const a = requests.find(req => req.id === 'a')
  const b = requests.find(req => req.id === 'b')
  assert.equal(a.taskKind, 'tool', 'a labelled row of the request supplies the kind')
  assert.equal(b.taskKind, undefined, 'old rows stay unknown: never back-filled')
})
