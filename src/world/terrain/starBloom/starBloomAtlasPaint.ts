/**
 * The star-bloom atlas, painted at run time (issue 802 study). Pure arithmetic on typed arrays:
 * no canvas, no image, safe in a worker.
 *
 * Four tiles, each 256 x 512 in a 1024 x 512 atlas:
 *   0  petal, inner face   midrib, arcing side veins, fine parallel veins, a net of small
 *                          veins and throat freckles
 *   1  petal, outer face   raised parallel ribs and fine striations
 *   2  bark                the pedestal's fibres, wrinkles and pores, across one flute
 *                          (valley at u 0, crest at u 1; the mesh mirrors it round the stem)
 *   3  pad                 one half sector of a floating pad: forked radial veins and a rim
 *
 * Colour is painted close to white so the mesh's vertex colour carries the hue (one tile
 * serves every petal of every species). Green doubles as height for the bump: veins are
 * darker, so they read as recessed. Alpha is the light mask: where the plant glows at night.
 */
import { fbm, perlin, hash2 as hashBits } from '../noise'

/** A lattice hash in 0..1. */
const hash2 = (ix: number, iy: number, seed: number) => hashBits(ix, iy, seed) / 4294967296

export const BLOOM_ATLAS_W = 1024
export const BLOOM_ATLAS_H = 512
export const BLOOM_TILE_W = 256
export type BloomTile = 0 | 1 | 2 | 3
/** Texels kept clear at a tile's edge so bilinear taps stay inside it. */
const INSET = 2

/** Atlas UV for a point of a tile: u across (0..1), v along (0..1). */
export function bloomUV(tile: BloomTile, u: number, v: number): [number, number] {
  const x = tile * BLOOM_TILE_W + INSET + Math.min(1, Math.max(0, u)) * (BLOOM_TILE_W - 2 * INSET)
  const y = INSET + Math.min(1, Math.max(0, v)) * (BLOOM_ATLAS_H - 2 * INSET)
  return [x / BLOOM_ATLAS_W, y / BLOOM_ATLAS_H]
}

const sat = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
const smooth = (a: number, b: number, x: number) => { const t = sat((x - a) / (b - a)); return t * t * (3 - 2 * t) }
const bell = (x: number, w: number) => Math.exp(-(x * x) / (w * w))
const fract = (x: number) => x - Math.floor(x)

type Texel = [number, number, number, number]

/** x across the petal (-1..1, 0 is the midrib), v from claw (0) to tip (1). */
function innerPetal(x: number, v: number): Texel {
  const ax = Math.abs(x)
  const wob = fbm(x * 3 + 11, v * 6, 71, 3)
  const mid = bell(x, 0.05 + 0.03 * (1 - v)) * (1 - 0.55 * v)
  // Side veins leave the midrib and arc towards the tip, alternating left and right.
  const s = v * 11 - Math.pow(ax, 0.82) * 3.4 + 0.22 * wob + (x < 0 ? 0.5 : 0)
  const sec = bell(fract(s) - 0.5, 0.085) * smooth(0.02, 0.14, ax) * (1 - 0.65 * ax * ax) * smooth(1, 0.82, v)
  const par = Math.pow(0.5 + 0.5 * Math.cos(x * Math.PI * 14 + wob), 8)
  const net = 1 - smooth(0, 0.055, Math.abs(perlin(x * 10 + 3, v * 36, 19)))
  // Throat freckles: one jittered dot in most cells of a grid, thinning out up the petal.
  const cx = x * 9, cy = v * 42
  const ix = Math.floor(cx), iy = Math.floor(cy)
  const here = hash2(ix, iy, 5)
  const dx = cx - ix - (0.3 + 0.4 * hash2(ix, iy, 6)), dy = cy - iy - (0.3 + 0.4 * hash2(ix, iy, 7))
  const radius = 0.14 + 0.22 * hash2(ix, iy, 8)
  const freckle = here > 0.35 + 0.9 * v ? smooth(radius, radius * 0.45, Math.hypot(dx, dy)) : 0
  const vein = Math.max(mid, sec * 0.8, par * 0.32, net * 0.3)
  const mottle = 0.955 + 0.045 * fbm(x * 5, v * 9, 23, 3)
  const k = vein * 0.78, f = freckle * 0.7
  const r = mottle * (1 - k * 0.4) * (1 - f * 0.22)
  const g = mottle * (1 - k * 0.62) * (1 - f * 0.55)
  const b = mottle * (1 - k * 0.32) * (1 - f * 0.42)
  const glow = Math.max(mid * 0.95, sec * 0.8, par * 0.26, net * 0.22, freckle * 0.9) * (1 - Math.pow(ax, 6))
  return [r, g, b, glow]
}

function outerPetal(x: number, v: number): Texel {
  const wob = perlin(x * 4, v * 7, 41)
  const rib = Math.pow(0.5 + 0.5 * Math.cos(x * Math.PI * 8), 3)
  const fine = 0.5 + 0.5 * Math.cos(x * Math.PI * 56 + wob * 3)
  const bloomDust = 0.94 + 0.06 * fbm(x * 7, v * 12, 43, 3)
  const tone = (0.6 + 0.4 * rib) * (0.93 + 0.07 * fine) * bloomDust
  return [tone, tone * (0.97 + 0.03 * rib), tone, rib * 0.5 * (1 - 0.5 * v)]
}

/** x from a flute's valley (0) to its crest (1), v up the pedestal. */
function bark(x: number, v: number): Texel {
  const n1 = perlin(x * 9, v * 5, 61), n2 = perlin(x * 26, v * 13, 62), n3 = perlin(x * 60, v * 30, 63)
  const wrinkle = Math.pow(0.5 + 0.5 * Math.sin(v * 110 + n1 * 5 + x * 3), 7)
  let tone = 0.74 + 0.14 * n1 + 0.09 * n2 + 0.05 * n3 + 0.1 * x - 0.1 * wrinkle
  // Pores: a jittered grid on the flanks and crest, each a pale wet core in a dark ring.
  const cx = x * 3.3 + 0.35 * n1, cy = v * 19 + 0.6 * n2
  const ix = Math.floor(cx), iy = Math.floor(cy)
  let core = 0
  if (hash2(ix, iy, 81) > 0.58 && x > 0.2) {
    const dx = (cx - ix - (0.3 + 0.4 * hash2(ix, iy, 82))) * 0.62, dy = cy - iy - (0.3 + 0.4 * hash2(ix, iy, 83))
    const d = Math.hypot(dx, dy), radius = 0.1 + 0.12 * hash2(ix, iy, 84)
    core = smooth(radius, radius * 0.4, d)
    tone -= 0.3 * smooth(radius * 2.1, radius, d) * (1 - core)
    tone += 0.12 * core
  }
  tone = sat(tone)
  return [tone * 0.98, tone, tone * 0.95, core]
}

/** x across half a sector of a pad (0 on a main vein), v from the stalk (0) to the rim (1). */
function pad(x: number, v: number): Texel {
  const wob = perlin(x * 3, v * 8, 91)
  const main = bell(x, 0.05 + 0.05 * (1 - v))
  // Each main vein forks past mid radius; the fork runs out to the sector's edge.
  const forkAt = sat((v - 0.42) / 0.58)
  const fork = v > 0.42 ? bell(x - forkAt * 0.92, 0.045) * smooth(0.42, 0.5, v) : 0
  const net = 1 - smooth(0, 0.06, Math.abs(perlin(x * 7 + 9, v * 30, 93)))
  const rings = 0.5 + 0.5 * Math.cos(v * 70 + wob * 4)
  const vein = Math.max(main, fork * 0.85, net * 0.3)
  const rim = smooth(0.86, 1, v)
  const tone = (0.9 + 0.05 * rings + 0.05 * wob) * (1 - 0.3 * vein)
  return [tone * (1 + 0.25 * rim), tone * (1 - 0.3 * rim + 0.08 * vein), tone * (1 - 0.25 * rim), Math.max(main, fork * 0.8) * 0.8 + net * 0.12]
}

export type BloomAtlasLevels = { data: Uint8Array; width: number; height: number }[]

/** Paint the atlas and its mips (box filtered, so thin veins fade instead of sparkling). */
export function starBloomAtlasLevels(): BloomAtlasLevels {
  const W = BLOOM_ATLAS_W, H = BLOOM_ATLAS_H
  const data = new Uint8Array(W * H * 4)
  const painters = [innerPetal, outerPetal, bark, pad] as const
  for (let tile = 0; tile < 4; tile++) {
    const paint = painters[tile]
    for (let y = 0; y < H; y++) {
      const v = sat((y + 0.5 - INSET) / (H - 2 * INSET))
      for (let px = 0; px < BLOOM_TILE_W; px++) {
        const u = sat((px + 0.5 - INSET) / (BLOOM_TILE_W - 2 * INSET))
        const [r, g, b, a] = tile < 2 ? paint(u * 2 - 1, v) : paint(u, v)
        const i = (y * W + tile * BLOOM_TILE_W + px) * 4
        data[i] = sat(r) * 255; data[i + 1] = sat(g) * 255; data[i + 2] = sat(b) * 255; data[i + 3] = sat(a) * 255
      }
    }
  }
  const levels: BloomAtlasLevels = [{ data, width: W, height: H }]
  let prev = levels[0]
  while (prev.width > 1 || prev.height > 1) {
    const w = Math.max(1, prev.width >> 1), h = Math.max(1, prev.height >> 1)
    const next = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 4; c++) {
      const x0 = Math.min(prev.width - 1, x * 2), x1 = Math.min(prev.width - 1, x * 2 + 1)
      const y0 = Math.min(prev.height - 1, y * 2), y1 = Math.min(prev.height - 1, y * 2 + 1)
      next[(y * w + x) * 4 + c] = (prev.data[(y0 * prev.width + x0) * 4 + c] + prev.data[(y0 * prev.width + x1) * 4 + c]
        + prev.data[(y1 * prev.width + x0) * 4 + c] + prev.data[(y1 * prev.width + x1) * 4 + c] + 2) >> 2
    }
    prev = { data: next, width: w, height: h }
    levels.push(prev)
  }
  return levels
}

/** Bytes the atlas holds on the GPU, mips included. */
export const bloomAtlasBytes = (levels: BloomAtlasLevels): number => levels.reduce((sum, l) => sum + l.data.byteLength, 0)
