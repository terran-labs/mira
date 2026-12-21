/**
 * Runtime procedural 1024x1024 botanical atlas painter for Tropic (`archipelago`) flora (#802).
 *
 * Pure computation (zero Three.js imports, worker-safe), following `coniferAtlasPaint.ts`:
 *  - Single 1024x1024 RGBA8 atlas (5.33 MiB incl. mip chain) shared by ALL 5 Tropic species:
 *    Giant Tree Fern, Cretaceous Coastal Palm, Natural Lotus, Oversized Fantasy Lotus, and
 *    Victoria Lily Pads.
 *  - Power-of-two aligned tiles with clean gutters so mip filtering never bleeds across tiles.
 *  - Premultiplied colour mip averaging + coverage-preserving per-tile alpha gain search so
 *    distant fronds and petals keep full silhouettes.
 *  - 100% original procedural Mira artwork; zero shipped bitmaps.
 */
import { pperlin, rng } from '../noise'

export const TROPIC_ATLAS_W = 1024
export const TROPIC_ATLAS_H = 1024
export const TROPIC_ALPHA_CUTOFF = 0.48

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type TropicTile =
  | 'treeFernFrond'
  | 'palmFrond'
  | 'lotusPetal'
  | 'lotusCenter'
  | 'lilyPad'
  | 'fernBark'
  | 'palmBark'
  | 'fiddlehead'
  | 'cycadFrond'

const TROPIC_TILES: Record<TropicTile, Rect> = {
  treeFernFrond: { x: 0, y: 0, w: 512, h: 256 },
  palmFrond: { x: 512, y: 0, w: 512, h: 256 },
  lotusPetal: { x: 0, y: 256, w: 256, h: 256 },
  lotusCenter: { x: 256, y: 256, w: 256, h: 256 },
  lilyPad: { x: 512, y: 256, w: 512, h: 512 },
  fernBark: { x: 0, y: 512, w: 256, h: 256 },
  palmBark: { x: 256, y: 512, w: 256, h: 256 },
  fiddlehead: { x: 0, y: 768, w: 256, h: 256 },
  cycadFrond: { x: 256, y: 768, w: 256, h: 256 },
}

const TROPIC_ALPHA_TILES: TropicTile[] = ['treeFernFrond', 'palmFrond', 'lotusPetal', 'lilyPad', 'cycadFrond']
const GUTTER = 6

export function tropicUV(tile: TropicTile, u: number, v: number): [number, number] {
  const r = TROPIC_TILES[tile]
  const isOpaque = tile === 'fernBark' || tile === 'palmBark' || tile === 'fiddlehead' || tile === 'lotusCenter'
  const padX = isOpaque ? 2 : GUTTER
  const padY = isOpaque ? 4 : GUTTER
  const x = r.x + padX + Math.max(0, Math.min(1, u)) * (r.w - 2 * padX)
  const y = r.y + padY + Math.max(0, Math.min(1, v)) * (r.h - 2 * padY)
  return [x / TROPIC_ATLAS_W, y / TROPIC_ATLAS_H]
}

type RGB = readonly [number, number, number]
const srgb = (hex: number): RGB => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]
const scale = (a: RGB, s: number): RGB => [a[0] * s, a[1] * s, a[2] * s]
const clamp01 = (x: number) => Math.max(0, Math.min(1, x))
const smoothstep01 = (e0: number, e1: number, x: number) => {
  const t = clamp01((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

class PaintCanvas {
  readonly W: number
  readonly H: number
  readonly r: Float32Array
  readonly g: Float32Array
  readonly b: Float32Array
  readonly a: Float32Array

  constructor(readonly res = 1) {
    this.W = TROPIC_ATLAS_W * res
    this.H = TROPIC_ATLAS_H * res
    const n = this.W * this.H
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

  fillTile(tile: Rect, fn: (u: number, v: number) => readonly [number, number, number, number]): void {
    const k = this.res
    const tx = tile.x * k
    const ty = tile.y * k
    const tw = tile.w * k
    const th = tile.h * k
    for (let y = 0; y < th; y++) {
      const v = (y + 0.5) / th
      const rowOff = (ty + y) * this.W + tx
      for (let x = 0; x < tw; x++) {
        const u = (x + 0.5) / tw
        const [cr, cg, cb, ca] = fn(u, v)
        const i = rowOff + x
        this.r[i] = cr * ca
        this.g[i] = cg * ca
        this.b[i] = cb * ca
        this.a[i] = ca
      }
    }
  }
}

function drawBipinnateFernFrond(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: { rachis: RGB; dark: RGB; mid: RGB; light: RGB; tip: RGB; vein: RGB },
): void {
  const random = rng(seed)
  const x0 = tile.x + GUTTER + 3
  const x1 = tile.x + tile.w - GUTTER - 5
  const cy = tile.y + tile.h * 0.5
  const halfH = tile.h * 0.5 - GUTTER - 4
  const length = x1 - x0
  const axisY = (t: number) => cy + 2.5 * Math.sin(t * Math.PI * 1.4)

  const pinnaPairs = 32
  for (let p = 0; p < pinnaPairs; p++) {
    const t = 0.04 + (p / (pinnaPairs - 1)) * 0.93
    const env = Math.sin(Math.PI * Math.pow(t, 0.72)) * (1 - 0.14 * t) + 0.05 * (1 - t)
    const reach = halfH * Math.min(1.0, env * 1.08)
    if (reach < 6) continue
    const px = x0 + t * length
    const py = axisY(t)

    for (const side of [-1, 1]) {
      const jitter = (random() - 0.5) * 0.08
      const sweep = (1.16 - 0.34 * t + jitter) * side
      const pinnaLen = reach * (0.9 + random() * 0.16)
      const curve = -0.22 * side * (0.6 + 0.4 * t)
      const mx = px + Math.cos(sweep) * pinnaLen * 0.52
      const my = py + Math.sin(sweep) * pinnaLen * 0.52
      const ex = mx + Math.cos(sweep + curve) * pinnaLen * 0.48
      const ey = my + Math.sin(sweep + curve) * pinnaLen * 0.48

      const pinnules = Math.max(5, Math.round(pinnaLen / 6.2))
      for (let k = 0; k < pinnules; k++) {
        const s = (k + 0.35) / pinnules
        const qx = (1 - s) * (1 - s) * px + 2 * (1 - s) * s * mx + s * s * ex
        const qy = (1 - s) * (1 - s) * py + 2 * (1 - s) * s * my + s * s * ey
        const tanX = 2 * (1 - s) * (mx - px) + 2 * s * (ex - mx)
        const tanY = 2 * (1 - s) * (my - py) + 2 * s * (ey - my)
        const ang = Math.atan2(tanY, tanX)
        const lobeLen = (5.4 + 5.8 * (1 - s * 0.68)) * (0.58 + 0.54 * env)
        const lobeW = Math.max(2.6, lobeLen * 0.62)
        const shade = (0.78 + 0.28 * t) * (0.86 + 0.24 * s) * (0.9 + random() * 0.16)
        const baseCol = scale(mix(pal.dark, pal.mid, 0.3 + 0.5 * s), shade)
        const tipCol = scale(mix(pal.light, pal.tip, 0.35 + 0.5 * t + 0.25 * s), shade)
        for (const pSide of [-1, 1]) {
          const pAng = ang + pSide * (0.88 - 0.18 * s)
          const lx = qx + Math.cos(pAng) * lobeLen
          const ly = qy + Math.sin(pAng) * lobeLen
          c.stroke(tile, qx, qy, lx, ly, lobeW, lobeW * 0.42, baseCol, tipCol)
        }
      }
      c.stroke(tile, px, py, mx, my, 1.5, 1.1, pal.rachis, pal.vein, 0.8)
      c.stroke(tile, mx, my, ex, ey, 1.1, 0.5, pal.vein, pal.tip, 0.75)
    }
  }

  const steps = 28
  for (let i = 0; i < steps; i++) {
    const t0 = i / steps
    const t1 = (i + 1) / steps
    c.stroke(
      tile,
      x0 + t0 * length,
      axisY(t0),
      x0 + t1 * length,
      axisY(t1),
      5.4 * (1 - 0.82 * t0),
      5.4 * (1 - 0.82 * t1),
      mix(pal.rachis, pal.vein, t0 * 0.5),
      mix(pal.rachis, pal.vein, t1 * 0.5),
      0.95,
    )
  }
}

function drawPalmFrond(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: { rachis: RGB; dark: RGB; mid: RGB; light: RGB; tip: RGB },
): void {
  const random = rng(seed)
  const x0 = tile.x + GUTTER + 3
  const x1 = tile.x + tile.w - GUTTER - 5
  const cy = tile.y + tile.h * 0.5
  const halfH = tile.h * 0.5 - GUTTER - 4
  const length = x1 - x0

  const leaflets = 44
  for (let i = 0; i < leaflets; i++) {
    const t = 0.06 + (i / (leaflets - 1)) * 0.91
    const px = x0 + t * length
    const env = Math.sin(Math.PI * Math.pow(t, 0.65)) * 0.96 + 0.08 * (1 - t)
    const reach = halfH * env

    for (const side of [-1, 1]) {
      const ang = side * (0.98 - 0.42 * t + (random() - 0.5) * 0.07)
      const l = (reach / Math.max(0.45, Math.abs(Math.sin(ang)))) * (0.9 + random() * 0.14)
      const bend = -side * (0.16 + 0.12 * t)
      const mx = px + Math.cos(ang) * l * 0.55
      const my = cy + Math.sin(ang) * l * 0.55
      const ex = mx + Math.cos(ang + bend) * l * 0.45
      const ey = my + Math.sin(ang + bend) * l * 0.45
      const wBase = (5.2 + 2.2 * env) * (0.85 + random() * 0.25)
      const shade = (0.76 + 0.3 * t) * (0.86 + random() * 0.24)
      const cBase = scale(mix(pal.dark, pal.mid, 0.25 + 0.35 * random()), shade)
      const cMid = scale(mix(pal.mid, pal.light, 0.4 + 0.4 * t), shade)
      const cTip = scale(mix(pal.light, pal.tip, 0.5 + 0.4 * random()), shade)
      c.stroke(tile, px, cy, mx, my, wBase * 0.85, wBase, cBase, cMid)
      c.stroke(tile, mx, my, ex, ey, wBase, 0.9, cMid, cTip)
      c.stroke(tile, px, cy, ex, ey, 1.3, 0.4, scale(pal.light, shade * 1.1), scale(pal.tip, shade * 1.1), 0.55)
    }
  }
  for (let i = 0; i < 24; i++) {
    const t0 = i / 24
    const t1 = (i + 1) / 24
    c.stroke(
      tile,
      x0 + t0 * length,
      cy,
      x0 + t1 * length,
      cy,
      7.2 * (1 - 0.78 * t0),
      7.2 * (1 - 0.78 * t1),
      pal.rachis,
      mix(pal.rachis, pal.light, t1 * 0.55),
      0.98,
    )
  }
}

function drawCycadFrond(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: { rachis: RGB; dark: RGB; mid: RGB; light: RGB; tip: RGB },
): void {
  const random = rng(seed)
  const x0 = tile.x + GUTTER + 3
  const x1 = tile.x + tile.w - GUTTER - 5
  const cy = tile.y + tile.h * 0.5
  const halfH = tile.h * 0.5 - GUTTER - 4
  const length = x1 - x0

  const pairs = 46
  for (let i = 0; i < pairs; i++) {
    const t = 0.03 + (i / (pairs - 1)) * 0.94
    const px = x0 + t * length
    const env = Math.sin(Math.PI * Math.pow(t, 0.66)) * 0.96 + 0.14 * (1 - t)
    const reach = halfH * env
    for (const side of [-1, 1]) {
      const ang = side * (1.05 - 0.34 * t + (random() - 0.5) * 0.07)
      const l = reach * (0.9 + random() * 0.16)
      const mx = px + Math.cos(ang) * l * 0.55
      const my = cy + Math.sin(ang) * l * 0.55
      const ex = px + Math.cos(ang) * l
      const ey = cy + Math.sin(ang) * l
      const shade = 0.8 + 0.25 * t + (random() - 0.5) * 0.12
      const c0 = scale(mix(pal.dark, pal.mid, 0.3 + 0.35 * t), shade)
      const cMid = scale(mix(pal.mid, pal.light, 0.45 + 0.35 * t), shade)
      const c1 = scale(mix(pal.light, pal.tip, 0.5 + 0.4 * random()), shade)
      c.stroke(tile, px, cy, mx, my, 5.4, 4.4, c0, cMid)
      c.stroke(tile, mx, my, ex, ey, 4.4, 1.6, cMid, c1)
    }
  }
  c.stroke(tile, x0, cy, x1, cy, 6.2, 2.0, pal.rachis, pal.mid, 0.98)
}

function drawLilyPad(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: { center: RGB; blade: RGB; rim: RGB; vein: RGB; dew: RGB },
): void {
  const random = rng(seed)
  const dews = Array.from({ length: 28 }, () => {
    const a = (random() * 1.72 + 0.14) * Math.PI * 2 - Math.PI
    const rad = 0.18 + Math.sqrt(random()) * 0.66
    return { x: Math.cos(a) * rad, y: Math.sin(a) * rad, r: 0.008 + random() * 0.013 }
  })

  c.fillTile(tile, (u, v) => {
    const dx = (u - 0.5) * 2
    const dy = (v - 0.5) * 2
    const r = Math.hypot(dx, dy)
    const ang = Math.atan2(dy, dx)

    const ruffle = 0.01 * Math.sin(ang * 14 + 0.5) + 0.006 * Math.cos(ang * 23 - 0.8)
    const edgeR = 0.965 + ruffle
    const absAng = Math.abs(ang)
    const notchHalf = 0.11 * smoothstep01(0.12, 0.92, r) + 0.015
    const inNotch = r > 0.12 && absAng < notchHalf
    let notchAlpha = 1
    if (r > 0.1) {
      const edgeDist = (absAng - notchHalf) * r
      notchAlpha = smoothstep01(-0.012, 0.015, edgeDist)
    }
    const radialAlpha = 1 - smoothstep01(edgeR - 0.014, edgeR + 0.006, r)
    const alpha = inNotch ? radialAlpha * notchAlpha : radialAlpha
    if (alpha <= 0.002) return [pal.blade[0], pal.blade[1], pal.blade[2], 0]

    const n1 = pperlin(u * 8, v * 8, seed, 8, 8)
    const n2 = pperlin(u * 22, v * 22, seed + 3, 22, 22)
    let col = mix(pal.center, pal.blade, smoothstep01(0.06, 0.65, r))
    col = scale(col, 0.88 + 0.2 * n1 + 0.08 * n2)

    const primaryCount = 13
    const veinPhase = ((ang / (Math.PI * 2) + 0.5) * primaryCount) % 1
    const distPrimary = Math.abs(veinPhase - 0.5) * 2 * Math.max(0.15, r)
    const primaryW = 0.026 * (1 - 0.45 * r)
    const primaryV = 1 - smoothstep01(primaryW * 0.4, primaryW * 1.5, distPrimary)

    const secPhase = ((ang / (Math.PI * 2) + 0.5) * primaryCount * 2 + 0.5) % 1
    const distSec = Math.abs(secPhase - 0.5) * 2 * r
    const secV = (1 - smoothstep01(0.006, 0.022, distSec)) * smoothstep01(0.32, 0.48, r)

    const crossRib =
      Math.pow(Math.abs(Math.sin(r * Math.PI * 9.5 + n1 * 0.6)), 14) * smoothstep01(0.18, 0.85, r) * 0.55

    const veinStrength = Math.max(primaryV, secV * 0.72, crossRib)
    col = mix(col, pal.vein, veinStrength * 0.75)

    const rimBand = smoothstep01(0.84, 0.93, r)
    col = mix(col, pal.rim, rimBand * 0.88)

    const hub = 1 - smoothstep01(0.0, 0.075, r)
    col = mix(col, scale(pal.center, 1.18), hub * 0.7)

    for (const d of dews) {
      const dd = Math.hypot(dx - d.x, dy - d.y)
      if (dd < d.r) {
        const spec = 1 - smoothstep01(0, d.r, dd)
        col = mix(col, pal.dew, spec * 0.75)
      }
    }

    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), alpha]
  })
}

function drawLotusPetal(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: { base: RGB; mid: RGB; tip: RGB; vein: RGB },
): void {
  c.fillTile(tile, (u, v) => {
    const across = (v - 0.5) * 2
    const absA = Math.abs(across)
    const halfW =
      Math.pow(Math.sin(Math.PI * Math.pow(clamp01(u / 0.97), 0.64)), 0.78) * (0.94 + 0.06 * Math.sin(u * Math.PI))
    const edge = halfW - absA
    const alpha =
      smoothstep01(-0.025, 0.025, edge) * smoothstep01(0.0, 0.04, u) * (1 - smoothstep01(0.95, 0.99, u))
    if (alpha <= 0.002) return [pal.mid[0], pal.mid[1], pal.mid[2], 0]

    const normAcross = absA / Math.max(0.08, halfW)
    const veinWave = Math.pow(0.5 + 0.5 * Math.cos(normAcross * Math.PI * 11), 8)
    const micro = 0.94 + 0.1 * pperlin(u * 14, v * 14, seed, 14, 14)

    let col = u < 0.45 ? mix(pal.base, pal.mid, u / 0.45) : mix(pal.mid, pal.tip, (u - 0.45) / 0.55)
    col = mix(col, pal.vein, veinWave * (0.28 + 0.22 * u))
    col = mix(col, pal.tip, smoothstep01(0.7, 1.0, normAcross) * 0.32 * u)
    col = scale(col, micro)
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), alpha]
  })
}

function drawLotusCenter(c: PaintCanvas, tile: Rect, seed: number): void {
  const gold = srgb(0xf2c94c)
  const warm = srgb(0xd49b24)
  const pit = srgb(0x4a3110)
  const random = rng(seed)
  const pits = Array.from({ length: 19 }, (_, k) => {
    const r = k === 0 ? 0 : k < 7 ? 0.32 : 0.64
    const a = k === 0 ? 0 : (k < 7 ? (k - 1) / 6 : (k - 7) / 12) * Math.PI * 2 + random() * 0.2
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, rad: 0.085 + random() * 0.02 }
  })
  c.fillTile(tile, (u, v) => {
    const dx = (u - 0.5) * 2
    const dy = (v - 0.5) * 2
    const r = Math.hypot(dx, dy)
    let col = mix(gold, warm, smoothstep01(0.15, 0.95, r))
    const grain = 0.92 + 0.14 * pperlin(u * 18, v * 18, seed, 18, 18)
    col = scale(col, grain)
    for (const p of pits) {
      const d = Math.hypot(dx - p.x, dy - p.y)
      if (d < p.rad) {
        const ring = smoothstep01(p.rad * 0.55, p.rad, d)
        col = mix(pit, scale(gold, 1.15), ring * 0.75)
      }
    }
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), 1]
  })
}

function drawFibrousFernBark(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  dark: RGB,
  fiber: RGB,
  moss: RGB,
  mossAmt: number,
): void {
  c.fillTile(tile, (u, v) => {
    const warp = 0.14 * pperlin(u * 5, v * 5, seed, 5, 5)
    const d1 = Math.abs((((u * 7 + v * 9 + warp) % 1) + 1) % 1 - 0.5) * 2
    const d2 = Math.abs((((u * 7 - v * 9 - warp) % 1) + 1) % 1 - 0.5) * 2
    const diamond = smoothstep01(0.18, 0.75, Math.min(d1, d2))
    const strands = 0.5 + 0.5 * pperlin(u * 36, v * 8, seed + 2, 36, 8)
    let col = mix(dark, fiber, diamond * 0.55 + strands * 0.45)
    const mPatch = smoothstep01(0.45, 0.76, pperlin(u * 6, v * 6, seed + 5, 6, 6) + 0.3 * strands)
    col = mix(col, moss, mPatch * mossAmt)
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), 1]
  })
}

function drawRingedPalmBark(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  light: RGB,
  dark: RGB,
  ringCol: RGB,
  ringsPerTile: number,
): void {
  c.fillTile(tile, (u, v) => {
    const wobble = 0.04 * pperlin(u * 4, v * 6, seed, 4, 6)
    const phase = (((v * ringsPerTile + wobble) % 1) + 1) % 1
    const groove = 1 - smoothstep01(0.0, 0.16, phase) + smoothstep01(0.86, 1.0, phase)
    const grain = 0.84 + 0.28 * pperlin(u * 26, v * 10, seed + 1, 26, 10)
    const band = 0.5 + 0.5 * pperlin(u * 6, v * 12, seed + 2, 6, 12)
    let col = scale(mix(dark, light, 0.35 + 0.5 * band), grain)
    col = mix(col, ringCol, clamp01(groove) * 0.85)
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), 1]
  })
}

export type TropicAtlasLevels = { data: Uint8Array; width: number; height: number }[]

function finalizeAtlasLevels(c: PaintCanvas, alphaRects: Rect[], res: number): TropicAtlasLevels {
  const AW = TROPIC_ATLAS_W * res
  const AH = TROPIC_ATLAS_H * res
  const scaledRects = alphaRects.map(t => ({ x: t.x * res, y: t.y * res, w: t.w * res, h: t.h * res }))

  for (const tile of scaledRects) {
    let sr = 0, sg = 0, sb = 0, sa = 0
    for (let y = tile.y; y < tile.y + tile.h; y++) {
      for (let x = tile.x; x < tile.x + tile.w; x++) {
        const i = y * AW + x
        sr += c.r[i]; sg += c.g[i]; sb += c.b[i]; sa += c.a[i]
      }
    }
    const mr = sa > 1e-4 ? sr / sa : 0.25
    const mg = sa > 1e-4 ? sg / sa : 0.45
    const mb = sa > 1e-4 ? sb / sa : 0.22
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
      const threshold = TROPIC_ALPHA_CUTOFF / gain
      return threshold > 1 ? 0 : above[Math.min(BINS, Math.ceil(threshold * BINS))] / total
    }
  }

  const targets = scaledRects.map(tile => coverageTable(c.a, AW, tile, 0)(1))
  const levels: TropicAtlasLevels = []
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
      scaledRects.forEach((tile, k) => {
        if (tile.w >> level < 2) return
        const cov = coverageTable(a, w, tile, level)
        let lo = 1
        let hi = 6
        for (let it = 0; it < 16; it++) {
          const mid = (lo + hi) * 0.5
          if (cov(mid) < targets[k]) lo = mid
          else hi = mid
        }
        const s = 1 << level
        for (let y = tile.y / s; y < (tile.y + tile.h) / s; y++) {
          for (let x = tile.x / s; x < (tile.x + tile.w) / s; x++) {
            gains[y * w + x] = hi
          }
        }
      })
    }
    for (let i = 0; i < w * h; i++) {
      const o = i * 4
      data[o] = Math.round(255 * clamp01(r[i]))
      data[o + 1] = Math.round(255 * clamp01(g[i]))
      data[o + 2] = Math.round(255 * clamp01(b[i]))
      data[o + 3] = Math.round(255 * clamp01(a[i] * gains[i]))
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
            const idx = sy * w + sx
            const al = a[idx]
            sr += r[idx] * al; sg += g[idx] * al; sb += b[idx] * al; sa += al
            cr += r[idx]; cg += g[idx]; cb += b[idx]
          }
        }
        const o = y * nw + x
        na[o] = sa * 0.25
        nr[o] = sa > 1e-4 ? sr / sa : cr * 0.25
        ng[o] = sa > 1e-4 ? sg / sa : cg * 0.25
        nb[o] = sa > 1e-4 ? sb / sa : cb * 0.25
      }
    }
    r = nr; g = ng; b = nb; a = na; w = nw; h = nh
  }
  return levels
}

/** Paint the 1024x1024 (res=1) Tropic botanical atlas and its coverage-preserving mip chain. */
export function paintTropicAtlasLevels(res = 1): TropicAtlasLevels {
  const c = new PaintCanvas(res)
  drawBipinnateFernFrond(c, TROPIC_TILES.treeFernFrond, 8021, {
    rachis: srgb(0x4b4228),
    dark: srgb(0x286124),
    mid: srgb(0x499630),
    light: srgb(0x7cc43c),
    tip: srgb(0xb8e054),
    vein: srgb(0x88b444),
  })
  drawPalmFrond(c, TROPIC_TILES.palmFrond, 8022, {
    rachis: srgb(0x8aa048),
    dark: srgb(0x255e2c),
    mid: srgb(0x3f8a3c),
    light: srgb(0x6db34a),
    tip: srgb(0xabd25c),
  })
  drawLotusPetal(c, TROPIC_TILES.lotusPetal, 8023, {
    base: srgb(0xfff4c8),
    mid: srgb(0xffdde8),
    tip: srgb(0xe85a98),
    vein: srgb(0xfff8f2),
  })
  drawLotusCenter(c, TROPIC_TILES.lotusCenter, 8024)
  drawLilyPad(c, TROPIC_TILES.lilyPad, 8025, {
    center: srgb(0x4f983c),
    blade: srgb(0x2f7432),
    rim: srgb(0x7e3e34),
    vein: srgb(0x88c258),
    dew: srgb(0xe8fcff),
  })
  drawFibrousFernBark(c, TROPIC_TILES.fernBark, 8026, srgb(0x2b1d15), srgb(0x6b4730), srgb(0x3f7030), 0.34)
  drawRingedPalmBark(c, TROPIC_TILES.palmBark, 8027, srgb(0xa4947e), srgb(0x6c5e4b), srgb(0x463a2e), 8)
  drawFibrousFernBark(c, TROPIC_TILES.fiddlehead, 8028, srgb(0x52341b), srgb(0xa87638), srgb(0x78a83b), 0.42)
  drawCycadFrond(c, TROPIC_TILES.cycadFrond, 8029, {
    rachis: srgb(0x5b6c30),
    dark: srgb(0x22562a),
    mid: srgb(0x3a8438),
    light: srgb(0x6cb448),
    tip: srgb(0x9fd258),
  })
  return finalizeAtlasLevels(
    c,
    TROPIC_ALPHA_TILES.map(k => TROPIC_TILES[k]),
    res,
  )
}

export function tropicAtlasByteSize(levels: readonly { data: Uint8Array }[]): number {
  let bytes = 0
  for (const lvl of levels) bytes += lvl.data.byteLength
  return bytes
}
