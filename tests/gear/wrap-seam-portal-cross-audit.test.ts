import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { Bungee, type BungeeVehicle } from '../../src/gear/bungee/Bungee'
import { Lasers } from '../../src/gear/Lasers'
import { Pesters } from '../../src/gear/pester/Pesters'
import { PortalGun, type PortalVehicle } from '../../src/gear/portal/PortalGun'
import { Yoink, type YoinkVehicle } from '../../src/gear/yoink/Yoink'
import { BigRed } from '../../src/gear/BigRed'
import { aimFrom } from '../../src/gear/aim'

beforeAll(async () => { await initPhysics() })

function makeMockGame(world: RAPIER.World) {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
  camera.position.set(0, 5, 10)
  camera.lookAt(0, 0, 0)
  camera.updateMatrixWorld()
  return {
    scene,
    camera,
    world,
    time: 10,
    renderer: { toneMappingExposure: 1 },
    input: { state: { fire: false, brakes: false }, suspended: false, typing: false, external: { fire: false }, onClear: () => () => {} },
    add: vi.fn(),
    remove: vi.fn(),
    invalidatePostHistory: vi.fn(),
    registerCoveredWarm: undefined,
  } as unknown as Game
}

function makeVehicle(world: RAPIER.World, x: number, y: number, z: number): {
  body: RAPIER.RigidBody
  object: THREE.Object3D
  teleportSeq: number
  teleportPose: (pos: THREE.Vector3, rot: THREE.Quaternion, vel: THREE.Vector3, ang: THREE.Vector3) => void
  carryPose: (turn: THREE.Matrix4) => void
} {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, y, z))
  world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.6, 2), body)
  const object = new THREE.Object3D()
  object.position.set(x, y, z)
  const v = {
    body,
    object,
    teleportSeq: 0,
    teleportPose(pos: THREE.Vector3, rot: THREE.Quaternion, vel: THREE.Vector3, ang: THREE.Vector3) {
      body.setTranslation(pos, true)
      body.setRotation(rot, true)
      body.setLinvel(vel, true)
      body.setAngvel(ang, true)
      object.position.copy(pos)
      object.quaternion.copy(rot)
      v.teleportSeq++
    },
    carryPose(turn: THREE.Matrix4) {
      const t = body.translation(), lv = body.linvel()
      const at = new THREE.Vector3(t.x, t.y, t.z).applyMatrix4(turn)
      body.setTranslation(at, true)
      body.setLinvel(new THREE.Vector3(lv.x, lv.y, lv.z).applyQuaternion(new THREE.Quaternion().setFromRotationMatrix(turn)), true)
      object.position.copy(at)
      v.teleportSeq++
    },
  }
  return v
}

describe('cross-gear portal transit, ±1024 m wrap seam, and degenerate aim/shot guards', () => {
  it('drops an active Yoink vehicle carry immediately when either holder or load transits a portal', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const game = makeMockGame(world)
    const holder = makeVehicle(world, 0, 2, 0)
    const load = makeVehicle(world, 0, 2, -10)
    const sent: unknown[] = []
    const vehicles = new Map<number, YoinkVehicle>([[1, holder], [2, load]])

    const yoink = new Yoink(game, {
      self: () => 1,
      vehicleOf: (id) => vehicles.get(id),
      vehicleIds: () => [1, 2],
      owns: () => true,
      lagOf: () => 0,
      wrapSize: () => 2048,
      inHand: () => true,
      send: (w) => sent.push(w),
    })

    expect(yoink.press()).toBe('grab')
    expect(yoink.holding).toBe(2)

    // Holder transits a portal 500 m away -> carry must drop instead of yanking load across the map.
    holder.teleportPose(new THREE.Vector3(500, 20, 0), new THREE.Quaternion(), new THREE.Vector3(0, 0, -10), new THREE.Vector3())
    yoink.fixedUpdate(1 / 60)

    expect(yoink.holding).toBeNull()
    expect(sent.some((m) => (m as { s?: string; to?: number }).s === 'drop' && (m as { to?: number }).to === 2)).toBe(true)

    // Remote carry dropped when the carried local vehicle teleports through a portal.
    yoink.applyRemote(2, { s: 'grab', to: 1 })
    expect(yoink.holderOf(1)).toBe(2)
    holder.teleportPose(new THREE.Vector3(-400, 12, 0), new THREE.Quaternion(), new THREE.Vector3(0, 0, -8), new THREE.Vector3())
    yoink.fixedUpdate(1 / 60)
    expect(yoink.holderOf(1)).toBeNull()

    yoink.dispose()
    world.free()
  })

  it('triggers Plasma Thunder proximity fuse across the ±1024 m toroidal wrap seam', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const game = makeMockGame(world)
    const detonated: Array<{ cause: string; victim?: number }> = []
    const lasers = new Lasers(game, {
      bodyOf: () => undefined,
      judgedId: () => null,
      isVehicleBody: () => false,
      onHit: vi.fn(),
      judged: () => [{ id: 2, x: -1023, y: 2, z: 0, clearance: 1 }],
      ownsShot: () => true,
      onDetonate: (_s, _id, cause, _at, victim) => detonated.push({ cause, victim }),
      terrain: () => ({ heightAt: () => 0, wrapSize: 2048 } as never),
    })

    // Fire from +1021 east (+X) toward target at -1023 (only 4 m across the ±1024 seam).
    // Age > fuse arm time so the fuse is active as it passes x = +1025 (= -1023 wrapped).
    lasers.spawn(1, { id: 1, o: [1000, 2, 0], d: [1, 0, 0], boost: 0, t: 0, k: 'red' }, 0)
    for (let i = 0; i < 60 && detonated.length === 0; i++) {
      game.time += 1 / 60
      lasers.fixedUpdate(1 / 60)
    }

    expect(detonated).toEqual([{ cause: 'fuse', victim: 2 }])
    lasers.dispose()
    world.free()
  })

  it('re-images PortalGun prevVehiclePos across ±1024 m wrap jumps and wraps exit floor probes into canonical bounds', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const game = makeMockGame(world)
    const vehicle = makeVehicle(world, 1023.5, 2.6, 0)
    vehicle.body.setLinvel({ x: 20, y: 0, z: 0 }, true)
    const queriedXs: number[] = []
    const portals = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => vehicle as unknown as PortalVehicle,
      terrain: () => ({
        heightAt: () => 0,
        supportBelow: (x: number) => { queriedXs.push(x); return 0 },
      } as never),
      wrapSize: () => 2048,
      inHand: () => true,
    })

    // Place Portal A right on the seam at -1023.5 facing -X, and Portal B at +1023.9 facing +X (exit emerges past +1024!).
    expect(portals.placeLocalPose(0, { p: [-1023.5, 2.6, 0], n: [-1, 0, 0], up: [0, 1, 0] })).toBe(true)
    expect(portals.placeLocalPose(1, { p: [1023.9, 2.6, 40], n: [1, 0, 0], up: [0, 1, 0] })).toBe(true)

    // Seed prevVehiclePos at +1023.5, then simulate a toroidal wrap jump to -1023.2 (moving +X through Portal A).
    portals.postPhysics(1 / 60)
    vehicle.body.setTranslation({ x: -1023.2, y: 2.6, z: 0 }, true)
    portals.postPhysics(1 / 60)

    expect(vehicle.teleportSeq).toBe(1)
    // 0.3 m through Portal A is 0.3 m out of Portal B: 1023.9 + 0.3 = 1024.2 wraps to -1023.8; supportBelow must be queried in canonical [-1024, 1024].
    const pos = vehicle.body.translation()
    expect(pos.x).toBeCloseTo(-1023.8, 3)
    expect(pos.x).toBeGreaterThanOrEqual(-1024)
    expect(pos.x).toBeLessThan(1024)
    expect(queriedXs.length).toBeGreaterThan(0)
    for (const x of queriedXs) {
      expect(x).toBeGreaterThanOrEqual(-1024)
      expect(x).toBeLessThan(1024)
    }

    portals.dispose()
    world.free()
  })

  it('rejects non-finite/zero-velocity remote hooks and cleans up remote Bungee cords when target teleports', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const game = makeMockGame(world)
    const me = makeVehicle(world, 0, 2, 0)
    const remote = makeVehicle(world, 0, 2, -20)
    const vehicles = new Map<number, BungeeVehicle>([[1, me], [2, remote]])

    const fakeWindow = { addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as Window
    const bungee = new Bungee(game, {
      self: () => 1,
      vehicleOf: (id) => vehicles.get(id),
      idOfBody: (h) => (h === me.body.handle ? 1 : h === remote.body.handle ? 2 : null),
      owns: (id) => id === 1,
      lagOf: () => 0,
      wrapSize: () => 2048,
      now: () => game.time,
      inHand: () => true,
    }, fakeWindow)

    // Non-finite and zero-velocity remote hooks are ignored instead of occupying tether slots forever.
    bungee.applyRemote(2, { s: 'hook', o: [Number.NaN, 0, 0], d: [1, 0, 0], t: 10 })
    expect(bungee.cordOf(2)).toBeNull()
    bungee.applyRemote(2, { s: 'hook', o: [0, 2, -20], d: [0, 0, 0], t: 10 })
    expect(bungee.cordOf(2)).toBeNull()

    // Attached remote cord tied to local vehicle snaps cleanly when local vehicle transits a portal.
    bungee.applyRemote(2, { s: 'on', to: 1, r: 20 })
    expect(bungee.cordOf(2)?.to).toBe(1)
    bungee.fixedUpdate(1 / 60)
    me.teleportPose(new THREE.Vector3(300, 10, 0), new THREE.Quaternion(), new THREE.Vector3(0, 0, -10), new THREE.Vector3())
    bungee.fixedUpdate(1 / 60)
    expect(bungee.cordOf(2)).toBeNull()

    // Local launch with zero/NaN direction falls back to finite unit aim instead of hanging frozen.
    expect(bungee.launch([0, 0, 0])).toBe(true)
    expect(bungee.cordOf(1)?.flying).toBe(true)

    bungee.dispose()
    world.free()
  })

  it('rejects non-finite shots and guards zero-length directions in Lasers, Pesters, BigRed, and aimFrom', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const game = makeMockGame(world)
    const me = makeVehicle(world, 0, 2, 0)

    const lasers = new Lasers(game, {
      bodyOf: () => me.body,
      judgedId: () => null,
      isVehicleBody: () => false,
      onHit: vi.fn(),
    })
    lasers.spawn(1, { id: 1, o: [Number.NaN, 0, 0], d: [0, 0, -1], boost: 0, t: 0 })
    lasers.spawn(1, { id: 2, o: [0, 2, 0], d: [0, Number.NaN, 0], boost: 0, t: 0 })
    expect(lasers.count).toBe(0)
    lasers.spawn(1, { id: 3, o: [0, 2, 0], d: [0, 0, 0], boost: 0, t: 0 })
    expect(lasers.count).toBe(1)
    expect(lasers.shotState(1, 3)!.vel.length()).toBeGreaterThan(1)
    lasers.dispose()

    const pesters = new Pesters(game, {
      self: () => 1,
      bodyOf: () => me.body,
      vehicleIds: () => [1],
      judges: () => true,
      heightAt: () => 0,
      wrapSize: () => 2048,
      inHand: () => true,
      launch: vi.fn(),
      onCatch: vi.fn(),
    })
    pesters.spawn(1, { id: 1, o: [0, Number.NaN, 0], d: [0, 0, -1], boost: 0, t: 0, k: 'pester' })
    expect(pesters.count).toBe(0)
    pesters.spawn(1, { id: 2, o: [0, 2, 0], d: [0, 0, 0], boost: 0, t: 0, k: 'pester' })
    expect(pesters.count).toBe(1)
    expect(Math.hypot(...pesters.list()[0].velocity)).toBeGreaterThan(1)
    pesters.dispose()

    const fired: [number, number, number][] = []
    const bigRed = new BigRed(game, {
      control: () => ({ fire: false, direction: [0, 0, 0] }),
      body: () => me.body,
      object: () => me.object,
      inHand: () => true,
      fire: (d) => fired.push(d),
    })
    bigRed.charge = 1
    expect(bigRed.letGo(true)).toBe(true)
    expect(Math.hypot(...fired[0])).toBeCloseTo(1, 5)
    bigRed.dispose()

    const aim = aimFrom(game, me.body, 0)
    expect(Math.hypot(aim.d.x, aim.d.y, aim.d.z)).toBeCloseTo(1, 5)
    world.free()
  })
})
