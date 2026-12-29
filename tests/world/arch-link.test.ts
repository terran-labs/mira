/**
 * World arch (#993): `?arch=1`. What must stay true: a link that opens its own world has the arch in
 * the first ground built, also when somebody asks to enter before that ground is there, a shared world
 * and somebody else's room are left exactly as they are, the
 * console says when the link did nothing, and the cover of an entry lifts on a whole picture in the
 * ring, or lifts all the same when that picture does not come.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3, WebGPUCoordinateSystem, type WebGPURenderer } from 'three/webgpu'
import { params, worldSeed } from '../../shared/params'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { type Peer, Room } from '../../server/room'
import type { Game } from '../../src/core/Game'
import { EntryWorld } from '../../src/core/entryWorld'
import { FirstVisit } from '../../src/core/firstVisit'
import { PublicPreviews, canonicalNameSeed, canonicalSeed, joinRoom } from '../../src/core/publicWorlds'
import { DEFAULT_ROOM, isDefaultRoom, roomFromQuery } from '../../src/core/roomAddress'
import { applyStartWorld } from '../../src/core/startWorld'
import { applyRoomWorld } from '../../src/net/params'
import { savedWorldPlan } from '../../src/ui/galaxy/savedWorlds'
import { ArchLink } from '../../src/world/arch/archLink'
import { archFacePose, FAR_VIEW_LIVE, type PortalPose } from '../../src/world/arch/contract'
import { FarView } from '../../src/world/arch/FarView'
import { worldArch } from '../../src/world/arch/params'
import { WorldArch } from '../../src/world/arch/WorldArch'
import { applyPlanet, currentPlanet } from '../../src/world/planets'
import { FirstWorld } from '../../src/world/terrain/firstWorld'

/** One client's connection, keeping what the room says to it. */
class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close(): void {}
  of<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] { return this.json.filter(m => m.type === type) as never }
}

const SEED = 373048
const seedBefore = worldSeed.value

afterEach(() => {
  vi.useRealTimers()
  params.set(worldArch.def.id, worldArch.def.default)
  params.set(worldSeed.def.id, seedBefore)
})

/** A page opened at `address` on Alpine: what main.ts does with the link, up to the first ground. */
function open(address: string, resumed = false) {
  const query = new URLSearchParams(address), said: string[] = []
  const seed = Number(query.get('seed'))
  if (seed) params.set(worldSeed.def.id, seed)
  const link = new ArchLink(query.get('arch') === '1', line => said.push(line))
  link.start(query, 'alpine', resumed)
  return { link, said, query, arch: () => worldArch.value }
}

/** The room's answer to a hello that says of its world and of what it can read what the real client's says (src/net/index.ts). */
function enterRoom(room: Room, name: string, world: Record<string, unknown> = {}) {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, sparseWorld: true, alpineRelief4: true, name, params: world }))
  return peer.of('welcome')[0]
}

/** The page is in `room`: its world goes in and the room's comes back, is put in force, and the link is told, as at every welcome. */
function welcomed(page: ReturnType<typeof open>, room: Room): void {
  applyRoomWorld(enterRoom(room, 'Visitor', params.snapshot('world', true)).params)
  page.link.welcome()
}

describe('a link that asks for the world arch', () => {
  it('skips the lobby only for an arch link opening its own world', () => {
    const alpine = `planet=alpine&seed=${SEED}`
    const direct = (address: string, resumed = false) => open(address, resumed).query.has('autoplay')
    expect(direct(`${alpine}&arch=1`)).toBe(true)
    expect(direct('room=our-own&arch=1')).toBe(true)
    expect(direct('planet=alpine&arch=1')).toBe(false)
    expect(direct(`${alpine}&arch=1`, true)).toBe(false)
    expect(direct(`${alpine}&arch=1&forge`)).toBe(false)
    expect(direct(alpine)).toBe(false)
  })

  it.each([`planet=alpine&seed=${SEED}&arch=1`, 'planet=alpine&room=our-own&arch=1', `seed=${SEED}&room=our-own&arch=1`])('has it in the first ground of a world of its own: %s', address => {
    const page = open(address)
    expect(page.arch()).toBe(true)
    page.link.join(true)
    welcomed(page, new Room('our-own'))
    expect(page.arch()).toBe(true)
    expect(page.said).toEqual([])
  })

  it('has nothing to say to a guest who finds the arch standing', () => {
    const room = new Room('our-own')
    enterRoom(room, 'Host', { [worldArch.def.id]: true })
    const page = open('planet=alpine&room=our-own&arch=1')
    page.link.join(true)
    welcomed(page, room)
    expect(page.arch()).toBe(true)
    expect(page.said).toEqual([])
  })

  it('leaves a planet\'s shared world as it is, and says so once', () => {
    const page = open('planet=alpine&arch=1')
    expect(page.arch()).toBe(false)
    page.link.join(joinRoom(roomFromQuery(new URLSearchParams('planet=alpine&arch=1')), 'alpine').recipe === null)
    page.link.welcome()
    expect(page.arch()).toBe(false)
    expect(page.said).toHaveLength(1)
  })

  it('does not carry the arch into a shared world the player picks in the lobby instead', () => {
    const page = open(`planet=alpine&seed=${SEED}&arch=1`)
    page.link.join(false)
    expect(page.arch()).toBe(false)
    page.link.welcome()
    expect(page.arch()).toBe(false)
    expect(page.said).toHaveLength(1)
  })

  it('keeps the world of a room somebody else already runs, and says so', () => {
    const page = open('planet=alpine&room=theirs&arch=1')
    const room = new Room('our-own')
    enterRoom(room, 'Host')
    page.link.join(true)
    expect(page.arch()).toBe(true)
    welcomed(page, room)
    expect(page.arch()).toBe(false)
    expect(page.said).toHaveLength(1)
    welcomed(page, room)
    expect(page.said).toHaveLength(1)
  })

  it('leaves a host\'s own choice alone: turned off in the lobby, or put back by a reload', () => {
    const page = open(`planet=alpine&seed=${SEED}&arch=1`)
    params.set(worldArch.def.id, false)
    page.link.join(true)
    page.link.welcome()
    expect(page.arch()).toBe(false)
    const again = open(`planet=alpine&seed=${SEED}&arch=1`, true)
    again.link.join(true)
    again.link.welcome()
    expect(again.arch()).toBe(false)
    expect([...page.said, ...again.said]).toEqual([])
  })

  it('changes nothing when it is absent', () => {
    const changed: string[] = [], off = params.onChange(id => { changed.push(id) })
    const query = new URLSearchParams(`planet=alpine&seed=${SEED}&room=our-own`), said: string[] = []
    const link = new ArchLink(false, line => said.push(line))
    link.start(query, 'alpine', false)
    link.join(true)
    link.join(false)
    link.welcome()
    off()
    expect(changed).toEqual([])
    expect(said).toEqual([])
  })
})

/**
 * The first world goes up while the lobby is in use, and a tap before it stands makes it the world that tap
 * is for (#866). The link has to say then what it says at the entry: said late, the world is built once
 * without the arch and once with it, and the player waits for both.
 */
describe('somebody who asks to enter before the first world stands', () => {
  const reset = () => { for (const p of params.all()) params.set(p.def.id, p.def.default) }
  beforeEach(reset)
  afterEach(reset)

  /** The lobby as main.ts wires it. */
  function lobby(address: string) {
    const query = new URLSearchParams(address), asked = roomFromQuery(query)
    const { source, freshAlpineSelection } = applyStartWorld(query, null, () => 4242)
    const link = new ArchLink(query.get('arch') === '1', () => {})
    link.start(query, currentPlanet().id, false)
    const previews = new PublicPreviews(() => ({ seed: 7111, nameSeed: 8111 }))
    const firstVisit = source === 'fresh' && isDefaultRoom(asked) ? new FirstVisit(previews) : undefined
    const first = new FirstWorld(), shell = { room: isDefaultRoom(asked) ? DEFAULT_ROOM : asked, enteringSavedWorld: false }
    const entry = new EntryWorld({ query, saved: false, freshAlpineSelection, shell, firstVisit, previews })
    const own = () => entry.settle(entry.room().asked).target.recipe === null
    return {
      room(name: string) { shell.room = name; entry.firstVisit?.nameRoom(name) },
      tap(card: () => void = () => {}, saved = false) { first.choose(() => { card(); link.choose(saved || own(), saved) }) },
      /** What the world is built with, once for every time it is built. */
      async build() {
        const built: boolean[] = []
        await first.build({} as Game, function* () { built.push(worldArch.value as boolean) })
        return built
      },
      enter(card: () => void = () => {}, saved = false) { shell.enteringSavedWorld = saved; card(); link.join(own(), shell.enteringSavedWorld) },
    }
  }
  /** A planet's card in the lobby (Shell.ts): it puts every shared setting back to its default first. */
  const ice = () => { applyPlanet('ice', canonicalSeed('ice'), { nameSeed: canonicalNameSeed('ice'), source: 'preset', resetWorld: true }) }

  it.each<[string, string, string | null, (() => void) | undefined, boolean]>([
    ['a room named in the lobby', 'arch=1', 'our-own', undefined, true],
    ['a link to a room', 'room=our-own&arch=1', null, undefined, true],
    ['a link with a seed', `seed=${SEED}&arch=1`, null, undefined, true],
    ['a link with a seed, and then a planet picked', `seed=${SEED}&arch=1`, null, ice, false],
    ['a planet\'s shared world', 'arch=1', null, undefined, false],
    ['a room named in the lobby, with no such link', '', 'our-own', undefined, false],
  ])('%s: the world is built once, as it is entered', async (_name, address, room, card, arch) => {
    const page = lobby(address)
    if (room) page.room(room)
    page.tap(card)
    expect(await page.build()).toEqual([arch])
    const changed: string[] = [], stop = params.onChange(id => { changed.push(id) })
    page.enter(card)
    stop()
    expect(changed).not.toContain(worldArch.def.id)
    expect(worldArch.value).toBe(arch)
  })

  it('keeps a saved world’s own ring setting whether picked before or after the first build', async () => {
    const results = []
    for (const ring of [false, true]) {
      for (const early of [true, false]) {
        reset()
        const page = lobby('arch=1')
        const plan = savedWorldPlan({
          id: '85a59c1f-a196-4539-a852-433615870a1b', savedAt: 1, recipeId: 'alpine', seed: SEED,
          world: { mira: 'world', version: 1, values: { 'terrain.look': 2, 'world.seed': SEED, 'world.arch': ring } },
        }, params.all().map(p => p.def))
        const restore = () => params.applySnapshot(plan, 'local')
        if (early) page.tap(restore, true)
        const built = await page.build()
        page.enter(restore, true)
        results.push({ early, ring, built, entered: worldArch.value })
      }
    }
    expect(results).toEqual([
      { early: true, ring: false, built: [false], entered: false },
      { early: false, ring: false, built: [false], entered: false },
      { early: true, ring: true, built: [true], entered: true },
      { early: false, ring: true, built: [false], entered: true },
    ])
  })

  it('has the arch again after a planet picked and thought better of', async () => {
    const page = lobby(`seed=${SEED}&arch=1`)
    page.tap(ice)
    page.tap()
    expect(await page.build()).toEqual([true])
    page.enter()
    expect(worldArch.value).toBe(true)
  })

  it('does not raise it again over a hand that turned it off', async () => {
    const page = lobby(`seed=${SEED}&arch=1`)
    params.set(worldArch.def.id, false)
    page.tap()
    expect(await page.build()).toEqual([false])
    page.enter()
    expect(worldArch.value).toBe(false)
  })

  it.each([['named after all', `seed=${SEED}&arch=1`, null, 'our-own', true], ['cleared again', 'arch=1', 'our-own', '', false]])('goes by the entry when the room is %s', async (_name, address, before, after, arch) => {
    const page = lobby(address as string)
    if (before) page.room(before as string)
    page.tap(before ? undefined : ice)
    await page.build()
    page.room(after as string)
    page.enter()
    expect(worldArch.value).toBe(arch)
  })
})

describe('entering a world in sight of its arch', () => {
  const aperture: PortalPose = { p: [40, 12, -30], n: [0, 0, 1], up: [0, 1, 0] }
  const enter = (view: unknown, at = { x: 40, y: 8, z: 60 }) => Object.assign(Object.create(WorldArch.prototype), {
    view, aperture, face: archFacePose(aperture, true), front: true, arch: null, destinations: [], v: new Vector3(),
    game: { camera: new PerspectiveCamera(60, 1.6, 0.1, 2000) }, options: { vehicle: () => ({ body: { translation: () => at } }) },
  }) as WorldArch

  it('lifts the cover on a picture that has cleared', async () => {
    const renderer = {
      coordinateSystem: WebGPUCoordinateSystem, toneMappingExposure: 1, autoClear: true,
      getRenderTarget: () => null, setRenderTarget: () => {}, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0, render: () => {},
      getClearColor: () => {}, getClearAlpha: () => 1, setClearColor: () => {},
    } as unknown as WebGPURenderer
    const view = new FarView({ renderer, tier: () => FAR_VIEW_LIVE, worker: false })
    const camera = new PerspectiveCamera(60, 1.6, 0.1, 2000)
    camera.position.set(40, 12, -10)
    camera.updateMatrixWorld()
    view.setDestination({ recipe: 'desert', seed: 7 })
    // The far ground itself is made outside the time an entry gives the picture: here it is only as fast as the machine.
    for (let i = 0; i < 20_000 && !view.ready; i++) view.update(camera, aperture, 0.016)
    expect(view.ready).toBe(true)
    // Clear of the haze is what lets a driver on behind it.
    expect(view.canDriveOn).toBe(false)
    await enter(view).warmCpuDuringBatch(async () => {})
    expect(view.canDriveOn).toBe(true)
    view.dispose()
  }, 180_000)

  it('asks again when the directory changes the seed before the first ground arrives', async () => {
    let seed = 1
    const asked = new Set<number>()
    const view = {
      prepare() { asked.add(seed) },
      get farSite() { return asked.has(2) ? aperture : null },
      get ready() { return asked.has(2) },
      stats: { sliced: false }, update() {}, setSide() {},
    }
    await enter(view).warmCpuDuringBatch(async () => {
      if (seed === 2 && !view.ready) throw new Error('The new seat has no ground request')
      seed = 2
    })
    expect([...asked]).toEqual([1, 2])
  })

  it('does not wait for ever for a far world that never comes', async () => {
    vi.useFakeTimers()
    const view = { farSite: null, ready: false, stats: { sliced: false }, prepare: vi.fn(), update: vi.fn(), setSide: vi.fn() }
    let entered = false
    const entry = enter(view).warmCpuDuringBatch(async () => {}).then(() => { entered = true })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(entered).toBe(true)
    await entry
    expect(view.prepare).toHaveBeenCalled()
  })

  it('waits for nothing when the arch is far out of sight', async () => {
    const view = { farSite: null, ready: false, stats: { sliced: false }, prepare: vi.fn(), update: vi.fn(), setSide: vi.fn() }
    await enter(view, { x: 40, y: 8, z: 900 }).warmCpuDuringBatch(async () => {})
    expect(view.prepare).not.toHaveBeenCalled()
  })
})
