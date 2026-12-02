/**
 * Seabed shapes as plain arrays: the reef's rock and coral formations, and the builder the
 * sunken structures (sunkenStructures.ts) share. No Three.js, DOM or Rapier imports, so a
 * shape can be built and checked in a headless test; BenthicReef.ts only wraps the result.
 *
 * Nothing here is a stored mesh. Every formation is a function of a seed derived from the
 * world's, so each ocean grows its own corals.
 *
 * Everything is a loft: a row of rings joined into a skin. A ring is a centre and two frame
 * vectors `u` and `v`; ring point k of n sits at `o + (u cos a + v sin a) * r`. Triangles
 * face the way `u x v` advances along the loft, so a tube whose rings climb its own axis
 * faces outward, and a profile that climbs the outside of a cup, turns over the lip and
 * comes back down the inside stays one closed solid whose inner wall faces the hollow.
 * Every loft here is closed (capped or looped), which the reef tests check as a watertight
 * skin with positive volume: a formation cannot come out inside-out or see-through.
 *
 * Local units are metres before the instance's scale; +Y is up and 0 is the seabed. Masses
 * start below 0 so nothing floats on a slope.
 */
import { hash2, rng } from './noise'

export type V3 = readonly [number, number, number]
export type RGB = readonly [number, number, number]

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2])
  return l > 1e-9 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 1, 0]
}
export const lerp3 = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
/** An sRGB hex colour in the renderer's linear working space. */
export const rgb = (hex: number): RGB => [toLinear(((hex >> 16) & 255) / 255), toLinear(((hex >> 8) & 255) / 255), toLinear((hex & 255) / 255)]
export const mixc = (a: RGB, b: RGB, t: number): RGB => lerp3(a, b, Math.max(0, Math.min(1, t)))

export interface Ring {
  o: V3
  /** Frame vectors; they carry any squash. `u x v` is the way the skin advances. */
  u: V3
  v: V3
  r: number
  c: RGB
  /** 0..1 emissive share of the vertex colour. */
  glow?: number
  /** 0..1 polish: bare alloy against silted or overgrown. Read by the wreck material only. */
  gloss?: number
}

export interface Paint { c?: RGB; glow?: number; gloss?: number }

export interface LoftOptions {
  /** Radius multiplier at `angle` on ring `ring`: flutes, lobes and lumps. */
  radial?: (angle: number, ring: number) => number
  capStart?: boolean
  capEnd?: boolean
  /** Join the last ring back to the first (a torus or a pipe wall); no caps. */
  loop?: boolean
  /** Turns every ring's first point by this angle: a quarter of pi squares up a 4-point ring. */
  turn?: number
  /** Crisp facets, for plating. Otherwise normals are smoothed across the loft. */
  flat?: boolean
  /** Rings where smoothing stops: a hard edge between the skin before and after. */
  creases?: readonly number[]
  /** Overrides the rings' paint: per vertex (ring, k) when smooth, per facet when flat. */
  paint?: (ring: number, seg: number) => Paint | undefined
}

export interface SolidMesh {
  position: Float32Array
  normal: Float32Array
  color: Float32Array
  /** Two floats a vertex: glow, gloss. */
  surf: Float32Array
  /** Vertex ranges [start, end) of each closed solid, in pairs. */
  parts: Uint32Array
  /** Convex point sets (x, y, z triples) that wrap the solid for the physics. */
  hulls: Float32Array[]
  /** Highest point, metres. */
  top: number
}

export class SolidBuilder {
  private readonly pos: number[] = []
  private readonly nor: number[] = []
  private readonly col: number[] = []
  private readonly surf: number[] = []
  private readonly parts: number[] = []
  readonly hulls: Float32Array[] = []
  private top = -Infinity

  private vert(p: V3, n: V3, c: RGB, glow: number, gloss: number): void {
    this.pos.push(p[0], p[1], p[2])
    this.nor.push(n[0], n[1], n[2])
    this.col.push(c[0], c[1], c[2])
    this.surf.push(glow, gloss)
    if (p[1] > this.top) this.top = p[1]
  }

  /** Join `rings` into one skin with `seg` points round each. See the file comment for facing. */
  loft(rings: readonly Ring[], seg: number, opt: LoftOptions = {}): this {
    const n = rings.length
    const start = this.pos.length / 3
    const P: V3[] = []
    const turn = opt.turn ?? 0
    for (let i = 0; i < n; i++) {
      const g = rings[i]
      for (let k = 0; k < seg; k++) {
        const a = (k / seg) * Math.PI * 2 + turn
        const m = g.r * (opt.radial ? opt.radial(a, i) : 1)
        const ca = Math.cos(a) * m, sa = Math.sin(a) * m
        P.push([g.o[0] + g.u[0] * ca + g.v[0] * sa, g.o[1] + g.u[1] * ca + g.v[1] * sa, g.o[2] + g.u[2] * ca + g.v[2] * sa])
      }
    }
    const paintAt = (i: number, k: number): { c: RGB; glow: number; gloss: number } => {
      const g = rings[i], over = opt.paint?.(i, k)
      return { c: over?.c ?? g.c, glow: over?.glow ?? g.glow ?? 0, gloss: over?.gloss ?? g.gloss ?? 0 }
    }
    const faceNormal = (a: V3, b: V3, c: V3): V3 => cross(sub(b, a), sub(c, a))
    const spans = opt.loop ? n : n - 1
    // Smooth normals: each vertex takes the area-weighted sum of the faces round it. A ring
    // keeps two sums, one for the span it ends and one for the span it starts; they are the
    // same sum unless the ring is a crease.
    const ends: [number, number, number][] = opt.flat ? [] : P.map(() => [0, 0, 0])
    const crease = new Set(opt.creases ?? [])
    const starts = opt.flat ? [] : P.map((_, w) => (crease.has((w / seg) | 0) ? [0, 0, 0] as [number, number, number] : ends[w]))
    // The sum a vertex reads on span `i`: it starts the span if it lies on the span's first ring.
    const sumFor = (w: number, i: number): [number, number, number] => (((w / seg) | 0) === i ? starts[w] : ends[w])
    const quads: [number, number, number, number, number, number][] = []
    for (let i = 0; i < spans; i++) {
      const i2 = (i + 1) % n
      for (let k = 0; k < seg; k++) {
        const k2 = (k + 1) % seg
        const a = i * seg + k, b = i * seg + k2, c = i2 * seg + k2, d = i2 * seg + k
        quads.push([a, b, c, d, i, k])
        if (!opt.flat) {
          for (const [x, y, z] of [[a, b, c], [a, c, d]] as const) {
            const f = faceNormal(P[x], P[y], P[z])
            for (const w of [x, y, z]) { const sum = sumFor(w, i); sum[0] += f[0]; sum[1] += f[1]; sum[2] += f[2] }
          }
        }
      }
    }
    for (const [a, b, c, d, i, k] of quads) {
      for (const tri of [[a, b, c], [a, c, d]] as const) {
        const f = opt.flat ? unit(faceNormal(P[tri[0]], P[tri[1]], P[tri[2]])) : null
        const facet = opt.flat ? paintAt(i, k) : null
        for (const w of tri) {
          const paint = facet ?? paintAt((w / seg) | 0, w % seg)
          this.vert(P[w], f ?? unit(sumFor(w, i)), paint.c, paint.glow, paint.gloss)
        }
      }
    }
    if (!opt.loop) {
      const cap = (i: number, end: boolean): void => {
        const g = rings[i]
        const facing = unit(cross(g.u, g.v))
        const nn = end ? facing : mul(facing, -1)
        const paint = paintAt(i, 0)
        for (let k = 0; k < seg; k++) {
          const p = P[i * seg + k], q = P[i * seg + ((k + 1) % seg)]
          this.vert(g.o, nn, paint.c, paint.glow, paint.gloss)
          this.vert(end ? p : q, nn, paint.c, paint.glow, paint.gloss)
          this.vert(end ? q : p, nn, paint.c, paint.glow, paint.gloss)
        }
      }
      if (opt.capStart !== false) cap(0, false)
      if (opt.capEnd !== false) cap(n - 1, true)
    }
    this.parts.push(start, this.pos.length / 3)
    return this
  }

  /** A convex wrap for the physics, from any points of the solid. */
  hull(points: readonly V3[]): this {
    const out = new Float32Array(points.length * 3)
    points.forEach((p, i) => { out[i * 3] = p[0]; out[i * 3 + 1] = p[1]; out[i * 3 + 2] = p[2] })
    this.hulls.push(out)
    return this
  }

  build(): SolidMesh {
    return {
      position: new Float32Array(this.pos),
      normal: new Float32Array(this.nor),
      color: new Float32Array(this.col),
      surf: new Float32Array(this.surf),
      parts: new Uint32Array(this.parts),
      hulls: this.hulls,
      top: this.top,
    }
  }
}

/** `count` points round a ring, at `scale` times its radius. */
export function ringPoints(g: Ring, count: number, scale = 1, turn = 0): V3[] {
  const out: V3[] = []
  for (let k = 0; k < count; k++) {
    const a = (k / count) * Math.PI * 2 + turn, ca = Math.cos(a) * g.r * scale, sa = Math.sin(a) * g.r * scale
    out.push([g.o[0] + g.u[0] * ca + g.v[0] * sa, g.o[1] + g.u[1] * ca + g.v[1] * sa, g.o[2] + g.u[2] * ca + g.v[2] * sa])
  }
  return out
}

export interface PathPaint { r: number; c: RGB; glow?: number; gloss?: number }

/**
 * Rings along a polyline, their frames carried from one point to the next without twist, so
 * `u x v` is the path's own direction. `squash` scales the second frame vector: a blade.
 * `ref` picks which way the first frame vector leans.
 */
export function pathRings(points: readonly V3[], paint: (t: number, i: number) => PathPaint, squash = 1, ref?: V3): Ring[] {
  const n = points.length
  const rings: Ring[] = []
  let u: V3 = [1, 0, 0]
  for (let i = 0; i < n; i++) {
    const t = unit(sub(points[Math.min(n - 1, i + 1)], points[Math.max(0, i - 1)]))
    if (i === 0) {
      const want = ref ?? (Math.abs(t[1]) < 0.9 ? [0, 1, 0] as V3 : [1, 0, 0] as V3)
      u = unit(sub(want, mul(t, dot(want, t))))
    } else {
      u = unit(sub(u, mul(t, dot(u, t))))
    }
    const v = cross(t, u)
    const p = paint(n > 1 ? i / (n - 1) : 0, i)
    rings.push({ o: points[i], u, v: mul(v, squash), r: p.r, c: p.c, glow: p.glow, gloss: p.gloss })
  }
  return rings
}

/** A bend through three control points, sampled at `count + 1` points. */
export function bend(a: V3, b: V3, c: V3, count: number): V3[] {
  const out: V3[] = []
  for (let i = 0; i <= count; i++) {
    const t = i / count
    out.push(lerp3(lerp3(a, b, t), lerp3(b, c, t), t))
  }
  return out
}

export interface LathePoint { r: number; y: number; c: RGB; glow?: number; gloss?: number }

/**
 * Rings of a turned profile about the axis `w = u x v` through `origin`. With the default
 * frame the axis is +Y, so a profile that rises on the outside faces outward.
 */
export function lathe(profile: readonly LathePoint[], origin: V3 = [0, 0, 0], u: V3 = [0, 0, 1], v: V3 = [1, 0, 0]): Ring[] {
  const w = unit(cross(u, v))
  return profile.map(p => ({ o: add(origin, mul(w, p.y)), u, v, r: p.r, c: p.c, glow: p.glow, gloss: p.gloss }))
}

/** A frame whose axis `u x v` is `axis`. */
export function frameFor(axis: V3, ref: V3 = [0, 1, 0]): { u: V3; v: V3; w: V3 } {
  const w = unit(axis)
  const want = Math.abs(dot(w, unit(ref))) < 0.95 ? ref : [1, 0, 0] as V3
  const u = unit(sub(want, mul(w, dot(want, w))))
  return { u, v: cross(w, u), w }
}

/** Seeded dice for a shape: `f` a float in a range, `i` an integer, `sign` plus or minus one. */
export function dice(seed: number): { f: (lo: number, hi: number) => number; i: (lo: number, hi: number) => number; sign: () => number } {
  const next = rng(seed >>> 0)
  return {
    f: (lo, hi) => lo + (hi - lo) * next(),
    i: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    sign: () => (next() < 0.5 ? -1 : 1),
  }
}
type Dice = ReturnType<typeof dice>

const TAU = Math.PI * 2
const hashUnit = (a: number, b: number, seed: number): number => (hash2(a, b, seed) >>> 0) / 4294967296

// ---------------------------------------------------------------------------------------
// The reef's formations
// ---------------------------------------------------------------------------------------

export const REEF_KIND = {
  rockSpire: 0,
  boulderCluster: 1,
  tableCoral: 2,
  staghornCoral: 3,
  tubeCoral: 4,
  coralArch: 5,
  fanCoral: 6,
  brainCoral: 7,
} as const
export const REEF_KIND_COUNT = 8
/** Kinds drawn in rock; the rest are coral, with a lit rim and throat. */
export const reefKindIsRock = (kind: number): boolean => kind === REEF_KIND.rockSpire || kind === REEF_KIND.boulderCluster

/** Tallest point of each kind above the seabed, metres before scale. Layout keeps it under the sea. */
export const REEF_KIND_HEIGHT: readonly number[] = [10.2, 3.2, 3.4, 4.8, 4.6, 11.8, 3.9, 2.0]

/** A fluted pinnacle from 2.5 m under the bed to `h`, leaning by `lean` at its tip. */
function pinnacle(b: SolidBuilder, d: Dice, x: number, z: number, h: number, r0: number, lean: V3, cols: readonly [RGB, RGB, RGB]): Ring[] {
  const n = 8
  const flutes = d.i(3, 5), phase = d.f(0, TAU), twist = d.f(-2.4, 2.4), wob = d.f(0, TAU)
  const pts: V3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    pts.push([x + lean[0] * t * t, -2.5 + (h + 2.5) * t, z + lean[2] * t * t])
  }
  const rings = pathRings(pts, t => ({
    r: r0 * (0.05 + 0.95 * (1 - t) ** 1.4) * (1 + 0.1 * Math.sin(t * 8 + wob)),
    c: t < 0.45 ? mixc(cols[0], cols[1], t / 0.45) : mixc(cols[1], cols[2], (t - 0.45) / 0.55),
  }))
  b.loft(rings, 10, {
    radial: (a, i) => 1 + 0.17 * Math.cos(flutes * a + phase + (i / n) * twist) + 0.07 * Math.cos((flutes * 2 + 1) * a - phase),
  })
  return rings
}

/** Three fluted pinnacles: a 10 m needle and two shoulders leaning off it. */
function rockSpire(b: SolidBuilder, d: Dice): void {
  const cols = [rgb(0x262f38), rgb(0x44505a), rgb(0x73838b)] as const
  const main = pinnacle(b, d, 0, 0, 10, 3.0, [d.f(-0.7, 0.7), 0, d.f(-0.7, 0.7)], cols)
  const a1 = d.f(0, TAU), a2 = a1 + d.f(2.0, 3.6)
  const second = pinnacle(b, d, Math.cos(a1) * 1.9, Math.sin(a1) * 1.9, d.f(5.2, 6.6), 1.8, [Math.cos(a1) * 0.9, 0, Math.sin(a1) * 0.9], cols)
  const third = pinnacle(b, d, Math.cos(a2) * 1.7, Math.sin(a2) * 1.7, d.f(3.0, 4.2), 1.4, [Math.cos(a2) * 0.7, 0, Math.sin(a2) * 0.7], cols)
  b.hull([...ringPoints(third[1], 6, 1.1), ...ringPoints(third[4], 6, 1.1), third[8].o])
  b.hull([...ringPoints(main[0], 8, 1.1), ...ringPoints(main[3], 8, 1.1), ...ringPoints(main[6], 6, 1.1), main[8].o, ...ringPoints(second[5], 5), second[8].o])
}

/** A lumpy boulder: a squashed ball of rings from its foot to its crown. */
function blob(b: SolidBuilder, d: Dice, c: V3, rx: number, ry: number, rz: number, cols: readonly [RGB, RGB], opt: { glow?: number; meander?: number } = {}): Ring[] {
  const n = 7
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU)
  const profile: LathePoint[] = []
  for (let i = 0; i < n; i++) {
    const th = Math.PI * (0.1 + 0.83 * (i / (n - 1)))
    profile.push({ r: Math.sin(th) * rx, y: -Math.cos(th) * ry, c: mixc(cols[0], cols[1], i / (n - 1)), glow: opt.glow })
  }
  const rings = lathe(profile, c, [0, 0, rz / rx], [1, 0, 0])
  const m = opt.meander ?? 0
  b.loft(rings, m ? 16 : 9, {
    radial: (a, i) => 1 + (m
      ? m * Math.sin(8 * a + 2.6 * Math.sin(i * 1.3 + p1)) + m * 0.5 * Math.cos(5 * a - i * 0.9 + p2)
      : 0.13 * Math.cos(3 * a + p1 + i * 0.5) + 0.09 * Math.cos(5 * a - p2 - i * 0.8)),
  })
  return rings
}

/** A mound of three basalt boulders bedded into the seabed. */
function boulderCluster(b: SolidBuilder, d: Dice): void {
  const cols = [rgb(0x232a31), rgb(0x4d5862)] as const
  const a = d.f(0, TAU)
  const one = blob(b, d, [0, 0.5, 0], 2.6, 2.5, 2.3, cols)
  const two = blob(b, d, [Math.cos(a) * 2.2, 0, Math.sin(a) * 2.2], 1.7, 1.6, 1.6, cols)
  const three = blob(b, d, [Math.cos(a + 2.5) * 2.0, 0.1, Math.sin(a + 2.5) * 2.0], 1.5, 1.8, 1.4, cols)
  b.hull([...ringPoints(one[1], 6), ...ringPoints(one[3], 8, 1.05), ...ringPoints(one[5], 6), one[6].o, ...ringPoints(two[3], 6), ...ringPoints(two[5], 4), ...ringPoints(three[3], 6), ...ringPoints(three[5], 4)])
}

/**
 * One coral table: a stem that flares into a dished plate with a thick rolled rim. The
 * profile ends in the dish, so the top is a recessed face, not an open hole.
 */
function plate(b: SolidBuilder, d: Dice, origin: V3, k: number, axis: V3 = [0, 1, 0], stem = 2.4): Ring[] {
  const stemC = rgb(0x9a5040), shelf = rgb(0xff6a4a), rim = rgb(0xffc070), dish = rgb(0xe04a50)
  const f = frameFor(axis, [0, 0, 1])
  const profile: LathePoint[] = [
    { r: 0.62 * k, y: -stem * k, c: stemC },
    { r: 0.42 * k, y: -stem * 0.4 * k, c: stemC },
    { r: 0.46 * k, y: -0.42 * k, c: mixc(stemC, shelf, 0.5) },
    { r: 1.1 * k, y: -0.14 * k, c: shelf },
    { r: 2.0 * k, y: -0.02 * k, c: shelf },
    { r: 2.26 * k, y: 0.05 * k, c: rim, glow: 0.3 },
    { r: 2.2 * k, y: 0.15 * k, c: rim, glow: 0.45 },
    { r: 1.92 * k, y: 0.15 * k, c: mixc(rim, dish, 0.5), glow: 0.15 },
    { r: 1.0 * k, y: 0.06 * k, c: dish },
    { r: 0.3 * k, y: 0.02 * k, c: dish },
  ]
  const rings = lathe(profile, origin, f.u, f.v)
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU), lobes = d.i(4, 6)
  b.loft(rings, 16, {
    // The stem stays round; the plate's edge wanders and its underside is ribbed.
    radial: (a, i) => (i < 3 ? 1 : 1 + 0.07 * Math.cos(lobes * a + p1) + 0.035 * Math.cos(11 * a + p2) + (i === 4 ? 0.03 * Math.cos(16 * a) : 0)),
  })
  return rings
}

/** Tiered table coral: three dished plates at different heights. */
function tableCoral(b: SolidBuilder, d: Dice): void {
  const a = d.f(0, TAU)
  const low = plate(b, d, [0, 1.7, 0], 1, [d.f(-0.08, 0.08), 1, d.f(-0.08, 0.08)], 2.9)
  const high = plate(b, d, [Math.cos(a) * 1.5, 2.9, Math.sin(a) * 1.5], 0.68, [Math.cos(a) * 0.14, 1, Math.sin(a) * 0.14], 6.2)
  const small = plate(b, d, [Math.cos(a + 2.4) * 1.9, 0.95, Math.sin(a + 2.4) * 1.9], 0.5, [Math.cos(a + 2.4) * 0.2, 1, Math.sin(a + 2.4) * 0.2], 4.6)
  b.hull([...ringPoints(low[0], 6, 1.6), ...ringPoints(low[5], 10), ...ringPoints(low[6], 10), ...ringPoints(high[5], 8), ...ringPoints(high[6], 8), ...ringPoints(small[5], 6), ...ringPoints(small[6], 6)])
}

/** Branching staghorn coral: a trunk that forks twice into antlers with lit tips. */
function staghornCoral(b: SolidBuilder, d: Dice): void {
  const root = rgb(0x8a3a20), mid = rgb(0xff7a30), tip = rgb(0xffe070)
  const grow = (p0: V3, dir: V3, len: number, r0: number, level: number): void => {
    const last = level === 2
    const lift: V3 = [0, len * 0.3, 0]
    const end = add(add(p0, mul(dir, len)), lift)
    const pts = bend(p0, add(add(p0, mul(dir, len * 0.55)), mul(lift, 0.1)), end, 4)
    const rings = pathRings(pts, t => ({
      r: last ? r0 * (1 - 0.62 * t * t) : r0 * (1 - 0.38 * t),
      c: level === 0 ? mixc(root, mid, t) : mixc(mid, tip, last ? t : t * 0.5),
      glow: last ? 0.5 * t * t : 0,
    }))
    b.loft(rings, level === 0 ? 8 : 6)
    if (last) return
    const out = unit(sub(end, pts[3]))
    const f = frameFor(out, [0, 1, 0])
    const kids = level === 0 ? 3 : 2
    const turn = d.f(0, TAU)
    for (let k = 0; k < kids; k++) {
      const a = turn + (k / kids) * TAU + d.f(-0.4, 0.4)
      const spread = d.f(0.55, 0.95)
      const child = unit(add(mul(out, Math.cos(spread)), add(mul(f.u, Math.cos(a) * Math.sin(spread)), mul(f.v, Math.sin(a) * Math.sin(spread)))))
      // Antlers climb: a branch that would droop is turned back up.
      const up: V3 = child[1] < 0.15 ? unit([child[0], 0.15, child[2]]) : child
      grow(sub(end, mul(out, r0 * 0.3)), up, len * d.f(0.62, 0.8), r0 * 0.6, level + 1)
    }
  }
  grow([0, -1.0, 0], unit([d.f(-0.12, 0.12), 1, d.f(-0.12, 0.12)]), 1.9, 0.44, 0)
  const a = d.f(0, TAU)
  grow([Math.cos(a) * 0.5, -1.0, Math.sin(a) * 0.5], unit([Math.cos(a) * 0.5, 1, Math.sin(a) * 0.5]), 1.3, 0.32, 1)
}

/**
 * One trumpet of a tube coral: a fluted wall that flares to a rolled lip, then turns down
 * into a lit throat with a floor. The wall is 30 percent of the radius thick, so the tube
 * is a cup, not a paper cylinder.
 */
function trumpet(b: SolidBuilder, d: Dice, base: V3, top: V3, r0: number, cols: readonly [RGB, RGB, RGB]): Ring[] {
  const [foot, crest, throat] = cols
  const mid = add(lerp3(base, top, 0.5), [d.f(-0.2, 0.2), 0, d.f(-0.2, 0.2)] as V3)
  const pts = bend(base, mid, top, 5)
  const wall = (t: number): number => r0 * (0.9 - 0.25 * Math.sin(t * Math.PI) * (1 - t) + 0.25 * t + 0.85 * t ** 3)
  const outer = pathRings(pts, t => ({ r: wall(t), c: mixc(foot, crest, t * t), glow: 0.3 * t * t }))
  const end = outer[5], axis = unit(cross(end.u, end.v))
  const at = (i: number, lift: number, r: number, c: RGB, glow: number): Ring => ({ o: add(outer[i].o, mul(axis, lift)), u: outer[i].u, v: outer[i].v, r, c, glow })
  const flutes = d.i(3, 4), phase = d.f(0, TAU)
  const rings = [
    ...outer,
    at(5, 0.14 * r0, end.r * 1.1, crest, 0.7),
    at(5, 0.3 * r0, end.r * 0.94, crest, 0.9),
    at(5, 0.06 * r0, end.r * 0.74, mixc(crest, throat, 0.5), 0.5),
    at(4, 0, outer[4].r * 0.7, throat, 0.55),
    at(3, 0, outer[3].r * 0.62, throat, 0.9),
  ]
  b.loft(rings, 16, { radial: (a, i) => (i <= 7 ? 1 + (0.04 + 0.012 * i) * Math.cos(flutes * a + phase) : 1) })
  return rings
}

/** A stand of six trumpets of different heights leaning out of one mound. */
function tubeCoral(b: SolidBuilder, d: Dice): void {
  const cols = [rgb(0x7a2a8a), rgb(0xff5ad0), rgb(0x30105a)] as const
  const mound = blob(b, d, [0, -0.5, 0], 1.7, 1.0, 1.7, [rgb(0x1e3f46), rgb(0x2c6a70)])
  const wrap: V3[] = [...ringPoints(mound[2], 8)]
  const turn = d.f(0, TAU)
  for (let k = 0; k < 6; k++) {
    const a = turn + (k / 6) * TAU + d.f(-0.3, 0.3)
    const off = k === 0 ? 0 : d.f(0.6, 1.15)
    const h = k === 0 ? 4.2 : d.f(1.7, 3.5)
    const lean = k === 0 ? 0.15 : d.f(0.35, 0.85)
    const base: V3 = [Math.cos(a) * off, -1.2, Math.sin(a) * off]
    const top: V3 = [Math.cos(a) * (off + lean), h, Math.sin(a) * (off + lean)]
    const rings = trumpet(b, d, base, top, k === 0 ? 0.46 : d.f(0.3, 0.42), cols)
    wrap.push(...ringPoints(rings[6], 5))
  }
  b.hull(wrap)
}

/**
 * A reef arch to drive through: 12 m clear between the feet and 7 m under the crown at scale
 * one, grown over with plates and trumpets. Its span runs along local X, so the way through
 * is along Z. The physics gets one wrap per stretch of the arch, never one across the gap.
 */
function coralArch(b: SolidBuilder, d: Dice): void {
  const rock = rgb(0x39424c), crust = rgb(0xa0507a), crown = rgb(0xff8a6a)
  const n = 20, halfSpan = 8.2, rise = 8.6
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU), sway = d.f(-0.8, 0.8)
  const pts: V3[] = []
  for (let i = 0; i <= n; i++) {
    const th = (i / n) * Math.PI
    const s = Math.sin(th)
    pts.push([-halfSpan * Math.cos(th), -3 + (rise + 3) * s ** 0.72, sway * Math.sin(th * 2) + 0.5 * Math.sin(th * 3 + p1)])
  }
  const rings = pathRings(pts, (t, i) => {
    const s = Math.sin(t * Math.PI)
    return {
      r: (2.25 - 1.0 * s) * (1 + 0.1 * Math.sin(i * 1.7 + p1)),
      c: s < 0.5 ? mixc(rock, crust, s * 2) : mixc(crust, crown, (s - 0.5) * 2),
      glow: 0.08 * s,
    }
  }, 1, [0, 0, 1])
  b.loft(rings, 12, {
    radial: (a, i) => 1 + 0.16 * Math.cos(3 * a + p2 + i * 0.9) + 0.1 * Math.cos(5 * a - p1 - i * 1.7) + 0.08 * (hashUnit(i, Math.round(a * 4), 11) - 0.5),
  })
  for (let i = 0; i < n; i += 2) b.hull([...ringPoints(rings[i], 6, 1.05), ...ringPoints(rings[i + 1], 6, 1.05), ...ringPoints(rings[i + 2], 6, 1.05)])
  // Growth on the crown and shoulders: tables on the outside of the curve, trumpets on top.
  const cols = [rgb(0x235860), rgb(0x4fdcc4), rgb(0x0e3a4a)] as const
  for (const i of [5, 14]) {
    const g = rings[i], out = unit([g.o[0], g.o[1] + 3, 0])
    const shelf = plate(b, d, add(g.o, mul(out, g.r + 0.6)), d.f(0.55, 0.75), out, 1.6)
    b.hull([...ringPoints(shelf[1], 5), ...ringPoints(shelf[5], 8), ...ringPoints(shelf[6], 8)])
  }
  // One wrap over the crown's trumpets: it sits on top of the arch, clear of the way under it.
  const stand: V3[] = []
  for (const i of [8, 10, 12]) {
    const g = rings[i], side = d.f(-0.5, 0.5)
    const base: V3 = [g.o[0], g.o[1] + g.r * 0.4, g.o[2] + side]
    const pipe = trumpet(b, d, base, add(base, [d.f(-0.4, 0.4), d.f(1.3, 2.0), side * 0.6] as V3), d.f(0.26, 0.36), cols)
    stand.push(...ringPoints(pipe[0], 4), ...ringPoints(pipe[6], 5))
  }
  b.hull(stand)
}

/** Sea fans: three thin lobed blades on short stems, turned to different headings. */
function fanCoral(b: SolidBuilder, d: Dice): void {
  const stem = rgb(0x5a2f6a), web = rgb(0xb04ac0), edge = rgb(0xffa24a)
  const turn = d.f(0, TAU)
  for (let k = 0; k < 3; k++) {
    const a = turn + k * 2.1 + d.f(-0.3, 0.3)
    const h = k === 0 ? 3.7 : d.f(2.0, 3.0), w = h * d.f(0.36, 0.46)
    const off = k === 0 ? 0 : 0.8
    const base: V3 = [Math.cos(a) * off, -1.0, Math.sin(a) * off]
    const bow = d.f(-0.5, 0.5)
    const top: V3 = [base[0] + Math.cos(a) * bow, h, base[2] + Math.sin(a) * bow]
    const pts = bend(base, add(lerp3(base, top, 0.5), [Math.cos(a) * bow * 0.6, 0, Math.sin(a) * bow * 0.6] as V3), top, 8)
    const ribs = d.i(7, 10), phase = d.f(0, TAU)
    // The blade faces along its heading; its width grows from the stem and rounds at the top.
    const rings = pathRings(pts, t => {
      // A fan from the bed up: it opens quickly from a stout foot and rounds over at the top.
      const leaf = 0.14 + 0.86 * Math.sin(t * Math.PI * 0.97) ** 0.55
      return { r: w * leaf, c: t < 0.3 ? mixc(stem, web, t / 0.3) : mixc(web, edge, (t - 0.3) / 0.7), glow: 0.3 * t * t }
    }, 0.13, [-Math.sin(a), 0, Math.cos(a)])
    // Faceted: a blade this thin has no round to smooth.
    b.loft(rings, 14, {
      flat: true,
      radial: (ang, i) => 1 + (i > 1 ? 0.1 * Math.cos(ribs * ang + phase) : 0),
      // Veins: every other facet a shade darker, running from foot to edge.
      paint: (i, k) => (k % 2 ? { c: mixc(rings[i].c, stem, 0.35) } : undefined),
    })
  }
}

/** Brain coral: three grooved domes. */
function brainCoral(b: SolidBuilder, d: Dice): void {
  const cols = [rgb(0x6a8a1a), rgb(0xd8f040)] as const
  const a = d.f(0, TAU)
  const one = blob(b, d, [0, 0.1, 0], 1.9, 1.7, 1.8, cols, { meander: 0.05, glow: 0.05 })
  const two = blob(b, d, [Math.cos(a) * 1.9, -0.2, Math.sin(a) * 1.9], 1.1, 1.1, 1.1, cols, { meander: 0.05, glow: 0.05 })
  blob(b, d, [Math.cos(a + 2.3) * 1.7, -0.3, Math.sin(a + 2.3) * 1.7], 0.85, 0.9, 0.9, cols, { meander: 0.05, glow: 0.05 })
  b.hull([...ringPoints(one[1], 6), ...ringPoints(one[3], 8, 1.04), ...ringPoints(one[5], 6), one[6].o, ...ringPoints(two[3], 6), ...ringPoints(two[5], 4)])
}

const REEF_BUILDERS: readonly ((b: SolidBuilder, d: Dice) => void)[] = [
  rockSpire, boulderCluster, tableCoral, staghornCoral, tubeCoral, coralArch, fanCoral, brainCoral,
]

/** The formation of `kind` for a world's reef `seed`. The same seed always gives the same shape. */
export function buildReefShape(kind: number, seed: number): SolidMesh {
  const k = Math.max(0, Math.min(REEF_KIND_COUNT - 1, kind | 0))
  const b = new SolidBuilder()
  REEF_BUILDERS[k](b, dice(hash2(k, 97, seed >>> 0)))
  return b.build()
}
