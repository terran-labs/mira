// Four aligned quadrants. Paint in memory so world generation also works without a DOM.
import { rng } from '../noise'

export const TROPIC_ATLAS_W = 1024
export const TROPIC_ATLAS_H = 1024
export const TROPIC_ALPHA_CUTOFF = 0.42

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

const GUTTER = 3
type RGB = readonly [number, number, number]
const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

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
      x0 *= k
      y0 *= k
      x1 *= k
      y1 *= k
      w0 *= k
      w1 *= k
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

export type TropicAtlasLevels = { data: Uint8Array; width: number; height: number }[]

function finalizeAtlasLevels(c: PaintCanvas, alphaRects: Rect[], res: number): TropicAtlasLevels {
  const AW = TROPIC_ATLAS_W * res
  const AH = TROPIC_ATLAS_H * res
  const scaledRects = alphaRects.map((t) => ({ x: t.x * res, y: t.y * res, w: t.w * res, h: t.h * res }))

  for (const tile of scaledRects) {
    let sr = 0,
      sg = 0,
      sb = 0,
      sa = 0
    for (let y = tile.y; y < tile.y + tile.h; y++) {
      for (let x = tile.x; x < tile.x + tile.w; x++) {
        const i = y * AW + x
        sr += c.r[i]
        sg += c.g[i]
        sb += c.b[i]
        sa += c.a[i]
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

  const targets = scaledRects.map((tile) => coverageTable(c.a, AW, tile, 0)(1))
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
        let sr = 0,
          sg = 0,
          sb = 0,
          sa = 0,
          cr = 0,
          cg = 0,
          cb = 0
        for (let j = 0; j < 2; j++) {
          for (let k = 0; k < 2; k++) {
            const sx = Math.min(w - 1, x * 2 + k)
            const sy = Math.min(h - 1, y * 2 + j)
            const idx = sy * w + sx
            const al = a[idx]
            sr += r[idx] * al
            sg += g[idx] * al
            sb += b[idx] * al
            sa += al
            cr += r[idx]
            cg += g[idx]
            cb += b[idx]
          }
        }
        const o = y * nw + x
        na[o] = sa * 0.25
        nr[o] = sa > 1e-4 ? sr / sa : cr * 0.25
        ng[o] = sa > 1e-4 ? sg / sa : cg * 0.25
        nb[o] = sa > 1e-4 ? sb / sa : cb * 0.25
      }
    }
    r = nr
    g = ng
    b = nb
    a = na
    w = nw
    h = nh
  }
  return levels
}
// Tapered leaflets follow a quadratic midrib. The fig has broader leaflets than the fern.
export function paintTropicAtlasLevels(res = 1): TropicAtlasLevels {
  const c = new PaintCanvas(res),
    next = rng(802)
  const sprays = [
    { x: 0, y: 0, w: 512, h: 512 },
    { x: 512, y: 0, w: 512, h: 512 },
  ]
  for (const tile of sprays) {
    const fig = tile.x > 0,
      count = fig ? 9 : 33,
      x = tile.x + 256
    const gold: RGB = [1, 0.92, 0.62]
    c.stroke(tile, x, 1, x, 507, 9, 4, gold, gold)
    for (let i = 0; i < count; i++)
      for (const side of [-1, 1]) {
        const t = i / count,
          y = 24 + 428 * t + next() * 9
        const length = (0.72 + next() * 0.26) * (240 - 196 * t ** 4)
        const width = (fig ? 64 : 14) * (1 - 0.5 * t * t),
          tip = 26 + t * 38 + next() * 17
        const py = (v: number) => y + tip * v * (0.4 + 0.6 * v)
        const px = (v: number) => x + side * length * v
        const span = (v: number) => 2 + width * Math.sin(Math.PI * v) ** 0.75
        const color = (v: number): RGB => [0.6 + 0.4 * v, 0.67 + 0.31 * v, 0.44 + 0.31 * v]
        for (let j = 0; j < 12; j++) {
          const a = j / 12,
            b = (j + 1) / 12
          c.stroke(tile, px(a), py(a), px(b), py(b), span(a), span(b), color(a), color(b))
        }
        for (let j = 0; j < 12; j++) {
          const a = j / 12,
            b = (j + 1) / 12
          c.stroke(tile, px(a), py(a), px(b), py(b), fig ? 2 : 1, 1, gold, gold, 0.74)
        }
      }
  }
  const { sin, cos, abs } = Math
  for (const bark of [true, false])
    c.fillTile({ x: bark ? 0 : 512, y: 512, w: 512, h: 512 }, (u, v) => {
      const x = u * 512,
        y = v * 512,
        f = x + sin(y * 0.04 + x * 0.01) * 3
      const k = bark
        ? 174 + 29 * sin(f * 0.19) + 21 * cos(f * 0.52) + 15 * sin(y * 0.15 + x * 0.014)
        : 222 + 10 * sin(f * 0.7) + 8 * sin(f * 0.2) + 17 * cos(y * 0.29 - abs(x - 256) * 0.21)
      const shade = (k + 17 * next()) / 255
      return [shade, shade, shade, 1]
    })
  return finalizeAtlasLevels(c, sprays, res)
}
export function tropicAtlasByteSize(levels: readonly { data: Uint8Array }[]): number {
  let bytes = 0
  for (const lvl of levels) bytes += lvl.data.byteLength
  return bytes
}
