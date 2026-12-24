// Issue #989. Bug caught: a chat line the room refused for pace, or one lost to a dropped connection, was
// gone from both the box and the log, with nothing to send again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatChannel } from '../../src/net/chat'

let channel: ChatChannel, back: string[], notes: string[]
beforeEach(() => {
  vi.useFakeTimers()
  channel = new ChatChannel({ selfId: () => 1, nameOf: () => 'Me', colorOf: () => '#fff', connected: () => true, send: () => {} }, () => 0)
  back = []; notes = []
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

  it('has nothing to say about a drop when every line arrived', () => {
    channel.send('one'); echo('one')
    channel.connectionLost()
    expect(back).toEqual([]); expect(notes).toEqual([])
  })
})
