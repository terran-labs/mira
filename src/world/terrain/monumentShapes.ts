/**
 * The landmark's nine designs, one per world (`terrain.look` 0..8), as plain arrays: positions,
 * normals, colours, a surface channel and primitive colliders. No Three.js, DOM or Rapier
 * imports, so a design can be built and checked in a headless test, and MonumentSystem.ts only
 * wraps the result.
 *
 * Nothing here is a stored mesh. Each design is a function of the placement's seed, which is
 * derived from the world's: proportions, angles, counts and inlay rhythm all come off the
 * seed's dice, and the colliders are laid along the same frames the surface is swept on.
 *
 * Everything is a sweep: a profile polygon carried along a row of frames. Normals are crisp
 * across the profile's edges (bevels, flutes, steps) and optionally smooth along the sweep
 * (a ring's curve). Winding is settled once per sweep against the frame centres, so a sweep
 * cannot come out inside-out whichever way its frames happen to be handed.
 *
 * Local units are metres before `placement.scale`; +Y is up and 0 is the placement's ground
 * height. Every mass runs 7 m below that, and the paving round it is draped over the real
 * ground, so nothing floats or is buried on a slope and the ground stays the only floor.
 */
import type { MonumentPlacement } from './monumentLayout'
import { drain, type SliceStep } from '../../core/sliced'
import { rng } from './noise'
import { paletteFor } from './palettes'

/** In `terrain.look` order: the design at index k belongs to world look k. */
export const MONUMENT_VARIANT_NAMES = ['Cleft', 'Gnomon', 'Oculus', 'Tidal Arch', 'Spire', 'Shard Crown', 'Keystone Span', 'Astrolabe', 'Dolmen Sanctum', 'Twin Pylons'] as const
export const MONUMENT_VARIANT_COUNT = MONUMENT_VARIANT_NAMES.length

export type V3 = readonly [number, number, number]
export type RGB = readonly [number, number, number]
export type Profile = readonly (readonly [number, number])[]

/** A profile point (a, b) lands at `o + u * a + v * b`; u and v carry any scale or mitre. */
export interface Frame { o: V3; u: V3; v: V3 }
/**
 * Colour (linear), glow 0..1 (accent emissive inlay), gloss 0..1 (polished obsidian) and
 * course 0..1 (hairline masonry joints) or GLACIAL_ICE (frozen layers instead of masonry).
 */
export interface Paint { c: RGB; glow?: number; gloss?: number; course?: number }
export const GLACIAL_ICE = 2
/**
 * Paint for profile edge `edge` at `t` (0 at the first frame, 1 at the last) on segment `seg`
 * of the sweep. A paint that reads only `seg` is crisp along the sweep; one that reads `t`
 * blends. A cap asks with edge -1 and seg -1.
 */
export type PaintFn = (edge: number, t: number, seg: number) => Paint

export interface SweepOptions {
  smoothAlong?: boolean
  smoothAround?: boolean
  capStart?: boolean
  capEnd?: boolean
  /** A varying section with the same edge order and vertex count as the base profile. */
  sectionAt?: (frame: number) => Profile
  /** Section triangles for caps that cannot use a fan around the frame origin. */
  capTriangles?: readonly (readonly [number, number, number])[]
}

/**
 * A collider in local metres. `cyl` reads h as [radius, half height, unused]. `hull` is the
 * convex hull of `points` (x, y, z triples), `mesh` the draped paving triangle mesh wound to
 * face up, and `trimesh` a closed welded stone triangle mesh, all in the shape's own frame
 * with p at its origin.
 */
export interface MonumentCollider {
  kind: 'box' | 'cyl' | 'hull' | 'mesh' | 'trimesh'
  p: V3
  h: V3
  /** Local rotation (x, y, z, w); identity when absent. */
  q?: readonly [number, number, number, number]
  points?: Float32Array
  indices?: Uint32Array
  /** Optional surface friction override (defaults to 0.8 stone in MonumentSystem; low values keep glancing rails slick). */
  friction?: number
  rampDeck?: boolean
}

/** Drawn geometry as indexed flat arrays: three floats a vertex, positions in placement metres. */
export interface ShapeMesh {
  position: Float32Array
  normal: Float32Array
  color: Float32Array
  /** Three floats a vertex: glow, gloss, course. */
  surf: Float32Array
  /** Triangle vertex indices (three per triangle). */
  index: Uint32Array
}

export interface MonumentShape {
  /** Astrolabe rings at rest in the horizontal plane through the aperture centre. */
  gimbals?: (ShapeMesh & { tilt: number; phase: number })[]
  position: Float32Array
  normal: Float32Array
  color: Float32Array
  /** Three floats a vertex: glow, gloss, course. */
  surf: Float32Array
  /** Triangle vertex indices (three per triangle). */
  index: Uint32Array
  colliders: MonumentCollider[]
  /**
   * Colliders fitted to drawn surfaces rather than primitives: a triangle mesh for each draped
   * paving and a convex hull for each plinth or collar segment. Build them with
   * `monumentColliderDesc` (MonumentSystem.ts).
   */
  fitted: MonumentCollider[]
  /** Top of the design above the placement's ground, metres, scale applied. */
  height: number
  /** The design's ring opening, scale applied; absent when it has none. */
  aperture?: MonumentAperture
  /**
   * The paving draped over the ground, kept apart from the stone so it can be drawn bent with
   * the planet like the ground it lies on (MonumentSystem.ts). Absent when nothing is paved.
   */
  paving?: ShapeMesh
}

/**
 * The open disc inside a ring that stands on edge, in the design's own frame: its centre, two
 * unit vectors spanning its plane (`u` level, `v` up the ring) and the radius of clear opening.
 * A design that has one wears its glow inside it; one that has none wears a rising column
 * (docs/ART-STYLE.md, section 7: a glow belongs to the geometry of its host).
 */
export interface MonumentAperture { c: V3; u: V3; v: V3; r: number }

/** Ground height at a local point (unscaled metres), relative to the placement's ground. */
export type GroundFn = (lx: number, lz: number) => number

/** How far the paving's top stands above the ground under it, local metres. */
export const PAVING_LIFT = 0.16
/** Width of the bevel that takes the paving's edge from its top down to the ground. */
export const PAVING_BEVEL = 0.55
/** How far past the paving's radius its buried rim reaches, local metres. */
export const PAVING_RIM = 0.7
/** How deep the rim's outer edge is buried, local metres. */
const PAVING_BURY = 0.3

/**
 * The paving's top above the ground at distance r from its centre, for paving of radius R:
 * level out to R, a bevel down to the ground over PAVING_BEVEL (about 16 degrees, so a wheel
 * or a hovercraft's skirt rolls up it), then the rim dipping under the soil. The paving is
 * drawn to this profile and its collider is the drawn triangles, so wheels rest on it.
 */
export function pavingLevel(r: number, R: number): number {
  if (r <= R) return PAVING_LIFT
  const b = R + PAVING_BEVEL
  if (r < b) return PAVING_LIFT * (1 - (r - R) / PAVING_BEVEL)
  if (r < R + PAVING_RIM) return -PAVING_BURY * (r - b) / (PAVING_RIM - PAVING_BEVEL)
  return -PAVING_BURY
}

export const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
export const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k]
export const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const unit = (a: V3): V3 => {
  const l = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
  if (l > 1e-9) { const inv = 1 / l; return [a[0] * inv, a[1] * inv, a[2] * inv] }
  return [0, 1, 0]
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
export const rgb = (hex: number): RGB => [toLinear(((hex >> 16) & 255) / 255), toLinear(((hex >> 8) & 255) / 255), toLinear((hex & 255) / 255)]
export const mixc = (a: RGB, b: RGB, t: number): RGB => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]

/** Rotation taking the local axes onto a right-handed orthonormal basis (x, y, z). */
function basisQuat(x: V3, y: V3, z: V3): [number, number, number, number] {
  const m00 = x[0], m01 = y[0], m02 = z[0]
  const m10 = x[1], m11 = y[1], m12 = z[1]
  const m20 = x[2], m21 = y[2], m22 = z[2]
  const tr = m00 + m11 + m22
  if (tr > 0) {
    const s = 0.5 / Math.sqrt(tr + 1)
    return [(m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s]
  }
  if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22)
    return [0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]
  }
  if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22)
    return [(m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s]
  }
  const s = 2 * Math.sqrt(1 + m22 - m00 - m11)
  return [(m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s]
}

export class ShapeBuilder {
  readonly pos: number[] = []
  readonly nor: number[] = []
  readonly col: number[] = []
  readonly surf: number[] = []
  readonly idx: number[] = []
  readonly colliders: MonumentCollider[] = []
  readonly fitted: MonumentCollider[] = []
  /** The draped paving, drawn apart from the stone (MonumentShape.paving). */
  readonly paving = { pos: [] as number[], nor: [] as number[], col: [] as number[], surf: [] as number[], idx: [] as number[] }
  top = 0
  /** Set by a design that is a ring to drive through. */
  aperture: MonumentAperture | null = null
  gimbals?: { ring: ShapeBuilder; tilt: number; phase: number }[]
  private paved = false

  private vert(p: V3, n: V3, paint: Paint): number {
    const out = this.paved ? this.paving : this
    const v = out.pos.length / 3
    out.pos.push(p[0], p[1], p[2])
    out.nor.push(n[0], n[1], n[2])
    out.col.push(paint.c[0], paint.c[1], paint.c[2])
    out.surf.push(paint.glow ?? 0, paint.gloss ?? 0, paint.course ?? 0)
    if (p[1] > this.top) this.top = p[1]
    return v
  }

  private tri(a: number, b: number, c: number): void {
    const out = this.paved ? this.paving : this
    out.idx.push(a, b, c)
  }

  /** The drawn shape and its paving at a placement's scale. */
  meshes(scale: number): { stone: ShapeMesh; paving?: ShapeMesh } {
    const pack = (a: { pos: number[]; nor: number[]; col: number[]; surf: number[]; idx: number[] }): ShapeMesh => {
      const position = new Float32Array(a.pos.length)
      for (let i = 0; i < position.length; i++) position[i] = a.pos[i] * scale
      return {
        position, normal: new Float32Array(a.nor), color: new Float32Array(a.col),
        surf: new Float32Array(a.surf), index: new Uint32Array(a.idx),
      }
    }
    return { stone: pack(this), ...(this.paving.pos.length ? { paving: pack(this.paving) } : {}) }
  }

  /** One flat triangle whose normal is turned to face `facing`. */
  private flatTri(a: V3, b: V3, c: V3, facing: V3, paint: Paint): void {
    const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2]
    const acx = c[0] - a[0], acy = c[1] - a[1], acz = c[2] - a[2]
    const rx = aby * acz - abz * acy, ry = abz * acx - abx * acz, rz = abx * acy - aby * acx
    const lenSq = rx * rx + ry * ry + rz * rz
    if (lenSq < 1e-20) return
    const inv = 1 / Math.sqrt(lenSq)
    let nx = rx * inv, ny = ry * inv, nz = rz * inv
    if (nx * facing[0] + ny * facing[1] + nz * facing[2] < 0) {
      nx = -nx; ny = -ny; nz = -nz
      const s = b; b = c; c = s
    }
    const n: V3 = [nx, ny, nz]
    this.tri(this.vert(a, n, paint), this.vert(b, n, paint), this.vert(c, n, paint))
  }

  /** True when the triangle (pa, pb, pc) has non-degenerate area. */
  private nonDegenerate(pa: V3, pb: V3, pc: V3): boolean {
    const abx = pb[0] - pa[0], aby = pb[1] - pa[1], abz = pb[2] - pa[2]
    const acx = pc[0] - pa[0], acy = pc[1] - pa[1], acz = pc[2] - pa[2]
    const ax = aby * acz - abz * acy, ay = abz * acx - abx * acz, az = abx * acy - aby * acx
    return ax * ax + ay * ay + az * az >= 1e-20
  }

  /** Emit one triangle if its area is non-degenerate, without intermediate vector allocations. */
  private emitTri(pa: V3, na: V3, paintA: Paint, pb: V3, nb: V3, paintB: Paint, pc: V3, nc: V3, paintC: Paint): void {
    if (!this.nonDegenerate(pa, pb, pc)) return
    this.tri(this.vert(pa, na, paintA), this.vert(pb, nb, paintB), this.vert(pc, nc, paintC))
  }

  /**
   * Carry `profile` along `frames`. The profile must be star-shaped about its origin (every
   * point visible from (0, 0)), which is what lets one vote settle the winding of the sweep.
   */
  sweep(frames: readonly Frame[], profile: Profile, paint: PaintFn, o: SweepOptions = {}): this {
    const F = frames.length, P = profile.length, segs = F - 1
    const pts: V3[][] = new Array(F)
    for (let fIdx = 0; fIdx < F; fIdx++) {
      const f = frames[fIdx]
      const section = o.sectionAt?.(fIdx) ?? profile
      const ox = f.o[0], oy = f.o[1], oz = f.o[2]
      const ux = f.u[0], uy = f.u[1], uz = f.u[2]
      const vx = f.v[0], vy = f.v[1], vz = f.v[2]
      const row: V3[] = new Array(P)
      for (let pIdx = 0; pIdx < P; pIdx++) {
        const a = section[pIdx][0], b = section[pIdx][1]
        row[pIdx] = [ox + ux * a + vx * b, oy + uy * a + vy * b, oz + uz * a + vz * b]
      }
      pts[fIdx] = row
    }
    const N: V3[][] = new Array(segs)
    let vote = 0
    for (let s = 0; s < segs; s++) {
      const fo0 = frames[s].o, fo1 = frames[s + 1].o
      const refX = (fo0[0] + fo1[0]) * 0.5, refY = (fo0[1] + fo1[1]) * 0.5, refZ = (fo0[2] + fo1[2]) * 0.5
      const ptsS = pts[s], ptsS1 = pts[s + 1]
      const row: V3[] = new Array(P)
      for (let e = 0; e < P; e++) {
        const e1 = e + 1 === P ? 0 : e + 1
        const a = ptsS[e], b = ptsS[e1], c = ptsS1[e1], d = ptsS1[e]
        const cax = c[0] - a[0], cay = c[1] - a[1], caz = c[2] - a[2]
        const dbx = d[0] - b[0], dby = d[1] - b[1], dbz = d[2] - b[2]
        const rx = cay * dbz - caz * dby, ry = caz * dbx - cax * dbz, rz = cax * dby - cay * dbx
        const cx = (a[0] + b[0] + c[0] + d[0]) * 0.25 - refX
        const cy = (a[1] + b[1] + c[1] + d[1]) * 0.25 - refY
        const cz = (a[2] + b[2] + c[2] + d[2]) * 0.25 - refZ
        vote += rx * cx + ry * cy + rz * cz
        const lenSq = rx * rx + ry * ry + rz * rz
        if (lenSq < 1e-20) {
          row[e] = [0, 0, 0]
        } else {
          const inv = 1 / Math.sqrt(lenSq)
          row[e] = [rx * inv, ry * inv, rz * inv]
        }
      }
      N[s] = row
    }
    const flip = vote < 0
    if (flip) {
      for (let s = 0; s < segs; s++) {
        const row = N[s]
        for (let e = 0; e < P; e++) {
          const v = row[e]
          row[e] = [-v[0], -v[1], -v[2]]
        }
      }
    }

    const smoothAlong = !!o.smoothAlong
    const smoothAround = !!o.smoothAround
    const normalAt = (f: number, p: number, s: number, e: number): V3 => {
      if (!smoothAlong && !smoothAround) return N[s][e]
      const s0 = smoothAlong ? (f > 0 ? f - 1 : 0) : s
      const s1 = smoothAlong ? (f < segs - 1 ? f : segs - 1) : s
      const e0 = smoothAround ? (p === 0 ? P - 1 : p - 1) : e
      const e1 = smoothAround ? p : e
      let nx = 0, ny = 0, nz = 0
      const ns0 = N[s0]
      let v = ns0[e0]; nx += v[0]; ny += v[1]; nz += v[2]
      if (e1 !== e0) { v = ns0[e1]; nx += v[0]; ny += v[1]; nz += v[2] }
      if (s1 !== s0) {
        const ns1 = N[s1]
        v = ns1[e0]; nx += v[0]; ny += v[1]; nz += v[2]
        if (e1 !== e0) { v = ns1[e1]; nx += v[0]; ny += v[1]; nz += v[2] }
      }
      const lenSq = nx * nx + ny * ny + nz * nz
      if (lenSq < 1e-18) return N[s][e]
      const inv = 1 / Math.sqrt(lenSq)
      return [nx * inv, ny * inv, nz * inv]
    }
    const samePaint = (a: Paint | null, b: Paint): boolean =>
      a !== null
      && a.c[0] === b.c[0] && a.c[1] === b.c[1] && a.c[2] === b.c[2]
      && (a.glow ?? 0) === (b.glow ?? 0)
      && (a.gloss ?? 0) === (b.gloss ?? 0)
      && (a.course ?? 0) === (b.course ?? 0)
    const invSegs = 1 / segs
    // Share quad vertices across both triangles (and across adjacent segments when smoothAlong
    // preserves identical normals and paint), cutting sweep vertex count 1.5x-4x with exact parity.
    const prevTopL = smoothAlong ? new Int32Array(P).fill(-1) : null
    const prevTopR = smoothAlong ? new Int32Array(P).fill(-1) : null
    const prevTopPaint: (Paint | null)[] | null = smoothAlong ? new Array(P).fill(null) : null
    const curTopL = smoothAlong ? new Int32Array(P) : null
    const curTopR = smoothAlong ? new Int32Array(P) : null
    const curTopPaint: (Paint | null)[] | null = smoothAlong ? new Array(P) : null
    for (let s = 0; s < segs; s++) {
      const t0 = s * invSegs, t1 = (s + 1) * invSegs
      const ptsS = pts[s], ptsS1 = pts[s + 1], nRow = N[s]
      if (curTopL) { curTopL.fill(-1); curTopR!.fill(-1); curTopPaint!.fill(null) }
      for (let e = 0; e < P; e++) {
        const face = nRow[e]
        if (face[0] === 0 && face[1] === 0 && face[2] === 0) continue
        const e1 = e + 1 === P ? 0 : e + 1
        const p0 = paint(e, t0, s), p1 = paint(e, t1, s)
        const pA = ptsS[e], pB = ptsS[e1], pC = ptsS1[e1], pD = ptsS1[e]
        const nA = normalAt(s, e, s, e), nB = normalAt(s, e1, s, e)
        const nC = normalAt(s + 1, e1, s, e), nD = normalAt(s + 1, e, s, e)
        const ok1 = flip ? this.nonDegenerate(pA, pC, pB) : this.nonDegenerate(pA, pB, pC)
        const ok2 = flip ? this.nonDegenerate(pA, pD, pC) : this.nonDegenerate(pA, pC, pD)
        if (!ok1 && !ok2) continue
        const reuseBot = prevTopL !== null && prevTopL[e] >= 0 && prevTopR![e] >= 0 && samePaint(prevTopPaint![e], p0)
        const vA = reuseBot ? prevTopL![e] : this.vert(pA, nA, p0)
        const vB = ok1 ? (reuseBot ? prevTopR![e] : this.vert(pB, nB, p0)) : -1
        const vC = this.vert(pC, nC, p1)
        const vD = ok2 ? this.vert(pD, nD, p1) : -1
        if (ok1) {
          if (flip) this.tri(vA, vC, vB)
          else this.tri(vA, vB, vC)
        }
        if (ok2) {
          if (flip) this.tri(vA, vD, vC)
          else this.tri(vA, vC, vD)
        }
        if (curTopL && vD >= 0) {
          curTopL[e] = vD
          curTopR![e] = vC
          curTopPaint![e] = p1
        }
      }
      if (prevTopL) {
        prevTopL.set(curTopL!)
        prevTopR!.set(curTopR!)
        for (let e = 0; e < P; e++) prevTopPaint![e] = curTopPaint![e]
      }
    }
    const cap = (f: number, away: number, t: number): void => {
      const facing = sub(frames[f].o, frames[away].o)
      const capPaint = paint(-1, t, -1)
      const row = pts[f]
      if (o.capTriangles) {
        for (const [a, b, c] of o.capTriangles) this.flatTri(row[a], row[b], row[c], facing, capPaint)
        return
      }
      for (let e = 0; e < P; e++) this.flatTri(frames[f].o, row[e], row[e + 1 === P ? 0 : e + 1], facing, capPaint)
    }
    if (o.capStart) cap(0, 1, 0)
    if (o.capEnd) cap(F - 1, F - 2, 1)
    return this
  }

  /**
   * Paving draped over the real ground: rings of stone PAVING_LIFT above it out to radius R,
   * one hairline circle of inlay at `circle`, a ring of 24 hairline hour marks outside that,
   * a bevel down to the ground and a rim that dips under the soil (`pavingLevel`). It is
   * drawn into `paving`, apart from the stone, and its collider is a triangle mesh of the very
   * vertices it is drawn with, so its top is where the wheels rest (#484). A mesh, not a
   * heightfield: the hovercraft reads every heightfield as the terrain under `heightAt`.
   */
  drape(R: number, circle: number, ground: GroundFn, stone: RGB, rim: RGB, inlay: RGB): this {
    const hair = 0.14
    const marks0 = circle + 0.6, marks1 = circle + 1.35
    // 192 columns round, with two extra edges at each hour so its mark is `hair` wide.
    const angles: number[] = []
    const marked: boolean[] = []
    const halfMark = hair / 2 / ((marks0 + marks1) / 2)
    for (let k = 0; k < 192; k++) {
      const a = (k / 192) * Math.PI * 2
      if (k % 8 === 0) {
        angles.push(a - halfMark, a + halfMark)
        marked.push(true, false)
      } else {
        angles.push(a)
        marked.push(false)
      }
    }
    const segs = angles.length
    const cosA = new Float64Array(segs)
    const sinA = new Float64Array(segs)
    for (let k = 0; k < segs; k++) { cosA[k] = Math.cos(angles[k]); sinA[k] = Math.sin(angles[k]) }
    // Every corner of pavingLevel is a ring, so the drawn top is exactly that profile.
    const special = [circle, circle + hair, marks0, marks1, R - 0.55, R, R + PAVING_BEVEL, R + PAVING_RIM]
    const radii = [...special]
    for (let r = 1; r < R - 0.55; r += 1) if (special.every(x => Math.abs(x - r) > 0.3)) radii.push(r)
    radii.sort((x, y) => x - y)
    const point = (r: number, k: number): [V3, V3] => {
      const x = cosA[k] * r, z = sinA[k] * r
      const y = ground(x, z) + pavingLevel(r, R)
      const dx = ground(x - 0.4, z) - ground(x + 0.4, z)
      const dz = ground(x, z - 0.4) - ground(x, z + 0.4)
      const inv = 1 / Math.sqrt(dx * dx + 0.64 + dz * dz)
      return [[x, y, z], [dx * inv, 0.8 * inv, dz * inv]]
    }
    const centreP: V3 = [0, ground(0, 0) + PAVING_LIFT, 0]
    const centreN: V3 = [0, 1, 0]
    const inlayCirclePaint: Paint = { c: inlay, glow: 0.8, gloss: 0.3 }
    const inlayMarkPaint: Paint = { c: inlay, glow: 0.55, gloss: 0.3 }
    const rimPaint: Paint = { c: rim, gloss: 0.05 }
    const stoneEvenPaint: Paint = { c: stone, gloss: 0.08 }
    const stoneOddPaint: Paint = { c: mixc(stone, rim, 0.14), gloss: 0.08 }
    let inner: [V3, V3][] = []
    let from = 0
    const rings: [V3, V3][][] = []
    this.paved = true
    let prevOuterBase = -1
    let prevRingPaint: Paint | null = null
    for (let i = 0; i < radii.length; i++) {
      const r = radii[i], mid = (from + r) * 0.5
      const outer: [V3, V3][] = new Array(segs)
      for (let k = 0; k < segs; k++) outer[k] = point(r, k)
      rings.push(outer)
      const isCircle = mid > circle && mid < circle + hair
      const isMarksBand = !isCircle && mid > marks0 && mid < marks1
      const isRim = !isCircle && !isMarksBand && mid > R - 0.55
      const ringDefaultPaint = isCircle ? inlayCirclePaint : isRim ? rimPaint : (i % 2 === 0 ? stoneEvenPaint : stoneOddPaint)
      if (i === 0) {
        const cIdx = this.vert(centreP, centreN, ringDefaultPaint)
        const oBase = this.paving.pos.length / 3
        for (let k = 0; k < segs; k++) this.vert(outer[k][0], outer[k][1], ringDefaultPaint)
        for (let k = 0; k < segs; k++) {
          const k1 = k + 1 === segs ? 0 : k + 1
          this.tri(cIdx, oBase + k1, oBase + k)
        }
        prevOuterBase = oBase
        prevRingPaint = ringDefaultPaint
      } else {
        const reuseInner = !isMarksBand && prevOuterBase >= 0 && prevRingPaint === ringDefaultPaint
        const iBase = reuseInner ? prevOuterBase : this.paving.pos.length / 3
        if (!reuseInner) {
          for (let k = 0; k < segs; k++) this.vert(inner[k][0], inner[k][1], ringDefaultPaint)
        }
        const oBase = this.paving.pos.length / 3
        for (let k = 0; k < segs; k++) this.vert(outer[k][0], outer[k][1], ringDefaultPaint)
        for (let k = 0; k < segs; k++) {
          const k1 = k + 1 === segs ? 0 : k + 1
          if (isMarksBand && marked[k]) {
            const ik = inner[k], ik1 = inner[k1], ok = outer[k], ok1 = outer[k1]
            const v0 = this.vert(ik[0], ik[1], inlayMarkPaint)
            const v1 = this.vert(ik1[0], ik1[1], inlayMarkPaint)
            const v2 = this.vert(ok1[0], ok1[1], inlayMarkPaint)
            const v3 = this.vert(ok[0], ok[1], inlayMarkPaint)
            this.tri(v0, v2, v3)
            this.tri(v0, v1, v2)
          } else {
            this.tri(iBase + k, oBase + k1, oBase + k)
            this.tri(iBase + k, iBase + k1, oBase + k1)
          }
        }
        prevOuterBase = isMarksBand ? -1 : oBase
        prevRingPaint = isMarksBand ? null : ringDefaultPaint
      }
      inner = outer
      from = r
    }
    this.paved = false
    // The collider: the same rings and columns, triangulated as they are drawn.
    const points = new Float32Array((1 + rings.length * segs) * 3)
    points.set(centreP, 0)
    for (let i = 0; i < rings.length; i++) for (let k = 0; k < segs; k++) points.set(rings[i][k][0], (1 + i * segs + k) * 3)
    const indices = new Uint32Array((segs + (rings.length - 1) * segs * 2) * 3)
    let t = 0
    const at = (i: number, k: number) => 1 + i * segs + (k === segs ? 0 : k)
    for (let k = 0; k < segs; k++) { indices[t++] = 0; indices[t++] = at(0, k + 1); indices[t++] = at(0, k) }
    for (let i = 1; i < rings.length; i++) {
      for (let k = 0; k < segs; k++) {
        indices[t++] = at(i - 1, k); indices[t++] = at(i, k + 1); indices[t++] = at(i, k)
        indices[t++] = at(i - 1, k); indices[t++] = at(i - 1, k + 1); indices[t++] = at(i, k + 1)
      }
    }
    this.fitted.push({ kind: 'mesh', p: [0, 0, 0], h: [1, 1, 1], points, indices })
    return this
  }

  box(p: V3, h: V3, axes?: readonly [V3, V3, V3]): this {
    this.colliders.push({ kind: 'box', p, h, q: axes ? basisQuat(axes[0], axes[1], axes[2]) : undefined })
    return this
  }

  /**
   * Colliders for a swept bar, from the frames it was swept on: one box a segment, lying along
   * the chord, turned with the section and sized by the frames' own scale. `ha` and `hb` are the
   * profile's half sizes. Segments wholly below `minY` are left out.
   */
  beams(frames: readonly Frame[], ha: number, hb: number, minY = -1.5): this {
    for (let i = 0; i < frames.length - 1; i++) {
      const A = frames[i], B = frames[i + 1]
      if (A.o[1] < minY && B.o[1] < minY) continue
      const chord = sub(B.o, A.o), length = Math.sqrt(chord[0] * chord[0] + chord[1] * chord[1] + chord[2] * chord[2])
      if (length < 1e-6) continue
      const y: V3 = [chord[0] / length, chord[1] / length, chord[2] / length]
      const um = mul(add(A.u, B.u), 0.5), vm = mul(add(A.v, B.v), 0.5)
      // The section's own axis, with any mitre or shear along the chord taken out.
      const across = sub(um, mul(y, dot(um, y)))
      const wide = Math.sqrt(across[0] * across[0] + across[1] * across[1] + across[2] * across[2])
      if (wide < 1e-6) continue
      const x: V3 = [across[0] / wide, across[1] / wide, across[2] / wide], z = cross(x, y)
      this.box(mul(add(A.o, B.o), 0.5), [Math.max(0.05, ha * wide), length / 2 + 0.04, Math.max(0.05, hb * Math.abs(dot(vm, z)))], [x, y, z])
    }
    return this
  }

  /**
   * Solid colliders for a sweep of a convex profile: one convex hull for every `span`
   * segments, of the very points the surface is swept through, so a plinth, pier or arch is
   * solid exactly where it is drawn. Over a curve a span of several segments fills the inside
   * of the bend by the chord's sag. Spans wholly below `minY` are left out.
   */
  hulls(frames: readonly Frame[], profile: Profile, minY = -1.5, span = 1): this {
    for (let i = 0; i < frames.length - 1; i += span) {
      const group = frames.slice(i, Math.min(frames.length, i + span + 1))
      if (group.every(f => f.o[1] < minY)) continue
      const points = new Float32Array(profile.length * 3 * group.length)
      let j = 0
      for (const f of group) {
        for (const [a, b] of profile) {
          points[j++] = f.o[0] + f.u[0] * a + f.v[0] * b
          points[j++] = f.o[1] + f.u[1] * a + f.v[1] * b
          points[j++] = f.o[2] + f.u[2] * a + f.v[2] * b
        }
      }
      this.fitted.push({ kind: 'hull', p: [0, 0, 0], h: [1, 1, 1], points })
    }
    return this
  }

  /**
   * One welded triangle-mesh collider covering every stone triangle emitted into `idx` since
   * `fromIdx`, for non-convex fluted sweeps or dense repeating crowns where individual hulls
   * would bridge concave valleys or multiply collider counts (#491).
   */
  solidMesh(fromIdx: number, surface?: Pick<MonumentCollider, 'friction' | 'rampDeck'>): this {
    const end = this.idx.length
    const count = end - fromIdx
    if (count < 3) return this
    // Open-addressed numeric hash table over exact quantized integer triples (Math.round(v * 1e4)):
    // bit-for-bit identical to the previous string-keyed Map without per-vertex string allocations.
    let cap = 16
    while (cap < count * 2) cap <<= 1
    const mask = cap - 1
    const slots = new Int32Array(cap).fill(-1)
    const qxArr = new Int32Array(count)
    const qyArr = new Int32Array(count)
    const qzArr = new Int32Array(count)
    const verts = new Float32Array(count * 3)
    const triIdx = new Uint32Array(count)
    const pos = this.pos
    const srcIdx = this.idx
    let unique = 0
    for (let k = fromIdx; k < end; k++) {
      const i = srcIdx[k] * 3
      const x = pos[i], y = pos[i + 1], z = pos[i + 2]
      const qx = Math.round(x * 1e4) | 0
      const qy = Math.round(y * 1e4) | 0
      const qz = Math.round(z * 1e4) | 0
      let h = (Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & mask
      let idx = -1
      while (true) {
        const s = slots[h]
        if (s === -1) {
          idx = unique++
          slots[h] = idx
          qxArr[idx] = qx
          qyArr[idx] = qy
          qzArr[idx] = qz
          const o = idx * 3
          verts[o] = x
          verts[o + 1] = y
          verts[o + 2] = z
          break
        }
        if (qxArr[s] === qx && qyArr[s] === qy && qzArr[s] === qz) {
          idx = s
          break
        }
        h = (h + 1) & mask
      }
      triIdx[k - fromIdx] = idx
    }
    this.fitted.push({
      kind: 'trimesh',
      p: [0, 0, 0],
      h: [1, 1, 1],
      points: verts.slice(0, unique * 3),
      indices: triIdx,
      ...surface,
    })
    return this
  }

  /** An upright cylinder from y0 to y1. */
  cyl(x: number, z: number, y0: number, y1: number, radius: number): this {
    this.colliders.push({ kind: 'cyl', p: [x, (y0 + y1) / 2, z], h: [radius, (y1 - y0) / 2, 0] })
    return this
  }
}

/** A horizontal frame at height y, scaled and turned about the vertical. */
export function level(x: number, y: number, z: number, sx: number, sz: number, turn = 0): Frame {
  const c = Math.cos(turn), s = Math.sin(turn)
  return { o: [x, y, z], u: [c * sx, 0, s * sx], v: [-s * sz, 0, c * sz] }
}

/** A regular polygon; with `inner` below 1 every other point is pulled in, cutting V flutes. */
export function polygon(points: number, inner = 1): Profile {
  const out: [number, number][] = []
  for (let k = 0; k < points; k++) {
    const a = (k / points) * Math.PI * 2, r = inner < 1 && k % 2 === 1 ? inner : 1
    out.push([Math.cos(a) * r, Math.sin(a) * r])
  }
  return out
}

export const SQUARE: Profile = [[-1, -1], [1, -1], [1, 1], [-1, 1]]

/**
 * A chamfered bar section, `ha` by `hb` half sizes, with a strip `g` wide down the middle of
 * each `a` face for an inlay. Edges: 0 the -b face, 2..4 the +a face (3 its inlay), 6 the +b
 * face, 8..10 the -a face (9 its inlay); the odd ones between are chamfers (7 and 11 flank the
 * -a face). Turning it half way round maps it onto itself, which the Oculus's twist relies on.
 */
export function bar(ha: number, hb: number, c: number, g: number): Profile {
  return [
    [-ha + c, -hb], [ha - c, -hb],
    [ha, -hb + c], [ha, -g], [ha, g], [ha, hb - c],
    [ha - c, hb], [-ha + c, hb],
    [-ha, hb - c], [-ha, g], [-ha, -g], [-ha, -hb + c],
  ]
}
export const BAR_CHAMFERS = new Set([1, 5, 7, 11])

/**
 * Frames for a bar carried along a bent line that lies in the plane square to `v`. At a bend
 * the section is stretched along the bisector, so the faces of the two legs meet in one mitre.
 * A profile's +a side faces `cross(direction, v)`.
 */
export function mitred(points: readonly V3[], v: V3): Frame[] {
  const side: V3[] = []
  for (let i = 0; i < points.length - 1; i++) side.push(unit(cross(unit(sub(points[i + 1], points[i])), v)))
  return points.map((o, i): Frame => {
    const before = side[Math.max(0, i - 1)], after = side[Math.min(side.length - 1, i)]
    const bisector = unit(add(before, after))
    return { o, u: mul(bisector, 1 / Math.max(0.35, dot(bisector, before))), v }
  })
}

/**
 * Steps from 0 to 1 with a pair of extra stops `half` either side of each centre, so a sweep
 * gets one hairline segment there. `tick[j]` is the centre that segment j lies on, or -1.
 */
function tickedSteps(steps: number, centres: readonly number[], half: number): { t: number[]; tick: number[] } {
  const t: number[] = []
  for (let k = 0; k <= steps; k++) {
    const x = k / steps
    if (k === 0 || k === steps || centres.every(c => Math.abs(c - x) > half * 2.5)) t.push(x)
  }
  const used = centres.filter(c => c - half * 2.5 > 0 && c + half * 2.5 < 1)
  for (const c of used) t.push(c - half, c + half)
  t.sort((x, y) => x - y)
  const tick: number[] = []
  for (let j = 0; j < t.length - 1; j++) {
    const mid = (t[j] + t[j + 1]) / 2
    tick.push(t[j + 1] - t[j] < half * 2.2 ? used.findIndex(c => Math.abs(mid - c) < half * 0.6) : -1)
  }
  return { t, tick }
}

/** Turn a point or direction about the X axis. */
export const aboutX = (p: V3, angle: number): V3 => {
  const c = Math.cos(angle), s = Math.sin(angle)
  return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c]
}

export const rad = (degrees: number): number => (degrees * Math.PI) / 180
export const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x))

/** The seed's dice: every design draws its proportions, counts and angles from these. */
export function dice(seed: number): { f: (lo: number, hi: number) => number; i: (lo: number, hi: number) => number; sign: () => number } {
  const next = rng(seed)
  return {
    f: (lo, hi) => lo + (hi - lo) * next(),
    i: (lo, hi) => Math.min(hi, lo + Math.floor(next() * (hi - lo + 1))),
    sign: () => (next() < 0.5 ? -1 : 1),
  }
}

export interface Colours {
  /** Dark basalt, tinted by the biome: the body of the dark designs. */
  body: RGB
  /** Polished near-black glass. */
  obsidian: RGB
  /** The biome's pale dressed stone. */
  pale: RGB
  /** The paving, and its darker alternate rings and rim. */
  paving: RGB
  rim: RGB
  /** The inlay's own colour; its light is added by the material. */
  inlay: RGB
}

export const DEEP = -7

const RING6_COS = new Float64Array(6)
const RING6_SIN = new Float64Array(6)
for (let k = 0; k < 6; k++) {
  const a = (k / 6) * Math.PI * 2
  RING6_COS[k] = Math.cos(a)
  RING6_SIN[k] = Math.sin(a)
}

/** Local Y depth guaranteed at least `extra` metres below the lowest terrain under a foot. */
export function anchorY(ground: GroundFn, x: number, z: number, sampleRadius = 2.6, extra = 5): number {
  let low = Math.min(0, ground(x, z))
  if (sampleRadius > 0) {
    for (let k = 0; k < 6; k++) {
      low = Math.min(low, ground(x + RING6_COS[k] * sampleRadius, z + RING6_SIN[k] * sampleRadius))
    }
  }
  return Math.min(DEEP, low - extra)
}

/** Local terrain crest under a foot, used to seat socket collars cleanly without hovering. */
export function collarY(ground: GroundFn, x: number, z: number, sampleRadius = 2.0): number {
  let hi = ground(x, z)
  if (sampleRadius > 0) {
    for (let k = 0; k < 6; k++) {
      hi = Math.max(hi, ground(x + RING6_COS[k] * sampleRadius, z + RING6_SIN[k] * sampleRadius))
    }
  }
  return hi
}

/**
 * How far each design's paving reaches, local metres, before its 0.7 m buried rim. The
 * layout's clearing radius (ARCHETYPE_RADIUS in monumentLayout.ts) has to cover it.
 */
export const MONUMENT_PAVING_RADIUS: readonly number[] = [14, 13.9, 13.5, 13, 14, 13.5, 14.2, 13.2, 12.9, 12.9]

/** Draws in pieces: a pause after each part that costs something. */
type Design = (b: ShapeBuilder, C: Colours, ground: GroundFn, seed: number, R: number) => Generator<SliceStep, void>

/**
 * 0 Volcanic, the Cleft: one dark monolith, cut once obliquely across its top and then split
 * down the middle. The facing walls are polished and carry a broken line of ember each. The
 * seed sets the width of the cleft, the slant of the cut, how unequal the halves are, the
 * steps at their feet and the rhythm of the ember.
 */
const cleft: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const gap = d.f(2.2, 3), D = d.f(4.2, 5.4), crown = d.f(33, 42)
  const acrossSlope = d.sign() * d.f(0.3, 0.7), depthSlope = d.f(-0.4, 0.15)
  const thick = [d.f(2.5, 3.5), d.f(2.5, 3.5)], outer = [d.f(0.25, 0.5), d.f(0.25, 0.5)]
  const tiers = d.i(1, 3), dash = d.f(2.2, 6), duty = d.f(0.5, 0.82)
  b.drape(R, 11.9, ground, C.paving, C.rim, C.inlay)
  yield
  const yl = crown - 11, levels = 40, topT = 0.68, topD = 0.74
  for (const side of [-1, 1]) {
    const T = thick[side < 0 ? 0 : 1], of = outer[side < 0 ? 0 : 1], inset = 0.4 * T
    const cxFoot = side * (gap + T * 0.5)
    const footDeep = anchorY(ground, cxFoot, 0, D + 2, 5)
    const stepColBot = Math.min(-2, footDeep + 1.5)
    const st = (y: number): number => 1 - 0.18 * clamp((y - footDeep) / (yl - footDeep), 0, 1) ** 1.3
    const sd = (y: number): number => 1 - 0.14 * clamp((y - footDeep) / (yl - footDeep), 0, 1) ** 1.3
    const profile: Profile = [[-inset, -D], [-inset, -0.13], [-inset, 0.13], [-inset, D], [T - inset, D * of], [T - inset, -D * of]]
    const frames: Frame[] = []
    const ys: number[] = []
    for (let i = 0; i <= levels; i++) {
      const y = footDeep + ((yl - footDeep) * i) / levels
      ys.push(y)
      frames.push({ o: [side * (gap + inset * st(y)), y, 0], u: [side * st(y), 0, 0], v: [0, 0, sd(y)] })
    }
    // The top is one plane across both halves, so they read as a single stone.
    const ox = side * (gap + inset * topT)
    frames.push({ o: [ox, crown + acrossSlope * ox, 0], u: [side * topT, acrossSlope * side * topT, 0], v: [0, depthSlope * topD, topD] })
    ys.push(crown)
    b.sweep(frames, profile, (e, t, seg) => {
      if (e === 1) {
        const y = seg < 0 ? crown : (ys[seg] + ys[seg + 1]) / 2
        const lit = y / dash - Math.floor(y / dash) < duty
        return { c: C.inlay, glow: lit ? 0.35 + 0.65 * t : 0.06, gloss: 0.4 }
      }
      if (e === 0 || e === 2) return { c: C.obsidian, gloss: 0.9 }
      if (e === -1) return { c: C.obsidian, gloss: 0.7 }
      return { c: mixc(C.body, C.pale, 0.03 + 0.07 * t), gloss: 0.22, course: 1 }
    }, { smoothAlong: true, capEnd: true })
    // Fitted hulls along the tapering slab plus one hull for the oblique sloped crown (#491).
    b.hulls(frames.slice(0, levels + 1), profile, -Infinity, 10)
    yield
    b.hulls(frames.slice(levels), profile, -Infinity, 1)
    yield
    // Outer buttress ribs flanking each monolith slab for heavy basalt silhouette depth.
    for (const zs of [-1, 1]) {
      const bz = zs * D * 0.54
      const bx0 = side * (gap + T * 1.38)
      const bDeep = anchorY(ground, bx0, bz, 1.8, 5)
      const bH = yl * 0.56
      const rib = mitred([[bx0, bDeep, bz], [bx0, Math.max(2, ground(bx0, bz) + 2.2), bz], [side * (gap + T * 0.55), bH, bz]], [0, 0, 1])
      const ribProf = bar(0.45, 0.62, 0.12, 0.06)
      b.sweep(rib, ribProf, e => (BAR_CHAMFERS.has(e) ? { c: C.obsidian, gloss: 0.8 } : { c: mixc(C.body, C.pale, 0.08), gloss: 0.18, course: 1 }), { capEnd: true })
      b.hulls(rib, ribProf, -Infinity)
      yield
    }
    // Steps at the foot, set back from the cleft and rooted beneath local terrain.
    const steps: Frame[] = []
    for (let k = 0; k < tiers; k++) {
      const out = 0.7 * (tiers - k), topY = Math.max(collarY(ground, cxFoot, 0, D) + 0.6 * (k + 1), 0.6 * (k + 1))
      const hx = (T + out - 0.25) / 2
      const cx = side * (gap + 0.25 + hx)
      if (k === 0) steps.push(level(cx, footDeep, 0, hx, D + out))
      else steps.push(level(cx, topY - 0.6, 0, hx, D + out))
      steps.push(level(cx, topY, 0, hx, D + out))
      b.box([cx, (topY + footDeep) / 2, 0], [hx, (topY - footDeep) / 2, D + out])
    }
    b.sweep(steps, SQUARE, () => ({ c: mixc(C.body, C.paving, 0.5), gloss: 0.12, course: 0.4 }), { capEnd: true })
  }
  // High architectural lintel tie-beams bridging the upper cleft (drivable way stays open below).
  for (const frac of [0.64, 0.78]) {
    const ly = crown * frac
    const span = gap + 0.9
    const beam = [
      { o: [-span, ly, 0] as V3, u: [0, 0.68, 0] as V3, v: [0, 0, 0.95] as V3 },
      { o: [span, ly, 0] as V3, u: [0, 0.68, 0] as V3, v: [0, 0, 0.95] as V3 },
    ]
    const beamProf = bar(1, 1, 0.2, 0.08)
    b.sweep(beam, beamProf, e => (e === 3 || e === 9 ? { c: C.inlay, glow: 0.85, gloss: 0.4 } : { c: C.obsidian, gloss: 0.75, course: 0.5 }))
    b.hulls(beam, beamProf, -Infinity)
    yield
  }
}

/**
 * 1 Desert, the Gnomon: a sundial the size of a hill. A pale blade climbs to a needle point
 * above its upright; a dark graduated bowl hangs across it at right angles, lifted until
 * neither horn nor belly cuts into a dune. The seed sets the blade's inclination, the bowl's
 * sweep and graduations, and the fin behind the upright.
 */
const gnomon: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const foot: V3 = [0, 0, -d.f(9.5, 11)], apex: V3 = [0, d.f(23, 30), d.f(7, 9)]
  const sweepAngle = rad(d.f(68, 104)), Rb = d.f(8.8, 10.2), notches = d.i(9, 25)
  const finShare = d.f(0.3, 0.7), finReach = d.f(1.4, 3.2)
  b.drape(R, 11.6, ground, C.paving, C.rim, C.inlay)
  yield
  const X: V3 = [1, 0, 0]
  const along = unit(sub(apex, foot))
  /** Up and out of the blade's back, in its own plane. */
  const back: V3 = [0, along[2], -along[1]]
  const ha = 1.15, hb = 1.3
  const footDeep = anchorY(ground, foot[0], foot[2], 2.5, 5)
  const apexDeep = anchorY(ground, apex[0], apex[2], 2.5, 5)
  const blade = mitred([sub(foot, mul(along, -footDeep / along[1])), apex, [0, apexDeep, apex[2]]], X)
  const bladeProf = bar(ha, hb, 0.22, 0.1)
  b.sweep(blade, bladeProf, e => {
    if (e === 9) return { c: C.inlay, glow: 1, gloss: 0.4 }
    if (BAR_CHAMFERS.has(e)) return { c: mixc(C.pale, C.body, 0.35), gloss: 0.2 }
    return { c: C.pale, gloss: 0.1, course: 1 }
  })
  b.hulls(blade, bladeProf, -Infinity)
  yield

  // Stepped stone socket pedestal grounding the upright pier on slopes.
  const pedTop = Math.max(1.2, collarY(ground, 0, apex[2], 2.2) + 0.85)
  const ped = [
    level(0, apexDeep, apex[2], 2.35, 2.55, Math.PI / 8),
    level(0, pedTop - 0.55, apex[2], 2.25, 2.45, Math.PI / 8),
    level(0, pedTop, apex[2], 1.8, 1.95, Math.PI / 8),
  ]
  const pedProf = polygon(8)
  b.sweep(ped, pedProf, () => ({ c: mixc(C.pale, C.body, 0.42), gloss: 0.12, course: 0.8 }), { capEnd: true })
  b.hulls(ped, pedProf, -Infinity)
  yield

  // Solar sighting halo crowning the blade apex.
  const haloR = d.f(1.5, 2.05)
  const haloAt = (s: number): Frame => {
    const a = s * Math.PI * 2
    return { o: [Math.cos(a) * haloR, apex[1] + 0.35, apex[2] + Math.sin(a) * haloR], u: [Math.cos(a) * 0.2, 0, Math.sin(a) * 0.2], v: [0, 0.2, 0] }
  }
  const haloFrames = Array.from({ length: 25 }, (_, i) => haloAt(i / 24))
  const haloProf = polygon(6)
  b.sweep(haloFrames, haloProf, e => (e % 2 === 0 ? { c: C.inlay, glow: 0.9, gloss: 0.4 } : { c: C.obsidian, gloss: 0.8 }), { smoothAlong: true })
  b.hulls(haloFrames, haloProf, -Infinity)
  yield

  // The counter-fin: a thin buttress down the back of the upright, anchored below local ground.
  const finTop = apex[1] * finShare, reach = Math.min(finReach, 11.4 - apex[2] - ha)
  const finDeep = Math.min(apexDeep, anchorY(ground, 0, apex[2] + ha + reach * 0.5, 2.2, 5))
  const finLength = (y: number): number => reach * (1 - Math.max(0, y) / finTop)
  const fin = [finDeep, 0, finTop].map(y => level(0, y, apex[2] + ha + finLength(y) / 2 - 0.1, 0.45, Math.max(0.02, finLength(y) / 2 + 0.1)))
  b.sweep(fin, SQUARE, () => ({ c: mixc(C.pale, C.body, 0.35), gloss: 0.15, course: 1 }), { capEnd: true })
  b.hulls(fin, SQUARE, -Infinity)
  yield

  // The bowl: an arc about a point on the blade, in the plane square to it. On flat ground its
  // belly rests on the paving. On a slope the whole bowl slides up the blade until no part of
  // its underside, horns included, is below the real ground.
  const thick = 0.3, wide = 1.35
  const radial = (phi: number): V3 => sub(mul(X, Math.sin(phi)), mul(back, Math.cos(phi)))
  const centreAt = (lift: number): V3 => add(foot, mul(along, (-0.05 + (Rb + thick) * back[1] + lift) / along[1]))
  let lift = 0
  for (let pass = 0; pass < 4; pass++) {
    const c = centreAt(lift)
    let need = -Infinity
    for (let i = 0; i <= 24; i++) {
      const er = radial(-sweepAngle + (i / 24) * sweepAngle * 2)
      for (const w of [-wide, 0, wide]) {
        const p = add(add(c, mul(er, Rb + thick)), mul(along, w))
        need = Math.max(need, ground(p[0], p[2]) - 0.05 - p[1])
      }
    }
    lift = clamp(lift + need, -1.5, 9)
  }
  const centre = centreAt(lift)
  const { t: stops, tick } = tickedSteps(48, Array.from({ length: notches }, (_, j) => (j + 0.5) / notches), 0.07 / (Rb * sweepAngle * 2))
  const frameAt = (t: number): Frame => {
    const er = radial(-sweepAngle + t * sweepAngle * 2)
    return { o: add(centre, mul(er, Rb)), u: er, v: along }
  }
  const bowlProf = bar(thick, wide, 0.1, 0.09)
  b.sweep(stops.map(frameAt), bowlProf, (e, _t, seg) => {
    if (e === 9 || (seg >= 0 && tick[seg] >= 0 && !BAR_CHAMFERS.has(e))) return { c: C.inlay, glow: 1, gloss: 0.4 }
    return { c: C.obsidian, gloss: BAR_CHAMFERS.has(e) ? 0.9 : 0.75 }
  }, { smoothAlong: true, capStart: true, capEnd: true })
  b.hulls(Array.from({ length: 29 }, (_, k) => frameAt(k / 28)), bowlProf, -Infinity)
  yield
}

/** Frame of the Alpine Oculus at a fraction of one orbit. The section turns
 * by an integer number of half turns, meeting itself below the paving. */
export function oculusFrame(s: number, radius: number, cy: number, turns: number, lean: number): Frame {
  const phi = -Math.PI / 2 + s * Math.PI * 2, twist = s * Math.PI * turns
  const er: V3 = [Math.cos(phi), Math.sin(phi), 0], ez: V3 = [0, 0, 1]
  const ct = Math.cos(twist), st = Math.sin(twist)
  return {
    o: aboutX([er[0] * radius, cy + er[1] * radius, 0], lean),
    u: aboutX(add(mul(er, ct), mul(ez, st)), lean),
    v: aboutX(add(mul(er, -st), mul(ez, ct)), lean),
  }
}

/**
 * 2 Alpine, the Oculus: a single great ring standing on edge, wide enough to drive through.
 * Its square section turns on the way round, so two hairlines of frost wind over the crown.
 * The seed sets the ring's radius, how many half turns the section makes and which way, the
 * depth of its chamfers, a slight lean and the width of the hairlines.
 */
const oculus: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const radius = d.f(11.2, 14), turns = d.i(1, 3) * d.sign(), lean = rad(d.f(-7, 7)), sink = d.f(3.1, 3.7)
  const half = Math.min(d.f(1.15, 1.5), 1.15 + (radius - 11.2) * 0.14)
  const chamfer = half * d.f(0.18, 0.42), hair = d.f(0.07, 0.12)
  b.drape(R, 4.2, ground, C.paving, C.rim, C.inlay)
  yield
  const cy = radius - sink
  const xEnter = Math.sqrt(Math.max(1, radius * radius - cy * cy))
  const frameAt = (s: number): Frame => oculusFrame(s, radius, cy, turns, lean)
  const steps = 132
  b.sweep(Array.from({ length: steps + 1 }, (_, i) => frameAt(i / steps)), bar(half, half, chamfer, hair), e => {
    if (e === 3 || e === 9) return { c: C.inlay, glow: 1, gloss: 0.4 }
    if (BAR_CHAMFERS.has(e)) return { c: C.obsidian, gloss: 0.85 }
    return { c: mixc(C.body, C.pale, 0.06), gloss: 0.3 }
  }, { smoothAlong: true })
  // Hulls of two sweep steps each keep chord sag under 2 cm around the curved twisted ring (#491).
  b.hulls(Array.from({ length: steps + 1 }, (_, i) => frameAt(i / steps)), bar(half, half, chamfer, hair), -Infinity, 2)
  yield
  b.aperture = { c: aboutX([0, cy, 0], lean), u: [1, 0, 0], v: aboutX([0, 1, 0], lean), r: radius - half }

  // Dual granite anchor cradle piers clamping the ring sides well beneath sloped terrain.
  for (const side of [-1, 1]) {
    const px = side * xEnter
    const footDeep = anchorY(ground, px, 0, 3.2, 5.5)
    const cradleTop = Math.max(collarY(ground, px, 0, 2.0) + 1.35, half * 1.9)
    const pier: Frame[] = [
      level(px, footDeep, 0, half * 1.65, half * 1.9),
      level(px, cradleTop - 0.65, 0, half * 1.48, half * 1.72),
      level(px, cradleTop, 0, half * 1.25, half * 1.48),
    ]
    b.sweep(pier, bar(1, 1, 0.24, 0.07), e => {
      if (e === 3 || e === 9) return { c: C.inlay, glow: 0.7, gloss: 0.3 }
      if (BAR_CHAMFERS.has(e)) return { c: C.obsidian, gloss: 0.8 }
      return { c: mixc(C.body, C.pale, 0.14), gloss: 0.16, course: 1 }
    }, { capEnd: true })
    // Solid exactly where the pier is drawn: a box stood 20 cm inside its foot and 10 cm
    // proud of its top (#484).
    b.hulls(pier, bar(1, 1, 0.24, 0.07), -Infinity)
    yield
  }
}

/** A bar section whose +a face carries one glowing strip per entry of `strips` (b centres). */
function crestBar(hb: number, c: number, strips: readonly number[], g: number): { profile: Profile; glow: Set<number>; chamfer: Set<number> } {
  const profile: [number, number][] = [[-1 + c, -hb], [1 - c, -hb], [1, -hb + c]]
  const glow = new Set<number>(), chamfer = new Set<number>([1])
  for (const s of strips) {
    glow.add(profile.length)
    profile.push([1, s - g], [1, s + g])
  }
  chamfer.add(profile.length)
  profile.push([1, hb - c], [1 - c, hb])
  chamfer.add(profile.length)
  profile.push([-1 + c, hb], [-1, hb - c])
  chamfer.add(profile.length)
  profile.push([-1, -hb + c])
  return { profile, glow, chamfer }
}

/**
 * 3 Archipelago, the Tidal Arch: crescent ribs of stone, deep at the crown and fine at the
 * feet, arching over a tideway wide enough to drive along. Each carries a crest of aqua light.
 * The seed sets how many ribs there are, how high they arch for their span, how far they fan
 * apart and whether the crest runs as one line or two.
 */
const tidalArch: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const ribs = d.i(2, 4), span = d.f(13, 17), H = clamp(span * d.f(0.72, 1.15), 11, 18)
  const flare = rad(d.f(6, 20)), split = d.f(0, 1) < 0.5, growth = d.f(-0.12, 0.14), spacing = d.f(2.8, 3.6)
  b.drape(R, 5.2, ground, C.paving, C.rim, C.inlay)
  yield
  const { profile, glow, chamfer } = crestBar(0.75, 0.16, split ? [-0.36, 0.36] : [0], 0.1)
  const ax = span / 2 + 0.55, steps = 56
  const ribZ: number[] = []
  const ribH: number[] = []
  const ribTilt: number[] = []
  for (let j = 0; j < ribs; j++) {
    const k = j - (ribs - 1) / 2, z = k * spacing, tilt = ribs > 1 ? (flare * k) / ((ribs - 1) / 2) : 0
    const h = H * (1 + growth * k)
    ribZ.push(z); ribH.push(h); ribTilt.push(tilt)
    const leftDeep = anchorY(ground, -ax, z, 2.2, 5)
    const rightDeep = anchorY(ground, ax, z, 2.2, 5)
    const footDeep = Math.min(leftDeep, rightDeep)
    const buried = Math.asin(Math.min(0.96, Math.max(0.25, -footDeep / h)))
    const frameAt = (t: number): Frame => {
      const a = -buried + t * (Math.PI + buried * 2), sin = Math.sin(a), cos = Math.cos(a)
      const depth = 0.45 + 1.35 * Math.max(0, sin) ** 1.3
      const o = aboutX([-ax * cos, h * sin, 0], tilt)
      return { o: [o[0], o[1], o[2] + z], u: mul(aboutX(unit([-cos / ax, sin / h, 0]), tilt), depth), v: aboutX([0, 0, 1], tilt) }
    }
    const lift = (t: number): number => Math.sin(-buried + t * (Math.PI + buried * 2))
    const ribFrames = Array.from({ length: steps + 1 }, (_, i) => frameAt(i / steps))
    b.sweep(ribFrames, profile, (e, t) => {
      if (glow.has(e)) return { c: C.inlay, glow: clamp(lift(t) * 1.6, 0, 1), gloss: 0.4 }
      if (chamfer.has(e)) return { c: C.obsidian, gloss: 0.8 }
      return { c: mixc(C.body, C.pale, 0.2 + 0.1 * Math.max(0, lift(t))), gloss: 0.2, course: 0.6 }
    }, { smoothAlong: true })
    b.hulls(ribFrames, profile, -Infinity, 3)
    yield

    // Coastal abutment plinth sockets anchoring both feet on sloped shorelines.
    for (const side of [-1, 1]) {
      const fx = side * ax
      const aDeep = side < 0 ? leftDeep : rightDeep
      const colTop = Math.max(1.1, collarY(ground, fx, z, 1.8) + 0.9)
      const abut = [
        level(fx, aDeep, z, 1.45, 1.15),
        level(fx, colTop - 0.5, z, 1.32, 1.05),
        level(fx, colTop, z, 1.05, 0.88),
      ]
      const abutProf = bar(1, 1, 0.22, 0.08)
      b.sweep(abut, abutProf, e => (e === 3 || e === 9 ? { c: C.inlay, glow: 0.65, gloss: 0.3 } : { c: mixc(C.body, C.pale, 0.16), gloss: 0.15, course: 0.8 }), { capEnd: true })
      b.hulls(abut, abutProf, -Infinity)
      yield
    }
  }
  // Upper longitudinal tie-beams linking the arched ribs well above the drivable tideway.
  if (ribs >= 2) {
    for (const ang of [1.05, Math.PI - 1.05]) {
      const link: Frame[] = []
      for (let j = 0; j < ribs; j++) {
        const o = aboutX([-ax * Math.cos(ang), ribH[j] * Math.sin(ang), 0], ribTilt[j])
        link.push({ o: [o[0], o[1], o[2] + ribZ[j]], u: [0.35, 0, 0], v: [0, 0.42, 0] })
      }
      b.sweep(link, SQUARE, e => (e === 0 || e === 2 ? { c: C.inlay, glow: 0.75, gloss: 0.35 } : { c: mixc(C.body, C.pale, 0.18), gloss: 0.2 }))
      b.hulls(link, SQUARE, -Infinity)
      yield
    }
  }
}

/**
 * 4 Ice, the Spire. A glacier cut across the grain, with six deep flutes opening into
 * diamonds below the broken crown. Shorter columns break away at its corners. They all
 * grow out of one basalt foot, leaving the outer dial clear to drive around.
 */
const spire: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const turn = d.f(-0.2, 0.2), cut = d.sign() * d.f(1.05, 1.55)
  const height = d.f(39, 43), width = d.f(3.45, 3.85)
  const basalt = mixc(C.obsidian, rgb(0x1e384c), 0.65), blue = rgb(0x13618a)
  const ice = rgb(0x6edbed), frost = rgb(0xd9f6ff), snow = rgb(0xf1fbff)
  const joint: Paint = { c: basalt, gloss: 0.38, course: 0.55 }
  const rime: Paint = { c: snow, gloss: 0.09 }
  b.drape(R, 11.9, ground, mixc(C.paving, blue, 0.18), C.rim, C.inlay)
  yield

  // Bury the whole foot below the low side and bring its snow shelf above the high side.
  const deep = anchorY(ground, 0, 0, 6.8)
  const sill = clamp(collarY(ground, 0, 0, 6.8), 0, 4) + 1.55
  const start = b.idx.length
  const foot = [
    [6.55, deep], [6.55, sill - 0.83], [6.34, sill - 0.58], [6.19, sill - 0.55],
    [6.19, sill - 0.44], [6.32, sill - 0.4], [6.29, sill - 0.23], [5.93, sill],
  ].map(([r, y]) => level(0, y, 0, r, r, turn))
  b.sweep(foot, polygon(12), (_, t, seg) => {
    if (seg === 3) return { c: C.inlay, glow: 0.34, gloss: 0.65 }
    if (seg === 6 || t === 1) return rime
    if (seg === 1 || seg === 5) return { c: mixc(blue, frost, 0.18), gloss: 0.55 }
    return joint
  }, { capStart: true, capEnd: true })

  // One side of the hexagon, mirrored round the floor of a recessed frost seam.
  // Varying its throat across sections makes a real lozenge with shadowed reveals.
  const flute = (w: number): Profile => {
    const half = [[-0.49, 0.98], [-0.43, 1.025], [-w - 0.08, 1], [-w, 0.875], [-w + 0.04, 0.855]]
    const face = [...half, ...half.slice().reverse().map(([x, z]) => [-x, z])]
    const section: [number, number][] = []
    for (let i = 0; i < 6; i++) {
      const a = -i * Math.PI / 3, c = Math.cos(a), s = Math.sin(a)
      for (const [x, z] of face) section.push([x * c - z * s, x * s + z * c])
    }
    return section
  }
  // Height, apothem, half-width of the seam, dip of the bed, fraction of entrained frost.
  // The last two beds share the same steep cleavage plane, with a bevel to catch the sun.
  const beds = [
    [sill - 0.7, width, 0.08, 0, 0], [sill + 0.42, width, 0.09, 0.07, 0.04],
    [sill + 1.8, width * 0.96, 0.2, 0.09, 0.18], [sill + 3.5, width, 0.08, 0.12, 0.07],
    [height * 0.32, width * 0.92, 0.062, 0.43, 0.46],
    [height * 0.34, width * 0.92, 0.062, 0.43, 0.15],
    [height * 0.49, width * 0.87, 0.07, -0.24, 0.52],
    [height * 0.62, width * 0.91, 0.095, 0, 0.22],
    [height * 0.72, width * 0.94, 0.295, 0, 0.62],
    [height * 0.83, width * 0.9, 0.07, 0.21 * cut, 0.28],
    [height - 2, width * 0.78, 0.064, cut, 0.78],
    [height - 0.5, width * 0.78, 0.064, cut, 0.47],
    [height, width * 0.72, 0.065, cut, 1],
  ]
  const trunk = beds.map(([y, r, , dip]) => {
    const f = level(0, y, 0, r, r, turn)
    return { ...f, u: [f.u[0], dip * r, f.u[2]] as V3 }
  })
  const sections = beds.map(([, , w]) => flute(w))
  yield
  b.sweep(trunk, sections[0], (edge, t, seg) => {
    if (edge < 0) return t === 1 ? rime : joint
    const e = edge % 10, side = Math.floor(edge / 10)
    const k = beds[Math.round(t * (beds.length - 1))][4]
    if (seg === beds.length - 2) return rime
    if (e === 3 || e === 5) return { c: C.inlay, glow: seg === 7 || seg === 8 ? 1 : 0.45, gloss: 0.7 }
    if (e === 4) return { c: C.obsidian, gloss: 0.8 }
    if (e === 2 || e === 6) return { c: mixc(basalt, blue, 0.25 + k * 0.6), gloss: 0.68 }
    if (e === 9 || seg === 0) return joint
    if (e === 0 || e === 8) return { c: mixc(ice, frost, k), gloss: 0.32, course: GLACIAL_ICE }
    const shade = (e === 1 ? 0.15 : 0.35) + (side % 3) * 0.1
    return { c: mixc(mixc(blue, ice, shade), frost, k * 0.88), gloss: 0.53 - k * 0.32, course: GLACIAL_ICE }
  }, { sectionAt: i => sections[i], capStart: true, capEnd: true })
  yield

  // A shorter flanking prism on each corner. Their crowns split along inclined planes,
  // leaving snow on the ledges and blue ice exposed beneath the white upper lip.
  const shoulder: Profile = [
    [-0.54, -1], [0.54, -1], [1, -0.31], [0.93, 0.58], [0.7, 0.9],
    [0.13, 1], [-0.48, 0.92], [-0.91, 0.55], [-1, -0.38],
  ]
  const heights = [0.76, 0.32, 0.49, 0.63, 0.24, 0.42]
  const offset = d.i(0, 5)
  for (let i = 0; i < 6; i++) {
    const a = turn + (i + 0.5) * Math.PI / 3
    const h = sill + (height - sill) * (heights[(i + offset) % 6] + d.f(-0.045, 0.045))
    const spread = d.f(0.6, 2.35), breadth = d.f(1.27, 1.73)
    const slope = d.f(-0.68, 0.68), rake = d.f(0.68, 1.45)
    const prism = (y: number, scale: number, dip: number): Frame => {
      const r = width + 0.54 + spread * (y - sill) / (h - sill)
      const f = level(-Math.sin(a) * r, y, Math.cos(a) * r, breadth * scale, 1.48 * scale, a)
      return { o: f.o, u: [f.u[0], slope * dip * breadth * scale, f.u[2]], v: [f.v[0], -rake * dip * 1.48 * scale, f.v[2]] }
    }
    const band = sill + (h - sill) * 0.43
    const frames = [
      prism(sill - 0.8, 1, 0), prism(sill + 0.65, 1, 0.14),
      prism(band - 0.48, 1.12, 0.65), prism(band - 0.19, 1.12, 0.65),
      prism(band, 0.87, 0.65), prism(band + 0.36, 0.8, 0.65),
      prism(h - 1.34, 0.92, 1), prism(h - 0.83, 0.91, 1),
      prism(h - 0.25, 0.76, 1), prism(h, 0.6, 1),
    ]
    b.sweep(frames, shoulder, (e, t, seg) => {
      if (seg === 8 || seg === 3 || t === 1) return rime
      if (seg === 0 || e < 0 || e === 1 || e === 8) return joint
      if (seg === 4) return joint
      if (seg === 2 || seg === 7) return { c: mixc(blue, ice, 0.7), gloss: 0.54, glow: 0.035 }
      const tint = e === 4 || e === 6 ? ice : blue
      const pale = e === 3 || e === 6 ? 0.25 + t * 0.5 : seg === 6 ? 0.48 : 0
      return { c: mixc(mixc(basalt, tint, 0.18 + 0.82 * t), frost, pale), gloss: 0.53 - pale * 0.4, course: GLACIAL_ICE }
    }, { capStart: true, capEnd: true })
    yield
  }

  // Weld the drawn triangles, including every recess and cap. The two inscribed solids
  // back the shell against tunnelling without bridging a flute or blocking the dial.
  b.solidMesh(start)
  yield
  b.cyl(0, 0, deep, sill, 5.68)
  b.cyl(0, 0, sill, height - 5, width * 0.64)
}

/**
 * 5 Obsidian, the Shard Crown: two rows of volcanic glass shards lean in over the way between
 * them until their points nearly meet, and every edge between two facets is a seam of light.
 * The seed sets how many shards there are, how far each leans, how close the points come and
 * how lopsided each shard's facets are.
 */
/**
 * 5 Obsidian, the Shard Crown: twin jagged ranks of towering volcanic glass cathedral spires
 * plus outer crystal buttresses, every blade grounded inside its own basalt socket collar and
 * crowning a suspended faceted hearth prism over a wide drivable nave.
 */
const shardCrown: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const count = d.i(6, 9), heavy = d.sign(), x0 = d.f(7.0, 8.4), aperture = d.f(2.8, 4.8)
  const rows = [heavy < 0 ? Math.ceil(count / 2) : Math.floor(count / 2), heavy < 0 ? Math.floor(count / 2) : Math.ceil(count / 2)]
  const most = Math.max(rows[0], rows[1]), pitch = Math.min(d.f(4.0, 5.0), 12 / Math.max(1, most - 1))
  b.drape(R, 2.6, ground, C.paving, C.rim, C.inlay)
  yield
  let maxSpireH = 24

  const buildShard = function* (fx: number, fz: number, tipX: number, h: number, tipZ: number, side: number, huBase: number, hvBase: number) {
    const footDeep = anchorY(ground, fx, fz, 3.0, 6)
    const colTop = Math.max(1.2, collarY(ground, fx, fz, 2.2) + 1.1)
    const foot: V3 = [fx, 0, fz]
    const tip: V3 = [tipX, h, tipZ]
    const axis = unit(sub(tip, foot))
    const inward: V3 = [-side, 0, 0]
    const u0 = unit(sub(inward, mul(axis, dot(axis, inward)))), v0 = cross(axis, u0)

    // Stepped chamfered basalt cradle collar with narrow hairline trim (never neon block panels).
    const colYaw = Math.atan2(tipZ - fz, tipX - fx)
    const cradle = [
      level(fx, footDeep, fz, huBase * 1.44, hvBase * 1.44, colYaw),
      level(fx, colTop - 0.4, fz, huBase * 1.3, hvBase * 1.3, colYaw),
      level(fx, colTop + 0.15, fz, huBase * 1.08, hvBase * 1.08, colYaw),
    ]
    // The cradle is wider than the shard's colliders: solid where it is drawn (#484).
    const cradleProf = bar(1, 1, 0.28, 0.06)
    b.hulls(cradle, cradleProf, -Infinity)
    yield
    b.sweep(cradle, cradleProf, e => {
      if (e === 3 || e === 9) return { c: C.inlay, glow: 0.65, gloss: 0.4 }
      if (BAR_CHAMFERS.has(e)) return { c: C.obsidian, gloss: 0.85 }
      return { c: mixc(C.body, C.paving, 0.3), gloss: 0.18, course: 0.9 }
    }, { capEnd: true })

    // Razor-faceted spire with magenta light seams along every edge.
    const corners = d.i(4, 6), hu = huBase, hv = hvBase
    const ring: [number, number][] = []
    for (let k = 0; k < corners; k++) {
      const a = ((k + d.f(-0.22, 0.22)) / corners) * Math.PI * 2, rho = d.f(0.8, 1.15)
      ring.push([Math.cos(a) * hu * rho, Math.sin(a) * hv * rho])
    }
    const profile: [number, number][] = []
    const seamGlow: number[] = []
    for (let k = 0; k < corners; k++) {
      const p = ring[k], before = ring[(k - 1 + corners) % corners], after = ring[(k + 1) % corners]
      for (const q of [before, after]) {
        const dx = q[0] - p[0], dy = q[1] - p[1]
        const invL = 0.11 / Math.sqrt(dx * dx + dy * dy)
        profile.push([p[0] + dx * invL, p[1] + dy * invL])
      }
      seamGlow.push(d.f(0.4, 1))
    }
    const turn = d.f(-0.18, 0.18), shearU = d.f(-1.4, 1.4), shearV = d.f(-1.4, 1.4)
    const frames: Frame[] = []
    for (const [y, sc, twist, cut] of [[footDeep, 1.05, 0, 0], [h * 0.36, 0.9, turn, 0], [h * 0.74, 0.6, turn * 2, 0], [h, 0.24, turn * 2, 1]]) {
      const c = Math.cos(twist), s = Math.sin(twist)
      const u = add(mul(u0, c), mul(v0, s)), v = add(mul(u0, -s), mul(v0, c))
      frames.push({
        o: add(foot, mul(axis, y / axis[1])),
        u: add(mul(u, sc), mul(axis, cut * shearU * sc)),
        v: add(mul(v, sc), mul(axis, cut * shearV * sc)),
      })
    }
    const shardPos0 = b.idx.length
    b.sweep(frames, profile, (e, t) => {
      if (e === -1) return { c: C.obsidian, gloss: 0.92 }
      if (e % 2 === 0) return { c: C.inlay, glow: seamGlow[e / 2] * (0.35 + 0.65 * t), gloss: 0.55 }
      return { c: mixc(C.obsidian, C.body, ((e - 1) / 2) % 2 === 0 ? 0.12 : 0.52), gloss: ((e - 1) / 2) % 2 === 0 ? 0.94 : 0.7 }
    }, { capEnd: true })
    // Twisted shard quads curve slightly inward across their diagonals; a welded mesh matches every facet (#491).
    b.solidMesh(shardPos0)
    yield
  }

  for (const side of [-1, 1]) {
    const n = rows[side < 0 ? 0 : 1]
    for (let i = 0; i < n; i++) {
      const h = d.f(23, 38)
      if (h > maxSpireH) maxSpireH = h
      const z = (i - (n - 1) / 2) * pitch + d.f(-0.45, 0.45)
      yield* buildShard(side * x0, z, side * (aperture / 2 + d.f(0, 0.9)), h, z + h * d.f(-0.11, 0.11), side, 1.5, Math.min(2.2, pitch * 0.42))
    }
    // Outer crystal buttresses framing each colonnade flank.
    const buttressN = d.i(2, 3)
    for (let j = 0; j < buttressN; j++) {
      const bz = (j - (buttressN - 1) / 2) * 5.2 + d.f(-0.6, 0.6)
      const bx = side * (x0 + d.f(2.0, 3.0))
      const bh = d.f(11, 18.5)
      yield* buildShard(bx, bz, side * (x0 - d.f(0.4, 1.4)), bh, bz + d.f(-1.2, 1.2), side, 1.0, 1.28)
    }
  }

  // Suspended octagonal obsidian hearth prism hovering high inside the upper nave.
  const prismY = clamp(maxSpireH * d.f(0.56, 0.66), 14, maxSpireH - 6.5)
  const prismSpin = d.f(0, Math.PI)
  const prismFrames: Frame[] = [
    level(0, prismY - 3.6, 0, 0.08, 0.08, prismSpin),
    level(0, prismY - 1.9, 0, 1.55, 1.55, prismSpin),
    level(0, prismY, 0, 2.25, 2.25, prismSpin),
    level(0, prismY + 1.9, 0, 1.55, 1.55, prismSpin),
    level(0, prismY + 3.8, 0, 0.08, 0.08, prismSpin),
  ]
  const prismProf = bar(1, 1, 0.25, 0.08)
  b.sweep(prismFrames, prismProf, e => {
    if (e === 3 || e === 9) return { c: C.inlay, glow: 1, gloss: 0.55 }
    if (BAR_CHAMFERS.has(e)) return { c: C.obsidian, gloss: 0.94 }
    return { c: mixc(C.obsidian, C.body, 0.15), gloss: 0.96 }
  }, { capStart: true, capEnd: true })
  b.hulls(prismFrames, prismProf, -Infinity, 4)
  yield
}

/**
 * 6 Badlands, the Keystone Span: two canyon piers climb, bend and reach in over the way
 * between them to grip a hanging keystone that glows. Thin struts brace their backs. The seed
 * sets the width of the span, how the piers overhang, how many struts there are and how far
 * the keystone drops.
 */
const keystoneSpan: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const span = d.f(10.5, 14.5), ha = d.f(1.5, 2), hb = d.f(2.6, 3.4), top = d.f(17, 23)
  const knee = top * d.f(0.4, 0.55), share = d.f(0.3, 0.7), struts = d.i(1, 3), drop = d.f(1.2, 3.6)
  const keyTop = d.f(3, 4.4), keyFoot = keyTop * d.f(0.45, 0.65), strutShare = d.f(0.7, 1), strutReach = d.f(2.6, 4.4)
  b.drape(R, 4.6, ground, C.paving, C.rim, C.inlay)
  yield
  const x0 = span / 2 + ha, xk = keyTop * 0.375
  const Z: V3 = [0, 0, 1]
  for (const side of [-1, 1]) {
    const px = side * x0
    const pierDeep = anchorY(ground, px, 0, 3.2, 5.5)
    const line: V3[] = [[px, pierDeep, 0], [px, knee, 0], [side * (x0 - (x0 - xk) * share), top * 0.8, 0], [side * xk, top, 0]]
    const pier = mitred(line, Z)
    // Stouter at the foot, finer where it reaches the keystone.
    const girth = [1.28, 1, 0.92, 0.82]
    pier.forEach((f, i) => { f.u = mul(f.u, girth[i]) })
    // The profile's +a side faces +X whichever pier this is, so the inner face swaps sides.
    const innerHair = side > 0 ? 9 : 3
    const pierProf = bar(ha, hb, 0.3, 0.09)
    b.sweep(pier, pierProf, (e, t) => {
      if (e === innerHair) return { c: C.inlay, glow: 0.25 + 0.75 * t, gloss: 0.4 }
      if (BAR_CHAMFERS.has(e)) return { c: mixc(C.body, C.obsidian, 0.5), gloss: 0.5 }
      return { c: mixc(C.body, C.pale, 0.26 + 0.08 * t), gloss: 0.14, course: 1 }
    }, { capEnd: true })
    b.hulls(pier, pierProf, -Infinity)
    yield

    // Sandstone pier socket collar & capstone finial.
    const colTop = Math.max(1.1, collarY(ground, px, 0, 2.4) + 0.85)
    const socket = [
      level(px, pierDeep, 0, ha * 1.65, hb * 1.25),
      level(px, colTop, 0, ha * 1.45, hb * 1.15),
    ]
    const socketProf = bar(1, 1, 0.22, 0.06)
    b.sweep(socket, socketProf, () => ({ c: mixc(C.body, C.paving, 0.4), gloss: 0.1, course: 1 }), { capEnd: true })
    // The socket is wider than the pier's colliders: solid where it is drawn (#484).
    b.hulls(socket, socketProf, -Infinity)
    yield
    // It grows out of the pier's leaning stretch, 0.55 of the way up it: begun level with the pier's head it hung in the air.
    const finH = d.f(2.6, 4.4), finX = side * (x0 - (x0 - xk) * share * 0.55), finFoot = knee + (top * 0.8 - knee) * 0.55
    const finial = [
      level(finX, finFoot, 0, ha * 0.62, hb * 0.58),
      level(finX, top + finH, 0, 0.16, 0.22),
    ]
    const finialProf = bar(1, 1, 0.24, 0.07)
    b.sweep(finial, finialProf, e => (e === 3 || e === 9 ? { c: C.inlay, glow: 0.75, gloss: 0.35 } : { c: mixc(C.body, C.pale, 0.3), gloss: 0.14, course: 1 }), { capEnd: true })
    b.hulls(finial, finialProf, -Infinity)
    yield

    const footX = Math.min(x0 + ha + strutReach, 13.2), headY = knee * strutShare
    for (let j = 0; j < struts; j++) {
      const z = struts === 1 ? 0 : (j / (struts - 1) - 0.5) * hb * 1.4
      const sx = side * footX
      const strutDeep = anchorY(ground, sx, z, 2.0, 5.5)
      const head: V3 = [side * (x0 + ha * 0.3), headY, z], at: V3 = [sx, 0, z]
      const run = unit(sub(head, at))
      const strut = mitred([add(at, mul(run, strutDeep / run[1])), head], Z)
      const strutProf = bar(0.42, 0.5, 0.1, 0.05)
      b.sweep(strut, strutProf, e => (BAR_CHAMFERS.has(e) ? { c: C.obsidian, gloss: 0.6 } : { c: mixc(C.body, C.pale, 0.2), gloss: 0.14, course: 1 }))
      b.hulls(strut, strutProf, -Infinity)
      yield
    }
  }
  // The keystone: a wedge, wider above, hung between the two pier heads.
  const kTop = top + 0.9, kh = 0.9 + ha + drop, kz = hb * 0.8
  const wedge: Profile = [[-keyFoot / 2, -kh / 2], [keyFoot / 2, -kh / 2], [keyTop / 2, kh / 2], [-keyTop / 2, kh / 2]]
  const keyFrames: Frame[] = [{ o: [0, kTop - kh / 2, -kz], u: [1, 0, 0], v: [0, 1, 0] }, { o: [0, kTop - kh / 2, kz], u: [1, 0, 0], v: [0, 1, 0] }]
  b.sweep(keyFrames, wedge, e => {
    if (e === 0) return { c: C.inlay, glow: 1, gloss: 0.5 }
    if (e === 2) return { c: C.obsidian, gloss: 0.8 }
    return { c: C.inlay, glow: 0.55, gloss: 0.5 }
  }, { capStart: true, capEnd: true })
  b.hulls(keyFrames, wedge, -Infinity)
  yield
}

/**
 * 7 Moon, the Astrolabe: a slim transit ring standing on edge to drive through, smaller rings
 * turning inside it on one level axle above the drive lane, and a sighting
 * needle through the crown. Every ring is graduated in silver hairlines. The seed sets how
 * many rings there are and how they tip, how fast they shrink, the needle's height and the
 * spacing of the graduations.
 */
const astrolabe: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const rings = d.i(2, 3), radius = d.f(11.5, 13.5), ratio = d.f(0.74, 0.86), half = d.f(0.5, 0.72)
  const needle = d.f(6, 15), marks = [24, 36, 48, 60, 72][d.i(0, 4)], firstTip = d.sign()
  b.drape(R, 6, ground, C.paving, C.rim, C.inlay)
  yield
  const cy = radius - 3.3
  const xEnter = Math.sqrt(Math.max(1, radius * radius - cy * cy))
  // The outer transit ring's opening; the tipped rings hang inside it.
  b.aperture = { c: [0, cy, 0], u: [1, 0, 0], v: [0, 1, 0], r: radius - half * 0.62 }
  const centres = Array.from({ length: marks }, (_, j) => (j + 0.5) / marks)
  for (let k = 0; k < rings; k++) {
    const r = radius * ratio ** k, ha = half * 0.62 * 0.88 ** k, hb = half * 0.88 ** k
    const ring = k === 0 ? b : new ShapeBuilder()
    const tip = k === 0 ? 0 : Math.PI / 2
    if (k > 0) {
      // Even the outer bevel drops at most (r + ha) sin(tilt) + hb. Leave the
      // same 4.8 m passage under the axle throughout each turn (#1809).
      const tilt = Math.asin((cy - 4.8 - hb) / (r + ha))
      b.gimbals ??= []
      b.gimbals.push({ ring, tilt, phase: firstTip * d.f(0, Math.PI * 2) })
    }
    const frameAt = (s: number): Frame => {
      const phi = -Math.PI / 2 + s * Math.PI * 2
      const er: V3 = [Math.cos(phi), Math.sin(phi), 0]
      const o = aboutX(mul(er, r), tip)
      return { o: [o[0], o[1] + cy, o[2]], u: aboutX(er, tip), v: aboutX([0, 0, 1], tip) }
    }
    const { t: stops, tick } = tickedSteps(96, centres, 0.07 / (Math.PI * 2 * r))
    const ringProf = bar(ha, hb, Math.min(ha, hb) * 0.3, 0.05)
    const ringPos0 = ring.idx.length
    ring.sweep(stops.map(frameAt), ringProf, (e, _t, seg) => {
      const mark = seg >= 0 ? tick[seg] : -1
      // Every sixth graduation runs right round the bar; the rest mark its two flat faces.
      if (mark >= 0 && (mark % 6 === 0 || e === 0 || e === 6)) return { c: C.inlay, glow: 0.9, gloss: 0.4 }
      if (BAR_CHAMFERS.has(e)) return { c: mixc(C.obsidian, C.pale, 0.18), gloss: 0.85 }
      return { c: mixc(C.body, C.pale, k === 0 ? 0.4 : 0.68), gloss: 0.4 }
    }, { smoothAlong: true })
    // Only the fixed meridian is solid. A stationary hull on a turning band
    // would catch a flying vehicle in empty space.
    if (k === 0) b.solidMesh(ringPos0)
    yield
    // The axle: a pin each side from this ring to the next one in.
    if (k + 1 < rings) {
      const pinProf = polygon(6)
      for (const side of [-1, 1]) {
        const pin = [r * ratio - 0.1, r + 0.1].map((x): Frame => ({ o: [side * x, cy, 0], u: [0, 0.22, 0], v: [0, 0, 0.22] }))
        b.sweep(pin, pinProf, () => ({ c: mixc(C.body, C.pale, 0.5), gloss: 0.5 }))
        b.hulls(pin, pinProf, -Infinity)
        yield
      }
    }
  }
  // Dual lunar cradle piers grounding the outer transit ring below steep craters/slopes.
  for (const side of [-1, 1]) {
    const px = side * xEnter
    const footDeep = anchorY(ground, px, 0, 3.0, 5.5)
    const cradleTop = Math.max(collarY(ground, px, 0, 1.8) + 1.15, half * 2.1)
    const cradle = [
      level(px, footDeep, 0, half * 1.9, half * 1.9),
      level(px, cradleTop, 0, half * 1.35, half * 1.35),
    ]
    const cradleProf = bar(1, 1, 0.24, 0.06)
    b.sweep(cradle, cradleProf, e => (BAR_CHAMFERS.has(e) ? { c: C.obsidian, gloss: 0.7 } : { c: mixc(C.body, C.pale, 0.45), gloss: 0.3 }), { capEnd: true })
    b.hulls(cradle, cradleProf, -Infinity)
    yield
  }
  // The needle: a plumb pointer hanging inside the crown and a finial rising above it.
  const crownY = cy + radius, low = cy + radius * 0.35, tall = crownY + needle
  const spine: [number, number][] = [[low, 0.01], [crownY - 3, 0.26], [crownY, 0.34], [crownY + needle * 0.5, 0.2], [tall, 0.01]]
  const spineFrames = spine.map(([y, r]) => level(0, y, 0, r, r))
  const spineProf = polygon(6)
  b.sweep(spineFrames, spineProf, (_e, t) => {
    const lit = clamp(1 - 4 * Math.min(t, 1 - t), 0, 1)
    return { c: mixc(C.pale, C.inlay, lit * 0.8), glow: lit, gloss: 0.3 }
  })
  b.hulls(spineFrames, spineProf, -Infinity)
  yield
  const bossY = crownY + needle * 0.25
  const bossFrames = [
    level(0, bossY - 1.1, 0, 0.06, 0.06),
    level(0, bossY, 0, 0.78, 0.78),
    level(0, bossY + 1.1, 0, 0.06, 0.06),
  ]
  const bossProf = bar(1, 1, 0.26, 0.08)
  b.sweep(bossFrames, bossProf, e => (e === 3 || e === 9 ? { c: C.inlay, glow: 0.9, gloss: 0.5 } : { c: mixc(C.body, C.pale, 0.55), gloss: 0.45 }), { capStart: true, capEnd: true })
  b.hulls(bossFrames, bossProf, -Infinity, 2)
  yield
}

/**
 * 8 Mire, the Dolmen Sanctum: old curved piers bow out and lean back in to carry a ring beam,
 * and on it a crown of radial stone slats with open slots between them, reaching out past the
 * piers. Moss light climbs the piers' inner chamfers. The seed sets how many piers there are,
 * the camber of the crown, the spacing of its slots and how high the moss has grown.
 */
const dolmen: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const piers = d.i(3, 5), r0 = d.f(7.6, 8.8), tall = d.f(12, 16), bow = d.f(0.6, 1.6), rTop = d.f(5.6, 6.6)
  const camber = d.f(0.5, 1.6) * d.sign(), slats = d.i(9, 18) * 2, slot = d.f(0.25, 0.5), moss = d.f(0.35, 0.9)
  const start = d.f(0, Math.PI * 2), rIn = d.f(2.6, 3.6), rOut = Math.min(11.4, rTop + d.f(3.4, 4.8))
  b.drape(R, 10.6, ground, C.paving, C.rim, C.inlay)
  yield
  const stone = mixc(C.body, C.pale, 0.2)
  for (let k = 0; k < piers; k++) {
    const a = start + (k / piers) * Math.PI * 2
    const er: V3 = [Math.cos(a), 0, Math.sin(a)], et: V3 = [-Math.sin(a), 0, Math.cos(a)]
    const px = er[0] * r0, pz = er[2] * r0
    const pierDeep = anchorY(ground, px, pz, 2.6, 5.5)
    const pierColTop = Math.max(0.85, collarY(ground, px, pz, 2.0) + 0.85)
    const line = (steps: number): Frame[] => {
      const points: V3[] = [[px, pierDeep, pz]]
      for (let i = 0; i <= steps; i++) {
        const t = i / steps, r = r0 + (rTop - r0) * t * t + bow * Math.sin(Math.PI * t)
        points.push([er[0] * r, tall * t, er[2] * r])
      }
      const frames = mitred(points, et)
      frames.forEach((f, i) => {
        const girth = 1.15 - 0.3 * Math.max(0, (i - 1) / steps)
        f.u = mul(f.u, girth)
        f.v = mul(f.v, girth)
      })
      return frames
    }
    const steps = 24
    const pierFrames = line(steps)
    const pierProf = bar(0.95, 1.7, 0.3, 0.08)
    b.sweep(pierFrames, pierProf, (e, t) => {
      const up = Math.max(0, (t * (steps + 1) - 1) / steps)
      if ((e === 7 || e === 11) && up < moss) {
        const vein = 0.6 + 0.4 * Math.sin(up * 41 + k * 1.7)
        return { c: C.inlay, glow: 0.95 * (1 - (up / moss) ** 2) * vein, gloss: 0.2 }
      }
      if (BAR_CHAMFERS.has(e)) return { c: mixc(stone, C.obsidian, 0.5), gloss: 0.3 }
      return { c: mixc(stone, C.pale, 0.1 * up), gloss: 0.1, course: 1 }
    }, { smoothAlong: true, capEnd: true })
    // Root segment (0..1) plus 8 curved arch spans (3 steps each) match the pier bow tightly (#491).
    b.hulls(pierFrames.slice(0, 2), pierProf, -Infinity, 1)
    yield
    b.hulls(pierFrames.slice(1), pierProf, -Infinity, 3)
    yield

    // Stepped mossy pedestal collar grounding each curved pier.
    const pedestal = [
      level(px, pierDeep, pz, 1.45, 2.25, a),
      level(px, pierColTop, pz, 1.25, 2.0, a),
    ]
    const pedProf = bar(1, 1, 0.24, 0.06)
    // The pedestal is wider than the pier's colliders: solid where it is drawn (#484).
    b.hulls(pedestal, pedProf, -Infinity)
    yield
    b.sweep(pedestal, pedProf, e => (e === 11 ? { c: C.inlay, glow: 0.75, gloss: 0.2 } : { c: mixc(stone, C.paving, 0.45), gloss: 0.08, course: 1 }), { capEnd: true })
  }
  // The ring beam the piers carry.
  const beamY = tall + 0.35
  const beamAt = (s: number): Frame => {
    const a = s * Math.PI * 2
    return { o: [Math.cos(a) * rTop, beamY, Math.sin(a) * rTop], u: [Math.cos(a), 0, Math.sin(a)], v: [0, 1, 0] }
  }
  const ringProf = bar(0.8, 0.5, 0.16, 0.05)
  const ringFrames = Array.from({ length: 65 }, (_, i) => beamAt(i / 64))
  b.sweep(ringFrames, ringProf, e => {
    if (e === 11) return { c: C.inlay, glow: 0.45, gloss: 0.2 }
    return { c: BAR_CHAMFERS.has(e) ? mixc(stone, C.obsidian, 0.5) : stone, gloss: 0.12 }
  }, { smoothAlong: true })
  b.hulls(ringFrames, ringProf, -Infinity, 2)
  yield
  // The crown: slats laid out like spokes, each widening outwards so the slots stay even.
  const slatY = beamY + 0.5 + 0.3
  const rise = (r: number): number => camber * ((r - rTop) / (rOut - rTop)) ** 2
  const slatsPos0 = b.idx.length
  for (let j = 0; j < slats; j++) {
    const a = start + ((j + 0.5) / slats) * Math.PI * 2
    const er: V3 = [Math.cos(a), 0, Math.sin(a)], et: V3 = [-Math.sin(a), 0, Math.cos(a)]
    const at = (r: number): Frame => ({
      o: [er[0] * r, slatY + rise(r), er[2] * r],
      u: [0, 0.3, 0],
      v: mul(et, Math.max(0.12, (Math.PI * r) / slats - slot / 2)),
    })
    const radii = [rIn, (rIn + rTop) / 2, rTop, rTop + (rOut - rTop) * 0.35, rTop + (rOut - rTop) * 0.7, rOut]
    b.sweep(radii.map(at), SQUARE, (e, t) => {
      if (e === -1) return t < 0.5 ? { c: C.inlay, glow: 0.7, gloss: 0.2 } : { c: stone, gloss: 0.1 }
      return { c: mixc(stone, C.pale, e === 1 ? 0.12 : 0), gloss: 0.1 }
    }, { capStart: true, capEnd: true })
  }
  b.solidMesh(slatsPos0)
  yield
}

/**
 * 9 Ares IV: the Twin Pylons. Two tapering pylons of unequal height, one for each of its moonlets, leaning
 * toward one another across the paving, each with a vein of the sunset's blue climbing its inner face.
 */
const twinPylons: Design = function* (b, C, ground, seed, R) {
  const d = dice(seed)
  const start = d.f(0, Math.PI * 2), apart = d.f(4.2, 5.4), tallA = d.f(24, 29), tallB = tallA * d.f(0.58, 0.7)
  const lean = d.f(0.5, 1.2), vein = d.f(0.4, 0.85)
  b.drape(R, 10.6, ground, C.paving, C.rim, C.inlay)
  yield
  const stone = mixc(C.body, C.pale, 0.15)
  for (const [k, tall] of [tallA, tallB].entries()) {
    const a = start + k * Math.PI
    const footX = Math.cos(a) * apart, footZ = Math.sin(a) * apart
    const deep = anchorY(ground, footX, footZ, 2.6, 5.5)
    const steps = 10
    const frames = Array.from({ length: steps + 1 }, (_, i): Frame => {
      const t = i / steps, r = apart - lean * t * t, girth = 1 - 0.62 * t
      return level(Math.cos(a) * r, i === 0 ? deep : tall * t, Math.sin(a) * r, 2.6 * girth, 1.9 * girth, a)
    })
    const pylonProf = bar(1, 1, 0.22, 0.06)
    b.sweep(frames, pylonProf, (e, t) => {
      if (e === 11 && t < vein) return { c: C.inlay, glow: 0.9 * (1 - (t / vein) ** 2), gloss: 0.2 }
      if (BAR_CHAMFERS.has(e)) return { c: mixc(stone, C.obsidian, 0.5), gloss: 0.3 }
      return { c: mixc(stone, C.pale, 0.12 * t), gloss: 0.1, course: 1 }
    }, { smoothAlong: true, capEnd: true })
    b.hulls(frames, pylonProf, -Infinity, 2)
    yield
  }
}

/** One design per world, in `terrain.look` order. */
const BUILDERS: readonly Design[] = [cleft, gnomon, oculus, tidalArch, spire, shardCrown, keystoneSpan, astrolabe, dolmen, twinPylons]

/** The accent of each biome (`terrain.look` 0..8): the inlay's colour and the motes'. */
export const MONUMENT_ACCENT_HEX: readonly number[] = [
  0xff5a22, // 0 Volcanic ember
  0xf7c552, // 1 Desert gold
  0x9ad4f5, // 2 Alpine sky frost
  0x48e8d8, // 3 Archipelago aqua
  0x7ef2ff, // 4 Ice cyan
  0xff36aa, // 5 Obsidian magenta
  0xff8844, // 6 Badlands ochre glow
  0xd0e2ff, // 7 Moon silver blue
  0x66f09e, // 8 Mire bioluminescent moss
  0x8fd0ff, // 9 Ares IV sunset blue
]

/** `world.monumentVariant` as a whole number: -1 for the world's own design, or 0..8. */
export function clampMonumentVariant(raw: number): number {
  return Number.isFinite(raw) ? Math.max(-1, Math.min(MONUMENT_VARIANT_COUNT - 1, Math.round(raw))) : -1
}

/** The design drawn for a setting on a world of `kind`: its own unless one is asked for. */
export function resolveMonumentVariant(variant: number, kind: number): number {
  const v = clampMonumentVariant(variant)
  return v < 0 ? Math.max(0, Math.min(MONUMENT_VARIANT_COUNT - 1, Math.round(kind))) : v
}

/**
 * The design that stands on a world in place of its own while the ring between worlds stands there
 * too (`world.arch`, #993). Alpine's own is a ring, so the two would look alike and only one would
 * lead anywhere. The owner, 25 December 2026: Alpine "should have a unique landmark", and of the
 * three that no open world has, the Keystone Span.
 */
const BESIDE_THE_ARCH: Readonly<Record<number, number>> = { 2: 6 }

/**
 * `world.monumentVariant` for a world of `kind`, with its answer for a world that has the arch: a
 * design asked for by number is drawn as asked, arch or not. Only the design changes. The place, the
 * stone's colours and the chord stay the world's own (`MonumentPlacement.kind`).
 */
export function monumentVariantBeside(arch: boolean, variant: number, kind: number): number {
  const v = clampMonumentVariant(variant)
  return v < 0 && arch ? BESIDE_THE_ARCH[kind] ?? v : v
}

/** Shared biome-keyed stone/obsidian/inlay palette for monoliths and procedural architecture. */
export function monumentColours(kind: number): Colours {
  const pal = paletteFor(kind)
  const ink = rgb(0x14151a)
  return {
    body: mixc(rgb(pal.darkRockA), ink, 0.84),
    obsidian: mixc(ink, rgb(pal.darkRockA), 0.1),
    pale: mixc(rgb(pal.rockLight), rgb(0xece6d8), 0.3),
    paving: mixc(mixc(rgb(pal.rockDark), rgb(pal.darkRockB), 0.5), rgb(0x4a4a4e), 0.35),
    rim: mixc(mixc(rgb(pal.rockDark), rgb(pal.darkRockB), 0.5), ink, 0.6),
    inlay: mixc(rgb(MONUMENT_ACCENT_HEX[kind] ?? 0x48e8d8), ink, 0.35),
  }
}

/**
 * Build a design for a placement: the world's own (`variant` -1) or the one asked for. The
 * placement's seed shapes it. `ground` gives the real ground under a local point so the
 * paving can be draped over it; flat ground is assumed without it.
 */
export function buildMonumentShape(m: MonumentPlacement, variant: number, ground: GroundFn = () => 0): MonumentShape {
  return drain(buildMonumentShapeSteps(m, variant, ground))
}

/** `buildMonumentShape`, a piece at a time. */
export function* buildMonumentShapeSteps(m: MonumentPlacement, variant: number, ground: GroundFn = () => 0): Generator<SliceStep, MonumentShape> {
  const C = monumentColours(m.kind)
  const b = new ShapeBuilder()
  const design = resolveMonumentVariant(variant, m.kind)
  yield* BUILDERS[design](b, C, ground, m.seed, MONUMENT_PAVING_RADIUS[design])
  yield
  const { stone, paving } = b.meshes(m.scale)
  return {
    ...stone,
    ...(b.gimbals ? { gimbals: b.gimbals.map(({ ring, tilt, phase }) => ({
      ...ring.meshes(m.scale).stone, tilt, phase,
    })) } : {}),
    ...(paving ? { paving } : {}),
    colliders: b.colliders,
    fitted: b.fitted,
    height: b.top * m.scale,
    ...(b.aperture ? { aperture: { c: mul(b.aperture.c, m.scale), u: b.aperture.u, v: b.aperture.v, r: b.aperture.r * m.scale } } : {}),
  }
}
