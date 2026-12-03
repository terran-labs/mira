import { describe, expect, it } from 'vitest'
import { chatSummary, chatTabSummary } from '../../src/ui/chat/ChatCard'

// The Chat card's summary. Bugs it catches: a visible label when nothing waits, a count missing
// while lines wait unread, a sender's name in place of the count.
describe('chatSummary', () => {
  it('leaves the summary empty when nothing waits', () => {
    expect(chatSummary(0)).toBe('')
  })
  it('counts unread lines', () => {
    expect(chatSummary(1)).toBe('1 unread')
    expect(chatSummary(2)).toBe('2 unread')
  })
  it('caps a long count', () => {
    expect(chatSummary(250)).toBe('99+ unread')
  })
})

describe('chatTabSummary', () => {
  it('matches chatSummary when the room offers no voice', () => {
    expect(chatTabSummary({ tab: 'messages', unread: 0, hasVoice: false, voiceSummary: 'On' })).toBe('')
    expect(chatTabSummary({ tab: 'voice', unread: 3, hasVoice: false, voiceSummary: 'Off' })).toBe('3 unread')
  })

  it('shows the active Messages selection when collapsed with room voice', () => {
    expect(chatTabSummary({ tab: 'messages', unread: 0, hasVoice: true, voiceSummary: 'Off' })).toBe('Messages')
    expect(chatTabSummary({ tab: 'messages', unread: 0, hasVoice: true, voiceSummary: 'Off in this room' })).toBe('Messages')
    expect(chatTabSummary({ tab: 'messages', unread: 2, hasVoice: true, voiceSummary: 'Off' })).toBe('Messages · 2 unread')
    expect(chatTabSummary({ tab: 'messages', unread: 0, hasVoice: true, voiceSummary: 'On · 2 others' })).toBe('Messages · Voice on · 2 others')
    expect(chatTabSummary({ tab: 'messages', unread: 2, hasVoice: true, voiceSummary: 'Mic muted' })).toBe('Messages · 2 unread · Voice mic muted')
  })

  it('shows the active Voice selection and voice state when collapsed', () => {
    expect(chatTabSummary({ tab: 'voice', unread: 0, hasVoice: true, voiceSummary: 'Off' })).toBe('Voice · Off')
    expect(chatTabSummary({ tab: 'voice', unread: 0, hasVoice: true, voiceSummary: 'On · 1 other' })).toBe('Voice · On · 1 other')
    expect(chatTabSummary({ tab: 'voice', unread: 4, hasVoice: true, voiceSummary: 'Off' })).toBe('Voice · Off · 4 unread')
    expect(chatTabSummary({ tab: 'voice', unread: 0, hasVoice: true, voiceSummary: '' })).toBe('Voice')
  })
})
