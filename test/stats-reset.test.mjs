/**
 * P0 statistics reset: policy defaults, the L1 executor and its audit trail.
 *
 * The contract these tests pin:
 *   - auto is ON by default and capped at L1;
 *   - L1 only drops the in-memory cost view cache - the ledger is byte-identical
 *     before and after, and the audit file is never a ledger file;
 *   - repeated L1 runs are idempotent (no growth beyond one event per run, no
 *     file deletion, no error on the second run);
 *   - every run leaves a reset event, and a failed audit write never throws.
 *
 * Pure Node (no DSH packages): belongs in the --unit subset.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DEFAULT_RESET_POLICY,
  POLICY_VERSION,
  RESET_EVENTS_NAME,
  normalizeResetPolicy,
  effectiveMaxLevel,
  evaluateTriggers,
  shouldAutoReset,
  executeReset,
  readResetEvents,
} from '../lib/stats-reset.js'
import { readCostStats, clearCostStatsCache, costStatsCacheSize } from '../lib/cost-stats.js'
import { listLedgerFilesSync } from '../lib/ledger-shard.js'

let seq = 0
function makeDir() {
  seq += 1
  return mkdtempSync(join(tmpdir(), `reset-${seq}-`))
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
    price_known: true,
    failure_code: null,
    ...over,
  }
}

function writeLedger(dir, rows) {
  writeFileSync(join(dir, 'cost.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8')
}

// ---------------------------------------------------------------------------
// defaults + normalization
// ---------------------------------------------------------------------------

test('reset policy defaults to auto enabled and capped at L1', () => {
  assert.equal(DEFAULT_RESET_POLICY.auto.enabled, true)
  assert.equal(DEFAULT_RESET_POLICY.auto.maxLevel, 'L1')
  const policy = normalizeResetPolicy()
  assert.equal(policy.auto.enabled, true)
  assert.equal(policy.auto.maxLevel, 'L1')
  assert.equal(policy.auto.cooldownMs, 6 * 60 * 60 * 1000)
  assert.equal(policy.execution.dryRun, false)
})

test('reset policy keeps an explicit opt-out and degrades garbage to defaults', () => {
  assert.equal(normalizeResetPolicy({ auto: { enabled: false } }).auto.enabled, false)
  for (const bad of [null, undefined, [], 'auto', 42]) {
    assert.equal(normalizeResetPolicy(bad).auto.enabled, true, `garbage policy ${String(bad)} stays default-ON`)
  }
  // An unknown level is not silently promoted: it falls back to the P0 ceiling.
  assert.equal(normalizeResetPolicy({ auto: { maxLevel: 'L9' } }).auto.maxLevel, 'L1')
})

test('effectiveMaxLevel never raises the ceiling', () => {
  const policy = normalizeResetPolicy()
  assert.equal(effectiveMaxLevel(policy, 'L1'), 'L1')
  assert.equal(effectiveMaxLevel(policy, 'L0'), 'L0')
  assert.equal(effectiveMaxLevel(policy, 'L2'), 'L1', 'L2 is capped by maxLevel L1')
  assert.equal(effectiveMaxLevel(policy, 'L3'), 'L1')
  assert.equal(effectiveMaxLevel(policy, 'bogus'), 'L1')
})

test('trigger evaluation reports only dimensions that are actually over the line', () => {
  const policy = normalizeResetPolicy()
  assert.deepEqual(evaluateTriggers(policy, {}), [])
  assert.deepEqual(evaluateTriggers(policy, { cacheBytes: policy.triggers.cacheBytes }), ['cache'])
  assert.deepEqual(
    evaluateTriggers(policy, { totalBytes: policy.triggers.totalBytes, recordCount: policy.triggers.recordCount }),
    ['size', 'records'],
  )
  // A low free-disk reading is the only trigger that fires on a SMALL number.
  assert.deepEqual(evaluateTriggers(policy, { freeDiskBytes: 1024 }), ['disk'])
})

// ---------------------------------------------------------------------------
// automatic decision (pure)
// ---------------------------------------------------------------------------

test('auto reset runs only for a non-empty cache inside the cooldown window', () => {
  const policy = normalizeResetPolicy()
  const now = Date.parse('2026-12-14T12:00:00.000Z')
  const run = shouldAutoReset(policy, { cacheEntries: 2, now, lastResetAt: null })
  assert.equal(run.run, true)
  assert.equal(run.effectiveLevel, 'L1')
  assert.deepEqual(run.triggerTypes, ['cache'])

  // Nothing cached -> nothing to reclaim, so no event and no work.
  assert.equal(shouldAutoReset(policy, { cacheEntries: 0, now }).run, false)
  // Cooldown: half the window has passed, so it must not fire again.
  const lastResetAt = now - policy.auto.cooldownMs / 2
  assert.deepEqual(
    shouldAutoReset(policy, { cacheEntries: 2, now, lastResetAt }).reasons,
    ['cooldown'],
  )
  // Cooldown elapsed -> eligible again.
  assert.equal(shouldAutoReset(policy, { cacheEntries: 2, now, lastResetAt: now - policy.auto.cooldownMs - 1 }).run, true)
})

test('auto reset stays off for an opt-out, a busy session and a dry run', () => {
  const now = Date.parse('2026-12-14T12:00:00.000Z')
  assert.deepEqual(
    shouldAutoReset({ auto: { enabled: false } }, { cacheEntries: 2, now }).reasons,
    ['auto-disabled'],
  )
  assert.deepEqual(
    shouldAutoReset(normalizeResetPolicy(), { cacheEntries: 2, now, busy: true }).reasons,
    ['busy'],
  )
  assert.deepEqual(
    shouldAutoReset({ execution: { dryRun: true } }, { cacheEntries: 2, now }).reasons,
    ['dry-run'],
  )
  // requireIdle:false lets a busy session through (explicit user choice).
  assert.equal(
    shouldAutoReset({ auto: { requireIdle: false } }, { cacheEntries: 2, now, busy: true }).run,
    true,
  )
})

// ---------------------------------------------------------------------------
// L1 executor: the ledger must be untouched
// ---------------------------------------------------------------------------

test('L1 reset clears the cost view cache and leaves the ledger byte-identical', () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [row(), row({ actual_model: 'model-b', estimated_cost_usd: 0.002 })])
    const ledgerPath = join(dir, 'cost.jsonl')
    const before = readFileSync(ledgerPath, 'utf8')

    const first = readCostStats(dir)
    assert.equal(first.records, 2)
    assert.equal(costStatsCacheSize(), 1, 'reading a view populates the cache')

    const result = executeReset({ level: 'L1', dir, reason: 'test' })
    assert.equal(result.ok, true)
    assert.equal(result.level, 'L1')
    assert.deepEqual(result.actions, ['clear-cost-stats-cache'])
    assert.equal(result.ledgerTouched, false)
    assert.equal(result.decisionTouched, false)
    assert.equal(result.clearedEntries, 1)
    assert.equal(costStatsCacheSize(), 0, 'the cache is empty after L1')

    assert.equal(readFileSync(ledgerPath, 'utf8'), before, 'the ledger is not rewritten or truncated')
    assert.equal(readCostStats(dir).records, 2, 'the same rows are re-read after the cache drop')
  } finally {
    clearCostStatsCache()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('L1 reset is idempotent: a second run succeeds and changes nothing else', async () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [row()])
    clearCostStatsCache()
    readCostStats(dir)

    const first = executeReset({ level: 'L1', dir })
    const second = executeReset({ level: 'L1', dir })
    assert.equal(await first.eventPromise, true)
    assert.equal(await second.eventPromise, true)
    assert.equal(first.ok, true)
    assert.equal(second.ok, true)
    assert.equal(second.clearedEntries, 0, 'nothing left to drop the second time')
    assert.deepEqual(second.actions, first.actions)
    assert.equal(readFileSync(join(dir, 'cost.jsonl'), 'utf8').trim().split('\n').length, 1)
    // One audit line per run, no duplicate or rewritten lines.
    const events = readResetEvents(dir)
    assert.equal(events.length, 2)
    assert.notEqual(events[0].event_id, events[1].event_id)
  } finally {
    clearCostStatsCache()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a request above L1 is not executed: it degrades to L1 and says so', async () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [row()])
    const result = executeReset({ level: 'L3', dir })
    assert.equal(await result.eventPromise, true)
    assert.equal(result.requestedLevel, 'L3')
    assert.equal(result.level, 'L1', 'P0 never deletes')
    assert.deepEqual(result.actions, ['clear-cost-stats-cache'])
    assert.equal(result.filesAffected, 0)
    assert.deepEqual(readdirSync(dir).sort(), [RESET_EVENTS_NAME, 'cost.jsonl'].sort())
    assert.equal(result.event.requested_level, 'L3')
    assert.equal(result.event.effective_level, 'L1')
  } finally {
    clearCostStatsCache()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a dry run reports the plan without touching the cache or the ledger', () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [row()])
    clearCostStatsCache()
    readCostStats(dir)
    const result = executeReset({ level: 'L1', dir, dryRun: true })
    assert.equal(result.ok, true)
    assert.equal(result.status, 'preview')
    assert.equal(costStatsCacheSize(), 1, 'a preview keeps the warm cache')
    assert.equal(result.clearedEntries, undefined)
  } finally {
    clearCostStatsCache()
    rmSync(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// audit trail
// ---------------------------------------------------------------------------

test('reset events land in their own file and never look like a ledger shard', async () => {
  const dir = makeDir()
  try {
    writeLedger(dir, [row()])
    const result = executeReset({ level: 'L1', dir, reason: 'auto', triggerTypes: ['cache'], retentionFloorDays: 7 })
    assert.equal(await result.eventPromise, true)

    const file = join(dir, RESET_EVENTS_NAME)
    assert.ok(existsSync(file))
    const events = readResetEvents(dir)
    assert.equal(events.length, 1)
    const event = events[0]
    assert.equal(event.policy_version, POLICY_VERSION)
    assert.equal(event.status, 'completed')
    assert.equal(event.reason, 'auto')
    assert.deepEqual(event.trigger_types, ['cache'])
    assert.equal(event.requested_level, 'L1')
    assert.equal(event.effective_level, 'L1')
    assert.equal(event.retention_floor_days, 7)
    assert.equal(event.scope, 'cost-read-cache')
    assert.equal(event.affected_files, 0)
    assert.equal(event.bytes_reclaimed, 0)
    assert.equal(event.error_code, null)
    assert.ok(typeof event.duration_ms === 'number')

    // The statistics readers must not see the audit file as evidence.
    const ledgerNames = listLedgerFilesSync(dir).map(f => f.name)
    assert.deepEqual(ledgerNames, ['cost.jsonl'])
    assert.equal(readCostStats(dir).records, 1)
  } finally {
    clearCostStatsCache()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a missing or corrupt audit trail degrades to an empty/short list', async () => {
  const dir = makeDir()
  try {
    assert.deepEqual(readResetEvents(dir), [])
    // No directory at all: still a plain empty list, never a throw.
    assert.deepEqual(readResetEvents(''), [])

    const file = join(dir, RESET_EVENTS_NAME)
    writeFileSync(file, ['{not json', '{"event_id":"a","status":"completed"}'].join('\n') + '\n')
    const events = readResetEvents(dir)
    assert.equal(events.length, 1, 'a corrupt line is skipped, the rest survives')
    assert.equal(events[0].event_id, 'a')

    // Tail limit: newest N only.
    writeFileSync(file, Array.from({ length: 5 }, (_, i) => JSON.stringify({ event_id: String(i) })).join('\n') + '\n')
    assert.deepEqual(readResetEvents(dir, { limit: 2 }).map(e => e.event_id), ['3', '4'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an unwritable audit directory never throws out of executeReset', async () => {
  clearCostStatsCache()
  const warnings = []
  const dirFile = join(tmpdir(), `not-a-dir-${process.pid}`)
  try {
    rmSync(dirFile, { recursive: true, force: true })
    writeFileSync(dirFile, 'x')
    const failing = executeReset({ level: 'L1', dir: dirFile, onWarn: message => warnings.push(message) })
    assert.equal(failing.ok, true, 'a statistics reset must not fail a request')
    assert.equal(await failing.eventPromise, false, 'the audit failure is reported, not thrown')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /reset event not recorded/)
  } finally {
    rmSync(dirFile, { recursive: true, force: true })
  }
})
