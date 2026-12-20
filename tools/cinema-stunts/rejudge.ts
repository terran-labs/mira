// Judge an existing cap take again with the current goal: what really happens at the cap.
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
import { makeStage } from './sim'
import { capBounce } from './goals'
const t = JSON.parse(readFileSync(process.argv[2], 'utf8')), f = t.fragment ?? t
const [cx, cz] = process.argv[3].split(',').map(Number)
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed })
const cap = scenery(w).mushrooms.filter(m => m.giant).reduce((b, m) => (Math.hypot(m.x - cx, m.z - cz) < Math.hypot(b.x - cx, b.z - cz) ? m : b))
const st = await makeStage(w, cap.x, cap.z, 500), goal = capBounce(w, { kind: f.playerChoice.vehicleKind, cap })
const spec = { kind: f.playerChoice.vehicleKind, start: f.start, axes: f.axes, input: f.input, duration: f.duration }
console.log(JSON.stringify(goal.judge(st.run(spec), spec as never)))
