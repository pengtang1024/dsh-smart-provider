/**
 * Cross-adapter thinking replay guard (pure, no DSH dependency).
 *
 * DSH keeps thinking as a provider-neutral `reasoning` block and stores the
 * native signature in an adapter-private `source.replayState`. LlmRuntime's
 * forAdapter() removes replayState from every assistant message whose
 * `source.provider` is not owned by the target adapter. A meta-provider
 * records all historical assistant messages under its virtual route, so a
 * real hop always receives them with the replayState already stripped.
 *
 * pi-ai adapters cope by deleting unusable signed thinking blocks. The
 * DeepSeek adapter does not: it serializes the reasoning block as an unsigned
 * `thinking` block, which the upstream rejects with
 *   "The `content[].thinking` in the thinking mode must be passed back".
 *
 * Dropping reasoning blocks the hop cannot replay here — before forAdapter()
 * runs — makes smart-routed requests behave like pi-ai's own stale-thinking
 * protection. Only cross-provider history is touched; a message whose
 * `source.provider` equals the hop is left byte-identical so its legit replay
 * (and the thinking continuity the user asked for) still works.
 */

/**
 * Project one request's message history for a specific downstream hop.
 *
 * @param {object[]|undefined|null} messages provider-neutral request messages
 * @param {{provider?: string, model?: string}} hop the hop about to be called
 * @returns {object[]|undefined|null} the original array when nothing changes,
 *   otherwise a new array with projected assistant messages. Never mutates input.
 */
export function projectHistoryForHop(messages, hop) {
  if (!Array.isArray(messages)) return messages
  const hopProvider = hop && typeof hop === 'object' ? hop.provider : undefined
  let changed = false
  const out = messages.map(message => {
    if (!message || typeof message !== 'object') return message
    if (message.role !== 'assistant' || !Array.isArray(message.content)) return message
    const source = message.source
    // Same-provider history keeps its signature and its replayState intact.
    if (!source || typeof source !== 'object' || source.provider === hopProvider) return message
    if (!message.content.some(block => block && typeof block === 'object' && block.type === 'reasoning')) {
      return message
    }
    changed = true
    const content = message.content.filter(block =>
      !(block && typeof block === 'object' && block.type === 'reasoning'))
    const nextSource = { ...source }
    delete nextSource.replayState
    return { ...message, content, source: nextSource }
  })
  return changed ? out : messages
}

export default { projectHistoryForHop }
