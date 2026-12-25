/**
 * A player who changes truck stays in view until the new one is whole (#1092).
 *
 * The bug this catches: another player drives up in an Omega, picks the Behemoth, and is gone from
 * the road for a quarter of a second while its body loads. They keep the truck they are seen in
 * until the new body has mounted, and are never drawn twice or lost.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { NetClient } from '../../src/net'
import { RemoteArrivals } from '../../src/net/arrivals'
import { createVehicle } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { unseenBodyWait } from '../../src/vehicles/unseenBody'

vi.mock('../../src/vehicles', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/vehicles')>(),
  createVehicle: vi.fn(),
}))

const ID = 2
const STOCK = 0
const [BEHEMOTH, LEVIATHAN] = vehicleConfigs('omega').map(c => c.id).filter(id => id !== STOCK)

interface Truck {
  config: number
  at: THREE.Vector3
  turned: THREE.Quaternion
  disposed: boolean
  setColors: ReturnType<typeof vi.fn>
  dispose(): void
  /** Its body's file has arrived and mounted (true), or could not be loaded (false). */
  arrive(ok?: boolean): Promise<void>
}

/** A room with one other player, in a stock Omega, and every vehicle built for them since. */
function room() {
  /** The physics world's bodies, by handle. */
  const world = new Map<unknown, unknown>()
  /** What the player looking on can see. */
  const drawn = new Set<Truck>()
  const built: Truck[] = []
  const game = {
    precompile() {},
    world: { getRigidBody: (handle: unknown) => world.get(handle) },
    add() {},
    remove(v: Truck, dispose = true) { if (dispose) v.dispose() },
  }
  function build(config: number, ready: boolean, x = 0): Truck {
    let arrive: (ok: boolean) => void = () => {}
    const mounted = new Promise<boolean>(resolve => { arrive = resolve })
    const at = new THREE.Vector3(x, 1, 0)
    const turned = new THREE.Quaternion()
    const body = {
      handle: {},
      translation: () => at, rotation: () => turned, bodyType: () => 0,
      setRotation(q: THREE.Quaternion) { turned.copy(q) },
    }
    const v = {
      kind: 'omega', config, game, body, at, turned, disposed: false, bodyReady: ready, mountsUnseen: true,
      object: new THREE.Object3D(), zorb: { followsRemotePose: false }, setColors: vi.fn(),
      waitForCoveredBody: () => mounted,
      setParked(parked: boolean) { if (parked) drawn.delete(v); else drawn.add(v) },
      teleport(p: THREE.Vector3) { at.copy(p) },
      snapPose(p: THREE.Vector3, q: THREE.Quaternion) { at.copy(p); turned.copy(q) },
      dispose() { v.disposed = true; drawn.delete(v); world.delete(body.handle) },
      async arrive(ok = true) { v.bodyReady = ok; arrive(ok); await settle() },
    }
    world.set(body.handle, body)
    drawn.add(v)
    built.push(v)
    return v
  }
  vi.mocked(createVehicle).mockImplementation(((_g: unknown, _t: unknown, _k: unknown, p: THREE.Vector3, _h: number, config: number) => build(config, config === STOCK, p.x)) as never)
  const old = build(STOCK, true)
  const changed = vi.fn()
  const forget = { forget() {} }
  const net = Object.create(NetClient.prototype)
  Object.assign(net, {
    ctx: { game, terrain: {}, onRemoteVehicleChanged: changed },
    remotes: new Map([[ID, { vehicle: old, info: profile(STOCK), owned: true, releasePose() {}, disposeEffects() {}, clearance: 1, buffer: { states: [] } }]]),
    attachEffects: () => () => {}, tintRemote: vi.fn(), changing: new Map(), arrivals: new RemoteArrivals(),
    bungee: forget, yoink: forget, pesters: forget,
  })
  return { net, old, built, changed, seen: () => [...drawn], driving: () => net.remotes.get(ID)?.vehicle }
}
function profile(vcfg: number, colors = ['#111111', '#222222']) { return { id: ID, name: 'Guest', kind: 'omega', vcfg, colors } }
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

describe('another player changing to a truck whose body is still on its way', () => {
  it('is seen in the old one until the new one is whole, then in the new one where the old one was', async () => {
    const r = room()
    r.net.applyProfile(profile(BEHEMOTH))
    const next = r.built[1]
    await settle()
    expect(r.seen(), 'gone, or drawn twice, while the body loads').toEqual([r.old])
    expect(r.driving(), 'the truck in view is no longer the one being steered').toBe(r.old)

    // They drive on and pick new colours before it arrives.
    r.old.at.set(40, 3, -7)
    r.old.turned.set(0, 1, 0, 0)
    r.net.applyProfile(profile(BEHEMOTH, ['#abcdef', '#fedcba']))
    expect(r.built, 'the same truck was built again').toHaveLength(2)

    await next.arrive()
    expect(r.seen()).toEqual([next])
    expect(r.driving()).toBe(next)
    expect(r.old.disposed).toBe(true)
    expect(next.at.toArray()).toEqual([40, 3, -7])
    expect(next.turned.toArray()).toEqual([0, 1, 0, 0])
    expect(next.setColors.mock.lastCall?.slice(0, 2)).toEqual(['#abcdef', '#fedcba'])
    expect(r.changed).toHaveBeenCalledExactlyOnceWith(next)
  })

  it('changes over at the limit when the body never arrives, and at once when it cannot', async () => {
    const never = room()
    never.net.applyProfile(profile(BEHEMOTH))
    await vi.advanceTimersByTimeAsync(unseenBodyWait.value * 1000 - 1)
    expect(never.seen()).toEqual([never.old])
    await vi.advanceTimersByTimeAsync(1)
    expect(never.seen(), 'a stale truck for ever').toEqual([never.built[1]])

    const failed = room()
    failed.net.applyProfile(profile(BEHEMOTH))
    await failed.built[1].arrive(false)
    expect(failed.seen()).toEqual([failed.built[1]])
  })

  it('who changes again gets only the last one, however late the first body lands', async () => {
    const r = room()
    r.net.applyProfile(profile(BEHEMOTH))
    r.net.applyProfile(profile(LEVIATHAN))
    const [, first, last] = r.built
    expect(first.disposed).toBe(true)
    await first.arrive()
    expect(r.seen()).toEqual([r.old])
    await last.arrive()
    expect(r.seen()).toEqual([last])
  })

  it('who changes back keeps the truck they never left', async () => {
    const r = room()
    r.net.applyProfile(profile(BEHEMOTH))
    r.net.applyProfile(profile(STOCK))
    await r.built[1].arrive()
    expect(r.seen()).toEqual([r.old])
    expect(r.driving()).toBe(r.old)
    expect(r.built[1].disposed).toBe(true)
  })

  it('who leaves takes both trucks with them', async () => {
    const r = room()
    r.net.applyProfile(profile(BEHEMOTH))
    r.net.removeRemote(ID)
    await r.built[1].arrive()
    expect(r.seen()).toEqual([])
    expect(r.built.every(v => v.disposed), 'a truck left behind').toBe(true)
    expect(r.driving()).toBeUndefined()
  })
})
