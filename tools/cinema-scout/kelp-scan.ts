// The densest kelp lane on every world and seed: runs the kelplane query on each and ranks the best
// lane of each world against all the others. Writes one TSV row a world.
//   npx tsx tools/cinema-scout/kelp-scan.ts out.tsv alpine,archipelago,swamp,desert,badlands 1 40 [--opts json]
import { appendFileSync, writeFileSync } from 'node:fs'
import { loadWorld } from './world'
import { kelpLane } from './queries'
const [out, kindsArg, fromArg, toArg, optsArg] = process.argv.slice(2)
const opts = { minDepth: 3, maxDepth: 5, clear: 2, reach: 10, hull: 1.3, frond: 1, hour: 12.5, top: 1, ...(optsArg ? JSON.parse(optsArg) : {}) }
writeFileSync(out, 'kind\tseed\tscore\tkelpNear\tkelpTall\tx\tz\tbearing\tlaneClear\tminDepth\tmaxDepth\tjellies\tmantas\tsunElev\ttod\tpath\n')
for (const kind of kindsArg.split(',')) for (let seed = Number(fromArg); seed <= Number(toArg); seed++) {
  const w = loadWorld({ kind, seed, params: { 'world.spaceBases': 0 } })
  const c = kelpLane(w, opts)[0]
  if (!c) { appendFileSync(out, `${kind}\t${seed}\t0\n`); continue }
  const m = c.metrics
  appendFileSync(out, [kind, seed, c.score.toFixed(1), m.kelpNear, m.kelpTall, c.place.x, c.place.z, c.bearingDeg, m.laneClear, m.minDepth, m.maxDepth, m.jellies, m.mantas, c.sun.elevationDeg, c.timeOfDay, JSON.stringify(c.path)].join('\t') + '\n')
}
console.log('scan done')
