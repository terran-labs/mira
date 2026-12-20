/**
 * Over the cavern lip: a buggy from rest on the tunnel line, 9.5 m/s in the tunnel, easing to a lip
 * speed over the last `--ease` metres before the lip, then on down the hill. Reports, per lip speed:
 * speed at the lip, pitch and roll extremes after it, the landing, and whether it stays upright.
 *
 *   npx tsx tools/cinema-scout/cave-lip.ts --speeds 9.5,8,7,6,5,4
 */
import * as THREE from 'three/webgpu'
import { loadWorld, headingOf } from './world'
import { parseArgs } from './scout'
import { makeStage } from '../cinema-stunts/sim'

const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: 'volcanic', seed: 7 }), c = w.data.caverns![0]
const pts = [[230.68, -899.17], [234.25, -892.22], [240.55, -891.71], [246.46, -890.29], [252.4, -891.47], [263.59, -889.7], [278.19, -888.25], [289.8, -884.91], [299, -881], [311.88, -875.53], [321.08, -871.62]].map(([x, z]) => ({ x, z }))
const lipX = Number(opt.lipX ?? 299), easeM = Number(opt.ease ?? 10), cruise = Number(opt.cruise ?? 9.5)
const speeds = String(opt.speeds ?? '9.5,8,7,6,5,4').split(',').map(Number)
// With --wings T: press Space (buggy wings) T seconds before reaching the lip's x, timed from a dry run.
const wingsLead = opt.wings !== undefined ? Number(opt.wings) : null
const stage = await makeStage(w, c.centreX, c.centreZ, 300)
const q = new THREE.Quaternion(), F = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3()
const D = 180 / Math.PI
for (const vLip of speeds) {
  let idx = 1, slowAt: number | null = null, lipT: number | null = null, lipV = 0
  let pitchMin = 0, pitchMax = 0, rollMax = 0, minUp = 1, airborne = false, airT = 0, landT = 0
  let land = null as number[] | null
  const lipTime = Number(opt.lipTime ?? 8.28)
  const input = wingsLead !== null ? [{ at: +(lipTime - wingsLead).toFixed(2), code: 'Space', down: true }, { at: +(lipTime - wingsLead + 0.1).toFixed(2), code: 'Space', down: false }] : []
  const s = stage.run({ kind: 'buggy', start: { x: pts[0].x, z: pts[0].z, heading: headingOf(pts[1].x - pts[0].x, pts[1].z - pts[0].z) }, axes: [], input, duration: 16, settle: 0.5 }, (smp, v) => {
    if (smp.x < lipX) return
    if (lipT === null) { lipT = smp.t; lipV = Math.hypot(smp.vx, smp.vz) }
    const b = v.body.rotation(); q.set(b.x, b.y, b.z, b.w)
    F.set(0, 0, -1).applyQuaternion(q); R.set(1, 0, 0).applyQuaternion(q); U.set(0, 1, 0).applyQuaternion(q)
    const pitch = Math.asin(Math.max(-1, Math.min(1, F.y))) * D, roll = Math.atan2(-R.y, U.y) * D
    pitchMin = Math.min(pitchMin, pitch); pitchMax = Math.max(pitchMax, pitch); rollMax = Math.max(rollMax, Math.abs(roll)); minUp = Math.min(minUp, smp.upY)
    if (smp.wheels === 0) { if (!airborne) airT = smp.t; airborne = true }
    else if (airborne && !land) { land = [smp.x, smp.y, smp.z]; landT = smp.t }
  }, (t, v, st) => {
    const p = v.body.translation(), lv = v.body.linvel()
    while (idx < pts.length - 1 && Math.hypot(pts[idx].x - p.x, pts[idx].z - p.z) < 6) idx++
    const tgt = pts[idx], r = v.body.rotation()
    const fx = -2 * (r.x * r.z + r.w * r.y), fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
    let e = headingOf(tgt.x - p.x, tgt.z - p.z) - headingOf(fx, fz); e = Math.atan2(Math.sin(e), Math.cos(e))
    st.x = Math.max(-1, Math.min(1, -e * 2))
    // Along the line toward the lip: cruise, then the lip speed over the last easeM metres.
    const toLip = Math.hypot(lipX - p.x, -881 - p.z)
    const want = p.x < lipX && toLip > easeM ? cruise : vLip
    if (want !== cruise && slowAt === null) slowAt = t
    const sp = Math.hypot(lv.x, lv.z)
    st.y = Math.max(-1, Math.min(1, (want - sp) * 0.5 + (want > 2 ? 0.25 : 0)))
    st.brakes = sp > want + 1.5
  })
  const last = s[s.length - 1]
  const upright = last.upY > 0.8 && minUp > 0.35
  console.log(JSON.stringify({ lipSpeedTarget: vLip, slowDownStartT: slowAt !== null ? +(+slowAt).toFixed(2) : null, lipT: lipT !== null ? +(+lipT).toFixed(2) : null, speedAtLip: +lipV.toFixed(1),
    pitchDeg: [+pitchMin.toFixed(0), +pitchMax.toFixed(0)], rollMaxDeg: +rollMax.toFixed(0), minUp: +minUp.toFixed(2), airborneFromT: airborne ? +airT.toFixed(2) : null,
    landing: land ? { at: land.map(n => +n.toFixed(1)), t: +landT.toFixed(2) } : null, end: [+last.x.toFixed(1), +last.y.toFixed(1), +last.z.toFixed(1)], endUp: +last.upY.toFixed(2), uprightThroughout: upright }))
}
