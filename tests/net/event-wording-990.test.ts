// Issue #990. Bug caught: a player the host mutes or ejects reads "You was muted for everyone".
import { describe, expect, it } from 'vitest'
import { MODE_EXPLORE } from '../../shared/protocol'
import { NetClient } from '../../src/net/index'

/** The event lines the player with id `me` reads when the host (1) acts on Sam (2). */
function lines(me: number, event: 'mute' | 'eject', muted?: boolean): string[] {
  const game = { mode: MODE_EXPLORE, host: 1, it: 0, locked: false, scores: {} }
  const events: { text: string }[] = []
  const client = Object.assign(Object.create(NetClient.prototype), {
    id: me, game, events, ctx: {}, players: new Map([[1, { name: 'Host' }], [2, { name: 'Sam' }]]),
  }) as { onGame(msg: unknown): void }
  client.onGame({ type: 'game', game: { ...game }, event, target: 2, muted })
  return events.map(e => e.text)
}

describe('what a muted or ejected player reads (#990)', () => {
  it('speaks to the player themselves in the second person, and names them to everyone else', () => {
    expect(lines(2, 'mute', true)).toEqual(['You were muted for everyone'])
    expect(lines(3, 'mute', true)).toEqual(['Sam was muted for everyone'])
    expect(lines(2, 'mute', false)).toEqual(['You can be heard again'])
    expect(lines(2, 'eject')).toEqual(['You were ejected from this world'])
    expect(lines(3, 'eject')).toEqual(['Sam was ejected from this world'])
  })
})
