/**
 * A look at Fire's fissures without a browser (#898): the world's height field drawn from a fixed
 * eye in plain Node, flat rock, the traced lines painted where a ray lands. It is for judging where
 * the lines lie on a mountain (the composition) in seconds, before a capture is worth its place in
 * the queue. It shows nothing of the shading.
 *
 *   npx tsx tools/fissure-view.ts <out folder> [--seed=333581] [--eye=owner|grand] [--size=480x250]
 *
 * `owner` is the owner's camera of 27 December 2026 on seed 333581. `grand` stands on the lowest dry
 * ground about one and a half radii from the grandest mountain of any seed and looks at its middle,
 * so the other seeds have a fixed eye that no one chose by taste.
 *
 * The planet's bend is the game's own (curve.ts, roundness 1): the ray is brought back to the flat
 * world before the height is read. One process, a few seconds, no loop.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'
import { planetRadius } from '../src/world/curve'
import { applyPlanet } from '../src/world/planets'
import { fissureAt, fissureHalfWidth, FISSURE_TRACE, buildFireFissures } from '../src/world/terrain/fireFissures'
import { generateTerrain } from '../src/world/terrain/generate'
import { HeightSampler } from '../src/world/terrain/sampler'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { volcanicSoilShareAt } from '../src/world/terrain/surface'

const flag = (name: string, fallback: string): string => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback
const out = process.argv[2]
if (!out || out.startsWith('--')) throw new Error('usage: fissure-view.ts <out folder> [--seed=] [--eye=owner|grand] [--size=WxH]')
const seed = Number(flag('seed', '333581')), eyeName = flag('eye', seed === 333581 ? 'owner' : 'grand')
const [W, H] = flag('size', '480x250').split('x').map(Number)

const t0 = performance.now()
applyPlanet('volcanic', seed, { source: 'preset' })
const data = generateTerrain(seed, currentTerrainSettings())
const t1 = performance.now()
// Traced again here, so that numbers given on the command line would reach it; FISSURE_TRACE is the one place for them.
const said: string[] = []
const f = buildFireFissures(data, FISSURE_TRACE, process.argv.includes('--tell') ? what => said.push(what) : undefined)
if (!f) throw new Error('this world has no fissures: not Fire')
const sampler = new HeightSampler(data)
const h = (x: number, z: number): number => sampler.heightAt(x, z)
const R = planetRadius(data.size)

type Eye = { at: [number, number, number]; look: [number, number, number]; fov: number }
let eye: Eye
if (eyeName === 'owner') eye = { at: [286.5, 21.5, 20.9], look: [255.3, 35.5, 124.9], fov: 62 }
else {
  const m = [...f.mountains].sort((a, b) => b.rise - a.rise)[0]
  let best: [number, number, number] | null = null
  // Near enough to fill the picture: the planet is small, and at 250 m the ground has already bent 54 m down.
  for (let a = 0; a < 24; a++) for (const r of [170, 210, 250]) {
    const x = m.x + Math.cos(a * Math.PI / 12) * r, z = m.z + Math.sin(a * Math.PI / 12) * r, y = h(x, z)
    if (y > 4 && (!best || y < best[1])) best = [x, y, z]
  }
  if (!best) throw new Error('no dry ground round the grandest mountain')
  const off = Math.hypot(m.x - best[0], m.z - best[2])
  eye = { at: [best[0], best[1] + 2.5, best[2]], look: [m.x, best[1] + (m.y - best[1]) * 0.45 - off * off / (2 * R), m.z], fov: 62 }
}

// The camera's frame.
const sub = (a: number[], b: number[]): number[] => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const norm = (a: number[]): number[] => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }
const cross = (a: number[], b: number[]): number[] => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const fwd = norm(sub(eye.look, eye.at)), right = norm(cross(fwd, [0, 1, 0])), up = cross(right, fwd)
const tan = Math.tan(eye.fov * Math.PI / 360), pixelAngle = 2 * tan / H

/** A point of the drawn (bent) world back in the flat one: its place and its height above the sphere. */
const flat = (px: number, py: number, pz: number, o: { x: number; y: number; z: number }): void => {
  const dx = px - eye.at[0], dz = pz - eye.at[2], hor = Math.hypot(dx, dz), qy = py + R
  const d = R * Math.atan2(hor, qy), s = hor > 1e-6 ? d / hor : 1
  o.x = eye.at[0] + dx * s; o.z = eye.at[2] + dz * s; o.y = Math.hypot(hor, qy) - R
}

const smooth01 = (t: number): number => { const c = t < 0 ? 0 : t > 1 ? 1 : t; return c * c * (3 - 2 * c) }
const hash1 = (k: number): number => { const v = Math.sin(k * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v) }
const noise1 = (t: number): number => { const k = Math.floor(t); return hash1(k) + (hash1(k + 1) - hash1(k)) * smooth01(t - k) }
const px = new Uint8Array(W * H * 3), p = { x: 0, y: 0, z: 0 }, read = { distance: 0, heat: 0 }
const light = norm([0.5, 0.7, -0.4])
let lit = 0, ground = 0
const columns = new Uint32Array(W)
for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
  const sx = (2 * (i + 0.5) / W - 1) * tan * W / H, sy = (1 - 2 * (j + 0.5) / H) * tan
  const dir = norm([fwd[0] + right[0] * sx + up[0] * sy, fwd[1] + right[1] * sx + up[1] * sy, fwd[2] + right[2] * sx + up[2] * sy])
  let t = 1, last = 1, hit = -1
  while (t < 1500) {
    flat(eye.at[0] + dir[0] * t, eye.at[1] + dir[1] * t, eye.at[2] + dir[2] * t, p)
    if (p.y < h(p.x, p.z)) { hit = t; break }
    last = t
    t += Math.max(0.6, t * 0.012)
  }
  const k = (j * W + i) * 3
  if (hit < 0) { px[k] = 20; px[k + 1] = 16; px[k + 2] = 12; continue }
  // Between the last ray point above the ground and the first below it.
  let lo = last, hi = hit
  for (let s = 0; s < 8; s++) {
    const mid = (lo + hi) / 2
    flat(eye.at[0] + dir[0] * mid, eye.at[1] + dir[1] * mid, eye.at[2] + dir[2] * mid, p)
    if (p.y < h(p.x, p.z)) hi = mid; else lo = mid
  }
  flat(eye.at[0] + dir[0] * hi, eye.at[1] + dir[1] * hi, eye.at[2] + dir[2] * hi, p)
  ground++
  const y = h(p.x, p.z), gx = (h(p.x + 2, p.z) - h(p.x - 2, p.z)) / 4, gz = (h(p.x, p.z + 2) - h(p.x, p.z - 2)) / 4
  const n = norm([-gx, 1, -gz])
  const shade = 0.1 + 0.5 * Math.max(0, n[0] * light[0] + n[1] * light[1] + n[2] * light[2])
  const soil = volcanicSoilShareAt(sampler, p.x, p.z, y)
  // Rock grey, soil brown, the lava sea a dull red: enough to tell where a line may lie.
  let r = shade * (70 + 70 * soil), g = shade * (72 + 20 * soil), b = shade * (80 - 30 * soil)
  if (y < 1) { r = 90; g = 30; b = 10 }
  fissureAt(f, p.x, p.z, read)
  const heat = Math.abs(read.heat)
  if (heat > 0.004 && soil < 0.5) {
    // As the ground draws it: a line thinner than a pixel dims.
    // The map's distance as it is. A crack down the fall line is measured along the contour, where map and ground agree;
    // the game stretches only the part of the offset that climbs (volcanicRifts.ts), which this look leaves out.
    let half = fissureHalfWidth(read.heat), d = read.distance, crust = 0
    const aa = Math.max(0.01, hi * pixelAngle * 0.5)
    // On a wall the map cannot hold a fissure's steps and swelling: a 70 m crack down a 76 degree cliff is two
    // texels long. But the vector to the line is exact there. So the wall is given its own two directions, along
    // it (the vector, taken across the slope) and up (the height), and the crack's course and width are made
    // functions of the height. Blended in between 40 and 55 degrees, so nothing is done twice on a slope.
    const steep = Math.hypot(gx, gz), wall = flag('wall', '1') === '1' ? smooth01((steep - 0.84) / (1.43 - 0.84)) : 0
    if (wall > 0) {
      const vx = read.vx ?? 0, vz = read.vz ?? 0
      const along = -(vx * -gz + vz * gx) / steep
      // Each line its own heights: neighbours must not step at the same level.
      const up = y + ((p.x + vx) * 0.131 + (p.z + vz) * 0.173) * 7
      // A stretch held for 6 to 15 m, then a quick jump of 0.5 to 2 m aside; under it a wander on two finer scales.
      const level = up / 11 + (noise1(up * 0.07) - 0.5) * 0.9, cell = Math.floor(level), within = level - cell
      const jump = (k: number): number => (hash1(k) - 0.5) * 2.2
      // Between the jumps a folded line with corners (volcanicRifts.ts has the same).
      const fold = (x: number): number => { const k = Math.floor(x); return hash1(k) + (hash1(k + 1) - hash1(k)) * (x - k) - 0.5 }
      const aside = jump(cell) + (jump(cell + 1) - jump(cell)) * smooth01((within - 0.9) / 0.1) + fold(up * 0.29) * 2.2 + fold(up * 0.9 + 5) * 0.5
      // Its width by the height too: from a hand to 2.5 m, closing here and there.
      const wide = Math.min(1, Math.max(0, 0.33 * Math.sin(up * 0.35) + 0.4 * Math.sin(up * 0.13 + 2) + 0.5))
      const halfWall = (0.05 + 1.2 * Math.min(1, wide)) * smooth01((heat - 0.03) / 0.27) * (wide > 0.02 ? 1 : 0)
      d += (Math.abs(along - aside) - d) * wall
      half += (halfWall - half) * wall
      // Islands of dark crust in the wide parts.
      if (half > 0.7 && noise1(up * 0.25 + 11) > 0.8 && Math.abs(along - aside) < half * 0.55) crust = wall
    }
    const e = Math.min(1, Math.max(0, (half + aa - d) / (2 * aa))), open = e * Math.min(1, half * 2 / aa)
    if (open > 0.02) {
      const glow = open * (0.5 + 0.5 * heat) * (1 - 0.85 * crust)
      r += (255 - r) * glow; g += (150 + 80 * heat - g) * glow; b += (30 - b) * glow
      if (open > 0.3) { lit++; columns[i]++ }
    }
  }
  px[k] = Math.min(255, r); px[k + 1] = Math.min(255, g); px[k + 2] = Math.min(255, b)
}

// A PNG by hand: no image library for one flat picture.
const chunk = (type: string, body: Buffer): Buffer => {
  const head = Buffer.alloc(8), tail = Buffer.alloc(4), typed = Buffer.concat([Buffer.from(type), body])
  head.writeUInt32BE(body.length, 0); head.write(type, 4); tail.writeUInt32BE(crc32(typed), 0)
  return Buffer.concat([head, body, tail])
}
const raw = Buffer.alloc((W * 3 + 1) * H)
for (let j = 0; j < H; j++) Buffer.from(px.buffer, j * W * 3, W * 3).copy(raw, j * (W * 3 + 1) + 1)
const ihdr = Buffer.alloc(13)
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2
mkdirSync(out, { recursive: true })
const file = `${out}/${seed}-${eyeName}.png`
writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))

// Where in the picture the fire stands: the share of the ground that glows, and by thirds from left to right.
const third = [0, 0, 0]
columns.forEach((c, i) => { third[Math.min(2, Math.floor(i * 3 / W))] += c })
const streams = f.lines.filter(l => l.stream).length
console.log(`${file}: seed ${seed}, eye ${eyeName} at ${eye.at.map(v => v.toFixed(1)).join(', ')}; ${f.lines.length - streams} crack lines, ${streams} stream lines on ${f.mountains.length} mountains`)
console.log(`glowing ${lit} of ${ground} ground pixels (${(100 * lit / Math.max(1, ground)).toFixed(2)}%), left, middle, right third: ${third.join(', ')}`)
console.log(`world ${(t1 - t0).toFixed(0)} ms, trace ${f.ms.map(v => v.toFixed(1)).join(' + ')} ms, picture ${(performance.now() - t1).toFixed(0)} ms`)
// The mountains before the eye: which carry lines, and how much.
f.mountains.forEach((m, mi) => {
  const v = [m.x - eye.at[0], 0, m.z - eye.at[2]], d = Math.hypot(v[0], v[2])
  const side = (v[0] * right[0] + v[2] * right[2]) / Math.max(1, v[0] * fwd[0] + v[2] * fwd[2])
  if (d > 700 || v[0] * fwd[0] + v[2] * fwd[2] < 0 || Math.abs(side) > tan * W / H) return
  const own = f.lines.filter(l => l.mountain === mi)
  let metres = 0
  for (const l of own) for (let s = 0; s + 4 < l.points.length; s += 4) metres += Math.hypot(l.points[s + 4] - l.points[s], l.points[s + 6] - l.points[s + 2])
  console.log(`  mountain ${mi} at ${m.x.toFixed(0)}, ${m.z.toFixed(0)}: ${d.toFixed(0)} m off, ${side < 0 ? 'left' : 'right'} ${Math.abs(side).toFixed(2)}, top ${m.y.toFixed(0)}, rise ${m.rise.toFixed(0)}, radius ${m.radius}; ${own.filter(l => !l.stream).length} cracks, ${own.filter(l => l.stream).length} streams, ${metres.toFixed(0)} m`)
})
if (process.argv.includes('--lines')) f.lines.forEach((l, li) => {
  const m = f.mountains[l.mountain], v = [m.x - eye.at[0], m.z - eye.at[2]]
  if (Math.hypot(v[0], v[1]) > 450 || v[0] * fwd[0] + v[1] * fwd[2] < 0) return
  const q = l.points, e = q.length - 4
  let peak = 0
  for (let s = 3; s < q.length; s += 4) peak = Math.max(peak, q[s])
  console.log(`    line ${li} of mountain ${l.mountain} ${l.kind}${l.stream ? ' stream' : ''} sheet ${l.sheet} parent ${l.parent}: ${q[0].toFixed(0)}, ${q[1].toFixed(0)}, ${q[2].toFixed(0)} to ${q[e].toFixed(0)}, ${q[e + 1].toFixed(0)}, ${q[e + 2].toFixed(0)}; ${q.length / 4} points, peak ${peak.toFixed(2)}`)
})
// What the eye sees at a few places of the picture: where it is, how steep, how much soil, whose mountain.
if (process.argv.includes('--probe')) for (const v of [0.2, 0.35, 0.5, 0.62]) for (const u of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85]) {
  const sx = (2 * u - 1) * tan * W / H, sy = (1 - 2 * v) * tan
  const dir = norm([fwd[0] + right[0] * sx + up[0] * sy, fwd[1] + right[1] * sx + up[1] * sy, fwd[2] + right[2] * sx + up[2] * sy])
  let t = 1
  for (; t < 1500; t += Math.max(0.6, t * 0.012)) { flat(eye.at[0] + dir[0] * t, eye.at[1] + dir[1] * t, eye.at[2] + dir[2] * t, p); if (p.y < h(p.x, p.z)) break }
  if (t >= 1500) { console.log(`  probe ${u}, ${v}: sky`); continue }
  const y = h(p.x, p.z), slope = Math.hypot(h(p.x + 8, p.z) - h(p.x - 8, p.z), h(p.x, p.z + 8) - h(p.x, p.z - 8)) / 16
  let near = 0
  f.mountains.forEach((m, mi) => { if (Math.hypot(m.x - p.x, m.z - p.z) < Math.hypot(f.mountains[near].x - p.x, f.mountains[near].z - p.z)) near = mi })
  const m = f.mountains[near]
  console.log(`  probe ${u}, ${v}: ${p.x.toFixed(0)}, ${y.toFixed(0)}, ${p.z.toFixed(0)} at ${t.toFixed(0)} m; slope ${slope.toFixed(2)}, soil ${volcanicSoilShareAt(sampler, p.x, p.z, y).toFixed(2)}; mountain ${near} is ${Math.hypot(m.x - p.x, m.z - p.z).toFixed(0)} m off, its top ${m.y.toFixed(0)}, rise ${m.rise.toFixed(0)}`)
}
for (const line of said) console.log(line)
