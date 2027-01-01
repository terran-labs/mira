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

it('keeps Yeti contact physical without shield pulses during a reunion and resumes on the next ordinary hit', () => {
  const actor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false, suppressPulse: true }
  const state = createCreatureShieldState(), bounce = createShieldBounce()
  const guest = [{ id: 17, x: 0, y: 0, z: 1.1, radius: .65, vx: 0, vz: -2 }]
  expect(stepCreatureShield(state, actor, guest, 1, 1, bounce)).toBe(true)
  expect(bounce.vz).toBeGreaterThan(0)
  expect(absorbCreatureShieldLaser(state, actor, 0, 0, 1, .1, 2)).toBe(true)
  expect(absorbCreatureShieldShot(state, actor, 0, 0, 1, 0, 0, -20, .02, 3)).toBe(true)
  expect(state.pulseSeq).toBe(0)
  expect(state.activeUntil).toBe(-Infinity)
  actor.suppressPulse = false
  expect(stepCreatureShield(state, actor, guest, 4, 1, bounce)).toBe(true)
  expect(state.pulseSeq).toBe(1)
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

it('catches a long nose before it enters the animal and lets a clear flank pass', () => {
  const actor: ShieldActor = { x: 0, y: 0, z: 0, radius: .6, naturalEscape: false }
  const truck: WorldPerson = { id: 1, x: 0, y: 0, z: 3.7, radius: 1.5, beam: 1.3, long: 4, heading: 0, vx: 0, vz: -15 }
  const hit = (v: WorldPerson, sweepSeconds?: number) =>
    stepCreatureShield(createCreatureShieldState(), { ...actor, sweepSeconds }, [v], 0, 1, createShieldBounce())

  expect(hit(truck)).toBe(true)
  expect(hit({ ...truck, heading: Math.PI / 2 })).toBe(false)
  expect(hit({ ...truck, x: 3.7, z: 0, vx: -15, vz: 0, heading: Math.PI / 2 })).toBe(true)
  expect(hit({ ...truck, x: 1.8, z: 3.8 })).toBe(false) // just clear of the corner
  expect(hit({ ...truck, z: 4.1 }, 0)).toBe(false)
  expect(hit({ ...truck, z: 4.1 })).toBe(true)
  // A broad, short bow can reach the animal in one step too.
  const bow = { ...truck, beam: 1.4, nose: 2.03, tail: 2, long: 2.03, z: 2.5, vz: -25 }
  expect(hit(bow)).toBe(true)
  expect(hit({ ...bow, vz: 25 })).toBe(false)
  expect(hit({ ...truck, z: 4.1, vz: 15 }, .02)).toBe(false)
  expect(hit({ ...truck, x: 2.7, z: 4.1 }, .1)).toBe(false)
  // Turning a vehicle with a short nose and a long tail must swap which end touches.
  const offset = { ...truck, nose: 2, tail: 4 }
  expect(hit(offset)).toBe(false)
  expect(hit({ ...offset, heading: Math.PI })).toBe(true)
  // An open Zorb is round, even when there is a truck inside.
  expect(hit({ ...truck, beam: 0, long: 0, radius: 2 })).toBe(false)
  expect(hit({ ...truck, beam: 0, long: 0, radius: 4 })).toBe(true)
})

it('covers the second step of a slow picture without projecting across a pause', () => {
  const actor = { x: 0, y: 0, z: 0, radius: .6, naturalEscape: false }
  const truck = { id: 1, x: 0, y: 0, z: 4.95, beam: 1.3, long: 4, heading: 0, vx: 0, vz: -25 }
  function approach(dt: number, z: number, sweepSeconds?: number) {
    const state = createCreatureShieldState(), bounce = createShieldBounce()
    stepCreatureShield(state, actor, [], 1, 1, bounce)
    return stepCreatureShield(state, { ...actor, sweepSeconds }, [{ ...truck, z }], 1 + dt, 1, bounce)
  }
  expect(approach(1 / 60, truck.z)).toBe(false)
  expect(approach(1 / 30, truck.z)).toBe(true)
  expect(approach(1 / 30, truck.z, 1 / 30)).toBe(true)
  expect(approach(.5, 6)).toBe(false)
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
    const doeBounds = doe.userData.shieldBounds as { rx: number; ry: number; rz: number }
    expect(doeBounds).toBeDefined()
    expect(shieldMesh.scale.x).toBeGreaterThanOrEqual(doeBounds.rx - 1e-4)
    expect(shieldMesh.scale.x).toBeLessThan(2.2)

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

it('launches a half-strength ripple at the vehicle strike, expands, fades and resets on reuse', () => {
  const state = createCreatureShieldState()
  const visual = new CreatureShieldVisual(new THREE.Scene())
  const actor = { x: 0, y: 1, z: 0, radius: 0.8, naturalEscape: false }
  const hit = [{ id: 4, x: 1.4, y: 1.2, z: 1.4, vx: -7, vz: -7, radius: 1.5 }]
  const tick = (now: number) => visual.update(0.05, now, state, 0, 1, 0, 0.6, 1, 1.4, 0.3, false)
  try {
    tick(0)
    expect(visual.mesh.visible).toBe(false)
    expect(stepCreatureShield(state, actor, hit, 1, 1, createShieldBounce())).toBe(true)
    tick(1)
    const start = visual.impactRing
    expect(start).toBeLessThan(0.05)
    expect(visual.alpha).toBeCloseTo(0.5 * 1.15 * state.impactStrength)
    const world = visual.tetherDir.clone().multiply(visual.mesh.scale).applyQuaternion(visual.mesh.quaternion).normalize()
    expect(world.distanceTo(new THREE.Vector3(state.impactX, state.impactY, state.impactZ))).toBeLessThan(1e-6)
    for (let i = 1; i <= 20; i++) {
      const previous = visual.impactRing
      tick(1 + i * 0.05)
      if (i < 8) expect(visual.impactRing).toBeGreaterThan(previous)
    }
    expect(visual.alpha).toBe(0)
    expect(visual.mesh.visible).toBe(false)
    expect(stepCreatureShield(state, actor, hit, 3, 1, createShieldBounce())).toBe(true)
    tick(3)
    expect(visual.impactRing).toBe(start)
  } finally { visual.dispose() }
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

it('fully encompasses every shielded land and freshwater species including buck antlers, raised heads, ears, and tails with zero protruding vertices (#797)', () => {
  const terrain = generateTerrain(373048, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = 1_800_000_000
  setDayClock(() => now)
  const animals = createAlpineFauna({ scene, camera } as Game, (x, z) => sampler.heightAt(x, z), () => 0.04, true)
  const speciesNames = [
    'Mule deer buck', 'Mule deer doe', 'Spotted fawn',
    'Cottontail', 'Young cottontail', 'Chipmunk', 'Beaver on the bank', 'Swimming beaver',
    'River otter', 'Young river otter', 'Painted pond turtle', 'Pond turtle', 'Common loon',
  ]

  try {
    // Advance across multiple timestamps (walking, standing, gazing) and check every live
    // near-detail skinned mesh vertex against that animal's fitted protective Zorb ellipsoid.
    const sampleTimes = [0.5, 4.0, 11.5, 22.0]
    let checkedSpecies = 0
    for (const name of speciesNames) {
      const root = scene.getObjectByName(name)
      expect(root, `${name} must exist`).toBeDefined()
      const bounds = root!.userData.shieldBounds as
        { offsetX: number; offsetY: number; rx: number; ry: number; rz: number; radius: number } | undefined
      expect(bounds, `${name} must have fitted shieldBounds`).toBeDefined()
      expect(Number.isFinite(bounds!.offsetX + bounds!.offsetY + bounds!.rx + bounds!.ry + bounds!.rz + bounds!.radius)).toBe(true)
      // Comfortable full-enclosure bounds without becoming an oversized globe.
      expect(bounds!.rx).toBeGreaterThan(0.18)
      expect(bounds!.ry).toBeGreaterThan(0.16)
      expect(bounds!.rz).toBeGreaterThan(0.14)
      expect(Math.max(bounds!.rx, bounds!.ry, bounds!.rz)).toBeLessThan(2.5)

      // Collect the near-detail skinned meshes whose skeleton bones descend from `root`.
      const nearMeshes: THREE.SkinnedMesh[] = []
      const rootSet = new Set<THREE.Object3D>()
      root!.traverse(o => rootSet.add(o))
      scene.traverse(obj => {
        if (!(obj instanceof THREE.SkinnedMesh) || obj.name === 'Wildlife warm-up') return
        if (!obj.skeleton.bones.some(b => rootSet.has(b))) return
        nearMeshes.push(obj)
      })
      // Level 0 (near) meshes are added first (fur, optional polished); test the first two (or all at level 0).
      expect(nearMeshes.length, `${name} should have skinned meshes`).toBeGreaterThan(0)

      let maxNormSq = 0
      let totalVerts = 0
      const pt = new THREE.Vector3()
      const invEllipsoid = new THREE.Matrix4()
      const ellipsoidMat = new THREE.Matrix4()
      const qYaw = new THREE.Quaternion()
      const posCenter = new THREE.Vector3()
      const scaleUnit = new THREE.Vector3(1, 1, 1)

      for (const t of sampleTimes) {
        now = 1_800_000_000 + t
        // Position camera close to this animal so it renders at LOD 0 (near) and is visible.
        animals.update(t)
        camera.position.set(root!.position.x + 1.5, root!.position.y + 0.8, root!.position.z + 1.5)
        animals.update(t + 0.05)
        if (!root!.visible) continue
        scene.updateMatrixWorld(true)

        const yaw = root!.rotation.y
        const cy = Math.cos(yaw), sy = Math.sin(yaw)
        posCenter.set(
          root!.position.x + bounds!.offsetX * cy,
          root!.position.y + bounds!.offsetY,
          root!.position.z - bounds!.offsetX * sy,
        )
        qYaw.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
        ellipsoidMat.compose(posCenter, qYaw, scaleUnit)
        invEllipsoid.copy(ellipsoidMat).invert()

        const visible = nearMeshes.filter(mesh => mesh.visible)
        const furthest = (ry: number) => {
          let count = 0
          let peak = 0
          for (const mesh of visible) {
            const { position, skinIndex, skinWeight } = mesh.geometry.attributes
            for (let i = 0; i < position.count; i++) {
              // A hidden rigid part is shrunk to zero. A bending one uses the bind
              // inverses and all four weights, just as it does on screen.
              if (skinWeight.getX(i) === 1 && mesh.skeleton.bones[skinIndex.getX(i)].scale.x === 0) continue
              mesh.getVertexPosition(i, pt).applyMatrix4(mesh.matrixWorld).applyMatrix4(invEllipsoid)
              const q = (pt.x / bounds!.rx) ** 2 + (pt.y / ry) ** 2 + (pt.z / bounds!.rz) ** 2
              peak = Math.max(peak, q)
              count++
            }
          }
          return { peak, count }
        }
        const measured = furthest(bounds!.ry)
        maxNormSq = Math.max(maxNormSq, measured.peak)
        totalVerts += measured.count
        if (name === 'River otter' && visible.length) {
          // A shield 10% shorter than the otter itself must fail the same probe.
          const box = new THREE.Box3()
          for (const mesh of visible) box.expandByObject(mesh, true)
          expect(furthest(.9 * (box.max.y - box.min.y) / 2).peak).toBeGreaterThan(1)
        }
      }
      expect(totalVerts, `${name} must evaluate visible near vertices`).toBeGreaterThan(80)
      expect(maxNormSq, `${name} had a vertex protruding outside its protective Zorb ellipsoid (maxNormSq=${maxNormSq.toFixed(4)})`).toBeLessThan(1.0)
      checkedSpecies++
    }
    expect(checkedSpecies).toBe(speciesNames.length)

    // Verify buck's shield strictly reaches well above antler crown (buck top > 1.85 m) and
    // triggers cleanly on physical contact with matching rendered ellipsoid scale.
    const buck = scene.getObjectByName('Mule deer buck')!
    const buckBounds = buck.userData.shieldBounds as { offsetX: number; offsetY: number; rx: number; ry: number; rz: number }
    expect(buckBounds.offsetY + buckBounds.ry).toBeGreaterThan(1.9)
    expect(buckBounds.offsetY - buckBounds.ry).toBeLessThan(0.02)
  } finally {
    animals.dispose()
  }
})
