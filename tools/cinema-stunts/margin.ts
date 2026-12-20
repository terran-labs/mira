// Map the success region around a solved take: vary throttle and steering trim (and the start along
// the line) and measure each variant's success rate under the solver's perturbations.
//   npx tsx tools/cinema-stunts/margin.ts take.json [trials]
import { readFileSync } from 'node:fs'
import { loadWorld, dirOf } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
import { makeStage, type RunSpec } from './sim'
import { capBounce } from './goals'
import { perturb } from './solve'
const take = JSON.parse(readFileSync(process.argv[2], 'utf8')), trials = Number(process.argv[3] ?? 40)
const f = take.fragment
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed, params: f.world.params })
const caps = scenery(w).mushrooms.filter(m => m.giant)
const cap = caps.reduce((b, m) => (Math.hypot(m.x + 346.8, m.z - 218.1) < Math.hypot(b.x + 346.8, b.z - 218.1) ? m : b))
const goal = capBounce(w, { kind: 'buggy', cap })
const stage = await makeStage(w, cap.x, cap.z, 500)
const base: RunSpec = { kind: 'buggy', start: f.start, axes: f.axes, duration: f.duration }
let seed = 1
const rate = (spec: RunSpec) => {
  let n = 1234567 + seed++ * 7
  const r = () => ((n = (n * 16807) % 2147483647) / 2147483647)
  let ok = 0
  for (let i = 0; i < trials; i++) { const s = perturb(spec, r); if (goal.judge(stage.run(s), s).success) ok++ }
  return ok / trials
}
const variant = (dy: number, dx: number, ds: number): RunSpec => {
  const u = dirOf(f.start.heading)
  return { ...base, start: { ...f.start, x: f.start.x - u.x * ds, z: f.start.z - u.z * ds },
    axes: f.axes.map((k: { x?: number; y?: number }) => ({ ...k, ...(k.y !== undefined && k.y > 0 ? { y: +(k.y + dy).toFixed(3) } : {}), ...(k.x !== undefined && k.x !== 0 ? { x: +(k.x + dx).toFixed(3) } : {}) })) }
}
const rows: { dy: number; dx: number; ds: number; r: number }[] = []
for (const dy of [-0.04, -0.02, 0, 0.02, 0.04]) for (const dx of [-0.01, 0, 0.01]) for (const ds of [0]) { const r = rate(variant(dy, dx, ds)); rows.push({ dy, dx, ds, r }); console.log(`throttle ${(f.axes[0].y + dy).toFixed(2)} trim ${(f.axes[0].x + dx).toFixed(3)}: ${(r * 100).toFixed(0)}%`) }
const best = rows.reduce((a, b) => (b.r > a.r ? b : a))
console.log('best', JSON.stringify(best))
