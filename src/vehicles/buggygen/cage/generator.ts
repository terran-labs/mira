// The buggy body as a coarse control cage plus run-time Loop subdivision.
//
// A cage stores half the body (x >= 0); vertices with x exactly 0 lie on the mirror plane and
// are shared by both halves. Coordinates are integers in millimetres. Every face carries a
// role tag; edges between roles are crisp automatically, and `c` lists any further crisp edges.
// Detail 0, 1 and 2 subdivide `levels[detail]` times.
import * as THREE from 'three/webgpu'
import {subdivide, type Cage} from './subdivide'

export interface CageData {
  /** Role names, indexed by the face tags. */
  roles: string[]
  /** Half cage vertex coordinates, integer millimetres, xyz. */
  v: number[]
  /** Triangles of the half cage, counter clockwise from outside. */
  f: number[]
  /** Role tag per triangle. */
  t: number[]
  /** Crease edges of the half cage as vertex pairs. */
  c: number[]
  /** Optional semi-sharpness per crease pair (subdivision steps it stays sharp); absent means fully sharp. */
  s?: number[]
  /** Subdivision levels for detail 0, 1 and 2. */
  levels: [number, number, number]
  /** Move subdivided vertices onto the limit surface (smoother shading at the same count). */
  limit?: boolean
  /** Keep a tightly rolled surface smooth even when its triangles exceed the usual angle cutoff. */
  smoothAt?: (x: number, y: number, z: number) => boolean
}

export interface BodyPart { part: 'body'; role: string; geometry: THREE.BufferGeometry }
export interface Candidate { id: string; build(detail: 0 | 1 | 2): BodyPart[]; numbers?: number }

const CORNER_COS = Math.cos(40 * Math.PI / 180)

/** Mirrors the half cage into the full cage, in metres. */
export function fullCage(d: CageData): Cage {
  const vLen = d.v.length, n = vLen / 3, mirror = new Uint32Array(n)
  const positions = new Array<number>(vLen)
  for (let i = 0; i < vLen; i++) positions[i] = d.v[i] * 0.001
  let nextVert = n
  for (let i = 0; i < n; i++) {
    const i3 = i * 3
    if (d.v[i3] === 0) { mirror[i] = i; continue }
    mirror[i] = nextVert++
    positions.push(-positions[i3], positions[i3 + 1], positions[i3 + 2])
  }
  const fLen = d.f.length, tLen = d.t.length, cLen = d.c.length
  const faces = new Array<number>(fLen * 2)
  for (let i = 0; i < fLen; i++) faces[i] = d.f[i]
  for (let i = 0; i < fLen; i += 3) {
    faces[fLen + i] = mirror[d.f[i]]
    faces[fLen + i + 1] = mirror[d.f[i + 2]]
    faces[fLen + i + 2] = mirror[d.f[i + 1]]
  }
  const tags = new Array<number>(tLen * 2)
  for (let i = 0; i < tLen; i++) { tags[i] = d.t[i]; tags[tLen + i] = d.t[i] }
  const creases = new Array<number>(cLen * 2)
  for (let i = 0; i < cLen; i++) { creases[i] = d.c[i]; creases[cLen + i] = mirror[d.c[i]] }
  let sharpness: number[] | undefined
  if (d.s) {
    const sLen = d.s.length
    sharpness = new Array<number>(sLen * 2)
    for (let i = 0; i < sLen; i++) { sharpness[i] = d.s[i]; sharpness[sLen + i] = d.s[i] }
  }
  return {positions, faces, tags, creases, sharpness}
}

/**
 * Corner normals: each corner averages, weighted by the angle each face makes at that vertex,
 * the faces of its role around it that bend less than about 40 degrees. Angle weights keep
 * long thin triangles from tilting the normal, so flat areas do not show the cage.
 */
export function cornerNormals(positions: Float32Array, faces: Uint32Array, tags: Uint8Array, smoothAt?: CageData['smoothAt']): Float32Array {
  const faceCount = faces.length / 3, fn = new Float32Array(faceCount * 3)
  const vertexCount = positions.length / 3, count = new Uint32Array(vertexCount + 1)
  for (let f = 0; f < faceCount; f++) {
    const f3 = f * 3
    const ia = faces[f3], ib = faces[f3 + 1], ic = faces[f3 + 2]
    const a = ia * 3, b = ib * 3, c = ic * 3
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2]
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2]
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    const invNl = 1 / nl
    fn[f3] = nx * invNl; fn[f3 + 1] = ny * invNl; fn[f3 + 2] = nz * invNl
    count[ia + 1]++; count[ib + 1]++; count[ic + 1]++
  }
  for (let v = 0; v < vertexCount; v++) count[v + 1] += count[v]
  const incident = new Uint32Array(count[vertexCount]), fill = count.slice(0, vertexCount)
  for (let f = 0; f < faceCount; f++) {
    const f3 = f * 3
    incident[fill[faces[f3]]++] = f
    incident[fill[faces[f3 + 1]]++] = f
    incident[fill[faces[f3 + 2]]++] = f
  }
  // Interior angle of face f at its corner k.
  const angle = new Float32Array(faceCount * 3)
  for (let f = 0; f < faceCount; f++) {
    const f3 = f * 3
    const a = faces[f3] * 3, b = faces[f3 + 1] * 3, c = faces[f3 + 2] * 3
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2]
    const bcx = positions[c] - positions[b], bcy = positions[c + 1] - positions[b + 1], bcz = positions[c + 2] - positions[b + 2]
    const cax = positions[a] - positions[c], cay = positions[a + 1] - positions[c + 1], caz = positions[a + 2] - positions[c + 2]
    const abSq = abx * abx + aby * aby + abz * abz
    const bcSq = bcx * bcx + bcy * bcy + bcz * bcz
    const caSq = cax * cax + cay * cay + caz * caz
    const d0 = -(abx * cax + aby * cay + abz * caz) / (Math.sqrt(abSq * caSq) || 1)
    const d1 = -(bcx * abx + bcy * aby + bcz * abz) / (Math.sqrt(bcSq * abSq) || 1)
    const d2 = -(cax * bcx + cay * bcy + caz * bcz) / (Math.sqrt(caSq * bcSq) || 1)
    angle[f3] = Math.acos(d0 < -1 ? -1 : d0 > 1 ? 1 : d0)
    angle[f3 + 1] = Math.acos(d1 < -1 ? -1 : d1 > 1 ? 1 : d1)
    angle[f3 + 2] = Math.acos(d2 < -1 ? -1 : d2 > 1 ? 1 : d2)
  }
  const out = new Float32Array(faceCount * 9), cos = CORNER_COS
  for (let f = 0; f < faceCount; f++) {
    const f3 = f * 3, f9 = f * 9, tagF = tags[f]
    const nx = fn[f3], ny = fn[f3 + 1], nz = fn[f3 + 2]
    for (let k = 0; k < 3; k++) {
      const v = faces[f3 + k]
      let x = 0, y = 0, z = 0
      const end = count[v + 1]
      for (let i = count[v]; i < end; i++) {
        const g = incident[i]
        if (tags[g] !== tagF) continue
        const g3 = g * 3
        const gx = fn[g3], gy = fn[g3 + 1], gz = fn[g3 + 2]
        if (gx * nx + gy * ny + gz * nz < cos &&
          !smoothAt?.(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2])) continue
        const corner = faces[g3] === v ? 0 : faces[g3 + 1] === v ? 1 : 2
        const w = angle[g3 + corner]
        x += gx * w; y += gy * w; z += gz * w
      }
      const l = Math.sqrt(x * x + y * y + z * z) || 1
      const invL = 1 / l
      const o = f9 + k * 3
      out[o] = x * invL; out[o + 1] = y * invL; out[o + 2] = z * invL
    }
  }
  return out
}

/** One geometry per role, unindexed so creases keep their split normals. */
export function buildBody(d: CageData, levels: number): BodyPart[] {
  const s = subdivide(fullCage(d), levels, !!d.limit)
  const normals = cornerNormals(s.positions, s.faces, s.tags, d.smoothAt)
  const roles = d.roles, roleCount = roles.length
  const counts = new Uint32Array(roleCount)
  const faceCount = s.tags.length
  for (let f = 0; f < faceCount; f++) {
    const r = s.tags[f]
    if (r < roleCount) counts[r]++
  }
  const parts: BodyPart[] = []
  const posSrc = s.positions, facesSrc = s.faces
  for (let r = 0; r < roleCount; r++) {
    const count = counts[r]
    if (!count) continue
    const pos = new Float32Array(count * 9), nor = new Float32Array(count * 9)
    let o = 0
    for (let f = 0; f < faceCount; f++) {
      if (s.tags[f] !== r) continue
      const f3 = f * 3, f9 = f * 9
      const v0 = facesSrc[f3] * 3, v1 = facesSrc[f3 + 1] * 3, v2 = facesSrc[f3 + 2] * 3
      pos[o] = posSrc[v0]; pos[o + 1] = posSrc[v0 + 1]; pos[o + 2] = posSrc[v0 + 2]
      pos[o + 3] = posSrc[v1]; pos[o + 4] = posSrc[v1 + 1]; pos[o + 5] = posSrc[v1 + 2]
      pos[o + 6] = posSrc[v2]; pos[o + 7] = posSrc[v2 + 1]; pos[o + 8] = posSrc[v2 + 2]
      for (let k = 0; k < 9; k++) nor[o + k] = normals[f9 + k]
      o += 9
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geometry.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
    const role = roles[r]
    const colon = role.indexOf(':')
    parts.push({part: 'body', role: colon >= 0 ? role.slice(0, colon) : role, geometry})
  }
  return parts
}

const count = (d: CageData) => d.v.length + d.f.length + d.t.length + d.c.length + (d.s?.length ?? 0)

/** A candidate for the buggy-fit harness. `far`, if given, is a smaller cage drawn unsubdivided at detail 2. */
export function candidate(id: string, d: CageData, far?: CageData): Candidate {
  return {
    id,
    build: detail => detail === 2 && far ? buildBody(far, 0) : buildBody(d, d.levels[detail]),
    numbers: count(d) + (far ? count(far) : 0),
  }
}
