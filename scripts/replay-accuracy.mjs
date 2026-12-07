#!/usr/bin/env node
/**
 * Offline scoring-ACCURACY evaluator. READ-ONLY: never imported by the request
 * path, no request-time IO/compute is added.
 *
 * Why this exists: `replay-rank.mjs` only sees the hops a request actually
 * tried and a request stops at its first success, so its oracle is degenerate
 * (one successful hop per request -> TTFT regret is always 0, composite only
 * measures failure avoidance). This script measures PREDICTION instead:
 *
 *   at each hour bucket, evidence = ledger rows BEFORE the bucket;
 *   label = what the same hop really did in the following window.
 *
 * It reports reliability calibration, latency prediction, per-dimension
 * predictive power and a non-degenerate top-1 decision metric, on a time split
 * (parameters are only eligible when they also improve the later eval slice).
 *
 *   node scripts/replay-accuracy.mjs [--bucket-min=60] [--label-hours=2]
 *                                    [--min-evidence=20] [--train-ratio=0.7]
 *                                    [--window-days=7] [--half-lives=6,24,72]
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readLedgerRows } from '../lib/cost-meter.js'
import { buildAccuracyPanel, buildDecisionPanel } from '../lib/accuracy-panel.js'
import {
  decisionQuality, reliabilityQuality, latencyQuality, dimensionQuality,
  pairedQuality, decisionLogQuality, decisionPredictionQuality,
  defaultWeights, DEFAULT_FAILURE_PENALTY_MS,
} from '../lib/accuracy-metrics.js'
import { DECISION_LOG_FILE, readDecisionLog } from '../lib/decision-log.js'
import { hopDeadReason } from '../lib/hop-scoring.js'
import { dropRequestLevelFailures } from '../lib/ranking.js'

const HOUR = 3_600_000

function arg(name, fallback) {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const bucketMin = Number(arg('bucket-min', '60'))
const labelHours = Number(arg('label-hours', '2'))
const minEvidence = Number(arg('min-evidence', '20'))
const trainRatio = Number(arg('train-ratio', '0.7'))
const windowDays = Number(arg('window-days', '3'))
const halfLives = arg('half-lives', '6,24,72').split(',').map(Number).filter(n => n > 0)
const dir = process.env.DSH_SMART_COST_DIR || join(homedir(), '.dsh', 'smart-provider')

const ledger = await readLedgerRows(dir)
const startedAt = Date.now()
// Mirror the PRODUCTION evidence path: budget-truncated rows are self-inflicted,
// and request-level failures (the same signature on >=4 providers inside one
// request) are not per-route evidence. Both are removed before the panel is
// built, so prediction and label are judged on the same rules the router uses.
const rows = dropRequestLevelFailures(
  ledger.rows.filter(row => row?.timeout_truncated !== true),
)
console.log(`ledger rows=${ledger.rows.length} -> evidence-eligible rows=${rows.length} (truncated/request-level excluded)`)

function splitBuckets(panel, ratio) {
  const sorted = [...panel].sort((a, b) => a.start - b.start)
  const cut = Math.max(1, Math.min(sorted.length - 1, Math.floor(sorted.length * ratio)))
  return { train: sorted.slice(0, cut), eval: sorted.slice(cut), cutoff: sorted[cut - 1]?.start }
}

function fmt(value, digits = 3) {
  return value === null || value === undefined ? '-' : value.toFixed(digits)
}
function pct(value) {
  return value === null || value === undefined ? '-' : `${(value * 100).toFixed(1)}%`
}
function date(ms) { return ms ? new Date(ms).toISOString().slice(0, 16).replace('T', ' ') : '-' }

/** Weights × aggregation × dimension-context variant. */
function variants() {
  const balanced = defaultWeights('balanced')
  const out = [
    { name: 'default(24h/hf.6/bal)', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.6 },
    { name: 'linear', halfLife: 24, weights: balanced, kind: 'linear' },
    { name: 'hardFail.3', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.3 },
    { name: 'hardFail.4', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.4 },
    { name: 'hardFail.5', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.5 },
    { name: 'speed-first', halfLife: 24, weights: defaultWeights('speed-first'), kind: 'hardFail', worstShare: 0.6 },
    { name: 'cost-first', halfLife: 24, weights: defaultWeights('cost-first'), kind: 'hardFail', worstShare: 0.6 },
    { name: 'tier-first', halfLife: 24, weights: defaultWeights('tier-first'), kind: 'hardFail', worstShare: 0.6 },
    { name: 'latencyRef=5000', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.6, ctx: { latencyRefMs: 5000 } },
    // latencyRefMs=1500 sits near the real p15 of cold TTFT; the ledger p50 is
    // ~2500ms, so test the reference at the measured center, not only at 5000.
    { name: 'latencyRef=2500', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.6, ctx: { latencyRefMs: 2500 } },
    // Anti-predictive dimensions (stability rho<0, trend rho<0): does pruning
    // them change any decision at all?
    { name: 'stability=0', halfLife: 24, weights: defaultWeights('balanced', { stability: 0 }), kind: 'hardFail', worstShare: 0.6 },
    { name: 'trend=0', halfLife: 24, weights: defaultWeights('balanced', { trend: 0 }), kind: 'hardFail', worstShare: 0.6 },
    { name: 'stab+trend=0', halfLife: 24, weights: defaultWeights('balanced', { stability: 0, trend: 0 }), kind: 'hardFail', worstShare: 0.6 },
    // Success-rate prior calibration (the reliability dimension is the most
    // over-confident one in the baseline: predicted 0.97, realized 0.56-0.62).
    { name: 'prior=.7/w4', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.6, priorSuccess: 0.7 },
    { name: 'prior=.5/w4', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.6, priorSuccess: 0.5 },
    { name: 'prior=.9/w8', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.6, priorWeight: 8 },
    { name: 'prior=.9/w2', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.6, priorWeight: 2 },
    { name: 'worst=topHalf', halfLife: 24, weights: balanced, kind: 'hardFail', worstShare: 0.6, worstMode: 'topHalf' },
    { name: 'freshness=0', halfLife: 24, weights: defaultWeights('balanced', { freshness: 0 }), kind: 'hardFail', worstShare: 0.6 },
    { name: 'topHalf+freshness0', halfLife: 24, weights: defaultWeights('balanced', { freshness: 0 }), kind: 'hardFail', worstShare: 0.6, worstMode: 'topHalf' },
  ]
  for (const hours of halfLives) {
    if (hours === 24) continue
    out.push({
      name: `halfLife=${hours}h`, halfLife: hours, weights: balanced,
      kind: 'hardFail', worstShare: 0.6,
    })
  }
  return out
}

/** A panel is identified by every option that changes its evidence. */
function panelKey(variant) {
  return [variant.halfLife, variant.priorSuccess ?? '', variant.priorWeight ?? ''].join('|')
}
const panels = new Map()
for (const variant of variants()) {
  const key = panelKey(variant)
  if (panels.has(key)) continue
  const panel = buildAccuracyPanel(rows, {
    bucketMs: bucketMin * 60_000,
    labelMs: labelHours * HOUR,
    windowMs: windowDays * 24 * HOUR,
    halfLifeMs: variant.halfLife * HOUR,
    minEvidenceSamples: minEvidence,
    priorSuccess: variant.priorSuccess,
    priorWeight: variant.priorWeight,
  })
  panels.set(key, panel)
  console.log(`panel ${key} buckets=${panel.length}`)
}

const firstPanel = panels.get(panelKey(variants()[0])) ?? [...panels.values()][0]
if (!firstPanel || firstPanel.length === 0) {
  console.log('no usable panel (not enough rows before the first bucket)')
  process.exit(0)
}
const split = splitBuckets(firstPanel, trainRatio)
console.log(`\n=== panel ===`)
console.log(`rows=${rows.length} buckets=${firstPanel.length} train=${split.train.length} eval=${split.eval.length}`)
console.log(`train ${date(split.train[0]?.start)} .. ${date(split.cutoff)}   eval ${date(split.eval[0]?.start)} .. ${date(split.eval.at(-1)?.start)}`)
const labelled = firstPanel.flatMap(b => b.hops).filter(h => h.label)
const totalHopHours = firstPanel.flatMap(b => b.hops).length
console.log(`hop-hours=${totalHopHours} labelled=${labelled.length} (${pct(labelled.length / (totalHopHours || 1))}) bucket=${bucketMin}min label=${labelHours}h minEvidence=${minEvidence}`)
console.log('note: forward prediction against REALIZED next-window rows, not a causal counterfactual;')
console.log('      candidates are hops with evidence, the oracle is the best LABELLED candidate in the bucket.\n')

function deadOf(hop, now) {
  // Production dead-route rule, evaluated with the same evidence snapshot.
  return hopDeadReason(hop.ev, now) !== null
}

function rowsFor(variant, slice) {
  const opts = { deadOf, failurePenaltyMs: DEFAULT_FAILURE_PENALTY_MS }
  return {
    reliability: reliabilityQuality(slice),
    latency: latencyQuality(slice),
    decision: decisionQuality(slice, variant, opts),
    decisionLabelled: decisionQuality(slice, variant, { ...opts, labelledOnly: true }),
    dimensions: dimensionQuality(slice),
  }
}

const defaultVariant = variants()[0]
const baseline = {
  train: rowsFor(defaultVariant, split.train),
  eval: rowsFor(defaultVariant, split.eval),
}
console.log('=== 1. current default (24h half-life, hardFail 0.6, balanced) ===')
for (const [sliceName, m] of Object.entries(baseline)) {
  console.log(`[${sliceName}] reliability: n=${m.reliability.samples} brier=${fmt(m.reliability.brier, 4)} (const=${fmt(m.reliability.brierConstant, 4)}) rho=${fmt(m.reliability.spearman)} meanPred=${fmt(m.reliability.meanPredicted)} meanReal=${fmt(m.reliability.meanRealized)}`)
  console.log(`[${sliceName}] latency    : n=${m.latency.samples} mae=${fmt(m.latency.mae, 0)}ms rho=${fmt(m.latency.spearman)}`)
  console.log(`[${sliceName}] decision(full)  : evaluated=${m.decision.buckets}/${m.decision.attempts} (skipped=${m.decision.skipped}) top1=${pct(m.decision.top1HitRate)} random=${pct(m.decision.randomBaseline)} meanRegret=${fmt(m.decision.meanRegretMs, 0)}ms chosenFail=${pct(m.decision.failureRate)}`)
  console.log(`[${sliceName}] decision(labelled): evaluated=${m.decisionLabelled.buckets}/${m.decisionLabelled.attempts} top1=${pct(m.decisionLabelled.top1HitRate)} random=${pct(m.decisionLabelled.randomBaseline)} meanRegret=${fmt(m.decisionLabelled.meanRegretMs, 0)}ms chosenFail=${pct(m.decisionLabelled.failureRate)}`)
}
console.log('\ncalibration (predicted successRate -> realized), eval slice:')
for (const bin of baseline.eval.reliability.calibration) {
  console.log(`  [${bin.lo.toFixed(1)}-${bin.hi.toFixed(1)}) n=${String(bin.count).padStart(5)} pred=${fmt(bin.predicted)} real=${fmt(bin.realized)}`)
}

console.log('\n=== 2. per-dimension predictive power (eval, Spearman vs realized) ===')
console.log('dimension      n     rho(success)  rho(coldTTFT; neg=faster)')
for (const row of baseline.eval.dimensions) {
  console.log(`${row.id.padEnd(12)} ${String(row.samples).padStart(6)}  ${fmt(row.successSpearman).padStart(8)}      ${fmt(row.ttftSpearman).padStart(8)}`)
}

console.log('\n=== 3. variants (train -> eval) ===')
console.log('variant                    | trainRegret trainFail top1 | evalRegret evalFail top1  | evalBrier evalRho   (decision = labelled-only)')
const allVariants = variants()
const results = []
for (const variant of allVariants) {
  const panel = panels.get(panelKey(variant)) ?? firstPanel
  const vSplit = splitBuckets(panel, trainRatio)
  const train = rowsFor(variant, vSplit.train)
  const evalMetrics = rowsFor(variant, vSplit.eval)
  results.push({ variant, train, eval: evalMetrics })
  console.log([
    variant.name.padEnd(26),
    fmt(train.decisionLabelled.meanRegretMs, 0).padStart(11),
    pct(train.decisionLabelled.failureRate).padStart(9),
    pct(train.decisionLabelled.top1HitRate).padStart(8),
    '|',
    fmt(evalMetrics.decisionLabelled.meanRegretMs, 0).padStart(9),
    pct(evalMetrics.decisionLabelled.failureRate).padStart(8),
    pct(evalMetrics.decisionLabelled.top1HitRate).padStart(8),
    '|',
    fmt(evalMetrics.reliability.brier, 4).padStart(9),
    fmt(evalMetrics.reliability.spearman).padStart(7),
  ].join(' '))
}

console.log('\n=== 3b. paired vs default on the SAME eval buckets (labelled-only) ===')
console.log('variant                    | buckets wins losses ties | meanDelta signTestP')
for (const row of results.slice(1)) {
  const panel = panels.get(panelKey(row.variant)) ?? firstPanel
  const vSplit = splitBuckets(panel, trainRatio)
  const paired = pairedQuality(vSplit.eval, row.variant, defaultVariant, {
    deadOf, failurePenaltyMs: DEFAULT_FAILURE_PENALTY_MS, labelledOnly: true,
  })
  console.log([
    row.variant.name.padEnd(26), '|',
    String(paired.buckets).padStart(7),
    String(paired.wins).padStart(4),
    String(paired.losses).padStart(6),
    String(paired.ties).padStart(4), '|',
    fmt(paired.meanDeltaMs, 0).padStart(9),
    fmt(paired.signTestP, 3).padStart(10),
  ].join(' '))
}

const base = results[0]
console.log('\n=== 4. acceptance (eval must improve, not just train) ===')
for (const row of results.slice(1)) {
  const trainBetter = row.train.decisionLabelled.meanRegretMs < base.train.decisionLabelled.meanRegretMs
  const trainNotWorse = row.train.decisionLabelled.meanRegretMs <= base.train.decisionLabelled.meanRegretMs + 1e-9
  const evalBetter = row.eval.decisionLabelled.meanRegretMs < base.eval.decisionLabelled.meanRegretMs
  const failOk = row.eval.decisionLabelled.failureRate <= base.eval.decisionLabelled.failureRate + 1e-9
  const verdict = trainBetter && evalBetter && failOk
    ? 'ACCEPT candidate'
    : !trainBetter && trainNotWorse && evalBetter && failOk
      ? 'eval-only gain (train tie; sample too small alone)'
      : trainBetter && !evalBetter ? 'REJECT (train-only gain)' : 'no eval gain'
  console.log(`${row.variant.name.padEnd(26)} ${verdict}`)
}

// ---------------------------------------------------------------------------
// 5. Shadow decision log: the TRUE candidate set the router scored.
// Absent log = nothing recorded yet (the feature is new); this section then
// says so instead of pretending to have evidence.
// ---------------------------------------------------------------------------
const decisionsPath = arg('decisions', join(dir, DECISION_LOG_FILE))
const decisions = readDecisionLog(decisionsPath)
console.log('\n=== 5. shadow decision log (true candidate sets) ===')
console.log(`file=${decisionsPath} decisions=${decisions.length}`)
if (decisions.length === 0) {
  console.log('no decision log yet: the router has not recorded any decision on this install.')
  console.log('it is written automatically to the ledger directory; re-run after traffic accumulates.')
} else {
  const decisionPanel = buildDecisionPanel(decisions, rows, { labelMs: labelHours * HOUR })
  const dSplit = splitBuckets(decisionPanel, trainRatio)
  const candidates = decisionPanel.flatMap(d => d.hops).length
  const labelledCandidates = decisionPanel.flatMap(d => d.hops).filter(h => h.label).length
  console.log(`decisions=${decisionPanel.length} candidates=${candidates} labelled=${labelledCandidates} (${pct(labelledCandidates / (candidates || 1))}) window=${labelHours}h`)
  console.log('note: non-chosen candidates are labelled by OTHER requests using the same hop,')
  console.log('      not by a counterfactual run: this measures prediction, not causal regret.')

  const recorded = { name: 'recorded', recorded: true, kind: 'hardFail', worstShare: 0.6 }
  for (const [sliceName, slice] of Object.entries({ train: dSplit.train, eval: dSplit.eval })) {
    const q = decisionLogQuality(slice, recorded)
    const p = decisionPredictionQuality(slice, recorded)
    console.log(`[${sliceName}] decisions: evaluated=${q.evaluated}/${q.decisions} top1=${pct(q.top1HitRate)} random=${pct(q.randomBaseline)} meanRegret=${fmt(q.meanRegretMs, 0)}ms chosenFail=${pct(q.failureRate)}`)
    console.log(`[${sliceName}] prediction: n=${p.samples} brier=${fmt(p.brier, 4)} rho(success)=${fmt(p.spearmanSuccess)} rho(ttft)=${fmt(p.spearmanTtft)} meanScore=${fmt(p.meanScore)} meanReal=${fmt(p.meanSuccess)}`)
  }
  console.log('\ndecision variant A/B on the eval slice (same decisions, re-aggregated):')
  console.log('variant                    | evalRegret evalFail top1  | rho(success)')
  for (const variant of [{ ...recorded }, ...variants()]) {
    const q = decisionLogQuality(dSplit.eval, variant)
    const p = decisionPredictionQuality(dSplit.eval, variant)
    console.log([
      variant.name.padEnd(26),
      '|',
      fmt(q.meanRegretMs, 0).padStart(10),
      pct(q.failureRate).padStart(8),
      pct(q.top1HitRate).padStart(8),
      '|',
      fmt(p.spearmanSuccess).padStart(7),
    ].join(' '))
  }
}

console.log(`\nelapsed=${((Date.now() - startedAt) / 1000).toFixed(1)}s`)
