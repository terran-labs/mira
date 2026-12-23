/**
 * Mountain goats (#820). What a player would see as a bug: a goat floating, sunk in the rock or
 * stretched off its hooves on a steep slope, one that jumps from place to place, a band standing in
 * a lake or on a road, two players seeing the same goat in different places, or goats that vanish
 * as you drive over the edge of the map.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import {
  CREATURE_ASIDE, CREATURE_PLAN_SHAPES, CREATURE_PLANS, CREATURE_SCALE_MAX, CREATURE_TRIP_LIMITS, GOATS_PER_BAND, GOAT_BANDS_MAX,
  decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent,
} from '../../shared/creatureEvents'
import { goatBands, goatsDrawn } from '../../shared/faunaParams'
import { wrapDistance } from '../../shared/wrap'
import { creatureTrip, proposeCreatureTrip, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { creatureHip, creaturePose, creatureStanding, legReach, newCreaturePose, REACH } from '../../src/world/creatures/pose'
import { visitPose } from '../../src/world/creatures/visit'
import { createWorldFauna } from '../../src/world/creatures/worldFauna'
import { GOAT_SPACING, MOUNTAIN_GOAT, planGoats, type GoatLedge } from '../../src/world/creatures/worldFauna/goatHabitat'
import { applyPlanet } from '../../src/world/planets'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'

const TUNING = { bands: goatBands.def.default, scurry: 0.65, linger: 1 }

function world(seed: number) {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data), trees = forestOccupancy(data)
  return { data, sampler, ground: (x: number, z: number) => sampler.heightAt(x, z), clear: (x: number, z: number, r: number) => !trees.overlaps(x, z, r) }
}

// The owner's own hillside, and two others.
const SEEDS = [894493, 1, 4242]
const worlds = new Map<number, ReturnType<typeof world>>()
beforeAll(() => { for (const seed of SEEDS) worlds.set(seed, world(seed)) }, 120_000)
afterEach(() => {
  setCreatureRoom(undefined); resetCreatureEvents(); setDayClock(() => Date.now() / 1000)
  goatBands.value = goatBands.def.default; goatsDrawn.value = goatsDrawn.def.default
})

// The underside of the barrel (mountainGoat.ts), as points carried by the trunk like a hip. The trunk
// turns about the mean height of its hips, so each point has a twin as far above that as it is below.
const PIVOT = MOUNTAIN_GOAT.legs.reduce((sum, leg) => sum + leg.hipY, 0) / MOUNTAIN_GOAT.legs.length
const UNDER = [-.3, 0, .3].flatMap(hipX => [{ hipX, hipY: .485, hipZ: 0 }, { hipX, hipY: .56, hipZ: .14 }, { hipX, hipY: .56, hipZ: -.14 }])
const BELLY = [...UNDER, ...UNDER.map(at => ({ ...at, hipY: 2 * PIVOT - at.hipY }))]

describe.each(SEEDS)('mountain goats on Alpine seed %i', seed => {
  it('live on steep ground, dry, off the roads, and as far apart as one is ever drawn', () => {
    const { data, sampler, clear } = worlds.get(seed)!
    const { homes, plan } = planGoats(data, sampler, TUNING, clear)
    expect(homes.length, 'somebody lives here').toBeGreaterThan(0)
    expect(plan.groups.length).toBe(homes.length)
    // The room refuses any animal outside the declared shape.
    const shape = CREATURE_PLAN_SHAPES[CREATURE_PLANS.alpineGoats]
    expect(homes.length).toBeLessThanOrEqual(shape.length)
    for (const [g, band] of plan.groups.entries()) {
      expect(band.members.length).toBe(shape[g])
      for (const m of band.members) expect(m.spec.scale).toBeLessThanOrEqual(CREATURE_SCALE_MAX)
    }
    for (let a = 0; a < homes.length; a++) for (let b = 0; b < a; b++) {
      expect(wrapDistance(homes[a].x, homes[a].z, homes[b].x, homes[b].z, data.size)).toBeGreaterThanOrEqual(GOAT_SPACING)
    }
  })

  it('walk their whole round on planted hooves, never sliding, sinking, stretching or jumping', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const { plan } = planGoats(data, sampler, TUNING, clear)
    const lakes = freshwaterLakesOf(data), hip = { x: 0, y: 0, z: 0 }, dt = 1 / 30, start = 1_800_000_000
    for (const [g, band] of plan.groups.entries()) for (const [m, member] of band.members.entries()) {
      const { scale, species } = member.spec
      const belly = { ...member, spec: { ...member.spec, species: { ...species, legs: BELLY.map(at => ({ ...species.legs[0], ...at })) } } }
      let pose = newCreaturePose(4), old = newCreaturePose(4), walked = 0
      // The most its kind moves mid-bound, with the same allowance the other animals' tests give.
      const fastest = species.fast.speed * scale * (1 + (species.fast.bound?.surge ?? 0))
      for (let frame = 0; frame < band.cycle / dt; frame++) {
        creaturePose(plan, g, m, start + frame * dt, ground, pose)
        const at = `band ${g} member ${m} frame ${frame} at ${pose.x.toFixed(1)},${pose.z.toFixed(1)}`
        if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.roll)) throw Error(`Non-finite body, ${at}`)
        for (const l of lakes) if (wrapDistance(pose.x, pose.z, l.x, l.z, data.size) < l.radius && ground(pose.x, pose.z) < l.elevation) throw Error(`In a lake, ${at}`)
        if (frame) {
          const moved = Math.hypot(pose.x - old.x, pose.z - old.z)
          walked += moved
          if (moved > fastest * dt * 1.5 + 1e-6) throw Error(`Jumped ${moved} m, ${at}`)
        }
        for (const [i, foot] of pose.feet.entries()) {
          const prior = old.feet[i], under = ground(foot.x, foot.z)
          if (!Number.isFinite(foot.x + foot.y + foot.z)) throw Error(`Non-finite hoof, ${at}`)
          if (foot.y < under - 1e-6) throw Error(`Hoof in the rock, ${at}`)
          if (foot.stance && foot.y - under > 1e-6) throw Error(`Planted hoof on air, ${at}`)
          if (frame && foot.stance && prior.stance) {
            const slid = Math.hypot(foot.x - prior.x, foot.z - prior.z)
            // A step shorter than a millionth of a metre is no step at all to `walkPose`.
            if (slid > 1e-6 && slid < .02 * scale) throw Error(`Planted hoof slid ${slid} m, ${at}`)
          }
          creatureHip(pose, member, i, hip)
          const reach = Math.hypot(hip.x - foot.x, hip.y - foot.y - species.legs[i].ankle * scale, hip.z - foot.z)
          if (reach > legReach(species.legs[i]) * scale * (REACH + .001)) throw Error(`Leg ${i} overstretched, ${at}`)
        }
        for (let i = 0; i < UNDER.length; i++) {
          creatureHip(pose, belly, i, hip)
          if (hip.y < ground(hip.x, hip.z)) throw Error(`Belly in the rock, ${at}`)
        }
        const swap = old; old = pose; pose = swap
      }
      expect(walked, `band ${g} member ${m} goes somewhere`).toBeGreaterThan(20)
    }
  }, 60_000)

  it('are the same goats for every player, and make the same way for a vehicle on every screen', () => {
    const { data, sampler, ground, clear } = worlds.get(seed)!
    const mine = planGoats(data, sampler, TUNING, clear)
    const again = generateTerrain(seed, data.settings), theirSampler = new HeightSampler(again), trees = forestOccupancy(again)
    const theirs = planGoats(again, theirSampler, TUNING, (x, z, r) => !trees.overlaps(x, z, r))
    expect(theirs.homes).toEqual(mine.homes)
    const p = newCreaturePose(4), q = newCreaturePose(4), now = 1_800_000_000
    for (const g of mine.plan.groups.keys()) for (let m = 0; m < GOATS_PER_BAND; m++) for (let t = now; t < now + 200; t += 7.3) {
      creaturePose(mine.plan, g, m, t, ground, p)
      creaturePose(theirs.plan, g, m, t, (x, z) => theirSampler.heightAt(x, z), q)
      expect(q).toEqual(p)
    }
    const sent: CreatureEvent[] = []
    setCreatureRoom({ active: () => true, speaksFor: id => id === 7, send: e => sent.push(e) })
    const seat = { x: 0, z: 0, hx: 1, hz: 0 }
    let made = 0
    for (let t = now; t < now + mine.plan.groups[0].cycle && made < 4; t += 3) for (let m = 0; m < 3 && made < 4; m++) {
      if (creatureStanding(mine.plan, 0, m, t, seat) < 9) continue
      const a = t % 6.28
      const trip = proposeCreatureTrip(mine.plan, CREATURE_PLANS.alpineGoats, 0, m, CREATURE_ASIDE, t, seat.x + 8 * Math.cos(a), seat.z + 8 * Math.sin(a), 7)
      if (!trip) continue
      made++
      expect(sent.length, 'one the room accepts').toBe(made)
      const record = decodeCreatureEvent(JSON.parse(JSON.stringify(encodeCreatureEvent(sent[made - 1]))))!
      expect(record.end - record.start).toBeLessThanOrEqual(CREATURE_TRIP_LIMITS[CREATURE_ASIDE].most)
      const built = creatureTrip(theirs.plan, record)
      expect(built).toEqual(creatureTrip(mine.plan, record))
      // It goes a few paces, never in a leap from here to there, and comes back to its own hoofprints.
      const member = theirs.plan.groups[0].members[m], fastest = member.spec.species.fast.speed * member.spec.scale * 1.5
      let ox = Number.NaN, oz = Number.NaN
      for (let s = record.start; s < record.end; s += 1 / 30) {
        visitPose(theirs.plan.groups[0], built!, s, ground, q)
        if (Math.hypot(q.x - ox, q.z - oz) > fastest / 30) throw Error(`Jumped aside at ${s - record.start}`)
        ox = q.x; oz = q.z
      }
      expect(Math.hypot(ox - built!.home.x, oz - built!.home.z)).toBeLessThan(.02)
    }
    expect(made, 'found steps aside to check').toBeGreaterThan(0)
  })
})

it('choose a granite shelf over any slope, once a world has them', () => {
  const { data, sampler, clear } = worlds.get(SEEDS[0])!
  const plain = planGoats(data, sampler, TUNING, clear)
  // A shelf where the last band lives by choice of slope alone: it becomes the first pick.
  const at = plain.homes[plain.homes.length - 1]
  const shelf: GoatLedge = { x: at.x, z: at.z, length: 40, path: new Float32Array([at.x, at.z, sampler.heightAt(at.x, at.z), 8]), approachStart: 1 }
  const shelved = planGoats({ ...data, graniteShelves: [shelf] } as TerrainData, sampler, TUNING, clear)
  expect(shelved.homes[0]).toMatchObject({ x: at.x, z: at.z })
})

it('one set of bodies stands in for the nearest band, on its ground, across the edge of the map', () => {
  const { data, sampler, clear } = worlds.get(SEEDS[0])!
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let clock = 1_800_000_000, seconds = 0
  setDayClock(() => clock)
  const fauna = createWorldFauna({ data, game: { scene, camera, isPaused: false } as unknown as Game, sampler, liquidHeightAt: () => -80, clear })!
  const step = (span = .1) => { for (let t = 0; t < span; t += .1) { clock += .1; seconds += .1; fauna.update(seconds) } }
  const names = ['Mountain goat nanny', 'Mountain goat kid', 'Mountain goat yearling', 'Mountain goat billy']
  const goats = () => names.map(name => scene.getObjectByName(name)!)
  const marks = () => { let n = 0; forEachWildlifeMark(mark => { if (mark.kind === 'goat') n++ }); return n }
  try {
    const { homes } = fauna.goats()!
    expect(marks()).toBe(homes.length)
    // Same skeleton size as the deer: a different one would build a pipeline when a goat walks into view.
    const bones = new Set((scene.getObjectsByProperty('isSkinnedMesh', true) as THREE.SkinnedMesh[]).map(mesh => mesh.skeleton.bones.length))
    expect([...bones]).toHaveLength(1)
    for (const home of homes) for (const tile of [0, data.size]) {
      camera.position.set(home.x + tile, sampler.heightAt(home.x, home.z) + 20, home.z - tile)
      step(.5)
      for (const goat of goats()) {
        expect(goat.visible, `${goat.name} at ${home.x},${home.z} + ${tile}`).toBe(true)
        expect(Math.hypot(goat.position.x - camera.position.x, goat.position.z - camera.position.z)).toBeLessThan(home.radius + 6)
        expect(Math.abs(goat.position.y - sampler.heightAt(goat.position.x, goat.position.z))).toBeLessThan(1)
      }
    }
    goatsDrawn.value = 1
    step()
    expect(goats().map(goat => goat.visible)).toEqual([true, false, false, false])
    goatsDrawn.value = GOATS_PER_BAND
    // The owner may turn them off, and up, while playing.
    goatBands.value = 0
    step()
    expect(goats().some(goat => goat.visible) && scene.getObjectByName('Mountain goats')!.visible).toBe(false)
    expect(marks()).toBe(0)
    goatBands.value = GOAT_BANDS_MAX
    step()
    expect(marks()).toBeGreaterThan(0)
  } finally { fauna.dispose() }
  expect(marks()).toBe(0)
})
