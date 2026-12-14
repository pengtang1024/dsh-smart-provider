/**
 * Review-fix regression suite for the billing track (tree-5acbe4151453df23).
 *
 *   node --test test/review-fix-billing.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { readCostDetail } from '../lib/cost-stats.js'

const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
const HERE = dirname(fileURLToPath(import.meta.url))
const REMOTE_SRC = readFileSync(join(PKG, 'lib', 'remote.js'), 'utf8')

// lib/remote.js cannot be imported by plain node (top-level await of the
// Typert protocol package), so the Host wrapper is exercised by evaluating
// its REAL method body with injected dependencies.
function skipString(text, i) {
  const quote = text[i]
  i += 1
  while (i < text.length) {
    if (text[i] === '\\') { i += 2; continue }
    if (text[i] === quote) return i + 1
    i += 1
  }
  return text.length
}

function skipComment(text, i) {
  if (text[i] === '/' && text[i + 1] === '/') {
    const nl = text.indexOf('\n', i)
    return nl === -1 ? text.length : nl + 1
  }
  if (text[i] === '/' && text[i + 1] === '*') {
    const end = text.indexOf('*/', i + 2)
    return end === -1 ? text.length : end + 2
  }
  return -1
}

function bracketClose(text, open) {
  const pairs = { '{': '}', '(': ')', '[': ']' }
  const close = pairs[text[open]]
  assert.ok(close, 'not an opening bracket')
  let depth = 0
  for (let i = open; i < text.length;) {
    const comment = skipComment(text, i)
    if (comment !== -1) { i = comment; continue }
    const ch = text[i]
    if (ch === '"' || ch === String.fromCharCode(39) || ch === String.fromCharCode(96)) { i = skipString(text, i); continue }
    if (ch === text[open]) depth += 1
    else if (ch === close) { depth -= 1; if (depth === 0) return i }
    i += 1
  }
  return -1
}

function methodBody(name) {
  const match = new RegExp('\\n\\s+' + name + '\\s*\\(([^)]*)\\)\\s*\\{').exec(REMOTE_SRC)
  assert.ok(match, name + '() is not defined on SmartProviderRemote')
  const open = match.index + match[0].length - 1
  const close = bracketClose(REMOTE_SRC, open)
  assert.notEqual(close, -1, name + '() body is unbalanced')
  return REMOTE_SRC.slice(open + 1, close)
}

function emptyCostDetail(offset, limit) {
  return {
    total: 0,
    offset: Number.isFinite(offset) ? Math.max(0, Math.floor(offset)) : 0,
    limit: Number.isFinite(limit) ? Math.min(200, Math.max(1, Math.floor(limit))) : 50,
    rows: [], timeline: [], byModel: [],
    savings: { estimated: true, priceSource: '', note: '', models: [] },
  }
}

function callHostCostDetail(opts, read) {
  const make = new Function('readCostDetail', 'emptyCostDetail',
    'return function costDetail(opts) {' + methodBody('costDetail') + '\n}')
  const method = make(read, emptyCostDetail)
  return method.call({ costDir: '/fake/cost-dir' }, opts)
}

// Fresh pricing module per case: the index is module-scoped and cached.
let caseSeq = 0
async function freshPricing(env = {}) {
  const saved = { ...process.env }
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  const mod = await import('../lib/pricing.js?review-fix=' + (Date.now() + '-' + (++caseSeq)))
  mod.pricingSource()
  for (const [k, v] of Object.entries(saved)) process.env[k] = v
  return mod
}

function ledgerRow(provider, model, timestamp, inputTokens, outputTokens) {
  return JSON.stringify({
    timestamp, actual_provider: provider, actual_model: model,
    input_tokens: inputTokens, output_tokens: outputTokens,
    estimated_cost_usd: 0, price_known: true, failure_code: null, hop_index: 0,
  })
}

// P1-1: Host costDetail() must forward since to the leaf reader.
test('RB1: Host costDetail forwards since verbatim with offset/limit intact', () => {
  const since = '2026-06-01T00:00:00.000Z'
  const calls = []
  const result = callHostCostDetail({ offset: 2, limit: 7, since }, (dir, opts) => {
    calls.push({ dir, opts })
    return { ok: true }
  })
  assert.deepEqual(result, { ok: true }, 'the leaf result must pass through untouched')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].dir, '/fake/cost-dir')
  assert.equal(calls[0].opts.offset, 2)
  assert.equal(calls[0].opts.limit, 7)
  assert.equal(calls[0].opts.since, since, 'since must reach readCostDetail, not be dropped')
})

test('RB2: Host costDetail keeps epoch since and the no-since shape', () => {
  let seen
  callHostCostDetail({ offset: 0, limit: 1, since: 1767323045000 }, (_dir, opts) => {
    seen = opts
    return {}
  })
  assert.equal(seen.since, 1767323045000, 'epoch input is normalized by the leaf, not the wrapper')
  callHostCostDetail({ offset: 0, limit: 50 }, (_dir, opts) => { seen = opts; return {} })
  assert.equal(seen.since, undefined, 'no since keeps the legacy full-ledger call')
})

// P1-3: a zero-price row owned by A must never be stamped onto B.
test('RB3: A has a zero row, B has no exact row -> B writes UNKNOWN', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-fix-pricing-'))
  try {
    const file = join(dir, 'pricing.user.json')
    writeFileSync(file, JSON.stringify({ entries: [
      { provider: 'A', model: 'shared-free', input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ] }), 'utf8')
    const { priceFor, priceForExact, estimateCost } = await freshPricing({ DSH_SMART_PRICING_FILE: file })
    const usage = { inputTokens: 1000, outputTokens: 200 }
    const a = estimateCost(usage, 'A', 'shared-free')
    assert.equal(a.known, true)
    assert.equal(a.estimatedCostUsd, 0, 'A owns the declared zero price')
    const b = estimateCost(usage, 'B', 'shared-free')
    assert.equal(b.known, false, 'B has no exact row: UNKNOWN, not free')
    assert.equal(b.estimatedCostUsd, null, 'UNKNOWN is null, never a fabricated $0')
    assert.equal(b.priceTier, priceForExact('B', 'shared-free').priceTier)
    const ranking = priceFor('B', 'shared-free')
    assert.equal(ranking.known, true, 'bare fallback stays for the ranking cost factor')
    assert.equal(ranking.estimated, false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('RB4: CostMeter persists UNKNOWN for a route with no exact row', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-fix-ledger-'))
  try {
    const priceFile = join(dir, 'prices.json')
    writeFileSync(priceFile, JSON.stringify({ entries: [
      { provider: 'A', model: 'shared-free', input: 0, output: 0 },
    ] }), 'utf8')
    const ledgerDir = join(dir, 'ledger')
    const script = [
      'const { CostMeter } = await import(process.env.METER_PATH)',
      'const meter = new CostMeter({ dir: process.env.LEDGER_DIR, batchSize: 1 })',
      'meter.record({ outerModel: \'shared-free\', actualProvider: \'B\', actualModel: \'shared-free\',',
      '  usage: { inputTokens: 10, outputTokens: 5 }, hopIndex: 0, requestId: \'r1\' })',
      'meter.closeSync()',
    ].join('\n')
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      env: {
        ...process.env,
        DSH_SMART_PRICING_FILE: priceFile,
        METER_PATH: join(HERE, '..', 'lib', 'cost-meter.js'),
        LEDGER_DIR: ledgerDir,
      }, encoding: 'utf8',
    })
    assert.equal(r.status, 0, 'child must succeed; stderr: ' + (r.stderr || ''))
    const detail = readCostDetail(ledgerDir)
    assert.equal(detail.total, 1)
    assert.equal(detail.rows[0].provider, 'B')
    assert.equal(detail.rows[0].costKnown, false, 'price_known must be false on the ledger row')
    assert.equal(detail.rows[0].costUsd, null)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// P2-2: savings must group by (provider, model), not by bare model id.
test('RB5: byFreeModel keeps provider attribution for same-named models', () => {
  const dir = mkdtempSync(join(tmpdir(), 'review-fix-savings-'))
  try {
    writeFileSync(join(dir, 'cost.jsonl'), [
      ledgerRow('A', 'shared-free', '2026-06-01T00:00:00.000Z', 100, 10),
      ledgerRow('B', 'shared-free', '2026-06-01T00:01:00.000Z', 200, 20),
      ledgerRow('B', 'shared-free', '2026-06-01T00:02:00.000Z', 300, 30),
    ].join('\n') + '\n', 'utf8')
    const detail = readCostDetail(dir)
    const models = detail.savings.models
    assert.equal(models.length, 2, 'two provider tuples, not one merged bare-model row')
    const a = models.find(m => m.provider === 'A')
    const b = models.find(m => m.provider === 'B')
    assert.ok(a && b, 'both providers keep their own row and field')
    assert.equal(a.model, 'shared-free')
    assert.equal(b.model, 'shared-free')
    assert.equal(a.freeCalls, 1)
    assert.equal(b.freeCalls, 2)
    assert.equal(a.inputTokens, 100)
    assert.equal(b.inputTokens, 500)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// Item 4: release hygiene - the shipped table carries no user data.
test('RB6: shipped default pricing table is empty of user rows', async () => {
  const doc = JSON.parse(readFileSync(join(PKG, 'lib', 'pricing.json'), 'utf8'))
  assert.deepEqual(doc.entries, [])
  assert.equal(doc._rows, 0)
  for (const key of ['_role', '_note', '_source', '_unit', '_disclaimer']) {
    assert.equal(typeof doc[key], 'string', key + ' metadata must be preserved')
    assert.ok(doc[key].length > 0)
  }
  const { priceForExact } = await freshPricing({ DSH_SMART_PRICING_FILE: undefined })
  for (const model of ['hy4-flash-free', 'hy4flash-free']) {
    const price = priceForExact('x-opencode-free', model)
    assert.equal(price.known, false, model + ' is no longer a shipped declaration')
    assert.equal(price.estimated, true)
  }
})
