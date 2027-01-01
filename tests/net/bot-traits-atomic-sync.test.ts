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

  it('shifts guest botTraits and botKindOverrides on bot eject so a later host takeover applies overrides to the right bot (#976)', () => {
    const clearBotOverrides = vi.fn()
    const setBotTraits = vi.fn()
    const applyBotKindOverride = vi.fn()
    const client = Object.create(NetClient.prototype) as {
      onGame(msg: unknown): void
      botTraits: Map<number, Record<string, number>>
      botKindOverrides: Map<number, string>
      botKinds: Map<number, string>
      players: Map<number, { id: number; name: string; bot: boolean }>
      uiDirty: boolean
      bots: {
        vehicles: unknown[]
        remote: boolean
        clearBotOverrides: typeof clearBotOverrides
        setBotTraits: typeof setBotTraits
        applyBotKindOverride: typeof applyBotKindOverride
        setPlayerCount: ReturnType<typeof vi.fn>
      }
    }
    const baseGame = { host: 1, scores: {}, it: 0, locked: false, mode: 0, koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} } }
    Object.assign(client, {
      id: 2,
      conn: { state: 'open' },
      welcomed: true,
      localAfterFull: false,
      hostThroughDrop: false,
      wasHost: false,
      hostTerm: 0,
      game: baseGame,
      players: new Map([
        [1, { id: 1, name: 'Host', bot: false }],
        [2, { id: 2, name: 'Guest', bot: false }],
        [BOT_ID_BASE, { id: BOT_ID_BASE, name: 'Bot 1', bot: true }],
        [BOT_ID_BASE + 1, { id: BOT_ID_BASE + 1, name: 'Bot 2', bot: true }],
        [BOT_ID_BASE + 2, { id: BOT_ID_BASE + 2, name: 'Bot 3', bot: true }],
      ]),
      remotes: new Map(),
      departing: new Map(),
      departed: new Map(),
      botGear: new Map(),
      botKinds: new Map(),
      botTraits: new Map([[BOT_ID_BASE + 1, { boldness: 0.9 }]]),
      botKindOverrides: new Map([[BOT_ID_BASE + 1, 'jet']]),
      uiDirty: false,
      ctx: {},
      event: vi.fn(),
      bots: {
        vehicles: [],
        remote: true,
        clearBotOverrides,
        setBotTraits,
        applyBotKindOverride,
        setPlayerCount: vi.fn(),
      },
    })

    // Guest sees Bot 1 ejected: its stored overrides for Bot 2 shift down to BOT_ID_BASE.
    client.onGame({ type: 'game', event: 'eject', actor: 1, target: BOT_ID_BASE, game: baseGame })
    expect(client.botTraits.get(BOT_ID_BASE)).toEqual({ boldness: 0.9 })
    expect(client.botTraits.has(BOT_ID_BASE + 1)).toBe(false)
    expect(client.botKindOverrides.get(BOT_ID_BASE)).toBe('jet')
    expect(client.botKindOverrides.has(BOT_ID_BASE + 1)).toBe(false)
    expect(client.uiDirty).toBe(true)

    // Guest later becomes host: overrides apply to slot 0 (not stale slot 1) after clearing prior overrides.
    client.onGame({ type: 'game', event: 'host', actor: 2, from: 1, game: { ...baseGame, host: 2 } })
    expect(clearBotOverrides).toHaveBeenCalledTimes(1)
    expect(setBotTraits).toHaveBeenCalledWith(0, { boldness: 0.9 })
    expect(applyBotKindOverride).toHaveBeenCalledWith(0, 'jet')
  })

  it('evicts shifted surviving botKinds on host eject while keeping the vacated tail slot to emit bot-leave (#976)', () => {
    const vehicles = [{ kind: 'buggy' }, { kind: 'buggy' }, { kind: 'buggy' }]
    const ejectBot = vi.fn((idx: number) => { vehicles.splice(idx, 1) })
    const client = Object.create(NetClient.prototype) as {
      onGame(msg: unknown): void
      botTraits: Map<number, Record<string, number>>
      botKindOverrides: Map<number, string>
      botKinds: Map<number, string>
    }
    const baseGame = { host: 1, scores: {}, it: 0, locked: false, mode: 0, koth: { zone: null, holder: 0, contested: false, winner: 0, resetAt: 0, out: {} } }
    Object.assign(client, {
      id: 1,
      conn: { state: 'open' },
      welcomed: true,
      localAfterFull: false,
      hostThroughDrop: false,
      wasHost: true,
      hostTerm: 0,
      game: baseGame,
      players: new Map([
        [1, { id: 1, name: 'Host', bot: false }],
        [BOT_ID_BASE, { id: BOT_ID_BASE, name: 'Bot 1', bot: true }],
        [BOT_ID_BASE + 1, { id: BOT_ID_BASE + 1, name: 'Bot 2', bot: true }],
        [BOT_ID_BASE + 2, { id: BOT_ID_BASE + 2, name: 'Bot 3', bot: true }],
      ]),
      departed: new Map(),
      botKinds: new Map([
        [BOT_ID_BASE, 'buggy'],
        [BOT_ID_BASE + 1, 'buggy'],
        [BOT_ID_BASE + 2, 'buggy'],
      ]),
      botTraits: new Map([[BOT_ID_BASE + 1, { boldness: 0.9 }]]),
      botKindOverrides: new Map(),
      uiDirty: false,
      ctx: {},
      event: vi.fn(),
      bots: { vehicles, ejectBot },
    })

    client.onGame({ type: 'game', event: 'eject', actor: 1, target: BOT_ID_BASE, game: baseGame })
    expect(ejectBot).toHaveBeenCalledWith(0)
    expect(client.botTraits.get(BOT_ID_BASE)).toEqual({ boldness: 0.9 })
    expect(client.botTraits.has(BOT_ID_BASE + 1)).toBe(false)
    // Shifted surviving slots (0, 1) are evicted so sendBots() re-announces their kind & nature even when same-kind;
    // vacated tail slot (2) stays in botKinds so sendBots() emits bot-leave for it.
    expect(client.botKinds.has(BOT_ID_BASE)).toBe(false)
    expect(client.botKinds.has(BOT_ID_BASE + 1)).toBe(false)
    expect(client.botKinds.get(BOT_ID_BASE + 2)).toBe('buggy')
  })
})
