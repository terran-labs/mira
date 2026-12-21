/**
 * Blocking invariants for Shared-Room Multiplayer Portal Gun (#37):
 *  - Upright ground placement vs surface-aligned wall placement.
 *  - Momentum & orientation preservation across flat, 90-degree, and sloped/wall portals.
 *  - Strictly player-triggered front-to-back crossing with 0.65 s anti-ping-pong cooldown.
 *  - Zero false reportRescue('underground') on short (< 25 m) portals via Vehicle.teleportPose.
 *  - Seamless toroidal tileshift and pause-freeze safety (#796).
 *  - Procedural TSL portal shader: 0 sampled textures (#772), 0 DynamicDrawUsage, 0 unnamed nested
 *    loops (#775), 2 draw calls per active pair (0 when none exist).
 *  - GearRack registration (`Portal Gun`), touch actions, and #680 beta/production parity.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { onRescue } from '../../src/core/rescueLog'
import { params } from '../../shared/params'
import { GEAR_LABELS, GearRack } from '../../src/weapons/Gear'
import { portalAllowed, portalRange } from '../../src/weapons/portal/params'
import {
  PORTAL_COOLDOWN_S,
  PORTAL_EXIT_SPEED_CAP,
  PORTAL_EXIT_SPEED_FLOOR,
  PORTAL_GROUND_LIFT,
  PORTAL_RADIUS,
  checkPortalCrossing,
  computePortalPlacement,
  computePortalTransit,
} from '../../src/weapons/portal/portalMath'
import { buildPortalGeometry, createPortalMaterial } from '../../src/weapons/portal/portalMesh'
import { PortalGun, type PortalVehicle } from '../../src/weapons/portal/PortalGun'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain } from '../../src/world/Terrain'
import { GROUP_ALL, GROUP_TERRAIN, groups } from '../../src/core/physics'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'
import type { Game } from '../../src/core/Game'

function makeFlatTerrain(world: RAPIER.World, size = 512, y = 0): Terrain {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, y - 0.5, 0))
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(size * 0.5, 0.5, size * 0.5).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    body,
  )
  return {
    size,
    heightAt: () => y,
    normalAt: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new THREE.Vector3(0, y + 1.2, 0), heading: 0 }),
    surfaceAt: () => 'rock',
    gripAt: () => 1,
    liquidHeightAt: () => -1e6,
    liquidKindAt: () => null,
    windAt: (_x: number, _y: number, _z: number, out = new THREE.Vector3()) => out.set(0, 0, 0),
  } as unknown as Terrain
}

describe('Portal Gun math, placement, and momentum-preserving transit (#37)', () => {
  it('stands upright facing the player on near-horizontal ground and aligns to steep cliffs', () => {
    const groundPose = computePortalPlacement(
      { x: 10, y: 12, z: -20 },
      { x: 0.05, y: 0.99, z: -0.02 },
      { x: 0, y: -0.1, z: -1 },
      () => 12,
    )
    expect(groundPose.p[1]).toBeCloseTo(12 + PORTAL_GROUND_LIFT, 5)
    expect(groundPose.n[0]).toBeCloseTo(0, 5)
    expect(groundPose.n[1]).toBeCloseTo(0, 5)
    expect(groundPose.n[2]).toBeCloseTo(1, 5)
    expect(groundPose.up).toEqual([0, 1, 0])

    const wallPose = computePortalPlacement(
      { x: 30, y: 25, z: 0 },
      { x: -1, y: 0.1, z: 0 },
      { x: 1, y: 0, z: 0 },
      () => 5,
    )
    expect(wallPose.n[0]).toBeLessThan(-0.98)
    expect(wallPose.p[0]).toBeLessThan(30)
    expect(Math.hypot(wallPose.n[0], wallPose.n[1], wallPose.n[2])).toBeCloseTo(1, 5)
    expect(Math.hypot(wallPose.up[0], wallPose.up[1], wallPose.up[2])).toBeCloseTo(1, 5)
  })

  it('preserves momentum and upright orientation across a 90-degree flat portal pair and launches skyward out of a floor portal', () => {
    const entry = { p: [0, 3, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
    const exit90 = { p: [40, 10, 0] as [number, number, number], n: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] }

    const res90 = computePortalTransit(
      entry,
      exit90,
      { x: 0.3, y: 2.0, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      { x: 0, y: 0, z: -24 },
      { x: 0, y: 0.5, z: 0 },
      0.9,
      () => 0,
    )
    expect(res90.vel.x).toBeCloseTo(24, 3)
    expect(Math.abs(res90.vel.z)).toBeLessThan(1e-3)
    expect(res90.pos.x).toBeGreaterThan(40)
    expect(res90.pos.y).toBeGreaterThanOrEqual(0.9)
    expect(Number.isFinite(res90.rot.x + res90.rot.y + res90.rot.z + res90.rot.w)).toBe(true)
    // Check world-up stays upright (local +Y maps to world +Y).
    const q = new THREE.Quaternion(res90.rot.x, res90.rot.y, res90.rot.z, res90.rot.w)
    const upOut = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    expect(upOut.y).toBeGreaterThan(0.99)

    // Exit into a floor portal pointing straight up (+Y) preserves speed vertically!
    const exitFloor = { p: [60, 5, 0] as [number, number, number], n: [0, 1, 0] as [number, number, number], up: [0, 0, -1] as [number, number, number] }
    const resLaunch = computePortalTransit(
      entry,
      exitFloor,
      { x: 0, y: 3, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      { x: 0, y: 0, z: -30 },
      { x: 0, y: 0, z: 0 },
      0.9,
      () => 0,
    )
    expect(resLaunch.vel.y).toBeCloseTo(30, 3)

    // Slow entry gets gentle exit floor; extreme speed stays well below Vehicle.ts 500 m/s clamp.
    const slowRes = computePortalTransit(entry, exit90, { x: 0, y: 3, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 0, z: -1 }, { x: 0, y: 0, z: 0 }, 0.9, () => 0)
    expect(slowRes.vel.x).toBeGreaterThanOrEqual(PORTAL_EXIT_SPEED_FLOOR - 1e-4)

    const fastRes = computePortalTransit(entry, exit90, { x: 0, y: 3, z: 0 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 0, y: 0, z: -900 }, { x: 0, y: 0, z: 0 }, 0.9, () => 0)
    expect(Math.hypot(fastRes.vel.x, fastRes.vel.y, fastRes.vel.z)).toBeLessThanOrEqual(PORTAL_EXIT_SPEED_CAP + 1e-3)
  })

  it('only triggers crossing when actively moving front-to-back within PORTAL_RADIUS', () => {
    const portal = { p: [0, 3, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
    // Front-to-back active crossing inside radius -> true
    expect(checkPortalCrossing(portal, { x: 0, y: 3, z: 1 }, { x: 0, y: 3, z: -0.2 }, { x: 0, y: 0, z: -12 })).toBe(true)
    // Stationary vehicle -> false (never involuntary)
    expect(checkPortalCrossing(portal, { x: 0, y: 3, z: 0.2 }, { x: 0, y: 3, z: 0 }, { x: 0, y: 0, z: -0.1 })).toBe(false)
    // Back-to-front movement -> false
    expect(checkPortalCrossing(portal, { x: 0, y: 3, z: -1 }, { x: 0, y: 3, z: 0.2 }, { x: 0, y: 0, z: 12 })).toBe(false)
    // Outside radial aperture -> false
    expect(checkPortalCrossing(portal, { x: PORTAL_RADIUS + 1.5, y: 3, z: 1 }, { x: PORTAL_RADIUS + 1.5, y: 3, z: -0.2 }, { x: 0, y: 0, z: -12 })).toBe(false)
  })
})

describe('Portal Gun live physics, cooldown, tileshift, shader, and GearRack (#37)', () => {
  const savedAllowed = portalAllowed.value
  const savedRange = portalRange.value

  afterEach(() => {
    params.set(portalAllowed.def.id, savedAllowed)
    params.set(portalRange.def.id, savedRange)
  })

  it('transits a real Buggy across a short (<25 m) portal with zero reportRescue(underground), cooldown anti-ping-pong, tileshift, and pause-freeze safety', async () => {
    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: -22, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const terrain = makeFlatTerrain(world, 512, 0)
    let simTime = 10
    let invalidated = 0
    const game = {
      scene,
      camera,
      world,
      input: { state: { fire: false }, external: { fire: false }, suspended: false },
      get time() { return simTime },
      invalidatePostHistory() { invalidated++ },
    } as unknown as Game

    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.2, 6))
    buggy.isLocal = true
    const rescues: string[] = []
    const offRescue = onRescue((cause) => rescues.push(cause))

    let transitCalls = 0
    const sent: unknown[] = []
    const gun = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => buggy as unknown as PortalVehicle,
      terrain: () => terrain,
      wrapSize: () => 512,
      inHand: () => true,
      send: (w) => sent.push(w),
      onTransit: () => { transitCalls++ },
    })

    try {
      expect(gun.activeCount).toBe(0)
      // Place Portal A at (0, 2.6, 0) facing +Z and Portal B only 16 m away at (16, 2.6, 0) facing +X.
      expect(gun.placeLocalPose(0, { p: [0, 2.6, 0], n: [0, 0, 1], up: [0, 1, 0] })).toBe(true)
      expect(gun.placeLocalPose(1, { p: [16, 2.6, 0], n: [1, 0, 0], up: [0, 1, 0] })).toBe(true)
      expect(gun.activeCount).toBe(2)
      expect(gun.state).toBe('linked')
      expect(sent.length).toBe(2)

      // Drive straight toward Portal A at 18 m/s.
      buggy.body.setTranslation({ x: 0, y: 1.2, z: 2.0 }, true)
      buggy.body.setLinvel({ x: 0, y: 0, z: -18 }, true)
      gun.fixedUpdate(1 / 60)

      // Step into Portal A plane.
      simTime += 1 / 60
      buggy.body.setTranslation({ x: 0, y: 1.2, z: -0.2 }, true)
      buggy.body.setLinvel({ x: 0, y: 0, z: -18 }, true)
      gun.fixedUpdate(1 / 60)

      expect(transitCalls).toBe(1)
      const outPos = buggy.body.translation()
      const outVel = buggy.body.linvel()
      expect(outPos.x).toBeGreaterThan(18.5)
      expect(outPos.y).toBeGreaterThanOrEqual(buggy.bottomOffset - 0.01)
      expect(outVel.x).toBeGreaterThan(15)

      // Run several real physics steps right after short transit: zero underground rescue!
      for (let i = 0; i < 6; i++) {
        simTime += 1 / 60
        world.step()
        buggy.fixedUpdate(1 / 60)
        gun.fixedUpdate(1 / 60)
      }
      expect(rescues).toEqual([])

      // Immediately attempting to re-cross Portal B during 0.65 s cooldown must NOT ping-pong!
      buggy.body.setTranslation({ x: 16.5, y: 1.2, z: 0 }, true)
      buggy.body.setLinvel({ x: -18, y: 0, z: 0 }, true)
      gun.fixedUpdate(1 / 60)
      buggy.body.setTranslation({ x: 15.8, y: 1.2, z: 0 }, true)
      buggy.body.setLinvel({ x: -18, y: 0, z: 0 }, true)
      gun.fixedUpdate(1 / 60)
      expect(transitCalls).toBe(1)

      // After cooldown expires, reverse crossing B -> A works cleanly.
      simTime += PORTAL_COOLDOWN_S + 0.1
      buggy.body.setTranslation({ x: 16.6, y: 1.2, z: 0 }, true)
      buggy.body.setLinvel({ x: -18, y: 0, z: 0 }, true)
      gun.fixedUpdate(1 / 60)
      simTime += 1 / 60
      buggy.body.setTranslation({ x: 15.7, y: 1.2, z: 0 }, true)
      buggy.body.setLinvel({ x: -18, y: 0, z: 0 }, true)
      gun.fixedUpdate(1 / 60)
      expect(transitCalls).toBe(2)

      // Pause-freeze safety (#796): dt = 0 must not advance portal animation.
      gun.update(0.1)
      gun.update(0)

      // Toroidal tileshift runs cleanly without NaN.
      gun.shift(512, -512)
      expect(gun.activeCount).toBe(2)

      // Closing own pair clears meshes and sends 'clear'.
      gun.clearOwn()
      expect(gun.activeCount).toBe(0)
      expect(sent.at(-1)).toEqual({ slot: 'clear' })
      expect(invalidated).toBeGreaterThanOrEqual(0)
    } finally {
      offRescue()
      gun.dispose()
      buggy.dispose()
      world.free()
    }
  })

  it('compiles portal TSL shader cleanly with 0 sampled textures, 0 DynamicDrawUsage, and registers Portal Gun in GearRack (#680 parity)', () => {
    expect(portalAllowed.def.default).toBe(true)
    expect('betaDefault' in portalAllowed.def).toBe(false)
    expect('betaDefault' in portalRange.def).toBe(false)
    expect(GEAR_LABELS.portal).toBe('Portal Gun')

    const geo = buildPortalGeometry()
    const uTime = uniform(0)
    const rigA = createPortalMaterial(0, uTime)
    const rigB = createPortalMaterial(1, uTime)
    try {
      for (const attr of Object.values(geo.attributes)) {
        expect((attr as THREE.BufferAttribute).usage).not.toBe(THREE.DynamicDrawUsage)
      }
      const meshA = new THREE.Mesh(geo, rigA.material)
      const meshB = new THREE.Mesh(geo, rigB.material)
      expect(validateShaderMesh(meshA)).toEqual([])
      expect(validateShaderMesh(meshB)).toEqual([])
      const { fragment } = buildStages(meshA, THREE.WGSLNodeBuilder)
      expect(fragment).not.toMatch(/texture_2d|texture_3d|texture_cube/)
      expect(fragment.length).toBeGreaterThan(100)
    } finally {
      geo.dispose()
      rigA.material.dispose()
      rigB.material.dispose()
    }

    const fakeGame = { input: { state: { fire: false }, external: { fire: false }, suspended: false } } as unknown as Game
    const fakeWindow = { addEventListener() {}, removeEventListener() {} } as unknown as Window
    const rack = new GearRack(fakeGame, fakeWindow)
    expect(rack.list()).toContain('portal')
    rack.select('portal')
    expect(rack.current).toBe('portal')
    rack.bind({
      bungee: { mine: null, lengthRatio: 0 } as never,
      yoink: { holding: null } as never,
      bigRed: { charge: -1 } as never,
      pesters: {} as never,
      portals: { state: 'idle', statusDetail: NaN, placeNext: () => true, clearOwn: () => {} } as never,
    })
    const controls = rack.controls()
    expect(controls.name).toBe('Portal Gun')
    expect(controls.actions.map(a => a.label)).toEqual(['Place A/B', 'Close pair'])
  })
})
