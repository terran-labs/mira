/**
 * Near homes report: on how many starts Fire's herd and Glacial's last file of penguins live beside the vehicle, in the first
 * picture (#863). It reports and never judges: nothing here blocks a release. On 25 December 2026 it was 28 of 40 on Fire, which
 * is exactly what was asked for, so a change to Fire's plants or its base can take it under without anybody noticing.
 *
 *   node tools/with-vite.mjs tools/near-homes-report.ts             the two public worlds and forty more of each
 *   node tools/with-vite.mjs tools/near-homes-report.ts --rows      and a line for every world
 *
 * Run it after a change to plants, bases, roads or the ground of either world. That the public worlds keep their home, and that
 * no home stands where it must not, is held by tests/world/creatures-arrival-863.test.ts.
 */
import { worldLavaAltitude } from '../shared/params'
import { Arrival } from '../src/world/creatures/arrival'
import { besideResidents } from '../src/world/creatures/cast'
import type { GlacialResidentsHandle } from '../src/world/creatures/glacialFauna'
import { planResidents } from '../src/world/creatures/glacialFauna/residents'
import { iceWorldOf } from '../src/world/creatures/iceFauna'
import { planLeadCrossings } from '../src/world/creatures/iceFauna/leadPenguins'
import { planIceSteps } from '../src/world/creatures/iceFauna/plan'
import { NEAR_FAR, planVolcanicSteps } from '../src/world/creatures/volcanicFauna/plan'
import type { WorldFaunaContext } from '../src/world/creatures/worldFauna'
import { applyPlanet } from '../src/world/planets'
import { seaLevel, snapSeaLevel } from '../src/world/seaLevel'
import { generateTerrain } from '../src/world/terrain/generate'
import { planGlacialFlora } from '../src/world/terrain/glacialFlora/glacialPlacement'
import { glacialFootprint } from '../src/world/terrain/glacialFlora/plantFootprints'
import { LeadKeeper } from '../src/world/terrain/leadKeeper'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { animalGround, firePlants } from '../tests/world/firePlants'

const SEEDS = [41, 373048, 4242, 90210, 1, 2, 7, 13, 77, 1009, 349433, 894493, ...Array.from({ length: 28 }, (_, i) => 5000 + i * 7919)]

/** Runs a plan to its end: what it made, the milliseconds it took, and those of its longest piece. */
function timed<T>(job: Iterator<unknown, T>): { made: T; ms: number; piece: number } {
  const began = performance.now()
  for (let piece = 0, last = began; ;) {
    const step = job.next(), now = performance.now()
    piece = Math.max(piece, now - last)
    if (step.done) return { made: step.value, ms: now - began, piece }
    last = now
  }
}

/** Metres from the start to the home beside it, or nothing, and what the plan took. */
function visit(planet: string, seed: number): { away?: number; ms: number; piece: number } {
  applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), free = animalGround(data)
  if (planet === 'volcanic') {
    const sea = worldLavaAltitude.value, plants = firePlants(sampler, sea), arrival = new Arrival(data, sampler, free, plants)
    const { ms, piece } = timed(planVolcanicSteps(data, (x, z) => sampler.heightAt(x, z), sea, free, arrival, plants)), away = arrival.taken?.away
    return { away: away !== undefined && away <= NEAR_FAR ? away : undefined, ms, piece }
  }
  const keeper = new LeadKeeper()
  keeper.sync(data, 1, true)
  const leads = keeper.plan, plants = planGlacialFlora(sampler).map(glacialFootprint), plans = planResidents(data, sampler, 1, undefined, undefined, plants, leads)
  const { clear } = besideResidents({ data, clear: free } as WorldFaunaContext, { plans } as GlacialResidentsHandle)
  const ice = iceWorldOf(data, sampler, seaLevel(), clear, leads), crossings = planLeadCrossings(ice, leads), arrival = new Arrival(data, sampler, free, plants)
  const { made, ms, piece } = timed(planIceSteps(ice, crossings, arrival, plants))
  return { away: made.files.at(-1)?.near ? arrival.taken?.away : undefined, ms, piece }
}

for (const [who, planet, open] of [["Fire's herd", 'volcanic', 982014], ["Glacial's last file of penguins", 'ice', 526290]] as const) {
  const rows = [open, ...SEEDS].map(seed => ({ seed, ...visit(planet, seed) })), others = rows.slice(1)
  if (process.argv.includes('--rows')) for (const { seed, away, ms, piece } of rows) console.log(`${planet} ${seed}: ${away === undefined ? 'none' : `${away.toFixed(0)} m`}, ${ms.toFixed(1)} ms, longest piece ${piece.toFixed(1)} ms`)
  const slow = rows.reduce((a, b) => b.ms > a.ms ? b : a), long = rows.reduce((a, b) => b.piece > a.piece ? b : a)
  console.log(`${who}: beside the start on ${others.filter(r => r.away !== undefined).length} of ${others.length} worlds, public world ${rows[0].away === undefined ? 'NO' : 'yes'}. Slowest plan ${slow.ms.toFixed(1)} ms (${slow.seed}), longest piece ${long.piece.toFixed(1)} ms (${long.seed}). Reported, never a gate.`)
}
