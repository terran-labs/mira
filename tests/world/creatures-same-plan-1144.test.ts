import { expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { planValley } from '../../src/world/creatures/alpineBig/plan'
import { planEmberlings } from '../../src/world/creatures/obsidianFauna/pack'
import { emberlingHome, emberWorld } from '../../src/world/creatures/obsidianFauna/species'
import { planCreatures } from '../../src/world/creatures/plan'
import { homeIn, SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'
import { smallGroupsIn } from '../../src/world/creatures/worldFauna/speciesSmall'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { sierraWorld } from './sierraWorlds'

// What a player would see as a bug: an animal that will not step aside, or loses its way, because its walking map took
// another family's corner; or two players who disagree about where an animal goes. In the preview a Yeti family lost the
// way to its camp like that (#1144): seen only in Node 24.18 with both of its optimising compilers on; not reproduced
// outside the game; not seen in a browser.
// This checks the shape and does not prove the cure: every map keeps a corner of its own, and a plan is the same however
// often it is made and whatever is planned after it, field for field. The plans came out the same on the old planner too,
// 48 runs of 48.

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

/** Every walking map in what a planner returned. */
function mapsIn(plan: unknown): { corner?: Float64Array }[] {
  const { groups } = ((plan as { plan?: unknown }).plan ?? plan) as { groups?: { grid?: { corner?: Float64Array } }[] }
  return (groups ?? []).flatMap(group => group.grid ? [group.grid] : [])
}

function planners(): [string, () => unknown][] {
  const alpine = planetById('alpine')!, obsidian = planetById('obsidian')!
  const lake = sierraWorld(SEED, 1), { frame, world } = lake
  const data = sharedTerrain(SEED, settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })), sampler = new HeightSampler(data)
  const glass = sharedTerrain(SEED, settingsForRecipe(obsidian)), black = new HeightSampler(glass), pad = glass.layout.spawns[0]
  const embers = emberWorld(SEED, (x, z) => black.heightAt(x, z), (x, z) => lavaSurfaceAt(glass.lava, x, z, -Infinity), 0,
    (x, z, r) => Math.hypot(x - pad.x, z - pad.z) > 26 + r)
  const den = emberlingHome(SEED, pad, embers)!
  return [
    ['the deer family', () => planCreatures(world, [homeIn(frame, SIERRA_DEER_FAMILY)])],
    ['the cottontails, chipmunk and beaver', () => planCreatures(world, smallGroupsIn(frame))],
    ['the elk and the Alpine bears', () => planValley({ data, sampler })],
    ['the Emberling pack', () => planEmberlings(embers, den)],
  ]
}

it('gives every walking map a corner of its own, and plans every family the same each time', () => {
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
  // Two maps never share the array their corners are kept in.
  const corners = made.flatMap(({ plan }) => mapsIn(plan)).map(map => map.corner)
  expect(corners.length).toBeGreaterThanOrEqual(2 * ROUNDS)
  for (const corner of corners) expect(corner).toBeInstanceOf(Float64Array)
  expect(new Set(corners).size, 'maps that share a corner').toBe(corners.length)
}, 120_000)
