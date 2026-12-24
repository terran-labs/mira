/**
 * Large-mushroom contact psychedelic trip invariants (#801).
 *
 * Physical contact with any large grotto mushroom (`scale >= SOLID_SCALE`) triggers an
 * immediate psychedelic trip of a randomly drawn length (#999: between the registry's
 * shortest and longest) that wears off smoothly even after driving
 * away, without affecting young/small mushrooms (`scale < SOLID_SCALE`) or corrupting
 * original vehicle paint across repeated bumps, overlapping monolith visits, rebuilds, or
 * vehicle disposal.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Color, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { mushroomSpringUpgrade, mushroomTripMax, mushroomTripMin, scenerySpringPhysics } from '../../shared/previewParams'
import { FIXED_DT, RAPIER, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { Grottos, SOLID_SCALE, worldGrottos } from '../../src/world/terrain/Grottos'
import { landmarkResonance } from '../../src/world/terrain/landmarkResonance'
import { HeightSampler } from '../../src/world/terrain/sampler'
import {
  MUSHROOM_TRIP_ONSET_SHARE,
  MUSHROOM_TRIP_RELEASE_SHARE,
  MushroomTrip,
  clearSanctuary,
  localMushroomTrip,
  mushroomTripFor,
  mushroomTripLongest,
  mushroomTripShortest,
  triggerMushroomTrip,
} from '../../src/world/terrain/sanctuaryVisit'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

afterEach(() => {
  landmarkResonance.active = false
  clearSanctuary()
  applyPlanet('volcanic', 1)
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function mireGrottos(world: RAPIER.World) {
  applyPlanet('swamp', 1)
  params.set(worldGrottos.def.id, 1)
  const data = sharedTerrain(1, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const scene = new THREE.Scene()
  const grottos = new Grottos(
    scene,
    world,
    sampler,
    undefined,
    () => 0,
    (x, z) => sampler.heightAt(x, z) < 0,
  )
  return { grottos, sampler }
}

const QUICK_TRIP = 5

describe('mushroom contact trip (#801)', () => {
  /**
   * Steps one trip to its end. Returns how long it ran, its highest strength and its largest
   * change of strength in one step, or fails if it is still going well past the longest trip.
   */
  function runToEnd(trip: MushroomTrip) {
    const limit = Math.ceil((mushroomTripLongest() + 1) / FIXED_DT)
    let steps = 0
    let peak = trip.strength
    let jump = 0
    let last = trip.strength
    while (trip.active) {
      trip.step(FIXED_DT)
      steps++
      expect(steps).toBeLessThanOrEqual(limit)
      expect(Number.isFinite(trip.strength)).toBe(true)
      peak = Math.max(peak, trip.strength)
      jump = Math.max(jump, Math.abs(trip.strength - last))
      last = trip.strength
    }
    return { seconds: steps * FIXED_DT, peak, jump }
  }

  it('every trip ends, and lasts between the registry shortest and longest (#999)', () => {
    // The ends and the middle of the draw, then the same again with the two settings swapped
    // and with them equal, so no setting of the pair can make a trip that never ends.
    const pairs: [number, number][] = [
      [mushroomTripMin.def.default, mushroomTripMax.def.default],
      [mushroomTripMax.def.default, mushroomTripMin.def.default],
      [mushroomTripMin.def.min!, mushroomTripMin.def.min!],
    ]
    for (const [least, most] of pairs) {
      params.set(mushroomTripMin.def.id, least)
      params.set(mushroomTripMax.def.id, most)
      const shortest = mushroomTripShortest()
      const longest = mushroomTripLongest()
      expect(shortest).toBeGreaterThan(0)
      expect(longest).toBeGreaterThanOrEqual(shortest)
      for (const draw of [0, 0.5, 0.999999, 1, 7, -3, NaN, Math.random()]) {
        const trip = new MushroomTrip(() => draw)
        trip.trigger()
        expect(trip.active).toBe(true)
        expect(trip.strength).toBeGreaterThan(0)
        expect(trip.strength).toBeLessThan(0.25)
        const { seconds, peak, jump } = runToEnd(trip)
        expect(seconds).toBeGreaterThanOrEqual(shortest - FIXED_DT)
        expect(seconds).toBeLessThanOrEqual(longest + FIXED_DT)
        // It reaches full strength and, at any length a player would be given, neither
        // arrives nor leaves with a pop (a one second trip is all ramp, so it is not held to this).
        expect(peak).toBeCloseTo(1, 5)
        if (shortest >= QUICK_TRIP) expect(jump).toBeLessThan(0.25)
        expect(trip.strength).toBe(0)
        expect(trip.elapsed).toBe(0)
      }
    }
  })

  it('refreshes smoothly on re-contact during wear-off without phase jump or hard pop, and still ends', () => {
    const trip = new MushroomTrip()
    trip.trigger()
    const release = trip.duration * MUSHROOM_TRIP_RELEASE_SHARE
    while (trip.remaining > release * 0.4) trip.step(FIXED_DT)
    const elapsedBefore = trip.elapsed
    const strengthBefore = trip.strength
    expect(strengthBefore).toBeGreaterThan(0.1)
    expect(strengthBefore).toBeLessThan(0.7)

    // Re-contact keeps continuous elapsed phase and does not snap strength to 1.
    trip.trigger()
    expect(trip.elapsed).toBe(elapsedBefore)
    expect(trip.strength).toBe(strengthBefore)
    expect(trip.remaining).toBeGreaterThan(release)

    // Climbs smoothly back to peak over onset without popping.
    trip.step(FIXED_DT)
    expect(trip.strength).toBeGreaterThan(strengthBefore)
    expect(trip.strength - strengthBefore).toBeLessThan(0.25)
    for (let i = 0; i < Math.ceil(trip.duration * MUSHROOM_TRIP_ONSET_SHARE / FIXED_DT); i++) trip.step(FIXED_DT)
    expect(trip.strength).toBeCloseTo(1, 5)

    // After the last touch it ends within the longest trip, without a pop on the way out.
    expect(runToEnd(trip).jump).toBeLessThan(0.25)
  })

  it('triggers immediately on contact with a large spring mushroom, and ignores small/young mushrooms', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const { grottos } = mireGrottos(world)
    try {
      const sites = grottos.layout()
      const large = sites.flatMap(s => s.plants).find(p => p.scale >= SOLID_SCALE)!
      const small = sites.flatMap(s => s.plants).find(p => p.scale < SOLID_SCALE && p.scale <= 0.85)!
      expect(large).toBeDefined()
      expect(small).toBeDefined()

      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(small.x, small.y + 0.8, small.z),
      )
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.0, 0.5, 1.8).setMass(30), body)

      // Small/young mushroom contact must NOT trigger a trip.
      grottos.syncColliders(small.x, small.z)
      for (let i = 0; i < 6; i++) {
        body.setTranslation({ x: small.x, y: small.y + 0.8, z: small.z }, true)
        body.setLinvel({ x: 6, y: 0, z: 0 }, true)
        world.step()
        grottos.interact(body, FIXED_DT)
      }
      expect(mushroomTripFor(body.handle)).toBeUndefined()

      // Large mushroom contact triggers immediately (propagate teleported collider pose via one step).
      grottos.syncColliders(large.x, large.z)
      body.setTranslation({ x: large.x, y: large.y + 1.2, z: large.z }, true)
      body.setLinvel({ x: 5, y: 0, z: 0 }, true)
      world.step()
      grottos.interact(body, FIXED_DT)
      const trip = mushroomTripFor(body.handle)
      expect(trip).toBeDefined()
      expect(trip!.strength).toBeGreaterThan(0)
    } finally {
      grottos.dispose()
      world.free()
    }
  })

  it('triggers on static solid stem collider contact when spring physics are disabled', () => {
    params.set(scenerySpringPhysics.def.id, 0)
    params.set(mushroomSpringUpgrade.def.id, 0)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const { grottos } = mireGrottos(world)
    try {
      const large = grottos.layout().flatMap(s => s.plants).find(p => p.scale >= SOLID_SCALE)!
      expect(large).toBeDefined()
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic().setTranslation(large.x, large.y + 1.5, large.z),
      )
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.0, 0.5, 1.8).setMass(30), body)
      grottos.syncColliders(large.x, large.z)
      world.step()
      grottos.checkColliderContacts(body)
      expect(mushroomTripFor(body.handle)?.strength ?? 0).toBeGreaterThan(0)
    } finally {
      grottos.dispose()
      world.free()
    }
  })

  it('cycles vehicle paint, restores bit-for-bit after expiry/re-bumps/monolith overlap, and keeps bot trips off local screen', () => {
    // A five second trip, the length #801 shipped, keeps the paint checks below quick.
    params.set(mushroomTripMin.def.id, QUICK_TRIP)
    params.set(mushroomTripMax.def.id, QUICK_TRIP)
    const h = harness()
    Object.assign(h.game, { input: new Input(new EventTarget() as unknown as Window) })
    const player = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 1.5, 0))
    const bot = createVehicle(h.game, h.terrain, 'buggy', new Vector3(12, 1.5, 0))
    bot.isLocal = false

    player.setColors('#901234', '#987654')
    bot.setColors('#114488', '#44ddaa')
    const expectedPlayerAccent = new Color(player.energyTint()).getHexString()
    const expectedBotAccent = new Color(bot.energyTint()).getHexString()

    // Bot bumps a large mushroom: bot paints rainbow, local screen shimmer stays 0.
    triggerMushroomTrip(bot.body.handle)
    h.step(player, 1)
    h.step(bot, 30)
    expect(bot.colors.body).toBe('#114488')
    expect(bot.object.userData.vehicleColors.body.getHexString()).not.toBe('114488')
    expect(localMushroomTrip.strength).toBe(0)

    // Local player bumps a large mushroom -> immediate rainbow + local screen shimmer.
    triggerMushroomTrip(player.body.handle)
    h.step(player, 40)
    expect(player.colors.body).toBe('#901234')
    expect(player.colors.accent).toBe('#987654')
    expect(player.object.userData.vehicleColors.body.getHexString()).not.toBe('901234')
    expect(localMushroomTrip.strength).toBeCloseTo(1, 3)

    // Repeated bump mid-trip + overlapping monolith effect 1 must never corrupt saved colors.
    triggerMushroomTrip(player.body.handle)
    params.set('world.monumentPhenomena', 1)
    params.set('monument.phenomenaDelay', 0.25)
    params.set('monument.phenomenaSelector', 1)
    Object.assign(landmarkResonance, { active: true, x: 0, y: 4, z: 0, radius: 25 })
    h.step(player, 40)
    expect(player.colors.body).toBe('#901234')
    expect(player.colors.accent).toBe('#987654')

    // Leave monolith and let both mushroom trip and monolith wear off completely.
    landmarkResonance.active = false
    h.step(player, Math.ceil((QUICK_TRIP + 1) / FIXED_DT))
    h.step(bot, Math.ceil((QUICK_TRIP + 1) / FIXED_DT))
    expect(localMushroomTrip.strength).toBe(0)
    expect(player.colors.body).toBe('#901234')
    expect(player.colors.accent).toBe('#987654')
    expect(player.object.userData.vehicleColors.body.getHexString()).toBe('901234')
    expect(player.object.userData.vehicleColors.accent.getHexString()).toBe(expectedPlayerAccent)
    expect(bot.object.userData.vehicleColors.body.getHexString()).toBe('114488')
    expect(bot.object.userData.vehicleColors.accent.getHexString()).toBe(expectedBotAccent)
  })

  it('clears active trips cleanly on clearSanctuary() and vehicle dispose()', () => {
    params.set(mushroomTripMin.def.id, QUICK_TRIP)
    params.set(mushroomTripMax.def.id, QUICK_TRIP)
    const h = harness()
    Object.assign(h.game, { input: new Input(new EventTarget() as unknown as Window) })
    const v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 1.5, 0))
    v.setColors('#2266aa', '#ffee44')

    triggerMushroomTrip(v.body.handle)
    h.step(v, 30)
    expect(localMushroomTrip.strength).toBeGreaterThan(0.5)

    // clearSanctuary() resets both state and local readout, and next step restores paint.
    clearSanctuary()
    expect(localMushroomTrip.strength).toBe(0)
    expect(mushroomTripFor(v.body.handle)).toBeUndefined()
    h.step(v, 1)
    expect(v.object.userData.vehicleColors.body.getHexString()).toBe('2266aa')

    // Trigger again and dispose vehicle: clears immediately with zero stale state.
    triggerMushroomTrip(v.body.handle)
    h.step(v, 30)
    expect(localMushroomTrip.strength).toBeGreaterThan(0.5)
    v.dispose()
    expect(localMushroomTrip.strength).toBe(0)
    expect(mushroomTripFor(v.body.handle)).toBeUndefined()
  })
})
