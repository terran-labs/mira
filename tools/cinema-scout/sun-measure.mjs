// Read the sun's disc from sun-probe stills and compare with the model: the centroid of the blob of
// pixels within 15 (summed RGB) of the frame's brightest, grown from it (the disc is the brightest
// thing in the sky; a peak under 735 or a blob over 600 px is reported as no clear disc), turned into a
// direction through the probe's camera (three.js perspective: vertical fov, no roll), as elevation and
// compass azimuth. Prints each probe's measured sun beside the lobby-system and default-system
// predictions, with the angle between.
//
//   node tools/cinema-scout/sun-measure.mjs <probe dir>    (probes.json, probes-default.json and *-still.png)
import { readFileSync, readdirSync } from 'node:fs'
import sharp from 'sharp'

const dir = process.argv[2]
const probes = JSON.parse(readFileSync(`${dir}/probes.json`, 'utf8'))
let defaults = []
try { defaults = JSON.parse(readFileSync(`${dir}/probes-default.json`, 'utf8')) } catch {}
const files = readdirSync(dir)
const D = 180 / Math.PI
const sub = (a, b) => a.map((v, i) => v - b[i]), norm = a => { const l = Math.hypot(...a); return a.map(v => v / l) }
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const toDir = (el, az) => [Math.sin(az / D) * Math.cos(el / D), Math.sin(el / D), -Math.cos(az / D) * Math.cos(el / D)]
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * D
for (const p of probes) {
  const still = files.find(f => f.startsWith(p.name.replace(/\./g, '-') + '-') && f.endsWith('-still.png'))
  if (!still) { console.log(`${p.name}: no still`); continue }
  const { data, info } = await sharp(`${dir}/${still}`).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const W = info.width, H = info.height
  // The brightest pixel, and the blob within 15 of it, grown from it.
  let peak = 0, at = 0
  for (let i = 0; i < W * H; i++) { const l = data[i * 3] + data[i * 3 + 1] + data[i * 3 + 2]; if (l > peak) { peak = l; at = i } }
  const seen = new Uint8Array(W * H), stack = [at]; seen[at] = 1
  let best = { n: 0, sx: 0, sy: 0 }
  while (stack.length) {
    const k = stack.pop(), x = k % W, y = (k - x) / W
    best.n++; best.sx += x; best.sy += y
    for (const q of [k - 1, k + 1, k - W, k + W]) if (q >= 0 && q < W * H && !seen[q] && Math.abs((q % W) - x) <= 1 && data[q * 3] + data[q * 3 + 1] + data[q * 3 + 2] >= peak - 15) { seen[q] = 1; stack.push(q) }
  }
  if (peak < 735 || best.n > 600 * (100 / p.camera.fov) ** 2) { console.log(`${p.name}: no clear disc (peak ${peak}, blob ${best.n} px)`); continue }
  if (!best.n) { console.log(`${p.name}: no sun disc in frame`); continue }
  const u = best.sx / best.n + 0.5, v = best.sy / best.n + 0.5
  const cam = p.camera, F = norm(sub(cam.target, cam.position)), R = norm(cross(F, [0, 1, 0])), U = cross(R, F)
  const th = Math.tan(cam.fov / 2 / D), aspect = W / H
  const x = (2 * u / W - 1) * th * aspect, y = (1 - 2 * v / H) * th
  const d = norm([F[0] + R[0] * x + U[0] * y, F[1] + R[1] * x + U[1] * y, F[2] + R[2] * x + U[2] * y])
  const el = Math.asin(d[1]) * D, az = (Math.atan2(d[0], -d[2]) * D + 360) % 360
  const m = toDir(el, az), lob = toDir(p.predicted.elevationDeg, p.predicted.azimuthDeg)
  const def = defaults.find(q => q.name === p.name)
  console.log(`${p.name}: measured ${el.toFixed(1)} up at ${az.toFixed(1)} (blob ${best.n} px) | lobby system ${p.predicted.elevationDeg} at ${p.predicted.azimuthDeg}, off ${angle(m, lob).toFixed(1)} deg` +
    (def ? ` | default system ${def.predicted.elevationDeg} at ${def.predicted.azimuthDeg}, off ${angle(m, toDir(def.predicted.elevationDeg, def.predicted.azimuthDeg)).toFixed(1)} deg` : ''))
}
