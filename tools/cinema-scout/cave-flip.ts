// Where the headless cave drive goes over: position, speed and up through the run.
import { readFileSync } from 'node:fs'
import { loadWorld, headingOf } from './world'
import { makeStage } from '../cinema-stunts/sim'
const r = JSON.parse(readFileSync(process.argv[2], 'utf8')), pts = r.buggy.waypoints.map((p: number[]) => ({ x: p[0], z: p[2] }))
const speed = Number(process.argv[3] ?? 9.5)
const w = loadWorld({ kind: 'volcanic', seed: 7 }), c = w.data.caverns![0]
const st = await makeStage(w, c.centreX, c.centreZ, 300)
let idx = 1
const s = st.run({ kind: 'buggy', start: { x: pts[0].x, z: pts[0].z, heading: headingOf(pts[1].x - pts[0].x, pts[1].z - pts[0].z) }, axes: [], duration: 16, settle: 0.5 }, undefined, (t, v, stt) => {
  const p = v.body.translation(), lv = v.body.linvel()
  while (idx < pts.length - 1 && Math.hypot(pts[idx].x - p.x, pts[idx].z - p.z) < 6) idx++
  const tgt = pts[idx], q = v.body.rotation(), fx = -2 * (q.x * q.z + q.w * q.y), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
  let e = headingOf(tgt.x - p.x, tgt.z - p.z) - headingOf(fx, fz); e = Math.atan2(Math.sin(e), Math.cos(e))
  stt.x = Math.max(-1, Math.min(1, -e * 2)); stt.y = Math.max(-0.5, Math.min(1, (speed - Math.hypot(lv.x, lv.z)) * 0.4 + 0.3))
})
for (const k of s.filter((_, i) => i % 25 === 0)) console.log(k.t.toFixed(1), 'pos', k.x.toFixed(1), k.y.toFixed(1), k.z.toFixed(1), 'ground', w.ground(k.x, k.z).toFixed(1), 'v', Math.hypot(k.vx, k.vz).toFixed(1), 'up', k.upY.toFixed(2))
