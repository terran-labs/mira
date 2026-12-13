// Least clearance from the hull to kelp fronds along a capture's traced path (stalk distance less hull half-width and frond spread).
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
const [kind, seed, log, from] = process.argv.slice(2)
const w = loadWorld({ kind, seed: Number(seed) }), sc = scenery(w)
let min = Infinity, at = 0
for (const line of readFileSync(log, 'utf8').split('\n')) {
  const m = line.match(/trace frame (\d+) sub 0 .* body (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/)
  if (!m || Number(m[1]) < Number(from ?? 0)) continue
  for (const k of sc.kelp.near(Number(m[2]), Number(m[4]), 15)) { const d = Math.hypot(k.x - Number(m[2]), k.z - Number(m[4])) - 1.3 - k.girth; if (d < min) { min = d; at = Number(m[1]) } }
}
console.log(`least hull-to-frond clearance ${min.toFixed(2)} m at frame ${at}`)
