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
import { classifyFailure } from '../lib/availability.js'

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
  assert.equal(inferCodeFromMessage('upstream timeout'), 'TIMEOUT')
  assert.equal(inferCodeFromMessage('socket transport error'), 'TRANSPORT')
  assert.equal(inferCodeFromMessage('stream closed before finish'), 'STREAM_CLOSED')
  assert.equal(inferCodeFromMessage('request aborted by user'), 'ABORTED')
  assert.equal(inferCodeFromMessage('402 payment required'), 'QUOTA')
  assert.equal(inferCodeFromMessage('404 model not found'), 'UNKNOWN_MODEL')
})

test('extended failure categories map to their intended strategy', () => {
  // Context overflow / 413: request-shape, no cooling, skip the exact target.
  for (const code of ['CONTEXT_WINDOW_EXCEEDED', 'CONTEXT_OVERFLOW', 'PAYLOAD_TOO_LARGE', '413']) {
    const s = failureStrategy(code)
    assert.equal(s.layer, 'request', code)
    assert.equal(s.cooldownMs, 0, code)
    assert.equal(s.switchAccount, false, code)
    assert.equal(s.skipTarget, true, code)
    assert.equal(s.repeatStop, true, code)
  }
  // Content filter / capability gap: request-shape, no cooling, skip target.
  for (const code of ['CONTENT_FILTER', 'SAFETY_BLOCK', 'CAPABILITY_UNSUPPORTED']) {
    const s = failureStrategy(code)
    assert.equal(s.layer, 'request', code)
    assert.equal(s.cooldownMs, 0, code)
    assert.equal(s.skipTarget, true, code)
    assert.equal(s.evidence, false, code)
  }
  // Malformed SSE/JSON/tool args: 5s jitter, move route, target stays alive.
  for (const code of ['MALFORMED_RESPONSE', 'TOOL_CALL_INVALID', 'SSE_PARSE_ERROR']) {
    const s = failureStrategy(code)
    assert.equal(s.cooldownMs, 5 * 1000, code)
    assert.equal(s.switchAccount, true, code)
    assert.equal(s.skipTarget, false, code)
    assert.equal(s.evidence, true, code)
  }
  // Proxy/DNS/TLS: same short network cooldown, move route.
  for (const code of ['NETWORK', 'DNS', 'TLS', 'PROXY']) {
    const s = failureStrategy(code)
    assert.equal(s.cooldownMs, 5 * 1000, code)
    assert.equal(s.switchAccount, true, code)
    assert.equal(s.skipTarget, false, code)
  }
  // 408/504 -> timeout; 502/503 -> server; both 5s.
  for (const code of ['408', '504']) assert.equal(failureStrategy(code).kind, 'TIMEOUT', code)
  for (const code of ['502', '503']) assert.equal(failureStrategy(code).kind, 'SERVER', code)
  // 422 -> request-shape, no account penalty.
  const unprocessable = failureStrategy('422')
  assert.equal(unprocessable.layer, 'request')
  assert.equal(unprocessable.cooldownMs, 0)
  // 451 / region -> model verdict, skip target, no account cooldown.
  for (const code of ['451', 'REGION_BLOCKED']) {
    const s = failureStrategy(code)
    assert.equal(s.layer, 'model', code)
    assert.equal(s.cooldownMs, 0, code)
    assert.equal(s.skipTarget, true, code)
  }
  // Balance -> 30min account cooldown, target stays reachable.
  const balance = failureStrategy('INSUFFICIENT_BALANCE')
  assert.equal(balance.layer, 'account')
  assert.equal(balance.cooldownMs, 30 * MINUTE)
  assert.equal(balance.switchAccount, true)
  assert.equal(balance.skipTarget, false)
  // Ban -> 24h like auth; retired -> model verdict with no cooldown.
  assert.equal(failureStrategy('ACCOUNT_BANNED').cooldownMs, 24 * HOUR)
  assert.equal(failureStrategy('ACCOUNT_BANNED').skipTarget, true)
  assert.equal(failureStrategy('MODEL_RETIRED').skipTarget, true)
  assert.equal(failureStrategy('MODEL_RETIRED').cooldownMs, 0)
  // Real provider-specific codes keep their closest account family.
  assert.equal(failureStrategy('FREE_COOLDOWN').kind, 'RATE_LIMIT')
  assert.equal(failureStrategy('FREE_QUOTA').kind, 'QUOTA')
  assert.equal(failureStrategy('MINIMAX_H3_CREDENTIALS').kind, 'AUTH')
})

test('real ledger bodies route to the extended categories', () => {
  assert.equal(
    inferCodeFromMessage('400: Input token count (442002) exceeds the model\'s maximum context length of (262144)'),
    'CONTEXT_WINDOW_EXCEEDED',
  )
  assert.equal(
    inferCodeFromMessage('402: {"message":"Insufficient balance. Top up at https://opencode.ai/console"}'),
    'INSUFFICIENT_BALANCE',
  )
  assert.equal(
    inferCodeFromMessage('410: {"type":"ModelDeprecated","message":"Model hungerg-free has been deprecated."}'),
    'MODEL_RETIRED',
  )
  assert.equal(
    inferCodeFromMessage('400: {"message":"Model hy4-flash-free isn\'t included in OpenCode Go."}'),
    'MODEL_RETIRED',
  )
  assert.equal(
    inferCodeFromMessage('Tool call "mnemon_subagent_result": Expected \',\' or \'}\' after property value in JSON ... is not valid JSON'),
    'TOOL_CALL_INVALID',
  )
  assert.equal(inferCodeFromMessage('Streaming response failed: [502] error code: 502'), 'SERVER')
  assert.equal(inferCodeFromMessage('Connection error.'), 'TRANSPORT')
  assert.equal(inferCodeFromMessage('Request timed out.'), 'TIMEOUT')
  assert.equal(
    inferCodeFromMessage('403: {"type":"RegionError","message":"This model is not available in your country"}'),
    'REGION_BLOCKED',
  )
  assert.equal(inferCodeFromMessage('413 Payload Too Large'), 'CONTEXT_WINDOW_EXCEEDED')
  assert.equal(inferCodeFromMessage('422 Unprocessable Entity'), 'INVALID_REQUEST')
  assert.equal(inferCodeFromMessage('451 Unavailable For Legal Reasons'), 'REGION_BLOCKED')
  assert.equal(inferCodeFromMessage('504 Gateway Timeout'), 'TIMEOUT')
  assert.equal(inferCodeFromMessage('content filter blocked the response'), 'CONTENT_FILTER')
  assert.equal(inferCodeFromMessage('getaddrinfo ENOTFOUND api.example.com'), 'DNS')
  assert.equal(inferCodeFromMessage('certificate has expired'), 'TLS')
  assert.equal(inferCodeFromMessage('account has been suspended'), 'ACCOUNT_BANNED')
  assert.equal(inferCodeFromMessage('this model does not support tools'), 'CAPABILITY_UNSUPPORTED')
  assert.equal(inferCodeFromMessage('400: invalid parameter max_completion_tokens'), 'PARAM_COMPAT')
  assert.equal(inferCodeFromMessage('MissingSessionID: x-opencode-session required'), 'SESSION_HEADER')
  // Anthropic thinking replay contract: a request-shape/history mismatch, not
  // server jitter. Must NOT be cooled as a broken account.
  assert.equal(
    inferCodeFromMessage('The `content[].thinking` in the thinking mode must be passed back to the API. (request_id: 81c1b67e)'),
    'INVALID_REQUEST',
  )
  assert.equal(inferCodeFromMessage('messages.2.content.0.thinking.signature: invalid signature'), 'INVALID_REQUEST')
})

test('classifyFailure: extended families keep health or attribute jitter correctly', () => {
  const context = classifyFailure({
    code: 'CONTEXT_WINDOW_EXCEEDED',
    message: 'maximum context length exceeded',
  })
  assert.equal(context.kind, 'PARAM_COMPAT')
  assert.equal(context.affectsModelHealth, false)
  assert.equal(classifyFailure({ message: 'content filter triggered' }).kind, 'PARAM_COMPAT')
  assert.equal(classifyFailure({ message: 'this model does not support tools' }).kind, 'PARAM_COMPAT')
  const malformed = classifyFailure({
    code: 'MALFORMED_RESPONSE',
    message: 'Tool call "x": ... is not valid JSON',
  })
  assert.equal(malformed.kind, 'SERVER_JITTER')
  assert.equal(malformed.affectsModelHealth, true)
  assert.equal(classifyFailure({ code: 'DNS', message: 'getaddrinfo ENOTFOUND' }).kind, 'SERVER_JITTER')
  const legal = classifyFailure({ code: '451', message: 'Unavailable For Legal Reasons' })
  assert.equal(legal.kind, 'OFFLINE')
  assert.equal(legal.retryable, false)
  assert.equal(classifyFailure({ message: '403 account has been suspended' }).kind, 'AUTH')
  assert.equal(classifyFailure({ message: '402 Insufficient balance' }).kind, 'QUOTA')
})

function pick(strategy) {
  const { kind, layer, cooldownMs, switchAccount, skipTarget } = strategy
  return { kind, layer, cooldownMs, switchAccount, skipTarget }
}
