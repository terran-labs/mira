// #1980: the lobby applied the right village, then reconnected to the room it had just left.
import { afterEach, expect, it, vi } from 'vitest'
import { Room } from '../../server/room'
import { params } from '../../shared/params'
import { PROTOCOL_VERSION } from '../../shared/protocol'
import { buildKey, landFor, saveLand } from '../../src/build/landStore'
import { NetClient } from '../../src/net'
import { isParallelRoom } from '../../src/net/parallel'
import { ParamOutbox } from '../../src/net/paramOutbox'
import { applyRoomWorld } from '../../src/net/params'
import { Shell } from '../../src/ui/Shell'
import { VillageStore, savedWorldPlan } from '../../src/ui/galaxy/savedWorlds'
import { applyPlanet, currentPlanet } from '../../src/world/planets'
import { SCULPT } from '../../src/world/terrain/sculpt'

const initial = params.snapshot('world')
afterEach(() => { params.applySnapshot(initial); vi.unstubAllGlobals() })

it.each([
  ['volcanic', 'archipelago'],
  ['archipelago', 'volcanic'],
] as const)('leaves %s before restoring the saved %s village and its build', async (from, to) => {
  const data = new Map<string, string>()
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value) }
  const defs = () => params.all().map(p => p.def)
  const villages = new VillageStore(defs, () => storage)
  applyPlanet(to, 293496, { nameSeed: 330413725, resetWorld: true })
  params.set('sky.aurora', 0.73)
  villages.note(params.snapshot('world'), true)
  const entry = villages.of(to)!
  const plan = savedWorldPlan(entry, defs())
  const base = [{ t: SCULPT.raise, x: -340, z: -507, r: 30, a: 4 }]
  saveLand(buildKey(), base)

  const address = 'public-' + from + '#1031~064335e2-65ea-4fe6-94b3-7bcbeedbffdf'
  const createdWorld = { room: address, recipeId: from, seed: 51123, nameSeed: 7001, expiresAt: Date.now() + 60000 }
  applyPlanet(from, createdWorld.seed, { nameSeed: createdWorld.nameSeed, resetWorld: true })
  // Keep the real welcome, offline edits and server replies. Only the transport and rendering are synchronous.
  const net = Object.assign(Object.create(NetClient.prototype), {
    ctx: { room: address }, conn: { state: 'closed' }, everWelcomed: true, unsentWorld: new Map(),
    game: {}, outsideWorld: true,
  })
  const open = (name: string) => {
    const room = new Room(name, name === address ? { createdWorld } : {})
    const peer = {
      close: vi.fn(),
      send(raw: string | Uint8Array) {
        if (typeof raw !== 'string') return
        const msg = JSON.parse(raw)
        if (msg.type === 'welcome') {
          net.id = msg.id
          net.game = msg.game
          net.conn.state = 'open'
          net.welcomed = true
          net.arrivalSpawnNeeded = false
          applyRoomWorld(msg.params)
          net.resendUnsent()
        } else if (msg.type === 'param') params.set(msg.id, msg.value, 'remote')
      },
    }
    const send = (msg: unknown) => room.receive(peer, JSON.stringify(msg))
    net.paramOutbox = new ParamOutbox(send, () => true)
    room.connect(peer)
    send({ type: 'hello', v: PROTOCOL_VERSION, name: 'Builder', sparseWorld: true, modes: 2,
      alpineRelief4: true, params: params.snapshot('world', true) })
    net.paramOutbox.flush()
  }
  net.conn.open = () => open(net.room)
  vi.stubGlobal('window', { miraNet: net })
  vi.stubGlobal('requestAnimationFrame', (run: () => void) => run())
  const shell = Object.assign(Object.create(Shell.prototype), {
    started: true, roomInput: { value: address }, game: {}, audio: { holdLoadingAudio: () => vi.fn() },
    requestEntryCursor: vi.fn(), stopAttract: vi.fn(), say: vi.fn(), reportSavedOutcome: vi.fn(),
    onSwitchSavedWorld(room: string, apply: () => void) {
      net.ctx.room = room
      net.everWelcomed = false
      net.unsentWorld.clear()
      apply()
      open(room)
      return true
    },
    async enterWithoutFlight(change?: () => void, switching?: boolean) {
      change?.()
      await shell.waitForEntryWorld(switching)
    },
  })
  shell.leaveForLobby()
  const stop = params.onChange(net.onParamChange.bind(net))
  try {
    await shell.enterSavedWorld(entry, villages)
    expect(shell.say.mock.calls).toEqual([])
    expect(net.connected).toBe(true)
    const keys = ['terrain.look', 'terrain.kind', 'world.seaKind', 'world.seed', 'world.nameSeed',
      'terrain.isles', 'terrain.volcanoHeight', ...Object.keys(plan).filter(id => id.startsWith('sky.'))]
    expect(params.snapshot('world')).toMatchObject(Object.fromEntries(keys.map(id => [id, plan[id]])))
    expect(currentPlanet().id).toBe(to)
    expect(landFor(buildKey())).toEqual(base)
    expect(isParallelRoom(net.room)).toBe(true)
    expect(villages.of(to)).toEqual(entry)
  } finally { stop() }
})
