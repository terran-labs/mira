import * as THREE from 'three/webgpu'

/**
 * Section lofts for the generated buggy body (R&D, rd/buggygen-sections).
 *
 * The body is a stack of stations along Z. Each station describes the right half of a closed
 * cross section; the left half is its mirror. Stations are blended along Z with Catmull-Rom,
 * as the jet's bodyRings does, and the outline within a station is either a superellipse
 * (Level A, a handful of editable numbers) or a polar curve of K radii about a centre
 * (Level B, fitted automatically). The skin is one grid; a role function tags each cell
 * (paint, accent, chrome, lamp, frame) or skips it to cut an opening.
 *
 * Frame: the game's, +X right, +Y up, -Z forward, metres. Imports `three`, not
 * `three/webgpu`, so the offline harness can run it in Node; the classes are the same.
 */

export type Role = 'paint' | 'accent' | 'chrome' | 'lamp' | 'frame' | 'trim'
export interface BodyPiece { part: 'body'; role: Role; geometry: THREE.BufferGeometry }
export interface Candidate { id: string; build(detail: 0 | 1 | 2): BodyPiece[]; numbers?: number }

/**
 * Catmull-Rom over `rows` (each a list of numbers) at u in 0..1 across the rows. `mirror`
 * reflects the ends instead of clamping them: a half outline is symmetric about its poles,
 * so the curve meets the mirror line square.
 */
export function crRows(rows: ArrayLike<number>[], u: number, mirror = false): number[] {
  const K = rows.length - 1, x = Math.min(Math.max(u, 0), 1) * K, i = Math.min(Math.floor(x), K - 1), f = x - i
  const at = (k: number) => rows[mirror ? (k < 0 ? -k : k > K ? 2 * K - k : k) : Math.min(Math.max(k, 0), K)]
  const a = at(i - 1), b = at(i), c = at(i + 1), d = at(i + 2), out: number[] = []
  for (let k = 0; k < b.length; k++) out.push(.5 * (2 * b[k] + (-a[k] + c[k]) * f + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * f * f + (-a[k] + 3 * b[k] - 3 * c[k] + d[k]) * f * f * f))
  return out
}

/** A half outline: v runs 0 (bottom of the mirror line) to 1 (top of it). Returns [x, y]. */
export type Half = (v: number) => [number, number]
/** A section along the body: u runs 0 (nose) to 1 (tail). Returns z and the outline there. */
export type Sections = (u: number) => { z: number; half: Half }

/**
 * Level A outline: [z, halfWidth, top, bottom, centreY, exponent, bottomExponent], the jet's
 * bodyRings row with an optional second exponent for the lower half (a flat floor under a
 * rounded deck). Bigger exponents are squarer.
 */
export function superSections(rows: number[][]): Sections {
  return u => {
    const row = crRows(rows, u), [z, w, t, b, y, e] = row, eb = row[6] ?? e
    return { z, half: v => {
      const a = (v - .5) * Math.PI, c = Math.cos(a), s = Math.sin(a), p = 2 / Math.max(s >= 0 ? e : eb, 1.2)
      return [Math.max(w, .002) * Math.abs(c) ** p, y + Math.max(s >= 0 ? t : b, .002) * Math.sign(s) * Math.abs(s) ** p]
    } }
  }
}

/**
 * Level B outline: rows of [z, centreY, r0 ... rK-1], radii at K angles spread evenly from
 * straight down to straight up on the right side, measured from (0, centreY).
 */
export function polarSections(rows: number[][]): Sections {
  return u => {
    const row = crRows(rows, u), z = row[0], y = row[1], r = row.slice(2).map(x => [x])
    return { z, half: v => {
      const a = (v - .5) * Math.PI, d = Math.max(crRows(r, v, true)[0], .002)
      return [d * Math.cos(a), y + d * Math.sin(a)]
    } }
  }
}

/** What a cell of the skin is, from its centre and its normal; null leaves the cell out (an opening). */
export type Tagger = (x: number, y: number, z: number, n: [number, number, number]) => Role | null

/**
 * Skin `sections` as one grid of `along` rings by `half * 2` columns, closed around and
 * capped at both ends. `us` optionally places the rings (u values, ascending). Normals come
 * from the grid's own tangents, so cells of different roles still shade as one surface.
 */
export function skin(sections: Sections, along: number, half: number, tag: Tagger = () => 'paint', o: { us?: number[]; caps?: boolean; vs?: number[]; warp?: (p: THREE.Vector3) => void } = {}): BodyPiece[] {
  const us = o.us ?? Array.from({ length: along }, (_, j) => j / (along - 1))
  const vs = o.vs ?? Array.from({ length: half + 1 }, (_, i) => i / half)
  const H = vs.length - 1, N = 2 * H, m = us.length
  const P = new Float32Array(m * N * 3)
  us.forEach((u, j) => {
    const { z, half: h } = sections(u)
    for (let i = 0; i < N; i++) {
      const [x, y] = h(i <= H ? vs[i] : vs[N - i]), k = (j * N + i) * 3
      P[k] = i <= H ? x : -x; P[k + 1] = y; P[k + 2] = z
      if (i === 0 || i === H) P[k] = 0
    }
  })
  if (o.warp) { const v = new THREE.Vector3(); for (let k = 0; k < P.length; k += 3) { v.set(P[k], P[k + 1], P[k + 2]); o.warp(v); P[k] = v.x; P[k + 1] = v.y; P[k + 2] = v.z } }
  // Vertex normals: around-tangent cross along-tangent points out for this ring order.
  const Nn = new Float32Array(P.length)
  for (let j = 0; j < m; j++) {
    const jPrev = j > 0 ? j - 1 : 0, jNext = j + 1 < m ? j + 1 : m - 1
    const rowCur = j * N, rowPrev = jPrev * N, rowNext = jNext * N
    for (let i = 0; i < N; i++) {
      const iPrev = i === 0 ? N - 1 : i - 1, iNext = i + 1 === N ? 0 : i + 1
      const kp1 = (rowCur + iNext) * 3, km1 = (rowCur + iPrev) * 3
      const tix = P[kp1] - P[km1], tiy = P[kp1 + 1] - P[km1 + 1], tiz = P[kp1 + 2] - P[km1 + 2]
      const kjp = (rowNext + i) * 3, kjm = (rowPrev + i) * 3
      let tjx = P[kjp] - P[kjm], tjy = P[kjp + 1] - P[kjm + 1], tjz = P[kjp + 2] - P[kjm + 2]
      if (tjx * tjx + tjy * tjy + tjz * tjz < 1e-12) { tjx = 0; tjy = 0; tjz = 1 }
      const nx = tiy * tjz - tiz * tjy, ny = tiz * tjx - tix * tjz, nz = tix * tjy - tiy * tjx
      const invL = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1)
      const k = (rowCur + i) * 3
      Nn[k] = nx * invL; Nn[k + 1] = ny * invL; Nn[k + 2] = nz * invL
    }
  }
  const pieces = new Map<Role, { pos: number[]; nor: number[] }>()
  const pushV = (g: { pos: number[]; nor: number[] }, k: number) => {
    g.pos.push(P[k], P[k + 1], P[k + 2])
    g.nor.push(Nn[k], Nn[k + 1], Nn[k + 2])
  }
  const normalBuf: [number, number, number] = [0, 0, 0]
  for (let j = 0; j < m - 1; j++) {
    const row0 = j * N, row1 = (j + 1) * N
    for (let i = 0; i < N; i++) {
      const iNext = i + 1 === N ? 0 : i + 1
      const k00 = (row0 + i) * 3, k01 = (row0 + iNext) * 3
      const k10 = (row1 + i) * 3, k11 = (row1 + iNext) * 3
      const cx = (P[k00] + P[k10] + P[k01] + P[k11]) * 0.25
      const cy = (P[k00 + 1] + P[k10 + 1] + P[k01 + 1] + P[k11 + 1]) * 0.25
      const cz = (P[k00 + 2] + P[k10 + 2] + P[k01 + 2] + P[k11 + 2]) * 0.25
      normalBuf[0] = (Nn[k00] + Nn[k11]) * 0.5
      normalBuf[1] = (Nn[k00 + 1] + Nn[k11 + 1]) * 0.5
      normalBuf[2] = (Nn[k00 + 2] + Nn[k11 + 2]) * 0.5
      const role = tag(cx, cy, cz, normalBuf)
      if (!role) continue
      let g = pieces.get(role); if (!g) pieces.set(role, g = { pos: [], nor: [] })
      pushV(g, k00); pushV(g, k01); pushV(g, k10)
      pushV(g, k01); pushV(g, k11); pushV(g, k10)
    }
  }
  // End caps: a fan from the ring's centre, each triangle tagged like a cell facing along Z.
  if (o.caps !== false) for (let endIdx = 0; endIdx < 2; endIdx++) {
    const j = endIdx === 0 ? 0 : m - 1, s = endIdx === 0 ? -1 : 1
    const row = j * N
    let cx = 0, cy = 0, cz = 0
    for (let i = 0; i < N; i++) { const k = (row + i) * 3; cx += P[k]; cy += P[k + 1]; cz += P[k + 2] }
    cx /= N; cy /= N; cz /= N
    normalBuf[0] = 0; normalBuf[1] = 0; normalBuf[2] = s
    for (let i = 0; i < N; i++) {
      const ka = (row + i) * 3, kb = (row + (i + 1 === N ? 0 : i + 1)) * 3
      const role = tag((cx + P[ka] + P[kb]) / 3, (cy + P[ka + 1] + P[kb + 1]) / 3, (cz + P[ka + 2] + P[kb + 2]) / 3, normalBuf)
      if (!role) continue
      let g = pieces.get(role); if (!g) pieces.set(role, g = { pos: [], nor: [] })
      if (s > 0) {
        g.pos.push(cx, cy, cz, P[ka], P[ka + 1], P[ka + 2], P[kb], P[kb + 1], P[kb + 2])
      } else {
        g.pos.push(cx, cy, cz, P[kb], P[kb + 1], P[kb + 2], P[ka], P[ka + 1], P[ka + 2])
      }
      g.nor.push(0, 0, s, 0, 0, s, 0, 0, s)
    }
  }
  return [...pieces].map(([role, g]) => {
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(g.pos, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(g.nor, 3))
    return { part: 'body' as const, role, geometry: weld(geometry) }
  })
}

/** Share vertices with equal position and normal, so pieces are indexed like a hand mesh. */
export function weld(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const p = g.getAttribute('position'), n = g.getAttribute('normal'), map = new Map<string, number>(), pos: number[] = [], nor: number[] = [], idx: number[] = []
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(5)},${p.getY(i).toFixed(5)},${p.getZ(i).toFixed(5)},${n.getX(i).toFixed(3)},${n.getY(i).toFixed(3)},${n.getZ(i).toFixed(3)}`
    let k = map.get(key)
    if (k === undefined) { k = pos.length / 3; map.set(key, k); pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)) }
    idx.push(k)
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); out.setIndex(idx)
  return out
}

/** Join pieces of the same role into one geometry each. */
export function byRole(pieces: BodyPiece[]): BodyPiece[] {
  const groups = new Map<Role, THREE.BufferGeometry[]>()
  for (const p of pieces) { const l = groups.get(p.role) ?? []; l.push(p.geometry); groups.set(p.role, l) }
  return [...groups].map(([role, gs]) => {
    const pos: number[] = [], nor: number[] = [], idx: number[] = []
    for (const g of gs) {
      const base = pos.length / 3, P = g.getAttribute('position'), Nn = g.getAttribute('normal')
      for (let i = 0; i < P.count; i++) { pos.push(P.getX(i), P.getY(i), P.getZ(i)); nor.push(Nn.getX(i), Nn.getY(i), Nn.getZ(i)) }
      const I = g.getIndex(); if (I) for (let i = 0; i < I.count; i++) idx.push(base + I.getX(i)); else for (let i = 0; i < P.count; i++) idx.push(base + i)
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geometry.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); geometry.setIndex(idx)
    return { part: 'body' as const, role, geometry }
  })
}

/** Ring counts per detail level: [along, half columns]. */
export const DETAIL: Record<0 | 1 | 2, [number, number]> = { 0: [64, 22], 1: [26, 10], 2: [11, 5] }

/**
 * A feature drawn on the skin: an ellipse in one of the three planes, mirrored in X, whose
 * cells take `role` (null cuts an opening). It applies only within `band` along the plane's
 * missing axis (y for 'xz', |x| for 'zy', z for 'xy') and to cells whose normal points the
 * way `facing` says along that axis, so a side scoop does not also print on the floor. Grid
 * vertices within `snap` metres of the edge move onto it, so the edge follows the ellipse
 * instead of the grid's staircase. A radius over 10 m makes a straight stripe.
 */
export interface Ellipse { role: Role | null; plane: 'xz' | 'zy' | 'xy'; c: [number, number]; r: [number, number]; band: [number, number]; facing: number; snap?: number }

const facingOf = (e: Ellipse, n: [number, number, number], x: number) => e.plane === 'xz' ? n[1] : e.plane === 'zy' ? n[0] * (Math.sign(x) || 1) : n[2]
/** Squared ellipse measure: below 1 is inside. A centre at 0 across X makes one ellipse over both halves. */
const measureSqE = (e: Ellipse, a: number, b: number) => {
  const da = (a - e.c[0]) / e.r[0]
  if (e.r[1] > 10) return da * da
  const db = (b - e.c[1]) / e.r[1]
  return da * da + db * db
}

/** Tag cells by the first feature that contains them, else by `rest`. */
export function featureTagger(list: Ellipse[], rest: Tagger): Tagger {
  return (x, y, z, n) => {
    const ax = Math.abs(x)
    for (let i = 0; i < list.length; i++) {
      const e = list[i]
      let a: number, b: number, w: number
      if (e.plane === 'xz') { a = ax; b = z; w = y }
      else if (e.plane === 'zy') { a = z; b = y; w = ax }
      else { a = ax; b = y; w = z }
      if (w < e.band[0] || w > e.band[1] || facingOf(e, n, x) * Math.sign(e.facing) < Math.abs(e.facing)) continue
      if (measureSqE(e, a, b) < 1) return e.role
    }
    return rest(x, y, z, n)
  }
}

/** Move grid vertices close to a feature's edge onto it, scaling about the centre. */
export function featureWarp(list: Ellipse[]): (p: THREE.Vector3) => void {
  return p => {
    const ax = Math.abs(p.x)
    for (let i = 0; i < list.length; i++) {
      const e = list[i]
      if (!e.snap) continue
      let a: number, b: number, w: number
      if (e.plane === 'xz') { a = ax; b = p.z; w = p.y }
      else if (e.plane === 'zy') { a = p.z; b = p.y; w = ax }
      else { a = ax; b = p.y; w = p.z }
      if (w < e.band[0] || w > e.band[1]) continue
      const m2 = measureSqE(e, a, b)
      if (m2 < 1e-12) continue
      const m = Math.sqrt(m2)
      const na = e.c[0] + (a - e.c[0]) / m, nb = e.r[1] > 10 ? b : e.c[1] + (b - e.c[1]) / m
      const da = na - a, db = nb - b
      if (da * da + db * db > e.snap * e.snap) continue
      const sx = Math.sign(p.x) || 1
      if (e.plane === 'xz') { if (p.x !== 0) p.x = sx * Math.max(na, 0); p.z = nb }
      else if (e.plane === 'zy') { p.z = na; p.y = nb }
      else { if (p.x !== 0) p.x = sx * Math.max(na, 0); p.y = nb }
      return
    }
  }
}
