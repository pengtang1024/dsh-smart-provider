import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { planReset, runReset, statusOf, resolveRequestedLevel, MAX_SUPPORTED_LEVEL } from '../lib/reset-remote.js'
import { readCostStats, clearCostStatsCache, costStatsCacheSize } from '../lib/cost-stats.js'
import { clearStatsState } from '../lib/stats-state.js'

function mkd() { return mkdtempSync(join(tmpdir(), 'rr-')) }
function row() { return { timestamp: '2026-11-20T10:00:00.000Z', outer_model:'auto', actual_provider:'p', actual_model:'m', input_tokens:1, output_tokens:1, estimated_cost_usd:0.001, price_known:true, failure_code:null } }

test('resolveRequestedLevel maps view/reclaim', async () => {
  assert.equal(resolveRequestedLevel('view', 'L2'), 'L0')
  assert.equal(resolveRequestedLevel('reclaim', undefined), 'L1')
  assert.equal(resolveRequestedLevel('reclaim', 'L2'), 'L2')
  assert.equal(resolveRequestedLevel('reclaim', 'L3'), 'L3')
  assert.equal(MAX_SUPPORTED_LEVEL, 'L2')
})

test('L3 is refused, not degraded', async () => {
  const dir = mkd()
  try {
    const r = await runReset({ dir, mode:'reclaim', level:'L3', policy:{ auto:{ maxLevel:'L3' } } })
    assert.equal(r.ok, false)
    assert.equal(r.errorCode, 'L3_NOT_SUPPORTED')
    assert.equal(r.level, null)
    assert.equal(r.requestedLevel, 'L3')
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('view mode reuses clearStats and does not touch ledger', async () => {
  const dir = mkd()
  try {
    writeFileSync(join(dir,'cost.jsonl'), JSON.stringify(row())+'\n')
    const before = readFileSync(join(dir,'cost.jsonl'),'utf8')
    const r = await runReset({ dir, mode:'view', clearStats: () => clearStatsState(dir) })
    assert.equal(r.mode, 'view')
    assert.equal(r.level, 'L0')
    assert.equal(readFileSync(join(dir,'cost.jsonl'),'utf8'), before)
    assert.ok(r.since)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('L1 only clears cache, ledger byte-identical', async () => {
  const dir = mkd()
  try {
    writeFileSync(join(dir,'cost.jsonl'), JSON.stringify(row())+'\n')
    const before = readFileSync(join(dir,'cost.jsonl'),'utf8')
    clearCostStatsCache(); readCostStats(dir)
    assert.equal(costStatsCacheSize(), 1)
    const r = await runReset({ dir, mode:'reclaim', level:'L1' })
    assert.equal(r.ok, true)
    assert.equal(r.level, 'L1')
    assert.equal(r.ledgerTouched, false)
    assert.equal(r.decisionTouched, false)
    assert.equal(costStatsCacheSize(), 0)
    assert.equal(readFileSync(join(dir,'cost.jsonl'),'utf8'), before)
  } finally { clearCostStatsCache(); rmSync(dir,{recursive:true,force:true}) }
})

test('L2 archives only eligible shards (dry run)', async () => {
  const dir = mkd()
  try {
    writeFileSync(join(dir,'cost-20200101.jsonl'), JSON.stringify(row())+'\n')
    const r = await runReset({ dir, mode:'reclaim', level:'L2', dryRun:true })
    assert.equal(r.dryRun, true)
    assert.equal(r.level, 'L2')
    assert.ok(Array.isArray(r.files))
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('resetPreview does not touch files', async () => {
  const dir = mkd()
  try {
    writeFileSync(join(dir,'cost-20200101.jsonl'), JSON.stringify(row())+'\n')
    const before = readdirSync(dir).sort().join(',')
    const p = planReset({ dir })
    assert.equal(p.dryRun, true)
    assert.equal(p.level, 'L2')
    assert.equal(readdirSync(dir).sort().join(','), before)
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('statusOf returns latest event', async () => {
  const dir = mkd()
  try {
    const r = await runReset({ dir, mode:'reclaim', level:'L1' })
    const s = statusOf({ dir })
    assert.equal(s.ok, true)
    assert.ok(Array.isArray(s.events))
    assert.ok(s.latest)
    assert.equal(s.policy.auto.maxLevel, 'L1')
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
