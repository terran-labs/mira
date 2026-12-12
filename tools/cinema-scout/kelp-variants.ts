// Kelp-lane variants on chosen worlds: how lane length and depth limit change the kelp count.
import { loadWorld } from './world'
import { kelpLane } from './queries'
const worlds = process.argv[2].split(',').map(s => s.split(':')) as [string, string][]
const variants: [string, Record<string, number>][] = [['3-5 m, 50 m', { minDepth: 3, maxDepth: 5, length: 50 }], ['3-5 m, 30 m', { minDepth: 3, maxDepth: 5, length: 30 }], ['3-6 m, 30 m', { minDepth: 3, maxDepth: 6, length: 30 }]]
for (const [kind, seed] of worlds) {
  const w = loadWorld({ kind, seed: Number(seed), params: { 'world.spaceBases': 0 } })
  const row = variants.map(([label, o]) => { const c = kelpLane(w, { clear: 2, reach: 10, hull: 1.3, frond: 1, hour: 12.5, top: 1, ...o })[0]; return c ? `${label}: ${c.metrics.kelpNear} at (${c.place.x}, ${c.place.z}) b${c.bearingDeg}` : `${label}: none` })
  console.log(`${kind} ${seed} | ${row.join(' | ')}`)
}
