/**
 * The hill round a spring, shaped before any cave is cut (#819).
 *
 * The owner, 24 December 2026: "All your caves are such hard cuts from the normal outer face of the
 * terrain. Can't you sculpt the terrain into the opening of the cave more?" So the ground turns in to
 * its water from sixty to ninety metres round, on the terrain's own height samples: the contours
 * bend back into a ravine that wanders to its head, spurs stand out on either hand, gullies come down
 * the brow, and hard beds stand as benches that run on into the cave's walls. The cave is then
 * solved from this ground, so there is no outline where the one stops and the other starts.
 *
 * Only + - * / and square roots decide a height, so every device shapes the same hill. Pure
 * TypeScript with no Three.js or Rapier imports.
 */
import { hash2, perlin, smoothstep } from '../noise'
import type { SpringSite } from './springSolve'

/** How far round the spring the hill may change, metres. */
export const HEAD_REACH = 92

export interface SpringHead<T extends SpringSite> {
  /** The spring at the head of its ravine, further in than where the water first left the hill. */
  site: T
  /** The first height sample changed, by column and row of the world's grid, how many each way, and their new heights. */
  ix: number
  iz: number
  wide: number
  heights: Float32Array
  /** How far the ground at a place must stay as it is, 0 to 1: the cave keeps out from under it too. */
  keep: (x: number, z: number) => number
  /** The shaped ground, on the triangles the collider uses. */
  heightAt: (x: number, z: number) => number
  /** The stream's way from the new spring to the old one, both left out. */
  course: { x: number; z: number }[]
}

/** The world's height grid: metres between samples, and half its side. */
export interface HeightGrid { cell: number; half: number }

/** 1 at the middle of a hump one either side of 0 wide, falling smoothly to nothing. */
const hump = (u: number): number => u * u < 1 ? (1 - u * u) * (1 - u * u) : 0

/**
 * Shape the ground round `from`. `keep` is how far the ground at a place must stay as it is, 1 on a
 * road, a pad or another river and 0 in open country. Ground is never raised along `below`, the
 * stream's own way downhill.
 */
export function shapeHead<T extends SpringSite>(
  from: T, heightAt: (x: number, z: number) => number, grid: HeightGrid, keep: (x: number, z: number) => number = () => 0,
  below: readonly { x: number; z: number }[] = [],
): SpringHead<T> {
  const { inX, inZ, seed, y } = from
  const one = (stream: number): number => hash2(seed, stream, 0x81a) / 4294967296
  // How far the ravine runs into the hill, how wide it opens, and which way it wanders.
  // A hill that already stands steep is turned less, or its headwall would be a sheer curtain.
  const steep = smoothstep(0.55, 1.3, Math.max(0, heightAt(from.x + inX * 30, from.z + inZ * 30) - y) / 30)
  const deep = (11 + 13 * one(1)) * (1 - 0.45 * steep), half = 19 + 17 * one(2), wander = 13 * (one(3) - 0.5), bend = 26 + 22 * one(4)
  // One spur may stand well out and the other hardly at all.
  const left = 9 * one(5) * one(6) + 1.5, right = 9 * one(7) * one(8) + 1.5
  const wall = (0.25 + 0.3 * one(9)) * (1 - 0.9 * steep), brow = 11 + 9 * one(10)
  const thick = 4.5 + 5 * one(11), bench = (1.2 + 2.6 * one(12)) * (1 - 0.5 * steep)
  // The same dip the cave's beds take (springSolve.ts), so a bench outside is a ledge inside.
  const dipX = 0.42 * perlin(from.x / 260, from.z / 260, 8191), dipZ = 0.42 * perlin(from.x / 260, from.z / 260, 8192)
  const gullies = Array.from({ length: 3 + Math.floor(3 * one(13)) }, (_, k) => ({
    at: (k - 1.5 + 0.8 * one(20 + k)) * (7 + 6 * one(30 + k)), cut: 1 + 2.8 * one(40 + k), wide: 4.5 + 3 * one(50 + k), lean: 0.5 * (one(60 + k) - 0.5), top: 45 + 35 * one(70 + k),
  }))
  /** Where the ravine's middle lies, metres to one side, `along` metres in. */
  const middle = (along: number): number => {
    const t = Math.max(0, along) / bend
    return wander * t * t / (1 + t * t) * 2 + 3.5 * Math.min(1, t * 2) * perlin(along / 17, seed % 977, 8193)
  }
  const shaped = (x: number, z: number): number => {
    const h = heightAt(x, z), dx = x - from.x, dz = z - from.z, away = Math.sqrt(dx * dx + dz * dz)
    if (away >= HEAD_REACH) return h
    const free = smoothstep(HEAD_REACH, HEAD_REACH * 0.62, away) * (1 - keep(x, z))
    if (free <= 0) return h
    const along = dx * inX + dz * inZ
    const side = -dx * inZ + dz * inX - middle(along) + 5 * perlin(x / 23, z / 23, seed + 71) * smoothstep(4, 16, Math.abs(-dx * inZ + dz * inX))
    // Each point takes the height of one further out. The turn is quickest just past the head, which
    // stands the headwall up, and eases away uphill.
    const run = smoothstep(-22, deep * 0.7, along) * (1 - wall * smoothstep(deep * 0.9, deep * 0.9 + brow, along)) * smoothstep(88, 30, along)
    const u = side / (half * (1 - 0.25 * smoothstep(0, 40, along)))
    let shift = deep * hump(u) * run
    shift -= (side > 0 ? right : left) * hump((Math.abs(u) - 1.15) / 0.75) * smoothstep(-16, 10, along) * smoothstep(80, 26, along)
    let g = heightAt(x - inX * shift * free, z - inZ * shift * free)
    const up = g - y
    // Hard beds stand forward and soft ones are eaten back, wherever there is face enough to show it.
    const q = (up + dx * dipX + dz * dipZ + 1.4 * perlin(x / 15, z / 15, seed + 72)) / thick, bed = Math.floor(q), part = q - bed
    const hard = (n: number): number => hash2(n, 78, seed) / 4294967296 - 0.5
    const stand = hard(bed) + (hard(bed + 1) - hard(bed)) * smoothstep(0.55, 1, part)
    const face = smoothstep(2, 7, up) * smoothstep(1.7, 0.7, Math.abs(u)) * smoothstep(70, 35, along)
    g = heightAt(x - inX * (shift - 2 * bench * stand * face) * free, z - inZ * (shift - 2 * bench * stand * face) * free)
    // Gullies spread up the brow from the head, deepest part way up.
    let cut = 0
    const fan = 1 + Math.max(0, along - deep) / 38
    for (const gully of gullies) {
      const line = (side / fan - gully.at - gully.lean * Math.max(0, along - deep) + 2.4 * perlin(x / 13, z / 13, seed + 73)) * fan / gully.wide
      cut = Math.max(cut, gully.cut * hump(line) * smoothstep(gully.top, gully.top * 0.5, along))
    }
    g -= cut * free * smoothstep(2.5, 9, up) * smoothstep(deep * 0.5, deep + 6, along + Math.abs(side) * 0.4)
    // The stream has worn a floor from the old spring to the new one, and its banks lie back from it.
    if (along > -14 && along < deep + 8) {
      const bank = Math.max(0, Math.abs(side) - 2.5), floor = y + 0.05 * Math.max(0, along) + 0.022 * bank * bank + 0.5 * Math.max(0, along - deep)
      if (floor < g) g += (floor - g) * free * smoothstep(-14, 0, along)
    }
    if (g > h && below.length) {
      let near = 26 * 26
      for (const p of below) near = Math.min(near, (p.x - x) * (p.x - x) + (p.z - z) * (p.z - z))
      g = h + (g - h) * smoothstep(9, 26, Math.sqrt(near))
    }
    return g
  }
  const { cell, half: edge } = grid
  const wide = 2 * Math.ceil(HEAD_REACH / cell) + 3
  const ix = Math.round((from.x + edge) / cell) - (wide - 1) / 2, iz = Math.round((from.z + edge) / cell) - (wide - 1) / 2
  const heights = new Float32Array(wide * wide)
  for (let b = 0; b < wide; b++) for (let a = 0; a < wide; a++) heights[b * wide + a] = shaped((ix + a) * cell - edge, (iz + b) * cell - edge)
  const at = (x: number, z: number): number => {
    const gx = (x + edge) / cell - ix, gz = (z + edge) / cell - iz
    if (!(gx >= 0 && gz >= 0 && gx < wide - 1 && gz < wide - 1)) return heightAt(x, z)
    const a = Math.floor(gx), b = Math.floor(gz), fx = gx - a, fz = gz - b, i = b * wide + a
    if (fx + fz <= 1) return heights[i] + (heights[i + 1] - heights[i]) * fx + (heights[i + wide] - heights[i]) * fz
    return heights[i + wide + 1] + (heights[i + wide] - heights[i + wide + 1]) * (1 - fx) + (heights[i + 1] - heights[i + wide + 1]) * (1 - fz)
  }
  const on = (along: number) => { const m = middle(along); return { x: from.x + inX * along - inZ * m, z: from.z + inZ * along + inX * m } }
  const { x, z } = on(deep), course: { x: number; z: number }[] = []
  for (let along = deep - 6; along > 3; along -= 6) course.push(on(along))
  return { site: { ...from, x, z, y: at(x, z) }, ix, iz, wide, heights, keep, heightAt: at, course }
}
