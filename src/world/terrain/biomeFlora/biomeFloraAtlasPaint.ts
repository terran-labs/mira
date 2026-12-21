/**
 * Runtime procedural foliage, blossom, bark, and botanical skin atlas painter for Mira's
 * biome flora engine (#802).
 *
 * Pure TypeScript computation with zero Three.js dependencies (worker-safe), following the exact
 * architecture of `coniferAtlasPaint.ts`: power-of-two aligned tiles with clear gutters and
 * premultiplied coverage-preserving mipmaps so distant crowns stay full without dissolving.
 *
 * Layout (1024 x 1024 base units, res=1 -> ~5.33 MiB RGBA8 including full mip chain):
 *   Row 0 (y   0..255): [ dragonRosette 512x256 ][ future biome spray slot 512x256 ]
 *   Row 1 (y 256..511): [ future biome spray 512x256 ][ future biome spray 512x256 ]
 *   Row 2 (y 512..767): [ dragonBark 256 ][ succulentSkin 256 ][ cactusSkin 256 ][ desertBlossom 256 ]
 *   Row 3 (y 768..1023):[ future biome surface tiles 4 x 256x256 ]
 *
 * Only the active biome's tiles are painted at world load so Desert incurs zero cost for
 * future Fire, Glacial, Tropic, or Mire biomes, while every biome plugs into the exact same layout.
 */
import { pperlin, rng } from '../noise'

export const BIOME_FLORA_ATLAS_W = 1024
export const BIOME_FLORA_ATLAS_H = 1024
export const BIOME_FLORA_ALPHA_CUTOFF = 0.5

export type BiomeFloraId = 'desert'

export type BiomeSprayTile = 'dragonRosette' | 'desertBlossom'
export type BiomeSurfaceTile = 'dragonBark' | 'succulentSkin' | 'cactusSkin'

interface Rect { x: number; y: number; w: number; h: number }

const SPRAY: Record<BiomeSprayTile, Rect> = {
  dragonRosette: { x: 0, y: 0, w: 512, h: 256 },
  desertBlossom: { x: 768, y: 512, w: 256, h: 256 },
}

const SURFACE: Record<BiomeSurfaceTile, Rect> = {
  dragonBark: { x: 0, y: 512, w: 256, h: 256 },
  succulentSkin: { x: 256, y: 512, w: 256, h: 256 },
  cactusSkin: { x: 512, y: 512, w: 256, h: 256 },
}

const GUTTER = 6

/** Atlas UV for an alpha-cutout spray or blossom card (u along length, v across width). */
export function biomeSprayUV(tile: BiomeSprayTile, u: number, v: number): [number, number] {
  const r = SPRAY[tile]
  const x = r.x + GUTTER + u * (r.w - 2 * GUTTER)
  const y = r.y + GUTTER + v * (r.h - 2 * GUTTER)
  return [x / BIOME_FLORA_ATLAS_W, y / BIOME_FLORA_ATLAS_H]
}

/** Atlas UV for opaque bark, succulent skin, or fluted cactus tiles (safe inner margin). */
export function biomeSurfaceUV(tile: BiomeSurfaceTile, u: number, v: number): [number, number] {
  const r = SURFACE[tile]
  const uc = Math.max(0, Math.min(1, u))
  const vc = Math.max(0, Math.min(1, v))
  const x = r.x + 4 + uc * (r.w - 8)
  const y = r.y + 4 + vc * (r.h - 8)
  return [x / BIOME_FLORA_ATLAS_W, y / BIOME_FLORA_ATLAS_H]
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
    this.W = BIOME_FLORA_ATLAS_W * res
    const n = this.W * BIOME_FLORA_ATLAS_H * res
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

  blade(
    clip: Rect,
    x0: number,
    y0: number,
    angle: number,
    length: number,
    bend: number,
    widthBase: number,
    widthMid: number,
    cBase: RGB,
    cMid: RGB,
    cTip: RGB,
    rib?: RGB,
  ): void {
    const mx = x0 + Math.cos(angle) * length * 0.48
    const my = y0 + Math.sin(angle) * length * 0.48
    const ex = mx + Math.cos(angle + bend) * length * 0.52
    const ey = my + Math.sin(angle + bend) * length * 0.52
    this.stroke(clip, x0, y0, mx, my, widthBase, widthMid, cBase, cMid)
    this.stroke(clip, mx, my, ex, ey, widthMid, 0.7, cMid, cTip)
    if (rib) {
      this.stroke(clip, x0, y0, mx, my, widthBase * 0.25, widthMid * 0.2, rib, scale(rib, 1.08), 0.55)
      this.stroke(clip, mx, my, ex, ey, widthMid * 0.2, 0.3, scale(rib, 1.08), cTip, 0.45)
    }
  }

  dot(clip: Rect, cx: number, cy: number, radius: number, col: RGB, opacity = 1): void {
    this.stroke(clip, cx - 0.1, cy, cx + 0.1, cy, radius * 2, radius * 2, col, col, opacity)
  }
}

/** Spiky blue-sage succulent rosette canopy cluster for Dragon-Blood Canopy Trees. */
function drawDragonRosette(c: PaintCanvas, tile: Rect, seed: number): void {
  const random = rng(seed)
  const dark = srgb(0x284539)
  const mid = srgb(0x46735d)
  const sage = srgb(0x6c9c82)
  const tip = srgb(0xb6c89d)
  const wood = srgb(0x9a8c76)

  const x0 = tile.x + GUTTER + 8
  const x1 = tile.x + tile.w - GUTTER - 8
  const cy = tile.y + tile.h * 0.5
  const halfH = tile.h * 0.5 - GUTTER - 6

  const centers = [
    { x: x0 + (x1 - x0) * 0.22, y: cy - halfH * 0.26, r: halfH * 0.62, tone: 0.85 },
    { x: x0 + (x1 - x0) * 0.25, y: cy + halfH * 0.28, r: halfH * 0.60, tone: 0.88 },
    { x: x0 + (x1 - x0) * 0.46, y: cy - halfH * 0.34, r: halfH * 0.64, tone: 0.94 },
    { x: x0 + (x1 - x0) * 0.48, y: cy + halfH * 0.30, r: halfH * 0.64, tone: 0.92 },
    { x: x0 + (x1 - x0) * 0.56, y: cy + halfH * 0.02, r: halfH * 0.68, tone: 1.0 },
    { x: x0 + (x1 - x0) * 0.76, y: cy - halfH * 0.22, r: halfH * 0.62, tone: 1.05 },
    { x: x0 + (x1 - x0) * 0.79, y: cy + halfH * 0.20, r: halfH * 0.60, tone: 1.02 },
    { x: x0 + (x1 - x0) * 0.86, y: cy, r: halfH * 0.55, tone: 1.08 },
  ]

  for (const h of centers) {
    c.stroke(tile, x0, cy, h.x, h.y, 4.2, 2.2, scale(wood, 0.78), wood, 0.92)
  }

  for (const h of centers) {
    for (let i = 0; i < 24; i++) {
      const ang = (i / 24) * Math.PI * 2 + (random() - 0.5) * 0.22
      const len = h.r * (0.72 + random() * 0.36)
      const shade = h.tone * (0.64 + random() * 0.2)
      c.blade(tile, h.x, h.y, ang, len, (random() - 0.5) * 0.22, 5.5, 4.4, scale(dark, shade), scale(mid, shade), scale(sage, shade * 1.05))
    }
  }

  for (const h of centers) {
    for (let i = 0; i < 20; i++) {
      const ang = (i / 20) * Math.PI * 2 + (random() - 0.5) * 0.28
      const len = h.r * (0.52 + random() * 0.42)
      const shade = h.tone * (0.88 + random() * 0.24)
      c.blade(tile, h.x, h.y, ang, len, (random() - 0.5) * 0.18, 4.6, 3.6, scale(mid, shade * 0.85), scale(sage, shade), scale(tip, shade), scale(tip, shade * 0.9))
    }
    c.dot(tile, h.x, h.y, 4.5, scale(dark, 0.7), 0.85)
    c.dot(tile, h.x, h.y, 2.2, scale(tip, 0.95), 0.75)
  }
}

/** Radial desert star-flower & cactus crown blossom petal cluster. */
function drawDesertBlossom(c: PaintCanvas, tile: Rect, seed: number): void {
  const random = rng(seed)
  const cx = tile.x + tile.w * 0.5
  const cy = tile.y + tile.h * 0.5
  const maxR = tile.w * 0.5 - GUTTER - 6

  const baseDeep = srgb(0xd47e18)
  const midBright = srgb(0xffbe38)
  const tipLight = srgb(0xfff3b2)
  const stamen = srgb(0xfffbe0)

  for (let pass = 0; pass < 2; pass++) {
    const petals = pass === 0 ? 9 : 7
    const r = maxR * (pass === 0 ? 0.95 : 0.68)
    const offset = pass * (Math.PI / petals)
    for (let i = 0; i < petals; i++) {
      const ang = (i / petals) * Math.PI * 2 + offset + (random() - 0.5) * 0.08
      const len = r * (0.92 + random() * 0.12)
      c.blade(
        tile,
        cx,
        cy,
        ang,
        len,
        (random() - 0.5) * 0.12,
        pass === 0 ? 22 : 16,
        pass === 0 ? 26 : 18,
        pass === 0 ? baseDeep : midBright,
        midBright,
        tipLight,
        stamen,
      )
    }
  }
  for (let i = 0; i < 28; i++) {
    const ang = (i / 28) * Math.PI * 2 + random() * 0.2
    const r = maxR * (0.24 + random() * 0.22)
    c.stroke(tile, cx, cy, cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, 2.2, 1.0, baseDeep, stamen, 0.95)
    c.dot(tile, cx + Math.cos(ang) * r, cy + Math.sin(ang) * r, 2.6, tipLight, 0.95)
  }
  c.dot(tile, cx, cy, 13, baseDeep, 0.95)
  c.dot(tile, cx, cy, 7, stamen, 0.95)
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

/** Paint the requested biome's atlas levels + coverage-preserving premultiplied mip chain. */
export function biomeFloraAtlasLevels(
  biome: BiomeFloraId = 'desert',
  res = 1,
): { data: Uint8Array; width: number; height: number }[] {
  const c = new PaintCanvas(res)
  const AW = BIOME_FLORA_ATLAS_W * res
  const AH = BIOME_FLORA_ATLAS_H * res
  const activeSprays: Rect[] = []

  if (biome === 'desert') {
    drawDragonRosette(c, SPRAY.dragonRosette, 8021)
    drawDesertBlossom(c, SPRAY.desertBlossom, 8025)
    activeSprays.push(SPRAY.dragonRosette, SPRAY.desertBlossom)

    // Pale silvery-buff desert dragon-tree bark with warm resinous cracks
    const pale = srgb(0xc8bea8)
    const buff = srgb(0xa3927a)
    const resin = srgb(0x633a28)
    fillSurface(c, SURFACE.dragonBark, (u, v) => {
      const warp = 0.25 * pperlin(u * 5, v * 4, 8031, 5, 4)
      const ring = Math.abs(Math.sin((v * 11 + warp * 3) * Math.PI))
      const plate = smoothstep01(0.18, 0.55, Math.abs(((u * 6 + warp * 2) % 1) - 0.5) * 2)
      const check = smoothstep01(0.84, 0.97, ring)
      const grain = 0.88 + 0.18 * pperlin(u * 26, v * 28, 8032, 26, 28)
      const t = Math.max(0, plate - check * 0.65)
      const col = mix(resin, mix(buff, pale, 0.5 + 0.5 * pperlin(u * 8, v * 6, 8033, 8, 6)), t)
      return scale(col, grain)
    })

    // Fine fibrous waxy succulent blade striation + epicuticular mottling
    const base = srgb(0xd6dedb)
    const vein = srgb(0xeaf2ee)
    const pore = srgb(0xbcc9c4)
    fillSurface(c, SURFACE.succulentSkin, (u, v) => {
      const fiber = 0.5 + 0.5 * pperlin(u * 38, v * 6, 8061, 38, 6)
      const bloom = 0.5 + 0.5 * pperlin(u * 7, v * 7, 8062, 7, 7)
      const micro = 0.94 + 0.1 * pperlin(u * 48, v * 48, 8063, 48, 48)
      return scale(mix(mix(pore, base, fiber), vein, bloom * 0.48), micro)
    })

    // Fluted cactus skin with rhythmic pale-gold areole spine-ridge rows
    const trough = srgb(0x47683e)
    const crest = srgb(0x7ca25e)
    const spine = srgb(0xf2e4b8)
    fillSurface(c, SURFACE.cactusSkin, (u, v) => {
      const crestDist = Math.abs(((u * 2) % 1) - 0.5) * 2
      const ridge = smoothstep01(0.2, 0.95, 1 - crestDist)
      const areoleV = Math.abs(((v * 14) % 1) - 0.5) * 2
      const areole = smoothstep01(0.74, 0.96, 1 - crestDist) * smoothstep01(0.68, 0.95, 1 - areoleV)
      const striation = 0.9 + 0.16 * pperlin(u * 36, v * 8, 8091, 36, 8)
      return mix(scale(mix(trough, crest, ridge * 0.78), striation), spine, areole * 0.92)
    })
  }

  // Unpremultiply alpha-cutout spray tiles & bleed mean color into clear texels
  const sprayTiles = activeSprays.map(t => ({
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
    const mr = sa > 1e-4 ? sr / sa : 0.3
    const mg = sa > 1e-4 ? sg / sa : 0.4
    const mb = sa > 1e-4 ? sb / sa : 0.3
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

  // Coverage-preserving mipmap chain (matches coniferAtlasPaint.ts)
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
      const threshold = BIOME_FLORA_ALPHA_CUTOFF / gain
      return threshold > 1 ? 0 : above[Math.min(BINS, Math.ceil(threshold * BINS))] / total
    }
  }
  const target = sprayTiles.map(tile => coverageTable(c.a, AW, tile, 0)(1))

  const levels: { data: Uint8Array; width: number; height: number }[] = []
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
