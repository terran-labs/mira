import { describe, expect, it } from 'vitest'
import { songStage } from '../../src/audio/song/stage'
import { yetiSongCircle } from '../../src/audio/song/yetiCircle'
import { createSingingPose } from '../../src/world/yetiCamp/life/singing'
import { surveyResidents, yetiHome, type ResidentHome } from '../../src/world/creatures/glacialFauna/habitat'
import { atFire, cueFor, gatheringAt, gatheringWeight, newYetiCue, type YetiContext } from '../../src/world/creatures/glacialFauna/yetiLife'
import { yetiGroup, YETI_HOME_RADIUS } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { legOn, type CreatureWorld } from '../../src/world/creatures/plan'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { DEFAULT_ROCK_RECIPES } from '../../src/world/terrain/MarsRocks'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { plantShoreBoulders } from '../../src/world/terrain/shoreBoulderLayout'

const seed = 526290
const flat: CreatureWorld = { seed, water: 0, ground: () => 10, clear: () => true }
const dry = { size: 2048, lava: { lake: null, pools: [], rivers: [] } }
const spec = yetiGroup({ x: 0, z: 0 }, 1)
const home: ResidentHome = {
  x: 0, z: 0, kind: 'open', spec,
  group: {
    id: spec.id, stops: [{ x: 0, z: 0, activity: 'rest' }], cycle: 60, phase: 0,
    members: spec.members.map(m => ({ spec: m, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed })),
  },
}

describe('Glacial camp (#1087)', () => {
  it('leaves the fire, every seat and the view from behind a parked vehicle on open land', () => {
    const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
    const sampler = new HeightSampler(data)
    // Glacial has no Alpine cliff batches, so drawnOver adds no exclusions to ctx.bare here.
    // Same recipe choice and obstacle radii as MarsRocks.rebuild and ProceduralTerrain.refreshFauna.
    const forest = forestOccupancy(data), rocks = new SceneryOccupancy(data.size)
    const scattered = DEFAULT_ROCK_RECIPES.find(recipe => recipe.matches(data))?.plant(data, sampler) ?? []
    const shore = plantShoreBoulders(data, sampler, scattered)
    let solids = 0
    for (const group of [scattered, shore]) for (const rock of group) if (rock.solid) {
      rocks.register({ x: rock.x, z: rock.z, radius: rock.radius + (group === shore ? .3 : .45), clearance: 0, category: 'rock' })
      solids++
    }
    const survey = surveyResidents(data, sampler, (x, z, r) => !forest.overlaps(x, z, r) && !rocks.overlaps(x, z, r))
    const family = yetiHome(data, sampler, survey, (x, z) => yetiGroup({ x, z }, 1))!
    expect(family).toBeDefined()
    const world = survey.worldAt(false)
    const site = gatheringAt(seed, family, world, data)!
    expect(site, 'the Glacial family has a safe camp').toBeDefined()
    expect(gatheringAt(seed, family, world, data)).toEqual(site)
    const { hearth, approach, seats } = site
    expect(survey.apart(hearth.x, hearth.z, family.x, family.z)).toBeLessThanOrEqual(YETI_HOME_RADIUS)
    expect(Math.hypot(approach.x, approach.z)).toBeCloseTo(1)
    expect(seats).toHaveLength(family.group.members.length)
    function checkLand(x: number, z: number) {
      expect(survey.free(x, z, 5)).toBe(true)
      expect(world.ground(x, z)).toBeGreaterThan(lavaSurfaceAt(data.lava, x, z, world.water))
      for (const pad of data.layout.spawns) expect(survey.apart(x, z, pad.x, pad.z)).toBeGreaterThanOrEqual(40)
    }
    for (const [i, seat] of seats.entries()) {
      checkLand(seat.x, seat.z)
      expect(atFire(site, i, seat.x, seat.z)).toBe(true)
      expect(atFire(site, i, hearth.x, hearth.z)).toBe(false)
      expect(seat.y).toBe(world.ground(seat.x, seat.z))
      const r = Math.hypot(hearth.x - seat.x, hearth.z - seat.z)
      expect((hearth.x - seat.x) * seat.hx + (hearth.z - seat.z) * seat.hz).toBeCloseTo(r)
      for (let j = 0; j < i; j++) {
        const radius = (index: number) => {
          const m = family.group.members[index].spec
          return m.species.radius * m.scale
        }
        expect(Math.hypot(seat.x - seats[j].x, seat.z - seats[j].z)).toBeGreaterThan(radius(i) + radius(j))
      }
    }
    const point = (d: number) => ({ x: hearth.x + d * approach.x, z: hearth.z + d * approach.z })
    const { parking } = site
    const dx = parking.x - hearth.x, dz = parking.z - hearth.z
    const along = dx * approach.x + dz * approach.z
    expect(dx * approach.z - dz * approach.x).toBeCloseTo(0)
    expect(along).toBeGreaterThanOrEqual(8 - 1e-8)
    expect(along).toBeLessThanOrEqual(12 + 1e-8)
    const camera = point(along + 10)
    for (let d = 0; d < along + 10; d++) checkLand(point(d).x, point(d).z)
    checkLand(camera.x, camera.z)
    expect(survey.free(parking.x, parking.z, 3.3 + 5)).toBe(true)
    for (const member of family.group.members) {
      const radius = member.spec.species.radius * member.spec.scale
      for (const { path } of member.legs) {
        const points = Array.from(path.x, (x, i) => ({ x, z: path.z[i] }))
        expect(distanceToPolyline(points, false, parking.x, parking.z)).toBeGreaterThanOrEqual(3.3 + radius)
        expect(distanceToPolyline(points, false, hearth.x, hearth.z)).toBeGreaterThanOrEqual(1.6 + radius)
      }
    }
    const heading = Math.atan2(approach.x, approach.z)
    const degrees = (360 - heading * 180 / Math.PI) % 360
    const link = `?planet=ice&seed=${seed}&start=${parking.x.toFixed(2)},${parking.z.toFixed(2)},${degrees.toFixed(2)}&time=19`
    console.info('Glacial camp', { seed, solids, hearth, parking, heading, degrees, camera, link })
  }, 120_000)

  it('sizes each seat for its walker from the smallest child to the largest adult', () => {
    const { seats } = gatheringAt(seed, home, flat, dry)!
    const sizes = seats.map(s => s.size)
    expect(Math.min(...sizes)).toBe(0)
    expect(Math.max(...sizes)).toBe(1)
    for (const [i, a] of home.group.members.entries()) for (const [j, b] of home.group.members.entries()) {
      expect(Math.sign(sizes[i] - sizes[j])).toBe(Math.sign(a.spec.scale - b.spec.scale))
    }
  })

  it('refuses flooded ground, steep diagonals and unverified clearance', () => {
    expect(gatheringAt(seed, undefined, flat, dry)).toBeUndefined()
    expect(gatheringAt(seed, home, { ...flat, clear: undefined }, dry)).toBeUndefined()
    expect(gatheringAt(seed, home, { ...flat, ground: () => 0 }, dry)).toBeUndefined()
    expect(gatheringAt(seed, home, { ...flat, ground: (x, z) => 30 + .1 * (x + z) }, dry)).toBeUndefined()
    const pool = { x: 0, z: 0, surface: 11, radius: YETI_HOME_RADIUS }
    expect(gatheringAt(seed, home, flat, { ...dry, lava: { ...dry.lava, pools: [pool] } })).toBeUndefined()
  })

  it('reserves the whole buggy beside a standing adult and between two footfalls', () => {
    const first = gatheringAt(seed, home, flat, dry)!
    const { parking, approach: a } = first
    const adult = home.group.members[1]
    const radius = adult.spec.scale * adult.spec.species.radius
    // Centre clears the car by half a body radius, so the flank still clips it.
    const x = parking.x + (3.3 + radius / 2) * a.x, z = parking.z + (3.3 + radius / 2) * a.z
    const path = {
      n: 2, ds: 10, length: 10, u: new Float64Array(2),
      x: Float64Array.of(x - 5 * a.z, x + 5 * a.z), z: Float64Array.of(z + 5 * a.x, z - 5 * a.x),
      hx: Float64Array.of(a.z, a.z), hz: Float64Array.of(-a.x, -a.x),
    }
    const leg = legOn(path, adult.spec.species.walk, adult.spec.scale, 1, 0)
    for (const legs of [[], [leg]]) {
      const members = home.group.members.map(m => m === adult ? { ...m, x, z, legs } : m)
      const next = gatheringAt(seed, { ...home, group: { ...home.group, members } }, flat, dry)!
      expect(next).toBeDefined()
      const p = next.parking
      const distance = legs.length ? distanceToPolyline([{ x: path.x[0], z: path.z[0] }, { x: path.x[1], z: path.z[1] }], false, p.x, p.z)
        : Math.hypot(x - p.x, z - p.z)
      expect(distance).toBeGreaterThan(3.3 + radius)
    }
  })

  it('chooses a different camera line when a boulder blocks the first one', () => {
    const first = gatheringAt(seed, home, flat, dry)!
    const rocks = new SceneryOccupancy(dry.size)
    rocks.register({ x: first.parking.x + 10 * first.approach.x, z: first.parking.z + 10 * first.approach.z,
      radius: 1, clearance: 0, category: 'rock' })
    const clear = (x: number, z: number, r: number) => !rocks.overlaps(x, z, r)
    const next = gatheringAt(seed, home, { ...flat, clear }, dry)!
    expect(next).toBeDefined()
    expect(clear(next.parking.x + 10 * next.approach.x, next.parking.z + 10 * next.approach.z, 5)).toBe(true)
  })
})

describe('Signs at the fire', () => {
  const gathering = gatheringAt(seed, home, flat, dry)!
  const context: YetiContext = { gathering, hour: 21, settled: 1 }
  const exchange = (t: number) => ({ ...context, speech: {
    speaker: t < 2 ? 0 : 3, voiceOpen: .7, meaning: 'visitor', untilCall: -t, replyDelay: 2,
  } })

  it('holds on the room clock and releases the whole pose on a trip or when tending the baby', () => {
    const out = newYetiCue(), empty = newYetiCue()
    const expected = cueFor(0, 33, newYetiCue(), exchange(.6))
    expect(expected.voiceOpen).toBeGreaterThan(0)
    for (const override of [{ gathering: undefined }, { carrying: true }, { visiting: true },
      { steppingAside: true }, { settled: 0 }, { hour: 12 }]) {
      expect(cueFor(0, 33, out, exchange(.6))).toEqual(expected)
      expect(cueFor(0, 33, out, { ...exchange(.6), ...override })).toEqual(empty)
    }
    expect(gatheringWeight(0)).toBe(gatheringWeight(24))
    expect(gatheringWeight(18)).toBeGreaterThan(gatheringWeight(12))
    expect(gatheringWeight(18)).toBeLessThan(gatheringWeight(21))
  })

  it('matches the singing seats without sound and keeps a lone hum closed', () => {
    const { seed, seats } = gathering
    const walkers = seats.map(({ x, z }) => ({ pose: { x, z, moving: false } }))
    const faces = createSingingPose(gathering)
    const previous = songStage.circles
    const circle = yetiSongCircle(gathering, seed, true, walkers)
    const face = (index: number) => {
      const cue = newYetiCue()
      cue.sit = 1
      faces.apply(index, cue)
      return cue
    }
    songStage.setCircles([circle])
    try {
      let alone = -1, time = 0, chorus = false
      for (let t = 0; t < 120 && (alone < 0 || !chorus); t += .1) {
        faces.sample(t, walkers, true)
        let open = 0, last = -1
        for (let i = 0; i < walkers.length; i++) {
          const voice = songStage.voiceAt(seed, i, t)
          const jaw = face(i).voiceOpen
          expect(jaw).toBeCloseTo(voice.singing * voice.open)
          if (jaw > 0) { open++; last = i }
        }
        if (open === 1) { alone = last; time = t }
        if (open === walkers.length) chorus = true
      }
      expect(chorus).toBe(true)
      expect(alone).toBeGreaterThanOrEqual(0)
      // Rewind to the solo. Walkers who stand up leave the song immediately.
      walkers.forEach((w, i) => { w.pose.moving = i !== alone })
      faces.sample(time, walkers, true)
      expect(face(alone).voiceOpen).toBe(0)
      expect(face(alone).lean).not.toBe(0)
      expect(face((alone + 1) % walkers.length).lean).toBe(0)
      faces.sample(time, walkers, false)
      expect(face(alone).lean).toBe(0)
    } finally { songStage.setCircles(previous) }
  })

  it('keeps both hands warming when a verse leaves too little time to teach or greet', () => {
    for (const [member, t] of [[0, .6], [3, 2.6]]) {
      const silent = { ...exchange(t).speech, speaker: -1, voiceOpen: 0 }
      const warming = cueFor(member, t, newYetiCue(), { ...context, speech: { ...silent, meaning: 'fire' } })
      for (const meaning of ['visitor', 'welcome']) {
        const speech = { ...silent, skipped: true, meaning }
        expect(cueFor(member, t, newYetiCue(), { ...context, speech })).toEqual(warming)
      }
    }
  })

  it('lets only the speaker open their mouth while the elder and child draw the same one-handed sign', () => {
    for (const member of [0, 3]) for (const spoken of [true, false]) {
      // Follow a complete exchange or a silent lesson. The palm turns edge on
      // between strokes. Read the sign from the guest's side, right and up.
      const strokes: { x: number; y: number }[][] = []
      let drawing = false
      for (let tick = 0; tick < (spoken ? 5 : 27) * 100; tick++) {
        const t = tick / 100 - (spoken ? .25 : gathering.phase)
        const state = spoken ? exchange(t) : context
        const { right, left, voiceOpen } = cueFor(member, t, newYetiCue(), state)
        if (right.weight < 1 || right.palm.x < .95) {
          drawing = false
          continue
        }
        if (!drawing) strokes.push([])
        drawing = true
        expect(left.y).toBeLessThan(0)
        expect(voiceOpen > 0).toBe(spoken)
        expect(cueFor(3 - member, t, newYetiCue(), state).voiceOpen).toBe(0)
        strokes.at(-1)!.push({ x: -right.z, y: right.y })
      }
      expect(strokes).toHaveLength(3)
      const [sun, horizon, track] = strokes
      const top = Math.max(...sun.map(p => p.y))
      expect(top).toBeGreaterThan(Math.max(sun[0].y, sun.at(-1)!.y))
      expect(horizon[0].x).toBeGreaterThan(sun.at(-1)!.x)
      expect(horizon.at(-1)!.x).toBeLessThan(sun[0].x)
      expect(horizon.at(-1)!.y).toBeCloseTo(horizon[0].y, 2)
      expect(track[0].y).toBeCloseTo(horizon[0].y, 2)
      expect(track.at(-1)!.y).toBeLessThan(track[0].y)
      expect(track.at(-1)!.x).toBeGreaterThan(track[0].x)
    }
  })

  it('lets only the seated elder lift both open hands and releases them to make room', () => {
    const sunset = { x: -1, z: 0, weight: 1, alignment: 1 }
    const watching = { ...exchange(.6), hour: 17.9, sunset }
    const elder = cueFor(0, 1, newYetiCue(), watching)
    const ordinary = cueFor(0, 1, newYetiCue(), { ...watching, sunset: { ...sunset, alignment: 0 } })
    const child = cueFor(3, 1, newYetiCue(), watching)
    expect(elder.voiceOpen).toBe(0)
    for (const side of ['left', 'right'] as const) {
      expect(elder[side].y).toBeGreaterThan(Math.max(ordinary[side].y, child[side].y))
      expect(elder[side].palm.y).toBeGreaterThan(0)
    }
    for (const override of [{ carrying: true }, { steppingAside: true }, { visiting: true }, { settled: 0 }]) {
      expect(cueFor(0, 1, newYetiCue(), { ...watching, ...override })).toEqual(newYetiCue())
    }
  })

  it('keeps active goals inside the arm reach, with unit palm normals and different habits', () => {
    const out = newYetiCue()
    expect(cueFor(1, 27, newYetiCue(), context)).not.toEqual(cueFor(2, 27, newYetiCue(), context))
    for (let tick = 0; tick < 120; tick++) for (const member of [0, 3]) {
      const t = tick / 20
      cueFor(member, t, out, tick < 90 ? exchange(t) : {
        ...context, sunset: { x: -1, z: 0, weight: 1, alignment: (tick - 90) / 29 },
      })
      for (const [side, hand] of [[-1, out.left], [1, out.right]] as const) {
        expect(hand.weight).toBeGreaterThan(0)
        expect(hand.weight).toBeLessThanOrEqual(1)
        expect(Math.hypot(hand.palm.x, hand.palm.y, hand.palm.z)).toBeCloseTo(1)
        expect(Math.hypot(hand.x, hand.y - .14, hand.z - side * .62)).toBeLessThan(1.1)
      }
    }
  })
})
