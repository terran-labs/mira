/**
 * World arch (#993): `?arch=1`. What must stay true: a link that opens its own world has the arch in
 * the first ground built, a shared world and somebody else's room are left exactly as they are, the
 * console says when the link did nothing, and the cover of an entry lifts on a whole picture in the
 * ring, or lifts all the same when that picture does not come.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3, WebGPUCoordinateSystem, type WebGPURenderer } from 'three/webgpu'
import { params, worldSeed } from '../../shared/params'
import { Room } from '../../server/room'
import { joinRoom } from '../../src/core/publicWorlds'
import { roomFromQuery } from '../../src/core/roomAddress'
import { NetClient } from '../../src/net'
import { ArchLink } from '../../src/world/arch/archLink'
import { archFacePose, FAR_VIEW_LIVE, type PortalPose } from '../../src/world/arch/contract'
import { FarView } from '../../src/world/arch/FarView'
import { worldArch } from '../../src/world/arch/params'
import { WorldArch } from '../../src/world/arch/WorldArch'
import { joinRoom as enterRoom } from '../build/joinRoom'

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
  return { link, said, arch: () => worldArch.value }
}

/** The page is in `room`: the real room's answer to its hello, read by the real client, which then calls the link as main.ts has it. */
function welcomed(page: ReturnType<typeof open>, room: Room): void {
  const values = Object.fromEntries(params.all().filter(p => p.def.scope === 'world' && p.value !== p.def.default).map(p => [p.def.id, p.value]))
  const { welcome } = enterRoom(room, 'Visitor', true, '', undefined, '', values)
  const lists = ['players', 'botTraits', 'botKindOverrides', 'botKinds', 'botChargeAim'], readers = ['floeSync', 'chargeAim', 'clock', 'raceBridge']
  const nothing = ['saveAssignedSeat', 'syncBotPlayerCount', 'enterVoiceRoom', 'leaveVoiceRoom', 'updateBotRole', 'applyHostBotOverrides', 'resendUnsent', 'sendHeartbeat', 'sendState', 'event']
  const net = Object.assign(Object.create(NetClient.prototype), {
    ctx: { room: 'our-own', player: {}, terrain: {}, onWelcome: () => page.link.welcome() },
    conn: { state: 'open' }, welcomed: false, hostTerm: 0, botRams: {}, heartbeat: { paused: false }, pauseReason: null, seat: { bounds: {} },
    ...Object.fromEntries(lists.map(name => [name, new Map()])), ...Object.fromEntries(readers.map(name => [name, { reset: () => {}, seed: () => {}, receive: () => {}, update: () => {} }])),
    ...Object.fromEntries(nothing.map(name => [name, () => {}])),
  })
  net.onMessage(welcome)
}

describe('a link that asks for the world arch', () => {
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
    enterRoom(room, 'Host', true, '', undefined, '', { [worldArch.def.id]: true })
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
