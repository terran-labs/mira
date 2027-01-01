/**
 * The conifer foliage and bark atlas, drawn needle by needle at load (issue 762).
 * Pure computation with no three.js, so a worker can paint it (coniferAtlasWorker.ts).
 *
 * Layout, 1024 x 1024. The aligned tiles stay separate through the
 * 4 x 4 mip. Below that even a single texel mixes different trees.
 *
 *   [ fir spray   512x256 ][ redwood spray + bark ]
 *   [ fir bark 256][pine bark 256][ young 256][Sierra 256 ]
 *   [ willow leaves 512x256  ][ alder leaves 512x256 ]
 *   [alder bark 256][aspen bark 256][ aspen leaves 512x256 ]
 *
 * A spray tile is one whole branch tip seen from above: a woody axis along u with
 * alternating side branchlets, each clothed in needles. The tile's u runs from the
 * spray's root (0) to its tip (1) and v across it, so a card maps one spray. Coverage is
 * dense inside the spray's outline (a person sees foliage, not lace) and only the outer
 * fringe and a few lanes between branchlets let light through.
 *
 * Mips are averaged with premultiplied colour, then their alpha is rescaled so each
 * spray tile keeps the coverage it had at full size: a far crown stays as full as a near
 * one instead of dissolving.
 */
import { rng, pperlin } from '../noise'

export const ATLAS_W = 1024
export const ATLAS_H = 1024
/** Alpha test shared by the material and the impostor bake. */
export const CONIFER_ALPHA_CUTOFF = 0.5

export type SprayTile = 'fir' | 'pine' | 'young' | 'sierra' | 'willow' | 'alder' | 'aspen'
export type BarkTile = 'redwood' | 'fir' | 'pine' | 'alder' | 'aspen'

interface Rect { x: number; y: number; w: number; h: number }
const SPRAY: Record<SprayTile, Rect> = {
  fir: { x: 0, y: 0, w: 512, h: 256 },
  pine: { x: 512, y: 0, w: 256, h: 256 },
  young: { x: 512, y: 256, w: 256, h: 256 },
  sierra: { x: 768, y: 256, w: 256, h: 256 },
  willow: { x: 0, y: 512, w: 512, h: 256 },
  alder: { x: 512, y: 512, w: 512, h: 256 },
  aspen: { x: 512, y: 768, w: 512, h: 256 },
}
const BARK: Record<BarkTile, Rect> = {
  redwood: { x: 768, y: 0, w: 256, h: 256 },
  fir: { x: 0, y: 256, w: 256, h: 256 },
  pine: { x: 256, y: 256, w: 256, h: 256 },
  alder: { x: 0, y: 768, w: 256, h: 256 },
  aspen: { x: 256, y: 768, w: 256, h: 256 },
}
/** Texels kept clear around every spray so bilinear taps at the card edge see nothing. */
const GUTTER = 6
// Redwood trunks remain large on screen even when the fine grain has
// shrunk to a few texels. Keep their filtered edges inside the bark.
const REDWOOD_GUTTER = 20

/** Atlas UV for a point on a spray card: u from root to tip, v across (0.5 is the axis). */
export function sprayUV(tile: SprayTile, u: number, v: number): [number, number] {
  const r = SPRAY[tile]
  // The sapling spray is halved along its length, including the gutter.
  const inset = tile === 'young' ? GUTTER / 2 : GUTTER
  const x = r.x + inset + u * (r.w - 2 * inset)
  const y = r.y + GUTTER + v * (r.h - 2 * GUTTER)
  return [x / ATLAS_W, y / ATLAS_H]
}

/**
 * A whole spray tile, for drawing leaves on a distant tree's picture (coniferImpostor.ts): its rectangle
 * in atlas UV and the mean alpha inside it, read from the painted levels at an eighth of their size.
 * A third where nothing is painted yet.
 */
export function sprayTile(tile: SprayTile, levels?: readonly { data: ArrayLike<number>; width: number }[]):
  { u: number; v: number; width: number; height: number; mean: number } {
  const r = SPRAY[tile], level = levels?.[3], k = (level?.width ?? 0) / ATLAS_W
  let sum = 0, n = 0
  if (level && k > 0) for (let j = r.y * k; j < (r.y + r.h) * k; j++) for (let i = r.x * k; i < (r.x + r.w) * k; i++) {
    sum += level.data[(j * level.width + i) * 4 + 3] / 255; n++
  }
  return { u: r.x / ATLAS_W, v: r.y / ATLAS_H, width: r.w / ATLAS_W, height: r.h / ATLAS_H, mean: n ? sum / n : 1 / 3 }
}

/** Atlas UV for bark. u wraps once round the stem; v runs one tile height and is clamped by the caller. */
export function barkUV(tile: BarkTile, u: number, v: number): [number, number] {
  const r = BARK[tile]
  // Four texels clear of the tile's top and bottom: at a distance, mip sampling at a tile edge
  // otherwise blends in the pale tile below, a light ring where a tall trunk restarts its bark.
  const gx = tile === 'redwood' ? REDWOOD_GUTTER : 1
  const gy = tile === 'redwood' ? REDWOOD_GUTTER : 4
  const x = r.x + gx + u * (r.w - 2 * gx)
  const y = r.y + gy + v * (r.h - 2 * gy)
  return [x / ATLAS_W, y / ATLAS_H]
}

/**
 * The paint surface at `res` texels per atlas unit. Every painter works in atlas units
 * (the 1024 layout); the canvas scales positions and widths, so a 2x atlas holds the same
 * sprays drawn twice as finely.
 */
class Canvas {
  readonly W: number
  readonly r: Float32Array
  readonly g: Float32Array
  readonly b: Float32Array
  readonly a: Float32Array
  constructor(readonly res = 1, size = ATLAS_W) {
    this.W = size * res
    const n = this.W * this.W
    this.r = new Float32Array(n); this.g = new Float32Array(n); this.b = new Float32Array(n); this.a = new Float32Array(n)
  }

  /**
   * A tapered stroke from (x0,y0) to (x1,y1), anti-aliased, composited over what is
   * there. Colour fades from c0 at the base to c1 at the tip.
   */
  stroke(clip: Rect, x0: number, y0: number, x1: number, y1: number, w0: number, w1: number,
    c0: readonly [number, number, number], c1: readonly [number, number, number], opacity = 1): void {
    const k = this.res
    if (k !== 1) {
      x0 *= k; y0 *= k; x1 *= k; y1 *= k; w0 *= k; w1 *= k
      clip = { x: clip.x * k, y: clip.y * k, w: clip.w * k, h: clip.h * k }
    }
    const gutter = GUTTER * k, W = this.W
    const dx = x1 - x0, dy = y1 - y0
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-6) return
    const pad = Math.max(w0, w1) + 1.5
    const minX = Math.max(clip.x + gutter, Math.floor(Math.min(x0, x1) - pad))
    const maxX = Math.min(clip.x + clip.w - gutter - 1, Math.ceil(Math.max(x0, x1) + pad))
    const minY = Math.max(clip.y + gutter, Math.floor(Math.min(y0, y1) - pad))
    const maxY = Math.min(clip.y + clip.h - gutter - 1, Math.ceil(Math.max(y0, y1) + pad))
    // A long diagonal needle touches a thin strip of its bounding box.
    // Bound each scanline by the distance to the infinite line through the stroke.
    const narrow = Math.abs(dy) > 12 && Math.abs(dx) > 12
    const slope = narrow ? dx / dy : 0
    const margin = narrow ? pad * Math.sqrt(1 + slope * slope) : 0
    for (let y = minY; y <= maxY; y++) {
      const centre = x0 + (y + 0.5 - y0) * slope
      const left = narrow ? Math.max(minX, Math.floor(centre - margin)) : minX
      const right = narrow ? Math.min(maxX, Math.ceil(centre + margin)) : maxX
      for (let x = left; x <= right; x++) {
        const px = x + 0.5 - x0, py = y + 0.5 - y0
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2))
        const ex = px - t * dx, ey = py - t * dy
        const half = (w0 + (w1 - w0) * t) * 0.5
        // Most of a diagonal stroke's box lies outside it: reject those before the square root.
        const reach = half + 0.5, d2 = ex * ex + ey * ey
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
}

type RGB = readonly [number, number, number]
const mix = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]
const scale = (a: RGB, s: number): RGB => [a[0] * s, a[1] * s, a[2] * s]

/**
 * A flat fir spray (Abies and Tsuga style) seen from above: an axis with alternating
 * branchlets, each branchlet carrying its own short side shoots, every shoot clothed with
 * short flat needles splayed to both sides. Branchlet length, angle and tone vary a lot
 * and a few are missing, so the outline is ragged and no two cards read as the same leaf.
 * `envelope(t)` is the spray's half width as a share of the tile half height.
 */
function drawFlatSpray(c: Canvas, tile: Rect, seed: number, opts: {
  needle: number; needleWidth: number; branchletStep: number; envelope: (t: number) => number
  /** Needle spacing along a shoot, in needle widths. */
  spacing?: number
  dark: RGB; mid: RGB; light: RGB; tip: RGB; wood: RGB
}): void {
  const random = rng(seed)
  const x0 = tile.x + GUTTER + 2, x1 = tile.x + tile.w - GUTTER - 4
  const cy = tile.y + tile.h / 2
  const halfH = tile.h / 2 - GUTTER - 3
  const axisY = (x: number) => cy + 3 * Math.sin((x - x0) / (x1 - x0) * Math.PI * 1.3)
  const length = x1 - x0
  const clothe = (ax: number, ay: number, bx: number, by: number, size: number, tone: number, newGrowth: number) => {
    const dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy)
    if (l < 1) return
    const ux = dx / l, uy = dy / l
    // Needles set apart by about their own width, so each one reads up close (Track 1).
    const step = opts.needleWidth * (opts.spacing ?? 0.85)
    for (let s = 0; s < l; s += step) {
      const along = s / l
      const at = 1 - 0.35 * along
      for (const side of [-1, 1]) {
        const lean = (0.75 + random() * 0.55) * side
        const nx = ux * Math.cos(lean) - uy * Math.sin(lean)
        const ny = ux * Math.sin(lean) + uy * Math.cos(lean)
        const nl = size * at * (0.7 + random() * 0.5)
        const px = ax + ux * s + (random() - 0.5) * 0.7, py = ay + uy * s + (random() - 0.5) * 0.7
        const g = newGrowth * smoothstep01(0.6, 1, along)
        const shade = tone * (0.8 + random() * 0.32)
        const base = scale(mix(opts.dark, opts.mid, 0.25 + 0.45 * random()), shade)
        const end = scale(mix(mix(opts.mid, opts.light, random()), opts.tip, g), shade)
        c.stroke(tile, px, py, px + nx * nl, py + ny * nl, opts.needleWidth, opts.needleWidth * 0.5, base, end)
      }
    }
  }
  // Shoots: a straight piece of twig with side shoots, all clothed.
  const shoot = (ax: number, ay: number, angle: number, reach: number, tone: number, depth: number) => {
    const bend = (random() - 0.5) * 0.35
    const kx = ax + Math.cos(angle) * reach * 0.5, ky = ay + Math.sin(angle) * reach * 0.5
    const ex = kx + Math.cos(angle + bend) * reach * 0.5, ey = ky + Math.sin(angle + bend) * reach * 0.5
    const size = opts.needle * (depth ? 0.85 : 1)
    // Older, shaded needles underneath: longer and darker, they close the core of the spray.
    if (depth === 0) {
      clothe(ax, ay, kx, ky, size * 1.9, tone * 0.66, 0)
      clothe(kx, ky, ex, ey, size * 1.6, tone * 0.7, 0)
    }
    clothe(ax, ay, kx, ky, size, tone, 0.4)
    clothe(kx, ky, ex, ey, size * 0.95, tone * 1.04, 1)
    if (depth === 0 && reach > opts.needle * 3.2) {
      // Side shoots alternate along the branchlet, pointing forward.
      let hand = random() < 0.5 ? 1 : -1
      for (let f = 0.22; f < 0.85; f += 0.2 + random() * 0.12) {
        const sx = ax + (ex - ax) * f, sy = ay + (ey - ay) * f
        shoot(sx, sy, angle + hand * (0.55 + random() * 0.35), reach * (0.55 - 0.35 * f) * (0.7 + random() * 0.5),
          tone * (0.88 + random() * 0.2), 1)
        hand = -hand
      }
    }
    c.stroke(tile, ax, ay, ex, ey, depth ? 1 : 1.5, 0.6, opts.wood, opts.wood, depth ? 0.25 : 0.4)
  }
  for (let x = x0; x < x1; x += 10) {
    const t = (x - x0) / length
    clothe(x, axisY(x), x + 10, axisY(x + 10), opts.needle * (0.7 + 0.3 * t), 0.85, 1)
  }
  let side = 1
  for (let x = x0 + opts.branchletStep * 0.6; x < x1 - 6; x += opts.branchletStep * (0.75 + random() * 0.5)) {
    const t = (x - x0) / length
    // A few branchlets are missing or stunted, others overreach the outline.
    if (random() < 0.12) { side = -side; continue }
    const reach = opts.envelope(t) * halfH * (0.6 + random() * 0.55)
    if (reach < opts.needle) { side = -side; continue }
    const tone = (0.7 + 0.3 * t) * (0.72 + random() * 0.4)
    shoot(x, axisY(x), (0.55 + random() * 0.4) * side, reach, tone, 0)
    side = -side
  }
  for (let x = x0; x < x1; x += 4) c.stroke(tile, x, axisY(x), x + 4, axisY(x + 4), 3.2 * (1 - 0.6 * (x - x0) / length), 3 * (1 - 0.6 * (x + 4 - x0) / length), opts.wood, opts.wood, 0.85)
}

/** Six tufts sharing a dark twig. The coordinates are in the 16 by 16 mip
 * seen from the road. Keep the gaps between tufts open down to the twig. */
function drawSierraBrush(c: Canvas, tile: Rect): void {
  const random = rng(7622)
  const dark = srgb(0x1b3316), green = srgb(0x416831), light = srgb(0x72934b)
  const x = tile.x, y = tile.y, unit = tile.w / 16
  const ox = x + 5.8 * unit, oy = y + 8 * unit
  c.stroke(tile, x + GUTTER, oy, ox, oy, 5, 8, srgb(0x6b5440), dark)
  for (const [baseX, tx, ty, width] of [[4, 1.2, 2.3, 1.5], [5, 8.3, 0.4, 1.7], [6.5, 15.6, 2.6, 1.85],
    [6.5, 15.5, 9, 1.5], [5.7, 11.4, 15.6, 1.65], [4, 2.1, 14.7, 1.55]]) {
    const start = x + baseX * unit
    const dx = tx - baseX, dy = ty - 8, len = Math.hypot(dx, dy)
    const shade = 0.84 + 0.36 * random()
    for (let i = 0; i < 43; i++) {
      const fan = random() * 2 - 1
      const reach = 1 - 0.25 * Math.abs(fan) - 0.17 * random()
      const offset = fan * width / len
      const tipX = start + unit * (dx * reach - dy * offset)
      const tipY = oy + unit * (dy * reach + dx * offset)
      const base = scale(mix(dark, green, random() * 0.42), shade)
      const sun = scale(mix(green, light, random() * 0.78), shade)
      c.stroke(tile, start - dy * offset * 4, oy + dx * offset * 4, tipX, tipY, 3.2, 0.6, base, sun)
    }
  }
}

// A patch of crumbly soil in the unused corner of the redwood gutter.
// Four texels separate it from the bark at the closest point.
export function rootSoilUV(u: number, v: number): [number, number] {
  return [(BARK.redwood.x + 2 + 12 * u) / ATLAS_W, (BARK.redwood.y + 2 + 12 * v) / ATLAS_H]
}

// Long, interlaced fibres. Both axes repeat at the UV insets, with a gutter
// on either side so a mip crossing a sector still sees bark.
function drawRedwoodBark(c: Canvas, tile: Rect): void {
  const w = tile.w * c.res, h = tile.h * c.res
  const heart = srgb(0x402722), crest = srgb(0xa67962), grey = srgb(0x968c81)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (x < 16 * c.res && y < 16 * c.res) {
      const i = (tile.y * c.res + y) * c.W + tile.x * c.res + x
      const grit = 0.9 + 0.72 * pperlin((x / c.res - 2) * 0.5, (y / c.res - 2) * 0.5, 1050, 6, 6)
      c.r[i] = 0.43 * grit; c.g[i] = 0.31 * grit; c.b[i] = 0.22 * grit; c.a[i] = 1
      continue
    }
    const u = ((x + 0.5) / c.res - REDWOOD_GUTTER) / (tile.w - 2 * REDWOOD_GUTTER)
    const v = ((y + 0.5) / c.res - REDWOOD_GUTTER) / (tile.h - 2 * REDWOOD_GUTTER)
    // Long sheets of bark split around one another. Pull the finer strands
    // along the same curves, so a dark fissure survives when grain mips out.
    const drift = 0.046 * pperlin(u * 5, v * 2, 1044, 5, 2)
    const fibre = u + drift + 0.008 * pperlin(u * 18, v * 5, 1045, 18, 5)
    const furrow = pperlin(fibre * 12, v * 2, 1046, 12, 2)
    const fork = pperlin(fibre * 26, v * 4, 1047, 26, 4)
    const grain = pperlin(fibre * 94, v * 21, 1048, 94, 21)
    const split = Math.abs(Math.sin(Math.PI * 11 * fibre + 0.8 * fork))
    const silver = smoothstep01(-0.12, 0.55, pperlin(fibre * 7, v * 2, 1049, 7, 2))
    const ridge = smoothstep01(-0.04, 0.87, split + 0.45 * furrow + 0.12 * fork)
    const col = mix(heart, mix(crest, grey, silver), ridge)
    const i = (tile.y * c.res + y) * c.W + tile.x * c.res + x
    const shade = 0.97 + 0.17 * fork + 0.33 * grain
    c.r[i] = col[0] * shade; c.g[i] = col[1] * shade; c.b[i] = col[2] * shade; c.a[i] = 1
  }
}

/**
 * A leafy twig seen from above: a main shoot and alternating side shoots carrying many
 * small leaves, each a tapered blade with a midrib, some turned to show a paler underside.
 * The clusters overlap into a full mass; no leaf is larger than a few percent of the card.
 */
function drawLeafSpray(c: Canvas, tile: Rect, seed: number, o: {
  leaf: number; width: number; step: number; dark: RGB; light: RGB; under: RGB; wood: RGB
}): void {
  const random = rng(seed)
  const x0 = tile.x + GUTTER + 2, x1 = tile.x + tile.w - GUTTER - 4
  const cy = tile.y + tile.h / 2, halfH = tile.h / 2 - GUTTER - 3
  const length = x1 - x0
  const leafAt = (x: number, y: number, angle: number, size: number) => {
    const l = size * (0.75 + random() * 0.45), w = o.width * (0.75 + random() * 0.4)
    const mx = x + Math.cos(angle) * l * 0.4, my = y + Math.sin(angle) * l * 0.4
    const ex = x + Math.cos(angle) * l, ey = y + Math.sin(angle) * l
    const flip = random() < 0.22
    const lit = 0.75 + random() * 0.4
    const face = scale(flip ? o.under : mix(o.dark, o.light, random()), lit)
    const edge = scale(face, 0.82)
    c.stroke(tile, x, y, mx, my, 0.8, w, edge, face)
    c.stroke(tile, mx, my, ex, ey, w, 0.4, face, scale(face, 1.06))
    c.stroke(tile, x, y, ex, ey, 0.7, 0.3, scale(face, 0.7), scale(face, 0.8), 0.55)
  }
  const shoot = (ax: number, ay: number, angle: number, reach: number, depth: number) => {
    const ex = ax + Math.cos(angle) * reach, ey = ay + Math.sin(angle) * reach
    let side = random() < 0.5 ? -1 : 1
    for (let s = 6; s < reach; s += o.step * (0.8 + random() * 0.4)) {
      const t = s / reach
      const px = ax + Math.cos(angle) * s, py = ay + Math.sin(angle) * s
      leafAt(px, py, angle + side * (0.6 + random() * 0.5), o.leaf * (0.65 + 0.35 * Math.sin(Math.PI * Math.min(1, 0.2 + t))))
      if (depth === 0 && random() < 0.3 && reach - s > o.leaf * 2) {
        shoot(px, py, angle + side * (0.5 + random() * 0.3), Math.min(reach - s, halfH * (0.4 + random() * 0.4)), 1)
      }
      side = -side
    }
    leafAt(ex, ey, angle, o.leaf * 0.8)
    c.stroke(tile, ax, ay, ex, ey, depth ? 1.1 : 2, 0.8, o.wood, o.wood, 0.7)
  }
  shoot(x0, cy, 0, length, 0)
  for (let x = x0 + 30; x < x1 - 40; x += 26 + random() * 18) {
    const side = random() < 0.5 ? -1 : 1
    shoot(x, cy, side * (0.45 + random() * 0.35), halfH * (0.55 + random() * 0.45), 0)
  }
}

/** Furrowed bark: vertical plates between dark fissures, broken by cross checks. */
function drawBark(c: Canvas, tile: Rect, seed: number, plate: RGB, fissure: RGB, ridges: number, lichen = 0, crack = 0.25): void {
  const tw = tile.w * c.res, th = tile.h * c.res
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    const u = x / tw, v = y / th
    // Periodic in u so the seam round the trunk is invisible, and in v so stacked tiles meet.
    const warp = 0.35 * pperlin(u * 4, v * 3, seed, 4, 3) + 0.12 * pperlin(u * 9, v * 11, seed + 1, 9, 11)
    const f = (u * ridges + warp * 2) % 1
    const groove = Math.abs(f - 0.5) * 2
    // `crack` sets how much of the bark is fissure: lower means narrow cracks between broad plates.
    const plates = smoothstep01(crack, 2 * crack + 0.25, groove)
    const check = smoothstep01(0.85, 0.98, Math.abs(Math.sin((v * 7 + warp * 3) * Math.PI)))
    const grain = 0.85 + 0.25 * pperlin(u * 24, v * 30, seed + 2, 24, 30)
    const t = Math.max(0, plates - check * 0.6)
    let col = scale(mix(fissure, plate, t), grain)
    // Crustose lichen on the plates, in soft-edged patches that do not follow the fissures.
    if (lichen > 0) {
      const patch = smoothstep01(0.18, 0.42, pperlin(u * 6, v * 5, seed + 7, 6, 5) + 0.35 * pperlin(u * 19, v * 17, seed + 8, 19, 17))
      col = mix(col, scale(LICHEN, 0.9 + 0.2 * grain), patch * t * lichen)
    }
    const i = (tile.y * c.res + y) * c.W + tile.x * c.res + x
    c.r[i] = col[0]; c.g[i] = col[1]; c.b[i] = col[2]; c.a[i] = 1
  }
}

/**
 * Aspen bark: smooth, pale, chalky green-white with fine horizontal lenticels and a few black
 * chevron eyes where branches self-pruned. Periodic in u and v like every bark tile.
 */
function drawAspenBark(c: Canvas, tile: Rect, seed: number): void {
  const tw = tile.w * c.res, th = tile.h * c.res
  const pale = srgb(0xdcdfcf), green = srgb(0xc3c9ad), dark = srgb(0x2f2c27)
  const random = rng(seed)
  // Eyes: a few dark chevrons, each at a random place round the stem.
  const eyes = Array.from({ length: 5 }, () => ({ u: random(), v: random(), w: 0.05 + random() * 0.05, h: 0.018 + random() * 0.02 }))
  for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
    const u = x / tw, v = y / th
    const tone = 0.5 + 0.5 * pperlin(u * 5, v * 3, seed, 5, 3)
    let col = scale(mix(green, pale, tone), 0.92 + 0.1 * pperlin(u * 30, v * 40, seed + 1, 30, 40))
    // Lenticels: short dark horizontal dashes.
    const lent = pperlin(u * 3, v * 60, seed + 2, 3, 60)
    if (lent > 0.62) col = mix(col, dark, 0.35 * smoothstep01(0.62, 0.8, lent))
    for (const e of eyes) {
      let du = u - e.u; du -= Math.round(du)
      let dv = v - e.v; dv -= Math.round(dv)
      // A downward chevron: dark where the distance to the two arms is small.
      const arm = Math.abs(dv + Math.abs(du) * 0.6 * (e.h / e.w) * 4)
      const near = Math.abs(du) < e.w ? 1 - smoothstep01(0.004, 0.012, arm) : 0
      col = mix(col, dark, 0.85 * near)
    }
    const i = (tile.y * c.res + y) * c.W + tile.x * c.res + x
    c.r[i] = col[0]; c.g[i] = col[1]; c.b[i] = col[2]; c.a[i] = 1
  }
}

function smoothstep01(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

const LICHEN: RGB = [0.58, 0.6, 0.5]
const srgb = (hex: number): RGB => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255]

/** Raw atlas levels: level 0 plus coverage-preserving mips, RGBA8 sRGB. Pure, for tests. */
export function coniferAtlasLevels(res = 1): { data: Uint8Array; width: number; height: number }[] {
  const c = new Canvas(res)
  const AW = c.W
  const fir = { dark: srgb(0x2d5133), mid: srgb(0x467c46), light: srgb(0x67a055), wood: srgb(0x5b4636) }
  drawFlatSpray(c, SPRAY.fir, 7621, {
    // Finer needles for close-ups (Track 1): thinner strokes packed closer along each shoot and
    // more branchlets, so a spray at 6 m reads as needles on twigs rather than a frond.
    needle: 9.5, needleWidth: 1.15, branchletStep: 12.5, spacing: 1.3,
    envelope: t => Math.min(1, t / 0.32) ** 0.6 * (1 - Math.max(0, (t - 0.45) / 0.55) ** 1.6) * 0.98 + 0.08,
    ...fir, tip: srgb(0x9cc660),
  })
  drawFlatSpray(c, { ...SPRAY.young, w: 512 }, 7622, {
    needle: 10, needleWidth: 1.2, branchletStep: 11.5, spacing: 1.25,
    envelope: t => Math.min(1, t / 0.25) ** 0.5 * (1 - Math.max(0, (t - 0.5) / 0.5) ** 1.8) + 0.1,
    dark: srgb(0x2b4f2d), mid: srgb(0x447a41), light: srgb(0x66a052), tip: srgb(0x9cc660), wood: srgb(0x6b5440),
  })
  // Use both squares as scratch space for the original sapling spray. Canvas
  // stores premultiplied colour, so pairs can be averaged in place, left to right.
  for (const channel of [c.r, c.g, c.b, c.a]) {
    const width = SPRAY.young.w * res
    for (let row = 0; row < SPRAY.young.h * res; row++) {
      const start = (SPRAY.young.y * res + row) * AW + SPRAY.young.x * res
      for (let i = 0; i < width; i++) channel[start + i] = (channel[start + 2 * i] + channel[start + 2 * i + 1]) / 2
      channel.fill(0, start + width, start + width * 2)
    }
  }
  drawSierraBrush(c, SPRAY.sierra)
  // The dormant pine spray slot now houses both redwood tiles.
  drawFlatSpray(c, SPRAY.pine, 1044, {
    // Separate the two ranks of needles into combs with clear air between their tips.
    needle: 6.1, needleWidth: 1.24, branchletStep: 9.6, spacing: 1.18,
    envelope: t => 0.12 + Math.sin(Math.PI * t ** 0.77) * 0.89,
    dark: srgb(0x193b30), mid: srgb(0x356943), light: srgb(0x6f984e), tip: srgb(0x93bd64), wood: srgb(0x6e4836),
  })
  drawRedwoodBark(c, BARK.redwood)
  // Grey-brown plates with pale ridges, about twice the earlier luminance; the fissures stay dark.
  drawBark(c, BARK.fir, 7624, srgb(0xa58f7c), srgb(0x45322a), 7, 0.3, 0.12)
  // Warm weathered grey-brown plates with a hint of rust: the Sierra pine's long bare trunk
  // carries this tile in plain view, and an orange one read as red.
  drawBark(c, BARK.pine, 7625, srgb(0x9c8775), srgb(0x382c24), 5)
  // Bank shrubs: narrow willow leaves, silvery beneath; rounder alder leaves, darker and glossier.
  drawLeafSpray(c, SPRAY.willow, 7626, { leaf: 20, width: 4.2, step: 5.5, dark: srgb(0x3e5a2c), light: srgb(0x8aa457), under: srgb(0x9fae8a), wood: srgb(0x7a6a48) })
  drawAlder(c, SPRAY.alder, BARK.alder)
  // Riparian aspens (Track 1): small round leaves, bright yellow-green in the sun and silvery
  // beneath, on pale chalky bark with dark eyes where old branches fell.
  drawLeafSpray(c, SPRAY.aspen, 7629, { leaf: 12, width: 9, step: 6.5, dark: srgb(0x5d8c2c), light: srgb(0xbfd45e), under: srgb(0xc3cfa6), wood: srgb(0x8c8466) })
  drawAspenBark(c, BARK.aspen, 7630)

  return mipLevels(c, Object.values(SPRAY))
}

function drawAlder(c: Canvas, leaves: Rect, bark: Rect) {
  drawLeafSpray(c, leaves, 7627, { leaf: 15, width: 8.5, step: 7, dark: srgb(0x2f4f24), light: srgb(0x6f9a45), under: srgb(0x7f9563), wood: srgb(0x5d5444) })
  drawBark(c, bark, 7628, srgb(0x8d8a80), srgb(0x4a463e), 3)
}

/** One garden grows only alders. Keep their full texel density and
 * save the paint and upload of all the other trees. */
export function alderAtlasLevels() {
  const c = new Canvas(1, SPRAY.alder.w)
  const leaves = { ...SPRAY.alder, x: 0, y: 0 }
  drawAlder(c, leaves, { ...BARK.alder, x: 0, y: leaves.h })
  return mipLevels(c, [leaves])
}

function mipLevels(c: Canvas, sprays: Rect[]) {
  const AW = c.W, AH = c.W, res = c.res
  // Unpremultiply the composited strokes, then give clear texels the mean foliage colour
  // of their tile so filtering never pulls black into an edge.
  const tiles = sprays.map(t => ({
    sapling: t === SPRAY.young, x: t.x * res, y: t.y * res, w: t.w * res, h: t.h * res,
  }))
  for (const tile of tiles) {
    let sr = 0, sg = 0, sb = 0, sa = 0
    for (let y = tile.y; y < tile.y + tile.h; y++) for (let x = tile.x; x < tile.x + tile.w; x++) {
      const i = y * AW + x
      sr += c.r[i]; sg += c.g[i]; sb += c.b[i]; sa += c.a[i]
    }
    const mr = sr / sa, mg = sg / sa, mb = sb / sa
    for (let y = tile.y; y < tile.y + tile.h; y++) for (let x = tile.x; x < tile.x + tile.w; x++) {
      const i = y * AW + x, a = c.a[i]
      const w = Math.min(1, a * 4)
      c.r[i] = a > 1e-4 ? (c.r[i] / a) * w + mr * (1 - w) : mr
      c.g[i] = a > 1e-4 ? (c.g[i] / a) * w + mg * (1 - w) : mg
      c.b[i] = a > 1e-4 ? (c.b[i] / a) * w + mb * (1 - w) : mb
    }
  }

  // Coverage of a tile at a mip level under an alpha gain: the share of texels whose alpha times
  // the gain reaches the cutoff, i.e. whose alpha reaches cutoff / gain. One pass builds a
  // suffix-summed alpha histogram per tile and level; every step of the gain search below is then
  // a lookup instead of another scan of the tile (it was a sixth of the paint).
  const BINS = 2048
  const coverageTable = (a: Float32Array, w: number, tile: Rect, level: number) => {
    const s = 1 << level
    const above = new Uint32Array(BINS + 2)
    let total = 0
    for (let y = tile.y / s; y < (tile.y + tile.h) / s; y++) for (let x = tile.x / s; x < (tile.x + tile.w) / s; x++) {
      total++
      above[Math.min(BINS, Math.floor(a[y * w + x] * BINS))]++
    }
    for (let b = BINS - 1; b >= 0; b--) above[b] += above[b + 1]
    return (gain: number) => {
      const threshold = CONIFER_ALPHA_CUTOFF / gain
      return threshold > 1 ? 0 : above[Math.min(BINS, Math.ceil(threshold * BINS))] / total
    }
  }
  const target = tiles.map(tile => coverageTable(c.a, AW, tile, 0)(1))

  const levels: { data: Uint8Array; width: number; height: number }[] = []
  let w = AW, h = AH
  let r = c.r, g = c.g, b = c.b, a = c.a
  for (let level = 0; ; level++) {
    const data = new Uint8Array(w * h * 4)
    // Per tile alpha gain that restores the full-size coverage at this level.
    const gains = new Float32Array(w * h).fill(1)
    if (level > 0) tiles.forEach((tile, k) => {
      if (tile.w >> level < 2) return
      const coverage = coverageTable(a, w, tile, level)
      // The halved sapling can gain coverage as pairs of needles merge. Aim
      // for the nearest whole texel to its original coverage in either direction.
      const sapling = tile.sapling
      const pixels = (tile.w >> level) * (tile.h >> level)
      const desired = sapling ? Math.round(0.427 * pixels) / pixels : target[k]
      let lo = sapling ? 0.5 : 1, hi = 6
      for (let it = 0; it < 18; it++) {
        const mid = (lo + hi) / 2
        if (coverage(mid) < desired) lo = mid; else hi = mid
      }
      const s = 1 << level
      for (let y = tile.y / s; y < (tile.y + tile.h) / s; y++) for (let x = tile.x / s; x < (tile.x + tile.w) / s; x++) gains[y * w + x] = hi
    })
    for (let i = 0; i < w * h; i++) {
      const o = i * 4
      data[o] = Math.round(255 * Math.min(1, Math.max(0, r[i])))
      data[o + 1] = Math.round(255 * Math.min(1, Math.max(0, g[i])))
      data[o + 2] = Math.round(255 * Math.min(1, Math.max(0, b[i])))
      data[o + 3] = Math.round(255 * Math.min(1, a[i] * gains[i]))
    }
    levels.push({ data, width: w, height: h })
    if (w === 1 && h === 1) break
    const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1)
    const nr = new Float32Array(nw * nh), ng = new Float32Array(nw * nh), nb = new Float32Array(nw * nh), na = new Float32Array(nw * nh)
    for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) {
      let sr = 0, sg = 0, sb = 0, sa = 0, cr = 0, cg = 0, cb = 0
      for (let j = 0; j < 2; j++) for (let k = 0; k < 2; k++) {
        const sx = Math.min(w - 1, x * 2 + k), sy = Math.min(h - 1, y * 2 + j)
        const i = sy * w + sx, al = a[i]
        sr += r[i] * al; sg += g[i] * al; sb += b[i] * al; sa += al
        cr += r[i]; cg += g[i]; cb += b[i]
      }
      const o = y * nw + x
      na[o] = sa / 4
      nr[o] = sa > 1e-4 ? sr / sa : cr / 4
      ng[o] = sa > 1e-4 ? sg / sa : cg / 4
      nb[o] = sa > 1e-4 ? sb / sa : cb / 4
    }
    r = nr; g = ng; b = nb; a = na; w = nw; h = nh
  }
  return levels
}

