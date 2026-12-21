/**
 * Runtime procedural botanical atlas painter for the Tropic & Mire study (#802).
 *
 * Pure computation (zero Three.js imports, worker-safe), following the exact winning
 * architecture of `coniferAtlasPaint.ts`:
 *  - Separate 1024x1024 (at res=1) or 2048x2048 (at res=2) RGBA8 atlases per biome so
 *    GPU memory stays identical to Alpine's conifer atlas (5.33 MiB per biome at res=1).
 *  - Every tile power-of-two aligned with generous gutters so 2x2 mip downsampling never
 *    bleeds across tiles.
 *  - Premultiplied colour mip averaging + coverage-preserving per-tile alpha gain search,
 *    so distant fronds and petals retain full silhouettes instead of dissolving.
 *  - 100% original Mira procedural botanical artwork: zero external bitmaps.
 */
import { pperlin, rng } from '../noise'

export const VEG_ATLAS_W = 1024
export const VEG_ATLAS_H = 1024
export const VEG_ALPHA_CUTOFF = 0.48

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

export type MireTile =
  | 'mireFernFrond'
  | 'horsetailFrond'
  | 'starPetal'
  | 'starCorolla'
  | 'starBase'
  | 'mireLotusPetal'
  | 'mireBark'
  | 'mireLilyPad'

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

const MIRE_TILES: Record<MireTile, Rect> = {
  mireFernFrond: { x: 0, y: 0, w: 512, h: 256 },
  horsetailFrond: { x: 512, y: 0, w: 512, h: 256 },
  starPetal: { x: 0, y: 256, w: 512, h: 256 },
  starCorolla: { x: 512, y: 256, w: 256, h: 256 },
  starBase: { x: 768, y: 256, w: 256, h: 256 },
  mireLotusPetal: { x: 0, y: 512, w: 256, h: 256 },
  mireBark: { x: 256, y: 512, w: 256, h: 256 },
  mireLilyPad: { x: 512, y: 512, w: 512, h: 512 },
}

const MIRE_ALPHA_TILES: MireTile[] = ['mireFernFrond', 'horsetailFrond', 'starCorolla', 'mireLotusPetal', 'mireLilyPad']

const GUTTER = 6

export function tropicUV(tile: TropicTile, u: number, v: number): [number, number] {
  const r = TROPIC_TILES[tile]
  const isBark = tile === 'fernBark' || tile === 'palmBark' || tile === 'fiddlehead' || tile === 'lotusCenter'
  const padX = isBark ? 2 : GUTTER
  const padY = isBark ? 4 : GUTTER
  const x = r.x + padX + Math.max(0, Math.min(1, u)) * (r.w - 2 * padX)
  const y = r.y + padY + Math.max(0, Math.min(1, v)) * (r.h - 2 * padY)
  return [x / VEG_ATLAS_W, y / VEG_ATLAS_H]
}

export function mireUV(tile: MireTile, u: number, v: number): [number, number] {
  const r = MIRE_TILES[tile]
  const isOpaque = tile === 'mireBark' || tile === 'starBase' || tile === 'starPetal'
  const padX = isOpaque ? 2 : GUTTER
  const padY = isOpaque ? 4 : GUTTER
  const x = r.x + padX + Math.max(0, Math.min(1, u)) * (r.w - 2 * padX)
  const y = r.y + padY + Math.max(0, Math.min(1, v)) * (r.h - 2 * padY)
  return [x / VEG_ATLAS_W, y / VEG_ATLAS_H]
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
    this.W = VEG_ATLAS_W * res
    this.H = VEG_ATLAS_H * res
    const n = this.W * this.H
    this.r = new Float32Array(n)
    this.g = new Float32Array(n)
    this.b = new Float32Array(n)
    this.a = new Float32Array(n)
  }

  /** Anti-aliased tapered brushstroke composited in premultiplied alpha. */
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

  /** Pixel-shader fill over a tile (u, v in [0, 1] inside the tile). */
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
        // Store premultiplied so unpremultiply + mip pipeline matches stroked tiles
        this.r[i] = cr * ca
        this.g[i] = cg * ca
        this.b[i] = cb * ca
        this.a[i] = ca
      }
    }
  }
}

/**
 * Crisp bipinnate Tree Fern frond: tapered woody rachis along u with 28-34 pairs of pinnae,
 * each clothed with finely serrated pinnules and translucent sunlit veins.
 */
function drawBipinnateFernFrond(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: {
    rachis: RGB
    dark: RGB
    mid: RGB
    light: RGB
    tip: RGB
    vein: RGB
  },
): void {
  const random = rng(seed)
  const x0 = tile.x + GUTTER + 3
  const x1 = tile.x + tile.w - GUTTER - 5
  const cy = tile.y + tile.h * 0.5
  const halfH = tile.h * 0.5 - GUTTER - 4
  const length = x1 - x0
  const axisY = (t: number) => cy + 2.5 * Math.sin(t * Math.PI * 1.4)

  // Draw pairs of pinnae from base to tip
  const pinnaPairs = 32
  for (let p = 0; p < pinnaPairs; p++) {
    const t = 0.04 + (p / (pinnaPairs - 1)) * 0.93
    // Natural fern silhouette: narrow near petiole, widest around t=0.28..0.52, tapering gracefully to fine apex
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

      // Pinnules along each pinna: crisp serrated sub-leaflets with lacy gaps at edges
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
      // Fine pale central costule vein along the pinna
      c.stroke(tile, px, py, mx, my, 1.5, 1.1, pal.rachis, pal.vein, 0.8)
      c.stroke(tile, mx, my, ex, ey, 1.1, 0.5, pal.vein, pal.tip, 0.75)
    }
  }

  // Central woody rachis running from root to tip
  const steps = 28
  for (let i = 0; i < steps; i++) {
    const t0 = i / steps
    const t1 = (i + 1) / steps
    const w0 = 5.4 * (1 - 0.82 * t0)
    const w1 = 5.4 * (1 - 0.82 * t1)
    c.stroke(
      tile,
      x0 + t0 * length,
      axisY(t0),
      x0 + t1 * length,
      axisY(t1),
      w0,
      w1,
      mix(pal.rachis, pal.vein, t0 * 0.5),
      mix(pal.rachis, pal.vein, t1 * 0.5),
      0.95,
    )
  }
}

/**
 * Cretaceous Coastal Palm / Cycad-Pandanus frond: bold overlapping sword-like leaflets
 * sweeping gracefully forward from a stout chartreuse-olive petiole & midrib.
 */
function drawPalmFrond(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: {
    rachis: RGB
    dark: RGB
    mid: RGB
    light: RGB
    tip: RGB
  },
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
      // Shadowed underside edge + sunlit folded ridge
      c.stroke(tile, px, cy, mx, my, wBase * 0.85, wBase, cBase, cMid)
      c.stroke(tile, mx, my, ex, ey, wBase, 0.9, cMid, cTip)
      // Bright central rib highlight along each sword leaflet
      c.stroke(tile, px, cy, ex, ey, 1.3, 0.4, scale(pal.light, shade * 1.1), scale(pal.tip, shade * 1.1), 0.55)
    }
  }
  // Stout chartreuse-olive central midrib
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

/**
 * Stiff Cretaceous Cycad / Horsetail needle-whorl tile for Mire spires and Tropic understory.
 * Painted lush and dense so whorls read vividly at every distance with zero alpha thinning.
 */
function drawCycadHorsetailFrond(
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

  // Dense inner under-pass so the blade has solid prehistoric foliage body
  const pairs = 56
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
      c.stroke(tile, px, cy, mx, my, 6.2, 5.2, c0, cMid)
      c.stroke(tile, mx, my, ex, ey, 5.2, 1.8, cMid, c1)
    }
  }
  c.stroke(tile, x0, cy, x1, cy, 7.2, 2.2, pal.rachis, pal.mid, 0.98)
}

/**
 * Giant Victoria-style floating lily pad (radial 512x512 tile):
 * Crisp circular disc with natural V-notch cleft, radiating bifurcated structural veins,
 * bronzy/plum ruffled upturned rim tint, organic mottling, and glistening dewdrop flecks.
 */
function drawLilyPad(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: {
    center: RGB
    blade: RGB
    rim: RGB
    vein: RGB
    dew: RGB
    glowVein?: RGB
  },
): void {
  const random = rng(seed)
  // Pre-generate dewdrop spots
  const dews = Array.from({ length: 28 }, () => {
    const a = (random() * 1.72 + 0.14) * Math.PI * 2 - Math.PI // avoid notch at angle 0
    const rad = 0.18 + Math.sqrt(random()) * 0.66
    return { x: Math.cos(a) * rad, y: Math.sin(a) * rad, r: 0.008 + random() * 0.013 }
  })

  c.fillTile(tile, (u, v) => {
    const dx = (u - 0.5) * 2
    const dy = (v - 0.5) * 2
    const r = Math.hypot(dx, dy)
    const ang = Math.atan2(dy, dx) // -PI..PI

    // Natural ruffled edge waviness + crisp V-shaped cleft notch on +X side (ang ~ 0)
    // Keep outer opaque disc generous (edgeR ~ 0.96) so the 3D upturned rim wall is 100% solid with zero holes
    const ruffle = 0.01 * Math.sin(ang * 14 + 0.5) + 0.006 * Math.cos(ang * 23 - 0.8)
    const edgeR = 0.965 + ruffle
    const absAng = Math.abs(ang)
    // Tapered cleft notch from edge to r=0.14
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

    // Organic leaf surface mottling
    const n1 = pperlin(u * 8, v * 8, seed, 8, 8)
    const n2 = pperlin(u * 22, v * 22, seed + 3, 22, 22)
    let col = mix(pal.center, pal.blade, smoothstep01(0.06, 0.65, r))
    col = scale(col, 0.88 + 0.2 * n1 + 0.08 * n2)

    // Radiating primary + bifurcated secondary structural veins
    const primaryCount = 13
    const veinPhase = ((ang / (Math.PI * 2) + 0.5) * primaryCount) % 1
    const distPrimary = Math.abs(veinPhase - 0.5) * 2 * Math.max(0.15, r)
    const primaryW = 0.026 * (1 - 0.45 * r)
    const primaryV = 1 - smoothstep01(primaryW * 0.4, primaryW * 1.5, distPrimary)

    // Secondary branching veins beyond r=0.35
    const secPhase = ((ang / (Math.PI * 2) + 0.5) * primaryCount * 2 + 0.5) % 1
    const distSec = Math.abs(secPhase - 0.5) * 2 * r
    const secV = (1 - smoothstep01(0.006, 0.022, distSec)) * smoothstep01(0.32, 0.48, r)

    // Concentric cross-ribs (classic Victoria Amazonica quilted look)
    const crossRib = Math.pow(Math.abs(Math.sin(r * Math.PI * 9.5 + n1 * 0.6)), 14) * smoothstep01(0.18, 0.85, r) * 0.55

    const veinStrength = Math.max(primaryV, secV * 0.72, crossRib)
    const veinCol = pal.glowVein ? mix(pal.vein, pal.glowVein, smoothstep01(0.2, 0.88, r)) : pal.vein
    col = mix(col, veinCol, veinStrength * 0.75)

    // Upturned rim bronzy/crimson or deep-plum margin shading
    const rimBand = smoothstep01(0.84, 0.93, r)
    col = mix(col, pal.rim, rimBand * 0.88)

    // Central stem dimple
    const hub = 1 - smoothstep01(0.0, 0.075, r)
    col = mix(col, scale(pal.center, 1.18), hub * 0.7)

    // Glistening dewdrop highlights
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

/**
 * Botanical Lotus petal tile (256x256):
 * Cupped pointed teardrop silhouette with delicate longitudinal radiating veins,
 * glowing translucent base-to-tip colour gradient, and luminous margin sheen.
 */
function drawLotusPetal(
  c: PaintCanvas,
  tile: Rect,
  seed: number,
  pal: {
    base: RGB
    mid: RGB
    tip: RGB
    vein: RGB
  },
): void {
  c.fillTile(tile, (u, v) => {
    // u: 0 base -> 1 pointed tip; v: 0..1 across width (0.5 center)
    const across = (v - 0.5) * 2 // -1..+1
    const absA = Math.abs(across)
    // Classic plump Nelumbo lotus petal silhouette: broad rounded silky belly with graceful delicate tip
    const halfW =
      Math.pow(Math.sin(Math.PI * Math.pow(clamp01(u / 0.97), 0.64)), 0.78) * (0.94 + 0.06 * Math.sin(u * Math.PI))
    const edge = halfW - absA
    const alpha = smoothstep01(-0.025, 0.025, edge) * smoothstep01(0.0, 0.04, u) * (1 - smoothstep01(0.95, 0.99, u))
    if (alpha <= 0.002) return [pal.mid[0], pal.mid[1], pal.mid[2], 0]

    // Longitudinal curved veins converging at base and apex
    const normAcross = absA / Math.max(0.08, halfW)
    const veinWave = Math.pow(0.5 + 0.5 * Math.cos(normAcross * Math.PI * 11), 8)
    const micro = 0.94 + 0.1 * pperlin(u * 14, v * 14, seed, 14, 14)

    let col = u < 0.45 ? mix(pal.base, pal.mid, u / 0.45) : mix(pal.mid, pal.tip, (u - 0.45) / 0.55)
    // Brighter silky center midrib, richer saturated tip & petal edges
    col = mix(col, pal.vein, veinWave * (0.28 + 0.22 * u))
    col = mix(col, pal.tip, smoothstep01(0.7, 1.0, normAcross) * 0.32 * u)
    col = scale(col, micro)
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), alpha]
  })
}

/**
 * Lotus golden seed receptacle + pollen surface (256x256).
 */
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

/**
 * Fibrous shaggy Tree Fern caudex bark with overlapping diamond leaf-base scars & damp moss.
 */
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
    // Diamond lattice of old frond leaf-scars
    const d1 = Math.abs((((u * 7 + v * 9 + warp) % 1) + 1) % 1 - 0.5) * 2
    const d2 = Math.abs((((u * 7 - v * 9 - warp) % 1) + 1) % 1 - 0.5) * 2
    const diamond = smoothstep01(0.18, 0.75, Math.min(d1, d2))
    // Shaggy vertical root fibers
    const strands = 0.5 + 0.5 * pperlin(u * 36, v * 8, seed + 2, 36, 8)
    let col = mix(dark, fiber, diamond * 0.55 + strands * 0.45)
    // Damp emerald moss patches clinging to the fibers
    const mPatch = smoothstep01(0.45, 0.76, pperlin(u * 6, v * 6, seed + 5, 6, 6) + 0.3 * strands)
    col = mix(col, moss, mPatch * mossAmt)
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), 1]
  })
}

/**
 * Ringed Cretaceous Coastal Palm / Horsetail trunk bark: weathered horizontal annular growth rings
 * with subtle vertical fibrous fissures.
 */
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
    // Sharp horizontal scar ridge + smooth internode band
    const groove = 1 - smoothstep01(0.0, 0.16, phase) + smoothstep01(0.86, 1.0, phase)
    const grain = 0.84 + 0.28 * pperlin(u * 26, v * 10, seed + 1, 26, 10)
    const band = 0.5 + 0.5 * pperlin(u * 6, v * 12, seed + 2, 6, 12)
    let col = scale(mix(dark, light, 0.35 + 0.5 * band), grain)
    col = mix(col, ringCol, clamp01(groove) * 0.85)
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), 1]
  })
}

/**
 * Sculpted Mire Alien Star-Bloom outer petal & ribbed bud skin (512x256):
 * Deep iridescent emerald-jade-teal exterior fluting with pearlescent violet-lavender side troughs
 * and luminous bioluminescent cyan-aqua botanical vein channels running from base to apex.
 */
function drawStarBloomPetal(c: PaintCanvas, tile: Rect, seed: number): void {
  const deepJade = srgb(0x14453d)
  const emerald = srgb(0x287b64)
  const tealHighlight = srgb(0x45b89e)
  const pearlViolet = srgb(0x8868b8)
  const glowAqua = srgb(0x8df8ee)

  c.fillTile(tile, (u, v) => {
    // u: 0 base -> 1 tip; v: 0..1 across width (0.5 central dorsal rib)
    const across = (v - 0.5) * 2 // -1..+1
    const absA = Math.abs(across)
    const n1 = pperlin(u * 8, v * 8, seed, 8, 8)
    const n2 = pperlin(u * 22, v * 16, seed + 1, 22, 16)

    // Bold sculpted central dorsal rib + 2 secondary parallel flutes
    const centralRib = 1 - smoothstep01(0.04, 0.22, absA)
    const sideRib = Math.pow(Math.max(0, Math.cos(absA * Math.PI * 3.0)), 4) * 0.55

    // Iridescent botanical gradient: rich dark jade base -> vibrant emerald-teal -> violet-pearl upper margins
    let col = mix(deepJade, emerald, smoothstep01(0.05, 0.65, u))
    col = mix(col, tealHighlight, centralRib * (0.45 + 0.35 * u))
    col = mix(col, pearlViolet, smoothstep01(0.45, 0.96, absA) * (0.35 + 0.55 * u))
    col = mix(col, scale(deepJade, 0.72), (1 - sideRib) * 0.25 * (1 - centralRib))

    // Luminous botanical vein channels branching delicately from the center toward the tip
    const veinFreq = absA * 10 - u * 4.5 + n1 * 0.45
    const fineVein = Math.pow(0.5 + 0.5 * Math.cos(veinFreq * Math.PI), 18)
    const centerVein = 1 - smoothstep01(0.012, 0.055, absA)
    const veinLum = Math.max(centerVein * (0.4 + 0.6 * u), fineVein * (0.35 + 0.65 * u))
    col = mix(col, glowAqua, veinLum * 0.65)

    // Subtle pearlescent cell shimmer
    col = scale(col, 0.92 + 0.16 * n2)
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), 1]
  })
}

/**
 * Swirling inner petal-whorl corolla texture (256x256):
 * Translucent silky orchid-violet and luminous aqua-pearl veined inner petal silhouette.
 */
function drawStarBloomCorolla(c: PaintCanvas, tile: Rect, seed: number): void {
  const throatGold = srgb(0x98ffe8)
  const orchid = srgb(0xb884e8)
  const pearlTip = srgb(0xf2e4ff)
  const veinCyan = srgb(0x68f4ff)

  c.fillTile(tile, (u, v) => {
    const across = (v - 0.5) * 2
    const absA = Math.abs(across)
    const halfW = Math.sin(Math.PI * Math.pow(clamp01(u / 0.96), 0.72)) * 0.92
    const alpha =
      smoothstep01(-0.03, 0.03, halfW - absA) *
      smoothstep01(0.0, 0.04, u) *
      (1 - smoothstep01(0.95, 0.99, u))
    if (alpha <= 0.002) return [orchid[0], orchid[1], orchid[2], 0]

    const normA = absA / Math.max(0.08, halfW)
    const veins = Math.pow(0.5 + 0.5 * Math.cos(normA * Math.PI * 9), 10)
    const shimmer = 0.94 + 0.12 * pperlin(u * 12, v * 12, seed, 12, 12)
    let col = u < 0.4 ? mix(throatGold, orchid, u / 0.4) : mix(orchid, pearlTip, (u - 0.4) / 0.6)
    col = mix(col, veinCyan, veins * 0.55)
    col = scale(col, shimmer)
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), alpha]
  })
}

/**
 * Anchored fluted basal root-buttresses & pore-rimmed calyx collar skin (256x256):
 * Deep mossy jade-emerald flesh with sculpted ridges and luminous turquoise pore-dots along the upper collar band.
 */
function drawStarBloomBase(c: PaintCanvas, tile: Rect, seed: number): void {
  const peat = srgb(0x162921)
  const jade = srgb(0x235947)
  const moss = srgb(0x3a7a4f)
  const poreRim = srgb(0x52c8b0)
  const poreGlow = srgb(0xa2fff4)
  const random = rng(seed)
  const pores = Array.from({ length: 18 }, (_, i) => ({
    u: (i + 0.5) / 18 + (random() - 0.5) * 0.02,
    v: 0.74 + (random() - 0.5) * 0.16,
    r: 0.022 + random() * 0.012,
  }))

  c.fillTile(tile, (u, v) => {
    const flute = 0.5 + 0.5 * Math.cos(u * Math.PI * 16 + pperlin(u * 4, v * 4, seed, 4, 4) * 1.4)
    const tex = 0.88 + 0.22 * pperlin(u * 16, v * 16, seed + 2, 16, 16)
    let col = mix(peat, jade, smoothstep01(0.05, 0.72, v) * 0.75 + flute * 0.25)
    const mossMask = smoothstep01(0.35, 0.7, pperlin(u * 7, v * 7, seed + 4, 7, 7)) * (1 - smoothstep01(0.55, 0.9, v))
    col = mix(col, moss, mossMask * 0.6)
    col = scale(col, tex)

    // Luminous pore dots along the scalloped upper calyx collar band (v ~ 0.65..0.92)
    for (const p of pores) {
      let du = u - p.u
      du -= Math.round(du)
      const dv = v - p.v
      const d = Math.hypot(du, dv)
      if (d < p.r * 1.6) {
        const ring = 1 - smoothstep01(p.r * 0.65, p.r * 1.5, d)
        const core = 1 - smoothstep01(0, p.r * 0.72, d)
        col = mix(col, poreRim, ring * 0.75)
        col = mix(col, poreGlow, core * 0.95)
      }
    }
    return [clamp01(col[0]), clamp01(col[1]), clamp01(col[2]), 1]
  })
}

/**
 * Unpremultiply colour, fill transparent edge texels with mean tile colour to prevent dark halos,
 * and build coverage-preserving mipmap pyramid (exact algorithm from coniferAtlasPaint.ts).
 */
function finalizeAtlasLevels(
  c: PaintCanvas,
  alphaRects: Rect[],
  res: number,
): { data: Uint8Array; width: number; height: number }[] {
  const AW = VEG_ATLAS_W * res
  const AH = VEG_ATLAS_H * res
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
      const threshold = VEG_ALPHA_CUTOFF / gain
      return threshold > 1 ? 0 : above[Math.min(BINS, Math.ceil(threshold * BINS))] / total
    }
  }

  const targets = scaledRects.map(tile => coverageTable(c.a, AW, tile, 0)(1))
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

export function paintTropicAtlasLevels(res = 1): { data: Uint8Array; width: number; height: number }[] {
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
  drawCycadHorsetailFrond(c, TROPIC_TILES.cycadFrond, 8029, {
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

export function paintMireAtlasLevels(res = 1): { data: Uint8Array; width: number; height: number }[] {
  const c = new PaintCanvas(res)
  drawBipinnateFernFrond(c, MIRE_TILES.mireFernFrond, 8031, {
    rachis: srgb(0x333c26),
    dark: srgb(0x143d2c),
    mid: srgb(0x226646),
    light: srgb(0x3e9664),
    tip: srgb(0x76c486),
    vein: srgb(0x56a478),
  })
  drawCycadHorsetailFrond(c, MIRE_TILES.horsetailFrond, 8032, {
    rachis: srgb(0x274030),
    dark: srgb(0x164434),
    mid: srgb(0x2b7556),
    light: srgb(0x4da87c),
    tip: srgb(0x88dbb0),
  })
  drawStarBloomPetal(c, MIRE_TILES.starPetal, 8033)
  drawStarBloomCorolla(c, MIRE_TILES.starCorolla, 8034)
  drawStarBloomBase(c, MIRE_TILES.starBase, 8035)
  drawLotusPetal(c, MIRE_TILES.mireLotusPetal, 8036, {
    base: srgb(0x34a88e),
    mid: srgb(0x8e6ed8),
    tip: srgb(0xe8a8ff),
    vein: srgb(0x96fff2),
  })
  drawRingedPalmBark(c, MIRE_TILES.mireBark, 8037, srgb(0x3b503c), srgb(0x1d2b22), srgb(0x121c16), 6)
  drawLilyPad(c, MIRE_TILES.mireLilyPad, 8038, {
    center: srgb(0x24624c),
    blade: srgb(0x143e33),
    rim: srgb(0x4c2b5c),
    vein: srgb(0x58c4a8),
    dew: srgb(0xb8fff6),
    glowVein: srgb(0x9a88ff),
  })
  return finalizeAtlasLevels(
    c,
    MIRE_ALPHA_TILES.map(k => MIRE_TILES[k]),
    res,
  )
}

/** Exact GPU byte footprint (including mip chain) of a painted atlas. */
export function atlasByteSize(levels: { data: Uint8Array }[]): number {
  let bytes = 0
  for (const lvl of levels) bytes += lvl.data.byteLength
  return bytes
}
