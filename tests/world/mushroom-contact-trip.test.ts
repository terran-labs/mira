/** Mushroom trips from physical contact (#801), the strength curve (#999) and size scaling (#1300). */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Color, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { mushroomSpringUpgrade, mushroomTripMax, mushroomTripMin, mushroomTripShape, scenerySpringPhysics } from '../../shared/previewParams'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { createVehicle } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { Grottos, SOLID_SCALE, worldGrottos } from '../../src/world/terrain/Grottos'
import { landmarkResonance } from '../../src/world/terrain/landmarkResonance'
import { HeightSampler } from '../../src/world/terrain/sampler'
import {
  MushroomTrip,
  clearSanctuary,
  localMushroomTrip,
  mushroomTripEnvelope,
  mushroomTripFor,
  mushroomTripLongest,
  mushroomTripShortest,
  stepMushroomTrip,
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

const QUICK_TRIP = 5
/** Steps to the middle of a quick trip, where it is at full strength. */
const MID_STEPS = Math.round(QUICK_TRIP / 2 / FIXED_DT)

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

  it('a full size trip ends within the registry limits (#999)', () => {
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
        expect(trip.strength).toBe(0)
        const { seconds, peak, jump } = runToEnd(trip)
        expect(seconds).toBeGreaterThanOrEqual(shortest - FIXED_DT)
        expect(seconds).toBeLessThanOrEqual(longest + FIXED_DT)
        // It reaches full strength and neither arrives nor leaves with a pop.
        expect(peak).toBeCloseTo(1, 2)
        expect(jump).toBeLessThan(0.25)
        expect(trip.strength).toBe(0)
        expect(trip.elapsed).toBe(0)
      }
    }
  })

  it('strength is one curve over the whole trip: zero at both ends, peak at the middle (#999)', () => {
    const shapes = [mushroomTripShape.def.default, mushroomTripShape.def.min!, mushroomTripShape.def.max!]
    for (const shape of shapes) {
      // The curve itself: zero at the ends, full at the middle, up then down, the same both ways.
      expect(mushroomTripEnvelope(0, shape)).toBe(0)
      expect(mushroomTripEnvelope(1, shape)).toBe(0)
      expect(mushroomTripEnvelope(0.5, shape)).toBeCloseTo(1, 12)
      const N = 2000
      for (let i = 1; i <= N; i++) {
        const a = mushroomTripEnvelope((i - 1) / N, shape)
        const b = mushroomTripEnvelope(i / N, shape)
        if (i <= N / 2) expect(b).toBeGreaterThan(a)
        else expect(b).toBeLessThan(a)
        expect(b).toBeCloseTo(mushroomTripEnvelope(1 - i / N, shape), 9)
      }
      // Level where it leaves zero, so nothing starts or stops with a kink.
      expect(mushroomTripEnvelope(1e-6, shape) / 1e-6).toBeLessThan(mushroomTripEnvelope(1e-3, shape) / 1e-3)

      // A trip of any length the registry allows follows that curve by the share of it that has
      // passed, so the shortest and the longest trip are the same shape stretched.
      params.set(mushroomTripShape.def.id, shape)
      for (const draw of [0, 0.37, 1]) {
        const trip = new MushroomTrip(() => draw)
        trip.trigger()
        const duration = trip.duration
        expect(trip.strength).toBe(0)
        let last = 0
        let best = 0
        let bestAt = 0
        let seconds = 0
        while (trip.step(FIXED_DT)) {
          seconds += FIXED_DT
          const u = seconds / duration
          expect(trip.strength).toBeCloseTo(mushroomTripEnvelope(u, shape), 9)
          if (u < 0.5 - FIXED_DT / duration) expect(trip.strength).toBeGreaterThan(last)
          if (u > 0.5 + FIXED_DT / duration) expect(trip.strength).toBeLessThan(last)
          if (trip.strength > best) { best = trip.strength; bestAt = u }
          last = trip.strength
        }
        expect(Math.abs(bestAt - 0.5)).toBeLessThanOrEqual(FIXED_DT / duration)
        expect(last).toBeLessThan(0.01)
        expect(trip.strength).toBe(0)
      }
    }
  })

  it('a touch during a trip changes nothing, so its strength cannot jump', () => {
    const trip = new MushroomTrip()
    trip.trigger()
    for (const share of [0.1, 0.5, 0.9]) {
      while (trip.elapsed < trip.duration * share) trip.step(FIXED_DT)
      const before = { elapsed: trip.elapsed, remaining: trip.remaining, strength: trip.strength, duration: trip.duration }
      trip.trigger()
      expect({ elapsed: trip.elapsed, remaining: trip.remaining, strength: trip.strength, duration: trip.duration }).toEqual(before)
    }
    runToEnd(trip)
    // Once it has ended, the next touch starts a new one.
    trip.trigger()
    expect(trip.active).toBe(true)
  })

  it('scales each random roll continuously down to the supported floor (#1300)', () => {
    const min = mushroomTripShortest(), max = mushroomTripLongest()
    const floor = mushroomTripMin.def.min!
    for (const roll of [0, 0.37, 1]) {
      const full = min + (max - min) * roll
      let last = 0
      for (const share of [0, 0.001, 0.12, 0.48, 0.5, 0.95, 1]) {
        const trip = new MushroomTrip(() => roll)
        trip.trigger(share)
        expect(trip.duration).toBeCloseTo(Math.max(floor, full * share), 9)
        expect(trip.duration).toBeGreaterThanOrEqual(last)
        last = trip.duration
        trip.step(last / 2)
        expect(trip.strength).toBeCloseTo(1)
        trip.trigger(share)
        expect(trip.duration).toBe(last)
        expect(trip.step(last / 2)).toBe(false)
      }
    }
    for (const share of [NaN, Infinity, -1, 1.2]) {
      const trip = new MushroomTrip()
      trip.trigger(share)
      expect(trip.duration).toBeGreaterThanOrEqual(floor)
      expect(trip.duration).toBeLessThanOrEqual(max)
    }
  })

  it('lets only the largest of several bigger mushrooms start a new trip at zero', () => {
    let rolls = 0
    const trip = new MushroomTrip(() => rolls++ === 0 ? 0 : 1)
    trip.trigger(0.25)
    const duration = trip.duration
    trip.step(duration * 0.75)
    const { elapsed, remaining, strength } = trip
    for (const scale of [0.2, 0.25, 0.6, 1, 0.8, 1]) trip.trigger(scale)
    expect(rolls).toBe(1)
    expect(trip).toMatchObject({ duration, elapsed, remaining, strength })
    expect(trip.step(remaining)).toBe(true)
    expect(rolls).toBe(2)
    expect(trip).toMatchObject({ elapsed: 0, strength: 0, duration: mushroomTripLongest() })
    trip.trigger(0.25)
    trip.trigger(1)
    expect(trip.step(trip.duration)).toBe(false)
    expect(rolls).toBe(2)

    trip.trigger(0.25)
    trip.trigger(0.5)
    trip.reset()
    trip.trigger(0.25)
    expect(trip.step(trip.duration)).toBe(false)
  })

  it.each([
    ['swamp', 1, 1, 1],
    ['ice', 526290, 1, 1],
    ['swamp', 1, 1, 0],
    ['swamp', 1, 0, 0],
  ] as const)('sizes a single trip per brush on %s seed %i, springs %i, flex %i', (planet, seed, springs, flex) => {
    applyPlanet(planet, seed)
    params.set(worldGrottos.def.id, 1)
    params.set(scenerySpringPhysics.def.id, springs)
    params.set(mushroomSpringUpgrade.def.id, flex)
    params.set('gfx.quality', 4)
    // Pin the draw, not the size. A distant elder still sets the scale before it has colliders.
    params.set(mushroomTripMin.def.id, mushroomTripMax.value)
    const full = mushroomTripLongest()
    const sampler = new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
    const h = harness(0, false)
    const { world } = h
    const rey = createVehicle(h.game, h.terrain, 'rey', new Vector3(0, 2, 0))
    const grottos = new Grottos(h.game.scene, world, sampler, undefined, () => 0,
      (x, z) => sampler.heightAt(x, z) < 0, true)
    try {
      const plants = grottos.layout().flatMap(s => s.plants).sort((a, b) => a.scale - b.scale)
      const largest = plants[plants.length - 1]
      const young = plants[0], grown = plants.find(p => p.scale >= SOLID_SCALE)!
      expect(young.scale).toBeLessThan(SOLID_SCALE)
      expect(grown).toBeDefined()
      const body = rey.body
      const touch = () => springs ? grottos.interact(body, FIXED_DT) : grottos.checkColliderContacts(body)
      for (const plant of [young, grown, largest]) {
        grottos.syncColliders(plant.x, plant.z)
        rey.teleport(new Vector3(plant.x, plant.y + rey.bottomOffset, plant.z))
        world.step()
        touch()
        const trip = mushroomTripFor(body.handle)
        expect(trip?.active).toBe(true)
        expect(trip!.duration).toBeCloseTo(full * plant.scale / largest.scale, 6)
        stepMushroomTrip(body.handle, full, true)
        // Staying put through expiry cannot start a second trip.
        touch()
        expect(mushroomTripFor(body.handle)).toBeUndefined()
        body.setTranslation({ x: plant.x, y: plant.y + 100, z: plant.z }, true)
        world.step()
        touch()
      }
    } finally {
      rey.dispose()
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
    h.step(player, MID_STEPS)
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
    h.step(v, MID_STEPS)
    expect(localMushroomTrip.strength).toBeGreaterThan(0.5)

    // clearSanctuary() resets both state and local readout, and next step restores paint.
    clearSanctuary()
    expect(localMushroomTrip.strength).toBe(0)
    expect(mushroomTripFor(v.body.handle)).toBeUndefined()
    h.step(v, 1)
    expect(v.object.userData.vehicleColors.body.getHexString()).toBe('2266aa')

    // Trigger again and dispose vehicle: clears immediately with zero stale state.
    triggerMushroomTrip(v.body.handle)
    h.step(v, MID_STEPS)
    expect(localMushroomTrip.strength).toBeGreaterThan(0.5)
    v.dispose()
    expect(localMushroomTrip.strength).toBe(0)
    expect(mushroomTripFor(v.body.handle)).toBeUndefined()
  })
})
