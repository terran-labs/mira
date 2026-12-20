import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import {
  SHIELD_BOUNCE_COOLDOWN, SHIELD_FAST_SPEED, SHIELD_MAX_OUT_SPEED, SHIELD_MAX_SPIN, SHIELD_MAX_UP_SPEED,
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState, createShieldBounce, stepCreatureShield,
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
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
  setVehicleDeflector(() => false)
})

it('stays completely invisible before physical contact and scales repulsion smoothly with incoming speed', () => {
  const state = createCreatureShieldState()
  const outSlow = createShieldBounce(), outFast = createShieldBounce()
  const deer: ShieldActor = { x: 10, y: 0.7, z: 0, radius: 0.78, naturalEscape: false }

  // 4.5 m away at 14 m/s (outside physical contact 0.78 + 1.5 = 2.28 m): zero early bounce and completely invisible.
  const approaching: WorldPerson[] = [{ id: 1, x: 5.5, y: 0.7, z: 0, vx: 14, vy: 0, vz: 0, radius: 1.5 }]
  expect(stepCreatureShield(state, deer, approaching, 10, 1, outFast)).toBe(false)
  expect(state.activeUntil).toBe(-Infinity)
  expect(state.pulseSeq).toBe(0)

  // Slow physical contact (1.5 m/s): gentle low-speed cushion, zero spin, low pulse strength.
  const slowTouch: WorldPerson[] = [{ id: 1, x: 7.9, y: 0.7, z: 0, vx: 1.5, vy: 0, vz: 0, radius: 1.5 }]
  expect(stepCreatureShield(state, deer, slowTouch, 11, 1, outSlow)).toBe(true)
  expect(outSlow.comical).toBe(false)
  expect(Math.abs(outSlow.vx)).toBeLessThan(5)
  expect(outSlow.vy).toBeLessThan(1.5)
  expect(outSlow.wy).toBe(0)

  // Fast physical contact (14 m/s): firmer, moderated bouncy repulsion proportional to danger, never violent.
  const fastHit: WorldPerson[] = [{ id: 1, x: 7.9, y: 0.7, z: 0.2, vx: 14, vy: 0, vz: 0, radius: 1.5 }]
  expect(stepCreatureShield(state, deer, fastHit, 12, 1, outFast)).toBe(true)
  expect(outFast.comical).toBe(true)
  expect(Math.abs(outFast.vx)).toBeGreaterThan(Math.abs(outSlow.vx) * 2)
  expect(outFast.vy).toBeGreaterThan(outSlow.vy * 2)
  expect(outFast.strength).toBeGreaterThan(outSlow.strength)
  expect(Math.hypot(outFast.vx, outFast.vz)).toBeLessThanOrEqual(SHIELD_MAX_OUT_SPEED + 1e-6)
  expect(outFast.vy).toBeLessThanOrEqual(SHIELD_MAX_UP_SPEED + 1e-6)
  expect(Math.abs(outFast.wy)).toBeLessThanOrEqual(SHIELD_MAX_SPIN + 1e-6)
  expect(Number.isFinite(outFast.vx + outFast.vy + outFast.vz + outFast.wx + outFast.wy + outFast.wz)).toBe(true)

  // Cooldown prevents stuttering impulses on consecutive frames.
  expect(stepCreatureShield(state, deer, fastHit, 12 + SHIELD_BOUNCE_COOLDOWN * 0.5, 1, outFast)).toBe(false)
  expect(stepCreatureShield(state, deer, fastHit, 12 + SHIELD_BOUNCE_COOLDOWN + 0.01, 1, outFast)).toBe(true)
})

it('leaves parked and polite-distance visitors completely untouched', () => {
  const state = createCreatureShieldState()
  const out = createShieldBounce()
  const fawn: ShieldActor = { x: 0, y: 0.45, z: 0, radius: 0.54, naturalEscape: false }

  // Visit distance (3.2 m) or even 2.2 m (outside tight 0.54 + 1.5 = 2.04 m contact): zero shield, zero bounce.
  const polite: WorldPerson[] = [{ id: 2, x: 2.2, y: 0.45, z: 0, vx: -1.8, vy: 0, vz: 0, radius: 1.5 }]
  expect(stepCreatureShield(state, fawn, polite, 20, 1, out)).toBe(false)
  expect(state.pulseSeq).toBe(0)

  // Moving away right at the edge: never bounces a departing vehicle.
  const leaving: WorldPerson[] = [{ id: 2, x: 1.95, y: 0.45, z: 0, vx: 3.0, vy: 0, vz: 0, radius: 1.5 }]
  expect(stepCreatureShield(state, fawn, leaving, 21, 1, out)).toBe(false)
})

it('stands down when an animal has an active natural defensive state', () => {
  const state = createCreatureShieldState()
  const out = createShieldBounce()
  const burrowedOrSubmerged: ShieldActor = { x: 0, y: 0, z: 0, radius: 0.5, naturalEscape: true }
  const speedboat: WorldPerson[] = [{ id: 3, x: 1.0, y: 0, z: 0, vx: -SHIELD_FAST_SPEED * 4, vy: 0, vz: 0, radius: 1.5 }]
  expect(stepCreatureShield(state, burrowedOrSubmerged, speedboat, 30, 1, out)).toBe(false)
  expect(absorbCreatureShieldLaser(state, burrowedOrSubmerged, 0.2, 0, 0, 1.5, 30)).toBe(false)
  expect(state.pulseSeq).toBe(0)
})

it('pulses luminously on physical contact and laser hits in Alpine fauna, then rapidly fades completely invisible', () => {
  const terrain = generateTerrain(373048, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = 1_800_000_000
  setDayClock(() => now)
  const animals = createAlpineFauna({ scene, camera } as Game, (x, z) => sampler.heightAt(x, z), () => 0.04, true)
  let seconds = 0
  const tick = (span: number) => { for (let t = 0; t < span; t += 0.05) { seconds += 0.05; now += 0.05; animals.update(seconds) } }

  try {
    tick(1)
    const doe = scene.getObjectByName('Mule deer doe')!
    camera.position.set(doe.position.x + 8, doe.position.y + 3, doe.position.z + 8)
    tick(0.2)

    // Idle scene has zero creature Zorb shield meshes until actual physical contact.
    expect(scene.getObjectByName('creature-zorb-shield')).toBeUndefined()

    const bounces: Array<{ id: number; vx: number; vy: number; vz: number; wy: number }> = []
    setVehicleDeflector((id, vx, vy, vz, _wx, wy, _wz) => {
      bounces.push({ id, vx, vy, vz, wy })
      return true
    })

    // Fast car still 4.0 m away (not physically contacting tight 0.78 + 1.5 = 2.28 m shell): zero bounce, still invisible.
    setWorldVehicles(() => [{
      id: 42, x: doe.position.x + 4.0, y: doe.position.y + 0.7, z: doe.position.z,
      vx: -14, vy: 0, vz: 0, radius: 1.5,
    }])
    tick(0.1)
    expect(bounces.length).toBe(0)
    expect(scene.getObjectByName('creature-zorb-shield')).toBeUndefined()

    // Physical contact at 2.0 m: moderated bounce fires and tight impact-localized Zorb shell lights up.
    setWorldVehicles(() => [{
      id: 42, x: doe.position.x + 2.0, y: doe.position.y + 0.7, z: doe.position.z,
      vx: -14, vy: 0, vz: 0, radius: 1.5,
    }])
    tick(0.05)
    expect(bounces.length).toBe(1)
    expect(bounces[0].vx).toBeGreaterThan(7)
    expect(bounces[0].vx).toBeLessThanOrEqual(SHIELD_MAX_OUT_SPEED)
    expect(bounces[0].vy).toBeGreaterThan(2)
    expect(bounces[0].vy).toBeLessThanOrEqual(SHIELD_MAX_UP_SPEED)
    const shieldMesh = scene.getObjectByName('creature-zorb-shield')!
    expect(shieldMesh.visible).toBe(true)
    expect(shieldMesh.userData.zorbShield.impactOnly).toBe(1)
    expect(shieldMesh.scale.x).toBeLessThan(1.1)

    // After repelling the vehicle away, shield rapidly fades back to completely invisible (< 1.0 s).
    setWorldVehicles(() => [{ id: 42, x: 500, y: 0, z: 500, vx: 0, vy: 0, vz: 0, radius: 1.5 }])
    tick(1.0)
    expect(shieldMesh.visible).toBe(false)

    // Laser hit right on the doe's tight shell pulses the localized Zorb spot without moving her pose.
    const snapshot = () => { doe.updateMatrixWorld(true); const all: number[] = []; doe.traverse(o => all.push(...o.matrixWorld.elements)); return all }
    const before = snapshot()
    emitDisturbance(doe.position.x + 0.5, doe.position.y + 0.7, doe.position.z, 1.5, 9, DISTURBANCE_LASER)
    animals.update(seconds)
    expect(snapshot()).toEqual(before)
    expect(shieldMesh.visible).toBe(true)
    tick(1.0)
    expect(shieldMesh.visible).toBe(false)
  } finally {
    animals.dispose()
  }
})

it('prevents adjacent animals from ping-ponging and bounds high-speed Jet or Zorb physical contact', () => {
  const sharedCooldowns = new Map<number, number>()
  const doeState = createCreatureShieldState(), fawnState = createCreatureShieldState()
  const out = createShieldBounce()
  const doe: ShieldActor = { x: 0, y: 0.7, z: 0, radius: 0.78, naturalEscape: false }
  const fawn: ShieldActor = { x: 1.4, y: 0.5, z: 0, radius: 0.54, naturalEscape: false }

  const jet: WorldPerson[] = [{ id: 7, x: 0.6, y: 0.7, z: 1.9, vx: 0, vy: 0, vz: -38, radius: 1.8 }]
  expect(stepCreatureShield(doeState, doe, jet, 50, 1, out, undefined, sharedCooldowns)).toBe(true)
  expect(Math.hypot(out.vx, out.vz)).toBeLessThanOrEqual(SHIELD_MAX_OUT_SPEED + 1e-6)
  expect(out.vy).toBeLessThanOrEqual(SHIELD_MAX_UP_SPEED + 1e-6)
  expect(stepCreatureShield(fawnState, fawn, jet, 50.016, 1, out, undefined, sharedCooldowns)).toBe(false)

  // Zorbed player (radius 5.25 m) contacts cleanly at tight shell + Zorb radius (0.78 + 5.25 = 6.03 m).
  const zorbed: WorldPerson[] = [{ id: 8, x: 5.8, y: 0.7, z: 0, vx: -12, vy: 0, vz: 0, radius: 5.25 }]
  expect(stepCreatureShield(doeState, doe, zorbed, 51, 1, out, undefined, sharedCooldowns)).toBe(true)
  expect(out.vx).toBeGreaterThan(7)
})

it('refcounts the shared Zorb shield material so creature teardown never disposes a live player shield', () => {
  const scene = new THREE.Scene()
  const playerLease = acquireZorbShieldShared()
  const visual = new CreatureShieldVisual(scene)
  expect(visual.mesh.material).toBe(playerLease.shield)
  expect(visual.mesh.geometry).toBe(playerLease.geometry)
  visual.dispose()
  const secondLease = acquireZorbShieldShared()
  expect(secondLease.shield).toBe(playerLease.shield)
  expect(secondLease.geometry).toBe(playerLease.geometry)
  releaseZorbShieldShared()
  releaseZorbShieldShared()
})

it('intercepts a live mid-air laser bolt on the entry side of the tight shell facing the shooter', () => {
  const state = createCreatureShieldState()
  const doe: ShieldActor = { x: 0, y: 0.9, z: 0, radius: 0.78, naturalEscape: false }
  // Bolt travelling +X at 120 m/s crosses right through the doe's torso in one 1/60 s frame.
  const hit = absorbCreatureShieldShot(state, doe, 0.8, 0.9, 0.1, 120, 0, 0, 1 / 60, 20)
  expect(hit).toBe(true)
  expect(state.impactX).toBeLessThan(-0.7) // Entry side points back toward the shooter (-X)
  expect(state.pulseSeq).toBe(1)
  // A bolt flying well wide of the tight shell does nothing.
  expect(absorbCreatureShieldShot(state, doe, 0.8, 0.9, 3.0, 120, 0, 0, 1 / 60, 21)).toBe(false)
})
