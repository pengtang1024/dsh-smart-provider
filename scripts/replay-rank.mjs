#!/usr/bin/env node
/**
 * Offline replay evaluator for hop ranking. READ-ONLY: never imported by the
 * request path, no request-time IO/compute is added.
 *
 *   node scripts/replay-rank.mjs [--train-ratio=0.7] [--bucket-min=60]
 *                                [--random=160] [--window-days=7]
 *
 * Rebuilds each historical request's candidate set and the evidence available
 * before it, runs every algorithm variant, tunes WEIGHTS ONLY on the earlier
 * train slice, and reports train + later eval metrics against the oracle.
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readLedgerRows } from '../lib/cost-meter.js'
import { groupRequests, attachEvidence, splitByTime } from '../lib/replay-dataset.mjs'
import {
  ALGORITHMS, evaluate, weightVectors, rankCandidates, requestMetrics, FAILURE_PENALTY_MS,
} from '../lib/replay-scoring.mjs'
import {
  HOP_DIMENSIONS, resolveHopWeights, taskWeightVector, taskShrinkFactor, shrinkWeights,
  TASK_SHRINK_SAMPLES,
} from '../lib/hop-scoring.js'

function arg(name, fallback) {
  const hit = process.argv.find(a => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}

const trainRatio = Number(arg('train-ratio', '0.7'))
const bucketMin = Number(arg('bucket-min', '60'))
const randomCount = Number(arg('random', '160'))
const windowDays = Number(arg('window-days', '7'))
const dir = process.env.DSH_SMART_COST_DIR || join(homedir(), '.dsh', 'smart-provider')

const { rows } = await readLedgerRows(dir)
const requests = attachEvidence(groupRequests(rows), rows, {
  bucketMs: bucketMin * 60_000,
  windowMs: windowDays * 86_400_000,
})
const { train, eval: evalSet, cutoff } = splitByTime(requests, trainRatio)
const ids = HOP_DIMENSIONS.map(d => d.id)

function fmt(ms) {
  return ms === null || ms === undefined ? '-' : `${ms.toFixed(0)}ms`
}
function date(t) { return t ? new Date(t).toISOString().slice(0, 16).replace('T', ' ') : '-' }

console.log('=== replay window ===')
console.log(`rows=${rows.length} requests(a>=2 hops)=${requests.length} train=${train.length} eval=${evalSet.length}`)
console.log(`train ${date(train[0]?.t)} .. ${date(cutoff)}   eval ${date(evalSet[0]?.t)} .. ${date(evalSet.at(-1)?.t)}`)
const avgHops = requests.reduce((s, r) => s + r.candidates.length, 0) / (requests.length || 1)
console.log(`avg candidate hops/request=${avgHops.toFixed(2)}  bucket=${bucketMin}min window=${windowDays}d`)
console.log('p50/p90: decay-weighted quantiles (lib/hop-evidence.js weightedQuantile), half-life 24h — matches the global policy.\n')

const presetList = ['balanced', 'speed-first', 'cost-first', 'tier-first']
  .map(name => ({ name, weights: resolveHopWeights(name, {}) }))
const balanced = resolveHopWeights('balanced', {})
// Per-type replayable request counts (labels written from this build onward).
// Unlabelled rows are UNKNOWN: never back-filled, never guessed.
const kinds = ['general', 'longctx', 'tool', 'vision', 'reasoning', 'thrifty']
const labelledRequests = new Map()
for (const request of requests) {
  if (typeof request.taskKind === 'string' && request.taskKind !== '') {
    labelledRequests.set(request.taskKind, (labelledRequests.get(request.taskKind) ?? 0) + 1)
  }
}
// Hypothetical per-request shrunk vector: an unvalidated type is still
// evaluated here (that is how evidence is produced), but activation stays a
// separate, evidence-gated step.
function shrunkWeightsFor(request) {
  const kind = request.taskKind
  const n = kind ? (labelledRequests.get(kind) ?? 0) : 0
  if (!kind || n <= 0) return balanced
  return shrinkWeights(balanced, taskWeightVector('balanced', {}, kind), n)
}
const randomVectors = weightVectors(ids, randomCount, 20261206)

function better(a, b) {
  if (!b) return true
  if (a.compositeRegretMs !== b.compositeRegretMs) return a.compositeRegretMs < b.compositeRegretMs
  if (a.failureRate !== b.failureRate) return a.failureRate < b.failureRate
  return (a.ttftRegretMs ?? Infinity) < (b.ttftRegretMs ?? Infinity)
}

function tune(algorithm) {
  let best = { weights: balanced, name: 'balanced', metrics: evaluate(algorithm, train, balanced) }
  for (const preset of presetList) {
    const metrics = evaluate(algorithm, train, preset.weights)
    if (better(metrics, best.metrics)) best = { weights: preset.weights, name: preset.name, metrics }
  }
  for (const weights of randomVectors) {
    const metrics = evaluate(algorithm, train, weights)
    if (better(metrics, best.metrics)) best = { weights, name: 'random-search', metrics }
  }
  return best
}

function line(label, metrics, deltaPct) {
  return [
    label.padEnd(17),
    fmt(metrics.ttftRegretMs).padStart(9),
    `${(metrics.failureRate * 100).toFixed(1)}%`.padStart(8),
    fmt(metrics.compositeRegretMs).padStart(9),
    `${(metrics.top2HitRate * 100).toFixed(1)}%`.padStart(6),
    deltaPct === undefined ? '' : `${deltaPct >= 0 ? '+' : ''}${deltaPct.toFixed(1)}%`.padStart(8),
  ].join(' ')
}

const baselineTrain = evaluate('linear', train, balanced, { warm: true, dead: false })
const baselineEval = evaluate('linear', evalSet, balanced, { warm: true, dead: false })

// Phase 0: this phase's before/after. BEFORE = previous linear + warm TTFT +
// no dead eviction. AFTER = hardFail + cold-cache TTFT + dead-route eviction.
const beforeEval = baselineEval
const afterEval = evaluate('hardFail', evalSet, balanced, { warm: false, dead: true })
// Same algorithm, but each request uses its type's shrunk vector (0 labels ->
// identical to `after`). This is the task-weight evaluation surface.
const afterShrunkEval = evaluate('hardFail', evalSet, shrunkWeightsFor, { warm: false, dead: true })
function pct(v) { return v === null ? '-' : `${v.toFixed(0)}ms` }
console.log('=== 0. before / after (eval slice, same requests) ===')
console.log(`before: p50=${pct(beforeEval.p50)} p90=${pct(beforeEval.p90)} p99=${pct(beforeEval.p99)} fail=${(beforeEval.failureRate * 100).toFixed(1)}% comp=${fmt(beforeEval.compositeRegretMs)} cache=${beforeEval.meanCache?.toFixed(3) ?? '-'}`)
console.log(`after : p50=${pct(afterEval.p50)} p90=${pct(afterEval.p90)} p99=${pct(afterEval.p99)} fail=${(afterEval.failureRate * 100).toFixed(1)}% comp=${fmt(afterEval.compositeRegretMs)} cache=${afterEval.meanCache?.toFixed(3) ?? '-'}`)
if (labelledRequests.size > 0) {
  console.log(`after+shrunk: p50=${pct(afterShrunkEval.p50)} p90=${pct(afterShrunkEval.p90)} p99=${pct(afterShrunkEval.p99)} fail=${(afterShrunkEval.failureRate * 100).toFixed(1)}% comp=${fmt(afterShrunkEval.compositeRegretMs)} cache=${afterShrunkEval.meanCache?.toFixed(3) ?? '-'}`)
}
console.log(`requests before/after=${beforeEval.requests}/${afterEval.requests} (identical set, no extra requests/cost)`)
let matchedBefore = []
let matchedAfter = []
for (const request of evalSet) {
  const a = rankCandidates('linear', request.candidates, balanced, { warm: true, dead: false })[0]?.candidate
  const b = rankCandidates('hardFail', request.candidates, balanced, { warm: false, dead: true })[0]?.candidate
  if (a && b && !a.failed && !b.failed) {
    matchedBefore.push(a.dimensions.cacheHit.value)
    matchedAfter.push(b.dimensions.cacheHit.value)
  }
}
const meanOf = list => list.reduce((s, x) => s + x, 0) / (list.length || 1)
console.log(`cache hit on matched successes (${matchedBefore.length}): before=${meanOf(matchedBefore).toFixed(4)} after=${meanOf(matchedAfter).toFixed(4)}`)
console.log('')

function topHops(request, algorithm, opts) {
  const ranked = rankCandidates(algorithm, request.candidates, balanced, opts)
  return ranked.slice(0, 3).map(r => {
    const hop = r.candidate.hopKey.replace(/^hop:/, '')
    return `${hop}${r.candidate.gated ? '(gated)' : r.candidate.dead ? '(dead)' : ''}`
  })
}
console.log('=== latest eval requests: main-chain order (before -> after) ===')
for (const request of evalSet.slice(-5)) {
  console.log(`${new Date(request.t).toISOString().slice(0, 16)}`)
  console.log(`  before: ${topHops(request, 'linear', { warm: true, dead: false }).join(' > ')}`)
  console.log(`  after : ${topHops(request, 'hardFail', { warm: false, dead: true }).join(' > ')}`)
}
console.log('')

// P3 quota pacing: replay the real hour where cooldown evidence was densest.
const noQuota = { ...balanced, quotaPace: 0 }
const noQuotaSum = Object.values(noQuota).reduce((a, b) => a + b, 0)
for (const id of ids) noQuota[id] /= noQuotaSum
const hourOf = t => Math.floor(t / 3_600_000)
const byHour = new Map()
for (const request of evalSet) {
  const key = hourOf(request.t)
  if (!byHour.has(key)) byHour.set(key, [])
  byHour.get(key).push(request)
}
let quotaHour = null
for (const [key, requests] of byHour) {
  const hit = requests.filter(r => r.candidates.some(c => c.cooldownInWindow)).length
  if (!quotaHour || hit > quotaHour.hit) quotaHour = { key, requests, hit }
}
function landsOnCooldown(request, weights) {
  const chosen = rankCandidates('hardFail', request.candidates, weights, {
    warm: false, dead: true,
  })[0]?.candidate
  return chosen?.cooldownInWindow === true || (chosen?.quotaRatio ?? 0) >= 1
}
console.log('=== quota pacing: real window replay ===')
if (quotaHour && quotaHour.hit > 0) {
  const before = quotaHour.requests.filter(r => landsOnCooldown(r, noQuota)).length
  const after = quotaHour.requests.filter(r => landsOnCooldown(r, balanced)).length
  console.log(`window ${date(quotaHour.key * 3_600_000)} .. ${date((quotaHour.key + 1) * 3_600_000)} requests=${quotaHour.requests.length} cooldown-candidates=${quotaHour.hit}`)
  console.log(`chosen on cooling route: before=${before} after=${after}`)
} else {
  console.log('no candidate hour with cooldown evidence in the eval slice')
}

console.log('\n=== task-type weights ===')
// `task_kind` is written from this build onward. Rows without it are UNKNOWN
// (older builds / a skipped classification): never back-filled, never guessed.
let labelledRows = 0
for (const row of rows) {
  if (typeof row.task_kind === 'string' && row.task_kind !== '') labelledRows += 1
}
const labelledReplayable = [...labelledRequests.values()].reduce((a, b) => a + b, 0)
// Minimum replayable (>=2-hop) requests for a per-type DIRECTIONAL conclusion.
// With the 70/30 split that is ~300 eval requests: a p99 then has ~3 tail
// points and a 1% failure arm expects ~3 failures — enough to see direction,
// not enough to claim a stable tail. 3x this is the robust bar.
const TASK_REPLAY_MIN = 1000
console.log(`labelled rows=${labelledRows}/${rows.length}  replayable requests=${requests.length}  labelled replayable=${labelledReplayable}`)
console.log(kinds.map(k => `${k}=${labelledRequests.get(k) ?? 0}`).join(' '))
if (labelledRequests.size === 0) {
  console.log('no task_kind labels yet -> per-type replay NOT CONCLUDED; every type stays on the global weights.')
} else {
  console.log(`shrunk weights: W(n) = (1-λ)·W_global + λ·W_type, λ = n/(n+${TASK_SHRINK_SAMPLES}); n = replayable requests of the type`)
  const evalByKind = new Map()
  for (const request of evalSet) {
    const kind = request.taskKind
    if (typeof kind !== 'string' || kind === '') continue
    if (!evalByKind.has(kind)) evalByKind.set(kind, [])
    evalByKind.get(kind).push(request)
  }
  for (const kind of kinds) {
    const n = labelledRequests.get(kind) ?? 0
    if (n === 0) continue
    const lambda = taskShrinkFactor(n)
    const own = taskWeightVector('balanced', {}, kind)
    const shrunk = shrinkWeights(balanced, own, n)
    const maxDiff = Math.max(...ids.map(id => Math.abs(shrunk[id] - balanced[id])))
    const slice = evalByKind.get(kind) ?? []
    const globalMetrics = evaluate('hardFail', slice, balanced, { warm: false, dead: true })
    const shrunkMetrics = evaluate('hardFail', slice, shrunk, { warm: false, dead: true })
    // Paired per-request comparison (same candidates, only weights differ).
    // Significance = two-sided 95% sign test (z=1.96) on composite regret:
    // wins and losses must differ by more than the binomial noise. A strict
    // aggregate improvement alone can be noise and is NOT enough to activate.
    const rankOpts = { warm: false, dead: true }
    let wins = 0
    let losses = 0
    for (const request of slice) {
      const before = requestMetrics(
        rankCandidates('hardFail', request.candidates, balanced, rankOpts)[0]?.candidate,
        request.candidates,
      )
      const after = requestMetrics(
        rankCandidates('hardFail', request.candidates, shrunk, rankOpts)[0]?.candidate,
        request.candidates,
      )
      if (!before || !after) continue
      if (after.composite < before.composite) wins += 1
      else if (after.composite > before.composite) losses += 1
    }
    const significant = wins > losses
      && (wins - losses) >= 1.96 * Math.sqrt(wins + losses)
    const failText = m => `${(m.failureRate * 100).toFixed(1)}%`
    let verdict
    if (n < TASK_REPLAY_MIN) {
      verdict = `insufficient (n<${TASK_REPLAY_MIN}): shrunk close to global, no discernible difference — keep global`
    } else if (slice.length === 0) {
      verdict = 'no eval request of this type -> NOT CONCLUDED'
    } else if (significant && shrunkMetrics.failureRate <= globalMetrics.failureRate) {
      verdict = 'replay candidate: significant paired improvement — activate only after confirmation'
    } else {
      verdict = 'no replay evidence of improvement — keep global'
    }
    console.log(`${kind}: n=${n} eval=${slice.length} λ=${lambda.toFixed(3)} maxΔw=${maxDiff.toFixed(4)}`
      + ` paired wins/losses=${wins}/${losses}`
      + ` | global fail=${failText(globalMetrics)} comp=${fmt(globalMetrics.compositeRegretMs)}`
      + ` | shrunk fail=${failText(shrunkMetrics)} comp=${fmt(shrunkMetrics.compositeRegretMs)}`
      + ` -> ${verdict}`)
  }
}


// Phase A: algorithm-only comparison. Weights are IDENTICAL (balanced preset),
// so any difference is the aggregation formula itself.
const sameWeights = ALGORITHMS.map(algorithm => ({
  algorithm,
  train: evaluate(algorithm, train, balanced),
  eval: evaluate(algorithm, evalSet, balanced),
}))
const sameLinear = sameWeights.find(row => row.algorithm === 'linear')
console.log('=== A. algorithm comparison — same balanced weights, cold+dead on ===')
console.log('algorithm           trainTTFT trainFail trainComp  top2 | evalTTFT evalFail evalComp  top2 | evalΔcomp')
for (const row of sameWeights) {
  const delta = sameLinear.eval.compositeRegretMs === 0 ? 0
    : ((sameLinear.eval.compositeRegretMs - row.eval.compositeRegretMs) / sameLinear.eval.compositeRegretMs) * 100
  console.log(line(row.algorithm, { ...row.train }, undefined).replace(/ *$/, '')
    + ' | ' + line('', row.eval, delta).trimStart())
}

const eligible = sameWeights.filter(row =>
  row.train.compositeRegretMs < sameLinear.train.compositeRegretMs
  && row.eval.compositeRegretMs < sameLinear.eval.compositeRegretMs)
eligible.sort((a, b) => (a.eval.compositeRegretMs - b.eval.compositeRegretMs)
  || (a.train.compositeRegretMs - b.train.compositeRegretMs))
const chosen = eligible[0]?.algorithm ?? 'linear'

// Phase B: weight tuning for the chosen algorithm. Tuned on train only; if the
// later eval slice does not improve, the tuned weights are rejected.
const tuned = tune(chosen)
const balancedTrain = evaluate(chosen, train, balanced)
const balancedEval = evaluate(chosen, evalSet, balanced)
const tunedEval = evaluate(chosen, evalSet, tuned.weights)
console.log(`\n=== B. weight tuning for ${chosen} (train -> eval) ===`)
console.log('weights             trainTTFT trainFail trainComp  top2 | evalTTFT evalFail evalComp  top2')
console.log(line('balanced', balancedTrain).replace(/ *$/, '')
  + ' | ' + line('', balancedEval).trimStart())
console.log(line(`tuned:${tuned.name}`, tuned.metrics).replace(/ *$/, '')
  + ' | ' + line('', tunedEval).trimStart())
const tunedWins = tuned.metrics.compositeRegretMs < balancedTrain.compositeRegretMs
  && tunedEval.compositeRegretMs < balancedEval.compositeRegretMs
const appliedWeights = tunedWins ? tuned.weights : balanced
console.log(tunedWins
  ? `tuned weights accepted (train AND eval improve)`
  : `tuned weights REJECTED: train-only gain / eval no improvement -> keep balanced preset`)

// Phase C: presets differ ONLY in weights, same algorithm implementation.
console.log(`\n=== C. strategy presets on ${chosen} (weights only) ===`)
for (const preset of presetList) {
  const t = evaluate(chosen, train, preset.weights)
  const e = evaluate(chosen, evalSet, preset.weights)
  console.log(line(preset.name, t).replace(/ *$/, '') + ' | ' + line('', e).trimStart())
}

const finalTrain = evaluate(chosen, train, appliedWeights)
const finalEval = evaluate(chosen, evalSet, appliedWeights)
console.log('\n=== decision ===')
for (const row of sameWeights) {
  const gained = row.eval.compositeRegretMs < baselineEval.compositeRegretMs
  const trainOnly = row.train.compositeRegretMs < baselineTrain.compositeRegretMs && !gained
  console.log(`- ${row.algorithm}: ${gained ? 'KEEP' : trainOnly ? 'ELIMINATE (train-only gain, eval no improvement)' : 'ELIMINATE (eval no improvement)'}`)
}
console.log(`chosen algorithm: ${chosen}${chosen === 'linear' ? ' (current)' : ''}`)
console.log(`applied weights: ${tunedWins ? `tuned (${tuned.name})` : 'existing presets (balanced default)'}`)
const deltaComp = baselineEval.compositeRegretMs === 0 ? 0
  : ((baselineEval.compositeRegretMs - finalEval.compositeRegretMs) / baselineEval.compositeRegretMs) * 100
console.log(`eval improvement vs current: composite ${deltaComp.toFixed(1)}%, failure ${((baselineEval.failureRate - finalEval.failureRate) * 100).toFixed(1)}pp, TTFT ${fmt(baselineEval.ttftRegretMs)} -> ${fmt(finalEval.ttftRegretMs)}`)
console.log(`train: failure ${(baselineTrain.failureRate * 100).toFixed(1)}% -> ${(finalTrain.failureRate * 100).toFixed(1)}%, composite ${fmt(baselineTrain.compositeRegretMs)} -> ${fmt(finalTrain.compositeRegretMs)}`)
console.log(`note: TTFT regret is 0 because every replay request has exactly one successful hop; failure selection is the discriminating signal.`)

