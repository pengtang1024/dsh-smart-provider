/**
 * Result-cache tests for lib/cost-stats.js (task-80).
 *
 * The settings cost panel and smart-cost used to readFileSync the whole 70MB
 * ledger on EVERY call (~250-350ms). readCostStats/readCostDetail now cache the
 * result under source+mtimeMs+size+args for 30s. These tests pin the contract:
 * a hit returns the SAME object, a ledger write invalidates, the TTL expires,
 * query args are independent keys, at most 8 entries are kept, and a missing or
 * empty ledger keeps returning the historical zero shape.
 *
 * Pure Node (no DSH packages): registered in the --unit subset.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readCostStats, readCostDetail } from '../lib/cost-stats.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let seq = 0

function makeDir() {
  seq += 1
  return mkdtempSync(join(tmpdir(), `cost-cache-${seq}-`))
}

function row(over = {}) {
  return {
    timestamp: '2026-11-20T10:00:00.000Z',
    outer_model: 'auto',
    actual_provider: 'prov-a',
    actual_model: 'model-a',
    input_tokens: 100,
    output_tokens: 50,
    estimated_cost_usd: 0.001,
    // Cost-known is the ledger's own price_known flag (lib/cost-stats.js costOf):
    // without it a fixture row would be UNKNOWN, not a $0.001 call.
    price_known: true,
    failure_code: null,
    ...over,
  }
}

function writeLedger(dir, rows) {
  writeFileSync(join(dir, 'cost.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8')
}

test('stats: two consecutive calls hit the cache and share the result object', () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [row(), row({ estimated_cost_usd: 0.002 })])
    const first = readCostStats(dir)
    const second = readCostStats(dir)
    assert.equal(second, first, 'a cache hit returns the exact same object')
    assert.equal(first.records, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stats: appending to the ledger changes the key and invalidates the cache', () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [row()])
    const first = readCostStats(dir)
    assert.equal(first.records, 1)
    writeLedger(dir, [row(), row({ actual_provider: 'prov-b' })])
    const second = readCostStats(dir)
    assert.notEqual(second, first, 'a ledger write must not serve the stale object')
    assert.equal(second.records, 2)
    assert.ok(second.byProvider['prov-b'] > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stats: TTL expiry rebuilds the result without a ledger change', async () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [row()])
    const first = readCostStats(dir, { ttlMs: 30 })
    assert.equal(first.estimatedCostUsd, 0.001)
    assert.equal(readCostStats(dir, { ttlMs: 30 }), first, 'inside the TTL the cached object is kept')
    await sleep(60)
    const after = readCostStats(dir, { ttlMs: 30 })
    assert.notEqual(after, first, 'after the TTL the result is rebuilt')
    assert.equal(after.estimatedCostUsd, first.estimatedCostUsd)
    // The mtime/size-keyed invalidation is covered by the append test above.
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stats/detail: since, offset and limit are independent cache keys', () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [
      row({ timestamp: '2026-11-20T10:00:00.000Z' }),
      row({ timestamp: '2026-11-25T10:00:00.000Z', actual_provider: 'prov-b' }),
    ])
    const all = readCostStats(dir)
    const recent = readCostStats(dir, { since: '2026-11-24T00:00:00.000Z' })
    assert.notEqual(recent, all)
    assert.equal(recent.records, 1, 'a different since is a different query')

    const pageA = readCostDetail(dir, { offset: 0, limit: 1 })
    const pageB = readCostDetail(dir, { offset: 1, limit: 1 })
    assert.notEqual(pageA, pageB)
    assert.equal(pageA.rows.length, 1)
    assert.equal(pageB.rows.length, 1)
    assert.notEqual(pageA.rows[0].timestamp, pageB.rows[0].timestamp)
    assert.equal(readCostDetail(dir, { offset: 0, limit: 1 }), pageA, 'the same page hits the cache')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('detail: at most 8 entries are kept (oldest evicted first)', () => {
  const dir = makeDir()
  try {
    writeLedger(dir, Array.from({ length: 12 }, (_, i) => row({ actual_model: `m-${i}` })))
    const first = readCostDetail(dir, { offset: 0, limit: 1 })
    // Nine more distinct keys => 10 entries total, so the oldest (first) is gone.
    for (let offset = 1; offset <= 9; offset++) readCostDetail(dir, { offset, limit: 1 })
    const again = readCostDetail(dir, { offset: 0, limit: 1 })
    assert.notEqual(again, first, 'the oldest entry was evicted and re-read')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('missing and empty ledgers keep the historical zero shape', () => {
  const dir = makeDir()
  try {
    const missing = readCostStats(dir)
    assert.deepEqual(
      { records: missing.records, cost: missing.estimatedCostUsd, free: missing.freeCount, paid: missing.paidCount },
      { records: 0, cost: 0, free: 0, paid: 0 },
    )
    assert.equal(missing.source, dir, 'the source is still reported for a missing ledger')
    assert.equal(readCostStats(dir), missing, 'the zero result is cacheable too')

    writeFileSync(join(dir, 'cost.jsonl'), '', 'utf8')
    const empty = readCostStats(dir)
    assert.notEqual(empty, missing, 'creating the file changes the identity key')
    assert.equal(empty.records, 0)
    const detail = readCostDetail(dir)
    assert.equal(detail.total, 0)
    assert.deepEqual(detail.rows, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a multi-byte row split across read chunks stays intact', () => {
  // The streaming reader reads 64 KiB chunks; a UTF-8 sequence straddling one
  // of those boundaries must not be decoded as replacement characters. The
  // model id is long and multi-byte on purpose, and byModel exposes it back.
  const dir = makeDir()
  try {
    const model = '模型'.repeat(20_000)
    writeFileSync(join(dir, 'cost-20261120.jsonl'), [
      JSON.stringify(row({ actual_model: model })),
      JSON.stringify(row({ actual_model: 'after' })),
    ].join('\n') + '\n')
    const detail = readCostDetail(dir)
    assert.equal(detail.total, 2)
    assert.ok(detail.byModel.some(g => g.model === model),
      'a chunk boundary inside a multi-byte character must not corrupt the row')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
