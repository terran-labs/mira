/**
 * World arch (#993): another player's vehicle as those beyond the arch see it come out. The real room
 * client, its real copy of a vehicle and a real physics world, on a clock the test winds.
 *
 * The bug: the copy was made where the vehicle's first state said, and then ran after the place it was
 * steered toward, at twice the vehicle's own speed and metres ahead of it. Part of that was the driver's
 * room clock, set anew from a welcome that had waited behind a page busy with the new world.
 */
import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Object3D } from 'three/webgpu'
import { encodeState } from '../../shared/protocol'
import { exitingArch } from '../../src/world/arch/archCrossing'
import type { PortalPose, Vec3Tuple } from '../../src/world/arch/contract'
import { RemoteArrivals } from '../../src/net/arrivals'
import { NetClient } from '../../src/net'
import { netSendRate } from '../../src/net/params'
import { ServerClock } from '../../src/net/Clock'
import { createVehicle } from '../../src/vehicles'
import { emptyInputLike } from './helpers'

vi.mock('../../src/vehicles', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/vehicles')>(),
  createVehicle: vi.fn(),
}))

const SPEED = 15, STEP_MS = 20, SEND_MS = 50, ON_THE_WAY_MS = 20
/** Room seconds when the page's own clock reads nothing. */
const EPOCH = 5000

beforeAll(async () => { await RAPIER.init() })
beforeEach(() => vi.clearAllMocks())

/** Someone parked beyond the arch, in the room when player 2 comes. The door is at x 0, and the way out of it is along x. */
function watcher(watcherAt = 20, start = 0, speed = SPEED, loading?: Promise<boolean>) {
  const arch: PortalPose = { p: [0, 5, 0], n: [1, 0, 0], up: [0, 1, 0] }
  const arrivedByArch = (at: { x: number; y: number; z: number }, v: Vec3Tuple) => exitingArch(arch, at, v)
  const cloud = vi.fn(), sound = vi.fn()
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  world.timestep = STEP_MS / 1000
  const time = { local: 0 }
  const clock = new ServerClock(() => time.local)
  clock.pong(0, EPOCH)
  vi.mocked(createVehicle).mockImplementation(((_game: unknown, _terrain: unknown, kind: string, at: { x: number; y: number; z: number }) => {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(at.x, at.y, at.z))
    world.createCollider(RAPIER.ColliderDesc.ball(0.5), body)
    return { kind, body, ...(loading && {
      game: { precompile() {} }, mountsUnseen: true, bodyReady: false,
      waitForCoveredBody: () => loading, setParked: (park: boolean) => body.setEnabled(!park),
    }), object: new Object3D(), zorb: { followsRemotePose: false }, input: emptyInputLike(), setColors: () => {} }
  }) as never)
  const player = { body: world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(watcherAt, 5, 12)) }
  const info = { id: 2, name: 'Driver', slot: 1, score: 0, kind: 'buggy', colors: ['#123456', '#abcdef'] }
  const net = Object.assign(Object.create(NetClient.prototype), {
    ctx: { arrivedByArch, onRemoteArrival: cloud, audio: { play: sound }, game: { world, time: 0, add: () => {}, input: { state: { fire: false } } }, terrain: {}, player },
    id: 1, clock, players: new Map([[2, info]]), remotes: new Map(), botGear: new Map(), shoves: { size: 0 }, stats: { statesReceived: 0 },
    game: { host: 1 }, gear: { current: 'none' }, groundAt: null, attachEffects: () => () => {}, pendingPadStack: null, frameAt: 0, stallUntil: 0,
    velHistX: [], velHistY: [], velHistZ: [], velHistHead: 0, velHistCount: 0, preVel: [0, 0, 0],
  })
  if (loading) net.arrivals = new RemoteArrivals(() => { cloud(); sound('materialize') })
  /** Where the vehicle truly is: let go at the door at 0 ms. */
  const truth = (ms: number) => start + speed * ms / 1000
  const state = (ms: number) => encodeState({
    id: 2, t: EPOCH + ms / 1000, p: [truth(ms), 5, 0], q: [0, 0, 0, 1], v: [speed, 0, 0], w: [0, 0, 0], input: emptyInputLike(), ...(ms === 0 ? { teleported: true } : {}),
  })
  const x = (): number | undefined => net.remotes.get(2)?.vehicle.body.translation().x
  /** Half a second of it, and where the copy was at every moment it could be drawn. A physics step comes `late` ms after the first state does. */
  const run = (late: number) => {
    const seen: { ms: number; x: number }[] = []
    for (let ms = 0; ms <= 500; ms += 5) {
      time.local = ms
      if (ms >= ON_THE_WAY_MS && (ms - ON_THE_WAY_MS) % SEND_MS === 0) net.onState(state(ms - ON_THE_WAY_MS))
      if ((ms - ON_THE_WAY_MS - late + STEP_MS * 10) % STEP_MS === 0) { net.fixedUpdate(STEP_MS / 1000); world.step() }
      const at = x()
      if (at !== undefined) seen.push({ ms, x: at })
    }
    return seen
  }
  return { net, truth, run, cloud, sound, state, arrivedByArch }
}

describe('a vehicle that comes out of the arch, seen from beyond it', () => {
  it('materializes a teleported pad arrival in a room with a ring without extrapolating backwards', () => {
    const { net, state, cloud, sound } = watcher(20, 100, 0)
    net.onState(state(0))
    expect(cloud).toHaveBeenCalledOnce()
    expect(sound).toHaveBeenCalledWith('materialize', { x: 100, y: 5, z: 0 })
    expect(net.remotes.get(2).buffer.leadIn).toBe(false)
  })

  it('shows a late body quietly out of the ring and with cloud and sound on a pad', async () => {
    for (const pad of [false, true]) {
      let mount = () => {}
      const loading = new Promise<boolean>(resolve => { mount = () => resolve(true) })
      const { net, state, cloud, sound } = watcher(20, pad ? 100 : 0, pad ? 0 : SPEED, loading)
      net.onState(state(0))
      const r = net.remotes.get(2)
      expect(r.vehicle.body.isEnabled()).toBe(false)
      net.fixedUpdate(STEP_MS / 1000)
      mount()
      await new Promise(done => setTimeout(done))
      net.arrivals.update()
      expect(r.vehicle.body.isEnabled()).toBe(true)
      expect(cloud).toHaveBeenCalledTimes(pad ? 1 : 0)
      expect(sound).toHaveBeenCalledTimes(pad ? 1 : 0)
    }
  })

  it('gives the first state a lead-in even when the sender has already cleared the ring', () => {
    const { net, state, cloud, sound } = watcher(20, 10, 100) // 100 m/s after one interval at 10 Hz
    net.onState(state(0))
    expect(cloud).not.toHaveBeenCalled()
    expect(sound).not.toHaveBeenCalled()
    expect(net.remotes.get(2).buffer.leadIn).toBe(true)
  })

  it('recognizes late sends from both faces up to the fleet speed clamp', () => {
    const { arrivedByArch } = watcher()
    // Vehicle.localSafety halves speeds above 500 m/s.
    for (const speed of [10, 50, 100, 500]) for (const direction of [-1, 1]) {
      const vx = speed * direction
      for (const hz of [10, netSendRate.def.min!]) for (const intervals of [0, 1, 1.5]) {
        const x = vx * intervals / hz
        expect(arrivedByArch({ x, y: 5, z: 0 }, [vx, 0, 0]), `${vx} m/s, ${intervals} intervals at ${hz} Hz`).toBe(true)
      }
    }
  })

  it('checks the opening at the plane, including the sill, and rejects old crossings', () => {
    const { arrivedByArch } = watcher()
    const at = { x: 20, y: 5, z: 0 }
    expect(arrivedByArch(at, [100, 0, 100])).toBe(false)
    expect(arrivedByArch(at, [100, 70, 0])).toBe(false)
    expect(arrivedByArch({ ...at, z: 20 }, [100, 0, 100])).toBe(true)
    expect(arrivedByArch({ ...at, x: 40 }, [100, 0, 0])).toBe(false)
  })

  it('recognizes either exit face and rejects stationary, sideways and incoming vehicles', () => {
    const { arrivedByArch } = watcher()
    for (const x of [-1, 1]) {
      const at = { x, y: 5, z: 0 }
      expect(arrivedByArch(at, [x, 0, 0])).toBe(true)
      expect(arrivedByArch(at, [-x, 0, 0])).toBe(false)
      expect(arrivedByArch(at, [0, 0, 0])).toBe(false)
      expect(arrivedByArch(at, [0, 0, x])).toBe(false)
    }
  })

  for (const [where, watcherAt] of [['near by, where its copy is solid', 20], ['far off, where it is not', 200]] as const)
    for (const late of [0, 15]) it(`sets off at its own speed and is never ahead of itself, ${where}, ${late} ms before a physics step`, () => {
      const { truth, run, cloud, sound } = watcher(watcherAt)
      const seen = run(late)
      expect(cloud).not.toHaveBeenCalled()
      expect(sound).not.toHaveBeenCalled()
      expect(seen.length).toBeGreaterThan(50)
      for (const { ms, x } of seen) expect(x).toBeLessThanOrEqual(truth(ms) + 0.05)
      // Over any tenth of a second it covers what a vehicle at that speed covers, the first tenth included.
      for (let i = 0; i + 20 < seen.length; i++) {
        const covered = (seen[i + 20].x - seen[i].x) / 0.1
        expect(covered).toBeGreaterThan(SPEED * 0.8)
        expect(covered).toBeLessThan(SPEED * 1.2)
      }
    })
})

describe('the room clock across the arch', () => {
  it('is not set back by a welcome or a reply read late behind a busy page', () => {
    const time = { local: 1000 }, clock = new ServerClock(() => time.local), room = () => EPOCH + time.local / 1000
    clock.pong(980, room() - 0.01)
    const maps = ['players', 'departed', 'botTraits', 'botKindOverrides', 'botKinds', 'unsentWorld', 'remotes']
    const nothing = ['closeRoom', 'leaveVoiceRoom', 'resetGear', 'finishRemoteDepartures', 'syncBotPlayerCount', 'loadAssignedSeat', 'resetLocalMatchState']
    const net = Object.assign(Object.create(NetClient.prototype), {
      ctx: {}, clock, raceBridge: { disconnect: () => {} }, conn: { open: () => {} },
      ...Object.fromEntries(maps.map(name => [name, new Map()])), ...Object.fromEntries(nothing.map(name => [name, () => {}])),
    })
    net.switchRoom('the-far-world', undefined, true)
    const off = () => Math.abs(clock.now() - room())
    // Written by the server, then 400 ms in the queue of a page that is building the far world.
    const welcome = room()
    time.local += 400
    clock.seed(welcome)
    expect(off()).toBeLessThan(0.02)
    const asked = time.local, answered = room() + 0.01
    time.local += 700
    clock.pong(asked, answered)
    expect(off()).toBeLessThan(0.02)
  })
})
