// A free camera for a take of several vehicles: fixed at a lens point through a pass, then a dolly
// along a line at a share of the subjects' speed, aiming from a lead subject to the middle of them
// all, and backing away (along --backDir) as far as it must so every subject stays inside the frame
// (vertical --fov, --aspect, with a --margin share of the half-angles to spare). The back-off only
// grows and is smoothed, so the camera never jumps. Writes the keys into the scene and prints each
// subject's distance and its place in the frame (share of the half-angle) per key.
//
//   node tools/cinema-stunts/take-camera.mjs take.json.gz scene.json --lens 117.5,15.6,247 --passAt 1.06 \
//     --breakAt 2.3 --subjects bot0,bot1,bot2 --dollySpeed 37 --fov 60 --aspect 1.7778
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'

const [takePath, scenePath, ...rest] = process.argv.slice(2)
const opt = {}
for (let i = 0; i < rest.length; i += 2) opt[rest[i].replace(/^--/, '')] = rest[i + 1]
const num = (k, d) => (opt[k] !== undefined ? Number(opt[k]) : d)
const lens = String(opt.lens).split(',').map(Number)
const passAt = num('passAt', 1.06), breakAt = num('breakAt', 2.3), dollySpeed = num('dollySpeed', 37), dollyEase = num('dollyEase', 1.2)
const fov = num('fov', 60), aspect = num('aspect', 16 / 9), margin = num('margin', 0.8), rise = num('rise', 6)
const backDir = String(opt.backDir ?? '0,0.35,-1').split(',').map(Number)
const subjects = String(opt.subjects ?? 'bot0,bot1,bot2').split(',')
const step = num('step', 0.25)

const d = JSON.parse(gunzipSync(readFileSync(takePath)).toString())
const b = new Float32Array(Uint8Array.from(Buffer.from(d.body, 'base64')).buffer), K = d.keys.length, t0 = d.meta.timelineSteps, dt = d.meta.fixedDt
const pos = (key, tl) => { const s = Math.max(0, Math.min(d.steps - 1, Math.round(tl / dt) + t0)), o = (s * K + d.keys.indexOf(key)) * 13; return [b[o], b[o + 1], b[o + 2]] }
const sc = JSON.parse(readFileSync(scenePath, 'utf8')), lead = sc.lead, film = sc.duration
const sm = e => (e <= 0 ? 0 : e >= 1 ? 1 : e * e * (3 - 2 * e))
const r1 = v => Math.round(v * 10) / 10
const sub = (a, c) => a.map((v, i) => v - c[i]), len = a => Math.hypot(...a), norm = a => a.map(v => v / len(a))
const cross = (a, c) => [a[1] * c[2] - a[2] * c[1], a[2] * c[0] - a[0] * c[2], a[0] * c[1] - a[1] * c[0]], dot = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2]
const bd = norm(backDir)
const halfV = (fov / 2) * Math.PI / 180, halfH = Math.atan(Math.tan(halfV) * aspect)
/** The worst share of the frame's half-angles any subject uses, from camera p looking at t. */
function fill(p, t, pts) {
  const F = norm(sub(t, p)), R = norm(cross(F, [0, 1, 0])), U = cross(R, F)
  let worst = 0
  for (const q of pts) { const v = sub(q, p), z = dot(v, F); if (z <= 0) return Infinity; worst = Math.max(worst, Math.abs(Math.atan2(dot(v, R), z)) / halfH, Math.abs(Math.atan2(dot(v, U), z)) / halfV) }
  return worst
}
const raw = []
let travelled = 0
for (let f = -lead; f <= film + 1e-6; f += step) {
  const tl = f + lead
  const e = sm((f - (passAt + 0.25)) / dollyEase)
  if (f > 0) travelled += dollySpeed * e * step
  const pts = subjects.map(k => pos(k, tl)), L = pts[0], C = [0, 1, 2].map(i => pts.reduce((a, q) => a + q[i], 0) / pts.length)
  const blend = sm((f - breakAt) / 1.0)
  const target = L.map((v, i) => v + (C[i] - v) * blend)
  // Rise from just after the pass, so the dolly looks down on the formation and a vee reads as a V.
  const base = [lens[0] + travelled, lens[1] + rise * sm((f - (passAt + 0.25)) / (breakAt + 1.5 - passAt - 0.25)), lens[2]]
  // The back-off this key needs: the least distance along backDir that brings every subject inside the margin.
  let need = 0
  if (f > breakAt) { while (need < 200 && fill(base.map((v, i) => v + bd[i] * need), target, pts) > margin) need += 1 }
  raw.push({ f, tl, base, target, need, pts })
}
// Only ever back away further, eased: a running maximum, then a moving average.
let run = 0
const mono = raw.map(r => (run = Math.max(run, r.need)))
const smooth = mono.map((_, i) => { const w = mono.slice(Math.max(0, i - 3), i + 4); return w.reduce((a, v) => a + v, 0) / w.length })
const report = []
sc.camera = {
  type: 'free',
  keys: raw.map((r, i) => {
    const p = r.base.map((v, j) => v + bd[j] * Math.max(smooth[i], mono[i] * 0.98))
    report.push(`${r1(r.f)}: ${r.pts.map(q => r1(len(sub(q, p)))).join('/')} m, fill ${r1(fill(p, r.target, r.pts) * 100)}%`)
    return { t: Math.round(r.tl * 100) / 100, position: p.map(r1), target: r.target.map(r1), fov }
  }),
}
writeFileSync(scenePath, JSON.stringify(sc, null, 2))
console.log(report.filter((_, i) => i % 2 === 0).join('\n'))
