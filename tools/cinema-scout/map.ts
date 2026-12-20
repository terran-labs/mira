/** Top-down 8-bit PNG of a world with candidates marked: hill-shaded ground, water by depth. */
import sharp from 'sharp'
import type { World } from './world'
import type { Candidate } from './queries'
import { structures } from './structures'

export async function renderMap(w: World, rows: Candidate[], file: string, px = 1024): Promise<void> {
  const m = w.size / px, buf = Buffer.alloc(px * px * 3)
  for (let j = 0; j < px; j++) for (let i = 0; i < px; i++) {
    const x = -w.half + (i + 0.5) * m, z = -w.half + (j + 0.5) * m
    const g = w.ground(x, z), dep = w.depth(x, z), o = (j * px + i) * 3
    if (dep > 0) {
      const t = Math.min(1, dep / 30)
      buf[o] = 40 - 30 * t; buf[o + 1] = 150 - 100 * t; buf[o + 2] = 200 - 80 * t
    } else {
      const shade = Math.max(0.35, Math.min(1.2, 0.8 + (w.ground(x - m, z - m) - g) / m * 0.6))
      const hgt = Math.min(1, Math.max(0, g / 150))
      buf[o] = Math.min(255, (90 + 130 * hgt) * shade); buf[o + 1] = Math.min(255, (120 + 90 * hgt) * shade); buf[o + 2] = Math.min(255, (70 + 150 * hgt) * shade)
    }
  }
  const toPx = (x: number, z: number) => [Math.floor((w.wrap(x) + w.half) / m), Math.floor((w.wrap(z) + w.half) / m)]
  const dot = (x: number, z: number, r: number, c: [number, number, number]) => {
    const [ci, cj] = toPx(x, z)
    for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
      if (di * di + dj * dj > r * r) continue
      const i = (ci + di + px) % px, j = (cj + dj + px) % px, o = (j * px + i) * 3
      buf[o] = c[0]; buf[o + 1] = c[1]; buf[o + 2] = c[2]
    }
  }
  const line = (ax: number, az: number, bx: number, bz: number, c: [number, number, number]) => {
    const n = Math.ceil(Math.hypot(w.delta(ax, bx), w.delta(az, bz)) / m)
    for (let k = 0; k <= n; k++) dot(ax + w.delta(ax, bx) * k / n, az + w.delta(az, bz) * k / n, 0, c)
  }
  for (const s of structures(w)) dot(s.x, s.z, Math.max(2, Math.round(s.radius / m)), [120, 60, 160])
  for (const c of [...rows].reverse()) {
    const col: [number, number, number] = c.rank === 1 ? [230, 30, 30] : [250, 210, 40]
    if (c.path) for (let k = 1; k < c.path.length; k++) line(c.path[k - 1][0], c.path[k - 1][1], c.path[k][0], c.path[k][1], col)
    line(c.camera.position[0], c.camera.position[2], c.camera.aim[0], c.camera.aim[2], [255, 255, 255])
    dot(c.camera.position[0], c.camera.position[2], 2, [255, 255, 255])
    dot(c.place.x, c.place.z, 4, col)
  }
  await sharp(buf, { raw: { width: px, height: px, channels: 3 } }).png().toFile(file)
}
