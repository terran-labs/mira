import { expect, it } from 'vitest'
import { Scene } from 'three/webgpu'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { MAX_WORLD_VEHICLES, worldLavaAltitude } from '../../shared/params'
import { EntryWorld } from '../../src/core/entryWorld'
import { CHASE_STAND } from '../../src/core/chaseStand'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { standsLevel, laneDrives } from '../../src/world/architecture/siteFootprint'
import { PLANETS, planetById, lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { curveParam } from '../../src/world/curveParam'
import { SKY_PRESETS } from '../../src/world/sky/presets'
import { DEFAULT_LATITUDE, solarCoordinates, SUMMER_DECLINATION, sunDirection } from '../../src/world/sky/skyMath'
import { arrivalEyeHeight, readArrivalView, riftPortraitYaw } from '../../src/world/terrain/arrivalView'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { MaterializationPad } from '../../src/world/terrain/MaterializationPad'
import { PAD_DECK_RADIUS } from '../../src/world/terrain/roadConstants'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { riftLanding, riftSlotsOverlap, surveyRift } from '../../src/world/terrain/riftLanding'
import { plantMarsButtes } from '../../src/world/terrain/marsButtes'
import { finishRift, planTraffic } from '../../src/world/riftTraffic/plan'
import { townCircuit } from '../../src/world/riftTraffic/tour'
import { separated, townAxis } from '../../src/world/riftTraffic/tracks'
import { townRoutes } from '../../src/world/architecture/riftColony/roads'
import { currentTerrainSettings, hasMarsOceans } from '../../src/world/terrain/settings'
import { arrivalPlacesOf, baseParts, flatDistXZ, HUMAN_CLEAR_RADIUS, materializationPointOf, resolveMaterializationSpot, type MaterializationOccupant } from '../../src/world/terrain/spawn'

it('keeps the twelfth place when engines round a seven metre gap in opposite directions', () => {
  // Two readings of adjacent places across the seam on seed 373048.
  for (const z of [755.5982352369831, 755.598235236983]) {
    const dx = 1014.435934204864 - 1013.5222508593238
    const dz = z - 748.6581212073663
    expect(riftSlotsOverlap(dx, dz)).toBe(false)
    expect(riftSlotsOverlap(dx * 2 / 3, dz * 2 / 3)).toBe(true)
  }
})

it('uses the canyon landing only for Rift, keeping the Badlands landing intact', () => {
  for (const planet of [...lobbyOrbitPlanets(), planetById('badlands')!]) {
    expect(hasMarsOceans(settingsForRecipe(planet)), planet.id).toBe(planet.id === 'ares')
  }
})

it('includes fresh public and named rooms and keeps the destinations of invites, saves and world codes', () => {
  const fresh = (link: string, room = '', saved = false, enteringSavedWorld = false) => new EntryWorld({
    query: new URLSearchParams(link), saved, freshAlpineSelection: false, previews: new PublicPreviews(),
    shell: { room, enteringSavedWorld },
  }).freshLanding()
  expect(fresh('')).toBe(true)
  expect(fresh('', 'crew')).toBe(true)
  expect(fresh('planet=ares&seed=5')).toBe(true)
  for (const invite of ['planet=ares', 'room=crew', 'world=ares.5', 'forge=1']) expect(fresh(invite)).toBe(false)
  expect(fresh('', '', true)).toBe(false)
  expect(fresh('', '', false, true)).toBe(false)
})

// Trace the curved skyline independently of the planner, from the chase eye.
function chaseCrest(sampler: HeightSampler, x: number, z: number, heading: number) {
  const { data } = sampler
  const h = (u: number, v: number) => sampler.heightAt(u, v)
  const radius = data.size / (2 * Math.sqrt(Math.PI) * curveParam.value)
  const eye = radius + h(x, z) + CHASE_STAND.up
  const cx = x + CHASE_STAND.behind * Math.sin(heading), cz = z + CHASE_STAND.behind * Math.cos(heading)
  return (degrees: number) => {
    const a = heading + degrees * Math.PI / 180
    let peak = -Infinity
    for (let d = 10; d <= 400; d++) {
      const r = radius + h(cx - d * Math.sin(a), cz - d * Math.cos(a))
      peak = Math.max(peak, Math.atan2(r * Math.cos(d / radius) - eye, r * Math.sin(d / radius)))
    }
    return peak * 180 / Math.PI
  }
}

it('frames a wall beside the buggy on the original Rift pad without closing the lane (#1725)', () => {
  // The pre-survey pad is still used to lay out the ground before canyon planning.
  const data = generateTerrain(522585, settingsForRecipe(planetById('ares')!))
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const { x, z, heading } = materializationPointOf(sampler)
  expect(laneDrives((u, v) => sampler.heightAt(u, v), { x, z }, Math.sin(heading), Math.cos(heading), 45)).toBe(true)
  const crest = chaseCrest(sampler, x, z, heading)
  expect(crest(0)).toBeLessThan(8)
  expect([-1, 1].some(sign => [7, 9, 11, 13, 15].filter(a => crest(sign * a) > 8).length >= 3)).toBe(true)
})

it.each([42, 43, 46, 522585, 73073])('frames a canyon or mesa without turning the Rift driver on %i (#1725)', seed => {
  const planet = planetById('ares')!
  const data = generateTerrain(seed, settingsForRecipe(planet))
  sealSeam(data)
  applyRealHoleOpenings(data)
  finishRift(data, Number(planet.values['world.lavaAltitude']))
  const sampler = new HeightSampler(data)
  const { x, z, heading } = data.riftStart!
  const yaw = riftPortraitYaw(sampler, x, z) ?? heading
  expect(data.riftStart!.heading).toBe(heading)
  expect(laneDrives((u, v) => sampler.heightAt(u, v), { x, z }, Math.sin(heading), Math.cos(heading), 45)).toBe(true)
  const crest = chaseCrest(sampler, x, z, yaw)
  expect(crest(0)).toBeLessThan(12)
  // The original survey missed the low but distinct mesa on 46.
  const face = [-1, 1].some(sign => [7, 9, 11, 13, 15].filter(a => crest(sign * a) > 8).length >= 3)
  const mesa = [-1, 1].some(sign => crest(sign * 8) > 5 && crest(sign * 8) - crest(sign * 15) > 5)
  expect(face || mesa).toBe(true)
  if (data.riftTraffic?.beacon) expect(yaw).toBe(heading)
})

it.each([5, 609368, 26])('shares the canyon or its fallback with a full room and connects Spoketown to the port on %i', seed => {
  const planet = planetById('ares')!
  const data = generateTerrain(seed, settingsForRecipe(planet))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  const sea = Number(planet.values['world.lavaAltitude'])
  const saved = { ...data, built: [{ x: 0, z: 0, x2: 5, z2: 5, r: 10 }] }
  const before = data.heights.slice()
  finishRift(saved, sea)
  expect(saved.heights.every((y, i) => y === before[i])).toBe(true)
  expect(saved.riftStart).toBeUndefined()
  expect(saved.riftTraffic).toBeUndefined()
  finishRift(data, sea)
  expect(data.spaceBases).toEqual([])
  const { x, z, heading } = data.riftStart!
  expect(materializationPointOf(sampler)).toMatchObject({ x, z, heading })
  expect(arrivalPlacesOf(sampler)).toHaveLength(MAX_WORLD_VEHICLES)
  expect(laneDrives((u, v) => sampler.heightAt(u, v), { x, z }, Math.sin(heading), Math.cos(heading), 45)).toBe(true)
  expect(data.riftTraffic?.town).toBeDefined()
  expect(data.riftTraffic?.port).toBeDefined()
  expect(data.riftTraffic?.points.length).toBeGreaterThan(0)
})

it('finds a level, unobstructed way into the cut without moving the shared pad or the base', () => {
  const planet = planetById('ares')!
  const data = generateTerrain(5, settingsForRecipe(planet))
  sealSeam(data)
  const sampler = new HeightSampler(data)
  const pad = { ...materializationPointOf(sampler) }, bases = structuredClone(data.spaceBases)
  const floor = (x: number, z: number) => sampler.heightAt(x, z)
  const sea = Number(planet.values['world.lavaAltitude'])
  const start = riftLanding(data, sea)!
  expect(start).toBeDefined()
  expect(laneDrives(floor, start, Math.sin(start.heading), Math.cos(start.heading), 45)).toBe(true)
  const buttes = plantMarsButtes(data, sampler)
  const occupants: MaterializationOccupant[] = []
  const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => flatDistXZ(a.x, a.z, b.x, b.z, data.size)
  for (let slot = 0; slot < MAX_WORLD_VEHICLES; slot++) {
    const p = resolveMaterializationSpot({
      pad: start, places: start.beside, occupants, slot, wrapSize: data.size, allowStackAboveBots: false,
      probe: (x, z) => ({ surfaceY: floor(x, z), baseY: floor(x, z) + 1 }),
    })!
    expect(p).toBeDefined()
    expect(p.stacked).toBe(false)
    expect(standsLevel(floor, p, floor(p.x, p.z))).toBe(true)
    for (const b of buttes) expect(dist(p, b)).toBeGreaterThan(b.radius + 6)
    for (const other of occupants) expect(dist(p, other)).toBeGreaterThanOrEqual(HUMAN_CLEAR_RADIUS - 0.01)
    occupants.push({ ...p, human: true })
  }
  expect(materializationPointOf(sampler)).toEqual(pad)
  expect(data.spaceBases).toEqual(bases)
  expect(riftLanding({ ...data, shaped: true }, sea)).toBeUndefined()
})

const landingSeeds = [
  4, 102488, 373048, 7, 1, 2, 3, 5, 6, 8, 9, 10, 42, 45190, 76403, 269215, 558900, 690291, 813701, 997403,
  893151, 526290, 944053, 856324, 28, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25,
]

it('lands on bare sand in Rift and keeps terrain below the deck elsewhere (#1774)', () => {
  const scene = new Scene()
  // Reuse the pad as a player does when switching planets.
  for (const seed of LONG_SWEEPS ? landingSeeds : [102488]) {
    const recipe = planetById('ares')!
    const sea = Number(recipe.values['world.lavaAltitude'])
    const rift = generateTerrain(seed, settingsForRecipe(recipe))
    sealSeam(rift)
    applyRealHoleOpenings(rift)
    finishRift(rift, sea)
    expect(rift.riftStart, String(seed)).toBeDefined()
    const sampler = new HeightSampler(rift)
    const pad = new MaterializationPad(scene, sampler)
    const checkSand = () => {
      expect(scene.getObjectByName('materialization-pad-deck')).toBeUndefined()
      // The glow checks the live sea. Dry canyon floors can lie below zero.
      const previous = worldLavaAltitude.value
      try {
        worldLavaAltitude.value = sea
        snapSeaLevel()
        pad.setArrivalGlow(1)
      } finally {
        worldLavaAltitude.value = previous
        snapSeaLevel()
      }
      const motes = scene.getObjectByName('materialization-pad-motes')!
      expect(motes.visible).toBe(true)
      expect(motes.parent!.position.y).toBe(sampler.heightAt(rift.riftStart!.x, rift.riftStart!.z))
      expect([...pad.precompileMeshes()]).toEqual([motes])
    }
    checkSand()
    for (const planet of PLANETS) {
      if (planet.id === 'ares') continue
      sampler.data = generateTerrain(seed, settingsForRecipe(planet))
      sealSeam(sampler.data)
      pad.rebuild()
      const deck = scene.getObjectByName('materialization-pad-deck')!
      const { x, y, z } = deck.parent!.position
      let highest = y
      for (let r = PAD_DECK_RADIUS; r > 0; r -= 0.5) {
        for (let i = 0; i < 48; i++) {
          const a = i * Math.PI / 24
          highest = Math.max(highest, sampler.heightAt(x + r * Math.cos(a), z + r * Math.sin(a)))
        }
      }
      expect.soft(highest, planet.id + ' ' + seed).toBeLessThanOrEqual(y)
    }
    sampler.data = rift
    pad.rebuild()
    checkSand()
    pad.dispose()
  }
}, 600_000)

// Each world needs a complete arrival for a room. A partial set of places would send
// later players to the old base while their friends were already in the canyon.
it.runIf(LONG_SWEEPS)(sweepName(true, 'finds at least 30 canyons in 40 worlds and keeps the old pad everywhere else'), () => {
  const seeds = landingSeeds
  const fallback: number[] = []
  const rad = Math.PI / 180
  for (const seed of seeds) {
    applyPlanet('ares', seed, { fresh: true, nameSeed: canonicalNameSeed('ares'), resetWorld: true })
    snapSeaLevel()
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    applyRealHoleOpenings(data)
    const s = new HeightSampler(data), sea = worldLavaAltitude.value
    const original = { ...materializationPointOf(s) }
    const survey = surveyRift(data, sea)
    const p = survey?.start
    const label = 'Rift ' + seed
    expect({ ...materializationPointOf(s) }, label).toEqual(original)
    const h = (x: number, z: number) => s.heightAt(x, z)
    function checkRoads() {
      const parked = p ? [p, ...p.beside] : [original]
      const seatHeights = parked.map(q => h(q.x, q.z))
      if (p) data.riftStart = p
      const route = planTraffic(data, sea, survey?.allows)
      expect(route, label).toBeDefined()
      if (p) expect(laneDrives(h, p, Math.sin(p.heading), Math.cos(p.heading), 45), label).toBe(true)
      expect(parked.map(q => h(q.x, q.z)), label).toEqual(seatHeights)
      const streets = townRoutes(route!.town, s, townAxis(route!.town) === undefined ? 96 : 152)
      // Check the full circuit including both town turns.
      const course = townCircuit(route!, streets, data.size)
      expect(separated(course.points, data.size), label).toBe(true)
      for (const [pad, radius] of [[route!.port, 76], [route!.townPad, 10]] as const) {
        for (let angle = 0; angle < 360; angle += 5) {
          expect(h(pad.x + radius * Math.sin(angle * rad), pad.z + radius * Math.cos(angle * rad)), label).toBeCloseTo(pad.y, 5)
        }
      }
    }
    if (!p) { fallback.push(seed); checkRoads(); continue }

    const sites = plantMarsButtes(data, s)
    const parked = [p, ...p.beside]
    expect(parked.length, label).toBe(MAX_WORLD_VEHICLES)
    for (const [i, q] of parked.entries()) {
      const y = h(q.x, q.z)
      expect(y > sea && standsLevel(h, q, y), label).toBe(true)
      expect(sites.every(b => flatDistXZ(q.x, q.z, b.x, b.z, data.size) > b.radius + 6), label).toBe(true)
      expect(parked.slice(0, i).every(b => flatDistXZ(q.x, q.z, b.x, b.z, data.size) >= HUMAN_CLEAR_RADIUS - 0.01), label).toBe(true)
    }

    const dx = -Math.sin(p.axis), dz = -Math.cos(p.axis)
    const turn = (p.heading - p.axis) / rad
    expect(Math.abs(turn), label).toBeLessThanOrEqual(12 + 1e-9)
    if (turn) expect(laneDrives(h, p, Math.sin(p.heading), Math.cos(p.heading), 80), label).toBe(true)
    const ground = (along: number, across: number) => h(p.x + dx * along - dz * across, p.z + dz * along + dx * across)
    const paired = (along: number) => [-1, 1].every(sign => {
      const top = ground(along, 0) + 30
      for (let d = 30; d <= 90; d += 4) if (ground(along, sign * d) >= top) return true
      return false
    })
    const length = (sign: number) => {
      let d = 0
      while (d < 200 && paired(sign * (d + 4))) d += 4
      return d
    }
    const ahead = length(1)
    expect(paired(0) && ahead >= 40 && ahead + length(-1) >= 80, label).toBe(true)
    expect(laneDrives(h, p, -dx, -dz, 45), label).toBe(true)
    expect([-1, 1].some(sign => {
      let clear = 0
      for (let d = 32; d <= 200; d += 4) {
        clear = paired(sign * d) ? 0 : clear + 4
        if (clear >= 16 && laneDrives(h, p, -dx * sign, -dz * sign, d)) return true
      }
      return false
    }), label).toBe(true)

    // Measure the curved skyline independently, at finer intervals than the search.
    const radius = data.size / (2 * Math.sqrt(Math.PI) * curveParam.value)
    const eye = radius + ground(0, 0) + arrivalEyeHeight.value
    const sky = (angle: number, reach: number) => {
      const u = Math.cos((angle - turn) * rad), v = Math.sin((angle - turn) * rad)
      let peak = -90
      for (let d = 1; d <= reach; d++) {
        const r = radius + ground(d * u, d * v)
        peak = Math.max(peak, Math.atan2(r * Math.cos(d / radius) - eye, r * Math.sin(d / radius)) / rad)
      }
      return peak
    }
    for (const sign of [-1, 1]) {
      expect(laneDrives(h, p, sign * dz, -sign * dx, 30), label).toBe(true)
      expect([40, 45, 50].some(a => sky(sign * a, 140) >= 20), label).toBe(true)
    }
    if (turn) {
      // Reproject the chosen heading independently. Steering the wrong way
      // can leave the wall behind the driver even with a perfectly safe lane.
      const width = (offset: number) => Math.max(...[-1, 1].map(sign => {
        let count = 0
        for (let a = 5.25; a < 15; a += 0.5) if (sky(offset + sign * a, 250) >= 12) count++
        return count
      }))
      expect(width(0), label).toBeGreaterThanOrEqual(width(turn) - 1)
    }
    let peak = -90
    for (let angle = -5; angle <= 5; angle += 0.5) peak = Math.max(peak, sky(angle, 250))
    expect(peak, label).toBeLessThan(12)
    expect(readArrivalView(s, p.x, p.z, p.heading, data.spaceBases?.length ? baseParts(s) : [], sea, 5).kept, label).toBe(true)
    expect(flatDistXZ(p.x, p.z, p.beside[0].x, p.beside[0].z, data.size), label).toBeGreaterThanOrEqual(8.07)
    const local = { longitude: 0, latitude: 0 }
    solarCoordinates(p.x, p.z, data.size, 1, DEFAULT_LATITUDE, local)
    const hour = SKY_PRESETS['Mars blue']['sun.timeOfDay'] + local.longitude * 12 / Math.PI
    const [x, y, z] = sunDirection(hour, local.latitude / rad, 0, undefined, SUMMER_DECLINATION)
    if (y > 0 && y < 0.45) expect((-Math.sin(p.heading) * x - Math.cos(p.heading) * z) / Math.hypot(x, z), label).toBeLessThanOrEqual(0.94)

    // Reuse the finished height field for the road pass. A pad that
    // shares a grid cell with the road can cut off the road to town.
    checkRoads()
  }
  expect(seeds.length - fallback.length, 'Original pad on ' + fallback.join(', ')).toBeGreaterThanOrEqual(30)
}, 180_000)
