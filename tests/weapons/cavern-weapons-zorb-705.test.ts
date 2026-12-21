/**
 * Blocking #705 real-cut cavern invariants for Grapple, Lasers / Plasma Thunder, Chaser, and Zorb.
 *
 * Bugs these catch:
 * 1. `Bungee.drawCord` / `drawLoose` clamping cord vertices up to the exterior mountain roof
 *    (`surface.heightAt` ~ 110 m) when grappling or releasing inside a cavern at y = 10..20 m.
 * 2. `Lasers.burst` (Plasma Thunder) launching a star-shell flare straight through a cavern rock
 *    ceiling and projecting `GroundGlow` onto the 110 m exterior mountain peak above.
 * 3. `Zorb.observe` pinning `contact = 1`, `sail = 0`, and mountain-roof normal in mid-air inside
 *    a cavern because `centre.y < terrain.heightAt`.
 * 4. `Pesters.stepOrb` catapulting a Chaser orb +90 m onto the mountain roof on its first step
 *    under a cavern overhang.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { Bungee } from '../../src/weapons/bungee/Bungee'
import { Lasers } from '../../src/weapons/Lasers'
import { Pesters } from '../../src/weapons/pester/Pesters'
import { ZorbBall } from '../../src/vehicles/zorb'

beforeAll(initPhysics)
afterEach(() => {
  vi.unstubAllGlobals()
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

/** Build a Rapier 3D cavern chamber (floor y=10, ceiling y=22, back wall z=-25) under a 110 m hill. */
function makeCavernWorld() {
  const world = createWorld(0)
  const terrainGroups = groups(GROUP_TERRAIN, GROUP_ALL)
  // Cavern floor at y = 10 (top face of cuboid at y = 9.5, halfY = 0.5)
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(60, 0.5, 60).setTranslation(0, 9.5, 0).setCollisionGroups(terrainGroups),
  )
  // Cavern rock ceiling at y = 22 (bottom face of cuboid at y = 22.5, halfY = 0.5)
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(60, 0.5, 60).setTranslation(0, 22.5, 0).setCollisionGroups(terrainGroups),
  )
  // Cavern back wall at z = -20 (front face of cuboid at z = -20.5, halfZ = 0.5)
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(60, 12, 0.5).setTranslation(0, 16, -20.5).setCollisionGroups(terrainGroups),
  )
  world.step()
  return world
}

describe('#705 real-cut cavern invariants for Grapple, Lasers, Chaser, and Zorb', () => {
  it('keeps drawn and released Grapple cords inside the cavern instead of lifting them to the 110 m exterior roof', () => {
    params.set('bungee.allowed', true)
    const world = makeCavernWorld()
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 11.5, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    const object = new THREE.Group()
    object.position.set(0, 11.5, 0)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 14, 10)
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const game = {
      world,
      scene: new THREE.Scene(),
      camera,
      canvas: {},
      time: 0,
      input: { state: { fire: false } },
    } as unknown as Game

    const bungee = new Bungee(
      game,
      {
        // Exterior heightfield reports 110 m mountain peak overhead!
        surface: { heightAt: () => 110, cellSize: () => 4, origin: () => -128 },
        self: () => 1,
        vehicleOf: () => ({ body, object }),
        idOfBody: () => null,
        owns: () => true,
        lagOf: () => 0,
        wrapSize: () => 0,
        now: () => game.time,
        inHand: () => true,
      },
      { addEventListener() {} } as unknown as Window,
    )
    try {
      // Launch forward-up toward the cavern ceiling/back wall
      expect(bungee.launch([0, 0.6, -0.8])).toBe(true)
      for (let i = 0; i < 120 && !bungee.attached; i++) {
        bungee.fixedUpdate(0.02)
        game.time += 0.02
      }
      expect(bungee.attached).toBe(true)
      const c = bungee.mine!
      expect(c.at!.y).toBeLessThan(23)
      expect(c.at!.y).toBeGreaterThan(10)

      bungee.update(0.02)
      const drawn = c.drawn!
      expect(drawn.length).toBeGreaterThan(2)
      for (const p of drawn) {
        expect(p.y).toBeLessThan(24)
        expect(p.y).toBeGreaterThanOrEqual(9.8)
      }

      // Releasing inside the cavern must keep the loose cord inside the cavern too (not at y = 110).
      bungee.letGo('released')
      for (let i = 0; i < 15; i++) {
        game.time += 0.02
        bungee.update(0.02)
      }
      const loose = (bungee as unknown as { loose: { cord: { pos: THREE.Vector3[] } }[] }).loose
      expect(loose.length).toBeGreaterThan(0)
      for (const p of loose[0].cord.pos) {
        expect(p.y).toBeLessThan(25)
      }
    } finally {
      bungee.dispose()
      world.free()
    }
  })

  it('keeps Plasma Thunder bursts grounded on the cavern floor with zero ceiling-piercing flare climb', () => {
    const world = makeCavernWorld()
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 11.5, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 14, 10)
    const game = {
      world,
      scene: new THREE.Scene(),
      camera,
      renderer: { toneMappingExposure: 1 },
      time: 0,
      input: { state: { fire: false } },
    } as unknown as Game

    const impacts: { at: THREE.Vector3; red: boolean }[] = []
    const lasers = new Lasers(game, {
      bodyOf: (id) => (id === 1 ? body : undefined),
      judgedId: () => null,
      isVehicleBody: () => false,
      onHit: () => {},
      onImpact: (at, red) => impacts.push({ at: at.clone(), red }),
      terrain: () => ({ heightAt: () => 110, surfaceAt: () => 'rock' }),
    })
    const burstSpecs: { atY: number; climb: number; ground: number; hasHeightAt: boolean }[] = []
    const fw = (lasers as unknown as { fireworks: { burst: (spec: { at: THREE.Vector3; climb: number; ground: number; heightAt?: unknown }) => void } }).fireworks
    const origBurst = fw.burst.bind(fw)
    fw.burst = (spec) => {
      burstSpecs.push({ atY: spec.at.y, climb: spec.climb, ground: spec.ground, hasHeightAt: Boolean(spec.heightAt) })
      origBurst(spec as never)
    }

    try {
      // Spawn a Plasma Thunder bolt inside the cavern aimed at the back wall at z = -20
      lasers.spawn(1, { id: 1, o: [0, 12, -2], d: [0, 0, -1], boost: 0, t: 0, k: 'red' })
      for (let i = 0; i < 60 && burstSpecs.length === 0; i++) {
        game.time += 0.02
        lasers.fixedUpdate(0.02)
      }
      expect(burstSpecs.length).toBe(1)
      expect(burstSpecs[0].atY).toBeCloseTo(12, 1)
      expect(burstSpecs[0].climb).toBe(0)
      expect(burstSpecs[0].ground).toBeCloseTo(10, 0)
      expect(burstSpecs[0].hasHeightAt).toBe(false)
    } finally {
      lasers.dispose()
      world.free()
    }
  })

  it('keeps Zorb contact and sail accurate on the cavern floor and in cavern mid-air under a 110 m roof', () => {
    const world = makeCavernWorld()
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 12.2, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(0.8), body)
    const zorb = new ZorbBall(world, body, () => 2.2)
    const terrain = {
      heightAt: () => 110,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0.6, 0.8, 0),
    }
    const vel = new THREE.Vector3(0, 0, 0)
    const gravity = { x: 0, y: -9.81, z: 0 }
    try {
      // Grow Zorb to full radius on the cavern floor (y = 10)
      for (let i = 0; i < 40; i++) {
        zorb.sync(true, 0.02)
        world.step()
      }
      expect(zorb.radius).toBeGreaterThan(1.5)

      // Resting on cavern floor at y = 10 + radius -> contact > 0.5 with floor normal (0, -1, 0)
      const onFloor = new THREE.Vector3(0, 10 + zorb.radius, 0)
      zorb.observe(vel, onFloor, gravity, 0.02, terrain)
      expect(zorb.contact).toBeGreaterThan(0.5)
      expect(zorb.contactDir.y).toBeLessThan(-0.95)

      // Airborne inside the cavern at y = 16.5 (still 93.5 m below the 110 m exterior roof!) -> contact = 0, sail rises
      const inCavernAir = new THREE.Vector3(0, 16.5, 0)
      zorb.observe(vel, inCavernAir, gravity, 0.2, terrain)
      expect(zorb.contact).toBe(0)
      expect((zorb as unknown as { sail: number }).sail).toBeGreaterThan(0)
    } finally {
      zorb.remove()
      world.free()
    }
  })

  it('keeps Chaser orbs inside the cavern instead of catapulting them onto the 110 m mountain roof', () => {
    const world = makeCavernWorld()
    const targetBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 12, -16))
    const game = {
      world,
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      time: 0,
      input: { state: { fire: false } },
    } as unknown as Game

    const pesters = new Pesters(game, {
      self: () => 1,
      bodyOf: (id) => (id === 2 ? targetBody : undefined),
      vehicleIds: () => [2],
      judges: () => false,
      inHand: () => false,
      launch: () => {},
      onCatch: () => {},
      heightAt: () => 110,
      wrapSize: () => 0,
    })
    try {
      pesters.spawn(1, { id: 1, o: [0, 12.5, -2], d: [0, 0, -1], boost: 0, t: 0, k: 'pester' })
      for (let i = 0; i < 15; i++) {
        game.time += 0.02
        pesters.fixedUpdate(0.02)
      }
      const orbs = (pesters as unknown as { orbs: { pos: THREE.Vector3 }[] }).orbs
      expect(orbs.length).toBe(1)
      expect(orbs[0].pos.y).toBeGreaterThan(10.5)
      expect(orbs[0].pos.y).toBeLessThan(18)
    } finally {
      pesters.dispose()
      world.free()
    }
  })
})
