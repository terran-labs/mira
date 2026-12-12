/**
 * A drive out of a cavern, by the cavern's own rock field (cavernShape.rockField: positive in rock,
 * negative in air): the deepest drivable start behind a given line, waypoints with ground heights,
 * a camera corridor 2 to 3.5 m up clear of walls and roof, a rest spot inside the mouth with a
 * sightline out, and a headless buggy drive along it with the cavern's real collider.
 *
 *   npx tsx tools/cinema-scout/cave-run.ts --world volcanic --seed 7 --line "252.4,-891.47;263.59,-889.7;..." --speed 9.5
 */
import { writeFileSync } from 'node:fs'
import { loadWorld, headingOf, dirOf } from './world'
import { parseArgs, worldParams } from './scout'
import { rockField, toLocal, toWorld, centreline, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { cavernRoofAt } from '../../src/world/terrain/caves/cavernVolume'
import { makeStage } from '../cinema-stunts/sim'

const { opt } = parseArgs(process.argv.slice(2))
const w = loadWorld({ kind: String(opt.world ?? 'volcanic'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'beta' ? 'beta' : 'production', params: worldParams(opt.param as string[] | undefined) })
const line = String(opt.line).split(';').map(p => p.split(',').map(Number) as [number, number])
const c = (w.data.caverns ?? [])[0] as CavernPlacement
if (!c) { console.log(JSON.stringify({ error: 'no cavern on this world' })); process.exit(1) }
const r1 = (v: number) => Math.round(v * 100) / 100
const R = { value: 0, skin: 0 }
const field = (x: number, y: number, z: number) => { const L = toLocal(c, x, z, { s: 0, t: 0 }); return rockField(c, L.s, L.t, y, cavernRoofAt(w.data, c, x, z), R).value }
/** Distance from a point to rock along a direction (metres, capped), marching the field. */
function reach(x: number, y: number, z: number, dx: number, dy: number, dz: number, cap = 12) {
  for (let d = 0; d <= cap; d += 0.2) if (field(x + dx * d, y + dy * d, z + dz * d) > 0) return d
  return cap
}
/** Wall and roof clearance at a point, across the given ground heading. */
function clearance(x: number, y: number, z: number, h: number) {
  const n = { x: -dirOf(h).z, z: dirOf(h).x }
  return { left: reach(x, y, z, -n.x, 0, -n.z), right: reach(x, y, z, n.x, 0, n.z), up: reach(x, y, z, 0, 1, 0), upL: reach(x, y, z, -n.x * 0.7, 0.7, -n.z * 0.7), upR: reach(x, y, z, n.x * 0.7, 0.7, n.z * 0.7) }
}

// 1. Deeper run: from the line's first point back along the tunnel, at each metre the most open spot
//    across the tunnel within 6 m of the centreline (a pillar stands in the chamber), until nothing is open.
const L0 = toLocal(c, line[0][0], line[0][1], { s: 0, t: 0 })
const buggyHalf = Number(opt.buggyHalf ?? 1.1), bodyUp = 0.9
const deep: { s: number; t: number; x: number; z: number }[] = []
let lastT = L0.t
for (let s = L0.s + 1; s < c.length + c.chamberLong + 5; s += 1) {
  let best: { t: number; m: number } | null = null
  for (let dt = -6; dt <= 6; dt += 0.5) {
    const t = centreline(c, Math.min(s, c.length)) + dt
    if (Math.abs(t - lastT) > 1.2) continue  // a gentle line: at most 1.2 m sideways a metre
    const p = toWorld(c, s, t, { x: 0, z: 0 }), y = w.ground(p.x, p.z) + bodyUp
    if (field(p.x, y, p.z) > -0.3) continue
    const h = headingOf(-c.dirX, -c.dirZ)
    const cl = clearance(p.x, y, p.z, h)
    const m = Math.min(cl.left, cl.right) - buggyHalf, up = cl.up - 1.0
    if (m < 1 || up < 1.5) continue
    if (!best || m - Math.abs(dt) * 0.05 > best.m) best = { t, m }
  }
  if (!best) break
  lastT = best.t
  const p = toWorld(c, s, best.t, { x: 0, z: 0 })
  deep.push({ s, t: best.t, x: p.x, z: p.z })
}
// Waypoints: every 6 m from the deepest point back out to the line, then the line itself.
const outward = [...deep].reverse()
const wp: [number, number][] = []
for (let i = 0; i < outward.length; i += 6) wp.push([outward[i].x, outward[i].z])
for (const p of line) wp.push(p)
const pts = wp.map(([x, z]) => ({ x: r1(x), y: r1(w.ground(x, z)), z: r1(z) }))
let len = 0
for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)

// 2. Camera corridor along the run every 5 m: the height 2 to 3.5 m up with the most clearance (at least 1.2 m).
const corridor: { x: number; y: number; z: number; clear: number }[] = []
const dense: [number, number][] = []
for (let i = 1; i < wp.length; i++) { const [ax, az] = wp[i - 1], [bx, bz] = wp[i], n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 1)); for (let k = 0; k < n; k++) dense.push([ax + (bx - ax) * k / n, az + (bz - az) * k / n]) }
let acc = 0
for (let i = 0; i < dense.length; i++) {
  if (i > 0) acc += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1])
  if (i > 0 && acc < 5) continue
  acc = 0
  const [x, z] = dense[i], L = toLocal(c, x, z, { s: 0, t: 0 })
  if (L.s < 0) break  // outside the mouth: the corridor is the cave part
  const nxt = dense[Math.min(dense.length - 1, i + 2)], h = headingOf(nxt[0] - x, nxt[1] - z)
  let best: { y: number; m: number } | null = null
  for (let up = 2; up <= 3.5; up += 0.25) {
    const y = w.ground(x, z) + up, cl = clearance(x, y, z, h), m = Math.min(cl.left, cl.right, cl.up, cl.upL, cl.upR)
    if (!best || m > best.m) best = { y, m }
  }
  if (best) corridor.push({ x: r1(x), y: r1(best.y), z: r1(z), clear: r1(best.m) })
}
// 3. Rest spot 10 to 20 m inside the mouth, with a clear line (through air) to the mouth.
const mouth = { x: c.x, y: c.y + 2, z: c.z }
let rest: Record<string, unknown> | null = null
for (const s of [15, 12, 18, 10, 20]) {
  const t = centreline(c, s), p = toWorld(c, s, t, { x: 0, z: 0 })
  for (const up of [2.5, 2, 3, 3.5]) {
    const y = w.ground(p.x, p.z) + up
    let clear = true
    for (let k = 1; k < 40; k++) { const f = k / 40; if (field(p.x + (mouth.x - p.x) * f, y + (mouth.y - y) * f, p.z + (mouth.z - p.z) * f) > -0.3) { clear = false; break } }
    const cl = clearance(p.x, y, p.z, headingOf(-c.dirX, -c.dirZ)), m = Math.min(cl.left, cl.right, cl.up)
    if (clear && m >= 1.2) { rest = { position: [r1(p.x), r1(y), r1(p.z)], target: [r1(mouth.x), r1(mouth.y), r1(mouth.z)], metresInsideMouth: s, clearance: r1(m) }; break }
  }
  if (rest) break
}

// 4. Headless buggy drive along the waypoints at the given speed, with the cavern's collider.
const speed = Number(opt.speed ?? 9.5)
const stage = await makeStage(w, c.centreX, c.centreZ, 300)
const start = { x: pts[0].x, z: pts[0].z, heading: headingOf(pts[1].x - pts[0].x, pts[1].z - pts[0].z) }
let idx = 1, minClear = Infinity, maxSpeed = 0, hitAt: number | null = null
const samples = stage.run({ kind: 'buggy', start, axes: [], duration: len / speed + 6, settle: 0.5 }, (smp) => {
  const cl = clearance(smp.x, smp.y, smp.z, smp.heading)
  const m = Math.min(cl.left, cl.right) - buggyHalf
  if (toLocal(c, smp.x, smp.z, { s: 0, t: 0 }).s > 0) { minClear = Math.min(minClear, m); if (m < 0.2 && hitAt === null) hitAt = smp.t }
  maxSpeed = Math.max(maxSpeed, Math.hypot(smp.vx, smp.vz))
}, (t, v, st) => {
  const p = v.body.translation(), lv = v.body.linvel()
  while (idx < pts.length - 1 && Math.hypot(pts[idx].x - p.x, pts[idx].z - p.z) < 6) idx++
  const tgt = pts[idx], r = v.body.rotation()
  const fx = -2 * (r.x * r.z + r.w * r.y), fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
  let err = headingOf(tgt.x - p.x, tgt.z - p.z) - headingOf(fx, fz); err = Math.atan2(Math.sin(err), Math.cos(err))
  st.x = Math.max(-1, Math.min(1, -err * 2))
  const sp = Math.hypot(lv.x, lv.z)
  st.y = Math.max(-0.5, Math.min(1, (speed - sp) * 0.4 + 0.3))
})
const last = samples[samples.length - 1]
const reached = Math.hypot(last.x - pts[pts.length - 1].x, last.z - pts[pts.length - 1].z) < 12
const out = {
  world: { planet: w.spec.kind, seed: w.spec.seed, channel: w.spec.channel ?? 'production' },
  cavern: { mouth: [r1(c.x), r1(c.y), r1(c.z)], intoHill: [r1(c.dirX), r1(c.dirZ)], tunnelHalfWidth: c.tunnelHalf, tunnelHeight: c.tunnelHeight, length: c.length, chamber: [c.chamberLong, c.chamberWide, c.chamberHeight] },
  buggy: { place: { at: [pts[0].x, pts[0].y, pts[0].z], face: [pts[1].x, pts[1].y, pts[1].z] }, waypoints: pts.map(p => [p.x, p.y, p.z]), speed },
  runLengthM: Math.round(len), extraBeyondOldStartM: Math.round(len - (() => { let l = 0; for (let i = 1; i < line.length; i++) l += Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]); return l })()),
  camera: { corridor, rest },
  headlessDrive: { reachedEnd: reached, minWallClearanceFromBodyM: r1(minClear), firstCloseCallT: hitAt, maxSpeed: r1(maxSpeed), minUp: r1(Math.min(...samples.map(s => s.upY))) },
}
console.log(JSON.stringify(out, null, 1))
if (opt.json) writeFileSync(String(opt.json), JSON.stringify(out, null, 2))
