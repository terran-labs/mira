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
import { drivableReach, surveyResidents } from '../src/world/creatures/glacialFauna/habitat'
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

const [load] = loadavg(), cores = cpus().length
const ms = (x: number) => `${x.toFixed(1)} ms`
console.log(`terrain generation (for scale, once): ${ms(terrainMs)}`)
console.log(`drivable reach flood: median ${ms(median(reach))} of ${runs}`)
console.log(`survey (includes the flood): median ${ms(median(survey))}`)
console.log(`planResidents, everything: median ${ms(median(whole))}, worst ${ms(Math.max(...whole))}`)
console.log(`yeti home: ${plans.yeti ? `${plans.yeti.kind}, ${plans.yeti.group.members.length} walkers, ${plans.yeti.group.stops.length} stops, cycle ${plans.yeti.group.cycle.toFixed(0)} s` : 'NONE'}`)
plans.bears.forEach((home, g) => console.log(`bear group ${g}: ${home ? `${home.kind}, ${home.group.members.length} bears, ${home.group.stops.length} stops` : 'NONE'}`))
console.log(`one-minute load ${load.toFixed(1)} on ${cores} cores: ${load > 12 ? 'UNMEASURED, the machine is loaded' : 'quiet enough to report'}`)
