/**
 * Task-kind weight shrinkage (evidence-gated, sample-driven).
 *
 *   W(n) = (1 - λ)·W_global + λ·W_type,  λ = n / (n + 1000)
 *
 * A type moves only when it is evidence-activated AND its effective sample
 * count is large enough; tiny samples stay indistinguishable from global.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  resolveHopWeights, taskWeightVector, taskShrinkFactor, shrinkWeights, TASK_SHRINK_SAMPLES,
} from '../lib/hop-scoring.js'
import { countTaskSamples } from '../lib/task-weights.js'
import { normalizeRankingConfig } from '../lib/ranking.js'

function maxDiff(a, b) {
  return Math.max(...Object.keys(a).map(id => Math.abs((a[id] ?? 0) - (b[id] ?? 0))))
}

test('shrink factor is monotone in samples and anchored at 0 / 1000', () => {
  assert.equal(taskShrinkFactor(0), 0)
  const samples = [1, 10, 50, 200, 1000, 3000, 10000]
  const factors = samples.map(n => taskShrinkFactor(n))
  for (let i = 1; i < factors.length; i += 1) {
    assert.ok(factors[i] > factors[i - 1], 'λ must increase with n')
  }
  assert.ok(taskShrinkFactor(50) < 0.05, '50 samples barely move the vector')
  assert.ok(Math.abs(taskShrinkFactor(1000) - 0.5) < 1e-9, 'K is the half-influence point')
  assert.ok(taskShrinkFactor(3000) > 0.7)
  assert.equal(TASK_SHRINK_SAMPLES, 1000)
})

test('tiny samples stay effectively global even when the kind is active', () => {
  const global = resolveHopWeights('balanced', {})
  const own = taskWeightVector('balanced', {}, 'longctx')
  assert.ok(maxDiff(own, global) > 0.01, 'the unshrunk type vector really is different')

  const tiny = shrinkWeights(global, own, 10)
  assert.ok(maxDiff(tiny, global) < 0.01, '10 samples cannot move the weights')

  const active = resolveHopWeights('balanced', {}, 'longctx', {
    samples: 10, activeKinds: ['longctx'],
  })
  assert.ok(maxDiff(active, global) < 0.01, '10 samples: no discernible deviation')
  const sum = Object.values(active).reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(sum - 1) < 1e-9, 'still normalized')
})

test('no evidence / no activation means the global vector, regardless of samples', () => {
  const global = resolveHopWeights('balanced', {})
  // Default activation list is empty (no replay proof yet).
  assert.deepEqual(resolveHopWeights('balanced', {}, 'tool', { samples: 5000 }), global)
  // Not in the injected activation list.
  assert.deepEqual(resolveHopWeights('balanced', {}, 'tool', {
    samples: 5000, activeKinds: ['longctx'],
  }), global)
  // Unknown kinds never move either.
  assert.deepEqual(resolveHopWeights('balanced', {}, 'mystery', {
    samples: 5000, activeKinds: ['mystery'],
  }), global)
})

test('sufficient samples approach the type vector only when activated', () => {
  const global = resolveHopWeights('balanced', {})
  const own = taskWeightVector('balanced', {}, 'longctx')
  const shrunk = resolveHopWeights('balanced', {}, 'longctx', {
    samples: 5000, activeKinds: ['longctx'],
  })
  assert.ok(shrunk.cacheHit > global.cacheHit, 'cache weight moves toward longctx')
  assert.ok(maxDiff(shrunk, own) < maxDiff(global, own), 'closer to its own vector than global is')
  const sum = Object.values(shrunk).reduce((a, b) => a + b, 0)
  assert.ok(Math.abs(sum - 1) < 1e-9)
})

test('normalized ranking config keeps valid task samples and drops invalid ones', () => {
  const cfg = normalizeRankingConfig({ taskSamples: { tool: 1200, vision: 0, bad: -3, keep: '50' } })
  assert.deepEqual(cfg.taskSamples, { tool: 1200, keep: 50 })
  const none = normalizeRankingConfig({ taskSamples: { zero: 0 } })
  assert.equal('taskSamples' in none, false, 'no usable samples -> key absent (global weights)')
})

test('effective samples count only labelled >=2-hop requests', () => {
  const rows = [
    // request a: two hops, labelled tool -> counted once
    { request_id: 'a', actual_provider: 'p1', actual_model: 'm', failure_code: 'RATE_LIMIT' },
    { request_id: 'a', actual_provider: 'p2', actual_model: 'm', failure_code: null, task_kind: 'tool' },
    // request b: two hops but unlabelled -> unknown, not counted
    { request_id: 'b', actual_provider: 'p1', actual_model: 'm', failure_code: 'RATE_LIMIT' },
    { request_id: 'b', actual_provider: 'p3', actual_model: 'm', failure_code: null },
    // request c: labelled but single hop -> no ranking choice, not effective
    { request_id: 'c', actual_provider: 'p4', actual_model: 'm', failure_code: null, task_kind: 'vision' },
    // request d: two hops, labelled vision
    { request_id: 'd', actual_provider: 'p5', actual_model: 'm', failure_code: 'RATE_LIMIT' },
    { request_id: 'd', actual_provider: 'p6', actual_model: 'm', failure_code: null, task_kind: 'vision' },
  ]
  assert.deepEqual(countTaskSamples(rows), { tool: 1, vision: 1 })
})
