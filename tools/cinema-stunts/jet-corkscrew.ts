/**
 * The cold-open corkscrew: cruise on a course with a visible flame, full throttle on a cue, an eased half
 * roll to inverted, a pull from inverted straight down at a target, then a steep dive held on the target
 * while rolling at a slow constant rate (clockwise from behind: +x, the D key). All times are game
 * seconds on the capture's timeline (a scene's axes and keys run on simulated time).
 *
 * Searched: the start distance along the course (the dive centred on the target) and the lowest start
 * height that keeps `--agl` metres over the ground at the end.
 *
 *   npx tsx tools/cinema-stunts/jet-corkscrew.ts --heading -130 --target 614,40,-219 --rate 36 --out take.json
 */
import { writeFileSync } from 'node:fs'
import * as THREE from 'three/webgpu'
import { loadWorld, dirOf } from '../cinema-scout/world'
import { parseArgs, worldParams } from '../cinema-scout/scout'
import { bake } from './bake'
import { makeStage, type AxisKey, type RunSpec, type Sample } from './sim'

const { opt } = parseArgs(process.argv.slice(2))
const D2R = Math.PI / 180, smooth = (u: number) => { const c = Math.min(1, Math.max(0, u)); return c * c * (3 - 2 * c) }
const w = loadWorld({ kind: String(opt.world ?? 'alpine'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'production' ? 'production' : 'beta', params: worldParams(opt.param as string[] | undefined) })
const target = String(opt.target ?? '614,40,-219').split(',').map(Number) as [number, number, number]
const headingDeg = Number(opt.heading ?? -130), h = headingDeg * D2R, u = dirOf(h)
// --G g: the beats' game times under a clock of rate g to film 10.76, a smoothstep to 1.0 at 23.55,
// then 1.0 (film 0 at game 2.33): the throttle at 10.76, the roll at 19.29, the pull at 23.55, the end 28.19.
const beatsFromG = (G: number) => {
  const T0 = 2.33, a = 10.76, b = 23.55, Tr = b - a, ramp = (u: number) => Tr * (G * u + (1 - G) * (u ** 3 - u ** 4 / 2))
  const g = (f: number) => (f <= a ? T0 + G * f : f <= b ? T0 + G * a + ramp((f - a) / Tr) : T0 + G * a + ramp(1) + (f - b))
  return { throttle: g(10.76), roll: g(19.29), pull: g(23.55), end: g(28.19), g }
}
const GB = opt.G !== undefined ? beatsFromG(Number(opt.G)) : null
const T = { throttle: GB?.throttle ?? Number(opt.throttleAt ?? 7.167), roll: GB?.roll ?? Number(opt.rollAt ?? 12.393), rollTime: Number(opt.rollTime ?? 2.2), pull: GB?.pull ?? Number(opt.pullAt ?? 16.436), pullTime: Number(opt.pullTime ?? 1.4), end: GB?.end ?? Number(opt.end ?? 21.076) }
if (GB) console.error(`beats in game seconds under G ${opt.G}: throttle ${T.throttle.toFixed(3)}, roll ${T.roll.toFixed(3)}, pull ${T.pull.toFixed(3)}, end ${T.end.toFixed(3)}`)
// --trackD d1,d2,d3,d4: metres along the heading from the start wanted at the throttle, roll, pull and end;
// after the throttle step (full for --flame seconds) the throttle tracks them. Without it, full throttle.
const trackD = opt.trackD ? String(opt.trackD).split(',').map(Number) : null, flame = Number(opt.flame ?? 1.5)
// --remain r0,r1,r2,r3,r4: metres still to go to the target along the heading at film 0 (game 2.33),
// the throttle, the roll, the pull and the end; the throttle tracks them after the step, and the
// search scores the misses. Takes the place of --trackD (which counts from the placement).
const remain = opt.remain ? String(opt.remain).split(',').map(Number) : null
const remainTimes = () => [2.33, T.throttle, T.roll, T.pull, T.end]
const cruise = Number(opt.cruise ?? 0.35), rateDeg = Number(opt.rate ?? 36), brakeDive = Boolean(opt.airbrake), aglEnd = Number(opt.agl ?? 100)
const stage = await makeStage(w, target[0], target[2], 3000)

const rollAlt = Number(opt.rollAlt ?? NaN), descend = Number.isFinite(rollAlt), descentFrom = Number(opt.descentFrom ?? 1)
// --pullAlt: after the roll, descend (inverted) from rollAlt to this by the pull, e.g. below the cloud
// deck so the dive is clear; --diveZ: the throttle in the dive (default full), to end the dive higher.
const pullAlt = Number(opt.pullAlt ?? rollAlt), diveZ = opt.diveZ !== undefined ? Number(opt.diveZ) : null
let descentStart = { y: 0 }
// --altKeys "film:alt,...": the wanted height before the roll, through these keys (film times under
// --G, eased between them) in place of the single ease from the start height to rollAlt.
const altKeys = opt.altKeys && GB ? String(opt.altKeys).split(',').map(k => { const [f, a] = k.split(':').map(Number); return [GB.g(f), a] as [number, number] }) : null
const altAt = (t: number) => {
  if (altKeys) {
    if (t <= altKeys[0][0]) return altKeys[0][1]
    for (let i = 1; i < altKeys.length; i++) if (t <= altKeys[i][0]) { const [t0, a0] = altKeys[i - 1], [t1, a1] = altKeys[i]; return a0 + (a1 - a0) * smooth((t - t0) / (t1 - t0)) }
    return altKeys[altKeys.length - 1][1]
  }
  return descentStart.y - (descentStart.y - rollAlt) * smooth((t - descentFrom) / (T.roll - descentFrom))
}
function fly(start: { x: number; y: number; z: number }, speed: number) {
  descentStart = { y: start.y }
  const q = new THREE.Quaternion(), F = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3(), Dv = new THREE.Vector3(), E = new THREE.Vector3(), W = new THREE.Vector3()
  let prevPhi = 0, phiU = 0, prevPitchErr = 0, prevYawErr = 0, corkFrom = -1
  const rec: { t: number; x: number; y: number; z: number; w: number; brakes: boolean }[] = []
  const att: { t: number; pitch: number; rollRate: number; alt: number; agl: number; aim: number }[] = []
  const spec: RunSpec = {
    kind: 'jet', start: { x: start.x, z: start.z, heading: h }, startY: start.y, settle: 1, fps: 50,
    place: { at: [start.x, start.y, start.z], headingDeg, speed }, axes: [], input: [{ at: 0.05, code: 'Space', down: true }, { at: 0.15, code: 'Space', down: false }],
    duration: T.end + 0.1, wind: { epochMs: Date.UTC(2026, 11, 9) },
  }
  // The game applies axes once a recorded frame (50 fps here), so the pilot decides once a frame and
  // holds its commands between frames; otherwise the closed loop steers at the physics rate and its
  // baked replay drifts from it.
  let lastFrame = -1, hold = { x: 0, y: 0, z: 0, w: 0, brakes: false }
  const samples = stage.run(spec, undefined, (t, v, st) => {
    const frame = Math.floor(t * 50 + 1e-6)
    if (frame === lastFrame) { Object.assign(st, hold); return }
    lastFrame = frame
    const b = v.body.rotation(), pos = v.body.translation(), av = v.body.angvel()
    q.set(b.x, b.y, b.z, b.w); F.set(0, 0, -1).applyQuaternion(q); R.set(1, 0, 0).applyQuaternion(q); U.set(0, 1, 0).applyQuaternion(q)
    W.set(av.x, av.y, av.z)
    const rollRate = W.dot(F) / D2R  // positive: rolling right (clockwise seen from behind, along the nose)
    const phi = Math.atan2(-R.y, U.y); let dphi = phi - prevPhi; dphi -= Math.round(dphi / (2 * Math.PI)) * 2 * Math.PI; phiU += dphi; prevPhi = phi
    const toT = Dv.set(target[0] - pos.x, target[1] - pos.y, target[2] - pos.z).normalize().clone()
    // Where the nose should point: on course and level, then from the pull, eased onto the target.
    const lat = (pos.x - target[0]) * -u.z + (pos.z - target[2]) * u.x
    const corr = Math.max(-0.25, Math.min(0.25, lat * 0.004))
    // Before the roll: a gentle descent along an eased altitude profile (y0 down to --rollAlt by the roll),
    // flown as a small, steady flight-path angle; after it, level (inverted) until the pull.
    let gamma = 0
    if (descend) {
      const altT = altAt(t)
      const vNow = Math.max(30, Math.hypot(v.body.linvel().x, v.body.linvel().z))
      const slope = (altAt(t + 0.1) - altAt(t - 0.1)) / 0.2
      gamma = Math.max(-Number(opt.maxSink ?? 0.35), Math.min(0.15, (slope + (altT - pos.y) * 0.4) / vNow))
      if (t >= T.roll) {
        // The wanted height eases from rollAlt to pullAlt between the roll's end and the pull.
        const e = smooth((t - T.roll - T.rollTime) / Math.max(0.1, T.pull - T.roll - T.rollTime))
        const wantY = rollAlt + (pullAlt - rollAlt) * e, wantY2 = rollAlt + (pullAlt - rollAlt) * smooth((t + 0.2 - T.roll - T.rollTime) / Math.max(0.1, T.pull - T.roll - T.rollTime))
        const vNow2 = Math.max(30, Math.hypot(v.body.linvel().x, v.body.linvel().z))
        gamma = Math.max(-0.35, Math.min(0.1, ((wantY2 - wantY) / 0.2 + (wantY - pos.y) * 0.5) / vNow2))
      }
    }
    const lv0 = new THREE.Vector3(u.x - corr * -u.z, 0, u.z - corr * u.x).normalize()
    const level = new THREE.Vector3(lv0.x * Math.cos(gamma), Math.sin(gamma), lv0.z * Math.cos(gamma))
    const k = t < T.pull ? 0 : smooth((t - T.pull) / T.pullTime)
    const want = level.clone().lerp(toT, k).normalize()
    E.crossVectors(F, want)
    const pitchErr = E.dot(R), yawErr = E.dot(U)
    const qd = (pitchErr - prevPitchErr) * 50; prevPitchErr = pitchErr
    st.y = Math.max(-1, Math.min(1, -(pitchErr * 3 + qd * 0.25)))
    // Roll: a small coordinated bank to hold the course before the roll; the half roll eased to inverted;
    // in the dive, a slow constant rate eased in (once the nose is near the target).
    let x = 0
    if (t < T.roll) x = Math.max(-1, Math.min(1, (Math.max(-0.3, Math.min(0.3, -yawErr * 3)) - phiU) * 1.6 - dphi * 50 * 0.12))
    else if (t < T.pull + T.pullTime * 0.7) {
      const phiT = Math.PI * smooth((t - T.roll) / T.rollTime)
      x = Math.max(-1, Math.min(1, (phiT - phiU) * 1.6 - (dphi * 50 - Math.PI / T.rollTime * (t < T.roll + T.rollTime ? 1.5 : 0)) * 0.12))
    } else {
      if (corkFrom < 0) corkFrom = t
      const rate = rateDeg * smooth((t - corkFrom) / 0.8)
      x = Math.max(-1, Math.min(1, rate / 120 + (rate - rollRate) * 0.01))
    }
    st.x = x
    // Rudder on the yaw error in the dive (keeps the nose on the target as it rolls).
    const yd = (yawErr - prevYawErr) * 50; prevYawErr = yawErr
    st.w = t >= T.pull ? Math.max(-1, Math.min(1, -(yawErr * 3 + yd * 0.2))) : 0
    st.z = t < T.throttle ? cruise : cruise + (1 - cruise) * smooth((t - T.throttle) / 0.6)
    if (diveZ !== null && t >= T.pull) st.z = 1 + (diveZ - 1) * smooth((t - T.pull) / 0.6)
    if (remain && t >= T.throttle + flame && t < T.pull) {
      const kt = remainTimes(), tt = Math.min(T.end, t + 0.5)
      let i = 0; while (i < kt.length - 2 && tt > kt[i + 1]) i++
      const want = remain[i] + (remain[i + 1] - remain[i]) * Math.max(0, Math.min(1, (tt - kt[i]) / (kt[i + 1] - kt[i])))
      const left = (target[0] - pos.x) * u.x + (target[2] - pos.z) * u.z
      const blend = smooth((t - T.throttle - flame) / 1.0)
      st.z = st.z * (1 - blend) + Math.max(0.15, Math.min(1, 0.55 + (left - want) * 0.04)) * blend
    }
    if (trackD && t >= T.throttle + flame && t < T.pull) {
      // The wanted distance along the heading at t + 0.5 s, piecewise linear through the beats.
      const kt = [T.throttle, T.roll, T.pull, T.end], tt = Math.min(T.end, t + 0.5)
      let i = 0; while (i < kt.length - 2 && tt > kt[i + 1]) i++
      const want = trackD[i] + (trackD[i + 1] - trackD[i]) * Math.max(0, Math.min(1, (tt - kt[i]) / (kt[i + 1] - kt[i])))
      const along = (pos.x - start.x) * u.x + (pos.z - start.z) * u.z
      const blend = smooth((t - T.throttle - flame) / 1.0)
      st.z = st.z * (1 - blend) + Math.max(0.15, Math.min(1, 0.55 + (want - along) * 0.04)) * blend
    }
    st.brakes = brakeDive && t >= T.pull + T.pullTime
    hold = { x: st.x, y: st.y, z: st.z, w: st.w, brakes: st.brakes }
    rec.push({ t: frame / 50, x: st.x, y: st.y, z: st.z, w: st.w, brakes: st.brakes })
    const ground = w.ground(pos.x, pos.z)
    att.push({ t, pitch: Math.asin(Math.max(-1, Math.min(1, F.y))) / D2R, rollRate, alt: pos.y, agl: pos.y - ground, aim: Math.acos(Math.max(-1, Math.min(1, F.dot(toT)))) / D2R })
  })
  return { samples, rec, att, spec }
}

/** Metres off the wanted along-track distances (--trackD) at the beats, summed; 0 without --trackD. */
function trackErr(f: ReturnType<typeof fly>, start: { x: number; z: number }) {
  if (remain) {
    const at = (tt: number) => f.samples.reduce((b, x) => (Math.abs(x.t - tt) < Math.abs(b.t - tt) ? x : b), f.samples[0])
    return remainTimes().reduce((e, tt, i) => { const p = at(tt); return e + Math.abs((target[0] - p.x) * u.x + (target[2] - p.z) * u.z - remain[i]) }, 0)
  }
  if (!trackD) return 0
  const at = (tt: number) => f.samples.reduce((b, x) => (Math.abs(x.t - tt) < Math.abs(b.t - tt) ? x : b), f.samples[0])
  return [T.throttle, T.roll, T.pull, T.end].reduce((e, tt, i) => { const p = at(tt); return e + Math.abs((p.x - start.x) * u.x + (p.z - start.z) * u.z - trackD[i]) }, 0)
}

function judge(f: ReturnType<typeof fly>) {
  const dive = f.att.filter(a => a.t >= T.pull + T.pullTime)
  const endA = f.att[f.att.length - 1]
  const cork = dive.filter(a => a.t >= T.pull + T.pullTime + 0.9)
  const rates = cork.map(a => a.rollRate)
  const at = (tt: number) => f.att.reduce((b, a) => (Math.abs(a.t - tt) < Math.abs(b.t - tt) ? a : b), f.att[0])
  return {
    altAtRoll: +at(T.roll).alt.toFixed(0), altAtPull: +at(T.pull).alt.toFixed(0), maxAlt: +Math.max(...f.att.map(a => a.alt)).toFixed(0),
    endAgl: +endA.agl.toFixed(0), minAgl: +Math.min(...f.att.filter(a => a.t > 1).map(a => a.agl)).toFixed(0), endPitch: +endA.pitch.toFixed(0), endAim: +endA.aim.toFixed(1),
    diveMeanPitch: +(dive.reduce((s, a) => s + a.pitch, 0) / Math.max(1, dive.length)).toFixed(0), diveMaxAim: +Math.max(...dive.map(a => a.aim)).toFixed(1),
    rollRate: rates.length ? [+Math.min(...rates).toFixed(0), +Math.max(...rates).toFixed(0)] : null, reversals: rates.filter(r => r < 0).length,
    endSpeed: +Math.hypot(f.samples[f.samples.length - 1].vx, f.samples[f.samples.length - 1].vy, f.samples[f.samples.length - 1].vz).toFixed(0),
  }
}

// Search: start distance (the dive centred: the aim at the end) and the lowest start height with the margin.
let speed = Number(opt.speed ?? 75)
const speeds = opt.speedFrom !== undefined ? Array.from({ length: Math.round((Number(opt.speedTo) - Number(opt.speedFrom)) / Number(opt.speedStep ?? 2)) + 1 }, (_, i) => Number(opt.speedFrom) + i * Number(opt.speedStep ?? 2)) : [speed]
type Found = { y0: number; dist: number; speed: number; f: ReturnType<typeof fly>; j: ReturnType<typeof judge> }
let best = null as Found | null
for (let y0 = Number(opt.y ?? opt.yFrom ?? 380); y0 <= Number(opt.y ?? opt.yTo ?? 800); y0 += 20) {
  let bestD = null as Found | null
  for (const sp of speeds) for (let dist = Number(opt.distFrom ?? 700); dist <= Number(opt.distTo ?? 2200); dist += Number(opt.distStep ?? 25)) {
    const s = { x: target[0] - u.x * dist, y: y0, z: target[2] - u.z * dist }
    const f = fly(s, sp), j = judge(f)
    if (j.minAgl < 20) continue
    const te = trackErr(f, s)
    const sc = (jj: typeof j, e: number) => jj.endAim + jj.diveMaxAim * 0.3 + Math.max(0, jj.endPitch + 70) * 2 + Math.max(0, aglEnd - jj.endAgl) * 0.5 + e * 0.5
    if (!bestD || sc(j, te) < sc(bestD.j, trackErr(bestD.f, { x: target[0] - u.x * bestD.dist, z: target[2] - u.z * bestD.dist }))) bestD = { y0, dist, speed: sp, f, j }
  }
  if (bestD) console.error(`start ${y0} m: best distance ${bestD.dist} m, end ${bestD.j.endAgl} m over ground, aim ${bestD.j.endAim} deg, pitch ${bestD.j.endPitch}, roll rate ${JSON.stringify(bestD.j.rollRate)}`)
  if (bestD && bestD.j.endAgl >= aglEnd && bestD.j.endAim < 12 && bestD.j.endPitch <= -65) { best = bestD; break }
  if (opt.y !== undefined && bestD) { best = bestD; console.error('  (fixed start height: reporting the best even if it misses a criterion)'); break }
}
if (!best) { console.log(JSON.stringify({ error: 'no start height in range clears with the margin' })); process.exit(1) }
speed = best.speed
const axes = bake(best.f.rec)
{
  // Check the bake: the eased keys against the recorded commands at every step.
  // @ts-expect-error: untyped .mjs
  const { axesAt } = await import('../lib/cinema-scene.mjs')
  let worst = { d: 0, t: 0, k: '' }
  for (const r of best.f.rec) { const a = axesAt(axes, Math.floor(r.t * 50 + 1e-6) / 50); for (const k of ['x', 'y', 'z', 'w'] as const) { const d = Math.abs((a[k] ?? 0) - r[k]); if (d > worst.d) worst = { d, t: r.t, k } } }
  console.error(`bake check: largest difference ${worst.d.toFixed(4)} on ${worst.k} at ${worst.t.toFixed(2)} s`)
}
const input = [...best.f.spec.input!, ...(brakeDive ? [{ at: +(T.pull + T.pullTime).toFixed(3), code: 'ShiftLeft', down: true }] : [])]
const spec = { ...best.f.spec, axes, input }
const replay = stage.run(spec)
const trace = best.f.att.filter(a => a.t >= T.roll - 0.01 && Math.abs(a.t * 4 - Math.round(a.t * 4)) < 0.011).map(a => ({ t: +a.t.toFixed(2), pitch: +a.pitch.toFixed(0), rollRate: +a.rollRate.toFixed(0), alt: +a.alt.toFixed(0), agl: +a.agl.toFixed(0), aimDeg: +a.aim.toFixed(1) }))
const last = replay[replay.length - 1]
const out = {
  fragment: { channel: w.spec.channel, world: { planet: w.spec.kind, seed: w.spec.seed, vehicle: 'jet', params: { 'bots.count': 0, ...w.spec.params } }, lead: Number(opt.lead ?? 2.33),
    input, axes, bots: { bots: 0, player: true, end: 0.5, cues: [{ t: 0, bot: 'player', place: { at: [+(target[0] - u.x * best.dist).toFixed(1), best.y0, +(target[2] - u.z * best.dist).toFixed(1)], heading: headingDeg, speed } }] } },
  report: { startHeight: best.y0, startDistance: best.dist, placeSpeed: best.speed, remainAt: remain ? (() => { const at = (tt: number) => replay.reduce((b, x) => (Math.abs(x.t - tt) < Math.abs(b.t - tt) ? x : b), replay[0]); return remainTimes().map((tt, i) => ({ game: +tt.toFixed(3), remain: +((target[0] - at(tt).x) * u.x + (target[2] - at(tt).z) * u.z).toFixed(1), want: remain[i], speed: +Math.hypot(at(tt).vx, at(tt).vy, at(tt).vz).toFixed(1), alt: +at(tt).y.toFixed(0) })) })() : null,
    trackAt: trackD ? (() => { const st0 = { x: target[0] - u.x * best!.dist, z: target[2] - u.z * best!.dist }, at = (tt: number) => replay.reduce((b, x) => (Math.abs(x.t - tt) < Math.abs(b.t - tt) ? x : b), replay[0]); return [T.throttle, T.roll, T.pull, T.end].map((tt, i) => ({ game: +tt.toFixed(3), along: +((at(tt).x - st0.x) * u.x + (at(tt).z - st0.z) * u.z).toFixed(1), want: trackD[i], speed: +Math.hypot(at(tt).vx, at(tt).vy, at(tt).vz).toFixed(1) })) })() : null, judged: best.j, bakedEnd: { x: +last.x.toFixed(0), y: +last.y.toFixed(0), z: +last.z.toFixed(0), agl: +(last.y - w.ground(last.x, last.z)).toFixed(0) }, trace,
    notes: `times in game seconds; roll clockwise from behind = +x (D key); corkscrew ${rateDeg} deg/s eased in` },
}
console.log(JSON.stringify(out.report, null, 1))
if (opt.out) writeFileSync(String(opt.out), JSON.stringify(out, null, 2))
