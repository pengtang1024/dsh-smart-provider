/**
 * Cross-adapter thinking replay guard.
 *
 * DSH stores thinking as a provider-neutral `reasoning` block plus an
 * adapter-private `source.replayState` that carries the native signature.
 * LlmRuntime.forAdapter() strips replayState from any assistant message whose
 * `source.provider` does not own the target adapter. A meta-provider records
 * every historical assistant message under its virtual route (`smart`), so the
 * replayState is ALWAYS stripped before a real hop sees it.
 *
 * pi-ai adapters recover by deleting unusable signed thinking blocks. The
 * DeepSeek adapter does not: it serializes the reasoning block as an unsigned
 * `thinking` block and the upstream rejects it with
 *   "The `content[].thinking` in the thinking mode must be passed back".
 *
 * projectHistoryForHop() drops reasoning blocks the target hop cannot replay,
 * before forAdapter() gets a chance to strip their signature.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { projectHistoryForHop } from '../lib/history-projection.js'

const piAiReplay = Object.freeze({
  response: Object.freeze({
    kind: 'pi-ai', version: 2, api: 'openai-completions',
    provider: 'dsh-opencode-go', model: 'deepseek-v4.1-flash-fast',
  }),
  blocks: Object.freeze([Object.freeze({ type: 'reasoning' }), Object.freeze({ type: 'tool-call' })]),
})

const reasoning = Object.freeze({ type: 'reasoning', text: 'internal chain of thought' })
const toolCall = Object.freeze({ type: 'tool-call', id: 'call_1', name: 'read', arguments: '{}' })
const text = Object.freeze({ type: 'text', text: 'visible answer' })

function assistant(blocks, { provider = 'smart', model = 'smart', replayState = piAiReplay } = {}) {
  const source = { kind: 'model', provider, model }
  if (replayState !== undefined) source.replayState = replayState
  return Object.freeze({ role: 'assistant', content: Object.freeze(blocks.slice()), source: Object.freeze(source) })
}

test('projectHistoryForHop drops reasoning whose source provider is not the hop', () => {
  const msg = assistant([reasoning, toolCall], { provider: 'smart' })
  const out = projectHistoryForHop(Object.freeze([msg]), { provider: 'deepseek-account', model: 'deepseek-v4-pro' })
  assert.equal(out[0].content.length, 1)
  assert.deepEqual(out[0].content, [toolCall])
  assert.equal(out[0].content.some(block => block.type === 'reasoning'), false)
})

test('projectHistoryForHop keeps reasoning when the hop owns the replay state', () => {
  const ownReplay = Object.freeze({
    response: Object.freeze({ kind: 'deepseek-messages', version: 1, model: 'deepseek-v4-pro' }),
    blocks: Object.freeze([Object.freeze({ type: 'reasoning' })]),
  })
  const msg = assistant([reasoning], { provider: 'deepseek-account', model: 'deepseek-v4-pro', replayState: ownReplay })
  const input = Object.freeze([msg])
  const out = projectHistoryForHop(input, { provider: 'deepseek-account', model: 'deepseek-v4-pro' })
  assert.equal(out, input, 'no reason to allocate a new array when the hop can replay the block')
  assert.equal(out[0].content[0].type, 'reasoning')
})

test('projectHistoryForHop returns the same array when no reasoning block is present', () => {
  const user = Object.freeze({ role: 'user', content: Object.freeze([text]) })
  const msg = assistant([text, toolCall])
  const input = Object.freeze([user, msg])
  const out = projectHistoryForHop(input, { provider: 'deepseek-account', model: 'deepseek-flash' })
  assert.equal(out, input)
})

test('projectHistoryForHop does not mutate the original frozen message', () => {
  const msg = assistant([reasoning, toolCall], { provider: 'smart' })
  const out = projectHistoryForHop([msg], { provider: 'deepseek-account', model: 'deepseek-flash' })
  assert.notEqual(out[0], msg)
  assert.equal(msg.content.length, 2, 'input stays intact')
  assert.equal(out[0].content.length, 1)
})

test('projectHistoryForHop drops the stale replayState along with the reasoning block', () => {
  const msg = assistant([reasoning, text], { provider: 'smart' })
  const out = projectHistoryForHop([msg], { provider: 'deepseek-account', model: 'deepseek-flash' })
  assert.equal(out[0].source.replayState, undefined)
  assert.equal(out[0].source.provider, 'smart', 'other source fields survive')
  assert.deepEqual(out[0].content, [text])
})

test('projectHistoryForHop tolerates missing or malformed messages without throwing', () => {
  assert.equal(projectHistoryForHop(undefined, { provider: 'x' }), undefined)
  assert.equal(projectHistoryForHop(null, { provider: 'x' }), null)
  const weird = Object.freeze([Object.freeze({ role: 'assistant' }), null, Object.freeze({ role: 'user' })])
  assert.doesNotThrow(() => projectHistoryForHop(weird, { provider: 'x' }))
})
