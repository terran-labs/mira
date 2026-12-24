/**
 * A fingerprint of every ground animal's timetable, for proving that a change to the shared
 * planner (src/world/creatures/plan.ts) changes nobody's day (#1012).
 *
 *   npx tsx tools/creature-timetable-hash.ts [path to a plan module] > after.txt
 *
 * One line per group: the deer and the small animals on every Sierra test world, and Glacial's
 * Yeti family and bears on a few seeds. The hash covers the round's length and phase, every stop,
 * and every member's every leg: when it sets off, how long each part lasts, its speed, where its
 * path ends and its turn. Run it with the planner before and after and compare the two files.
 */
import { resolve } from 'node:path'
import { canonicalSeed } from '../shared/publicWorldIdentity'
import { surveyResidents } from '../src/world/creatures/glacialFauna/habitat'
import { planResidents } from '../src/world/creatures/glacialFauna/residents'
import type * as Plan from '../src/world/creatures/plan'
import { SIERRA_DEER_FAMILY, homeIn } from '../src/world/creatures/worldFauna/species'
import { smallGroupsIn } from '../src/world/creatures/worldFauna/speciesSmall'
import { settingsForRecipe } from '../src/world/planetMap'
import { planetById } from '../src/world/planetRecipes'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'
import { SIERRA_WORLDS, sierraWorld } from '../tests/world/sierraWorlds'

const planner: typeof Plan = await import(resolve(process.argv[2] ?? 'src/world/creatures/plan.ts'))

const bits = new DataView(new ArrayBuffer(8))
function fingerprint(group: Plan.CreatureGroup): string {
  let a = 0x811c9dc5, b = 0x1b873593, count = 0
  const put = (v: number) => {
    bits.setFloat64(0, v)
    a = Math.imul(a ^ bits.getUint32(0), 0x01000193) >>> 0
    b = Math.imul(b ^ bits.getUint32(4), 0x85ebca6b) >>> 0
    count++
  }
  put(group.cycle); put(group.phase)
  for (const stop of group.stops) { put(stop.x); put(stop.z) }
  for (const member of group.members) for (const leg of member.legs) {
    const end = leg.path.n - 1
    put(leg.start); put(leg.pre); put(leg.move); put(leg.post); put(leg.speed); put(leg.to)
    put(leg.path.n); put(leg.path.length); put(leg.path.x[end]); put(leg.path.z[end])
    put(leg.turn ? leg.turn.start : -1)
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')} ${group.members.length} members ${group.stops.length} stops cycle ${group.cycle.toFixed(3)} (${count} numbers)`
}

for (const [seed, revision] of SIERRA_WORLDS) {
  const { frame, world } = sierraWorld(seed, revision)
  const deer = planner.planCreatures(world, [homeIn(frame, SIERRA_DEER_FAMILY)])
  console.log(`sierra ${seed} r${revision} deer: ${fingerprint(deer.groups[0])}`)
  planner.planCreatures(world, smallGroupsIn(frame)).groups.forEach((group, g) =>
    console.log(`sierra ${seed} r${revision} small ${g}: ${fingerprint(group)}`))
}

const glacial = planetById('ice')!
for (const seed of [canonicalSeed(glacial.id), 7, 373048, 90210]) {
  const data = generateTerrain(seed, settingsForRecipe(glacial))
  const sampler = new HeightSampler(data)
  const survey = surveyResidents(data, sampler)
  // Homes are chosen by the planner in the tree; each chosen home is then planned by the one under test.
  const homes = planResidents(data, sampler)
  if (homes.yeti) console.log(`glacial ${seed} yeti: ${fingerprint(planner.planCreatures(survey.worldAt(false), [homes.yeti.spec]).groups[0])}`)
  else console.log(`glacial ${seed} yeti: no home`)
  homes.bears.forEach((home, g) => console.log(`glacial ${seed} bears ${g}: ${home ? fingerprint(planner.planCreatures(survey.worldAt(true), [home.spec]).groups[0]) : 'no home'}`))
}
