/**
 * Vegetation census (issue 1016): how many plants of different kinds cut through each other on each
 * planet, before and after the removal filter, and what the filter took. It reports and never
 * judges: the blocking check is tests/world/vegetation-no-overlap-1016.test.ts.
 *
 *   npx tsx tools/vegetation-census.ts                          every planet, seeds 4, 7, 42, 751482
 *   npx tsx tools/vegetation-census.ts --only archipelago       one planet (run planets side by side)
 *   npx tsx tools/vegetation-census.ts --seeds 4,7,42
 *   npx tsx tools/vegetation-census.ts --json
 *
 * What it counts today: the kinds that have a room in plantSpace.ts, which are the Tropic canopy
 * (Cathedral Fig, Sunscroll), the grotto mushrooms, the Desert and Volcanic plants and the Mire
 * grove's standing kinds, the Glacial plants and the Mire's star-blooms. Not counted: forest trees,
 * floating and seabed plants. The Mire succulents are not counted because the game does not build
 * them. A planet with none of the counted kinds prints zeros.
 *
 * Mushrooms yield to the Tropic canopy and the Desert and Glacial plants. They are not yet filtered
 * against the Volcanic plants or the Mire grove, and star-blooms are not filtered at all, so those
 * pairs show in the "after" column: counted here before their filter exists.
 *
 * Stop lines, from the lead: a world that loses more than one plant in twelve of any kind, and
 * more than a handful of grottos left with fewer than three mushrooms. Both are flagged in the
 * output and decided by a person.
 */
import { applyPlanet, PLANETS } from '../src/world/planets'
import { seaLevel, snapSeaLevel } from '../src/world/seaLevel'
import { buildGrottoLayout } from '../src/world/terrain/Grottos'
import { GROTTO_SPECIES } from '../src/world/terrain/grottoSpecies'
import { generateTerrain, type TerrainData } from '../src/world/terrain/generate'
import { canopySpace } from '../src/world/terrain/plantOrder'
import { mushroomStack, stacksClash, type PlantStack } from '../src/world/terrain/plantSpace'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { buildDesertFloraLayout, desertPlantStack } from '../src/world/terrain/biomeFlora/desertLayout'
import { firePlantStack, fireSites } from '../src/world/terrain/fireFlora/layout'
import { glacialPlantStack, planGlacialFlora } from '../src/world/terrain/glacialFlora/glacialPlacement'
import { bloomSites, bloomStack } from '../src/world/terrain/starBloom/StarBlooms'
import { mirePlantStack, mireSites } from '../src/world/terrain/mireFlora/grove'
import { buildTropicFloraLayout, tropicCanopyProfile, tropicCanopyStack } from '../src/world/terrain/tropicFlora/tropicLayout'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const seeds = (arg('--seeds') ?? '4,7,42,751482').split(',').map(Number).filter(Number.isFinite)
const only = arg('--only')?.split(',')
const planets = PLANETS.map(p => p.id).filter(id => !only || only.includes(id))
const cpuMs = (since: NodeJS.CpuUsage) => { const u = process.cpuUsage(since); return (u.user + u.system) / 1000 }

/** Each plant's label for the tables: a fig and a Sunscroll are both `tropic:` kinds, so name them by family. */
const label = (s: PlantStack) => s.family

interface Census { plants: PlantStack[]; grottoSizes: number[] }

/** Every plant with a room on this world, with or without the filter. */
function plantsOf(data: TerrainData, sea: number, filtered: boolean): Census {
  const sampler = new HeightSampler(data)
  const normal = { x: 0, y: 1, z: 0 }
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  const canopy = buildTropicFloraLayout(data, sea, 1, false, { unfiltered: !filtered, canopyOnly: true }).canopy
  const sites = buildGrottoLayout(
    data, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y, () => sea, (x, z) => height(x, z) < sea, 1, 0, 0.5,
    filtered ? canopySpace(data, sea, { sampler, liquidTop: () => sea, wet: (x, z) => height(x, z) < sea }) : undefined,
  )
  const plants = canopy.map(tropicCanopyStack)
  for (const site of sites) {
    const build = GROTTO_SPECIES[site.species]
    for (const p of site.plants) plants.push(mushroomStack(site.style, p, data.seed, build.girth, build.tall))
  }
  // Each of these returns nothing off its own world. The sea stands in for the liquid surface.
  const unfiltered = !filtered
  for (const site of buildDesertFloraLayout(data, sampler, () => sea, (x, z) => height(x, z) < sea, { unfiltered }).sites) plants.push(desertPlantStack(site))
  for (const site of fireSites(sampler, () => sea, { worldSize: data.size, discs: [], strips: [] }, { unfiltered })) plants.push(firePlantStack(site))
  for (const p of mireSites(sampler, () => sea, sites, { unfiltered })) if (!p.floating) plants.push(mirePlantStack(p))
  for (const p of planGlacialFlora(sampler, { unfiltered })) plants.push(glacialPlantStack(p))
  // Counted, never removed yet: star-blooms have no filter.
  for (const site of bloomSites(sampler, () => sea, sites)) plants.push(bloomStack(site))
  return { plants, grottoSizes: sites.map(site => site.plants.length) }
}

/** Clashing pairs by "kind x kind", each pair counted once. */
function clashingPairs(plants: readonly PlantStack[], worldSize: number): Record<string, number> {
  const pairs: Record<string, number> = {}
  // PlantSpace answers with the first clash only, so count against every earlier plant near enough.
  const near = new Map<number, PlantStack[]>()
  const cell = 32, n = Math.max(1, Math.floor(worldSize / cell)), inv = n / worldSize
  const key = (ix: number, iz: number) => (((iz % n) + n) % n) * n + (((ix % n) + n) % n)
  for (const stack of plants) {
    const seen = new Set<PlantStack>()
    const span = Math.ceil((stack.reach + 16) * inv)
    const cx = Math.floor(stack.x * inv), cz = Math.floor(stack.z * inv)
    for (let dz = -span; dz <= span; dz++) for (let dx = -span; dx <= span; dx++) {
      for (const other of near.get(key(cx + dx, cz + dz)) ?? []) {
        if (seen.has(other)) continue
        seen.add(other)
        if (!stacksClash(stack, other, worldSize)) continue
        const name = [label(stack), label(other)].sort().join(' x ')
        pairs[name] = (pairs[name] ?? 0) + 1
      }
    }
    const k = key(cx, cz)
    const bucket = near.get(k)
    if (bucket) bucket.push(stack); else near.set(k, [stack])
  }
  return pairs
}

const countBy = (plants: readonly PlantStack[]) => {
  const out: Record<string, number> = {}
  for (const p of plants) out[label(p)] = (out[label(p)] ?? 0) + 1
  return out
}

interface Row {
  planet: string; seed: number
  planted: Record<string, number>; standing: Record<string, number>
  before: Record<string, number>; after: Record<string, number>
  grottos: number; grottosUnderThree: number
  overOneInTwelve: string[]
  filterMs: number
}

// The one-off cost of measuring the two Tropic kinds, apart from any world.
const profileStart = process.cpuUsage()
tropicCanopyProfile('cathedral-fig'); tropicCanopyProfile('sunscroll')
const profileMs = cpuMs(profileStart)

const rows: Row[] = []
for (const planet of planets) for (const seed of seeds) {
  applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  const data = generateTerrain(seed, { ...currentTerrainSettings() })
  const sea = seaLevel()
  const raw = plantsOf(data, sea, false)
  const filterStart = process.cpuUsage()
  const kept = plantsOf(data, sea, true)
  // Includes laying the plants out again; the filter's own share is this less the layout's.
  const filterMs = cpuMs(filterStart)
  const planted = countBy(raw.plants), standing = countBy(kept.plants)
  const overOneInTwelve = Object.keys(planted).filter(kind => (planted[kind] - (standing[kind] ?? 0)) * 12 > planted[kind])
  rows.push({
    planet, seed, planted, standing,
    before: clashingPairs(raw.plants, data.size), after: clashingPairs(kept.plants, data.size),
    grottos: kept.grottoSizes.length, grottosUnderThree: kept.grottoSizes.filter(size => size < 3).length,
    overOneInTwelve, filterMs,
  })
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ profileMs, rows }, null, 2))
} else {
  const show = (r: Record<string, number>) => Object.entries(r).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'
  console.log('## Vegetation census (issue 1016)\n')
  console.log(`Measuring the two Tropic kinds once: ${profileMs.toFixed(1)} ms of processor time on this machine.\n`)
  console.log('| Planet | Seed | Planted | Standing | Clashing pairs before | after | Grottos | under 3 mushrooms | Over 1 in 12 removed | Layout and filter ms |')
  console.log('|---|---|---|---|---|---|---|---|---|---|')
  for (const r of rows) {
    console.log(`| ${r.planet} | ${r.seed} | ${show(r.planted)} | ${show(r.standing)} | ${show(r.before)} | ${show(r.after)} | ${r.grottos} | ${r.grottosUnderThree} | ${r.overOneInTwelve.join(', ') || 'none'} | ${r.filterMs.toFixed(1)} |`)
  }
  const under = rows.reduce((sum, r) => sum + r.grottosUnderThree, 0)
  const over = rows.filter(r => r.overOneInTwelve.length)
  console.log(`\nGrottos left with fewer than three mushrooms, all worlds: ${under}.`)
  console.log(`Worlds that lost more than one plant in twelve of a kind: ${over.length}${over.length ? ' (' + over.map(r => `${r.planet} ${r.seed}`).join('; ') + ')' : ''}.`)
}
