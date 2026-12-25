import { expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { goatBands, goatLinger, goatPace, goatScurry } from '../../shared/faunaParams'
import { planValley } from '../../src/world/creatures/alpineBig/plan'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { planEmberlings } from '../../src/world/creatures/obsidianFauna/pack'
import { emberlingHome, emberWorld } from '../../src/world/creatures/obsidianFauna/species'
import { planCreatures } from '../../src/world/creatures/plan'
import { planGoats } from '../../src/world/creatures/worldFauna/goatHabitat'
import { planDeerFamily } from '../../src/world/creatures/worldFauna/species'
import { smallGroupsIn } from '../../src/world/creatures/worldFauna/speciesSmall'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { sierraWorld, WATER } from './sierraWorlds'

// What a player would see as a bug: two players in one room who disagree about the animals. On 24
// December 2026 one Yeti family in six was planned without its camp, on the same world and in the same
// code as the five that had one. The family's own plan was right when it was made; planning the bears
// after it left another place's corner on the family's walking map, so the walk to the camp was refused.
// So every plan is copied as it is made, and read again after all the others have been made: it must be
// what it was, field for field, and what the first one was.

const ROUNDS = 8, SEED = 373048

type Fields = { [name: string]: unknown }
const listed = (v: unknown): v is ArrayLike<unknown> => Array.isArray(v) || ArrayBuffer.isView(v)

/** A copy of everything a plan holds, down to the cells of its walking map. */
function copy(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(copy)
  if (ArrayBuffer.isView(v)) return (v as Float64Array).slice()
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([name, field]) => [name, copy(field)]))
  return v
}

/** The first field in which two plans differ, by its name, or nothing. A function is read by what it does, not here. */
function differs(a: unknown, b: unknown, at = ''): string | undefined {
  if (typeof a === 'function' && typeof b === 'function') return
  if (listed(a) && listed(b)) {
    if (a.length !== b.length) return `${at}.length: ${a.length} and ${b.length}`
    for (let i = 0; i < a.length; i++) {
      if (Object.is(a[i], b[i])) continue
      const found = differs(a[i], b[i], `${at}[${i}]`)
      if (found) return found
    }
    return
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = differs((a as Fields)[name], (b as Fields)[name], at ? `${at}.${name}` : name)
      if (found) return found
    }
    return
  }
  if (!Object.is(a, b)) return `${at}: ${a} and ${b}`
}

function planners(): [string, () => unknown][] {
  const ice = planetById('ice')!, alpine = planetById('alpine')!, obsidian = planetById('obsidian')!
  // The world every player is sent to: its family has a camp.
  const glacial = sharedTerrain(canonicalSeed(ice.id), settingsForRecipe(ice)), snow = new HeightSampler(glacial)
  const lake = sierraWorld(SEED, 1), { frame, ground, world } = lake
  const data = sharedTerrain(SEED, settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })), sampler = new HeightSampler(data)
  const glass = sharedTerrain(SEED, settingsForRecipe(obsidian)), black = new HeightSampler(glass), pad = glass.layout.spawns[0]
  const embers = emberWorld(SEED, (x, z) => black.heightAt(x, z), (x, z) => lavaSurfaceAt(glass.lava, x, z, -Infinity), 0,
    (x, z, r) => Math.hypot(x - pad.x, z - pad.z) > 26 + r)
  const den = emberlingHome(SEED, pad, embers)!
  const tuning = { bands: goatBands.def.default, scurry: goatScurry.def.default, linger: goatLinger.def.default, pace: goatPace.def.default }
  return [
    ['the Yeti family and the polar bears', () => planResidents(glacial, snow)],
    ['the mountain goats', () => planGoats(data, sampler, tuning)],
    ['the deer family', () => planDeerFamily(SEED, frame, ground, WATER, world.clear)],
    ['the cottontails, chipmunk and beaver', () => planCreatures(world, smallGroupsIn(frame))],
    ['the elk and the Alpine bears', () => planValley({ data, sampler })],
    ['the Emberling pack', () => planEmberlings(embers, den)],
  ]
}

it('plans every walking family the same however often it is planned, and planning one leaves the others as they were', () => {
  const all = planners(), made: { name: string; plan: unknown; then: unknown; first: unknown }[] = [], first = new Map<string, unknown>()
  for (let round = 0; round < ROUNDS; round++) for (const [name, make] of all) {
    const plan = make(), then = copy(plan)
    if (!round) first.set(name, then)
    made.push({ name, plan, then, first: first.get(name) })
  }
  const wrong = made.flatMap(({ name, plan, then, first }, k) => {
    const turn = `${name}, time ${Math.floor(k / all.length) + 1}`, later = differs(plan, then), other = differs(then, first)
    return [...later ? [`${turn}, changed after it was planned: ${later}`] : [], ...other ? [`${turn}, planned another way: ${other}`] : []]
  })
  expect(wrong).toEqual([])
  expect((first.get(all[0][0]) as { gathering?: object }).gathering, 'the family has its camp').toBeDefined()
}, 120_000)
