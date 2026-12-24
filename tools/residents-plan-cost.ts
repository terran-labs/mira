/**
 * How long Glacial's residents take to plan at entry (#1012): the Yeti family of ten walkers and
 * the two bear groups. Planning runs once, on the main thread, before the first frame, so it adds
 * straight to time to first frame.
 *
 *   npx tsx tools/residents-plan-cost.ts [runs]
 *
 * Prints the machine's one-minute load beside the times: a number taken above the core count is
 * not a measurement, and the script says so.
 */
import { cpus, loadavg } from 'node:os'
import { canonicalSeed } from '../shared/publicWorldIdentity'
import { planResidents } from '../src/world/creatures/glacialFauna/residents'
import { bearHomes, drivableReach, surveyResidents, yetiHome } from '../src/world/creatures/glacialFauna/habitat'
import { bearGroup, BEAR_FAMILIES } from '../src/world/creatures/glacialFauna/bearFamily'
import { yetiGroup } from '../src/world/creatures/glacialFauna/yetiSpecies'
import { planCreatures } from '../src/world/creatures/plan'
import { settingsForRecipe } from '../src/world/planetMap'
import { planetById } from '../src/world/planetRecipes'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'

const runs = Math.max(1, Number(process.argv[2]) || 5)
const glacial = planetById('ice')!
const t0 = performance.now()
const data = generateTerrain(canonicalSeed(glacial.id), settingsForRecipe(glacial))
const terrainMs = performance.now() - t0
const sampler = new HeightSampler(data)

const time = (fn: () => unknown) => { const s = performance.now(); fn(); return performance.now() - s }
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1]

const reach: number[] = [], survey: number[] = [], whole: number[] = []
let plans = planResidents(data, sampler)
for (let i = 0; i < runs; i++) {
  reach.push(time(() => drivableReach(data, sampler)))
  survey.push(time(() => surveyResidents(data, sampler)))
  whole.push(time(() => { plans = planResidents(data, sampler) }))
}

// Where the time goes: finding each home (scoring sites, then planning the best until one holds)
// against planning one round at a home already chosen, and how often the ground is sampled.
const part = (label: string, fn: () => unknown) => {
  const heightAt = sampler.heightAt.bind(sampler)
  let samples = 0
  sampler.heightAt = (x: number, z: number) => { samples++; return heightAt(x, z) }
  const times: number[] = []
  for (let i = 0; i < runs; i++) times.push(time(fn))
  sampler.heightAt = heightAt
  console.log(`  ${label}: median ${median(times).toFixed(1)} ms, ${Math.round(samples / runs)} ground samples`)
}
const found = surveyResidents(data, sampler)
part('yeti home, search and plan', () => yetiHome(data, sampler, found, (x, z) => yetiGroup({ x, z }, 1)))
part('bear homes, search and plan', () => bearHomes(data, sampler, found, plans.yeti, BEAR_FAMILIES.map((_, g) => (x: number, z: number) => bearGroup(g, { x, z }, 1))))
if (plans.yeti) {
  const home = plans.yeti
  part('one Yeti round at the chosen home', () => planCreatures(found.worldAt(false), [home.spec]))
  part('the same round for the leader alone', () => planCreatures(found.worldAt(false), [{ ...home.spec, members: home.spec.members.slice(0, 1) }]))
}
// The same home planned on finer and coarser grids, turn about, so the machine's load is shared.
if (plans.yeti && process.argv[3] === 'cells') {
  const home = plans.yeti, cells = [.75, 1, 1.2, 1.5], took = cells.map(() => [] as number[]), got: string[] = []
  for (let i = 0; i < runs; i++) cells.forEach((cell, c) => {
    const s = performance.now()
    const [group] = planCreatures(found.worldAt(false), [{ ...home.spec, cell }]).groups
    took[c].push(performance.now() - s)
    got[c] = `${group.members.length} walkers, ${group.stops.length} stops`
  })
  cells.forEach((cell, c) => console.log(`  Yeti round on a ${cell} m grid: median ${median(took[c]).toFixed(1)} ms, ${got[c]}`))
}
plans.bears.forEach((home, g) => { if (home) part(`one round for bear group ${g}`, () => planCreatures(found.worldAt(true), [home.spec])) })

const [load] = loadavg(), cores = cpus().length
const ms = (x: number) => `${x.toFixed(1)} ms`
console.log(`terrain generation (for scale, once): ${ms(terrainMs)}`)
console.log(`drivable reach flood: median ${ms(median(reach))} of ${runs}`)
console.log(`survey (includes the flood): median ${ms(median(survey))}`)
console.log(`planResidents, everything: median ${ms(median(whole))}, worst ${ms(Math.max(...whole))}`)
console.log(`yeti home: ${plans.yeti ? `${plans.yeti.kind}, ${plans.yeti.group.members.length} walkers, ${plans.yeti.group.stops.length} stops, cycle ${plans.yeti.group.cycle.toFixed(0)} s` : 'NONE'}`)
plans.bears.forEach((home, g) => console.log(`bear group ${g}: ${home ? `${home.kind}, ${home.group.members.length} bears, ${home.group.stops.length} stops` : 'NONE'}`))
console.log(`one-minute load ${load.toFixed(1)} on ${cores} cores: ${load > 12 ? 'UNMEASURED, the machine is loaded' : 'quiet enough to report'}`)
