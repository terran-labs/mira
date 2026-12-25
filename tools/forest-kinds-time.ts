/**
 * Generation time of fresh Alpine worlds (#1044), for a before and after on a quiet machine.
 *
 *   npx tsx tools/forest-kinds-time.ts <seed> [<seed> ...]
 *
 * Each world is built three times; the least processor time and the least forest pass are printed,
 * with the machine's load, so a loaded run is seen for what it is. It reports and never judges.
 */
import { cpus, loadavg } from 'node:os'
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { generateTerrain } from '../src/world/terrain/generate'

const seeds = process.argv.slice(2).map(Number).filter(Number.isFinite)
const once = (seed: number) => {
  applyPlanet('alpine', seed, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  const before = process.cpuUsage()
  const data = generateTerrain(seed, currentTerrainSettings())
  const used = process.cpuUsage(before)
  return { total: (used.user + used.system) / 1000, forest: data.timings.forest as number, trees: data.trees.length / 5 }
}
// One throwaway build, so the first world is not the engine warming up.
once(seeds[0])
console.log(`load before ${loadavg()[0].toFixed(1)} on ${cpus().length} cores`)
for (const seed of seeds) {
  const runs = [once(seed), once(seed), once(seed)]
  console.log(`alpine ${seed} trees ${runs[0].trees} world ${Math.min(...runs.map(r => r.total)).toFixed(0)} ms forest pass ${Math.min(...runs.map(r => r.forest)).toFixed(0)} ms`)
}
console.log(`load after ${loadavg()[0].toFixed(1)} on ${cpus().length} cores`)
