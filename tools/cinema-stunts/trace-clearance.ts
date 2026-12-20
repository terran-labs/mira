// Kelp, bed and surface clearance along a capture's traced path (`--trace 0-N`), from the world's own layouts.
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
const [kind, seed, log, from, hull] = process.argv.slice(2)
const w = loadWorld({ kind, seed: Number(seed) }), sc = scenery(w), half = Number(hull ?? 1.3), f0 = Number(from ?? 0)
let minK = Infinity, minBed = Infinity, kAt = 0, maxDepth = -Infinity, minDepth = Infinity
for (const line of readFileSync(log, 'utf8').split('\n')) {
  const m = line.match(/trace frame (\d+) sub 0 .* body (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)/)
  if (!m || Number(m[1]) < f0) continue
  const [x, y, z] = [Number(m[2]), Number(m[3]), Number(m[4])]
  for (const k of sc.kelp.near(x, z, 15)) { const d = Math.hypot(k.x - x, k.z - z) - half; if (d < minK) { minK = d; kAt = Number(m[1]) } }
  minBed = Math.min(minBed, y - w.ground(x, z)); const dep = w.liquid(x, z) - y; maxDepth = Math.max(maxDepth, dep); minDepth = Math.min(minDepth, dep)
}
console.log(`from frame ${f0}: kelp clearance ${minK.toFixed(2)} m (frame ${kAt}), bed clearance ${minBed.toFixed(2)} m, depth ${minDepth.toFixed(2)} to ${maxDepth.toFixed(2)} m`)
