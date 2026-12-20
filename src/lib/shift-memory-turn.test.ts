import { describe, it, expect } from 'vitest'
import { assistantReplyText, memoryTurnContent } from './shift-memory-turn'

describe('assistantReplyText', () => {
  it('joins only text blocks of the final assistant message', () => {
    expect(assistantReplyText([
      { type: 'text', text: 'Got it, ' },
      { type: 'tool_use' },
      { type: 'text', text: 'I will keep replies casual.' },
    ])).toBe('Got it, I will keep replies casual.')
  })
  it('handles string content and empty content', () => {
    expect(assistantReplyText('Noted.')).toBe('Noted.')
    expect(assistantReplyText(undefined)).toBe('')
    expect(assistantReplyText([])).toBe('')
  })
})

describe('memoryTurnContent', () => {
  it('pairs the user message with Shift\'s reply', () => {
    expect(memoryTurnContent('Never post in r/startups', 'Understood, I will skip r/startups.'))
      .toBe('User: Never post in r/startups\nShift: Understood, I will skip r/startups.')
  })
  it('saves nothing without a user message or a reply', () => {
    expect(memoryTurnContent('', 'Hi')).toBeNull()
    expect(memoryTurnContent('Hi', '  ')).toBeNull()
  })
  it('truncates long turns', () => {
    const out = memoryTurnContent('u'.repeat(400), 's'.repeat(600))!
    expect(out).toBe(`User: ${'u'.repeat(300)}\nShift: ${'s'.repeat(500)}`)
  })
})
