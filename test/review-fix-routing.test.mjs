/**
 * review-fix-routing: wiring guards for confirmed routing/billing findings.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { classifyTask, derivePosition, projectModelForPosition, rankRoutesForTask } from '../lib/routing.js'
import { classifyFailure } from '../lib/availability.js'
import { freeSignal, registryFreeBilling } from '../lib/free-policy.js'
import { createProbe } from '../lib/probe.js'
import { createAccountHealthRegistry, releaseHalfOpen, ACCOUNT_STATES } from '../lib/account-health.js'

const PKG = join(dirname(fileURLToPath(import.meta.url)), '..')
const src = name => readFileSync(join(PKG, name), "utf8")
const adapterSrc = src("lib/adapter.js")
const cut = (text, from, to) => {
  const a = text.indexOf(from)
  const b = text.indexOf(to, a)
  assert.notEqual(a, -1, 'missing start marker: ' + from)
  assert.notEqual(b, -1, 'missing end marker: ' + to)
  return text.slice(a, b)
}

test('F1: real Host model shape projects to position tags and changes task order', () => {
  const hostModel = {
    id: 'alpha', name: 'Alpha Pro',
    reasoning: { efforts: ['low', 'high'] },
    context: { contextWindow: 200000 },
    inputModalities: ['text', 'image'],
  }
  const projected = projectModelForPosition(hostModel)
  const derived = derivePosition(projected)
  for (const tag of ['reasoning', 'longctx', 'vision', 'tool', 'general']) {
    assert.ok(derived.tags.includes(tag), 'missing ' + tag)
  }
  assert.match(adapterSrc, /projectModelForPosition\(info\)/)
  assert.match(adapterSrc, /derivePosition\(projected,/)
  const positions = new Map([
    ['alpha', { tags: derived.tags }],
    ['beta', { tags: derivePosition(projectModelForPosition({ id: 'beta', tool: false })).tags }],
  ])
  for (const kind of ['reasoning', 'vision', 'tool']) {
    const task = classifyTask({ model: 'smart+' + kind })
    assert.equal(task.kind, kind)
    assert.deepEqual(rankRoutesForTask(task, positions, ['beta', 'alpha']), ['alpha', 'beta'],
      kind + ' task must rank the capable hop first')
  }
})

test('F2: request-derived chain feeds speed-first the same TTFT evidence', () => {
  const block = cut(adapterSrc, '#deriveEvidenceChain() {', '#isConclusivelyDeadHop(hop)')
  assert.match(block, /readSpeedEvidence/, 'TTFT evidence must be read')
  assert.match(block, /ttftFor,/, "ttftFor must reach buildAutoChain")
  assert.match(block, /implicitAccountId\(hop\.provider, hop\.model\)/, 'same hop key as the pool')
})

test('F3: probe verdicts follow a replaced availability registry', async () => {
  const runtime = { stream: () => (async function* () {
    yield { type: 'usage', usage: { cost: 0, billingSource: 'free' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }()) }
  const before = {}
  const after = {}
  const probe = createProbe({ runtime, availabilityRegistry: before, cacheFile: '' })
  assert.equal(typeof probe.setAvailabilityRegistry, 'function')
  const first = await probe.probeModels([{ provider: 'p', model: 'm' }])
  assert.equal(first.results[0].verdict, 'free')
  assert.ok(Object.keys(before).length > 0, 'verdict must land in the captured registry')
  probe.setAvailabilityRegistry(after)
  probe.invalidate()
  await probe.probeModels([{ provider: 'p', model: 'm' }])
  assert.ok(Object.keys(after).length > 0, 'verdict must follow the new registry')
})

test('F4: releaseHalfOpen returns one permit on top of the current value, capped by config', () => {
  const registry = createAccountHealthRegistry({ halfOpenPermits: 3 })
  const record = {
    accountId: 'a', state: ACCOUNT_STATES.HALF_OPEN, streak: 0,
    samples: { success: 0, failure: 0 }, halfOpenPermits: 1, updatedAt: 0,
  }
  registry.records.set('a', record)
  assert.equal(releaseHalfOpen(registry, 'a'), true)
  assert.equal(registry.records.get('a').halfOpenPermits, 2, 'current 1 -> 2, not a fixed 1')
  releaseHalfOpen(registry, 'a')
  assert.equal(registry.records.get('a').halfOpenPermits, 3, 'capped at the configured ceiling')
  releaseHalfOpen(registry, 'a')
  assert.equal(registry.records.get('a').halfOpenPermits, 3, 'never exceeds the ceiling')
})

test('F5: four providers with one thinking INVALID_REQUEST stop the fallback round', () => {
  let block = cut(adapterSrc, "export const FAILURE_MATRIX", "function requestSkipVerdict(")
  block = block.replace(/export (const|function)/g, '$1')
  const cooldowns = new Proxy({}, { get: () => 0 })
  const failureStrategy = new Function('COOLDOWN_MS', block + '\nreturn failureStrategy')(cooldowns)
  assert.equal(failureStrategy('INVALID_REQUEST').layer, 'request')
  const thinking = 'The `content[].thinking` in the thinking mode must be passed back to the API.'
  assert.equal(classifyFailure({ code: 'INVALID_REQUEST', message: thinking }).kind, 'PARAM_COMPAT')
  let closures = cut(adapterSrc, 'const isRequestShapeFailure =', 'if (attempts.length === 0)')
  const warnings = []
  const receiver = { logger: { warn: (...args) => warnings.push(args) } }
  const factory = new Function(
    'failureStrategy', 'classifyFailure', 'failureSignature',
    'FALLBACK_REPEAT_PROVIDERS', 'fallbackFailureProviders', 'inFallback',
    closures + '\nreturn { noteFallbackFailure }',
  )
  const api = factory.call(receiver, failureStrategy, classifyFailure,
    (code, msg) => code + '|' + msg.slice(0, 160), 4, new Map(), true)
  const stops = ['p1', 'p2', 'p3', 'p4'].map(p =>
    api.noteFallbackFailure('INVALID_REQUEST', thinking, p))
  assert.deepEqual(stops, [false, false, false, true], 'the 4th distinct provider stops')
  assert.equal(warnings.length, 1, 'exactly one early-stop warning')
})

test('P2-1: one freeSignal classifier serves UI, adapter and discovery', () => {
  const fn = new Function('freeSignal', 'priceForExact', 'registryFreeBilling',
    cut(adapterSrc, 'export function isFreeRoute(', 'export const FAILURE_MATRIX')
      .replace(/export function/g, 'function') + '\nreturn { isFreeRoute, declaredFreeEvidence }')
  const noPrice = () => ({ known: false, estimated: true, priceTier: "free" })
  const { isFreeRoute, declaredFreeEvidence } = fn(freeSignal, noPrice, registryFreeBilling)
  assert.equal(isFreeRoute('p', 'm'), false, 'no evidence: not free')
  assert.equal(isFreeRoute('p', 'm', undefined, { probeVerdict: 'free' }), true, 'measured probe')
  assert.equal(isFreeRoute('p', 'm', undefined, { priceMultiplier: 0 }), true, 'declared multiplier')
  assert.equal(isFreeRoute('p', 'm', undefined, { costModel: 'free' }), true, 'declared cost model')
  assert.equal(isFreeRoute('p', 'free-model'), true, 'weak name signal still counts in general')
  assert.equal(isFreeRoute('p', 'free-model', undefined, { requireReal: true }), false, 'C4 guard')
  const declared = declaredFreeEvidence({ priceMultiplier: 0.8, costModel: 'metered' },
    [{ provider: 'p', priceMultiplier: 0 }], 'p', 'free')
  assert.deepEqual(declared, { probeVerdict: 'free', multiplier: 0, priceMultiplier: 0, costModel: 'metered' })
  const indexSrc = src('index.js')
  assert.match(indexSrc, /isFreeRoute\(hop\.provider, hop\.model/)
  assert.match(indexSrc, /declaredFreeEvidence\(adapter\.ranking/)
})
