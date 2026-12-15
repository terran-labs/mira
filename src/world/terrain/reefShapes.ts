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
  const l = Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])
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
  /**
   * 0..1. On a wreck, polish: bare alloy against silted or overgrown. On a reef formation,
   * how much of the skin is bare weathered stone (BenthicReef.ts draws that share as rock).
   */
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
  /**
   * Moves every point of the skin after its ring has placed it, and each cap's centre with
   * it: weathering that is a field in space, so it has no pole and no seam. Keep it smooth
   * against the size of a cap, or a cap folds over.
   */
  warp?: (p: V3, ring: number) => V3
  /** Overrides the rings' paint: per vertex (ring, k, pos) when smooth, per facet when flat. */
  paint?: (ring: number, seg: number, pos?: V3) => Paint | undefined
  /** What the living glow reads (bioGlow.ts). Each family of formation gives the fields its own meaning. */
  bio?: BioCoords
}

export interface BioCoords {
  /** Ring `ring`'s place along the organ. Left out: 0 at the first ring to 1 at the last. */
  along?: (ring: number) => number
  /** 0..1 of a cycle this organ runs behind the rest of its colony. */
  organ?: number
  /** Polyp corals: 1 lit by polyps, 0 by whole tissue. Minerals: 0 a crystal, 1 a chimney. */
  style?: number
  /**
   * A mushroom's cap: the second and fourth floats become the vertex's place in this plane
   * (along `u` and `v` from `o`) instead of the way round and the style. See `FungalInputs.capX`.
   */
  plane?: { o: V3; u: V3; v: V3 }
}

export interface SolidMesh {
  position: Float32Array
  normal: Float32Array
  color: Float32Array
  /** Two floats a vertex: glow, gloss. */
  surf: Float32Array
  /** Four floats a vertex: along the organ, round it (0..1), the organ's delay, its style; a mushroom cap differs. See `BioCoords`. */
  bio: Float32Array
  /** Triangle vertex indices (three per triangle). */
  index: Uint32Array
  /** Vertex ranges [start, end) of each closed solid, in pairs. */
  parts: Uint32Array
  /** Index ranges [start, end) of each closed solid, in pairs matching `parts`. */
  indexParts: Uint32Array
  /** Convex point sets (x, y, z triples) that wrap the solid for the physics. */
  hulls: Float32Array[]
  /** Reduced fixed mesh for the mineral chimney's separate hollow stacks. */
  chimneyContact?: { vertices: Float32Array; indices: Uint32Array }
  brushStems?: { base: V3; top: V3; radius: number }[]
  /** Highest point, metres. */
  top: number
}

/** A builder's vertex and index buffers, `cap` vertices and `iCap` indices each. */
interface Scratch {
  cap: number; iCap: number
  pos: Float32Array; nor: Float32Array; col: Float32Array; surf: Float32Array; bio: Float32Array
  idx: Uint32Array
}
/**
 * Vertex and index buffers a finished builder gave back, for the next one. A world builds dozens
 * of shapes in a row, each of thousands of vertices: every builder started at 1024 and doubled
 * its buffers several times, and `build` copies out what was written anyway. Only what `vert`
 * and `tri` have written is ever read, so a reused buffer's old contents are never seen. A stack,
 * so a builder made while another is open takes its own.
 */
const scratch: Scratch[] = []
const freshScratch = (cap: number, iCap = cap * 6): Scratch => ({
  cap, iCap,
  pos: new Float32Array(cap * 3), nor: new Float32Array(cap * 3), col: new Float32Array(cap * 3),
  surf: new Float32Array(cap * 2), bio: new Float32Array(cap * 4),
  idx: new Uint32Array(iCap),
})

export class SolidBuilder {
  private readonly buffers = scratch.pop() ?? freshScratch(1024)
  private cap = this.buffers.cap
  private iCap = this.buffers.iCap
  private vCount = 0
  private iCount = 0
  private pos = this.buffers.pos
  private nor = this.buffers.nor
  private col = this.buffers.col
  private surf = this.buffers.surf
  private bio = this.buffers.bio
  private idx = this.buffers.idx
  /** The cap plane of the loft being written, if it has one (`BioCoords.plane`). */
  private plane: BioCoords['plane']
  private readonly parts: number[] = []
  private readonly indexParts: number[] = []
  readonly hulls: Float32Array[] = []
  private chimneyVertices: number[] = []
  private chimneyIndices: number[] = []
  readonly brushStems: { base: V3; top: V3; radius: number }[] = []
  private top = -Infinity
  /** The points of the last loft as it was drawn, ring by ring, `seg` to a ring. */
  private skin: V3[] = []
  private skinSeg = 1

  private grow(minVerts: number): void {
    let next = Math.max(this.cap, 1024)
    while (next < minVerts) next *= 2
    const p = new Float32Array(next * 3); p.set(this.pos); this.pos = p
    const n = new Float32Array(next * 3); n.set(this.nor); this.nor = n
    const c = new Float32Array(next * 3); c.set(this.col); this.col = c
    const s = new Float32Array(next * 2); s.set(this.surf); this.surf = s
    const b = new Float32Array(next * 4); b.set(this.bio); this.bio = b
    this.cap = next
  }

  private growIdx(minIdx: number): void {
    let next = Math.max(this.iCap, 2048)
    while (next < minIdx) next *= 2
    const out = new Uint32Array(next); out.set(this.idx); this.idx = out
    this.iCap = next
  }

  /** Give the buffers back for the next builder (see `scratch`); this one grows fresh ones if written again. */
  private release(): void {
    scratch.push({ cap: this.cap, iCap: this.iCap, pos: this.pos, nor: this.nor, col: this.col, surf: this.surf, bio: this.bio, idx: this.idx })
    this.cap = 0
    this.iCap = 0
    this.pos = this.nor = this.col = this.surf = this.bio = new Float32Array(0)
    this.idx = new Uint32Array(0)
  }

  /**
   * `count` points round ring `ring` of the last loft, where the skin really is (after its
   * lobes and weathering), pushed `scale` times out from the ring's own middle. For wraps.
   */
  skinPoints(ring: number, count: number, scale = 1): V3[] {
    const seg = this.skinSeg, row = this.skin.slice(ring * seg, ring * seg + seg)
    let mid: V3 = [0, 0, 0]
    for (const q of row) mid = add(mid, mul(q, 1 / seg))
    const out: V3[] = []
    for (let k = 0; k < count; k++) out.push(add(mid, mul(sub(row[Math.min(seg - 1, Math.round((k / count) * seg))], mid), scale)))
    return out
  }

  /** Join selected rows from the last loft, keeping the wall, rim and throat in the same shell. */
  chimneyStackContact(rows: readonly number[]): void {
    const seg = this.skinSeg
    const vertices = this.chimneyVertices, indices = this.chimneyIndices
    const start = vertices.length / 3
    for (const row of rows) for (let k = 0; k < seg; k++) vertices.push(...this.skin[row * seg + k])
    for (let i = 0; i < rows.length - 1; i++) {
      const lo = start + i * seg, hi = lo + seg
      for (let k = 0; k < seg; k++) {
        const next = (k + 1) % seg
        indices.push(lo + k, lo + next, hi + next, lo + k, hi + next, hi + k)
      }
    }
    // Close the buried foot and the bottom of the throat, leaving the mouth open.
    for (let k = 1; k < seg - 1; k++) {
      const end = start + (rows.length - 1) * seg
      indices.push(start, start + k + 1, start + k, end, end + k, end + k + 1)
    }
  }

  private vert(p: V3, n: V3, c: RGB, glow: number, gloss: number, along: number, around: number, organ: number, style: number): number {
    const v = this.vCount
    if (v >= this.cap) this.grow(v + 1)
    this.vCount = v + 1
    const i3 = v * 3, i2 = v * 2, i4 = v * 4
    this.pos[i3] = p[0]; this.pos[i3 + 1] = p[1]; this.pos[i3 + 2] = p[2]
    this.nor[i3] = n[0]; this.nor[i3 + 1] = n[1]; this.nor[i3 + 2] = n[2]
    this.col[i3] = c[0]; this.col[i3 + 1] = c[1]; this.col[i3 + 2] = c[2]
    this.surf[i2] = glow; this.surf[i2 + 1] = gloss
    const pl = this.plane
    if (pl) {
      const dx = p[0] - pl.o[0], dy = p[1] - pl.o[1], dz = p[2] - pl.o[2]
      this.bio[i4] = along; this.bio[i4 + 1] = dx * pl.u[0] + dy * pl.u[1] + dz * pl.u[2]
      this.bio[i4 + 2] = organ; this.bio[i4 + 3] = dx * pl.v[0] + dy * pl.v[1] + dz * pl.v[2]
    } else {
      this.bio[i4] = along; this.bio[i4 + 1] = around; this.bio[i4 + 2] = organ; this.bio[i4 + 3] = style
    }
    if (p[1] > this.top) this.top = p[1]
    return v
  }

  private tri(a: number, b: number, c: number): void {
    const at = this.iCount
    if (at + 3 > this.iCap) this.growIdx(at + 3)
    this.idx[at] = a; this.idx[at + 1] = b; this.idx[at + 2] = c
    this.iCount = at + 3
  }

  /** Join `rings` into one skin with `seg` points round each. See the file comment for facing. */
  loft(rings: readonly Ring[], seg: number, opt: LoftOptions = {}): this {
    const n = rings.length
    const start = this.vCount
    const iStart = this.iCount
    const spans = opt.loop ? n : n - 1
    const capCount = !opt.loop ? ((opt.capStart !== false ? 1 : 0) + (opt.capEnd !== false ? 1 : 0)) : 0
    const flat = !!opt.flat
    const estIdx = (spans * 6 + capCount * 3) * seg
    if (iStart + estIdx > this.iCap) this.growIdx(iStart + estIdx)
    const estVerts = flat
      ? estIdx
      : (n + (opt.creases?.length ?? 0)) * (seg + 1) + capCount * (seg * 2 + 1)
    if (start + estVerts > this.cap) this.grow(start + estVerts)
    const P: V3[] = new Array(n * seg)
    const turn = opt.turn ?? 0
    const invSeg = 1 / seg
    const angs = new Float64Array(seg)
    const cosA = new Float64Array(seg)
    const sinA = new Float64Array(seg)
    for (let k = 0; k < seg; k++) {
      const a = k * invSeg * Math.PI * 2 + turn
      angs[k] = a
      cosA[k] = Math.cos(a)
      sinA[k] = Math.sin(a)
    }
    const radial = opt.radial, warp = opt.warp
    for (let i = 0; i < n; i++) {
      const g = rings[i], row = i * seg
      const ox = g.o[0], oy = g.o[1], oz = g.o[2]
      const ux = g.u[0], uy = g.u[1], uz = g.u[2]
      const vx = g.v[0], vy = g.v[1], vz = g.v[2]
      for (let k = 0; k < seg; k++) {
        const m = g.r * (radial ? radial(angs[k], i) : 1)
        const ca = cosA[k] * m, sa = sinA[k] * m
        const q: V3 = [ox + ux * ca + vx * sa, oy + uy * ca + vy * sa, oz + uz * ca + vz * sa]
        P[row + k] = warp ? warp(q, i) : q
      }
    }
    this.skin = P
    this.skinSeg = seg
    const paintFn = opt.paint
    const ringPaints: { c: RGB; glow: number; gloss: number }[] | null = paintFn ? null : rings.map(g => ({ c: g.c, glow: g.glow ?? 0, gloss: g.gloss ?? 0 }))
    const vertPaints: ({ c: RGB; glow: number; gloss: number } | undefined)[] | null = paintFn ? new Array(n * seg) : null
    const paintAt = (i: number, k: number): { c: RGB; glow: number; gloss: number } => {
      if (ringPaints) return ringPaints[i]
      const w = i * seg + k
      let cached = vertPaints![w]
      if (!cached) {
        const g = rings[i], over = paintFn!(i, k, P[w])
        cached = { c: over?.c ?? g.c, glow: over?.glow ?? g.glow ?? 0, gloss: over?.gloss ?? g.gloss ?? 0 }
        vertPaints![w] = cached
      }
      return cached
    }
    const alongVals = new Float64Array(n)
    const alongFn = opt.bio?.along
    const invN1 = n > 1 ? 1 / (n - 1) : 0
    for (let i = 0; i < n; i++) alongVals[i] = alongFn ? alongFn(i) : i * invN1
    const organ = opt.bio?.organ ?? 0, style = opt.bio?.style ?? 0
    this.plane = opt.bio?.plane
    // Smooth normals: each vertex takes the area-weighted sum of the faces round it. A ring
    // keeps two sums, one for the span it ends and one for the span it starts; they are the
    // same sum unless the ring is a crease.
    const ends: [number, number, number][] = flat ? [] : new Array(n * seg)
    const starts: [number, number, number][] = flat ? [] : new Array(n * seg)
    if (!flat) {
      const crease = opt.creases?.length ? new Set(opt.creases) : null
      for (let i = 0; i < n; i++) {
        const isCrease = crease ? crease.has(i) : false
        const row = i * seg
        for (let k = 0; k < seg; k++) {
          const w = row + k
          const e: [number, number, number] = [0, 0, 0]
          ends[w] = e
          starts[w] = isCrease ? [0, 0, 0] : e
        }
      }
      const addTriNormal = (x: number, y: number, z: number, i: number) => {
        const ax = P[x][0], ay = P[x][1], az = P[x][2]
        const e1x = P[y][0] - ax, e1y = P[y][1] - ay, e1z = P[y][2] - az
        const e2x = P[z][0] - ax, e2y = P[z][1] - ay, e2z = P[z][2] - az
        const fx = e1y * e2z - e1z * e2y, fy = e1z * e2x - e1x * e2z, fz = e1x * e2y - e1y * e2x
        const sx = ((x / seg) | 0) === i ? starts[x] : ends[x]
        sx[0] += fx; sx[1] += fy; sx[2] += fz
        const sy = ((y / seg) | 0) === i ? starts[y] : ends[y]
        sy[0] += fx; sy[1] += fy; sy[2] += fz
        const sz = ((z / seg) | 0) === i ? starts[z] : ends[z]
        sz[0] += fx; sz[1] += fy; sz[2] += fz
      }
      for (let i = 0; i < spans; i++) {
        const i2 = i + 1 === n ? 0 : i + 1
        const r1 = i * seg, r2 = i2 * seg
        for (let k = 0; k < seg; k++) {
          const k2 = k + 1 === seg ? 0 : k + 1
          const a = r1 + k, b = r1 + k2, c = r2 + k2, d = r2 + k
          addTriNormal(a, b, c, i)
          addTriNormal(a, c, d, i)
        }
      }
      // Normalize each distinct normal sum once instead of per triangle corner.
      for (let w = 0; w < n * seg; w++) {
        const e = ends[w]
        const le = Math.sqrt(e[0] * e[0] + e[1] * e[1] + e[2] * e[2])
        if (le > 1e-9) { const inv = 1 / le; e[0] *= inv; e[1] *= inv; e[2] *= inv } else { e[0] = 0; e[1] = 1; e[2] = 0 }
        const s = starts[w]
        if (s !== e) {
          const ls = Math.sqrt(s[0] * s[0] + s[1] * s[1] + s[2] * s[2])
          if (ls > 1e-9) { const inv = 1 / ls; s[0] *= inv; s[1] *= inv; s[2] *= inv } else { s[0] = 0; s[1] = 1; s[2] = 0 }
        }
      }
    }
    const faceNormal = (a: V3, b: V3, c: V3): V3 => cross(sub(b, a), sub(c, a))
    if (flat) {
      const emitFlat = (w: number, wi: number, wk: number, quadK: number, f: V3, facet: { c: RGB; glow: number; gloss: number }): number => {
        const round = wk === 0 && quadK === seg - 1 ? 1 : wk * invSeg
        return this.vert(P[w], f, facet.c, facet.glow, facet.gloss, alongVals[wi], round, organ, style)
      }
      for (let i = 0; i < spans; i++) {
        const i2 = i + 1 === n ? 0 : i + 1
        const r1 = i * seg, r2 = i2 * seg
        for (let k = 0; k < seg; k++) {
          const k2 = k + 1 === seg ? 0 : k + 1
          const a = r1 + k, b = r1 + k2, c = r2 + k2, d = r2 + k
          const facet = paintAt(i, k)
          const f1 = unit(faceNormal(P[a], P[b], P[c]))
          this.tri(emitFlat(a, i, k, k, f1, facet), emitFlat(b, i, k2, k, f1, facet), emitFlat(c, i2, k2, k, f1, facet))
          const f2 = unit(faceNormal(P[a], P[c], P[d]))
          this.tri(emitFlat(a, i, k, k, f2, facet), emitFlat(c, i2, k2, k, f2, facet), emitFlat(d, i2, k, k, f2, facet))
        }
      }
    } else {
      // Smooth indexed loft: emit each ring once (plus a second row on crease rings where
      // start and end normals differ), sharing vertices across adjacent quads (~4.5x-5.4x fewer vertices).
      const startRow = new Int32Array(n)
      const endRow = new Int32Array(n)
      const emitRing = (i: number, useStarts: boolean): number => {
        const base = this.vCount, row = i * seg, at = alongVals[i]
        const normals = useStarts ? starts : ends
        for (let col = 0; col <= seg; col++) {
          const wk = col === seg ? 0 : col
          const w = row + wk
          const paint = paintAt(i, wk)
          const round = col === seg ? 1 : col * invSeg
          this.vert(P[w], normals[w], paint.c, paint.glow, paint.gloss, at, round, organ, style)
        }
        return base
      }
      for (let i = 0; i < n; i++) {
        startRow[i] = emitRing(i, true)
        endRow[i] = starts[i * seg] === ends[i * seg] ? startRow[i] : emitRing(i, false)
      }
      for (let i = 0; i < spans; i++) {
        const i2 = i + 1 === n ? 0 : i + 1
        const rA = startRow[i], rB = endRow[i2]
        for (let k = 0; k < seg; k++) {
          const a = rA + k, b = rA + k + 1, c = rB + k + 1, d = rB + k
          this.tri(a, b, c)
          this.tri(a, c, d)
        }
      }
    }
    if (!opt.loop) {
      const cap = (i: number, end: boolean): void => {
        const g = rings[i]
        const centre = warp ? warp(g.o, i) : g.o
        let nn: V3
        if (warp) {
          // A weathered cap is no longer square to its ring: face it the way its own fan does.
          let sum: V3 = [0, 0, 0]
          for (let k = 0; k < seg; k++) {
            const p = P[i * seg + k], q = P[i * seg + ((k + 1) % seg)]
            sum = add(sum, end ? faceNormal(centre, p, q) : faceNormal(centre, q, p))
          }
          nn = unit(sum)
        } else {
          const facing = unit(cross(g.u, g.v))
          nn = end ? facing : mul(facing, -1)
        }
        const paint = paintAt(i, 0)
        const at = alongVals[i]
        const rimBase = this.vCount
        for (let col = 0; col <= seg; col++) {
          const p = P[i * seg + (col === seg ? 0 : col)]
          this.vert(p, nn, paint.c, paint.glow, paint.gloss, at, col * invSeg, organ, style)
        }
        const sharedCenter = this.plane ? this.vert(centre, nn, paint.c, paint.glow, paint.gloss, at, 0, organ, style) : -1
        for (let k = 0; k < seg; k++) {
          const cv = sharedCenter >= 0 ? sharedCenter : this.vert(centre, nn, paint.c, paint.glow, paint.gloss, at, (k + 0.5) * invSeg, organ, style)
          this.tri(cv, end ? rimBase + k : rimBase + k + 1, end ? rimBase + k + 1 : rimBase + k)
        }
      }
      if (opt.capStart !== false) cap(0, false)
      if (opt.capEnd !== false) cap(n - 1, true)
    }
    this.parts.push(start, this.vCount)
    this.indexParts.push(iStart, this.iCount)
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
    const n = this.vCount
    const ni = this.iCount
    const mesh: SolidMesh = {
      position: this.pos.slice(0, n * 3),
      normal: this.nor.slice(0, n * 3),
      color: this.col.slice(0, n * 3),
      surf: this.surf.slice(0, n * 2),
      bio: this.bio.slice(0, n * 4),
      index: this.idx.slice(0, ni),
      parts: new Uint32Array(this.parts),
      indexParts: new Uint32Array(this.indexParts),
      hulls: this.hulls,
      chimneyContact: this.chimneyVertices.length ? {
        vertices: new Float32Array(this.chimneyVertices), indices: new Uint32Array(this.chimneyIndices),
      } : undefined,
      brushStems: this.brushStems,
      top: this.top,
    }
    if (this.cap > 0) this.release()
    return mesh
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
const clamp01 = (t: number): number => Math.max(0, Math.min(1, t))
const smooth = (lo: number, hi: number, x: number): number => { const t = clamp01((x - lo) / (hi - lo)); return t * t * (3 - 2 * t) }

/** Smooth noise in space, -1..1: a lattice of seeded values joined by quintic curves. */
const INV_U32 = 1 / 4294967296
function noise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z)
  const fx = x - ix, fy = y - iy, fz = z - iz
  const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10)
  const sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10)
  const sz = fz * fz * fz * (fz * (fz * 6 - 15) + 10)
  const s0 = Math.imul(hash2(iz, 31, seed) | 0, 0x9e3779b1)
  const s1 = Math.imul(hash2(iz + 1, 31, seed) | 0, 0x9e3779b1)
  const xm0 = Math.imul(ix | 0, 0x27d4eb2d), xm1 = Math.imul((ix + 1) | 0, 0x27d4eb2d)
  const ym0 = Math.imul(iy | 0, 0x165667b1), ym1 = Math.imul((iy + 1) | 0, 0x165667b1)
  const y0s0 = ym0 ^ s0, y1s0 = ym1 ^ s0, y0s1 = ym0 ^ s1, y1s1 = ym1 ^ s1
  let h = xm0 ^ y0s0; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); const c000 = ((h ^ (h >>> 15)) >>> 0) * INV_U32
  h = xm1 ^ y0s0; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); const c100 = ((h ^ (h >>> 15)) >>> 0) * INV_U32
  h = xm0 ^ y1s0; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); const c010 = ((h ^ (h >>> 15)) >>> 0) * INV_U32
  h = xm1 ^ y1s0; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); const c110 = ((h ^ (h >>> 15)) >>> 0) * INV_U32
  h = xm0 ^ y0s1; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); const c001 = ((h ^ (h >>> 15)) >>> 0) * INV_U32
  h = xm1 ^ y0s1; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); const c101 = ((h ^ (h >>> 15)) >>> 0) * INV_U32
  h = xm0 ^ y1s1; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); const c011 = ((h ^ (h >>> 15)) >>> 0) * INV_U32
  h = xm1 ^ y1s1; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (h >>> 12), 0x297a2d39); const c111 = ((h ^ (h >>> 15)) >>> 0) * INV_U32
  const r00 = c000 + (c100 - c000) * sx, r10 = c010 + (c110 - c010) * sx
  const r01 = c001 + (c101 - c001) * sx, r11 = c011 + (c111 - c011) * sx
  const sl0 = r00 + (r10 - r00) * sy, sl1 = r01 + (r11 - r01) * sy
  return (sl0 + (sl1 - sl0) * sz) * 2 - 1
}

/** `octaves` of `noise3`, each twice as fine and half as strong; about -1..1. */
function fbm3(x: number, y: number, z: number, seed: number, octaves: number): number {
  let sum = 0, amp = 0.5, f = 1
  for (let o = 0; o < octaves; o++) {
    sum += noise3(x * f, y * f, z * f, seed + o * 131) * amp
    amp *= 0.5
    f *= 2.03
  }
  return sum / (1 - 0.5 ** octaves)
}

/**
 * The bedding of the reef's stone, in a formation's own metres. The shapes here cut their
 * ledges with it and the rock shader (`stoneLook` in BenthicReef.ts) draws its partings,
 * joints and bed tones with the same numbers, so a dark parting always lies in the recess
 * the mesh has there. Only sines of small arguments: the same on a GPU as here.
 */
export const BED = {
  /** Beds to a metre of height. */
  rise: 1.55,
  /** Beds roll gently along x and z, and dip along the diagonal. */
  ax: 0.42, kx: 0.31, px: 1.3,
  az: 0.36, kz: 0.27, pz: 4.1,
  ad: 0.22, kd: 0.63, ky: 0.4,
  /** No two beds are as thick as each other. */
  uneven: 0.46, ku: 1.7, pu: 2.0,
  /** A bed's hardness from its number: 0 soft, 1 hard. */
  hardK: 2.4, hardP: 0.7,
} as const

/** Which bed a point lies in (the whole part) and how far up through it (the fraction). */
export function bedCoord(x: number, y: number, z: number): number {
  const b = y * BED.rise + BED.ax * Math.sin(x * BED.kx + BED.px) + BED.az * Math.sin(z * BED.kz + BED.pz) + BED.ad * Math.sin((x - z) * BED.kd + y * BED.ky)
  return b + BED.uneven * Math.sin(b * BED.ku + BED.pu)
}

/** How proud the stone stands at bed coordinate `b`: 0 in a parting, up to 1 on a hard bed's nose. */
export function bedRelief(b: number): number {
  const id = Math.floor(b), f = b - id, x = f * 2 - 1
  const hard = 0.5 + 0.5 * Math.sin(id * BED.hardK + BED.hardP)
  return (1 - x * x * x * x) * (0.45 + 0.55 * hard)
}

/** Soft ridges, 0..1: the crest lines of `noise3`, for the edges between a stone's hollows. */
function ridge3(x: number, y: number, z: number, seed: number): number {
  const r = 1 - Math.abs(noise3(x, y, z, seed))
  return r * r
}

/**
 * Weathering for a standing stone, as a `LoftOptions.warp`: each point moves level, toward or
 * away from the axis through (`cx`, `cz`), by broad lobes, soft ridges and finer pitting.
 * Heights never change, so a formation keeps its stated top.
 */
function weather(seed: number, cx: number, cz: number, amount: number, grain = 1): (p: V3) => V3 {
  return p => {
    const x = p[0] * grain, y = p[1] * grain, z = p[2] * grain
    const lobes = fbm3(x * 0.42, y * 0.3, z * 0.42, seed, 3) + 0.6 * noise3(x * 0.17, y * 0.21, z * 0.17, seed + 23)
    const crags = ridge3(x * 0.8, y * 0.5, z * 0.8, seed + 57) - 0.55
    const pits = fbm3(x * 1.7, y * 1.5, z * 1.7, seed + 91, 2)
    const k = 1 + amount * (lobes + 0.45 * crags + 0.2 * pits)
    return [cx + (p[0] - cx) * k, p[1], cz + (p[2] - cz) * k]
  }
}

/**
 * A smooth curve through `points`, `steps` spans to each of theirs. Radius and height are each
 * a cubic whose slope at a point is the harmonic mean of the slopes either side, and level
 * where they change sign, so the curve never overshoots a point: a thin collar swells and
 * returns without folding back over itself.
 */
function smoothProfile(points: readonly LathePoint[], steps: number): LathePoint[] {
  const n = points.length
  const slopes = (get: (p: LathePoint) => number): number[] => points.map((_, i) => {
    if (i === 0) return get(points[1]) - get(points[0])
    if (i === n - 1) return get(points[n - 1]) - get(points[n - 2])
    const before = get(points[i]) - get(points[i - 1]), after = get(points[i + 1]) - get(points[i])
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after)
  })
  const mr = slopes(p => p.r), my = slopes(p => p.y)
  const hermite = (a: number, b: number, ma: number, mb: number, t: number): number => {
    const t2 = t * t, t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * a + (t3 - 2 * t2 + t) * ma + (-2 * t3 + 3 * t2) * b + (t3 - t2) * mb
  }
  const out: LathePoint[] = []
  for (let i = 0; i < n - 1; i++) {
    const b = points[i], c = points[i + 1]
    for (let s = 0; s < steps; s++) {
      const t = s / steps
      out.push({
        r: Math.max(0.02, hermite(b.r, c.r, mr[i], mr[i + 1], t)),
        y: hermite(b.y, c.y, my[i], my[i + 1], t),
        c: mixc(b.c, c.c, t),
        glow: (b.glow ?? 0) + ((c.glow ?? 0) - (b.glow ?? 0)) * t,
        gloss: (b.gloss ?? 0) + ((c.gloss ?? 0) - (b.gloss ?? 0)) * t,
      })
    }
  }
  out.push({ ...points[n - 1] })
  return out
}

// ---------------------------------------------------------------------------------------
// The reef's formations & per-biome palettes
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
  seaMushroom: 8,
  anemoneCrown: 9,
  crystalCluster: 10,
  hydroChimney: 11,
} as const
export const REEF_KIND_COUNT = 12
/** Kinds drawn in rock; the rest are coral, mushrooms, crystals, anemones, and chimneys with living glow. */
export const reefKindIsRock = (kind: number): boolean => kind === REEF_KIND.rockSpire || kind === REEF_KIND.boulderCluster

/**
 * Which light a kind carries (bioGlow.ts): rock has none, a mushroom glows from its gills, a
 * crystal or chimney from inside the stone, and every coral and anemone from its polyps.
 */
export type ReefFamily = 'rock' | 'polyp' | 'fungal' | 'mineral'
export const reefKindFamily = (kind: number): ReefFamily =>
  reefKindIsRock(kind) ? 'rock'
    : kind === REEF_KIND.seaMushroom ? 'fungal'
      : kind === REEF_KIND.crystalCluster || kind === REEF_KIND.hydroChimney ? 'mineral'
        : 'polyp'

/** Tallest point of each kind above the seabed, metres before scale. Layout keeps it under the sea. */
export const REEF_KIND_HEIGHT: readonly number[] = [10.2, 3.2, 3.4, 4.8, 4.6, 11.8, 3.9, 2.0, 4.6, 3.0, 5.8, 6.4]

export interface ReefPalette {
  rock: readonly [RGB, RGB, RGB]
  table: readonly [RGB, RGB, RGB, RGB] // stem, shelf, rim, dish
  stag: readonly [RGB, RGB, RGB]       // root, mid, tip
  tube: readonly [RGB, RGB, RGB]       // foot, crest, throat
  tubeBase: readonly [RGB, RGB]
  arch: readonly [RGB, RGB, RGB]       // rock, crust, crown
  fan: readonly [RGB, RGB, RGB]        // stem, web, tip
  brain: readonly [RGB, RGB]           // valley, crest
  mushroom: readonly [RGB, RGB, RGB, RGB] // stem, cap, rim, gill
  anemone: readonly [RGB, RGB, RGB]    // base, stalk, bulb
  crystal: readonly [RGB, RGB, RGB]    // rock, shaft, tip
  chimney: readonly [RGB, RGB, RGB]    // crust, collar, throat
}

const ARCHIPELAGO_PAL: ReefPalette = {
  rock: [rgb(0x1b2229), rgb(0x3b4854), rgb(0x6e838c)],
  table: [rgb(0x7a3428), rgb(0xff5e42), rgb(0xffcb74), rgb(0xd93c4e)],
  stag: [rgb(0x7c2d18), rgb(0xff6a2b), rgb(0xffe578)],
  tube: [rgb(0x5c1f74), rgb(0xff6be0), rgb(0x8a3dff)],
  tubeBase: [rgb(0x1b3740), rgb(0x2a666d)],
  arch: [rgb(0x323b46), rgb(0xb04e7a), rgb(0xff9470)],
  fan: [rgb(0x4e1e68), rgb(0xd938a8), rgb(0xffab4a)],
  brain: [rgb(0x264416), rgb(0xdcf252)],
  mushroom: [rgb(0x1e4a52), rgb(0x268896), rgb(0x58f4e8), rgb(0xff84c8)],
  anemone: [rgb(0x3d1c4a), rgb(0xe85a98), rgb(0x6effe8)],
  crystal: [rgb(0x223642), rgb(0x2aa8c8), rgb(0x9afff6)],
  chimney: [rgb(0x2a353e), rgb(0x5c7c88), rgb(0x4cf4e0)],
}

const MIRE_PAL: ReefPalette = {
  rock: [rgb(0x1b2216), rgb(0x344226), rgb(0x5a6e42)],
  table: [rgb(0x38244a), rgb(0x683892), rgb(0xb8ff4a), rgb(0x462c6e)],
  stag: [rgb(0x2c4220), rgb(0x58a842), rgb(0xc8ff64)],
  tube: [rgb(0x2b1b52), rgb(0x9a4eff), rgb(0x54ff9e)],
  tubeBase: [rgb(0x1d2b18), rgb(0x324b28)],
  arch: [rgb(0x252c1e), rgb(0x523b7a), rgb(0x8cf468)],
  fan: [rgb(0x3e1e5c), rgb(0xa84ae6), rgb(0x84ff6a)],
  brain: [rgb(0x1e2c14), rgb(0x8aff58)],
  mushroom: [rgb(0x2d2448), rgb(0x5e2c94), rgb(0xa4ff54), rgb(0x58ff9a)],
  anemone: [rgb(0x281e3c), rgb(0x9048d6), rgb(0x9eff5a)],
  crystal: [rgb(0x1f2a1d), rgb(0x548c62), rgb(0xb4ff78)],
  chimney: [rgb(0x232d1c), rgb(0x465c34), rgb(0x7eff5c)],
}

const ALPINE_PAL: ReefPalette = {
  rock: [rgb(0x222934), rgb(0x465466), rgb(0x7c90a4)],
  table: [rgb(0x203a4e), rgb(0x347ca2), rgb(0x7ef2ff), rgb(0x285a7a)],
  stag: [rgb(0x1e3c48), rgb(0x3696b4), rgb(0x92f8ff)],
  tube: [rgb(0x1e2c5c), rgb(0x4892ff), rgb(0x72ffe8)],
  tubeBase: [rgb(0x1c2c38), rgb(0x2c4c5e)],
  arch: [rgb(0x2a3544), rgb(0x3b6890), rgb(0x7ae2ff)],
  fan: [rgb(0x223258), rgb(0x4884d6), rgb(0x8cf8ff)],
  brain: [rgb(0x183440), rgb(0x58e4d8)],
  mushroom: [rgb(0x213646), rgb(0x2e648c), rgb(0x7cefff), rgb(0x4cf2b8)],
  anemone: [rgb(0x1c2c44), rgb(0x468ad8), rgb(0x9efeff)],
  crystal: [rgb(0x243442), rgb(0x3a94e0), rgb(0xb8faff)],
  chimney: [rgb(0x26323e), rgb(0x4a687c), rgb(0x64ecff)],
}

const BADLANDS_PAL: ReefPalette = {
  rock: [rgb(0x381d18), rgb(0x723224), rgb(0xb06244)],
  table: [rgb(0x66221c), rgb(0xd44e32), rgb(0xffb458), rgb(0x9c282a)],
  stag: [rgb(0x5e2418), rgb(0xe46834), rgb(0xffdb6e)],
  tube: [rgb(0x562428), rgb(0xe65c44), rgb(0x4ae8d2)],
  tubeBase: [rgb(0x38201b), rgb(0x5c362c)],
  arch: [rgb(0x4a241c), rgb(0xb44c34), rgb(0xffa65e)],
  fan: [rgb(0x5c1e2a), rgb(0xda4a48), rgb(0xffcf6a)],
  brain: [rgb(0x3c2214), rgb(0xffc04c)],
  mushroom: [rgb(0x48221e), rgb(0xb03c2c), rgb(0xffc45e), rgb(0x54f0d8)],
  anemone: [rgb(0x4a1d28), rgb(0xd84e58), rgb(0xffcf6a)],
  crystal: [rgb(0x3e2620), rgb(0xd4842c), rgb(0xffe06e)],
  chimney: [rgb(0x3c221a), rgb(0x88422c), rgb(0xff9a38)],
}

const DESERT_PAL: ReefPalette = {
  rock: [rgb(0x46301c), rgb(0x8a5e34), rgb(0xc89a64)],
  table: [rgb(0x6a4420), rgb(0x2e9a92), rgb(0xffe070), rgb(0xc8742a)],
  stag: [rgb(0x68421c), rgb(0xd48c32), rgb(0xffe880)],
  tube: [rgb(0x1f5256), rgb(0x40d8c8), rgb(0xffc454)],
  tubeBase: [rgb(0x383224), rgb(0x524c34)],
  arch: [rgb(0x543c24), rgb(0x2b8882), rgb(0xffd06a)],
  fan: [rgb(0x562e42), rgb(0xd87c4a), rgb(0x6cf6e0)],
  brain: [rgb(0x284a3e), rgb(0xf4d454)],
  mushroom: [rgb(0x4a3420), rgb(0x2e8280), rgb(0xffd466), rgb(0x68f8e6)],
  anemone: [rgb(0x4a2c24), rgb(0xe07842), rgb(0x74fce8)],
  crystal: [rgb(0x423624), rgb(0x34a89e), rgb(0x9effec)],
  chimney: [rgb(0x443222), rgb(0x7e5e3c), rgb(0xffc24a)],
}

const ICE_PAL: ReefPalette = {
  rock: [rgb(0x243444), rgb(0x526e84), rgb(0x9ab8cc)],
  table: ALPINE_PAL.table,
  stag: ALPINE_PAL.stag,
  tube: ALPINE_PAL.tube,
  tubeBase: [rgb(0x223646), rgb(0x3c5c74)],
  arch: ALPINE_PAL.arch,
  fan: ALPINE_PAL.fan,
  brain: ALPINE_PAL.brain,
  mushroom: ALPINE_PAL.mushroom,
  anemone: ALPINE_PAL.anemone,
  crystal: ALPINE_PAL.crystal,
  chimney: ALPINE_PAL.chimney,
}

const OBSIDIAN_PAL: ReefPalette = {
  rock: [rgb(0x12101a), rgb(0x262036), rgb(0x4a3e60)],
  table: [rgb(0x241634), rgb(0x8c287a), rgb(0xff64d4), rgb(0x42185c)],
  stag: [rgb(0x2a1430), rgb(0xc4369a), rgb(0x64f2ff)],
  tube: [rgb(0x221038), rgb(0xe048ff), rgb(0x58efff)],
  tubeBase: [rgb(0x161224), rgb(0x2a2040)],
  arch: [rgb(0x1a1524), rgb(0x7c2a78), rgb(0x5ceeff)],
  fan: [rgb(0x261238), rgb(0xd43cb2), rgb(0x70f8ff)],
  brain: [rgb(0x18142e), rgb(0xe664ff)],
  mushroom: [rgb(0x1e1632), rgb(0x6c2484), rgb(0xff6ad8), rgb(0x54f2ff)],
  anemone: [rgb(0x24122c), rgb(0xc8389c), rgb(0x64f4ff)],
  crystal: [rgb(0x181426), rgb(0x9c38d8), rgb(0xff84e8)],
  chimney: [rgb(0x181420), rgb(0x38284a), rgb(0xff5a2c)],
}

const REEF_PALETTES: readonly ReefPalette[] = [
  OBSIDIAN_PAL,     // 0 volcanic
  DESERT_PAL,       // 1 desert
  ALPINE_PAL,       // 2 alpine
  ARCHIPELAGO_PAL,  // 3 archipelago
  ICE_PAL,          // 4 ice
  OBSIDIAN_PAL,     // 5 obsidian
  BADLANDS_PAL,     // 6 badlands
  ALPINE_PAL,       // 7 moon
  MIRE_PAL,         // 8 swamp (Mire)
]

export function reefPaletteFor(look: number): ReefPalette {
  return REEF_PALETTES[Math.max(0, Math.min(8, Math.round(look)))] ?? ARCHIPELAGO_PAL
}

/** How finely a pinnacle is drawn: rings up it, points round it. */
interface Fineness { rings: number; seg: number }

/**
 * A weathered, bedded rock pinnacle from 2.8 m under the bed to `h`, leaning by `lean` at its
 * tip. One welded skin: soft flutes that twist as they climb, ledges where harder beds stand
 * proud, lobes and pitting from `weather`, and a rounded crown. Returns 12 guide rings, foot
 * to tip, for anything that wants to stand on it.
 */
function pinnacle(b: SolidBuilder, d: Dice, x: number, z: number, h: number, r0: number, lean: V3, cols: readonly [RGB, RGB, RGB], fine: Fineness): { rings: Ring[]; wrap: (from: number, to: number, count: number) => V3[] } {
  const n = fine.rings, seg = fine.seg
  const flutes = d.i(3, 5), phase = d.f(0, TAU), twist = d.f(-2.1, 2.1), wob = d.f(0, TAU), tipBias = d.f(0, TAU)
  const seed = d.i(1, 0x7fffffff), bedPhase = d.f(0, TAU)
  const at = (t: number): V3 => [x + lean[0] * t * t, -2.8 + (h + 2.8) * t, z + lean[2] * t * t]
  // An uneven taper: shoulders where a harder mass has held, necks where a softer one went.
  const beds = (t: number): number => 1 + 0.1 * Math.sin(t * 8.5 + bedPhase + 1.3 * Math.sin(t * 5.1 + wob)) - 0.2 * smooth(0.25, 1, t) * t
  // The crown closes as a dome, not a cut end.
  const crown = (t: number): number => (t > 0.9 ? Math.sqrt(Math.max(0.01, 1 - ((t - 0.9) / 0.1) ** 2)) : 1)
  const radius = (t: number): number => Math.max(0.05, r0 * (0.1 + 0.9 * (1 - t) ** 1.15) * beds(t) * (1 + 0.08 * Math.sin(t * 7 + wob)) * crown(t))
  const colour = (t: number): RGB => (t < 0.42 ? mixc(cols[0], cols[1], t / 0.42) : mixc(cols[1], cols[2], (t - 0.42) / 0.58))
  const pts: V3[] = []
  for (let i = 0; i <= n; i++) pts.push(at(i / n))
  const rings = pathRings(pts, t => ({ r: radius(t), c: colour(t), gloss: 1 }))
  const rough = weather(seed, x, z, 0.36)
  b.loft(rings, seg, {
    // Flutes fade toward the crown, where a spire weathers round.
    radial: (a, i) => {
      const t = i / n, deep = 1 - 0.6 * smooth(0.6, 1, t)
      // Buttresses stand as rounded ribs with narrower gullies between them.
      const rib = Math.cos(flutes * a + phase + t * twist)
      return 1 + deep * (0.2 * rib * (1.35 - 0.35 * rib * rib) + 0.09 * Math.cos((flutes * 2 + 1) * a - phase + t * 1.4) + 0.06 * Math.cos(2 * a + tipBias + t * 2.2))
    },
    warp: (p, i) => {
      // The lean moves the axis with height; weather about where the axis is at this ring.
      const o = rings[i].o, q = rough([p[0] - o[0] + x, p[1], p[2] - o[2] + z])
      const w: V3 = [q[0] + o[0] - x, q[1], q[2] + o[2] - z]
      // Ledges, cut level about the axis: hard beds stand proud of the partings between them.
      const ledge = 1 + 0.08 * (bedRelief(bedCoord(w[0], w[1], w[2])) - 0.55)
      // The buried foot stays plain: nothing sees it, and a plain ring cannot fold.
      return lerp3(p, [o[0] + (w[0] - o[0]) * ledge, w[1], o[2] + (w[2] - o[2]) * ledge], smooth(-2.8, -1.4, p[1]))
    },
    paint: (i, k) => {
      const t = i / n, a = (k / seg) * TAU
      const rib = Math.cos(flutes * a + phase + t * twist)
      // Ribs catch the light, gullies and the foot keep the dark.
      const lit = mixc(rings[i].c, cols[2], Math.max(0, rib) * 0.22)
      return { c: mul(mixc(lit, cols[0], Math.max(0, -rib) * 0.3), 0.74 + 0.26 * smooth(-0.5, 2.5, rings[i].o[1])) }
    },
  })
  // Twelve guide rings on the same axis, as the old coarse pinnacle had.
  const guides = pathRings(Array.from({ length: 12 }, (_, i) => at(i / 11)), t => ({ r: radius(t), c: colour(t) }))
  // A wrap round a stretch of the skin as drawn, `from` to `to` up the pinnacle (0..1).
  const wrap = (from: number, to: number, count: number): V3[] => {
    const lo = Math.round(from * n), hi = Math.round(to * n), mid = Math.round((lo + hi) / 2)
    return [...b.skinPoints(lo, count, 1.04), ...b.skinPoints(mid, count, 1.04), ...b.skinPoints(hi, count, 1.04)]
  }
  return { rings: guides, wrap }
}

/** Clustered weathered rock spires: a 10 m crag, leaning spurs and a low rock shoulder. */
function rockSpire(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const cols = pal.rock
  const main = pinnacle(b, d, 0, 0, d.f(9.2, 10.0), 3.1, [d.f(-0.7, 0.7), 0, d.f(-0.7, 0.7)], cols, { rings: 56, seg: 32 })
  b.hull(main.wrap(0, 0.55, 9))
  b.hull([...main.wrap(0.45, 0.82, 8), main.rings[11].o])
  const a1 = d.f(0, TAU), a2 = a1 + d.f(1.8, 2.8), a3 = a1 - d.f(1.7, 2.5)
  const second = pinnacle(b, d, Math.cos(a1) * 2.0, Math.sin(a1) * 2.0, d.f(5.4, 6.8), 1.9, [Math.cos(a1) * 0.9, 0, Math.sin(a1) * 0.9], cols, { rings: 40, seg: 26 })
  b.hull([...second.wrap(0.08, 0.75, 7), second.rings[11].o])
  const third = pinnacle(b, d, Math.cos(a2) * 1.85, Math.sin(a2) * 1.85, d.f(3.5, 4.7), 1.55, [Math.cos(a2) * 0.7, 0, Math.sin(a2) * 0.7], cols, { rings: 30, seg: 22 })
  b.hull([...third.wrap(0.08, 0.72, 6), third.rings[11].o])
  const fourth = pinnacle(b, d, Math.cos(a3) * 2.25, Math.sin(a3) * 2.25, d.f(2.1, 3.0), 1.4, [Math.cos(a3) * 0.5, 0, Math.sin(a3) * 0.5], cols, { rings: 24, seg: 20 })
  b.hull([...fourth.wrap(0.08, 0.72, 6), fourth.rings[11].o])
}

/**
 * One water-worn boulder, centred on `c` with half-axes `rx`, `ry`, `rz`: a welded skin with
 * broad uneven lobes, two or three flats where it parted along a joint (their edges long
 * since rounded off), bedding and pitting. It is fuller below its middle than a ball, so it
 * meets the bed as a standing stone and not as a ball resting on a point, and it starts well
 * under the bed so it cannot float on a slope. `wrap` gives points on the skin as drawn.
 */
function boulder(b: SolidBuilder, d: Dice, c: V3, rx: number, ry: number, rz: number, cols: readonly [RGB, RGB], fine: Fineness): { top: V3; wrap: (count: number) => V3[] } {
  const n = fine.rings, seg = fine.seg
  const seed = d.i(1, 0x7fffffff)
  const tilt = d.f(-0.22, 0.22), tiltAt = d.f(0, TAU)
  // Joint planes: unit normals and how far out each stands, as a share of the radius.
  const joints: { n: V3; h: number }[] = []
  const count = d.i(2, 3), turn = d.f(0, TAU)
  for (let j = 0; j < count; j++) {
    const a = turn + (j / count) * TAU + d.f(-0.5, 0.5), up = d.f(-0.1, 0.75)
    joints.push({ n: unit([Math.cos(a), up, Math.sin(a)]), h: d.f(0.8, 0.94) })
  }
  const foot = Math.max(Math.PI * 0.09, Math.acos(Math.min(1, (c[1] + 1.5) / ry)))
  const profile: LathePoint[] = []
  for (let i = 0; i < n; i++) {
    // From a foot well under the bed (a stone is not drawn where none can see it) to within
    // a hand of the crown: no flat top to see.
    const th = foot + (Math.PI * 0.985 - foot) * (i / (n - 1))
    const low = Math.cos(th) > 0
    profile.push({ r: Math.sin(th) ** (low ? 0.62 : 0.9) * rx, y: -Math.cos(th) * ry, c: mixc(cols[0], cols[1], i / (n - 1)), gloss: 1 })
  }
  const rings = lathe(profile, c, [0, 0, rz / rx], [1, 0, 0])
  const lim = 1.08
  const c0 = c[0], c1 = c[1], c2 = c[2]
  const invRx = 1 / rx, invRy = 1 / ry, invRz = 1 / rz
  const cosTilt = Math.cos(tiltAt), sinTilt = Math.sin(tiltAt)
  const tilt3 = tilt * 3
  const limSpan = lim - 0.7, invLimSpan = 1 / limSpan
  const warp = (p: V3): V3 => {
    // To the unit ball, shape it there, and back: the same stone whatever its three sizes.
    const qx0 = (p[0] - c0) * invRx, qy0 = (p[1] - c1) * invRy, qz0 = (p[2] - c2) * invRz
    const len = Math.sqrt(qx0 * qx0 + qy0 * qy0 + qz0 * qz0)
    if (len < 0.08) return p
    const invLen = 1 / len
    const dx = qx0 * invLen, dy = qy0 * invLen, dz = qz0 * invLen
    let k = 1 + 0.22 * fbm3(dx * 1.15 + 3.1, dy * 1.15, dz * 1.15 - 1.7, seed, 4)
    k += 0.09 * (ridge3(dx * 2.1, dy * 2.1 + tilt3 * (dx * cosTilt + dz * sinTilt), dz * 2.1, seed + 211) - 0.55)
    for (let ji = 0; ji < joints.length; ji++) {
      const jt = joints[ji], jn = jt.n
      const facing = dx * jn[0] + dy * jn[1] + dz * jn[2]
      if (facing <= 0.05) continue
      // The stone ends at the joint plane where that is nearer than its own skin, blended
      // over a wide band so the edge of the flat is a rounded shoulder.
      const cut = jt.h / facing, w = 0.45
      const t = clamp01(0.5 + (cut - k) * (1 / (2 * w)))
      k = cut + (k - cut) * t - w * t * (1 - t)
    }
    const lk = len * k
    const qx = dx * lk, qz = dz * lk
    let qy = dy * lk
    // Lobes may not lift the crown past its stated height: ease it under a ceiling.
    if (qy > 0.7) qy = 0.7 + limSpan * (1 - Math.exp(-(qy - 0.7) * invLimSpan))
    const ox = c0 + qx * rx, oy = c1 + qy * ry, oz = c2 + qz * rz
    // Ledges, cut level about the stone's own axis: hard beds stand proud of their partings.
    const ledge = 1 + 0.06 * (bedRelief(bedCoord(ox, oy, oz)) - 0.55)
    return [c0 + (ox - c0) * ledge, oy, c2 + (oz - c2) * ledge]
  }
  b.loft(rings, seg, {
    warp,
    paint: (i, k, pos) => {
      let at = pos
      if (!at) {
        const a = (k / seg) * TAU
        const g = rings[i]
        at = warp([g.o[0] + g.v[0] * Math.sin(a) * g.r, g.o[1], g.o[2] + g.u[2] * Math.cos(a) * g.r])
      }
      // How far the skin stands out from the plain stone here: hollows hold the dark.
      const ux = (at[0] - c0) * invRx, uy = (at[1] - c1) * invRy, uz = (at[2] - c2) * invRz
      const out = Math.sqrt(ux * ux + uy * uy + uz * uz)
      const hollow = smooth(1.02, 0.8, out)
      // Paler toward the crown, darker in hollows and where the stone meets the bed.
      const tone = mixc(cols[0], cols[1], clamp01((uy + 1) * 0.4 + 0.1 - hollow * 0.3))
      return { c: mul(tone, (0.72 + 0.28 * smooth(-0.4, 1.4, at[1])) * (1 - 0.22 * hollow)) }
    },
  })
  const pick = [Math.round((n - 1) * 0.12), Math.round((n - 1) * 0.36), Math.round((n - 1) * 0.58), Math.round((n - 1) * 0.8)]
  const top = warp(rings[n - 1].o)
  return { top, wrap: count => [...pick.flatMap(i => b.skinPoints(i, count)), top] }
}

/** A smooth living dome: rings from foot to crown. */
function blob(b: SolidBuilder, d: Dice, c: V3, rx: number, ry: number, rz: number, cols: readonly [RGB, RGB], opt: { glow?: number } = {}): Ring[] {
  const n = 7
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU)
  const profile: LathePoint[] = []
  for (let i = 0; i < n; i++) {
    const th = Math.PI * (0.09 + 0.85 * (i / (n - 1)))
    profile.push({ r: Math.sin(th) * rx, y: -Math.cos(th) * ry, c: mixc(cols[0], cols[1], i / (n - 1)), glow: opt.glow })
  }
  const rings = lathe(profile, c, [0, 0, rz / rx], [1, 0, 0])
  b.loft(rings, 14, {
    radial: (a, i) => 1 + 0.13 * Math.cos(3 * a + p1 + i * 0.5) + 0.09 * Math.cos(5 * a - p2 - i * 0.8),
  })
  return rings
}

/** A weathered outcrop of four bedded, water-worn stones. */
function boulderCluster(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const cols: readonly [RGB, RGB] = [pal.rock[0], pal.rock[2]]
  const a = d.f(0, TAU)
  b.hull(boulder(b, d, [0, 0.35, 0], 2.7, 2.55, 2.4, cols, { rings: 38, seg: 48 }).wrap(9))
  b.hull(boulder(b, d, [Math.cos(a) * 2.2, -0.1, Math.sin(a) * 2.2], 1.75, 1.7, 1.65, cols, { rings: 28, seg: 36 }).wrap(6))
  b.hull(boulder(b, d, [Math.cos(a + 2.2) * 2.0, -0.1, Math.sin(a + 2.2) * 2.0], 1.55, 1.75, 1.45, cols, { rings: 28, seg: 36 }).wrap(6))
  b.hull(boulder(b, d, [Math.cos(a + 4.1) * 2.35, -0.3, Math.sin(a + 4.1) * 2.35], 1.35, 1.4, 1.3, cols, { rings: 24, seg: 32 }).wrap(6))
}

/**
 * One coral table: a flared buttress stem that expands into a scalloped dished plate with a
 * thick rolled rim. The profile ends in the dish, so the top is a recessed face, not an open hole.
 */
function plate(b: SolidBuilder, d: Dice, origin: V3, k: number, cols: readonly [RGB, RGB, RGB, RGB], axis: V3 = [0, 1, 0], stem = 2.4, organ = 0): Ring[] {
  const [stemC, shelf, rim, dish] = cols
  const f = frameFor(axis, [0, 0, 1])
  const profile: LathePoint[] = [
    { r: 0.78 * k, y: -stem * k, c: stemC },
    { r: 0.50 * k, y: -stem * 0.58 * k, c: stemC },
    { r: 0.42 * k, y: -stem * 0.28 * k, c: mixc(stemC, shelf, 0.25) },
    { r: 0.52 * k, y: -0.38 * k, c: mixc(stemC, shelf, 0.55) },
    { r: 1.15 * k, y: -0.14 * k, c: shelf, glow: 0.06 },
    { r: 2.02 * k, y: -0.02 * k, c: shelf, glow: 0.3 },
    { r: 2.28 * k, y: 0.06 * k, c: rim, glow: 0.62 },
    { r: 2.22 * k, y: 0.16 * k, c: rim, glow: 0.7 },
    { r: 1.92 * k, y: 0.15 * k, c: mixc(rim, dish, 0.5), glow: 0.42 },
    { r: 1.0 * k, y: 0.06 * k, c: dish, glow: 0.12 },
    { r: 0.3 * k, y: 0.02 * k, c: dish },
  ]
  const rings = lathe(profile, origin, f.u, f.v)
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU), lobes = d.i(5, 7)
  b.loft(rings, 24, {
    // The lower root stays broad; the plate edge ruffles into organic scalloped coral lobes.
    radial: (a, i) => (i < 3 ? 1 : 1 + 0.08 * Math.cos(lobes * a + p1) + 0.04 * Math.cos(11 * a + p2) + 0.025 * Math.cos(19 * a + p1) + (i === 5 ? 0.03 * Math.cos(24 * a) : 0)),
    // Polyps crowd the plate's edge; a ripple climbs the stem and spreads to the rim.
    bio: { style: 1, organ },
  })
  return rings
}

/** Tiered table coral: three deeply rooted cascading plates. */
function tableCoral(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const a = d.f(0, TAU)
  const low = plate(b, d, [0, 1.75, 0], 1, pal.table, [d.f(-0.07, 0.07), 1, d.f(-0.07, 0.07)], 4.95)
  const high = plate(b, d, [Math.cos(a) * 1.05, 2.85, Math.sin(a) * 1.05], 0.68, pal.table, [Math.cos(a) * 0.12, 1, Math.sin(a) * 0.12], 8.9, 0.1)
  const small = plate(b, d, [Math.cos(a + 2.3) * 1.1, 1.05, Math.sin(a + 2.3) * 1.1], 0.54, pal.table, [Math.cos(a + 2.3) * 0.15, 1, Math.sin(a + 2.3) * 0.15], 7.9, 0.2)
  // Two wraps a plate: its stem, and the dished plate itself. One wrap from the stem's foot to
  // the rim was a cone that filled the open water under the plate, so a vehicle met it a metre
  // out from the stem it could see.
  for (const p of [low, high, small]) {
    b.hull([...ringPoints(p[1], 6, 1.1), ...ringPoints(p[2], 6, 1.1), ...ringPoints(p[3], 6, 1.1)])
    b.hull([...ringPoints(p[3], 8), ...ringPoints(p[4], 10), ...ringPoints(p[5], 12), ...ringPoints(p[6], 12, 1.04), ...ringPoints(p[7], 12, 1.04)])
  }
}

/** Branching staghorn coral: smooth embedded crotches and blunt bioluminescent polyp tips. */
function staghornCoral(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const [root, mid, tip] = pal.stag
  let branch = 0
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
        glow: last ? 0.1 + 0.7 * Math.min(1, t * t * 1.2) : 0.04 + 0.1 * t,
      }
    })
    // A ripple climbs trunk, limb, then tip; each branch a shade late, so the tips do not flash as one.
    const delay = ((branch++ * 0.618) % 1) * 0.08
    b.loft(rings, level === 0 ? 10 : 8, { bio: { along: i => (level + i / (pts.length - 1)) / 3, organ: delay, style: 0.85 } })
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
  // A side limb leaves the trunk's own flank just above the bed. (It used to rise from the sand
  // 0.45 m beside the trunk, and read as a broken-off piece lying by it: issue 710 review.)
  const a = d.f(0, TAU)
  grow([Math.cos(a) * 0.12, -0.35, Math.sin(a) * 0.12], unit([Math.cos(a) * 0.85, 1, Math.sin(a) * 0.85]), 1.35, 0.3, 1)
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
  b.loft(rings, 20, {
    radial: (a, i) => (i <= 7 ? 1 + (0.045 + 0.013 * i) * Math.cos(flutes * a + phase) : 1),
    // The throat glows whole; a ripple climbs the wall, rolls over the lip and goes down inside.
    bio: { style: 0.25, organ: (phase / TAU) * 0.3 },
  })
  return rings
}

/** A stand of six trumpets of different heights leaning out of one deep-bedded mound. */
function tubeCoral(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const cols = pal.tube
  const mound = blob(b, d, [0, -0.6, 0], 1.75, 1.25, 1.75, pal.tubeBase)
  b.hull([...ringPoints(mound[1], 8), ...ringPoints(mound[3], 8), mound[6].o])
  const turn = d.f(0, TAU)
  for (let k = 0; k < 6; k++) {
    const a = turn + (k / 6) * TAU + d.f(-0.3, 0.3)
    const off = k === 0 ? 0 : d.f(0.6, 1.15)
    const h = k === 0 ? 4.2 : d.f(1.8, 3.55)
    const lean = k === 0 ? 0.14 : d.f(0.35, 0.85)
    const base: V3 = [Math.cos(a) * off, -1.8, Math.sin(a) * off]
    const top: V3 = [Math.cos(a) * (off + lean), h, Math.sin(a) * (off + lean)]
    const radius = k === 0 ? 0.46 : d.f(0.3, 0.42)
    b.brushStems.push({ base, top, radius })
    const rings = trumpet(b, d, base, top, radius, cols)
    // A wrap for each trumpet. One wrap round the five outer ones filled the water between
    // them and capped the stand with a lid a vehicle could rest on above the open throats.
    b.hull([...ringPoints(rings[0], 6), ...ringPoints(rings[3], 6), ...ringPoints(rings[6], 6)])
  }
}

/**
 * A reef arch to drive through: 12 m clear between the feet and 7 m under the crown at scale
 * one, grown over with plates and trumpets. Its span runs along local X, so the way through
 * is along Z. The physics gets one wrap per stretch of the arch, never one across the gap.
 */
function coralArch(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const [rock, crust, crown] = pal.arch
  const n = 20, halfSpan = 8.2, rise = 8.6
  const p1 = d.f(0, TAU), p2 = d.f(0, TAU), sway = d.f(-0.8, 0.8)
  const curve = (t: number): V3 => {
    const th = t * Math.PI
    const s = Math.max(0, Math.sin(th))
    return [-halfSpan * Math.cos(th), -3 + (rise + 3) * s ** 0.72, sway * Math.sin(th * 2) + 0.5 * Math.sin(th * 3 + p1)]
  }
  const pts: V3[] = []
  for (let i = 0; i <= n; i++) pts.push(curve(i / n))
  const paintAt = (t: number): PathPaint => {
    const s = Math.sin(t * Math.PI)
    return {
      r: (2.25 - 1.0 * s) * (1 + 0.1 * Math.sin(t * n * 1.7 + p1)),
      c: s < 0.5 ? mixc(rock, crust, s * 2) : mixc(crust, crown, (s - 0.5) * 2),
      glow: 0.08 + 0.3 * s,
    }
  }
  // Guide rings for the wraps and the growth; the skin itself is drawn three times as fine.
  const rings = pathRings(pts, t => paintAt(t), 1, [0, 0, 1])
  const FINE = 3, m = n * FINE
  const finePts: V3[] = []
  for (let i = 0; i <= m; i++) finePts.push(curve(i / m))
  const seed = d.i(1, 0x7fffffff)
  b.loft(pathRings(finePts, t => paintAt(t), 1, [0, 0, 1]), 22, {
    radial: (a, i) => {
      const u = i / FINE
      return 1 + 0.16 * Math.cos(3 * a + p2 + u * 0.9) + 0.1 * Math.cos(5 * a - p1 - u * 1.7) + 0.05 * fbm3(Math.cos(a) * 1.6 + u * 0.8, Math.sin(a) * 1.6, u * 0.55, seed, 2)
    },
    // Both feet to the crown.
    bio: { along: i => Math.sin((i / m) * Math.PI), style: 1 },
  })
  for (let i = 0; i < n; i += 2) b.hull([...ringPoints(rings[i], 6, 1.05), ...ringPoints(rings[i + 1], 6, 1.05), ...ringPoints(rings[i + 2], 6, 1.05)])
  // Growth on the crown and shoulders: tables on the outside of the curve, trumpets on top.
  const cols = pal.tube
  for (const i of [5, 14]) {
    const g = rings[i], out = unit([g.o[0], g.o[1] + 3, 0])
    const shelf = plate(b, d, add(g.o, mul(out, g.r + 0.6)), d.f(0.55, 0.75), pal.table, out, 1.6)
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
function fanCoral(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const [stemC, webC, tipC] = pal.fan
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
    // By height, so a ripple rises through the whole fan and not branch by branch.
    b.loft(rings, seg, { bio: { along: i => Math.max(0, Math.min(1, (rings[i].o[1] + 0.35) / 3.9)), style: 0.9 } })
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

/** Meandering labyrinth brain coral dome: recessed valleys and glowing ridges. */
function brainDome(b: SolidBuilder, d: Dice, c: V3, rx: number, ry: number, rz: number, cols: readonly [RGB, RGB]): Ring[] {
  const [valley, crest] = cols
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
      if (i === n - 1) return { c: crest, glow: 0.22 }
      const rg = ridgeAt((k / seg) * TAU, i)
      const t = i / (n - 1)
      return { c: mixc(valley, crest, rg), glow: 0.34 * rg * (0.25 + 0.75 * t) }
    },
    // Polyps along the ridges, over a faint glow of the ridge itself.
    bio: { style: 0.6 },
  })
  return rings
}

/** Brain coral: three grooved labyrinth domes. */
function brainCoral(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const a = d.f(0, TAU)
  const one = brainDome(b, d, [0, 0.05, 0], 1.95, 1.75, 1.85, pal.brain)
  const two = brainDome(b, d, [Math.cos(a) * 1.85, -0.2, Math.sin(a) * 1.85], 1.15, 1.15, 1.1, pal.brain)
  const three = brainDome(b, d, [Math.cos(a + 2.3) * 1.65, -0.28, Math.sin(a + 2.3) * 1.65], 0.95, 0.95, 0.95, pal.brain)
  b.hull([...ringPoints(one[1], 8), ...ringPoints(one[6], 10, 1.03), ...ringPoints(one[10], 8), one[13].o])
  b.hull([...ringPoints(two[2], 6), ...ringPoints(two[7], 8, 1.03), two[13].o])
  b.hull([...ringPoints(three[2], 6), ...ringPoints(three[7], 8, 1.03), three[13].o])
}

/**
 * Giant undersea mushroom cluster: three curving fluted stalks topped with scalloped flared
 * umbrella caps carrying luminous underside radial gills and glowing spotted edges.
 */
function seaMushroom(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const [stemC, capC, rimC, gillC] = pal.mushroom
  const seg = 20
  let caps = 0
  /** The cap's rings by zone: gills at the stem, mid gill, gills at the edge, rim, shoulder, upper cap, crown. */
  const CAP_ZONE = [1, 1.5, 2, 3, 4, 4.5, 5]
  const growShroom = (ox: number, oz: number, h: number, leanX: number, leanZ: number, capR: number, stemR: number, isMain: boolean): void => {
    // Each cap breathes a third of a cycle after the last.
    const capDelay = (caps++ * 0.37) % 1
    const foot: V3 = [ox, -1.8, oz]
    const neck: V3 = [ox + leanX, h - 0.55 * capR, oz + leanZ]
    const mid = add(lerp3(foot, neck, 0.5), [leanZ * 0.25, 0.1, -leanX * 0.25] as V3)
    const stemPts = bend(foot, mid, neck, 6)
    const stemRings = pathRings(stemPts, t => ({
      r: stemR * (1.28 - 0.55 * Math.sin(t * Math.PI * 0.75) + 0.14 * t * t),
      c: mixc(stemC, gillC, t * 0.35),
    }))
    // Zone 0 at the foot, rising short of the gills' 1 at the neck (`FungalInputs.zone`).
    b.loft(stemRings, 12, { creases: [0, 6], bio: { along: i => 0.65 * (i / 6) ** 2, organ: capDelay } })
    b.hull([...ringPoints(stemRings[0], 6, 1.06), ...ringPoints(stemRings[3], 6, 1.06), ...ringPoints(stemRings[6], 6, 1.08)])

    // Umbrella cap centered slightly below the neck top so stem and cap intersect solidly.
    const capAxis = unit([leanX * 0.22, h * 0.9, leanZ * 0.22])
    const f = frameFor(capAxis, [0, 0, 1])
    const origin: V3 = add(neck, mul(capAxis, -0.08 * capR))
    const profile: LathePoint[] = [
      { r: stemR * 0.65, y: 0.02 * capR, c: gillC },
      { r: capR * 0.62, y: 0.05 * capR, c: mixc(gillC, capC, 0.2) },
      { r: capR * 0.96, y: 0.08 * capR, c: mixc(gillC, rimC, 0.55) },
      { r: capR * 1.02, y: 0.22 * capR, c: rimC },
      { r: capR * 0.84, y: 0.42 * capR, c: mixc(capC, rimC, 0.45), glow: 0.06 },
      { r: capR * 0.52, y: 0.60 * capR, c: capC, glow: 0.06 },
      { r: capR * 0.18, y: 0.70 * capR, c: mixc(capC, rimC, 0.25), glow: 0.2 },
    ]
    const capRings = lathe(profile, origin, f.u, f.v)
    const p1 = d.f(0, TAU), p2 = d.f(0, TAU), lobes = d.i(6, 9)
    b.loft(capRings, seg, {
      creases: [0, 2, 3],
      radial: (a, i) => (i === 0 ? 1 : 1 + 0.065 * Math.cos(lobes * a + p1) + 0.03 * Math.cos(13 * a + p2)),
      paint: (i, k) => {
        const spot = 0.5 + 0.5 * Math.sin(k * 2.5 + i * 2.1 + p1) * Math.cos(k * 1.7 - i * 1.4 + p2)
        // The gills and rim are drawn by the glow from the zone; here glow marks only the cap's freckles.
        if (i >= 4 && spot > 0.72) return { c: rimC, glow: 0.85 }
        return undefined
      },
      bio: { along: i => CAP_ZONE[i], organ: capDelay, plane: { o: origin, u: f.u, v: f.v } },
    })
    b.hull([
      ...ringPoints(capRings[1], isMain ? 10 : 8, 1.04),
      ...ringPoints(capRings[3], isMain ? 10 : 8, 1.05),
      ...ringPoints(capRings[5], 8, 1.04),
      capRings[6].o,
    ])
  }

  const a1 = d.f(0, TAU), a2 = a1 + d.f(1.9, 2.7), a3 = a1 - d.f(1.8, 2.6)
  growShroom(0, 0, d.f(3.05, 3.4), d.f(-0.22, 0.22), d.f(-0.22, 0.22), d.f(1.55, 1.75), 0.34, true)
  growShroom(Math.cos(a1) * 1.55, Math.sin(a1) * 1.55, d.f(1.85, 2.25), Math.cos(a1) * 0.45, Math.sin(a1) * 0.45, d.f(0.95, 1.15), 0.24, false)
  growShroom(Math.cos(a2) * 1.35, Math.sin(a2) * 1.35, d.f(1.25, 1.55), Math.cos(a2) * 0.35, Math.sin(a2) * 0.35, d.f(0.72, 0.88), 0.19, false)
  void a3
}

/**
 * Giant undersea anemone crown: fleshy buried cushion sprouting outer and inner rings of thick
 * curving tentacles tipped with radiant bioluminescent bulbs.
 */
function anemoneCrown(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const [baseC, stalkC, bulbC] = pal.anemone
  const dome = blob(b, d, [0, -0.35, 0], 1.45, 0.92, 1.45, [baseC, stalkC])
  const growTentacle = (a: number, rOff: number, reach: number, h: number, r0: number): void => {
    const dx = Math.cos(a), dz = Math.sin(a)
    const p0: V3 = [dx * rOff, -0.25, dz * rOff]
    const p1: V3 = [dx * (rOff + reach * 0.38), h * 0.62, dz * (rOff + reach * 0.38)]
    const p2: V3 = [dx * (rOff + reach), h, dz * (rOff + reach)]
    const pts = [...bend(p0, p1, p2, 5), add(p2, mul(unit(sub(p2, p1)), r0 * 0.55))]
    const rings = pathRings(pts, (t, i) => {
      const tipSwelling = i >= 4 ? 1.18 : 1.0 - 0.38 * t
      const last = i === pts.length - 1
      return {
        r: Math.max(0.055, r0 * (last ? 0.5 : tipSwelling)),
        c: t < 0.55 ? mixc(baseC, stalkC, t / 0.55) : mixc(stalkC, bulbC, (t - 0.55) / 0.45),
        glow: t > 0.62 ? 0.25 + (t - 0.62) * 1.9 : 0.1 + 0.24 * t,
      }
    })
    // The arms take turns round the crown: a pulse climbs each one a moment after its neighbour.
    b.loft(rings, 8, { bio: { organ: (((a / TAU) % 1) + 1) % 1, style: 0 } })
  }
  const outerN = 9
  const turn = d.f(0, TAU)
  for (let i = 0; i < outerN; i++) {
    const a = turn + (i / outerN) * TAU + d.f(-0.14, 0.14)
    growTentacle(a, d.f(0.65, 0.85), d.f(1.25, 1.7), d.f(1.55, 2.25), d.f(0.16, 0.21))
  }
  const innerN = 5
  for (let i = 0; i < innerN; i++) {
    const a = turn + (i / innerN) * TAU + 0.32 + d.f(-0.12, 0.12)
    growTentacle(a, d.f(0.28, 0.45), d.f(0.75, 1.05), d.f(2.1, 2.75), d.f(0.15, 0.2))
  }
  void dome
}

/**
 * Bioluminescent deep-sea crystal cluster: a weathered dark mineral mound erupting in 6 canted
 * hexagonal quartz spires with glowing tips and internal fracture illumination.
 */
function crystalCluster(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const [rockC, shaftC, tipC] = pal.crystal
  // Weathered host rock; only the quartz that breaks out of it is cut in crisp facets.
  b.hull(boulder(b, d, [0, -0.5, 0], 1.8, 1.25, 1.8, [rockC, mixc(rockC, shaftC, 0.4)], { rings: 22, seg: 34 }).wrap(8))

  let prisms = 0
  const buildPrism = (ox: number, oz: number, leanX: number, leanZ: number, h: number, r0: number): void => {
    // Every spire charges on its own clock.
    const own = (prisms++ * 0.618) % 1
    const axis = unit([leanX, h, leanZ])
    const f = frameFor(axis, [0, 0, 1])
    const profile: LathePoint[] = [
      { r: r0, y: 0, c: rockC, glow: 0.1 },
      { r: r0 * 0.94, y: h * 0.68, c: shaftC, glow: 0.6 },
      { r: r0 * 0.82, y: h * 0.84, c: mixc(shaftC, tipC, 0.65), glow: 0.8 },
      { r: r0 * 0.22, y: h, c: tipC, glow: 0.9 },
    ]
    const rings = lathe(profile, [ox, -1.3, oz], f.u, f.v)
    b.loft(rings, 6, {
      flat: true,
      creases: [1, 2],
      paint: (i, k) => {
        // The light is the stone's own, from inside (`mineralGlow`): here glow only says how clear the facet is.
        const clear = (k % 2 === 0 ? 1 : 0.8)
        if (i >= 2) return { c: tipC, glow: 0.9 * clear }
        if (i === 1) return { c: mixc(shaftC, tipC, 0.45 * clear), glow: 0.75 * clear }
        return { c: mixc(rockC, shaftC, 0.35), glow: 0.5 * clear }
      },
      bio: { organ: own, style: 0 },
    })
    b.hull([
      ...ringPoints(rings[0], 6, 1.06),
      ...ringPoints(rings[1], 6, 1.06),
      ...ringPoints(rings[2], 6, 1.06),
      ...ringPoints(rings[3], 6, 1.06),
    ])
  }

  buildPrism(0, 0, d.f(-0.45, 0.45), d.f(-0.45, 0.45), d.f(6.2, 6.8), d.f(0.68, 0.8))
  const turn = d.f(0, TAU)
  for (let i = 0; i < 5; i++) {
    const a = turn + (i / 5) * TAU + d.f(-0.22, 0.22)
    const off = d.f(0.85, 1.45)
    buildPrism(Math.cos(a) * off, Math.sin(a) * off, Math.cos(a) * d.f(1.2, 2.3), Math.sin(a) * d.f(1.2, 2.3), d.f(3.4, 4.9), d.f(0.42, 0.56))
  }
}

/**
 * Tiered hydrothermal mineral chimney: a volcanic/calcite stack built up in smooth swells, with flared glowing
 * mineral collars and an incandescent deep vent throat flanked by side pipes.
 */
function hydroChimney(b: SolidBuilder, d: Dice, pal: ReefPalette): void {
  const [crustC, collarC, throatC] = pal.chimney
  const buildStack = (ox: number, oz: number, h: number, r0: number, isMain: boolean): void => {
    const axis = unit([d.f(-0.08, 0.08), 1, d.f(-0.08, 0.08)])
    const f = frameFor(axis, [0, 0, 1])
    // `gloss` is bare crust: all of it outside, none in the throat.
    const profile: LathePoint[] = [
      // Glow up to 0.75 is how much heat the crust's cracks let through; above 0.8 is the open throat.
      { r: r0 * 1.15, y: -1.8, c: crustC, glow: 0.2, gloss: 1 },
      { r: r0 * 0.92, y: h * 0.08, c: crustC, glow: 0.4, gloss: 1 },
      { r: r0 * 1.24, y: h * 0.27, c: collarC, glow: 0.5, gloss: 1 },
      { r: r0 * 0.78, y: h * 0.38, c: crustC, glow: 0.55, gloss: 1 },
      { r: r0 * 1.12, y: h * 0.6, c: collarC, glow: 0.6, gloss: 1 },
      { r: r0 * 0.68, y: h * 0.71, c: mixc(crustC, collarC, 0.4), glow: 0.65, gloss: 1 },
      { r: r0 * 0.88, y: h * 0.94, c: mixc(collarC, throatC, 0.6), glow: 0.75, gloss: 0.8 },
      // The lip is rolled over three rings, so the skin turns into the throat without a fold.
      { r: r0 * 0.81, y: h * 0.985, c: mixc(collarC, throatC, 0.8), glow: 0.82, gloss: 0.5 },
      { r: r0 * 0.68, y: h, c: throatC, glow: 0.9, gloss: 0.2 },
      { r: r0 * 0.56, y: h * 0.975, c: throatC, glow: 1 },
      { r: r0 * 0.48, y: h * 0.9, c: throatC, glow: 1 },
      { r: r0 * 0.38, y: h * 0.62, c: mixc(collarC, throatC, 0.8), glow: 1 },
    ]
    // Mineral builds up in swells, not in stacked rings: the profile is drawn as one curve.
    const STEPS = 4, lip = 8 * STEPS
    const rings = lathe(smoothProfile(profile, STEPS), [ox, 0, oz], f.u, f.v)
    const p1 = d.f(0, TAU), seed = d.i(1, 0x7fffffff)
    const rough = weather(seed, ox, oz, 0.1, 1.5)
    const seg = isMain ? 28 : 20
    // The outside is fluted and weathered; both ease away to nothing at the lip, so the rim
    // is round where it turns into the clean bore of the throat.
    const outside = (i: number): number => 1 - smooth(6 * STEPS, lip, i)
    b.loft(rings, seg, {
      radial: (a, i) => 1 + outside(i) * (0.09 * Math.cos(5 * a + p1 + (i / STEPS) * 0.9) + 0.03 * Math.cos(8 * a - i / STEPS)),
      warp: (p, i) => {
        const k = outside(i)
        return k > 0 ? lerp3(p, rough(p), k) : p
      },
      bio: { style: 1 },
    })
    const contactRows = profile.map((_, i) => i * STEPS)
    // Keep an extra sample either side of the broad lower collar, where wheeled vehicles hit.
    contactRows.splice(2, 0, 1.5 * STEPS)
    contactRows.splice(4, 0, 2.5 * STEPS)
    b.chimneyStackContact(contactRows)
    const nPts = isMain ? 8 : 6
    b.hull([...b.skinPoints(0, nPts, 1.04), ...b.skinPoints(2 * STEPS, nPts, 1.06), ...b.skinPoints(4 * STEPS, nPts, 1.06)])
    b.hull([...b.skinPoints(4 * STEPS, nPts, 1.06), ...b.skinPoints(6 * STEPS, nPts, 1.06), ...b.skinPoints(lip, nPts, 1.04)])
  }

  buildStack(0, 0, d.f(5.6, 6.2), 1.48, true)
  const a1 = d.f(0, TAU), a2 = a1 + d.f(2.0, 2.8)
  buildStack(Math.cos(a1) * 1.9, Math.sin(a1) * 1.9, d.f(3.0, 3.8), 0.94, false)
  buildStack(Math.cos(a2) * 1.75, Math.sin(a2) * 1.75, d.f(2.0, 2.7), 0.76, false)
}

const REEF_BUILDERS: readonly ((b: SolidBuilder, d: Dice, pal: ReefPalette) => void)[] = [
  rockSpire, boulderCluster, tableCoral, staghornCoral, tubeCoral, coralArch, fanCoral, brainCoral,
  seaMushroom, anemoneCrown, crystalCluster, hydroChimney,
]

/** The formation of `kind` for a world's reef `seed` and biome `look`. The same inputs always give the same shape. */
export function buildReefShape(kind: number, seed: number, look = 3): SolidMesh {
  const k = Math.max(0, Math.min(REEF_KIND_COUNT - 1, kind | 0))
  const pal = reefPaletteFor(look)
  const b = new SolidBuilder()
  REEF_BUILDERS[k](b, dice(hash2(k, 97, seed >>> 0)), pal)
  return b.build()
}
