// The highest ground under straight approaches to a target, by compass course: for a jet's line.
import { loadWorld } from '../cinema-scout/world'
const [tx, tz, from, to, step, len] = process.argv.slice(2).map(Number)
const w = loadWorld({ kind: 'alpine', seed: 7, channel: 'beta', params: { 'world.arrivalCourt': 0 } })
for (let a = from; a <= to; a += step) {
  // Flying on compass a toward the target: start back along -a.
  const ux = Math.sin(a * Math.PI / 180), uz = -Math.cos(a * Math.PI / 180)
  let maxAll = -Infinity, maxLast = -Infinity, at = 0
  for (let d = 0; d <= len; d += 10) { const g = w.ground(tx - ux * d, tz - uz * d); if (g > maxAll) { maxAll = g; at = d } if (d <= 700 && d > 150) maxLast = Math.max(maxLast, g) }
  console.log(`compass ${a}: highest ground ${maxAll.toFixed(0)} m, ${at} m before the target; within 150 to 700 m of it ${maxLast.toFixed(0)} m`)
}
