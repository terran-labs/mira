/**
 * Cave drive report: every wheeled vehicle driven into every cave mouth on every swept world, at
 * that world's own gravity (#705, #720). It reports and does not block a release: the blocking
 * test (tests/vehicles2/cave-drive-through-705.test.ts) holds one cave of each kind at three
 * gravities, and this repeats the same drive across 14 worlds, which takes minutes (#933).
 *
 *   npx tsx tools/cave-drive-report.ts                 Markdown to stdout, every world
 *   npx tsx tools/cave-drive-report.ts alpine 373048   one world
 *
 * Run it after a change to cave placement, aprons, approaches or a vehicle's size or suspension.
 * It exits 1 when any vehicle stopped short of a mouth, so a script can notice; nothing in the
 * release path runs it.
 */
import '../src/world/terrain/settings'
import { initPhysics } from '../src/core/physics'
import { ALL_WORLDS, VEHICLES, faultsFor, worldMouths } from '../tests/vehicles2/caveDriveScenarios'

await initPhysics()

const [planet, seed] = process.argv.slice(2)
const worlds = planet ? ([[planet, Number(seed ?? 7)]] as const) : ALL_WORLDS
let stopped = 0
console.log('| World | Gravity | Mouths | Drives | Stopped short | Seconds |')
console.log('| --- | --- | --- | --- | --- | --- |')
const detail: string[] = []
for (const [p, s] of worlds) {
  const t = Date.now()
  const { mouths, gravity } = worldMouths(p, s)
  const faults = faultsFor(mouths, gravity)
  stopped += faults.length
  detail.push(...faults)
  console.log(`| ${p} ${s} | ${gravity} | ${mouths.length} | ${mouths.length * VEHICLES.length} | ${faults.length} | ${((Date.now() - t) / 1000).toFixed(0)} |`)
}
console.log('')
for (const line of detail) console.log(`- ${line}`)
if (!detail.length) console.log('Every vehicle drove in through every mouth.')
process.exit(stopped ? 1 : 0)
