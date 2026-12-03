/**
 * Failure-matrix contract tests.
 *
 * Pins the single decision table that governs what happens AFTER a request
 * enters the smart routing chain: 401/403 auth, 429 rate limit, 5xx, timeout,
 * transport, stream interruption, empty response, user abort, model verdicts
 * and request-construction errors. The host's pre-switch compaction path is
 * out of scope and is not exercised here.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  FAILURE_MATRIX, failureStrategy, inferCodeFromMessage,
} from '../lib/adapter.js'
import {
  ACCOUNT_STATES, CREDENTIAL_KINDS, NON_RETRYABLE_KINDS, normalizeKind,
} from '../lib/health-taxonomy.js'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE

test('every matrix row carries the full decision tuple', () => {
  const layers = new Set(['account', 'model', 'request', 'none'])
  for (const [kind, row] of Object.entries(FAILURE_MATRIX)) {
    assert.ok(Array.isArray(row.codes) && row.codes.length > 0, `${kind} must list codes`)
    assert.ok(layers.has(row.layer), `${kind} has invalid layer ${row.layer}`)
    assert.equal(typeof row.cooldownMs, 'number', `${kind}.cooldownMs must be a number`)
    for (const flag of ['switchAccount', 'skipTarget', 'evidence', 'repeatStop']) {
      assert.equal(typeof row[flag], 'boolean', `${kind}.${flag} must be boolean`)
    }
    // A cooldown only makes sense for an account verdict that moves accounts.
    if (row.cooldownMs > 0) assert.equal(row.switchAccount, true, `${kind}: cooldown requires switchAccount`)
    // User cancellation must never trigger fallback or count as evidence.
    if (kind === 'ABORTED') {
      assert.equal(row.switchAccount, false)
      assert.equal(row.repeatStop, false)
      assert.equal(row.cooldownMs, 0)
    }
  }
})

test('each failure category maps to its intended strategy', () => {
  // 401/403 + credential-invalid -> account cooldown 24h, skip this target.
  for (const code of ['AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL']) {
    const s = failureStrategy(code)
    assert.equal(s.kind, 'AUTH', code)
    assert.equal(s.layer, 'account')
    assert.equal(s.cooldownMs, 24 * HOUR)
    assert.equal(s.switchAccount, true)
    assert.equal(s.skipTarget, true)
  }
  // 429 -> short account cooldown, move account, target stays reachable.
  assert.deepEqual(
    pick(failureStrategy('RATE_LIMIT')),
    { kind: 'RATE_LIMIT', layer: 'account', cooldownMs: MINUTE, switchAccount: true, skipTarget: false },
  )
  // 5xx / timeout / transport / stream interruption -> 5s jitter cooldown.
  for (const code of ['SERVER', 'TIMEOUT', 'TRANSPORT', 'STREAM_CLOSED']) {
    const s = failureStrategy(code)
    assert.equal(s.cooldownMs, 5 * 1000, code)
    assert.equal(s.switchAccount, true, code)
    assert.equal(s.skipTarget, false, code)
    assert.equal(s.evidence, true, code)
  }
  // Empty response -> no cooldown, but leave the hop and count for early stop.
  const empty = failureStrategy('EMPTY_RESPONSE')
  assert.equal(empty.cooldownMs, 0)
  assert.equal(empty.switchAccount, true)
  assert.equal(empty.repeatStop, true)
  // User abort -> terminal, no fallback, no evidence.
  const aborted = failureStrategy('ABORTED')
  assert.equal(aborted.switchAccount, false)
  assert.equal(aborted.repeatStop, false)
  // Model verdict -> skip the exact target, keep the account.
  for (const code of ['UNKNOWN_MODEL', 'RENAMED', 'OFFLINE', 'MODEL_UNSUPPORTED']) {
    const s = failureStrategy(code)
    assert.equal(s.layer, 'model', code)
    assert.equal(s.skipTarget, true, code)
    assert.equal(s.switchAccount, false, code)
    assert.equal(s.cooldownMs, 0, code)
  }
  // Request-construction errors -> best effort on another hop, no penalty.
  for (const code of ['SESSION_HEADER', 'PARAM_COMPAT', 'UNSUPPORTED_REASONING_EFFORT', 'INVALID_REQUEST']) {
    const s = failureStrategy(code)
    assert.equal(s.layer, 'request', code)
    assert.equal(s.cooldownMs, 0, code)
    assert.equal(s.switchAccount, false, code)
    assert.equal(s.skipTarget, false, code)
  }
  // 402 quota -> long account cooldown.
  assert.equal(failureStrategy('QUOTA').cooldownMs, 30 * MINUTE)
  assert.equal(failureStrategy('ACCOUNT_QUOTA').cooldownMs, 30 * MINUTE)
})

test('unknown / empty codes fall back to the no-op UNKNOWN row', () => {
  for (const code of [undefined, null, '', 'SOMETHING_NEW']) {
    const s = failureStrategy(code)
    assert.equal(s.kind, 'UNKNOWN')
    assert.equal(s.cooldownMs, 0)
    assert.equal(s.switchAccount, false)
    assert.equal(s.skipTarget, false)
  }
})

test('matrix agrees with the canonical health taxonomy', () => {
  // Account-layer kinds must move accounts; non-retryable kinds must skip the target.
  const seen = new Set()
  for (const [kind, row] of Object.entries(FAILURE_MATRIX)) {
    for (const code of row.codes) {
      if (seen.has(code)) continue
      seen.add(code)
      const taxonomyKind = normalizeKind(code)
      if (CREDENTIAL_KINDS.includes(taxonomyKind)) {
        assert.equal(row.switchAccount, true, `${kind}/${code} must switch account`)
      }
      if (NON_RETRYABLE_KINDS.includes(taxonomyKind)) {
        assert.equal(row.skipTarget, true, `${kind}/${code} must skip the dead target`)
      }
    }
  }
  assert.ok(Object.values(ACCOUNT_STATES).includes('COOLING'))
})

test('message inference routes 401/403 to AUTH and keeps the other families', () => {
  assert.equal(inferCodeFromMessage('401 Unauthorized'), 'AUTH')
  assert.equal(inferCodeFromMessage('HTTP 403 Forbidden'), 'AUTH')
  assert.equal(inferCodeFromMessage('invalid api key'), 'AUTH')
  assert.equal(inferCodeFromMessage('429 Too Many Requests'), 'RATE_LIMIT')
  assert.equal(inferCodeFromMessage('rate limit exceeded'), 'RATE_LIMIT')
  assert.equal(inferCodeFromMessage('HTTP 500 Internal shim error'), 'SERVER')
  assert.equal(inferCodeFromMessage('503 Service Unavailable'), 'SERVER')
  assert.equal(inferCodeFromMessage('upstream timeout'), 'SERVER')
  assert.equal(inferCodeFromMessage('socket transport error'), 'SERVER')
  assert.equal(inferCodeFromMessage('stream closed before finish'), 'SERVER')
  assert.equal(inferCodeFromMessage('request aborted by user'), 'ABORTED')
  assert.equal(inferCodeFromMessage('402 payment required'), 'QUOTA')
  assert.equal(inferCodeFromMessage('404 model not found'), 'UNKNOWN_MODEL')
})

function pick(strategy) {
  const { kind, layer, cooldownMs, switchAccount, skipTarget } = strategy
  return { kind, layer, cooldownMs, switchAccount, skipTarget }
}
