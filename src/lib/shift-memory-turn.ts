// What the Shift chat route saves to shift_memory after a turn.
// The memory must pair the person's latest message with Shift's *final reply*
// (the last assistant message the model produced), not whatever happens to be
// last in the outgoing message list (that is the user's message or tool results).

type Block = { type: string; text?: string }

/** Text of an assistant message's content (string or content blocks). */
export function assistantReplyText(content: string | ReadonlyArray<Block> | null | undefined): string {
  if (!content) return ''
  if (typeof content === 'string') return content
  return content.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
}

/** Memory content for a finished chat turn, or null when there is nothing worth saving. */
export function memoryTurnContent(lastUserMessage: string, assistantText: string): string | null {
  const user = lastUserMessage.trim()
  const reply = assistantText.trim()
  if (!user || !reply) return null
  return `User: ${user.slice(0, 300)}\nShift: ${reply.slice(0, 500)}`
}
