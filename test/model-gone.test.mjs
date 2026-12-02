/**
 * Regression tests for permanent account×model unavailability (task-3).
 *
 * Real ledger evidence (148,561 rows, 27,446 failures, 2026-11-23..12-02):
 *   5764  PI_AI_ERROR      410 {"type":"ModelDeprecated","message":"Model ... has been deprecated..."}
 *   ~11k  INVALID_REQUEST  400 {"type":"server_error","message":"Model ... isn't included in <plan>"}
 * Both used to fall through P1 into P4 UNKNOWN with affectsModelHealth=false,
 * so a dead route kept its health and stayed in the candidate pool forever.
 *
 * The fix must classify them OFFLINE (affectsModelHealth=true, retryable=false)
 * so the existing OFFLINE_THRESHOLD=3 streak reaches HEALTH.DEPRECATED, while
 * the P0 request-shape branches keep winning over the new message fingerprint.
 *
 * Pure module, plain node:
 *   node --test test/model-gone.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  HEALTH, FAILURE_KIND, registryKey, classifyFailure, updateHealth, healthOf,
} from '../lib/availability.js'

const KEY = { provider: 'route-a', modelId: 'model-x' }

/** The four real upstream bodies from the task board, verbatim. */
const REAL = {
  notInPlan: {
    code: 'INVALID_REQUEST',
    message: '400: {"type":"server_error","message":"Model hy4-flash-free isn\'t included in OpenCode Go."}',
  },
  deprecated410: {
    code: 'PI_AI_ERROR',
    message: '410: {"type":"ModelDeprecated","message":"Model hungerg-free has been deprecated."}',
  },
  missingSession: {
    code: 'INVALID_REQUEST',
    message: '400: {"type":"MissingSessionID","message":"Request is missing x-opencode-session"}',
  },
  paramCompat: {
    code: 'INVALID_REQUEST',
    message: '400: invalid parameter max_completion_tokens',
  },
}

test('real message 1: "isn\'t included in <plan>" is OFFLINE, not UNKNOWN', () => {
  const verdict = classifyFailure(REAL.notInPlan)
  assert.equal(verdict.kind, FAILURE_KIND.OFFLINE)
  assert.equal(verdict.affectsModelHealth, true)
  assert.equal(verdict.retryable, false)
})

test('real message 2: 410 ModelDeprecated is OFFLINE without an id list', () => {
  const verdict = classifyFailure(REAL.deprecated410)
  assert.equal(verdict.kind, FAILURE_KIND.OFFLINE)
  assert.equal(verdict.affectsModelHealth, true)
  assert.equal(verdict.retryable, false)
})

test('real message 3: MissingSessionID keeps P0 SESSION_HEADER priority', () => {
  const verdict = classifyFailure(REAL.missingSession)
  assert.equal(verdict.kind, FAILURE_KIND.SESSION_HEADER)
  assert.equal(verdict.affectsModelHealth, false)
})

test('real message 4: a bare 400 parameter error keeps P0 PARAM_COMPAT priority', () => {
  const verdict = classifyFailure(REAL.paramCompat)
  assert.equal(verdict.kind, FAILURE_KIND.PARAM_COMPAT)
  assert.equal(verdict.affectsModelHealth, false)
})

test('410 is in the model-absent family: with an id list it can remap instead', () => {
  const renamed = classifyFailure(
    { code: '410' },
    { currentIdList: ['model-x'], requestedId: 'model-x-free' },
  )
  assert.equal(renamed.kind, FAILURE_KIND.RENAMED)
  assert.equal(renamed.retryable, false)
})

test('model-gone fingerprints: plan / deprecation / access / plan-scope variants', () => {
  for (const message of [
    "Model abc-free isn't included in Some Plan.",
    'Model abc-free is not included in Some Plan.',
    'Model abc-free has been deprecated. Use xyz instead.',
    '{"type":"ModelDeprecated"}',
    'no access to model abc',
    'no access to this model',
    'Model abc is not available in your plan',
    'not available in your subscription',
    'Model abc-1 was not found',
    'model abc does not exist',
    'Model abc has been decommissioned',
  ]) {
    const verdict = classifyFailure({ code: 'INVALID_REQUEST', message })
    assert.equal(verdict.kind, FAILURE_KIND.OFFLINE, message)
    assert.equal(verdict.affectsModelHealth, true, message)
    assert.equal(verdict.retryable, false, message)
  }
})

test('a 410 status inside the message text is Gone even without a body fingerprint', () => {
  for (const message of [
    '410: {"type":"server_error","message":"gone"}',
    'HTTP 410 Gone',
    'upstream responded (410)',
    'status: 410',
  ]) {
    const verdict = classifyFailure({ code: 'PI_AI_ERROR', message })
    assert.equal(verdict.kind, FAILURE_KIND.OFFLINE, message)
    assert.equal(verdict.affectsModelHealth, true, message)
  }
})

test('the bare 410 rule does not fire on digits inside ids or counts', () => {
  for (const message of [
    'model-410 returned bad JSON',
    'request had 1410 tokens',
    'model 410-turbo is temporarily unavailable',
  ]) {
    const verdict = classifyFailure({ code: 'PI_AI_ERROR', message })
    assert.equal(verdict.kind, FAILURE_KIND.UNKNOWN, message)
    assert.equal(verdict.affectsModelHealth, false, message)
  }
})

test('the fingerprint does not swallow generic 400 / transient wording', () => {
  for (const message of [
    'bad request',
    'invalid request body',
    'unsupported reasoning effort',
    'tool "not_found" is not supported by this route',
    'model is temporarily unavailable',
    'the tool name was not found in the request',
  ]) {
    const verdict = classifyFailure({ code: 'INVALID_REQUEST', message })
    assert.equal(verdict.kind, FAILURE_KIND.UNKNOWN, message)
    assert.equal(verdict.affectsModelHealth, false, message)
  }
})

test('the fingerprint does not fire on request-field wording that mentions no model', () => {
  // These are PARAM_COMPAT-class problems: "deprecated"/"not included" applied
  // to a request field must never kill the model's health.
  for (const message of [
    'the store parameter has been deprecated',
    'field "temperature" is not included in the request body',
    'legacy sampling options have been deprecated',
  ]) {
    const verdict = classifyFailure({ code: 'INVALID_REQUEST', message })
    assert.equal(verdict.kind, FAILURE_KIND.UNKNOWN, message)
    assert.equal(verdict.affectsModelHealth, false, message)
  }
})

test('a symbolic UNKNOWN_MODEL still needs the id list (text-inferred code)', () => {
  // inferCodeFromMessage() maps "not supported" -> UNKNOWN_MODEL; without an id
  // list that must stay UNKNOWN instead of demoting a live model to OFFLINE.
  const withoutList = classifyFailure({ code: 'UNKNOWN_MODEL', message: 'feature not supported' })
  assert.equal(withoutList.kind, FAILURE_KIND.UNKNOWN)
  assert.equal(withoutList.affectsModelHealth, false)

  const withList = classifyFailure(
    { code: 'UNKNOWN_MODEL' },
    { currentIdList: ['other-model'], requestedId: 'gone-model' },
  )
  assert.equal(withList.kind, FAILURE_KIND.OFFLINE)
})

test('one conclusive model-gone failure immediately drives the route to HEALTH.DEPRECATED', () => {
  // The 410 status inside the message text (HTTP_410_RE) is conclusive: one
  // failure IS the answer, the 3-streak wait only wasted two dead attempts.
  let registry = {}
  const record = updateHealth(registry, { ...KEY, failure: REAL.deprecated410 })
  registry = { [registryKey(KEY)]: record }
  assert.equal(record.health, HEALTH.DEPRECATED)
  assert.equal(record.failureKinds[FAILURE_KIND.OFFLINE], 1)
  assert.equal(healthOf(registry, KEY).health, HEALTH.DEPRECATED)
})

test('2 model-gone failures are not yet enough (threshold stays 3)', () => {
  // Both messages carry the real 410 status inside the text (HTTP_410_RE), so
  // each verdict is CONCLUSIVE and deprecates on the first failure now. To
  // exercise the retained 3-streak rule this test uses a symbolic
  // UNKNOWN_MODEL WITHOUT an id list… which stays UNKNOWN (no demotion at all).
  // The streak-based path is instead pinned through the text-inferred code WITH
  // an id list below: three UNKNOWN_MODEL failures -> DEPRECATED, two -> not.
  let registry = {}
  let record
  for (let i = 0; i < 2; i++) {
    record = updateHealth(registry, {
      ...KEY,
      failure: { code: 'UNKNOWN_MODEL', message: 'unknown model' },
      currentIdList: ['unrelated-model'],
    })
    registry = { [registryKey(KEY)]: record }
  }
  assert.notEqual(record.health, HEALTH.DEPRECATED,
    'a text-inferred UNKNOWN_MODEL needs the full 3-streak before demotion')
  assert.equal(record.failureKinds[FAILURE_KIND.OFFLINE], 2)

  record = updateHealth(registry, {
    ...KEY,
    failure: { code: 'UNKNOWN_MODEL', message: 'unknown model' },
    currentIdList: ['unrelated-model'],
  })
  registry = { [registryKey(KEY)]: record }
  assert.equal(record.health, HEALTH.DEPRECATED, 'the 3rd streak failure demotes')
})

test('a request-shape failure never enters the model health ledger', () => {
  let registry = {}
  let record
  for (let i = 0; i < 5; i++) {
    record = updateHealth(registry, { ...KEY, failure: REAL.missingSession })
    registry = { [registryKey(KEY)]: record }
  }
  assert.equal(record.health, HEALTH.UNKNOWN)
  assert.equal(record.failureKinds[FAILURE_KIND.SESSION_HEADER], 5)
})
