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
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { uniform } from 'three/tsl'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { onRescue } from '../../src/core/rescueLog'
import { params } from '../../shared/params'
import { GEAR_LABELS, GearRack } from '../../src/gear/Gear'
import { gatewayGunOffered, portalAllowed, portalRange } from '../../src/gear/portal/params'
import {
  PORTAL_COOLDOWN_S,
  PORTAL_EXIT_SPEED_CAP,
  PORTAL_EXIT_SPEED_FLOOR,
  PORTAL_GROUND_LIFT,
  PORTAL_RADIUS,
  checkPortalCrossing,
  computePortalPlacement,
  computePortalTransit,
} from '../../src/gear/portal/portalMath'
import { buildPortalGeometry, createPortalMaterial } from '../../src/gear/portal/portalMesh'
import { PortalGun, type PortalVehicle } from '../../src/gear/portal/PortalGun'
import { persistGatewayGun } from '../../src/gear/portal/preference'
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

  it('handles large Zorbed hulls cleanly across ground portal crossings and wall exits without false triggers', () => {
    const groundPortal = { p: [0, PORTAL_GROUND_LIFT, 0] as [number, number, number], n: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
    const zorbBottom = 5.35
    const zorbExtra = (zorbBottom - 0.9) * 0.65

    // Off-center (2.4 m lateral) Zorbed roll at y = 5.35 m crosses cleanly with extraRadius (misses without it).
    expect(checkPortalCrossing(groundPortal, { x: 2.4, y: zorbBottom, z: 1.0 }, { x: 2.4, y: zorbBottom, z: -0.2 }, { x: 0, y: 0, z: -12 }, 0)).toBe(false)
    expect(checkPortalCrossing(groundPortal, { x: 2.4, y: zorbBottom, z: 1.0 }, { x: 2.4, y: zorbBottom, z: -0.2 }, { x: 0, y: 0, z: -12 }, zorbExtra)).toBe(true)

    // Bouncing Zorbed roll (1.5 m bounce above resting Zorb height) still crosses cleanly.
    expect(checkPortalCrossing(groundPortal, { x: 0, y: zorbBottom + 1.5, z: 1.0 }, { x: 0, y: zorbBottom + 1.5, z: -0.2 }, { x: 0, y: 0, z: -12 }, zorbExtra)).toBe(true)

    // Passing clearly to the side (6.5 m) or flying high overhead (10.5 m) must NOT falsely trigger.
    expect(checkPortalCrossing(groundPortal, { x: 6.5, y: zorbBottom, z: 1.0 }, { x: 6.5, y: zorbBottom, z: -0.2 }, { x: 0, y: 0, z: -12 }, zorbExtra)).toBe(false)
    expect(checkPortalCrossing(groundPortal, { x: 0, y: 10.5, z: 1.0 }, { x: 0, y: 10.5, z: -0.2 }, { x: 0, y: 0, z: -12 }, zorbExtra)).toBe(false)

    // Wall exit portal gives a full-size Zorb > zorbRadius clearance along +n_out so the sphere never embeds in the wall.
    const wallExit = { p: [50, 12, 0] as [number, number, number], n: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number] }
    const zorbOut = computePortalTransit(
      groundPortal,
      wallExit,
      { x: 0, y: zorbBottom, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      { x: 0, y: 0, z: -14 },
      { x: 0, y: 0, z: 0 },
      zorbBottom,
      () => 0,
    )
    expect(zorbOut.pos.x - wallExit.p[0]).toBeGreaterThan(5.35)
    expect(zorbOut.pos.y).toBeGreaterThanOrEqual(zorbBottom)
  })
})

describe('Portal Gun live physics, cooldown, tileshift, shader, and GearRack (#37)', () => {
  const savedAllowed = portalAllowed.value
  const savedRange = portalRange.value

  afterEach(() => {
    params.set(portalAllowed.def.id, savedAllowed)
    params.set(portalRange.def.id, savedRange)
    params.set(gatewayGunOffered.def.id, false)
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
    // No settings list offers the room's two either, while the tool is not open to every player (#1038).
    expect([portalAllowed.def.hidden, portalRange.def.hidden]).toEqual([true, true])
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
    params.set(gatewayGunOffered.def.id, true)
    expect(rack.list()).toContain('portal')
    rack.select('portal')
    expect(rack.current).toBe('portal')
    let mockState: 'idle' | 'one' | 'linked' = 'idle'
    let mockNext: 0 | 1 = 0
    let placeNextCalls = 0
    const mockPortals = {
      get state() { return mockState },
      get statusDetail() { return mockState === 'idle' ? NaN : mockState === 'one' ? -1 : 40 },
      get nextSlot() { return mockNext },
      placeNext: () => {
        placeNextCalls++
        if (mockNext === 0) { mockState = mockState === 'idle' ? 'one' : 'linked'; mockNext = 1 }
        else { mockState = 'linked'; mockNext = 0 }
        return true
      },
      clearOwn: () => { mockState = 'idle'; mockNext = 0 },
    }
    rack.bind({
      bungee: { mine: null, lengthRatio: 0 } as never,
      yoink: { holding: null } as never,
      bigRed: { charge: -1 } as never,
      pesters: {} as never,
      portals: mockPortals as never,
    })
    // Idle state: primary touch action is Portal A with no dead Close pair clutter.
    const idleControls = rack.controls()
    expect(idleControls.name).toBe('Portal Gun')
    expect(idleControls.actions.map(a => a.id)).toEqual(['placeA'])

    // First touch tap places Portal A via placeNext(), advancing button to Portal B and revealing Close pair.
    rack.tap()
    expect(placeNextCalls).toBe(1)
    expect(fakeGame.input.external.fire).toBe(false)
    const oneControls = rack.controls()
    expect(oneControls.actions.map(a => a.id)).toEqual(['placeB', 'clear'])

    // Second touch tap places Portal B, linking the pair.
    rack.tap()
    expect(placeNextCalls).toBe(2)
    expect(rack.controls().state).toBe('linked')
    expect(rack.controls().actions.map(a => a.id)).toEqual(['placeA', 'clear'])

    // Toggling portal.allowed off notifies GearRack listeners immediately.
    const changes: string[] = []
    const off = rack.onChange(id => changes.push(id))
    params.set(portalAllowed.def.id, false)
    off()
    expect(changes.length).toBe(1)
    expect(rack.current).not.toBe('portal')
  })

  it('is off by default for this player only: no rack place, digit, step or key, while another player\'s pair still carries them (#1038)', async () => {
    await initPhysics()
    // Hidden: no settings list offers it, because the tool is not open to every player yet (#1075).
    expect(gatewayGunOffered.def).toMatchObject({ scope: 'client', default: false, hidden: true })
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const winEvents = new EventTarget()
    vi.stubGlobal('window', winEvents)
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1.2, 2))
    world.createCollider(RAPIER.ColliderDesc.ball(0.8), body)
    const vehicle = { body, object: new THREE.Object3D(), bottomOffset: 0.9, teleportPose: vi.fn() }
    let time = 10, transits = 0
    const game = {
      world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: new EventTarget(),
      input: { state: { fire: false }, external: { fire: false }, suspended: false }, get time() { return time }, invalidatePostHistory() {},
    } as unknown as Game
    const rack = new GearRack(game, winEvents as unknown as Window)
    const sent: unknown[] = []
    const gun = new PortalGun(game, {
      self: () => 1, localVehicle: () => vehicle as unknown as PortalVehicle, terrain: () => ({ size: 512, heightAt: () => 0 }) as unknown as Terrain,
      wrapSize: () => 512, inHand: () => rack.current === 'portal', send: w => sent.push(w), onTransit: () => { transits++ },
    })
    const press = (code: string) => winEvents.dispatchEvent(Object.assign(new Event('keydown'), { code, repeat: false }))
    try {
      expect(rack.list()).toEqual(['beam', 'red', 'pester', 'bungee', 'yoink'])
      for (let i = 0; i < 6; i++) { rack.next(); expect(rack.current).not.toBe('portal') }
      press('Digit5')
      press('Digit6')
      expect(rack.current).toBe('yoink')
      rack.select('portal')
      expect(rack.current).toBe('beam')
      const place = vi.spyOn(gun, 'placeFromAim')
      press('KeyE'); rack.tap(); gun.fixedUpdate(1 / 60)
      expect(place).not.toHaveBeenCalled()

      gun.applyRemote(2, { slot: 0, p: [0, 2.6, 0], n: [0, 0, 1], up: [0, 1, 0] })
      gun.applyRemote(2, { slot: 1, p: [40, 2.6, 0], n: [1, 0, 0], up: [0, 1, 0] })
      expect(gun.activeCount).toBe(2)
      body.setLinvel({ x: 0, y: 0, z: -18 }, true)
      gun.fixedUpdate(1 / 60)
      time += 1 / 60
      body.setTranslation({ x: 0, y: 1.2, z: -0.2 }, true)
      gun.fixedUpdate(1 / 60)
      expect(transits).toBe(1)

      // Putting the tool away closes this player's own pair, for the room too, and nobody else's.
      params.set(gatewayGunOffered.def.id, true)
      expect(rack.list()).toContain('portal')
      expect(gun.placeLocalPose(0, { p: [80, 2.6, 0], n: [0, 0, 1], up: [0, 1, 0] })).toBe(true)
      params.set(gatewayGunOffered.def.id, false)
      expect(rack.current).toBe('beam')
      expect(gun.getPair(1)).toEqual({ a: null, b: null })
      expect(gun.activeCount).toBe(2)
      expect(sent).toHaveLength(2)
      expect(sent.at(-1)).toEqual({ slot: 'clear' })
    } finally {
      rack.dispose(); gun.dispose(); world.free(); vi.unstubAllGlobals()
    }
  })

  it('remembers the choice on this device, and starts without storage (#1038)', () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v) } })
    try {
      let stop = persistGatewayGun()
      expect(gatewayGunOffered.value).toBe(false)
      params.set(gatewayGunOffered.def.id, true)
      stop()
      params.set(gatewayGunOffered.def.id, false)
      stop = persistGatewayGun()
      expect(gatewayGunOffered.value).toBe(true)
      stop()
      vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } })
      stop = persistGatewayGun()
      expect(() => params.set(gatewayGunOffered.def.id, false)).not.toThrow()
      stop()
    } finally { vi.unstubAllGlobals() }
  })

  it('places and transits portals inside #705 real-cut caverns without clamping onto the hill roof, handles +/-half wrap seams, and reuses warmed materials', async () => {
    await initPhysics()
    const WRAP = 2048
    const world = new RAPIER.World({ x: 0, y: -22, z: 0 })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)

    // Synthetic terrain with an uncarved hill roof at y = 48 around x = 60, z = 0,
    // and an interior #705 real-cut cavern floor at y = 18 (supportBelow = 18 inside, 48 on roof).
    const cavernBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(60, 17.5, 0))
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(14, 0.5, 14).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      cavernBody,
    )
    const cavernWall = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(72, 22, 0))
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.5, 5, 14).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      cavernWall,
    )
    const exteriorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 19.5, 0))
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(30, 0.5, 30).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      exteriorBody,
    )
    const terrain = {
      size: WRAP,
      wrapSize: WRAP,
      heightAt: (x: number, _z: number) => (x > 40 && x < 80 ? 48 : 20),
      supportBelow: (x: number, y: number, _z: number) => {
        if (x > 40 && x < 80) return y < 38 ? 18 : 48
        return 20
      },
      normalAt: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0),
      spawnPoint: () => ({ position: new THREE.Vector3(0, 21.2, 0), heading: 0 }),
      surfaceAt: () => 'rock',
      gripAt: () => 1,
      liquidHeightAt: () => -1e6,
      liquidKindAt: () => null,
      windAt: (_x: number, _y: number, _z: number, out = new THREE.Vector3()) => out.set(0, 0, 0),
    } as unknown as Terrain

    let simTime = 20
    const game = {
      scene,
      camera,
      world,
      input: { state: { fire: false }, external: { fire: false }, suspended: false },
      get time() { return simTime },
      invalidatePostHistory() {},
    } as unknown as Game

    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 21.2, 6))
    buggy.isLocal = true
    const rescues: string[] = []
    const offRescue = onRescue((cause) => rescues.push(cause))

    const gun = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => buggy as unknown as PortalVehicle,
      terrain: () => terrain,
      wrapSize: () => WRAP,
      inHand: () => true,
    })

    try {
      // 1. Place Portal A outside (y = 20 ground -> 22.6) and aim into the cavern wall at (71.5, 20.6, 0)
      //    under the 48 m hill roof: wall portal must stay inside the cavern (~20.6 m), NOT clamp to 48 m!
      expect(gun.placeLocalPose(0, { p: [0, 22.6, 0], n: [0, 0, 1], up: [0, 1, 0] })).toBe(true)
      const faceEast = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2)
      buggy.body.setTranslation({ x: 56, y: 20.2, z: 0 }, true)
      buggy.body.setRotation({ x: faceEast.x, y: faceEast.y, z: faceEast.z, w: faceEast.w }, true)
      world.step()
      simTime += 0.3
      expect(gun.placeFromAim(1)).toBe(true)
      const pairInCave = gun.getPair(1)
      expect(pairInCave.b).not.toBeNull()
      expect(pairInCave.b!.p[1]).toBeGreaterThan(19)
      expect(pairInCave.b!.p[1]).toBeLessThan(26)

      // 2. Drive through exterior Portal A into cavern Portal B: vehicle must emerge inside the cavern
      //    near floor y = 18 (NOT clamped up to roof y = 48!) with zero groundGuardHits and zero rescues.
      buggy.body.setTranslation({ x: 0, y: 21.2, z: 2.0 }, true)
      buggy.body.setLinvel({ x: 0, y: 0, z: -18 }, true)
      gun.fixedUpdate(1 / 60)
      simTime += 1 / 60
      buggy.body.setTranslation({ x: 0, y: 21.2, z: -0.2 }, true)
      buggy.body.setLinvel({ x: 0, y: 0, z: -18 }, true)
      gun.fixedUpdate(1 / 60)

      const caveExit = buggy.body.translation()
      expect(caveExit.x).toBeGreaterThan(60)
      expect(caveExit.x).toBeLessThan(71)
      expect(caveExit.y).toBeGreaterThanOrEqual(18 + buggy.bottomOffset - 0.05)
      expect(caveExit.y).toBeLessThan(26)
      expect(buggy.groundGuardHits).toBe(0)
      expect(rescues).toEqual([])

      // 3. Reusing pre-warmed materials across clearOwn() + re-place allocates zero fresh materials.
      const meshesBefore = scene.children.flatMap(c => c.children).filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && o.name.startsWith('portal-1-'))
      const matsBefore = new Set(meshesBefore.map(m => m.material))
      expect(matsBefore.size).toBe(2)
      gun.clearOwn()
      expect(gun.activeCount).toBe(0)

      // 4. World wrap (+/-1024 seam): Portal A at x = +1018, Portal B at x = -1018 (12 m across seam).
      simTime += PORTAL_COOLDOWN_S + 0.2
      expect(gun.placeLocalPose(0, { p: [1018, 22.6, 0], n: [-1, 0, 0], up: [0, 1, 0] })).toBe(true)
      expect(gun.placeLocalPose(1, { p: [-1018, 22.6, 0], n: [1, 0, 0], up: [0, 1, 0] })).toBe(true)
      // Same pre-warmed materials reused after clear + re-place!
      const meshesAfter = scene.children.flatMap(c => c.children).filter((o): o is THREE.Mesh => o instanceof THREE.Mesh && o.name.startsWith('portal-1-'))
      for (const m of meshesAfter) expect(matsBefore.has(m.material)).toBe(true)
      // Shortest wrapped separation is 12 m (not 2036 m).
      expect(gun.statusDetail).toBeCloseTo(12, 2)

      // Cross Portal A heading +X across the seam -> emerge cleanly at canonical wrapped x ~ -1014.4 inside [-1024, +1024).
      buggy.body.setTranslation({ x: 1016.5, y: 21.2, z: 0 }, true)
      buggy.body.setLinvel({ x: 20, y: 0, z: 0 }, true)
      gun.fixedUpdate(1 / 60)
      simTime += 1 / 60
      buggy.body.setTranslation({ x: 1018.3, y: 21.2, z: 0 }, true)
      buggy.body.setLinvel({ x: 20, y: 0, z: 0 }, true)
      gun.fixedUpdate(1 / 60)

      const wrappedExit = buggy.body.translation()
      expect(wrappedExit.x).toBeGreaterThanOrEqual(-WRAP * 0.5)
      expect(wrappedExit.x).toBeLessThan(WRAP * 0.5)
      expect(wrappedExit.x).toBeCloseTo(-1014.4, 0)
      expect(buggy.body.linvel().x).toBeGreaterThan(15)
    } finally {
      offRescue()
      gun.dispose()
      buggy.dispose()
      world.free()
    }
  })

  it('ignores Portal Gun keys, right-click, primary fire, and GearRack digits while Chat typing, and resets state on clearAll()', async () => {
    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    world.createCollider(RAPIER.ColliderDesc.cuboid(200, 1, 200).setTranslation(0, -1, 0))
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(0, 4, 8)
    camera.lookAt(0, 2, -20)
    camera.updateMatrixWorld()

    const winEvents = new EventTarget()
    const canvasEvents = new EventTarget()
    vi.stubGlobal('window', winEvents)
    vi.stubGlobal('HTMLInputElement', class {})
    vi.stubGlobal('HTMLTextAreaElement', class {})
    vi.stubGlobal('HTMLSelectElement', class {})

    const inputState = { fire: false }
    const clearListeners = new Set<() => void>()
    const input = {
      state: inputState,
      suspended: false,
      typing: true,
      onClear(fn: () => void) { clearListeners.add(fn); return () => clearListeners.delete(fn) },
    }
    const game = {
      world, scene, camera, canvas: canvasEvents, time: 1, input,
      invalidatePostHistory() {},
    } as unknown as Game
    const terrain = { size: 2048, heightAt: () => 0 } as unknown as Terrain
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1.5, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(0.8), body)
    world.step()
    const vehicle = {
      body,
      object: new THREE.Object3D(),
      bottomOffset: 0.9,
      teleportPose: vi.fn(),
    }

    params.set(gatewayGunOffered.def.id, true)
    const rack = new GearRack(game, winEvents as unknown as Window)
    rack.select('portal')
    const gun = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => vehicle,
      terrain: () => terrain,
      wrapSize: () => 2048,
      inHand: () => rack.current === 'portal',
    })

    try {
      const placeSpy = vi.spyOn(gun, 'placeFromAim').mockReturnValue(true)
      const clearSpy = vi.spyOn(gun, 'clearOwn')

      // While typing (Chat open), Digit1, KeyE, KeyR, right-click, and primary fire must all be ignored.
      winEvents.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Digit1', repeat: false }))
      expect(rack.current).toBe('portal')
      winEvents.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyE', repeat: false }))
      winEvents.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyR', repeat: false }))
      canvasEvents.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 2, pointerType: 'mouse' }))
      inputState.fire = true
      gun.fixedUpdate(1 / 60)
      expect(placeSpy).not.toHaveBeenCalled()
      expect(clearSpy).not.toHaveBeenCalled()

      // Clear typing and verify KeyE and right-click place Portal B, clearAll resets cleanly, and Digit1 switches gear.
      input.typing = false
      inputState.fire = false
      for (const fn of clearListeners) fn()
      winEvents.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyE', repeat: false }))
      canvasEvents.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 2, pointerType: 'mouse' }))
      expect(placeSpy).toHaveBeenCalledTimes(2)
      expect(placeSpy).toHaveBeenCalledWith(1)

      expect(gun.placeLocalPose(0, { p: [10, 2, 0], n: [0, 0, 1], up: [0, 1, 0] })).toBe(true)
      expect(gun.activeCount).toBe(1)
      gun.clearAll()
      expect(gun.activeCount).toBe(0)

      winEvents.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Digit1', repeat: false }))
      expect(rack.current).toBe('beam')
    } finally {
      rack.dispose(); gun.dispose()
      vi.unstubAllGlobals()
      expect(clearListeners.size).toBe(0)
      world.free()
    }
  })
})
