/**
 * A three-jet display: a tight vee on a straight line, one wing passing a fixed lens point at a set
 * film time, then a break (leader pulls up, wings roll out left and right). Each jet is flown alone
 * in the headless stage (with the game's wind) by a closed-loop pilot that holds its slot on the
 * reference line and then flies its break; its controls are baked to keys and replayed open-loop as
 * a check. Writes one player fragment per jet (the same scene, only the placement and keys differ),
 * so each can be flown in the game and the takes merged into one (tools/cinema-stunts/take-merge.mjs).
 * Also proposes a free camera: fixed at the lens point through the pass, panning with the leader,
 * then dollying along the line so the three stay within --near to --far metres through the break.
 *
 *   npx tsx tools/cinema-stunts/jet-formation.ts --world archipelago --seed 7 --z 256 --y 12 \
 *     --speed 44 --passX 120 --passAt 1.06 --breakAt 2.3 --film 5.9 --lead 2.5 --out dir
 *
 * Settings that change the result: the world and its wind (seed, weather sliders, epoch), the line,
 * the slot geometry (--back, --side), the break (--breakAt, --pull, --rollOut).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import * as THREE from 'three/webgpu'
import { loadWorld } from '../cinema-scout/world'
import { parseArgs, worldParams } from '../cinema-scout/scout'
import { makeStage, type RunSpec, type Sample } from './sim'
import { bake } from './bake'

const { opt } = parseArgs(process.argv.slice(2))
const D2R = Math.PI / 180
const w = loadWorld({ kind: String(opt.world ?? 'archipelago'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'production' ? 'production' : 'beta', params: worldParams(opt.param as string[] | undefined) })
const Z = Number(opt.z ?? 256), Y = Number(opt.y ?? 12), V = Number(opt.speed ?? 44)
const lead = Number(opt.lead ?? 2.5), film = Number(opt.film ?? 5.9), passAt = Number(opt.passAt ?? 1.06), breakAt = Number(opt.breakAt ?? 2.3)
const passX = Number(opt.passX ?? 120), back = Number(opt.back ?? 5), side = Number(opt.side ?? 6), lensOff = Number(opt.lensOff ?? 5)
const passWing = String(opt.passWing ?? 'left')
const pullDeg = Number(opt.pull ?? 55), rollOut = Number(opt.rollOut ?? 70), wingTurn = Number(opt.wingTurn ?? 35)
// The lens sits lensOff metres from the passing wing, lensUp of it above (so the vee reads as a V
// from above, not a line from its own height) and the rest out to the wing's side.
const lensUp = Number(opt.lensUp ?? 0)
const out = String(opt.out ?? '.')
mkdirSync(out, { recursive: true })
// The line runs east (+x, heading -90). Facing +x the right side is +z.
const headingDeg = -90, h = headingDeg * D2R
// Leader's x at timeline t (timeline 0 is lead seconds before film 0): on the line at V.
const leaderX0 = passX - V * (lead + passAt)
type Slot = { name: string; dx: number; dz: number; breakRoll: number }
const slots: Slot[] = [
  { name: 'leader', dx: 0, dz: 0, breakRoll: 0 },
  { name: 'left', dx: -back, dz: -side, breakRoll: -1 },
  { name: 'right', dx: -back, dz: side, breakRoll: 1 },
]
const tBreak = lead + breakAt, tEnd = lead + film
const smooth = (e: number) => (e <= 0 ? 0 : e >= 1 ? 1 : e * e * (3 - 2 * e))
const stage = await makeStage(w, passX, Z, 1500)

function fly(slot: Slot) {
  const start = { x: leaderX0 + slot.dx, y: Y, z: Z + slot.dz }
  const q = new THREE.Quaternion(), F = new THREE.Vector3(), R = new THREE.Vector3(), U = new THREE.Vector3(), E = new THREE.Vector3(), want = new THREE.Vector3()
  let prevPitch = 0, prevYaw = 0, prevPhi = 0, phiU = 0, lastFrame = -1
  let hold = { x: 0, y: 0, z: 0, w: 0, brakes: false }
  const rec: { t: number; x: number; y: number; z: number; w: number }[] = []
  const spec: RunSpec = {
    kind: 'jet', start: { x: start.x, z: start.z, heading: h }, startY: start.y, settle: 1, fps: 50,
    place: { at: [start.x, start.y, start.z], headingDeg, speed: V }, axes: [], input: [{ at: 0.05, code: 'Space', down: true }, { at: 0.15, code: 'Space', down: false }],
    duration: tEnd + 0.05, wind: { epochMs: Date.UTC(2026, 11, 9) },
  }
  const samples = stage.run(spec, undefined, (t, v, st) => {
    const frame = Math.floor(t * 50 + 1e-6)
    if (frame === lastFrame) { Object.assign(st, hold); return }
    lastFrame = frame
    const b = v.body.rotation(), p = v.body.translation(), lv = v.body.linvel()
    q.set(b.x, b.y, b.z, b.w); F.set(0, 0, -1).applyQuaternion(q); R.set(1, 0, 0).applyQuaternion(q); U.set(0, 1, 0).applyQuaternion(q)
    const phi = Math.atan2(-R.y, U.y); let dphi = phi - prevPhi; dphi -= Math.round(dphi / (2 * Math.PI)) * 2 * Math.PI; phiU += dphi; prevPhi = phi
    const k = smooth((t - tBreak) / 0.8)  // the break eases in over 0.8 s
    // The slot's reference point on the line now, and where the nose should point: at the slot a
    // second ahead, corrected for height and side error.
    const refX = leaderX0 + slot.dx + V * t, refZ = Z + slot.dz
    const ahead = 25
    want.set(refX + ahead - p.x, (Y - p.y) * 0.6, (refZ - p.z) * 0.6).normalize()
    // The break: the leader's nose up to pullDeg; each wing's nose up a little and away to its side.
    if (k > 0) {
      const pitchT = slot.breakRoll === 0 ? pullDeg * D2R * k : 18 * D2R * k
      const yawT = slot.breakRoll * wingTurn * D2R * k
      const bw = new THREE.Vector3(Math.cos(pitchT) * Math.cos(yawT), Math.sin(pitchT), Math.cos(pitchT) * Math.sin(yawT))
      want.lerp(bw, k).normalize()
    }
    E.crossVectors(F, want)
    const pitchErr = E.dot(R), yawErr = E.dot(U)
    const qd = (pitchErr - prevPitch) * 50; prevPitch = pitchErr
    const yd = (yawErr - prevYaw) * 50; prevYaw = yawErr
    st.y = Math.max(-1, Math.min(1, -(pitchErr * 4 + qd * 0.3)))
    st.w = Math.max(-1, Math.min(1, -(yawErr * 4 + yd * 0.25)))
    // Roll: wings level in the vee; in the break each wing rolls out to its side.
    const phiT = slot.breakRoll * rollOut * D2R * k
    st.x = Math.max(-1, Math.min(1, (phiT - phiU) * 1.8 - dphi * 50 * 0.15))
    // Throttle holds the slot along the line (before the break), then full.
    const along = refX - p.x, sp = Math.hypot(lv.x, lv.y, lv.z)
    st.z = k > 0 ? Math.max(0.6, 1 * k) : Math.max(0, Math.min(1, 0.55 + along * 0.08 + (V - sp) * 0.06))
    st.brakes = false
    hold = { x: st.x, y: st.y, z: st.z, w: st.w, brakes: false }
    rec.push({ t: frame / 50, x: st.x, y: st.y, z: st.z, w: st.w })
  })
  const axes = bake(rec)
  const replay = stage.run({ ...spec, axes })
  return { slot, start, spec, samples, axes, replay }
}

const jets = slots.map(fly)
const at = (s: Sample[], t: number) => s.reduce((b, x) => (Math.abs(x.t - t) < Math.abs(b.t - t) ? x : b), s[0])
// Lens: the passing wing's replayed position at the pass, lensOff metres out to its side.
const pw = jets.find(j => j.slot.name === passWing)!, pp = at(pw.replay, lead + passAt)
const lensOut = Math.sqrt(Math.max(0, lensOff * lensOff - lensUp * lensUp))
const lens = { x: pp.x, y: pp.y + lensUp, z: pp.z + (passWing === 'left' ? -lensOut : lensOut) }
// Formation check from the replays: slot errors and spacing at film 0 and through the pass.
const r2 = (v: number) => Math.round(v * 100) / 100, r1 = (v: number) => Math.round(v * 10) / 10
const check = [-lead, -1, 0, 0.5, passAt, 1.5, breakAt, breakAt + 0.75, breakAt + 1.5, breakAt + 2.5, film].map(f => {
  const t = lead + f, L = at(jets[0].replay, t), A = at(jets[1].replay, t), B = at(jets[2].replay, t)
  return { film: f, leader: [r1(L.x), r1(L.y), r1(L.z)], leftGap: r2(Math.hypot(A.x - L.x, A.y - L.y, A.z - L.z)), rightGap: r2(Math.hypot(B.x - L.x, B.y - L.y, B.z - L.z)), wingGap: r2(Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z)),
    speed: r1(Math.hypot(L.vx, L.vy, L.vz)), lowest: r1(Math.min(L.clear, A.clear, B.clear)) }
})
// Closest approach of the passing wing to the lens, and its time.
let best = { d: Infinity, film: 0 }
for (const s of pw.replay) { const d = Math.hypot(s.x - lens.x, s.y - lens.y, s.z - lens.z); if (d < best.d) best = { d, film: s.t - lead } }
// Camera proposal: fixed at the lens to just after the pass, then easing into a dolly along the line
// at the formation's speed, offset so the three stay within range; target the leader.
const dollyFrom = Number(opt.dollyFrom ?? passAt + 0.25), dollyEase = Number(opt.dollyEase ?? 1.2)
const camKeys: { t: number; position: [number, number, number]; target: [number, number, number]; fov: number }[] = []
let cx = lens.x, travelled = 0
const camSpeed = Number(opt.camSpeed ?? V * 0.85)
const dist: { film: number; leader: number; left: number; right: number }[] = []
for (let f = 0; f <= film + 1e-6; f += 0.25) {
  const t = lead + f
  const e = smooth((f - dollyFrom) / dollyEase)
  if (f > 0) travelled += camSpeed * e * 0.25
  cx = lens.x + travelled
  const cy = lens.y + 6 * smooth((f - breakAt) / 1.5)  // rise a little as the leader climbs
  const L = at(jets[0].replay, t), A = at(jets[1].replay, t), B = at(jets[2].replay, t)
  camKeys.push({ t: r2(f), position: [r1(cx), r1(cy), r1(lens.z)], target: [r1(L.x), r1(L.y), r1(L.z)], fov: 50 })
  dist.push({ film: r2(f), leader: r1(Math.hypot(L.x - cx, L.y - cy, L.z - lens.z)), left: r1(Math.hypot(A.x - cx, A.y - cy, A.z - lens.z)), right: r1(Math.hypot(B.x - cx, B.y - cy, B.z - lens.z)) })
}
for (const j of jets) {
  const frag = {
    channel: 'beta', world: { planet: w.spec.kind, seed: w.spec.seed, vehicle: 'jet', params: { 'bots.count': 0, ...(w.spec.params ?? {}) } }, lead, duration: film,
    input: j.spec.input, axes: j.axes,
    bots: { bots: 0, player: true, end: 0.5, cues: [{ t: 0, bot: 'player', place: { at: [r2(j.start.x), j.start.y, r2(j.start.z)], heading: headingDeg, speed: V } }] },
  }
  writeFileSync(`${out}/jet-10f-${j.slot.name}.json`, JSON.stringify({ fragment: frag }, null, 2))
}
const report = { lens: [r1(lens.x), r1(lens.y), r1(lens.z)], passWing, closestPass: { metres: r2(best.d), film: r2(best.film) }, formation: check, camera: { type: 'free', note: 'film-time keys (timeline = film + lead); target the leader', keys: camKeys }, lensDistance: dist,
  bake: jets.map(j => ({ jet: j.slot.name, keys: j.axes.length, endApart: r2(Math.hypot(j.samples[j.samples.length - 1].x - j.replay[j.replay.length - 1].x, j.samples[j.samples.length - 1].y - j.replay[j.replay.length - 1].y, j.samples[j.samples.length - 1].z - j.replay[j.replay.length - 1].z)) })) }
writeFileSync(`${out}/formation-10f.json`, JSON.stringify(report, null, 2))
console.log(JSON.stringify({ lens: report.lens, closestPass: report.closestPass, formation: check, bake: report.bake }, null, 1))
console.log('lens distance', dist.filter((_, i) => i % 2 === 0).map(d => `${d.film}:${d.leader}/${d.left}/${d.right}`).join(' '))
