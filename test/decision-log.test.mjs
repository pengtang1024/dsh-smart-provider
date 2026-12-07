/**
 * Shadow decision log: writer, parser, panel join and decision metrics.
 *
 * Focus: the log records the TRUE scored candidate set (so the oracle is not
 * limited to what one request attempted), it never invents a label from a row
 * outside the label window, and a broken/oversized log can never break the
 * request path.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  DECISION_DIMENSION_IDS, DECISION_LOG_FILE, DECISION_LOG_BACKUP,
  decisionEntry, createDecisionLog, parseDecisionLog, readDecisionLog,
} from '../lib/decision-log.js'
import { buildDecisionPanel } from '../lib/accuracy-panel.js'
import {
  decideDecision, decisionLogQuality, decisionPredictionQuality,
} from '../lib/accuracy-metrics.js'

const MIN = 60_000
const T0 = Date.parse('2026-12-01T00:00:00.000Z')

function dims(values) {
  const out = {}
  for (const id of DECISION_DIMENSION_IDS) {
    const v = values[id]
    out[id] = v
      ? { value: v, confidence: 1, weight: 1 / DECISION_DIMENSION_IDS.length }
      : { value: 0.5, confidence: 0, weight: 1 / DECISION_DIMENSION_IDS.length }
  }
  return out
}

function ranked(hopKey, score, values) {
  return { hopKey, score, gated: false, dimensions: dims(values) }
}

function row(provider, model, at, extra = {}) {
  return {
    timestamp: new Date(at).toISOString(),
    actual_provider: provider,
    actual_model: model,
    failure_code: null,
    failure_message: null,
    price_known: true,
    estimated_cost_usd: 0.001,
    input_tokens: 100,
    output_tokens: 50,
    cache_read_tokens: 0,
    ttft_ms: 500,
    tokens_per_second: 30,
    ...extra,
  }
}

test('decisionEntry: records the final order, score, dims and weights once', () => {
  const entry = decisionEntry([
    ranked('hop:a/one', 0.42, { latency: 0.3, reliability: 0.9 }),
    ranked('hop:b/two', 0.31, { latency: 0.8 }),
    { hopKey: '__no_hop_0', score: 0.5, dimensions: dims({}) },
  ], { now: T0, strategy: 'balanced' })
  assert.equal(entry.t, T0)
  assert.equal(entry.st, 'balanced')
  assert.equal(entry.c.length, 2, 'synthetic no-hop groups are not loggable candidates')
  assert.deepEqual(entry.c.map(c => c.k), ['hop:a/one', 'hop:b/two'])
  assert.equal(entry.c[0].s, 0.42)
  assert.equal(entry.c[0].d.length, DECISION_DIMENSION_IDS.length)
  assert.equal(entry.w.length, DECISION_DIMENSION_IDS.length)
  // Neutral dimensions are kept: offline re-aggregation must see them.
  const latencyIndex = DECISION_DIMENSION_IDS.indexOf('latency')
  assert.deepEqual(entry.c[1].d[latencyIndex], [0.8, 1])
  assert.deepEqual(entry.c[1].d[DECISION_DIMENSION_IDS.indexOf('cost')], [0.5, 0])
})

test('decisionEntry: empty or non-hop input is not logged', () => {
  assert.equal(decisionEntry([]), null)
  assert.equal(decisionEntry(null), null)
  assert.equal(decisionEntry([{ hopKey: '__no_hop_0', score: 0.5 }]), null)
})

test('parseDecisionLog: round-trips, tolerates junk and a second header', () => {
  const entry = decisionEntry([ranked('hop:a/one', 0.4, { latency: 0.2 })], { now: T0 })
  const text = [
    JSON.stringify({ v: 1, dims: DECISION_DIMENSION_IDS }),
    JSON.stringify(entry),
    'not json at all',
    '{"broken":',
    JSON.stringify({ v: 1, dims: DECISION_DIMENSION_IDS }),
    JSON.stringify(decisionEntry([ranked('hop:b/two', 0.6, {})], { now: T0 + MIN })),
    '',
  ].join('\n')
  const parsed = parseDecisionLog(text)
  assert.equal(parsed.length, 2)
  assert.deepEqual(parsed.map(p => p.candidates[0].hopKey), ['hop:a/one', 'hop:b/two'])
  assert.equal(parsed[0].candidates[0].dimensions.latency.value, 0.2)
  assert.equal(parsed[0].candidates[0].dimensions.latency.weight, entry.w[DECISION_DIMENSION_IDS.indexOf('latency')])
  // A header mid-file must not wipe already-known dimensions.
  assert.equal(parsed[1].candidates[0].dimensions.latency.value, 0.5)
})

test('createDecisionLog: writes one header, appends, flushes and rotates', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'decision-log-'))
  const log = createDecisionLog({ dir, maxBytes: 400 })
  const first = decisionEntry([ranked('hop:a/one', 0.4, { latency: 0.2 })], { now: T0 })
  log.record(first)
  log.record(decisionEntry([ranked('hop:b/two', 0.5, {})], { now: T0 + MIN }))
  log.closeSync()
  const text = readFileSync(join(dir, DECISION_LOG_FILE), 'utf8')
  assert.equal(text.split('\n').filter(Boolean).length, 3, 'header + two records')
  assert.equal(JSON.parse(text.split('\n')[0]).v, 1)
  assert.equal(readDecisionLog(join(dir, DECISION_LOG_FILE)).length, 2)

  // Push past the byte budget synchronously: the next flush rotates first.
  for (let i = 0; i < 6; i += 1) {
    log.record(decisionEntry([ranked(`hop:c/m${i}`, 0.5, {})], { now: T0 + (i + 2) * MIN }))
  }
  log.closeSync()
  assert.ok(readdirSync(dir).includes(DECISION_LOG_BACKUP), 'over-budget file is rotated, not unbounded')
  const fresh = readFileSync(join(dir, DECISION_LOG_FILE), 'utf8')
  assert.equal(JSON.parse(fresh.split('\n')[0]).v, 1, 'rotated file starts with a fresh header')
  // Rotation drops old data on purpose: only ONE previous generation is kept,
  // so the backup holds whichever generation rotated last, never everything.
  const backup = readFileSync(join(dir, DECISION_LOG_BACKUP), 'utf8')
  assert.ok(backup.split('\n').filter(Boolean).length > 1)
  assert.ok(readDecisionLog(join(dir, DECISION_LOG_BACKUP)).length > 0)
  // Bounded: the live file never grows far past the budget.
  assert.ok(statSync(join(dir, DECISION_LOG_FILE)).size < 400 + 1024)
})

test('createDecisionLog: a bad directory is reported, never thrown', () => {
  // A regular FILE where a directory is expected: mkdir fails with ENOTDIR at
  // once (never use /proc here - a write there can block indefinitely).
  const root = mkdtempSync(join(tmpdir(), 'decision-log-bad-'))
  const notADir = join(root, 'file')
  writeFileSync(notADir, 'x')
  const errors = []
  const log = createDecisionLog({ dir: () => join(notADir, 'sub'), onError: e => errors.push(e) })
  log.record(decisionEntry([ranked('hop:a/one', 0.4, {})], { now: T0 }))
  log.closeSync()
  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, 'ENOTDIR')
})

test('readDecisionLog: a missing file is an empty log', () => {
  assert.deepEqual(readDecisionLog(join(tmpdir(), 'no-such-decision-log.jsonl')), [])
})

test('buildDecisionPanel: labels only rows inside (t, t+label], never the future', () => {
  const entries = parseDecisionLog([
    JSON.stringify({ v: 1, dims: DECISION_DIMENSION_IDS }),
    JSON.stringify(decisionEntry([
      ranked('hop:a/one', 0.6, {}),
      ranked('hop:b/two', 0.4, {}),
    ], { now: T0 })),
  ].join('\n'))
  const rows = [
    row('a', 'one', T0 - MIN), // before: must not label
    row('a', 'one', T0 + 10 * MIN, { ttft_ms: 1000 }),
    row('b', 'two', T0 + 20 * MIN, { ttft_ms: 4000 }),
    row('b', 'two', T0 + 3 * 60 * MIN, { ttft_ms: 1 }), // after the window
  ]
  const panel = buildDecisionPanel(entries, rows, { labelMs: 60 * MIN })
  assert.equal(panel.length, 1)
  const [a, b] = panel[0].hops
  assert.equal(a.hopKey, 'hop:a/one')
  assert.equal(a.label.total, 1)
  assert.equal(a.label.coldTtft, 1000)
  assert.equal(b.label.total, 1)
  assert.equal(b.label.coldTtft, 4000)
})

function decision(hops, at = T0) {
  return {
    start: at,
    hops: hops.map(([hopKey, score, ttft, fail = false, successRate]) => ({
      hopKey,
      score,
      gated: false,
      // One evidenced dimension proportional to the score. The scorer reads
      // dimensions (never the recorded `score`), so a neutral fixture would
      // make every candidate score identical and every correlation null.
      dimensions: dims({ reliability: score }),
      label: {
        total: 1,
        ok: fail ? 0 : 1,
        fail: fail ? 1 : 0,
        successRate: Number.isFinite(successRate) ? successRate : (fail ? 0 : 1),
        coldTtft: ttft,
      },
    })),
  }
}

test('decideDecision: a hit when the top score is the best realized hop', () => {
  const verdict = decideDecision(decision([
    ['hop:a/one', 0.7, 800],
    ['hop:b/two', 0.5, 3000],
  ]), { recorded: true })
  assert.equal(verdict.hit, true)
  assert.equal(verdict.regret, 0)
  assert.equal(verdict.chosen, 'hop:a/one')
})

test('decideDecision: regret when a lower-scored hop was faster, failure counted', () => {
  const regret = decideDecision(decision([
    ['hop:a/one', 0.7, 5000],
    ['hop:b/two', 0.5, 1000],
  ]), { recorded: true })
  assert.equal(regret.hit, false)
  assert.equal(regret.regret, 4000)
  const failed = decideDecision(decision([
    ['hop:a/one', 0.7, null, true],
    ['hop:b/two', 0.5, 1000],
  ]), { recorded: true })
  assert.equal(failed.failed, true)
  assert.equal(failed.oracle, 1000)
})

test('decideDecision: unverifiable decisions are skipped, never counted as wins', () => {
  // The top-scored hop has no realized label, so the decision cannot be judged.
  const unlabelledTop = decision([
    ['hop:a/one', 0.7, 800],
    ['hop:b/two', 0.5, 3000],
  ])
  unlabelledTop.hops[0].label = null
  assert.equal(decideDecision(unlabelledTop, { recorded: true }), null)
  // Only one labelled candidate: no comparison possible.
  const oneLabelled = decision([
    ['hop:a/one', 0.7, 800],
    ['hop:b/two', 0.5, 3000],
  ])
  oneLabelled.hops[1].label = null
  assert.equal(decideDecision(oneLabelled, { recorded: true }), null)
})

test('decisionLogQuality: aggregates only the evaluable decisions', () => {
  const panel = [
    decision([['hop:a/one', 0.7, 800], ['hop:b/two', 0.5, 3000]]),
    decision([['hop:a/one', 0.7, 5000], ['hop:b/two', 0.5, 1000]], T0 + MIN),
    decision([['hop:a/one', 0.7, 800]], T0 + 2 * MIN),
  ]
  const quality = decisionLogQuality(panel, { recorded: true })
  assert.equal(quality.decisions, 3)
  assert.equal(quality.evaluated, 2)
  assert.equal(quality.skipped, 1)
  assert.equal(quality.top1HitRate, 0.5)
  assert.equal(quality.meanRegretMs, 2000)
  assert.equal(quality.randomBaseline, 0.5)
})

test('decisionPredictionQuality: score and dimension correlations over candidates', () => {
  // Score, success and TTFT all move together, so both correlations are exact
  // and a regression in either direction is visible. Success rates are distinct
  // (not 0/1) because Spearman is tie-corrected: with three wins and three
  // losses the best achievable value is 0.88, not 1.
  const panel = [
    decision([['hop:a/one', 0.9, 900, false, 1], ['hop:b/two', 0.2, null, true, 0]]),
    decision([['hop:a/one', 0.8, 1200, false, 0.8], ['hop:b/two', 0.3, null, true, 0.2]], T0 + MIN),
    decision([['hop:a/one', 0.7, 1500, false, 0.6], ['hop:b/two', 0.4, null, true, 0.4]], T0 + 2 * MIN),
  ]
  const quality = decisionPredictionQuality(panel, { recorded: true })
  assert.equal(quality.samples, 6)
  assert.equal(quality.spearmanSuccess, 1, 'higher score = the hop that succeeded')
  assert.equal(quality.spearmanTtft, -1, 'higher score = faster TTFT')
  assert.ok(quality.brier < 0.1)
  // A failed hop with no cold TTFT never invents one: only successful hops
  // carry a latency label.
  assert.equal(quality.dimensions.length > 0, true)
})
