// Issue #989. Bug caught: a chat line the room refused for pace, or one lost to a dropped connection, was
// gone from both the box and the log, with nothing to send again. The box's side of it, and the answer that
// comes late, are in tests/ui/chat-voice-tabs.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatChannel } from '../../src/net/chat'

let channel: ChatChannel, back: string[], notes: string[], sent: string[]
beforeEach(() => {
  vi.useFakeTimers()
  channel = new ChatChannel({ selfId: () => 1, nameOf: () => 'Me', colorOf: () => '#fff', connected: () => true, send: (m) => { sent.push(m.text) } }, () => 0)
  back = []; notes = []; sent = []
  channel.onReturned(text => back.push(text))
  channel.onShow(line => { if (line.system) notes.push(line.text) })
})
afterEach(() => { channel.dispose(); vi.useRealTimers() })
const echo = (text: string) => channel.receive({ type: 'chat', from: 1, text, t: 0 })

describe('a chat line the room did not take (#989)', () => {
  it('gives back the refused line, not one the room already took', () => {
    channel.send('one'); channel.send('two')
    echo('one')
    channel.receive({ type: 'chat-refused', reason: 'rate', wait: 2 })
    expect(back).toEqual(['two'])
  })

  it('gives back a line still unanswered when the connection drops, and says so', () => {
    channel.send('one'); echo('one'); channel.send('two')
    vi.advanceTimersByTime(10_000)
    expect(notes.join()).not.toMatch(/older version/)
    channel.connectionLost()
    expect(back).toEqual(['two'])
    expect(notes.at(-1)).toMatch(/connection dropped/)
  })

  it('gives back a first line the room never answered, once, and never sends it again itself', () => {
    channel.send('one')
    vi.advanceTimersByTime(10_000)
    expect(back).toEqual(['one'])
    channel.connectionLost()
    vi.advanceTimersByTime(10_000)
    expect(back).toEqual(['one']); expect(sent).toEqual(['one'])
  })

  it('gives back a first line when the connection drops before the room could answer', () => {
    channel.send('one')
    channel.connectionLost()
    vi.advanceTimersByTime(10_000)
    expect(back).toEqual(['one']); expect(sent).toEqual(['one'])
  })

  it('does not give back a line the room took, when it left an earlier one unanswered', () => {
    channel.send('one'); channel.send('two')
    echo('two')
    channel.connectionLost()
    expect(back).toEqual(['one'])
  })

  it('does not give back a second copy once the late answer shows the first arrived', () => {
    channel.send('one')
    vi.advanceTimersByTime(10_000)
    channel.send('one')
    echo('one')
    channel.connectionLost()
    expect(back).toEqual(['one'])
  })

  it('loses neither line when one is refused after the room left an earlier one unanswered', () => {
    // The refusal does not say which line it answers, so the oldest goes back and the other stays owed.
    channel.send('one'); channel.send('two')
    channel.receive({ type: 'chat-refused', reason: 'rate', wait: 2 })
    channel.connectionLost()
    expect(back).toEqual(['one', 'two'])
  })

  it('leaves a line behind with the room it was for, and never hands it over in the next one (#985)', () => {
    channel.send('one')
    channel.newRoom()
    vi.advanceTimersByTime(10_000)
    channel.send('two')
    channel.receive({ type: 'chat-refused', reason: 'rate', wait: 2 })
    expect(back).toEqual(['two'])
    expect(notes.join()).not.toMatch(/not answered|not reached|dropped/)
  })

  it('has nothing to say about a drop when every line arrived', () => {
    channel.send('one'); echo('one')
    channel.connectionLost()
    expect(back).toEqual([]); expect(notes).toEqual([])
  })
})
