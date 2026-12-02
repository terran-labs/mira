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

/** A craggy stratified basalt pinnacle from 2.8 m under the bed to `h`, leaning by `lean` at its tip. */
function pinnacle(b: SolidBuilder, d: Dice, x: number, z: number, h: number, r0: number, lean: V3, cols: readonly [RGB, RGB, RGB]): Ring[] {
  const n = 11
  const flutes = d.i(3, 5), phase = d.f(0, TAU), twist = d.f(-2.1, 2.1), wob = d.f(0, TAU), tipBias = d.f(0, TAU)
  const pts: V3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    pts.push([x + lean[0] * t * t, -2.8 + (h + 2.8) * t, z + lean[2] * t * t])
  }
  const strataAt = (i: number): number => (i >= 9 ? 0.78 : i >= 6 ? 0.89 : i >= 3 ? 0.96 : 1)
  const rings = pathRings(pts, (t, i) => ({
    r: Math.max(0.14, r0 * (0.08 + 0.92 * (1 - t) ** 1.15) * strataAt(i) * (1 + 0.08 * Math.sin(t * 7 + wob))),
    c: t < 0.42 ? mixc(cols[0], cols[1], t / 0.42) : mixc(cols[1], cols[2], (t - 0.42) / 0.58),
  }))
  b.loft(rings, 12, {
    creases: [3, 6, 9],
    radial: (a, i) => 1 + 0.24 * Math.cos(flutes * a + phase + (i / n) * twist) + 0.12 * Math.cos((flutes * 2 + 1) * a - phase) + 0.06 * Math.cos(2 * a + tipBias),
    paint: (i, k) => {
      const a = (k / 12) * TAU
      const crest = Math.max(0, Math.cos(flutes * a + phase + (i / n) * twist))
      const base = rings[i].c
      const shade = i === 3 || i === 6 || i === 9 ? mixc(base, cols[0], 0.35) : mixc(base, cols[2], crest * 0.22)
      return { c: shade }
    },
  })
  return rings
}

/** Clustered stratified basalt spires: a 10 m crag, two leaning spurs and a low rock shoulder. */
function rockSpire(b: SolidBuilder, d: Dice): void {
  const cols = [rgb(0x1b2229), rgb(0x3b4854), rgb(0x6e838c)] as const
  const main = pinnacle(b, d, 0, 0, d.f(9.2, 10.0), 3.1, [d.f(-0.7, 0.7), 0, d.f(-0.7, 0.7)], cols)
  const a1 = d.f(0, TAU), a2 = a1 + d.f(1.8, 2.8), a3 = a1 - d.f(1.7, 2.5)
  const second = pinnacle(b, d, Math.cos(a1) * 2.0, Math.sin(a1) * 2.0, d.f(5.4, 6.8), 1.9, [Math.cos(a1) * 0.9, 0, Math.sin(a1) * 0.9], cols)
  const third = pinnacle(b, d, Math.cos(a2) * 1.85, Math.sin(a2) * 1.85, d.f(3.5, 4.7), 1.55, [Math.cos(a2) * 0.7, 0, Math.sin(a2) * 0.7], cols)
  const fourth = pinnacle(b, d, Math.cos(a3) * 2.25, Math.sin(a3) * 2.25, d.f(2.1, 3.0), 1.4, [Math.cos(a3) * 0.5, 0, Math.sin(a3) * 0.5], cols)
  b.hull([...ringPoints(main[0], 8, 1.08), ...ringPoints(main[3], 8, 1.08), ...ringPoints(main[6], 8, 1.05)])
  b.hull([...ringPoints(main[5], 8, 1.08), ...ringPoints(main[8], 6, 1.08), main[11].o])
  b.hull([...ringPoints(second[1], 6, 1.08), ...ringPoints(second[5], 6, 1.08), ...ringPoints(second[8], 5, 1.05), second[11].o])
  b.hull([...ringPoints(third[1], 6, 1.08), ...ringPoints(third[6], 6, 1.08), third[11].o])
  b.hull([...ringPoints(fourth[1], 6, 1.08), ...ringPoints(fourth[6], 6, 1.08), fourth[11].o])
}

/** A faceted angular rock outcrop or smooth dome: rings from foot to crown. */
function blob(b: SolidBuilder, d: Dice, c: V3, rx: number, ry: number, rz: number, cols: readonly [RGB, RGB], opt: { glow?: number; rock?: boolean } = {}): Ring[] {
  const n = opt.rock ? 8 : 7
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU)
  const profile: LathePoint[] = []
  for (let i = 0; i < n; i++) {
    const th = Math.PI * (0.09 + 0.85 * (i / (n - 1)))
    profile.push({ r: Math.sin(th) * rx, y: -Math.cos(th) * ry, c: mixc(cols[0], cols[1], i / (n - 1)), glow: opt.glow })
  }
  const rings = lathe(profile, c, [0, 0, rz / rx], [1, 0, 0])
  b.loft(rings, opt.rock ? 12 : 9, {
    flat: opt.rock,
    radial: (a, i) => 1 + (opt.rock
      ? 0.19 * Math.cos(3 * a + p1 + i * 0.45) + 0.12 * Math.cos(5 * a - p2 - i * 0.7) + 0.06 * Math.cos(7 * a + p1)
      : 0.13 * Math.cos(3 * a + p1 + i * 0.5) + 0.09 * Math.cos(5 * a - p2 - i * 0.8)),
    paint: opt.rock
      ? (i, k) => {
          const t = i / (n - 1)
          const sheen = 0.12 * Math.cos(k * 2.1 + i * 1.7 + p1)
          return { c: mixc(cols[0], cols[1], Math.max(0, Math.min(1, t + sheen))) }
        }
      : undefined,
  })
  return rings
}

/** A fractured basalt outcrop mound of four bedded stones. */
function boulderCluster(b: SolidBuilder, d: Dice): void {
  const cols = [rgb(0x1b2229), rgb(0x6b7f86)] as const
  const a = d.f(0, TAU)
  const one = blob(b, d, [0, 0.35, 0], 2.7, 2.55, 2.4, cols, { rock: true })
  const two = blob(b, d, [Math.cos(a) * 2.2, -0.1, Math.sin(a) * 2.2], 1.75, 1.7, 1.65, cols, { rock: true })
  const three = blob(b, d, [Math.cos(a + 2.2) * 2.0, -0.1, Math.sin(a + 2.2) * 2.0], 1.55, 1.75, 1.45, cols, { rock: true })
  const four = blob(b, d, [Math.cos(a + 4.1) * 2.35, -0.3, Math.sin(a + 4.1) * 2.35], 1.35, 1.4, 1.3, cols, { rock: true })
  b.hull([...ringPoints(one[1], 8), ...ringPoints(one[4], 10, 1.06), ...ringPoints(one[6], 8), one[7].o])
  b.hull([...ringPoints(two[1], 6), ...ringPoints(two[4], 8, 1.05), two[7].o])
  b.hull([...ringPoints(three[1], 6), ...ringPoints(three[4], 8, 1.05), three[7].o])
  b.hull([...ringPoints(four[1], 6), ...ringPoints(four[4], 6, 1.05), four[7].o])
}

/**
 * One coral table: a flared buttress stem that expands into a scalloped dished plate with a
 * thick rolled rim. The profile ends in the dish, so the top is a recessed face, not an open hole.
 */
function plate(b: SolidBuilder, d: Dice, origin: V3, k: number, axis: V3 = [0, 1, 0], stem = 2.4): Ring[] {
  const stemC = rgb(0x7a3428), shelf = rgb(0xff5e42), rim = rgb(0xffcb74), dish = rgb(0xd93c4e)
  const f = frameFor(axis, [0, 0, 1])
  const profile: LathePoint[] = [
    { r: 0.78 * k, y: -stem * k, c: stemC },
    { r: 0.50 * k, y: -stem * 0.58 * k, c: stemC },
    { r: 0.42 * k, y: -stem * 0.28 * k, c: mixc(stemC, shelf, 0.25) },
    { r: 0.52 * k, y: -0.38 * k, c: mixc(stemC, shelf, 0.55) },
    { r: 1.15 * k, y: -0.14 * k, c: shelf },
    { r: 2.02 * k, y: -0.02 * k, c: shelf },
    { r: 2.28 * k, y: 0.06 * k, c: rim, glow: 0.34 },
    { r: 2.22 * k, y: 0.16 * k, c: rim, glow: 0.52 },
    { r: 1.92 * k, y: 0.15 * k, c: mixc(rim, dish, 0.5), glow: 0.18 },
    { r: 1.0 * k, y: 0.06 * k, c: dish },
    { r: 0.3 * k, y: 0.02 * k, c: dish },
  ]
  const rings = lathe(profile, origin, f.u, f.v)
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU), lobes = d.i(5, 7)
  b.loft(rings, 24, {
    // The lower root stays broad; the plate edge ruffles into organic scalloped coral lobes.
    radial: (a, i) => (i < 3 ? 1 : 1 + 0.08 * Math.cos(lobes * a + p1) + 0.04 * Math.cos(11 * a + p2) + 0.025 * Math.cos(19 * a + p1) + (i === 5 ? 0.03 * Math.cos(24 * a) : 0)),
  })
  return rings
}

/** Tiered table coral: three deeply rooted cascading plates. */
function tableCoral(b: SolidBuilder, d: Dice): void {
  const a = d.f(0, TAU)
  const low = plate(b, d, [0, 1.75, 0], 1, [d.f(-0.07, 0.07), 1, d.f(-0.07, 0.07)], 4.95)
  const high = plate(b, d, [Math.cos(a) * 1.05, 2.85, Math.sin(a) * 1.05], 0.68, [Math.cos(a) * 0.12, 1, Math.sin(a) * 0.12], 8.9)
  const small = plate(b, d, [Math.cos(a + 2.3) * 1.1, 1.05, Math.sin(a + 2.3) * 1.1], 0.54, [Math.cos(a + 2.3) * 0.15, 1, Math.sin(a + 2.3) * 0.15], 7.9)
  for (const p of [low, high, small]) {
    b.hull([...ringPoints(p[1], 6, 1.1), ...ringPoints(p[3], 8), ...ringPoints(p[6], 10), ...ringPoints(p[7], 10)])
  }
}

/** Branching staghorn coral: smooth embedded crotches and blunt bioluminescent polyp tips. */
function staghornCoral(b: SolidBuilder, d: Dice): void {
  const root = rgb(0x7c2d18), mid = rgb(0xff6a2b), tip = rgb(0xffe578)
  const grow = (p0: V3, dir: V3, len: number, r0: number, level: number): void => {
    const last = level === 2
    const lift: V3 = [0, len * 0.28, 0]
    const end = add(add(p0, mul(dir, len)), lift)
    const arc = bend(p0, add(add(p0, mul(dir, len * 0.55)), mul(lift, 0.08)), end, 5)
    const rEnd = last ? r0 * 0.68 : r0 * 0.72
    const out = unit(sub(end, arc[4]))
    const pts = last ? [...arc, add(end, mul(out, rEnd * 0.42))] : arc
    const rings = pathRings(pts, (t, idx) => {
      const tipDome = last && idx === pts.length - 1
      const rad = tipDome ? rEnd * 0.46 : r0 * (1 - (1 - rEnd / r0) * t)
      return {
        r: rad,
        c: level === 0 ? mixc(root, mid, t) : mixc(mid, tip, last ? Math.min(1, t * 1.15) : t * 0.45),
        glow: last ? 0.68 * Math.min(1, t * t * 1.2) : 0.12 * t,
      }
    })
    b.loft(rings, level === 0 ? 10 : 8)
    if (last) return
    const f = frameFor(out, [0, 1, 0])
    const kids = level === 0 ? 3 : 2
    const turn = d.f(0, TAU)
    for (let k = 0; k < kids; k++) {
      const a = turn + (k / kids) * TAU + d.f(-0.35, 0.35)
      const spread = d.f(0.52, 0.88)
      const child = unit(add(mul(out, Math.cos(spread)), add(mul(f.u, Math.cos(a) * Math.sin(spread)), mul(f.v, Math.sin(a) * Math.sin(spread)))))
      // Antlers climb: a branch that would droop is turned back up.
      const up: V3 = child[1] < 0.2 ? unit([child[0], 0.2, child[2]]) : child
      grow(sub(end, mul(out, r0 * 0.68)), up, len * d.f(0.62, 0.78), rEnd * 0.92, level + 1)
    }
  }
  grow([0, -1.6, 0], unit([d.f(-0.1, 0.1), 1, d.f(-0.1, 0.1)]), 1.9, 0.44, 0)
  const a = d.f(0, TAU)
  grow([Math.cos(a) * 0.45, -1.5, Math.sin(a) * 0.45], unit([Math.cos(a) * 0.45, 1, Math.sin(a) * 0.45]), 1.35, 0.32, 1)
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
  const outer = pathRings(pts, t => ({ r: wall(t), c: mixc(foot, crest, t * t), glow: 0.38 * t * t }))
  const end = outer[5], axis = unit(cross(end.u, end.v))
  const at = (i: number, lift: number, r: number, c: RGB, glow: number): Ring => ({ o: add(outer[i].o, mul(axis, lift)), u: outer[i].u, v: outer[i].v, r, c, glow })
  const flutes = d.i(3, 4), phase = d.f(0, TAU)
  const rings = [
    ...outer,
    at(5, 0.14 * r0, end.r * 1.1, crest, 0.8),
    at(5, 0.3 * r0, end.r * 0.94, crest, 0.95),
    at(5, 0.06 * r0, end.r * 0.74, mixc(crest, throat, 0.5), 0.65),
    at(4, 0, outer[4].r * 0.7, throat, 0.75),
    at(3, 0, outer[3].r * 0.62, throat, 0.95),
  ]
  b.loft(rings, 20, { radial: (a, i) => (i <= 7 ? 1 + (0.045 + 0.013 * i) * Math.cos(flutes * a + phase) : 1) })
  return rings
}

/** A stand of six trumpets of different heights leaning out of one deep-bedded mound. */
function tubeCoral(b: SolidBuilder, d: Dice): void {
  const cols = [rgb(0x5c1f74), rgb(0xff6be0), rgb(0x8a3dff)] as const
  const mound = blob(b, d, [0, -0.6, 0], 1.75, 1.25, 1.75, [rgb(0x1b3740), rgb(0x2a666d)])
  b.hull([...ringPoints(mound[1], 8), ...ringPoints(mound[3], 8), mound[6].o])
  const turn = d.f(0, TAU)
  const stand: V3[] = [...ringPoints(mound[2], 8)]
  for (let k = 0; k < 6; k++) {
    const a = turn + (k / 6) * TAU + d.f(-0.3, 0.3)
    const off = k === 0 ? 0 : d.f(0.6, 1.15)
    const h = k === 0 ? 4.2 : d.f(1.8, 3.55)
    const lean = k === 0 ? 0.14 : d.f(0.35, 0.85)
    const base: V3 = [Math.cos(a) * off, -1.8, Math.sin(a) * off]
    const top: V3 = [Math.cos(a) * (off + lean), h, Math.sin(a) * (off + lean)]
    const rings = trumpet(b, d, base, top, k === 0 ? 0.46 : d.f(0.3, 0.42), cols)
    if (k === 0) {
      b.hull([...ringPoints(rings[0], 6), ...ringPoints(rings[3], 6), ...ringPoints(rings[6], 6)])
    } else {
      stand.push(...ringPoints(rings[3], 5), ...ringPoints(rings[6], 5))
    }
  }
  b.hull(stand)
}

/**
 * A reef arch to drive through: 12 m clear between the feet and 7 m under the crown at scale
 * one, grown over with plates and trumpets. Its span runs along local X, so the way through
 * is along Z. The physics gets one wrap per stretch of the arch, never one across the gap.
 */
function coralArch(b: SolidBuilder, d: Dice): void {
  const rock = rgb(0x323b46), crust = rgb(0xb04e7a), crown = rgb(0xff9470)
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
      glow: 0.14 * s,
    }
  }, 1, [0, 0, 1])
  b.loft(rings, 14, {
    radial: (a, i) => 1 + 0.16 * Math.cos(3 * a + p2 + i * 0.9) + 0.1 * Math.cos(5 * a - p1 - i * 1.7) + 0.08 * (hashUnit(i, Math.round(a * 4), 11) - 0.5),
  })
  for (let i = 0; i < n; i += 2) b.hull([...ringPoints(rings[i], 6, 1.05), ...ringPoints(rings[i + 1], 6, 1.05), ...ringPoints(rings[i + 2], 6, 1.05)])
  // Growth on the crown and shoulders: tables on the outside of the curve, trumpets on top.
  const cols = [rgb(0x235860), rgb(0x4fdcc4), rgb(0x1ca898)] as const
  for (const i of [5, 14]) {
    const g = rings[i], out = unit([g.o[0], g.o[1] + 3, 0])
    const shelf = plate(b, d, add(g.o, mul(out, g.r + 0.6)), d.f(0.55, 0.75), out, 1.6)
    b.hull([...ringPoints(shelf[1], 5), ...ringPoints(shelf[6], 8), ...ringPoints(shelf[7], 8)])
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

/** Gorgonian sea fans: 2-3 curved branching lacy lattices rising from a shared buried holdfast. */
function fanCoral(b: SolidBuilder, d: Dice): void {
  const stemC = rgb(0x4e1e68), webC = rgb(0xd938a8), tipC = rgb(0xffab4a)
  b.loft(lathe([
    { r: 0.58, y: -1.7, c: stemC },
    { r: 0.38, y: -0.6, c: stemC },
    { r: 0.28, y: 0.08, c: mixc(stemC, webC, 0.45) },
    { r: 0.14, y: 0.32, c: webC },
  ]), 10)
  const gorgonBranch = (
    p0: V3, mid: V3, top: V3, r0: number, r1: number, fanNormal: V3, seg: number,
    c0: RGB, c1: RGB, g0: number, g1: number,
  ): void => {
    const pts = bend(p0, mid, top, 4)
    const chord = sub(top, p0)
    const ref = unit(cross(chord, fanNormal))
    const rings = pathRings(pts, t => ({
      r: Math.max(0.028, r0 + (r1 - r0) * t),
      c: mixc(c0, c1, t),
      glow: g0 + (g1 - g0) * t,
    }), 0.48, ref)
    b.loft(rings, seg)
  }
  const fans = d.i(2, 3)
  const turn = d.f(0, TAU)
  for (let k = 0; k < fans; k++) {
    const a = turn + k * (TAU / fans) + d.f(-0.32, 0.32)
    const h = k === 0 ? d.f(3.25, 3.55) : d.f(2.25, 2.85)
    const span = h * d.f(0.42, 0.5)
    const bow = d.f(-0.38, 0.38)
    const sway = d.f(-0.22, 0.22)
    const fanNormal: V3 = [Math.cos(a), 0, Math.sin(a)]
    const tan: V3 = [-Math.sin(a), 0, Math.cos(a)]
    const foot: V3 = [fanNormal[0] * 0.12, -0.35, fanNormal[2] * 0.12]
    const crown: V3 = [foot[0] + fanNormal[0] * bow + tan[0] * sway, h, foot[2] + fanNormal[2] * bow + tan[2] * sway]
    const stemMid = add(lerp3(foot, crown, 0.5), add(mul(fanNormal, bow * 0.55), mul(tan, -sway * 0.35)))
    gorgonBranch(foot, stemMid, crown, 0.14, 0.046, fanNormal, 8, stemC, tipC, 0.05, 0.55)

    for (const f of [0.22, 0.42, 0.62, 0.8]) {
      for (const sgn of [-1, 1]) {
        const ff = Math.min(0.86, Math.max(0.16, f + (sgn < 0 ? 0.045 : -0.035)))
        const origin = lerp3(foot, crown, ff)
        const reach = span * (0.28 + 0.72 * Math.sin(ff * Math.PI * 0.94) ** 0.55)
        const rise = h * (0.16 + 0.16 * (1 - ff))
        const ribBase = add(origin, mul(tan, -sgn * 0.05))
        const ribEnd = add(add(origin, mul(tan, sgn * reach)), [fanNormal[0] * bow * 0.22, rise, fanNormal[2] * bow * 0.22] as V3)
        const ribMid = add(lerp3(origin, ribEnd, 0.48), add(mul(tan, sgn * reach * 0.12), [0, -rise * 0.42, 0] as V3))
        const rBase = 0.082 - 0.02 * ff
        const cStart = mixc(stemC, webC, 0.35 + ff * 0.5)
        gorgonBranch(ribBase, ribMid, ribEnd, rBase, 0.034, fanNormal, 6, cStart, tipC, 0.14, 0.62)
        if (ff > 0.34 && ff < 0.74) {
          const split = lerp3(ribBase, ribEnd, 0.5)
          const twigEnd = add(add(split, mul(tan, sgn * reach * 0.34)), [0, rise * 0.88, 0] as V3)
          const twigMid = lerp3(split, twigEnd, 0.5)
          gorgonBranch(sub(split, mul(tan, sgn * 0.04)), twigMid, twigEnd, 0.052, 0.03, fanNormal, 6, webC, tipC, 0.28, 0.68)
        }
      }
    }
  }
}

/** Meandering labyrinth brain coral dome: recessed olive valleys and glowing chartreuse ridges. */
function brainDome(b: SolidBuilder, d: Dice, c: V3, rx: number, ry: number, rz: number): Ring[] {
  const valley = rgb(0x264416), crest = rgb(0xdcf252)
  const n = 14, seg = 28
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU)
  const profile: LathePoint[] = []
  for (let i = 0; i < n; i++) {
    const th = Math.PI * (0.1 + 0.88 * (i / (n - 1)))
    profile.push({ r: Math.sin(th) * rx, y: -Math.cos(th) * ry, c: crest })
  }
  const rings = lathe(profile, c, [0, 0, rz / rx], [1, 0, 0])
  const ridgeAt = (a: number, i: number): number => {
    const t = i / (n - 1)
    const w = Math.sin(7 * a + 2.5 * Math.sin(t * 7.2 + p1) + 1.1 * Math.cos(3 * a - t * 4.5 + p2))
    return Math.min(1, Math.abs(w) ** 0.72)
  }
  const env = (i: number): number => {
    const t = i / (n - 1)
    return Math.min(1, t / 0.18) * Math.min(1, (1 - t) / 0.14)
  }
  b.loft(rings, seg, {
    radial: (a, i) => 1 - 0.11 * env(i) * (1 - ridgeAt(a, i)),
    paint: (i, k) => {
      if (i === n - 1) return { c: crest, glow: 0.18 }
      const rg = ridgeAt((k / seg) * TAU, i)
      const t = i / (n - 1)
      return { c: mixc(valley, crest, rg), glow: 0.24 * rg * (0.25 + 0.75 * t) }
    },
  })
  return rings
}

/** Brain coral: three grooved labyrinth domes. */
function brainCoral(b: SolidBuilder, d: Dice): void {
  const a = d.f(0, TAU)
  const one = brainDome(b, d, [0, 0.05, 0], 1.95, 1.75, 1.85)
  const two = brainDome(b, d, [Math.cos(a) * 1.85, -0.2, Math.sin(a) * 1.85], 1.15, 1.15, 1.1)
  const three = brainDome(b, d, [Math.cos(a + 2.3) * 1.65, -0.28, Math.sin(a + 2.3) * 1.65], 0.95, 0.95, 0.95)
  b.hull([...ringPoints(one[1], 8), ...ringPoints(one[6], 10, 1.03), ...ringPoints(one[10], 8), one[13].o])
  b.hull([...ringPoints(two[2], 6), ...ringPoints(two[7], 8, 1.03), two[13].o])
  b.hull([...ringPoints(three[2], 6), ...ringPoints(three[7], 8, 1.03), three[13].o])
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
