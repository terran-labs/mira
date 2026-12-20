// Print a take's headless samples over a time window: position, vertical speed, uprightness, cap contact.
//   npx tsx tools/cinema-stunts/window.ts scene.json from to
import { readFileSync } from 'node:fs'
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
const [file, a, b] = process.argv.slice(2)
const sc = JSON.parse(readFileSync(file, 'utf8')), f = sc.fragment ?? sc
const params = Object.fromEntries(Object.entries(f.world.params ?? {}).filter(([k]) => k.startsWith('world.'))) as Record<string, number>
const w = loadWorld({ kind: f.world.planet, seed: f.world.seed, params })
const st = await makeStage(w, f.start.x, f.start.z, 500)
const s = st.run({ kind: f.playerChoice.vehicleKind, start: f.start, axes: f.axes ?? [], input: f.input ?? [], duration: f.duration, settle: f.preroll ?? 1 })
for (const x of s.filter(x => x.t >= Number(a) && x.t <= Number(b))) console.log(x.t.toFixed(2), x.x.toFixed(2), x.y.toFixed(2), x.z.toFixed(2), 'vy', x.vy.toFixed(2), 'up', x.upY.toFixed(2), x.onCap ? 'CAP' : '')
