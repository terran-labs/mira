// Why a cap take fails under the solver's perturbations: count each unmet condition.
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
import { makeStage } from './sim'
import { capBounce } from './goals'
import { perturb } from './solve'
const t = JSON.parse(readFileSync(process.argv[2], 'utf8')), f = t.fragment, trials = Number(process.argv[3] ?? 30)
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed })
const cap = scenery(w).mushrooms.filter(m => m.giant).reduce((b, m) => (Math.hypot(m.x + 346.8, m.z - 218.1) < Math.hypot(b.x + 346.8, b.z - 218.1) ? m : b))
const st = await makeStage(w, cap.x, cap.z, 500), goal = capBounce(w, { kind: 'buggy', cap })
let n = 99; const r = () => ((n = (n * 16807) % 2147483647) / 2147483647)
const why: Record<string, number> = {}
const spec = { kind: 'buggy' as const, start: f.start, axes: f.axes, duration: f.duration }
for (let i = 0; i < trials; i++) {
  const s = perturb(spec, r), v = goal.judge(st.run(s), s), nn = v.notes as Record<string, number | boolean>
  const k = v.success ? 'success' : [!nn.touchedCapTop && 'no top contact', nn.touchedCapTop && (nn.reboundVy as number) <= 0.8 && 'no rebound', (nn.capSwayDeg as number) <= 3 && 'no sway', (nn.closest as number) >= cap.cap * 0.7 && 'off centre', (nn.minUp as number) <= 0.6 && 'tipped past 0.6', (nn.finalUp as number) <= 0.85 && 'not upright at end'].filter(Boolean).join(' + ')
  why[k] = (why[k] ?? 0) + 1
}
console.log(JSON.stringify(why, null, 1))
