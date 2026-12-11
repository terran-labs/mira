/**
 * Cold-open jet: glide, throttle up, roll inverted, pull into a dive toward a target, all on cue.
 *
 * A closed-loop attitude pilot flies the shot in the headless stage, applying its controls once a
 * recorded frame as the capture does; its commands are baked into axis keys at frame times, and
 * the baked take is run open-loop and checked. The start (along the course) and the `place` speed
 * are searched so the jet is at `--speed0` on frame 0 and the dive, aimed at the target, is at
 * `--diveDeg` when established.
 *
 *   npx tsx tools/cinema-stunts/jet-dive.ts --world alpine --seed 7 --channel beta --x 640 --y 520 \
 *        --target 614,40,-219 --out take.json
 */
import { writeFileSync } from 'node:fs'
import * as THREE from 'three/webgpu'
import { loadWorld, type World } from '../cinema-scout/world'
import { parseArgs, worldParams } from '../cinema-scout/scout'
import { makeStage, type AxisKey, type RunSpec, type Sample } from './sim'

const D2R = Math.PI / 180
const smooth = (u: number) => { const c = Math.min(1, Math.max(0, u)); return c * c * (3 - 2 * c) }

export interface Cues { pullAt?: number; throttleAt: number; throttleRamp: number; rollAt: number; rollTime: number; pullTime: number; rollBackTime: number; diveAt: number; cut: number }
export interface JetPlan { rudder?: number; finalYawGain?: number; finalBank?: number; aimEarly?: boolean; wind?: { epochMs: number }; heading: number; alongZ: boolean; lead: number; fps: number; glideThrottle: number; diveDeg: number; diveThrottle?: number; target: [number, number, number]; x0: number; cues: Cues }

/** Fly the shot closed-loop from `place`; returns samples and the per-frame commands. */
function fly(stage: Awaited<ReturnType<typeof makeStage>>, w: World, p: JetPlan, placeZ: number, placeY: number, speed: number) {
  const q = new THREE.Quaternion(), F = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3(), D = new THREE.Vector3(), E = new THREE.Vector3()
  const c = p.cues, frame = 1 / p.fps
  let lastFrame = -1, cmd = { x: 0, y: 0, z: p.glideThrottle, w: 0 }, prevPhi = 0, phiUnwrap = 0, prevPitchErr = 0, prevPhiT = 0
  const rec: { t: number; x: number; y: number; z: number; w: number }[] = []
  const spec: RunSpec = {
    kind: 'jet', start: { x: p.x0, z: placeZ, heading: p.heading * D2R }, startY: placeY, settle: 1, fps: p.fps,
    place: { at: [p.x0, placeY, placeZ], headingDeg: p.heading, speed },
    axes: [], input: [{ at: 0.05, code: 'Space', down: true }, { at: 0.15, code: 'Space', down: false }], duration: p.lead + c.cut + 0.2,
    ...(p.wind ? { wind: p.wind } : {}),
  }
  const samples = stage.run(spec, undefined, (t, v, st) => {
    const fi = Math.floor(t / frame + 1e-6)
    if (fi !== lastFrame) {
      lastFrame = fi
      const f = t - p.lead
      const b = v.body.rotation(), pos = v.body.translation()
      q.set(b.x, b.y, b.z, b.w)
      F.set(0, 0, -1).applyQuaternion(q); R.set(1, 0, 0).applyQuaternion(q); U.set(0, 1, 0).applyQuaternion(q)
      // Bank, unwrapped so a roll through 180 deg counts on.
      const phi = Math.atan2(-R.y, U.y)
      let dphi = phi - prevPhi; dphi -= Math.round(dphi / (2 * Math.PI)) * 2 * Math.PI
      phiUnwrap += dphi; prevPhi = phi
      // Where the nose should point: level on course (x held, heading 0) before the dive, then
      // eased to `diveDeg` nose-down, then aimed at the target.
      const toT = new THREE.Vector3(p.target[0] - pos.x, p.target[1] - pos.y, p.target[2] - pos.z).normalize()
      let pitchT = Math.atan2(F.y, Math.hypot(F.x, F.z)) * 0 // level by default
      const pullStart = c.pullAt ?? c.rollAt + c.rollTime
      if (f >= pullStart) pitchT = -p.diveDeg * D2R * smooth((f - pullStart) / c.pullTime)
      // The course: along the heading, with a small correction back to x0 (courses run along z).
      // The course: the line along the heading through the target (or x = x0 for courses along z),
      // with a small correction back onto it.
      const ux = -Math.sin(p.heading * D2R), uz = -Math.cos(p.heading * D2R), nx = -uz, nz = ux
      const lateral = p.alongZ ? (pos.x - p.x0) * Math.sign(nx || 1) : (pos.x - p.target[0]) * nx + (pos.z - p.target[2]) * nz
      const corr = Math.max(-0.25, Math.min(0.25, lateral * 0.004))
      const hx = ux - corr * nx, hz = uz - corr * nz, hl = Math.hypot(hx, hz)
      D.set(hx / hl * Math.cos(pitchT), Math.sin(pitchT), hz / hl * Math.cos(pitchT))
      const aimFrom = p.aimEarly ? c.rollAt + c.rollTime + c.pullTime * 0.5 : c.diveAt - 0.8
      if (f >= aimFrom) {
        const k = smooth((f - aimFrom) / Math.max(0.8, c.diveAt - aimFrom))
        D.lerp(toT, k).normalize()
      }
      E.crossVectors(F, D)
      const pitchErr = E.dot(R), yawErr = E.dot(U)
      // Bank wanted: level, with a small coordinated bank to turn onto the course; the scripted roll
      // (to inverted, then on round to upright) overrides it.
      let phiT = Math.max(-25 * D2R, Math.min(25 * D2R, -yawErr * 3))
      const rollBackAt = pullStart + c.pullTime * 0.75
      if (f >= c.rollAt) {
        phiT = Math.PI * smooth((f - c.rollAt) / c.rollTime)
        // After the roll is complete: a firmer coordinated turn to bring the nose (the camera's line) onto the target.
        const yg = p.finalYawGain ?? 3, yc = (p.finalBank ?? 25) * D2R
        if (f >= rollBackAt) phiT = Math.PI + Math.PI * smooth((f - rollBackAt) / c.rollBackTime) + (f > rollBackAt + c.rollBackTime ? Math.max(-yc, Math.min(yc, -yawErr * yg)) : 0)
      }
      const rollRate = (phiT - prevPhiT) / frame; prevPhiT = phiT
      const phiDot = dphi / frame
      cmd.x = Math.max(-1, Math.min(1, (phiT - phiUnwrap) * 1.6 + (rollRate - phiDot) * 0.12))
      const qDot = (pitchErr - prevPitchErr) / frame; prevPitchErr = pitchErr
      cmd.y = Math.max(-1, Math.min(1, -(pitchErr * 3.0 + qDot * 0.25)))
      // Rudder on the nose's yaw error once the roll is done (the camera follows the nose).
      cmd.w = p.rudder && f > c.rollAt + c.rollTime + c.pullTime * 0.75 + c.rollBackTime ? Math.max(-1, Math.min(1, yawErr * p.rudder)) : 0
      cmd.z = f < c.throttleAt ? p.glideThrottle : p.glideThrottle + (1 - p.glideThrottle) * smooth((f - c.throttleAt) / c.throttleRamp)
      // Optionally ease the throttle back once the pull begins, so the dive does not run away.
      if (p.diveThrottle !== undefined && f >= pullStart) cmd.z = 1 + (p.diveThrottle - 1) * smooth((f - pullStart) / 1.5)
      if (t < p.lead) { cmd.x = Math.max(-1, Math.min(1, (phiT - phiUnwrap) * 1.6 - phiDot * 0.12)) }
      rec.push({ t: Math.round(fi * frame * 1e6) / 1e6, ...cmd })
    }
    st.x = cmd.x; st.y = cmd.y; st.z = cmd.z; st.w = cmd.w
  })
  return { samples, rec, spec }
}

/** Frame-time keys, dropping those a straight line between their neighbours reproduces. */
function bake(rec: { t: number; x: number; y: number; z: number; w: number }[], tol = 0.004): AxisKey[] {
  const keys = rec.map(r => ({ at: +r.t.toFixed(4), x: +r.x.toFixed(3), y: +r.y.toFixed(3), z: +r.z.toFixed(3), w: +r.w.toFixed(3), ease: 'linear' as const }))
  const out: AxisKey[] = [keys[0]]
  for (let i = 1; i < keys.length - 1; i++) {
    const a = out[out.length - 1], b = keys[i + 1], k = keys[i]
    const u = (k.at - a.at) / (b.at - a.at)
    const lin = (m: 'x' | 'y' | 'z' | 'w') => (a[m] as number) + ((b[m] as number) - (a[m] as number)) * u
    if (Math.abs(lin('x') - k.x) > tol || Math.abs(lin('y') - k.y) > tol || Math.abs(lin('z') - k.z) > tol || Math.abs(lin('w') - k.w) > tol) out.push(k)
  }
  out.push(keys[keys.length - 1])
  return out
}

function measure(w: World, s: Sample[], p: JetPlan) {
  const at = (f: number) => s.reduce((b, x) => (Math.abs(x.t - p.lead - f) < Math.abs(b.t - p.lead - f) ? x : b), s[0])
  const agl = (x: Sample) => x.y - Math.max(w.ground(x.x, x.z), w.depth(x.x, x.z) > 0 ? w.liquid(x.x, x.z) : -Infinity)
  const film = s.filter(x => x.t >= p.lead && x.t - p.lead <= p.cues.cut + 1e-6)
  const minAglTo26 = Math.min(...film.filter(x => x.t - p.lead <= 26).map(agl)), minAgl = Math.min(...film.map(agl))
  const low = film.reduce((b, x) => (agl(x) < agl(b) ? x : b), film[0])
  const rollWin = film.filter(x => x.t - p.lead >= p.cues.rollAt && x.t - p.lead <= p.cues.rollAt + 2.71)
  const minAglRoll = Math.min(...rollWin.map(agl)), maxY = Math.max(...s.filter(x => x.t - p.lead <= p.cues.cut + 1e-6).map(x => x.y))
  const dive = at(p.cues.diveAt), cut = at(p.cues.cut)
  const pitchOf = (x: Sample) => Math.atan2(x.vy, Math.hypot(x.vx, x.vz)) / D2R
  const bearingTo = (x: Sample) => { const dx = p.target[0] - x.x, dz = p.target[2] - x.z; return Math.atan2(-dx, -dz) / D2R }
  const aimErr = (x: Sample) => { const v = new THREE.Vector3(x.vx, x.vy, x.vz).normalize(), d = new THREE.Vector3(p.target[0] - x.x, p.target[1] - x.y, p.target[2] - x.z).normalize(); return Math.acos(Math.min(1, v.dot(d))) / D2R }
  // Where the nose points against the target (the camera follows the nose; in a crosswind the path differs).
  const noseErr = (x: Sample) => { const c = Math.sqrt(Math.max(0, 1 - x.noseY * x.noseY)), n = new THREE.Vector3(-Math.sin(x.heading) * c, x.noseY, -Math.cos(x.heading) * c), d = new THREE.Vector3(p.target[0] - x.x, p.target[1] - x.y, p.target[2] - x.z).normalize(); return Math.acos(Math.min(1, n.dot(d))) / D2R }
  const noseYaw = (x: Sample) => { const b = Math.atan2(-(p.target[0] - x.x), -(p.target[2] - x.z)); return ((x.heading - b) / D2R % 360 + 540) % 360 - 180 }
  const headings = film.map(x => ((x.heading / D2R - p.heading) % 360 + 540) % 360 - 180)
  const rel = (x: Sample) => ((x.heading / D2R - p.heading) % 360 + 540) % 360 - 180
  const reversed = film.some(x => Math.abs(rel(x)) > 120)
  return {
    speedFrame0: +Math.hypot(at(0).vx, at(0).vy, at(0).vz).toFixed(1),
    maxAltitude: +maxY.toFixed(0), minAglRoll: +minAglRoll.toFixed(0), minAglTo26: +minAglTo26.toFixed(0), minAgl: +minAgl.toFixed(0), lowest: { film: +(low.t - p.lead).toFixed(2), x: +low.x.toFixed(0), y: +low.y.toFixed(0), z: +low.z.toFixed(0) },
    diveAt: { film: p.cues.diveAt, pathPitchDeg: +pitchOf(dive).toFixed(1), aimErrorDeg: +aimErr(dive).toFixed(1), noseAimDeg: +noseErr(dive).toFixed(1), noseYawOffDeg: +noseYaw(dive).toFixed(1), upY: +dive.upY.toFixed(2), x: +dive.x.toFixed(0), y: +dive.y.toFixed(0), z: +dive.z.toFixed(0), distanceToTarget: +Math.hypot(p.target[0] - dive.x, p.target[1] - dive.y, p.target[2] - dive.z).toFixed(0) },
    cut: { film: p.cues.cut, pathPitchDeg: +pitchOf(cut).toFixed(1), aimErrorDeg: +aimErr(cut).toFixed(1), noseAimDeg: +noseErr(cut).toFixed(1), noseYawOffDeg: +noseYaw(cut).toFixed(1), upY: +cut.upY.toFixed(2), x: +cut.x.toFixed(0), y: +cut.y.toFixed(0), z: +cut.z.toFixed(0), distanceToTarget: +Math.hypot(p.target[0] - cut.x, p.target[1] - cut.y, p.target[2] - cut.z).toFixed(0), bearingToTarget: +bearingTo(cut).toFixed(0) },
    xRange: [+Math.min(...film.map(x => x.x)).toFixed(0), +Math.max(...film.map(x => x.x)).toFixed(0)], headingRange: [+Math.min(...headings).toFixed(0), +Math.max(...headings).toFixed(0)], reversed,
    rollInvertedBy: (() => { const r = film.find(x => x.t - p.lead > p.cues.rollAt && x.upY < -0.9); return r ? +(r.t - p.lead).toFixed(2) : null })(),
  }
}

async function main() {
  const { opt } = parseArgs(process.argv.slice(2))
  const kind = String(opt.world ?? 'alpine'), seed = Number(opt.seed ?? 7), channel = opt.channel === 'beta' ? 'beta' as const : 'production' as const
  const params = worldParams(opt.param as string[] | undefined)
  const w = loadWorld({ kind, seed, channel, params })
  const target = String(opt.target ?? '614,40,-219').split(',').map(Number) as [number, number, number]
  const p: JetPlan = {
    rudder: opt.rudder !== undefined ? Number(opt.rudder) : undefined,
    finalYawGain: opt.yawGain !== undefined ? Number(opt.yawGain) : undefined, finalBank: opt.finalBank !== undefined ? Number(opt.finalBank) : undefined, aimEarly: Boolean(opt.aimEarly),
    wind: opt.wind ? { epochMs: Number(opt.epoch ?? Date.UTC(2026, 11, 9)) } : undefined,
    heading: Number(opt.heading ?? 0), alongZ: !opt.line, lead: Number(opt.lead ?? 2), fps: Number(opt.fps ?? 30), glideThrottle: Number(opt.glide ?? 0.3), diveThrottle: opt.diveThrottle !== undefined ? Number(opt.diveThrottle) : undefined, diveDeg: Number(opt.diveDeg ?? 40), target, x0: Number(opt.x ?? 640),
    cues: { throttleAt: Number(opt.throttleAt ?? 10.76), throttleRamp: Number(opt.throttleRamp ?? 1.5), rollAt: Number(opt.rollAt ?? 19.29), rollTime: Number(opt.rollTime ?? 1.75),
      pullAt: opt.pullAt !== undefined ? Number(opt.pullAt) : undefined, pullTime: Number(opt.pullTime ?? 1.6), rollBackTime: Number(opt.rollBackTime ?? 1.6), diveAt: Number(opt.diveAt ?? 24.65), cut: Number(opt.cut ?? 28.19) },
  }
  let y0 = Number(opt.y ?? 520)
  const speed0 = Number(opt.speed0 ?? 65)
  const stage = await makeStage(w, p.x0, 0, 3000)
  const aglTo26 = Number(opt.agl26 ?? 250), aglEnd = Number(opt.aglEnd ?? 120)
  // With --solveY, raise the start height until the clearances hold (the dive keeps its angle and aim).
  const solveY = Boolean(opt.solveY)
  // With --ceiling, start as high as keeps the whole flight under it (the sky darkens above it).
  const ceiling = opt.ceiling !== undefined ? Number(opt.ceiling) : 0, aglRoll = Number(opt.aglRoll ?? 200)
  let speed = speed0 + 8, z = Number(opt.z ?? 1300), xStart = p.x0
  let flown = fly(stage, w, { ...p, x0: xStart }, z, y0, speed), m = measure(w, flown.samples, p)
  for (let attempt = 0; attempt < (solveY || ceiling ? 30 : 1); attempt++) {
  // Search: the place speed for `speed0` on frame 0, then the start z for the dive angle at `diveAt`.
  flown = fly(stage, w, { ...p, x0: xStart }, z, y0, speed); m = measure(w, flown.samples, p)
  for (let i = 0; i < 3; i++) { speed += speed0 - m.speedFrame0; flown = fly(stage, w, { ...p, x0: xStart }, z, y0, speed); m = measure(w, flown.samples, p) }
  if (opt.z === undefined) {
    // The dive aims at the target, so its angle at diveAt follows from how far short of it the jet is then.
    let lo = 300, hi = 2600
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2
      if (p.alongZ) z = target[2] + (p.heading === 180 ? -mid : mid)
      else { xStart = target[0] - (-Math.sin(p.heading * D2R)) * mid; z = target[2] - (-Math.cos(p.heading * D2R)) * mid }
      flown = fly(stage, w, { ...p, x0: xStart }, z, y0, speed); m = measure(w, flown.samples, p)
      const ang = -m.diveAt.pathPitchDeg
      if (ang > p.diveDeg) lo = mid; else hi = mid
    }
  }
  if (ceiling) {
    const ok = m.maxAltitude <= ceiling && m.minAglRoll >= aglRoll && m.minAgl >= aglEnd && m.cut.distanceToTarget > 150 && !m.reversed
    console.error(`  start ${y0} m: max ${m.maxAltitude}, roll clearance ${m.minAglRoll}, least ${m.minAgl}, dive ${m.diveAt.pathPitchDeg} deg, cut ${m.cut.distanceToTarget} m${ok ? ' OK' : ''}`)
    if (ok) break
    y0 -= m.maxAltitude > ceiling ? Math.max(5, m.maxAltitude - ceiling) : 0
    if (m.maxAltitude <= ceiling) { console.error('  clearances fail under the ceiling at this dive angle'); break }
    continue
  }
  if (!solveY || (m.minAglTo26 >= aglTo26 && m.minAgl >= aglEnd && m.cut.distanceToTarget > 150)) break
  y0 += 25
  }
  const axes = bake(flown.rec)
  const spec: RunSpec = { ...flown.spec, axes }
  const replay = stage.run(spec)
  const closed = measure(w, flown.samples, p), open = measure(w, replay, p)
  const fragment = {
    channel, world: { planet: kind, seed, vehicle: 'jet', params: { 'bots.count': 0, ...params } }, fps: p.fps, duration: p.cues.cut, preroll: p.lead + 1, lead: p.lead,
    input: spec.input, axes,
    bots: { bots: 0, player: true, end: 2.5, cues: [{ t: 0, bot: 'player', place: { at: [+xStart.toFixed(1), y0, +z.toFixed(1)], heading: p.heading, speed: +speed.toFixed(2) } }] },
  }
  const report = { timeline: `timeline = film + ${p.lead}; Space at timeline 0.05 (flight mode); axes keyed once a frame at ${p.fps} fps (${axes.length} keys)`, cues: p.cues, start: { x: +xStart.toFixed(1), y: y0, z: +z.toFixed(1), placeSpeed: +speed.toFixed(2) }, closedLoop: closed, bakedOpenLoop: open,
    limits: 'Headless: no wind or weather forces; the jet is placed at timeline 0 one step early, as the capture does.' }
  console.log(JSON.stringify(report, null, 1))
  if (opt.out) writeFileSync(String(opt.out), JSON.stringify({ fragment, report }, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1) })
