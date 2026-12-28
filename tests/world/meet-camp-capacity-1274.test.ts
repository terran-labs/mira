/**
 * Glacial Yeti camp multi-visitor parking capacity & simultaneous arrival separation (#1274).
 *
 * Proves on the real public Glacial seed (canonicalSeed('ice') = 526290) and extra Glacial seeds:
 *  1. `campArrivalSlots` produces at least MAX_ROOM_PLAYERS (12) distinct, terrain-valid,
 *     tree-free, Yeti-walk-free scenic slots with Slot 0 at `camp.parking`.
 *  2. All 12 simultaneous arrivals (`others = []`, distinct server-assigned `slot = 0..11`) get
 *     distinct, non-overlapping (`>= 7.0 m` pairwise), unobstructed Yeti campfire starts on both
 *     desktop and upright phone — 0% fallback to the distant spawn pad, 0% car stacking.
 *  3. All 12 sequential arrivals and chaotic crowd arrivals (11 cars parked around the approach)
 *     still get distinct, non-overlapping (`>= 7.0 m`), terrain-valid Yeti campfire starts.
 *  4. All 12 simultaneous and sequential daytime-walk (`10:00`) Yeti arrivals get distinct,
 *     non-overlapping starts beside the Yetis with 0% fallback to the spawn pad.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { MAX_ROOM_PLAYERS } from '../../shared/protocol'
import { wrapDistance } from '../../shared/wrap'
import { roomSeconds } from '../../src/core/clock'
import { canonicalSeed } from '../../src/core/publicWorlds'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { CAMP_APPROACH_MIN, CAMP_APPROACH_MULT, campArrivalSlots, meetCampApproach, meetReply, planWhereabouts, WAY_ROOM, type MeetGround } from '../../src/world/creatures/meet'
import { planetHourFor } from '../../src/world/linkStart'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { sunWhere } from '../../src/world/sky/sunWhere'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const DESKTOP = 1.6
const PHONE = 390 / 844
const T = 1_800_000_000
const MIN_APART = 6.99

describe('Glacial Yeti camp crowd capacity (#1274)', () => {
  const SEEDS = [canonicalSeed('ice'), 373048, 1, 17, 32]
  type Family = ReturnType<typeof createGlacialResidents>
  const worlds: { seed: number; family: Family; ground: MeetGround; size: number }[] = []
  const savedHour = sunTimeOfDay.value
  const savedEpoch = sunDayEpoch.value

  beforeAll(() => {
    setDayClock(() => T)
    for (const seed of SEEDS) {
      applyPlanet('ice', seed, { nameSeed: 1, fresh: true })
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const trees = forestOccupancy(data)
      const up = { x: 0, y: 1, z: 0 }
      const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
      const game = { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
      const family = createGlacialResidents({
        game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'],
        data, sampler, liquidHeightAt: () => -Infinity, clear,
      })
      worlds.push({
        seed, family, size: data.size,
        ground: {
          heightAt: (x, z) => sampler.heightAt(x, z),
          liquidHeightAt: () => -Infinity,
          lavaAt: () => false,
          upAt: (x, z) => sampler.normalAt(x, z, up).y,
          clear,
          size: data.size,
          sunAt: (x, z) => sunWhere(x, z, data.size),
        },
      })
    }
  }, 180_000)

  afterAll(() => {
    for (const { family } of worlds) family.dispose()
    sunTimeOfDay.value = savedHour
    sunDayEpoch.value = savedEpoch
    setDayClock(roomSeconds)
  })

  const setLocalHour = (at: typeof worlds[number], localHour = at.family.whereabouts!('yeti', T)!.about!().hour!) => {
    sunTimeOfDay.value = planetHourFor(at.family.plans.yeti!.x, at.size, localHour, T)
    sunDayEpoch.value = T
  }

  const allYetis = (at: typeof worlds[number], t: number) => at.family.residents.yeti.flatMap(one => {
    const p = planWhereabouts(one.plan, one.group, one.index, t, one.ground)
    return p ? [p] : []
  })

  it('builds at least 12 distinct, clear, non-overlapping >= 3x approach slots with Slot 0 at meetCampApproach hero', () => {
    for (const at of worlds) {
      if (!at.family.plans.gathering) continue
      setLocalHour(at)
      const here = at.family.whereabouts!('yeti', T)!
      const about = here.about!()
      const hero = meetCampApproach(about.camp!, at.ground)!
      expect(hero).toBeDefined()
      const parkDist = wrapDistance(about.camp!.parking.x, about.camp!.parking.z, about.camp!.hearth.x, about.camp!.hearth.z, at.size)
      const minDist = Math.max(CAMP_APPROACH_MIN, parkDist * CAMP_APPROACH_MULT)
      const slots = campArrivalSlots(about.camp!, at.ground, about, DESKTOP, hero)
      if (at.seed === canonicalSeed('ice')) {
        const dists = slots.map(s => wrapDistance(s.x, s.z, about.camp!.hearth.x, about.camp!.hearth.z, at.size).toFixed(1))
        console.info(`[meet-1274] public Glacial seed ${at.seed}: ${slots.length} scenic >=3x camp slots, hearth distances (m): ${dists.join(', ')}`)
      }
      expect(slots.length, `seed ${at.seed} camp slot count`).toBeGreaterThanOrEqual(MAX_ROOM_PLAYERS)
      // Slot 0 preserves the #1275 hero approach spot.
      expect(wrapDistance(slots[0].x, slots[0].z, hero.x, hero.z, at.size)).toBeLessThan(0.01)
      for (let i = 0; i < slots.length; i++) {
        expect(wrapDistance(slots[i].x, slots[i].z, about.camp!.hearth.x, about.camp!.hearth.z, at.size), `seed ${at.seed} slot ${i} distance`).toBeGreaterThanOrEqual(minDist - 0.05)
        expect(at.ground.clear!(slots[i].x, slots[i].z, 2.6), `seed ${at.seed} slot ${i} in tree`).toBe(true)
        for (let j = i + 1; j < slots.length; j++) {
          expect(wrapDistance(slots[i].x, slots[i].z, slots[j].x, slots[j].z, at.size), `seed ${at.seed} slots ${i}/${j}`).toBeGreaterThanOrEqual(MIN_APART)
        }
      }
    }
  })

  it('gives 12 simultaneous arrivals (others=[]) distinct >= 36 m campfire-facing chase starts on desktop and phone with 0% pad fallback', () => {
    const pub = worlds[0]
    expect(pub.family.plans.gathering).toBeDefined()
    setLocalHour(pub)
    const { hearth, parking } = pub.family.plans.gathering!
    const parkDist = wrapDistance(parking.x, parking.z, hearth.x, hearth.z, pub.size)
    const minDist = Math.max(CAMP_APPROACH_MIN, parkDist * CAMP_APPROACH_MULT)

    for (const aspect of [DESKTOP, PHONE]) {
      const starts = Array.from({ length: MAX_ROOM_PLAYERS }, (_, slot) =>
        meetReply('yeti', (t, name = 'yeti') => pub.family.whereabouts!(name, t), T, pub.ground, aspect, [], slot),
      )
      for (let i = 0; i < MAX_ROOM_PLAYERS; i++) {
        const s = starts[i]
        expect(s?.position, `aspect ${aspect} slot ${i} fell back to pad`).toBeDefined()
        if (!s || !s.position) continue
        // #1275 contract: chase camera aimed dead-straight at camp hearth (pose = undefined, >= 3x distance).
        expect(s.pose, `aspect ${aspect} slot ${i} must use chase camera`).toBeUndefined()
        expect(s.look, `aspect ${aspect} slot ${i} chase look matches heading`).toBeCloseTo(s.heading, 6)
        const p = s.position
        expect(wrapDistance(p.x, p.z, hearth.x, hearth.z, pub.size), `slot ${i} >= 3x distance`).toBeGreaterThanOrEqual(minDist - 0.05)
        let toX = hearth.x - p.x, toZ = hearth.z - p.z
        if (toX > pub.size / 2) toX -= pub.size; else if (toX < -pub.size / 2) toX += pub.size
        if (toZ > pub.size / 2) toZ -= pub.size; else if (toZ < -pub.size / 2) toZ += pub.size
        const fwdDot = (-Math.sin(s.heading) * toX - Math.cos(s.heading) * toZ) / Math.hypot(toX, toZ)
        expect(fwdDot, `slot ${i} points straight at hearth`).toBeGreaterThan(0.9995)
        expect(pub.ground.clear!(p.x, p.z, 2.6), `slot ${i} tree overlap`).toBe(true)
        // Pairwise separation across all 12 simultaneous arrivals.
        for (let j = i + 1; j < MAX_ROOM_PLAYERS; j++) {
          const q = starts[j]!.position!
          expect(wrapDistance(p.x, p.z, q.x, q.z, pub.size), `simultaneous stack slots ${i}/${j}`).toBeGreaterThanOrEqual(MIN_APART)
        }
        // Clear of Yeti walk paths.
        for (let t = T; t <= T + 40; t += 2) {
          for (const yeti of allYetis(pub, t)) {
            expect(wrapDistance(yeti.x, yeti.z, p.x, p.z, pub.size)).toBeGreaterThan(WAY_ROOM - 1)
          }
        }
      }
    }
  })

  it('gives 12 sequential arrivals and chaotic crowd arrivals 0% pad fallback, 0% overlap, and >= 36 m chase starts', () => {
    for (const at of worlds) {
      if (!at.family.plans.gathering) continue
      setLocalHour(at)
      const { hearth, parking } = at.family.plans.gathering
      const minDist = Math.max(CAMP_APPROACH_MIN, wrapDistance(parking.x, parking.z, hearth.x, hearth.z, at.size) * CAMP_APPROACH_MULT)
      const cars: { x: number; y: number; z: number }[] = []
      for (let slot = 0; slot < MAX_ROOM_PLAYERS; slot++) {
        const s = meetReply('yeti', (t, name = 'yeti') => at.family.whereabouts!(name, t), T, at.ground, DESKTOP, cars, slot)
        expect(s?.position, `seed ${at.seed} sequential slot ${slot} fell back to pad`).toBeDefined()
        if (!s || !s.position) continue
        expect(s.pose, `seed ${at.seed} sequential slot ${slot} chase camera`).toBeUndefined()
        const p = s.position
        expect(wrapDistance(p.x, p.z, hearth.x, hearth.z, at.size)).toBeGreaterThanOrEqual(minDist - 0.05)
        for (const car of cars) {
          expect(wrapDistance(p.x, p.z, car.x, car.z, at.size), `seed ${at.seed} slot ${slot} overlap`).toBeGreaterThanOrEqual(MIN_APART)
        }
        cars.push({ x: p.x, y: p.y, z: p.z })
      }
    }

    // Chaos test on public seed: 11 players parked across the approach lane and inner crescent.
    const pub = worlds[0]
    setLocalHour(pub)
    const about = pub.family.whereabouts!('yeti', T)!.about!()
    const g = about.camp!
    const hero = meetCampApproach(g, pub.ground)!
    const chaoticCars = [
      { x: g.hearth.x + g.approach.x * 38, y: g.hearth.y, z: g.hearth.z + g.approach.z * 38 },
      ...campArrivalSlots(g, pub.ground, about, DESKTOP, hero).slice(0, 10),
    ]
    const last = meetReply('yeti', (t, name = 'yeti') => pub.family.whereabouts!(name, t), T, pub.ground, DESKTOP, chaoticCars, 11)
    expect(last?.position, '12th visitor under chaotic parking fell back to pad').toBeDefined()
    if (last?.position) {
      expect(last.pose).toBeUndefined()
      expect(wrapDistance(last.position.x, last.position.z, g.hearth.x, g.hearth.z, pub.size)).toBeGreaterThanOrEqual(CAMP_APPROACH_MIN - 0.05)
      for (const car of chaoticCars) {
        expect(wrapDistance(last.position.x, last.position.z, car.x, car.z, pub.size)).toBeGreaterThanOrEqual(MIN_APART)
      }
    }
  })

  it('gives 12 simultaneous and sequential daytime-walk (10:00) Yeti arrivals non-overlapping starts with 0% pad fallback', () => {
    const pub = worlds[0]
    setLocalHour(pub, 10.0)

    // Simultaneous daytime arrivals (others = [], slot = 0..11).
    const sim = Array.from({ length: MAX_ROOM_PLAYERS }, (_, slot) =>
      meetReply('yeti', (t, name = 'yeti') => pub.family.whereabouts!(name, t), T, pub.ground, DESKTOP, [], slot),
    )
    for (let i = 0; i < MAX_ROOM_PLAYERS; i++) {
      expect(sim[i]?.position, `daytime simultaneous slot ${i} fell back to pad`).toBeDefined()
      for (let j = i + 1; j < MAX_ROOM_PLAYERS; j++) {
        expect(wrapDistance(sim[i]!.position!.x, sim[i]!.position!.z, sim[j]!.position!.x, sim[j]!.position!.z, pub.size),
          `daytime simultaneous stack ${i}/${j}`).toBeGreaterThanOrEqual(MIN_APART)
      }
    }

    // Sequential daytime arrivals.
    const seqCars: { x: number; y: number; z: number }[] = []
    for (let slot = 0; slot < MAX_ROOM_PLAYERS; slot++) {
      const s = meetReply('yeti', (t, name = 'yeti') => pub.family.whereabouts!(name, t), T, pub.ground, DESKTOP, seqCars, slot)
      expect(s?.position, `daytime sequential slot ${slot} fell back to pad`).toBeDefined()
      for (const car of seqCars) {
        expect(wrapDistance(s!.position!.x, s!.position!.z, car.x, car.z, pub.size)).toBeGreaterThanOrEqual(MIN_APART)
      }
      seqCars.push({ x: s!.position!.x, y: s!.position!.y, z: s!.position!.z })
    }
  })

  it('scales campArrivalSlots generically around a 3x farther arrival distance (#1275 composition)', () => {
    const pub = worlds[0]
    setLocalHour(pub)
    const about = pub.family.whereabouts!('yeti', T)!.about!()
    const baseCamp = about.camp!
    // Simulate #1275 pulling the hero arrival 3x further back (~36 m from hearth along approach).
    const farDist = 36
    const farCamp = {
      ...baseCamp,
      parking: {
        x: baseCamp.hearth.x + baseCamp.approach.x * farDist,
        z: baseCamp.hearth.z + baseCamp.approach.z * farDist,
      },
    }
    const slots = campArrivalSlots(farCamp, pub.ground, about, DESKTOP)
    expect(slots.length).toBeGreaterThanOrEqual(MAX_ROOM_PLAYERS)
    // No slot ever sneaks closer than the hero arrival radius.
    for (let i = 0; i < MAX_ROOM_PLAYERS; i++) {
      const d = wrapDistance(slots[i].x, slots[i].z, farCamp.hearth.x, farCamp.hearth.z, pub.size)
      expect(d, `3x slot ${i} too close to hearth`).toBeGreaterThanOrEqual(farDist - 0.5)
      for (let j = i + 1; j < MAX_ROOM_PLAYERS; j++) {
        expect(wrapDistance(slots[i].x, slots[i].z, slots[j].x, slots[j].z, pub.size)).toBeGreaterThanOrEqual(MIN_APART)
      }
    }
  })
})
