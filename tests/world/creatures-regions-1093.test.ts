/**
 * Issue 1093: the cast lives in regions, not on looks. Obsidian is the obsidian country of the
 * Fire world and the Badlands a region of Mars. What a player would see as a bug: an Emberling
 * or a Glasswing standing off the black glass, in the lava or at its very edge; the tortoises
 * moved, or the pack walking through their moths; a world saved with the old Obsidian look whose
 * animals changed; a prairie dog town on Mars beside the Ares animals, or a prairie dog nibbling
 * grass that does not grow there.
 */
import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { flightPose, newFlightPose } from '../../src/world/creatures/flight/pose'
import { GLASS_GROUND, obsidianCountryAt } from '../../src/world/creatures/regions'
import {
  BANK_KEEP, PAD_KEEP_OUT, ROOST_BANK_KEEP, obsidianCountryOf,
} from '../../src/world/creatures/obsidianFauna/country'
import { GLASSWING_CLEARANCE, planGlasswings } from '../../src/world/creatures/obsidianFauna/glasswings'
import { planEmberlings } from '../../src/world/creatures/obsidianFauna/pack'
import { LAVA_FREEBOARD, LAVA_MARGIN, emberWorld, emberlingHome } from '../../src/world/creatures/obsidianFauna/species'
import { findWarmBank, planVolcanic } from '../../src/world/creatures/volcanicFauna/plan'
import { aresPlanOf } from '../../src/world/creatures/aresFauna/plan'
import { NEIGHBOUR_KEEP, planDrylands } from '../../src/world/creatures/drylandFauna/plan'
import { CYCLE, drylandPose, newFrame, TOWN, type Moment } from '../../src/world/creatures/drylandFauna/pose'
import { isBadlandsSea } from '../../src/world/creatures/seaFauna/worlds'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
/** Ten more seeds, spread through the forty of the bird rows; the forty are counted by the timing tool. */
const MORE = [2, 11, 23, 37, 53, 67, 83, 103, 127, 149]
const SEA = 0
const fire = PLANETS.find(recipe => recipe.id === 'volcanic')!
const obsidian = PLANETS.find(recipe => recipe.id === 'obsidian')!
const mars = PLANETS.find(recipe => recipe.id === 'ares')!

/** The squared distance from a point to the tortoises' walk between the two ends of their bank. */
function toBank2(x: number, z: number, [a, b]: readonly { x: number; z: number }[]): number {
  const ux = b.x - a.x, uz = b.z - a.z, len2 = ux * ux + uz * uz
  const s = Math.max(0, Math.min(1, len2 > 0 ? ((x - a.x) * ux + (z - a.z) * uz) / len2 : 0))
  return (x - a.x - ux * s) ** 2 + (z - a.z - uz * s) ** 2
}

/** A Fire world as the obsidian country's animals plan on it, the way the mount builds it. */
function fireWorld(seed: number) {
  const data = sharedTerrain(seed, settingsForRecipe(fire)), sampler = new HeightSampler(data)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const liquid = (x: number, z: number) => lavaSurfaceAt(data.lava, x, z, -Infinity)
  const water = (x: number, z: number) => Math.max(SEA, liquid(x, z))
  const pad = data.layout.spawns[0]
  const padKeepOut = (x: number, z: number, r: number) => Math.hypot(x - pad.x, z - pad.z) > PAD_KEEP_OUT + r
  const country = obsidianCountryOf(data, ground, padKeepOut, undefined, SEA)
  const world = emberWorld(seed, ground, liquid, SEA, country.keepOut)
  const home = emberlingHome(seed, pad, world, country.reach)
  const glass = (x: number, z: number) => obsidianCountryAt(data.settings.look, x, z, data.size) > GLASS_GROUND
  const lavaWithin = (x: number, z: number, reach: number) => {
    for (let a = 0; a < 12; a++) for (const r of [0, reach * .5, reach]) {
      const px = x + Math.cos(a * Math.PI / 6) * r, pz = z + Math.sin(a * Math.PI / 6) * r
      if (!(ground(px, pz) > water(px, pz) + LAVA_FREEBOARD * .5)) return true
    }
    return false
  }
  return { data, ground, water, pad, country, world, home, glass, lavaWithin }
}

describe.each(SEEDS)('the obsidian country of Fire, seed %i', seed => {
  const { data, ground, water, pad, country, world, home, glass, lavaWithin } = fireWorld(seed)

  it('leaves the tortoises exactly where they were, and keeps clear of their bank', () => {
    const tortoises = planVolcanic(data, ground, 0)
    expect(tortoises, 'a warm bank on this Fire world').toBeDefined()
    const [a, b] = tortoises!.groups[0].stops
    // The bank the tortoises walk is the one a fresh search finds, and the one the glass country avoids.
    const fresh = findWarmBank(data, ground, 0)!
    expect([{ x: a.x, z: a.z }, { x: b.x, z: b.z }]).toEqual(fresh)
    expect(country.bank).toEqual(fresh)
  })

  it('finds the pack a home on the glass, or none', () => {
    if (!home) return
    expect(glass(home.x, home.z), 'home on glass').toBe(true)
    expect(Math.hypot(home.x - pad.x, home.z - pad.z)).toBeGreaterThan(PAD_KEEP_OUT)
    expect(lavaWithin(home.x, home.z, LAVA_MARGIN)).toBe(false)
  })

  it('keeps every Emberling stop, route and nap walk on solid glass, off the lava margin and away from the tortoises', () => {
    if (!home) return
    const pack = planEmberlings(world, home), group = pack.plan.groups[0]
    const check = (x: number, z: number, what: string) => {
      const at = `${what} at ${x.toFixed(1)},${z.toFixed(1)}, seed ${seed}`
      if (!glass(x, z)) throw Error(`${at} is off the glass`)
      if (!(ground(x, z) > water(x, z) + LAVA_FREEBOARD * .5)) throw Error(`${at} is not on solid ground`)
      if (lavaWithin(x, z, LAVA_MARGIN * .9)) throw Error(`${at} is within the lava margin`)
      if (country.bank && toBank2(x, z, country.bank) < (BANK_KEEP * .9) ** 2) throw Error(`${at} is among the tortoises' moths`)
    }
    for (const stop of group.stops) check(stop.x, stop.z, 'Stop')
    for (const member of group.members) for (const leg of member.legs) {
      for (let i = 0; i < leg.path.n; i += 3) check(leg.path.x[i], leg.path.z[i], 'Route point')
    }
    for (const naps of pack.naps) for (const nap of naps) for (const path of [nap.trip.out.path, nap.trip.back.path]) {
      for (let i = 0; i < path.n; i += 3) check(path.x[i], path.z[i], 'Nap walk')
    }
  })

  it('roosts every Glasswing on solid glass, well away from the tortoises', () => {
    if (!home) return
    const plan = planGlasswings({ seed, ground, water, clear: country.roostClear, canopy: GLASSWING_CLEARANCE }, home)
    const pose = newFlightPose()
    for (const [i, path] of plan.paths.entries()) {
      for (let t = 0; t < path.period; t += .5) {
        flightPose(path, t - path.phase, pose)
        if (pose.perched < .98) continue
        const at = `Glasswing ${i} sitting at ${pose.x.toFixed(1)},${pose.z.toFixed(1)}, ${t} s, seed ${seed}`
        if (!glass(pose.x, pose.z)) throw Error(`${at} is off the glass`)
        if (!(ground(pose.x, pose.z) > water(pose.x, pose.z) + LAVA_FREEBOARD * .5)) throw Error(`${at} is not on solid ground`)
        if (country.bank && toBank2(pose.x, pose.z, country.bank) < (ROOST_BANK_KEEP * .9) ** 2) throw Error(`${at} is too near the tortoises`)
      }
    }
  })
})

it('puts the pack\'s home on the glass, or nowhere, on ten more Fire seeds', () => {
  const found: string[] = [], none: number[] = []
  for (const seed of MORE) {
    const { pad, home, glass } = fireWorld(seed)
    if (!home) { none.push(seed); continue }
    expect(glass(home.x, home.z), `home on glass, seed ${seed}`).toBe(true)
    found.push(`${seed}:${Math.round(Math.hypot(home.x - pad.x, home.z - pad.z))}m`)
  }
  console.log(`FIRE GLASS COUNTRY: ${found.length} of ${MORE.length} seeds have a pack (seed:metres from the pad ${found.join(' ')}); none on ${none.join(' ') || 'no seed'}`)
})

describe.each(SEEDS)('a world with the old Obsidian look, seed %i', seed => {
  it('plans exactly as before: the pad keep-out alone, the old rings, the terrain\'s own roost test', () => {
    const data = sharedTerrain(seed, settingsForRecipe(obsidian)), sampler = new HeightSampler(data)
    const ground = (x: number, z: number) => sampler.heightAt(x, z)
    const padKeepOut = () => true, clear = () => true
    const country = obsidianCountryOf(data, ground, padKeepOut, clear, SEA)
    expect(country.keepOut).toBe(padKeepOut)
    expect(country.roostClear).toBe(clear)
    expect(country.reach).toBeUndefined()
    expect(country.bank).toBeUndefined()
  })
})

describe.each(SEEDS)('the prairie dog town on Mars, seed %i', seed => {
  const data = sharedTerrain(seed, settingsForRecipe(mars)), sampler = new HeightSampler(data)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const sea = Number(mars.values['world.lavaAltitude'])
  const ares = aresPlanOf(data, ground, () => sea)
  const site = planDrylands({ data, sampler }, sea, ares ? [ares.site] : [])

  it('lives well away from the Ares animals, on dry ground, or not at all', () => {
    if (!site) return
    expect(site.town, 'a town, not the Desert\'s fox and jerboa').toBe(true)
    expect(ground(site.x, site.z)).toBeGreaterThan(sea + 2)
    if (ares) expect(Math.hypot(site.x - ares.site.x, site.z - ares.site.z)).toBeGreaterThan(ares.site.radius + NEIGHBOUR_KEEP)
  })

  it('never puts its nose down to grass that does not grow on Mars', () => {
    if (!site) return
    expect(site.barren).toBe(true)
    const now: Moment = { ground, size: data.size, reach: .2, watch: 14, seconds: 0, hour: 12, visitors: [] }
    const frame = newFrame()
    for (const role of TOWN) {
      if (role !== 'west' && role !== 'east') continue
      for (let t = 0; t < CYCLE; t += .1) {
        now.seconds = 1_800_000_000 + t
        drylandPose(site, role, now, frame)
        if (frame.look.pitch < -1e-9) throw Error(`The ${role} prairie dog looks down ${frame.look.pitch.toFixed(3)} rad at ${t.toFixed(1)} s, seed ${seed}`)
      }
    }
  })
})

it('keeps the town on dry ground well away from the Ares animals, or nowhere, on ten more Mars seeds', () => {
  const found: number[] = [], none: number[] = []
  const sea = Number(mars.values['world.lavaAltitude'])
  for (const seed of MORE) {
    const data = sharedTerrain(seed, settingsForRecipe(mars)), sampler = new HeightSampler(data)
    const ground = (x: number, z: number) => sampler.heightAt(x, z)
    const ares = aresPlanOf(data, ground, () => sea)
    const site = planDrylands({ data, sampler }, sea, ares ? [ares.site] : [])
    if (!site) { none.push(seed); continue }
    expect(ground(site.x, site.z), `dry ground, seed ${seed}`).toBeGreaterThan(sea + 2)
    if (ares) expect(Math.hypot(site.x - ares.site.x, site.z - ares.site.z), `away from the Ares animals, seed ${seed}`)
      .toBeGreaterThan(ares.site.radius + NEIGHBOUR_KEEP)
    found.push(seed)
  }
  console.log(`MARS PRAIRIE DOG TOWN: ${found.length} of ${MORE.length} seeds have a town; none on ${none.join(' ') || 'no seed'}`)
})

it('keeps the sea family of the old Badlands look off Mars, whose seas are barren by design', () => {
  // Mars has standing water, but every sea system keeps it empty (hasMarsOceans): the shell
  // drifters stay on worlds saved or linked with the old Badlands look (#1093).
  expect(isBadlandsSea({ settings: settingsForRecipe(mars) })).toBe(false)
  expect(isBadlandsSea({ settings: settingsForRecipe(PLANETS.find(recipe => recipe.id === 'badlands')!) })).toBe(true)
})
