// Terrain under the cold-open course and the skydeck's place on the beta world; then a first jet glide.
import { loadWorld } from '../cinema-scout/world'
import { structures } from '../cinema-scout/structures'
import { makeStage } from './sim'
const w = loadWorld({ kind: 'alpine', seed: 7, channel: 'beta', params: { 'bots.count': 0 } })
console.log('bases', structures(w).filter(s => s.kind.startsWith('space')).map(s => `${s.kind} (${s.x.toFixed(0)}, ${s.y.toFixed(0)}, ${s.z.toFixed(0)}) r ${s.radius.toFixed(0)}`).join(' | '))
let row = ''
for (let z = 1300; z >= -400; z -= 100) row += `${z}:${Math.round(w.ground(640, z))} `
console.log('ground along x 640 (z:height):', row)
const st = await makeStage(w, 640, 0, 2500)
const s = st.run({ kind: 'jet', start: { x: 640, z: 1300, heading: 0 }, startY: 520, place: { at: [640, 520, 1300], headingDeg: 0, speed: 65 }, settle: 1,
  axes: [{ at: 0, z: 0.5 }, { at: 0.5, z: 0.3 }], input: [{ at: 0.05, code: 'Space', down: true }, { at: 0.15, code: 'Space', down: false }], duration: 12 })
for (const k of s.filter((_, i) => i % 50 === 0)) console.log(k.t.toFixed(1), 'pos', k.x.toFixed(0), k.y.toFixed(0), k.z.toFixed(0), 'v', Math.hypot(k.vx, k.vy, k.vz).toFixed(1), 'vy', k.vy.toFixed(1), 'up', k.upY.toFixed(2), 'hdg', (k.heading * 180 / Math.PI).toFixed(0))
