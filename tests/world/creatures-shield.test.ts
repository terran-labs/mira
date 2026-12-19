import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import {
  SHIELD_BOUNCE_COOLDOWN, SHIELD_FAST_SPEED, SHIELD_MAX_OUT_SPEED, SHIELD_MAX_SPIN, SHIELD_MAX_UP_SPEED,
  absorbCreatureShieldLaser, createCreatureShieldState, createShieldBounce, stepCreatureShield,
  type ShieldActor,
} from '../../src/world/creatures/shield'
import { CreatureShieldVisual } from '../../src/world/creatures/shieldVisual'
import { acquireZorbShieldShared, releaseZorbShieldShared } from '../../src/vehicles/zorb'
import { DISTURBANCE_LASER, emitDisturbance } from '../../src/world/disturbance'
import { setVehicleDeflector, setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { createSierraFauna } from '../../src/world/terrain/sierraFauna'

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
  setVehicleDeflector(() => false)
})

it('pre-activates ahead of a fast oncoming vehicle and deflects it with a bounded comical bounce', () => {
  const state = createCreatureShieldState()
  const out = createShieldBounce()
  const deer: ShieldActor = { x: 10, y: 1, z: 0, radius: 1.4, naturalEscape: false }

  // 7 m away moving at 14 m/s straight toward the deer: 0.5 s lookahead triggers pre-pop without bouncing yet.
  const approaching: WorldPerson[] = [{ id: 1, x: 3, y: 1, z: 0, vx: 14, vy: 0, vz: 0, radius: 2.1 }]
  expect(stepCreatureShield(state, deer, approaching, 10, 1, out)).toBe(false)
  expect(state.activeUntil).toBeGreaterThan(10)

  // Contact at 3.2 m (inside 1.4 + 2.1 + 0.35 = 3.85 m): comical elastic rebound back toward -X, upward pop, playful spin.
  const colliding: WorldPerson[] = [{ id: 1, x: 6.8, y: 1, z: 0.4, vx: 14, vy: 0, vz: 0, radius: 2.1 }]
  expect(stepCreatureShield(state, deer, colliding, 10.3, 1, out)).toBe(true)
  expect(out.comical).toBe(true)
  expect(out.vehicleId).toBe(1)
  expect(out.vx).toBeLessThan(-8)
  expect(out.vy).toBeGreaterThanOrEqual(4.5)
  expect(Math.abs(out.wy)).toBeGreaterThanOrEqual(1.4)
  expect(Math.hypot(out.vx, out.vz)).toBeLessThanOrEqual(SHIELD_MAX_OUT_SPEED + 1e-6)
  expect(out.vy).toBeLessThanOrEqual(SHIELD_MAX_UP_SPEED + 1e-6)
  expect(Math.abs(out.wy)).toBeLessThanOrEqual(SHIELD_MAX_SPIN + 1e-6)
  expect(Number.isFinite(out.vx + out.vy + out.vz + out.wx + out.wy + out.wz)).toBe(true)

  // Cooldown prevents stuttering impulses on consecutive frames.
  expect(stepCreatureShield(state, deer, colliding, 10.3 + SHIELD_BOUNCE_COOLDOWN * 0.5, 1, out)).toBe(false)
  expect(stepCreatureShield(state, deer, colliding, 10.3 + SHIELD_BOUNCE_COOLDOWN + 0.01, 1, out)).toBe(true)
})

it('leaves slow gentle visitors completely unbounced while preventing physical squashing', () => {
  const state = createCreatureShieldState()
  const out = createShieldBounce()
  const fawn: ShieldActor = { x: 0, y: 0.5, z: 0, radius: 0.95, naturalEscape: false }

  // Slow vehicle creeping toward the fawn at polite visit distance (3.2 m): zero shield, zero bounce.
  const polite: WorldPerson[] = [{ id: 2, x: 3.2, y: 0.5, z: 0, vx: -1.8, vy: 0, vz: 0, radius: 2.1 }]
  expect(stepCreatureShield(state, fawn, polite, 20, 1, out)).toBe(false)
  expect(state.activeUntil).toBe(-Infinity)

  // Parked right beside the fawn at 3.2 m: still zero shield.
  const parked: WorldPerson[] = [{ id: 2, x: 3.2, y: 0.5, z: 0, vx: 0, vy: 0, vz: 0, radius: 2.1 }]
  expect(stepCreatureShield(state, fawn, parked, 21, 1, out)).toBe(false)
  expect(state.activeUntil).toBe(-Infinity)

  // Creeping straight onto the fawn (1.8 m, inside inner cushion): gentle safety nudge, never a comical launch.
  const squashing: WorldPerson[] = [{ id: 2, x: 1.8, y: 0.5, z: 0, vx: -1.2, vy: 0, vz: 0, radius: 2.1 }]
  expect(stepCreatureShield(state, fawn, squashing, 22, 1, out)).toBe(true)
  expect(out.comical).toBe(false)
  expect(out.vx).toBeGreaterThan(2)
  expect(out.vx).toBeLessThan(8)
  expect(out.vy).toBeGreaterThan(0.5)
  expect(out.vy).toBeLessThan(3.5)
})

it('stands down when an animal has an active natural defensive state', () => {
  const state = createCreatureShieldState()
  const out = createShieldBounce()
  const burrowedOrSubmerged: ShieldActor = { x: 0, y: 0, z: 0, radius: 0.95, naturalEscape: true }
  const speedboat: WorldPerson[] = [{ id: 3, x: 1.0, y: 0, z: 0, vx: -SHIELD_FAST_SPEED * 4, vy: 0, vz: 0, radius: 2.1 }]
  expect(stepCreatureShield(state, burrowedOrSubmerged, speedboat, 30, 1, out)).toBe(false)
  expect(absorbCreatureShieldLaser(state, burrowedOrSubmerged, 0.2, 0, 0, 1.5, 30)).toBe(false)
  expect(state.activeUntil).toBe(-Infinity)
})

it('deflects a fast vehicle and shimmers on laser hits in Alpine fauna without moving the deer pose', () => {
  const terrain = generateTerrain(373048, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = 1_800_000_000
  setDayClock(() => now)
  const animals = createSierraFauna({ scene, camera } as Game, (x, z) => sampler.heightAt(x, z), () => 0.04, true)
  let seconds = 0
  const tick = (span: number) => { for (let t = 0; t < span; t += 0.1) { seconds += 0.1; now += 0.1; animals.update(seconds) } }

  try {
    tick(1)
    const doe = scene.getObjectByName('Mule deer doe')!
    camera.position.set(doe.position.x + 8, doe.position.y + 3, doe.position.z + 8)
    tick(0.2)

    // Idle scene has zero creature Zorb shield meshes until a threat actually happens.
    expect(scene.getObjectByName('creature-zorb-shield')).toBeUndefined()

    // Fast vehicle rushing into the doe triggers a comical bounce via deflectVehicle and shows the shield.
    const bounces: Array<{ id: number; vx: number; vy: number; vz: number; wy: number }> = []
    setVehicleDeflector((id, vx, vy, vz, _wx, wy, _wz) => {
      bounces.push({ id, vx, vy, vz, wy })
      return true
    })
    const fastCar: WorldPerson[] = [{
      id: 42, x: doe.position.x + 2.5, y: doe.position.y + 0.8, z: doe.position.z,
      vx: -15, vy: 0, vz: 0, radius: 2.1,
    }]
    setWorldVehicles(() => fastCar)
    tick(0.2)

    expect(bounces.length).toBeGreaterThanOrEqual(1)
    expect(bounces[0].id).toBe(42)
    expect(bounces[0].vx).toBeGreaterThan(8)
    expect(bounces[0].vy).toBeGreaterThan(4.5)
    const shieldMesh = scene.getObjectByName('creature-zorb-shield')
    expect(shieldMesh?.visible).toBe(true)

    // Move vehicle far away and let shield fade completely out (back to zero draw calls).
    setWorldVehicles(() => [{ id: 42, x: 500, y: 0, z: 500, vx: 0, vy: 0, vz: 0, radius: 2.1 }])
    tick(3.0)
    expect(shieldMesh?.visible).toBe(false)

    // Laser hit right beside the doe shimmers the planetary shield without moving the deer pose.
    const snapshot = () => { doe.updateMatrixWorld(true); const all: number[] = []; doe.traverse(o => all.push(...o.matrixWorld.elements)); return all }
    const before = snapshot()
    emitDisturbance(doe.position.x + 0.5, doe.position.y + 0.8, doe.position.z, 1.5, 9, DISTURBANCE_LASER)
    animals.update(seconds)
    expect(snapshot()).toEqual(before)
    expect(shieldMesh?.visible).toBe(true)
  } finally {
    animals.dispose()
  }
})

it('prevents two adjacent animals from ping-ponging one vehicle and bounds fast Jet or Zorb bounces', () => {
  const sharedCooldowns = new Map<number, number>()
  const doeState = createCreatureShieldState(), fawnState = createCreatureShieldState()
  const out = createShieldBounce()
  const doe: ShieldActor = { x: 0, y: 1, z: 0, radius: 1.4, naturalEscape: false }
  const fawn: ShieldActor = { x: 1.8, y: 0.7, z: 0, radius: 0.95, naturalEscape: false }

  // High-speed Jet (38 m/s) or Zorbed vehicle (radius 5.25 m) hits doe: bounded bounce, then fawn cannot re-bounce inside cooldown.
  const jet: WorldPerson[] = [{ id: 7, x: 0.9, y: 1, z: 2.0, vx: 0, vy: 0, vz: -38, radius: 2.3 }]
  expect(stepCreatureShield(doeState, doe, jet, 50, 1, out, undefined, sharedCooldowns)).toBe(true)
  expect(Math.hypot(out.vx, out.vz)).toBeLessThanOrEqual(SHIELD_MAX_OUT_SPEED + 1e-6)
  expect(out.vy).toBeLessThanOrEqual(SHIELD_MAX_UP_SPEED + 1e-6)
  expect(stepCreatureShield(fawnState, fawn, jet, 50.016, 1, out, undefined, sharedCooldowns)).toBe(false)

  // Zorbed player (radius 5.25 m) bounces off at the sum of the two sphere radii (1.4 + 5.25 + 0.35 = 7.0 m).
  const zorbed: WorldPerson[] = [{ id: 8, x: 6.4, y: 1, z: 0, vx: -12, vy: 0, vz: 0, radius: 5.25 }]
  expect(stepCreatureShield(doeState, doe, zorbed, 51, 1, out, undefined, sharedCooldowns)).toBe(true)
  expect(out.vx).toBeGreaterThan(10)
})

it('refcounts the shared Zorb shield material so creature teardown never disposes a live player shield', () => {
  const scene = new THREE.Scene()
  const playerLease = acquireZorbShieldShared()
  const visual = new CreatureShieldVisual(scene)
  expect(visual.mesh.material).toBe(playerLease.shield)
  expect(visual.mesh.geometry).toBe(playerLease.geometry)
  visual.dispose()
  // Acquiring again while playerLease is open returns the exact same live material and geometry.
  const secondLease = acquireZorbShieldShared()
  expect(secondLease.shield).toBe(playerLease.shield)
  expect(secondLease.geometry).toBe(playerLease.geometry)
  releaseZorbShieldShared()
  releaseZorbShieldShared()
})

