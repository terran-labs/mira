// Drop a vehicle onto a point from a height and report where it settles: does a cap hold it?
//   npx tsx tools/cinema-stunts/drop.ts alpine 27 -346.85 218.13 12 [kind]
import { loadWorld } from '../cinema-scout/world'
import { makeStage } from './sim'
const [kind, seed, x, z, clear, vk] = process.argv.slice(2)
const w = loadWorld({ kind, seed: Number(seed) })
const st = await makeStage(w, Number(x), Number(z), 200)
console.log('ground', w.ground(Number(x), Number(z)).toFixed(2), 'mushrooms on stage', st.mushrooms.length)
const s = st.run({ kind: (vk ?? 'buggy') as never, start: { x: Number(x), z: Number(z), heading: 0, clearance: Number(clear) }, axes: [], duration: 3, settle: 0 })
for (const k of s.filter((_, i) => i % 10 === 0)) console.log(k.t.toFixed(1), 'y', k.y.toFixed(2), 'vy', k.vy.toFixed(2), 'up', k.upY.toFixed(2), 'cap', k.onCap, 'tilt', k.capTilt.toFixed(2))
