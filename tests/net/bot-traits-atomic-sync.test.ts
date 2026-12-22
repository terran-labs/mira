import { describe, expect, it, vi } from 'vitest'
import { BOT_ID_BASE } from '../../shared/protocol'
import { NetClient } from '../../src/net/index'

describe('NetClient.applyBotTraits atomic roster sync', () => {
  it('immediately reconciles players.get(bot).traits back to nature on reset without waiting for a profile frame', () => {
    const setBotTraits = vi.fn()
    const client = Object.create(NetClient.prototype) as {
      applyBotTraits(bot: number, traits: Record<string, number>): void
      botTraits: Map<number, Record<string, number>>
      players: Map<number, { id: number; name: string; bot: boolean; nature: Record<string, number>; traits: Record<string, number> }>
      uiDirty: boolean
      isHost: boolean
      bots: { setBotTraits: typeof setBotTraits }
    }
    const nature = { boldness: 0.92, curiosity: 0.4, sociability: 0.6, mischief: 0.25, patience: 0.7 }
    Object.assign(client, {
      id: 1,
      game: { host: 1 },
      conn: { state: 'open' },
      welcomed: true,
      botTraits: new Map(),
      players: new Map([
        [BOT_ID_BASE, { id: BOT_ID_BASE, name: 'Whimken', bot: true, nature, traits: { ...nature, boldness: 0.31 } }],
      ]),
      uiDirty: false,
      bots: { setBotTraits },
    })

    // Receiving a bot-traits reset before the follow-up profile frame must not leave
    // players.get(BOT_ID_BASE).traits stale while botTraits.get(BOT_ID_BASE) is already empty.
    client.applyBotTraits(BOT_ID_BASE, {})
    expect(client.botTraits.get(BOT_ID_BASE)).toEqual({})
    expect(client.players.get(BOT_ID_BASE)?.traits).toEqual(nature)
    expect(client.uiDirty).toBe(true)
    expect(setBotTraits).toHaveBeenCalledWith(0, {})

    // Applying a new override merges on top of nature atomically.
    client.uiDirty = false
    client.applyBotTraits(BOT_ID_BASE, { boldness: 0.15 })
    expect(client.players.get(BOT_ID_BASE)?.traits).toEqual({ ...nature, boldness: 0.15 })
    expect(client.uiDirty).toBe(true)
  })

  it('sendBots preserves requested slots during a same-world rebuild refill and still sheds slots above requested', () => {
    const sent: unknown[] = []
    const client = Object.create(NetClient.prototype) as {
      sendBots(): void
      botKinds: Map<number, string>
      botRefillUntil: number
      bots: { vehicles: readonly unknown[]; requested: number }
      ctx: { game: { world: unknown } }
      send(msg: unknown): void
    }
    Object.assign(client, {
      botKinds: new Map([
        [BOT_ID_BASE, 'buggy'],
        [BOT_ID_BASE + 1, 'jet'],
        [BOT_ID_BASE + 2, 'hovercraft'],
      ]),
      botRefillUntil: performance.now() + 4500,
      bots: { vehicles: [], requested: 2 },
      ctx: { game: { world: {} } },
      send: (msg: unknown) => sent.push(msg),
    })

    client.sendBots()
    // Slots 0 and 1 (< requested 2) stay registered while refilling; slot 2 (>= 2) leaves at once.
    expect(sent).toEqual([{ type: 'bot-leave', bot: BOT_ID_BASE + 2 }])
    expect(client.botKinds.has(BOT_ID_BASE)).toBe(true)
    expect(client.botKinds.has(BOT_ID_BASE + 1)).toBe(true)
    expect(client.botKinds.has(BOT_ID_BASE + 2)).toBe(false)

    // Once the refill window expires, absent slots emit bot-leave normally.
    client.botRefillUntil = performance.now() - 1
    client.sendBots()
    expect(sent).toEqual([
      { type: 'bot-leave', bot: BOT_ID_BASE + 2 },
      { type: 'bot-leave', bot: BOT_ID_BASE },
      { type: 'bot-leave', bot: BOT_ID_BASE + 1 },
    ])
  })
})
