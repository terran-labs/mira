/**
 * Procedural 1024x1024 vegetation atlas painter for live Glacial (Ice) flora (#802).
 *
 * Pure TypeScript computation with zero Three.js dependencies (worker-safe), using
 * power-of-two aligned tiles with clear gutters and coverage-preserving premultiplied
 * mipmaps so far crowns stay full without dissolving.
 *
 * Layout (1024 x 1024 base units, scalable by `res`):
 *   [ bristleconeNeedle 512x256 @ (0, 0) ]   [ bristleconeBark 512x512 @ (512, 0) ]
 *   [ frostCrystal      512x512 @ (0, 512) ]
 */
import { pperlin, rng } from '../noise'

export const GLACIAL_ATLAS_W = 1024
export const GLACIAL_ATLAS_H = 1024
export const GLACIAL_ALPHA_CUTOFF = 0.5

export type GlacialSprayTile = 'bristleconeNeedle'
export type GlacialSurfaceTile = 'bristleconeBark' | 'frostCrystal'

interface Rect { x: number; y: number; w: number; h: number }

const SPRAY: Record<GlacialSprayTile, Rect> = {
  bristleconeNeedle: { x: 0, y: 0, w: 512, h: 256 },
}

const SURFACE: Record<GlacialSurfaceTile, Rect> = {
  bristleconeBark: { x: 512, y: 0, w: 512, h: 512 },
  frostCrystal: { x: 0, y: 512, w: 512, h: 512 },
}

const GUTTER = 6

/** Atlas UV for alpha-cutout bristlecone needle spray cards (u along length, v across width). */
export function glacialSprayUV(tile: GlacialSprayTile, u: number, v: number): [number, number] {
  const r = SPRAY[tile]
  const x = r.x + GUTTER + u * (r.w - 2 * GUTTER)
  const y = r.y + GUTTER + v * (r.h - 2 * GUTTER)
  return [x / GLACIAL_ATLAS_W, y / GLACIAL_ATLAS_H]
}

/** Atlas UV for opaque bristlecone bark or crystalline ice-lotus tiles (safe inner margin). */
export function glacialSurfaceUV(tile: GlacialSurfaceTile, u: number, v: number): [number, number] {
  const r = SURFACE[tile]
  const uc = Math.max(0, Math.min(1, u))
  const vc = Math.max(0, Math.min(1, v))
  const x = r.x + 4 + uc * (r.w - 8)
  const y = r.y + 4 + vc * (r.h - 8)
  return [x / GLACIAL_ATLAS_W, y / GLACIAL_ATLAS_H]
}

type RGB = readonly [number, number, number]
const srgb = (hex: number): RGB => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]
const scale = (a: RGB, s: number): RGB => [a[0] * s, a[1] * s, a[2] * s]
const smoothstep01 = (e0: number, e1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

class PaintCanvas {
  readonly W: number
  readonly r: Float32Array
  readonly g: Float32Array
  readonly b: Float32Array
  readonly a: Float32Array

  constructor(readonly res = 1) {
    this.W = GLACIAL_ATLAS_W * res
    const n = this.W * GLACIAL_ATLAS_H * res
    this.r = new Float32Array(n)
    this.g = new Float32Array(n)
    this.b = new Float32Array(n)
    this.a = new Float32Array(n)
  }

  stroke(
    clip: Rect,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    w0: number,
    w1: number,
    c0: RGB,
    c1: RGB,
    opacity = 1,
  ): void {
    const k = this.res
    if (k !== 1) {
      x0 *= k; y0 *= k; x1 *= k; y1 *= k; w0 *= k; w1 *= k
      clip = { x: clip.x * k, y: clip.y * k, w: clip.w * k, h: clip.h * k }
    }
    const gutter = GUTTER * k
    const W = this.W
    const dx = x1 - x0
    const dy = y1 - y0
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-6) return
    const pad = Math.max(w0, w1) + 1.5
    const minX = Math.max(clip.x + gutter, Math.floor(Math.min(x0, x1) - pad))
    const maxX = Math.min(clip.x + clip.w - gutter - 1, Math.ceil(Math.max(x0, x1) + pad))
    const minY = Math.max(clip.y + gutter, Math.floor(Math.min(y0, y1) - pad))
    const maxY = Math.min(clip.y + clip.h - gutter - 1, Math.ceil(Math.max(y0, y1) + pad))
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5 - x0
        const py = y + 0.5 - y0
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2))
        const ex = px - t * dx
        const ey = py - t * dy
        const half = (w0 + (w1 - w0) * t) * 0.5
        const reach = half + 0.5
        const d2 = ex * ex + ey * ey
        if (d2 >= reach * reach) continue
        const cover = Math.min(1, reach - Math.sqrt(d2)) * opacity
        if (cover <= 0) continue
        const i = y * W + x
        const keep = 1 - cover
        this.r[i] = this.r[i] * keep + (c0[0] + (c1[0] - c0[0]) * t) * cover
        this.g[i] = this.g[i] * keep + (c0[1] + (c1[1] - c0[1]) * t) * cover
        this.b[i] = this.b[i] * keep + (c0[2] + (c1[2] - c0[2]) * t) * cover
        this.a[i] = this.a[i] * keep + cover
      }
    }
  }

  dot(clip: Rect, cx: number, cy: number, radius: number, col: RGB, opacity = 1): void {
    this.stroke(clip, cx - 0.1, cy, cx + 0.1, cy, radius * 2, radius * 2, col, col, opacity)
  }
}

/** Rime-frosted evergreen bottle-brush needle spray tile for Frost-Crowned Bristlecones. */
function drawBristleconeNeedle(c: PaintCanvas, tile: Rect, seed: number): void {
  const random = rng(seed)
  const darkTeal = srgb(0x1b3a3c)
  const midPine = srgb(0x2f6062)
  const frostBlue = srgb(0x98cddc)
  const snowTip = srgb(0xebf7fc)
  const wood = srgb(0x7c7672)

  const x0 = tile.x + GUTTER + 4
  const x1 = tile.x + tile.w - GUTTER - 6
  const cy = tile.y + tile.h * 0.5
  const halfH = tile.h * 0.5 - GUTTER - 4
  const length = x1 - x0

  const drawTuftBranch = (ax: number, ay: number, angle: number, reach: number, tone: number) => {
    const ux = Math.cos(angle)
    const uy = Math.sin(angle)
    const ex = ax + ux * reach
    const ey = ay + uy * reach

    // Pass 1: dense dark pine core needles
    for (let s = 4; s < reach; s += 2.0) {
      const t = s / reach
      const bx = ax + ux * s
      const by = ay + uy * s
      const env = Math.sin(Math.PI * Math.min(1, 0.15 + t * 0.85))
      for (let k = 0; k < 4; k++) {
        const side = k % 2 === 0 ? 1 : -1
        const nAng = angle + side * (0.45 + random() * 0.85)
        const nLen = (11 + 11 * env) * (0.65 + random() * 0.5)
        const shade = tone * (0.62 + random() * 0.25)
        c.stroke(
          tile,
          bx,
          by,
          bx + Math.cos(nAng) * nLen,
          by + Math.sin(nAng) * nLen,
          1.7,
          0.7,
          scale(darkTeal, shade),
          scale(midPine, shade * 1.15),
        )
      }
    }

    // Pass 2: frost-dusted outer needles and rimed white-cyan tips
    for (let s = 8; s < reach; s += 2.6) {
      const t = s / reach
      const bx = ax + ux * s
      const by = ay + uy * s
      const env = Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.8))
      for (let k = 0; k < 3; k++) {
        const side = random() < 0.5 ? 1 : -1
        const nAng = angle + side * (0.35 + random() * 0.78)
        const nLen = (12 + 12 * env) * (0.7 + random() * 0.45)
        const frost = smoothstep01(0.25, 0.95, t + (random() - 0.3) * 0.5)
        const baseCol = mix(midPine, frostBlue, frost * 0.45)
        const tipCol = mix(frostBlue, snowTip, 0.35 + frost * 0.65)
        c.stroke(
          tile,
          bx,
          by,
          bx + Math.cos(nAng) * nLen,
          by + Math.sin(nAng) * nLen,
          1.5,
          0.85,
          baseCol,
          tipCol,
          0.92,
        )
      }
    }

    // Subtle rime snow dots clinging along upper needle clusters
    for (let s = reach * 0.35; s < reach; s += 7 + random() * 5) {
      const bx = ax + ux * s + (random() - 0.5) * 9
      const by = ay + uy * s + (random() - 0.5) * 9
      c.dot(tile, bx, by, 1.8 + random() * 2.4, snowTip, 0.78)
    }

    c.stroke(tile, ax, ay, ex, ey, 3.0, 1.1, scale(wood, 0.8), wood, 0.72)
  }

  for (let i = 0; i < 8; i++) {
    const t = 0.1 + (i / 7) * 0.78
    const rx = x0 + t * length
    const ry = cy + Math.sin(t * Math.PI * 2) * 5
    const env = Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.8))
    for (const side of [-1, 1]) {
      const reach = halfH * (0.42 + 0.65 * env) * (0.75 + random() * 0.4)
      drawTuftBranch(rx, ry, side * (0.55 + random() * 0.45), reach, 0.82 + 0.25 * t)
    }
  }
  drawTuftBranch(x0, cy, 0, length * 0.96, 1.0)
}

function fillSurface(c: PaintCanvas, tile: Rect, fn: (u: number, v: number) => RGB): void {
  const tw = tile.w * c.res
  const th = tile.h * c.res
  const ox = tile.x * c.res
  const oy = tile.y * c.res
  for (let y = 0; y < th; y++) {
    const v = y / th
    for (let x = 0; x < tw; x++) {
      const u = x / tw
      const col = fn(u, v)
      const i = (oy + y) * c.W + (ox + x)
      c.r[i] = col[0]
      c.g[i] = col[1]
      c.b[i] = col[2]
      c.a[i] = 1
    }
  }
}

export interface GlacialAtlasLevel {
  data: Uint8Array
  width: number
  height: number
}

/** Paint all Glacial tiles + coverage-preserving premultiplied mipmap chain. */
export function glacialAtlasLevels(res = 1): GlacialAtlasLevel[] {
  const c = new PaintCanvas(res)
  const AW = GLACIAL_ATLAS_W * res
  const AH = GLACIAL_ATLAS_H * res

  drawBristleconeNeedle(c, SPRAY.bristleconeNeedle, 8024)

  // Spirally weathered silver-white deadwood + soft cinnamon live-bark ribbon
  {
    const silver = srgb(0xdce3e8)
    const pearl = srgb(0xb0bcc6)
    const cinnamon = srgb(0x8a6955)
    const groove = srgb(0x6c757e)
    fillSurface(c, SURFACE.bristleconeBark, (u, v) => {
      const su = (u + v * 0.42) % 1
      const warp = 0.18 * pperlin(u * 4, v * 4, 8051, 4, 4)
      const flute = Math.abs(((su * 8 + warp * 1.8) % 1) - 0.5) * 2
      const ridge = smoothstep01(0.12, 0.72, flute)
      const ribbon = smoothstep01(0.42, 0.66, pperlin(su * 3, v * 2, 8052, 3, 2))
      const grain = 0.91 + 0.16 * pperlin(su * 30, v * 24, 8053, 30, 24)
      const wood = mix(mix(pearl, silver, ridge), cinnamon, ribbon * 0.38)
      return scale(mix(groove, wood, 0.38 + 0.62 * ridge), grain)
    })
  }

  // Crystalline Ice-Lotus faceted frost-vein texture
  {
    const ice = srgb(0xc8e4f6)
    const alabaster = srgb(0xf4fbff)
    const deep = srgb(0x8bbad8)
    fillSurface(c, SURFACE.frostCrystal, (u, v) => {
      const rib = 0.5 + 0.5 * Math.sin(u * Math.PI * 16 + pperlin(u * 6, v * 6, 8081, 6, 6) * 2)
      const facet = smoothstep01(0.15, 0.85, pperlin(u * 12, v * 8, 8082, 12, 8) * 0.5 + 0.5)
      const rime = smoothstep01(0.55, 0.85, pperlin(u * 26, v * 26, 8083, 26, 26) * 0.5 + 0.5)
      return mix(mix(deep, ice, rib * 0.55 + facet * 0.45), alabaster, rime * 0.72)
    })
  }

  // Unpremultiply alpha-cutout spray tile and bleed mean foliage color into clear texels
  const sprayTiles = Object.values(SPRAY).map(t => ({
    x: t.x * res,
    y: t.y * res,
    w: t.w * res,
    h: t.h * res,
  }))

  for (const tile of sprayTiles) {
    let sr = 0, sg = 0, sb = 0, sa = 0
    for (let y = tile.y; y < tile.y + tile.h; y++) {
      for (let x = tile.x; x < tile.x + tile.w; x++) {
        const i = y * AW + x
        sr += c.r[i]; sg += c.g[i]; sb += c.b[i]; sa += c.a[i]
      }
    }
    const mr = sa > 1e-4 ? sr / sa : 0.28
    const mg = sa > 1e-4 ? sg / sa : 0.44
    const mb = sa > 1e-4 ? sb / sa : 0.46
    for (let y = tile.y; y < tile.y + tile.h; y++) {
      for (let x = tile.x; x < tile.x + tile.w; x++) {
        const i = y * AW + x
        const a = c.a[i]
        const w = Math.min(1, a * 4)
        c.r[i] = a > 1e-4 ? (c.r[i] / a) * w + mr * (1 - w) : mr
        c.g[i] = a > 1e-4 ? (c.g[i] / a) * w + mg * (1 - w) : mg
        c.b[i] = a > 1e-4 ? (c.b[i] / a) * w + mb * (1 - w) : mb
      }
    }
  }

  // Coverage-preserving mipmap chain
  const BINS = 2048
  const coverageTable = (a: Float32Array, w: number, tile: Rect, level: number) => {
    const s = 1 << level
    const above = new Uint32Array(BINS + 2)
    let total = 0
    for (let y = tile.y / s; y < (tile.y + tile.h) / s; y++) {
      for (let x = tile.x / s; x < (tile.x + tile.w) / s; x++) {
        total++
        above[Math.min(BINS, Math.floor(a[y * w + x] * BINS))]++
      }
    }
    for (let b = BINS - 1; b >= 0; b--) above[b] += above[b + 1]
    return (gain: number) => {
      const threshold = GLACIAL_ALPHA_CUTOFF / gain
      return threshold > 1 ? 0 : above[Math.min(BINS, Math.ceil(threshold * BINS))] / total
    }
  }
  const target = sprayTiles.map(tile => coverageTable(c.a, AW, tile, 0)(1))

  const levels: GlacialAtlasLevel[] = []
  let w = AW
  let h = AH
  let r = c.r
  let g = c.g
  let b = c.b
  let a = c.a

  for (let level = 0; ; level++) {
    const data = new Uint8Array(w * h * 4)
    const gains = new Float32Array(w * h).fill(1)
    if (level > 0) {
      sprayTiles.forEach((tile, k) => {
        if (tile.w >> level < 2) return
        const coverage = coverageTable(a, w, tile, level)
        let lo = 1
        let hi = 6
        for (let it = 0; it < 18; it++) {
          const mid = (lo + hi) / 2
          if (coverage(mid) < target[k]) lo = mid
          else hi = mid
        }
        const s = 1 << level
        for (let y = tile.y / s; y < (tile.y + tile.h) / s; y++) {
          for (let x = tile.x / s; x < (tile.x + tile.w) / s; x++) gains[y * w + x] = hi
        }
      })
    }
    for (let i = 0; i < w * h; i++) {
      const o = i * 4
      data[o] = Math.round(255 * Math.min(1, Math.max(0, r[i])))
      data[o + 1] = Math.round(255 * Math.min(1, Math.max(0, g[i])))
      data[o + 2] = Math.round(255 * Math.min(1, Math.max(0, b[i])))
      data[o + 3] = Math.round(255 * Math.min(1, a[i] * gains[i]))
    }
    levels.push({ data, width: w, height: h })
    if (w === 1 && h === 1) break

    const nw = Math.max(1, w >> 1)
    const nh = Math.max(1, h >> 1)
    const nr = new Float32Array(nw * nh)
    const ng = new Float32Array(nw * nh)
    const nb = new Float32Array(nw * nh)
    const na = new Float32Array(nw * nh)
    for (let y = 0; y < nh; y++) {
      for (let x = 0; x < nw; x++) {
        let sr = 0, sg = 0, sb = 0, sa = 0, cr = 0, cg = 0, cb = 0
        for (let j = 0; j < 2; j++) {
          for (let k = 0; k < 2; k++) {
            const sx = Math.min(w - 1, x * 2 + k)
            const sy = Math.min(h - 1, y * 2 + j)
            const i = sy * w + sx
            const al = a[i]
            sr += r[i] * al; sg += g[i] * al; sb += b[i] * al; sa += al
            cr += r[i]; cg += g[i]; cb += b[i]
          }
        }
        const o = y * nw + x
        na[o] = sa / 4
        nr[o] = sa > 1e-4 ? sr / sa : cr / 4
        ng[o] = sa > 1e-4 ? sg / sa : cg / 4
        nb[o] = sa > 1e-4 ? sb / sa : cb / 4
      }
    }
    r = nr; g = ng; b = nb; a = na; w = nw; h = nh
  }
  return levels
}
