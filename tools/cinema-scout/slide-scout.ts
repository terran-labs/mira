/**
 * Slide a parked group and its camera together along a vector: for each slide, the flowers around the
 * group and in the camera's foreground (meadow.ts, the game's ground cover rule), the ground under the
 * camera and each vehicle with any slope steeper than --maxSlope degrees within --padR m, and how far
 * inside or outside the frame the nearby architecture's drawn mesh falls (horizontal half-angle
 * --halfH, vertical from the frame's aspect), at the camera's start and after its push-in.
 *
 *   npx tsx tools/cinema-scout/slide-scout.ts --cam -433.9,22,-512 --look -374.6,32.3,-578 --push 7.6 \
 *     --cars "-426.3,-526.7;-421.8,-526.7;-420.6,-522.9;-416,-523.5" --dir 0.744,0,0.668 --slides 0,4,8,12,16,20
 *
 * Settings that change the result: the world (kind, seed, channel, params) and the ground cover params.
 */
import { writeFileSync } from 'node:fs'
import { loadWorld } from './world'
import { parseArgs, worldParams } from './scout'
import { meadowDensity } from './meadow'
import { archShape } from './structures'
import { lineOfSight } from './view'

const { opt } = parseArgs(process.argv.slice(2))
const num = (s: string) => s.split(',').map(Number)
const w = loadWorld({ kind: String(opt.world ?? 'alpine'), seed: Number(opt.seed ?? 7), channel: opt.channel === 'production' ? 'production' : 'beta', params: worldParams(opt.param as string[] | undefined) })
const cam0 = num(String(opt.cam)), look0 = num(String(opt.look)), dir = num(String(opt.dir ?? '0.744,0,0.668'))
const cars0 = String(opt.cars).split(';').map(num)
const push = Number(opt.push ?? 0), halfH = Number(opt.halfH ?? 28.3), aspect = Number(opt.aspect ?? 4 / 3), padR = Number(opt.padR ?? 3), maxSlope = Number(opt.maxSlope ?? 10)
const halfV = Math.atan(Math.tan(halfH * Math.PI / 180) / aspect) * 180 / Math.PI
const slides = String(opt.slides ?? '0,4,8,12,16,20').split(',').map(Number)
const meadow = meadowDensity(w)
const D = 180 / Math.PI, r1 = (v: number) => Math.round(v * 10) / 10

// The look direction and its frame (fixed through the slide; the push moves along it).
const f = [look0[0] - cam0[0], look0[1] - cam0[1], look0[2] - cam0[2]], fl = Math.hypot(...f)
const F = f.map(v => v / fl), Rr = [-F[2], 0, F[0]].map(v => v / Math.hypot(F[0], F[2])), U = [Rr[1] * F[2] - Rr[2] * F[1], Rr[2] * F[0] - Rr[0] * F[2], Rr[0] * F[1] - Rr[1] * F[0]]
/** Horizontal and vertical angles of a point from the camera, about the look direction (+h right, +v up). */
function angles(c: number[], p: number[]) {
  const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]
  const z = d[0] * F[0] + d[1] * F[1] + d[2] * F[2], x = d[0] * Rr[0] + d[1] * Rr[1] + d[2] * Rr[2], y = d[0] * U[0] + d[1] * U[1] + d[2] * U[2]
  return { h: Math.atan2(x, z) * D, v: Math.atan2(y, z) * D, ahead: z > 0 }
}
// Architecture near the setup, as world-space mesh vertices.
const near = (w.data.architectures ?? []).filter(a => Math.hypot(a.x - cam0[0], a.z - cam0[2]) < 160)
const meshes = near.map(a => {
  const shape = archShape(w, a), P = shape.position, s = a.scale
  const yaw = Math.atan2(a.dirX, a.dirZ), sinY = Math.sin(yaw), cosY = Math.cos(yaw)
  const pts: number[][] = []
  for (let i = 0; i < P.length; i += 3) { const lx = P[i], ly = P[i + 1], lz = P[i + 2]; pts.push([a.x + (lx * cosY + lz * sinY) * s, a.y + ly * s, a.z + (-lx * sinY + lz * cosY) * s]) }
  return { kind: a.kind, at: [Math.round(a.x), Math.round(a.z)], pts }
})
/** Seen over the terrain: the line from the camera to 1.5 m short of the vertex stays above the ground. */
function seen(c: number[], p: number[]) {
  const d = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]), k = Math.max(0, (d - 1.5) / d)
  return lineOfSight(w, c[0], c[1], c[2], c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k, c[2] + (p[2] - c[2]) * k, 0, 1)
}
/** For a camera: per structure, the vertices in frame and the innermost horizontal angle among those within the vertical frame and not hidden by terrain. */
function inFrame(c: number[]) {
  return meshes.map(m => {
    let n = 0, inner = Infinity, side = ''
    for (const p of m.pts) {
      const a = angles(c, p)
      if (!a.ahead || Math.abs(a.v) > halfV || !seen(c, p)) continue
      if (Math.abs(a.h) < Math.abs(inner)) { inner = a.h; side = a.h < 0 ? 'left' : 'right' }
      if (Math.abs(a.h) <= halfH) n++
    }
    return { kind: m.kind, at: m.at, verticesInFrame: n, innermostDeg: Number.isFinite(inner) ? r1(inner) : null, side, marginOutsideDeg: Number.isFinite(inner) ? r1(Math.abs(inner) - halfH) : null }
  })
}
function groundCheck(x: number, z: number) {
  let steep = 0
  for (let dx = -padR; dx <= padR; dx += 1) for (let dz = -padR; dz <= padR; dz += 1) {
    const g = w.ground(x + dx, z + dz)
    steep = Math.max(steep, Math.abs(Math.atan2(w.ground(x + dx + 1, z + dz) - g, 1)) * D, Math.abs(Math.atan2(w.ground(x + dx, z + dz + 1) - g, 1)) * D)
  }
  return { ground: r1(w.ground(x, z)), steepestDeg: r1(steep), steep: steep > maxSlope }
}
const rows = slides.map(S => {
  const off = dir.map(v => v * S)
  const cam = cam0.map((v, i) => v + off[i]), end = cam.map((v, i) => v + F[i] * push)
  const cars = cars0.map(([x, z]) => [x + off[0], z + off[2]])
  const cx = cars.reduce((a, c) => a + c[0], 0) / cars.length, cz = cars.reduce((a, c) => a + c[1], 0) / cars.length
  const box = meadow.flowers(Math.min(cam[0], cx) - 15, Math.min(cam[2], cz) - 15, Math.max(cam[0], cx) + 15, Math.max(cam[2], cz) + 15)
  const nearGroup = box.filter(fl => cars.some(([x, z]) => Math.hypot(fl.x - x, fl.z - z) <= 8)).length
  // Foreground: in the start frame's horizontal field, 2 m out to the group's distance.
  const groupDist = Math.hypot(cx - cam[0], cz - cam[2])
  const fore = box.filter(fl => { const d = Math.hypot(fl.x - cam[0], fl.z - cam[2]), a = angles(cam, [fl.x, w.ground(fl.x, fl.z), fl.z]); return d >= 2 && d <= groupDist && Math.abs(a.h) <= halfH }).length
  return {
    S, camera: { start: cam.map(r1), end: end.map(r1), ...groundCheck(cam[0], cam[2]), heightAboveGround: r1(cam[1] - w.ground(cam[0], cam[2])) },
    flowers: { within8mOfBuggies: nearGroup, cellShareAtGroup8m: +meadow.at(cx, cz, 8).toFixed(2), inForeground: fore, cellShareAtForeground: +meadow.at((cam[0] + cx) / 2, (cam[2] + cz) / 2, 6).toFixed(2) },
    buggies: cars.map(([x, z]) => ({ at: [r1(x), r1(z)], ...groundCheck(x, z) })),
    structures: { atStart: inFrame(cam), afterPush: inFrame(end) },
  }
})
console.log(JSON.stringify({ frame: { halfH, halfV: r1(halfV) }, rows }, null, 1))
if (opt.json) writeFileSync(String(opt.json), JSON.stringify({ frame: { halfH, halfV }, rows }, null, 2))
