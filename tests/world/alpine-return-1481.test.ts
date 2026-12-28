/**
 * A public Alpine starts on its last known ground, or in the mountains on a first visit (#1481).
 * The room's welcome always wins, even when the page has to build the ground again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { type Peer, Room } from '../../server/room'
import { params, worldSeed } from '../../shared/params'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { noteAlpineRoom, onCurrentAlpineGround } from '../../src/core/alpineRooms'
import { applyRoomWorld } from '../../src/net/params'
import { Shell } from '../../src/ui/Shell'
import { applyPlanet, currentAlpineGround } from '../../src/world/planets'
import { terrainKey } from '../../src/world/terrain/bootTerrain'
import { currentTerrainSettings, type TerrainSettings } from '../../src/world/terrain/settings'

const MADE = 'public-alpine#1025~3dc0856d-e59d-4239-83c5-db296a418104'
// A pair the page proposes: an empty room takes it over, so two rooms can be compared.
const seed = 4242, nameSeed = 77
const ground = () => terrainKey(worldSeed.value, currentTerrainSettings())
const saved = params.snapshot('all')
let clock = 0

/** Join a room as the page does; answers with the world its welcome carries. */
function join(room: Room, world: Record<string, unknown>): { world: Record<string, unknown>; leave(): void } {
  let welcome: Extract<ServerMessage, { type: 'welcome' }> | undefined
  const peer: Peer = {
    send(data) {
      const message = typeof data === 'string' ? JSON.parse(data) as ServerMessage : undefined
      if (message?.type === 'welcome') welcome = message
    },
    close() {},
  }
  room.connect(peer)
  room.receive(peer, JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, sparseWorld: true, alpineRelief4: true, terrainRevision: 2, name: 'A', params: world,
  }))
  return { world: { ...welcome!.params }, leave() { room.receive(peer, JSON.stringify({ type: 'leave' })); room.disconnect(peer) } }
}
/** What the page's hello offers after a switch, today's way or with the current ground. */
function offer(currentGround: boolean): Record<string, unknown> {
  applyPlanet('alpine', seed, { nameSeed, source: 'preset', currentGround, resetWorld: true, timeOfDay: 14 })
  return params.snapshot('world', true)
}
const opened = (relief?: number) => {
  const room = new Room('public-alpine', { now: () => clock })
  const first = join(room, { ...offer(false), ...(relief === undefined ? {} : { 'terrain.alpineRelief': relief }) })
  return { room, first }
}
const currentWorld = () => opened().first.world
const oldWorld = () => opened(0).first.world

/** A room lets the page in, as the connection does it. */
function enter(room: string, world: Record<string, unknown>): void {
  applyRoomWorld(world)
  noteAlpineRoom(room)
}
/** A visit to this room, and then on to another planet. */
function visited(room: string, world: Record<string, unknown>): string {
  enter(room, world)
  const key = ground()
  applyPlanet('ice', 4, { resetWorld: true })
  return key
}

/** Tap a public Alpine from another planet: every ground the page asks for up to the room's answer. */
async function tap(world: Record<string, unknown>, { room = 'public-alpine', slot = 1, anySeat = false, started = true } = {}) {
  const asked: string[] = []
  const want = (key: string) => { if (asked.at(-1) !== key) asked.push(key) }
  let underLight: (() => unknown) | undefined
  const proto = Shell.prototype as unknown as {
    enterPublicInstance(row: object, anySeat?: boolean): Promise<boolean>
    prepareDescentTerrain(id: string, exactSeed: number | undefined, sierra: boolean): void
  }
  const shell = Object.assign(Object.create(Shell.prototype), {
    started, menuVisible: true, selectedBiome: { recipe: 'alpine' }, biomeBanner: { open: true, close() {} },
    publicDirectoryVisible: () => true, previews: { get: () => ({ seed, nameSeed }), show() {} }, galaxy: { live: true, setSurfaceWorld() {} }, galaxyWorlds: [{ id: 'alpine', seed }],
    sessionNet: () => ({ actualRoomName: 'public-ice', room: 'public-ice' }), lobbySolarHour: () => 14, roomInput: { value: '' },
    stopAttract() {}, requestEntryCursor() {}, syncWorldBiome() {}, unlockAudio() {}, begin() {}, onPlay() {}, say() {},
    ground: { prepare: async (s: number, settings: TerrainSettings) => want(terrainKey(s, settings)) },
    descent: async (id: string, switchWorld: () => unknown, exactSeed: number, sierra: boolean) => {
      proto.prepareDescentTerrain.call(shell, id, exactSeed, sierra)
      underLight = switchWorld
    },
    // What main.ts applies in the switch.
    onSwitchPublicWorld: (recipe: string, timeOfDay?: number, _address?: string, preset?: { seed: number; nameSeed: number }, currentGround?: boolean) => {
      applyPlanet(recipe, preset?.seed ?? seed, { nameSeed: preset?.nameSeed ?? nameSeed, source: 'preset', currentGround, resetWorld: true, timeOfDay })
      return true
    },
  })
  expect(await proto.enterPublicInstance.call(shell, { room, recipeId: 'alpine', slot, joinable: true }, anySeat)).toBe(true)
  underLight!()
  want(ground())
  enter(room.includes('#') ? room : `${room}#1`, world)
  want(ground())
  return { asked }
}

beforeEach(() => {
  clock = 0
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  applyPlanet('ice', 4, { resetWorld: true })
})
afterEach(() => { params.applySnapshot(saved); vi.unstubAllGlobals() })

describe('coming back to a public Alpine', () => {
  it('builds one ground, and it is the current one', async () => {
    const world = currentWorld()
    const key = visited('public-alpine#2', world)
    expect((await tap(world, { room: 'public-alpine#2', slot: 2 })).asked).toEqual([key])
    expect(currentTerrainSettings()).toMatchObject({ alpineRevision: 2, alpineRelief: 4 })
  })

  it('knows the planet\'s own world by whichever seat the page last had there', async () => {
    const world = currentWorld()
    const key = visited('public-alpine#3', world)
    expect((await tap(world, { anySeat: true })).asked).toEqual([key])
  })

  it('builds a known room once even on first entry and starts an unknown Alpine in the mountains', async () => {
    const now = currentWorld(), before = oldWorld()
    const oldKey = visited('public-alpine#4', before)
    expect((await tap(before, { room: 'public-alpine#4', slot: 4 })).asked).toEqual([oldKey])
    const key = visited('public-alpine#5', now)
    expect((await tap(now, { room: 'public-alpine#6', slot: 6 })).asked).toEqual([key])
    applyPlanet('ice', 4, { resetWorld: true })
    expect((await tap(now, { room: 'public-alpine#5', slot: 5, started: false })).asked).toEqual([key])
  })

  it('replaces the first guess if an unknown room answers with old ground', async () => {
    const world = oldWorld()
    applyPlanet('ice', 4, { resetWorld: true })
    const { asked } = await tap(world, { room: 'public-alpine#10', slot: 10 })
    expect(asked).toHaveLength(2)
    expect(currentTerrainSettings()).toMatchObject({ alpineRevision: 0, alpineRelief: 0 })
    applyPlanet('ice', 4, { resetWorld: true })
    expect((await tap(world, { room: 'public-alpine#10', slot: 10, started: false })).asked).toEqual([asked[1]])
  })

  it('ends on the room\'s ground at the cost of one more build when the room was opened again on the old one', async () => {
    const key = visited('public-alpine#7', currentWorld()), before = oldWorld()
    const { asked } = await tap(before, { room: 'public-alpine#7', slot: 7 })
    expect(asked).toHaveLength(2)
    expect(asked[0]).toBe(key)
    expect(currentTerrainSettings()).toMatchObject({ alpineRevision: 0, alpineRelief: 0 })
    // It has seen the old ground now, so the next return is today's single build.
    applyPlanet('ice', 4, { resetWorld: true })
    expect((await tap(before, { room: 'public-alpine#7', slot: 7 })).asked).toEqual([asked[1]])
  })

  it('ends on the room\'s ground when the room moved to the current one meanwhile', async () => {
    const oldKey = visited('public-alpine#8', oldWorld()), world = currentWorld()
    const { asked } = await tap(world, { room: 'public-alpine#8', slot: 8 })
    expect(asked).toHaveLength(2)
    expect(asked[0]).toBe(oldKey)
    expect(currentTerrainSettings()).toMatchObject({ alpineRevision: 2, alpineRelief: 4 })
    applyPlanet('ice', 4, { resetWorld: true })
    expect((await tap(world, { room: 'public-alpine#8', slot: 8 })).asked).toEqual([asked[1]])
  })

  it('remembers public Alpine rooms only, and a made one never speaks for the planet', () => {
    const now = currentWorld()
    enter('public-alpine#9', oldWorld())
    enter(MADE, now)
    enter('friends', now)
    expect([MADE, 'public-alpine#9', 'public-alpine', 'friends'].map(onCurrentAlpineGround)).toEqual([true, false, false, false])
  })
})

describe('what the room makes of it', () => {
  const empty = ({ room, first }: ReturnType<typeof opened>) => {
    first.leave()
    for (let t = 0; t < 20; t++) { clock += 1000; room.tick() }
    return room
  }
  it.each([
    ['a new room', () => new Room('public-alpine', { now: () => clock })],
    ['a room with someone in it', () => opened().room],
    ['an old room with someone in it', () => opened(0).room],
    ['an emptied room', () => empty(opened())],
    ['an emptied old room', () => empty(opened(0))],
  ])('%s keeps the same world whichever ground the page came with', (_, make) => {
    const answers = [false, true].map(currentGround => {
      clock = 0
      const room = make()
      return { welcome: join(room, offer(currentGround)).world, params: room.snapshot().params }
    })
    expect(answers[1]).toEqual(answers[0])
  })
})
