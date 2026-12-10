/**
 * Composable procedural mesh & Rapier collider builder for `src/world/architecture/` (#542).
 *
 * Turns any `SpaceBasePlan` into:
 *  - indexed triangle buffers grouped by `ArchMaterialRole` (including true Buckminster Fuller
 *    icosahedral geodesic domes, sleek futuristic guard railings, plinth skirts, and lush
 *    procedural biosphere interior gardens with ferns, succulents, and glowing blossoms),
 *  - a single merged opaque `BufferGeometry` (`buildMergedSolidBuffer`) with vertex colours and
 *    packed `aSurface` PBR/emissive attributes so each grand station draws all solid architecture
 *    and biosphere flora in 1 opaque draw call,
 *  - `biosphereDomes` anchors for swirling interior atmosphere mist and animated fluttering butterflies,
 *  - Rapier static trimesh collider descriptors covering every drivable surface, safety curb,
 *    and sealed biosphere dome exterior.
 */
import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import {
  LEVIATHAN_ENVELOPE,
  type ArchMaterialRole,
  type BiosphereSpec,
  type DeckSpec,
  type DomeSpec,
  type GirihRosetteSpec,
  type MinaretSpireSpec,
  type OasisPoolSpec,
  type OgeeArchSpec,
  type OnionDomeSpec,
  type OverpassSpec,
  type PlinthSkirtSpec,
  type RampSpec,
  type RoomSpec,
  type SkybridgeSpec,
  type SpaceBasePlan,
  type SpireSpec,
  type SweepingArchSpec,
  archRng,
  range,
} from './grammar'

export interface RoleMeshData {
  readonly positions: Float32Array
  readonly normals: Float32Array
  readonly indices: Uint32Array
}

export interface ColliderMeshData {
  readonly vertices: Float32Array
  readonly indices: Uint32Array
}

export interface BiosphereDomeAnchor {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  readonly seed: number
  readonly butterflies: number
  readonly mistColor: string
}

export interface BuiltSpaceBase {
  readonly plan: SpaceBasePlan
  readonly meshes: Readonly<Record<ArchMaterialRole, RoleMeshData>>
  /** Combined drivable decks, ramps, skybridges, safety curbs, and solid dome/wall colliders. */
  readonly collider: ColliderMeshData
  /** Living Biosphere greenhouse dome centers/radii for swirling interior mist & fluttering butterflies. */
  readonly biosphereDomes: readonly BiosphereDomeAnchor[]
  readonly triangleCount: number
  readonly bounds: { readonly min: [number, number, number]; readonly max: [number, number, number] }
}

export const ALL_ARCH_ROLES: readonly ArchMaterialRole[] = [
  'shell', 'deck', 'glass', 'glow', 'trim', 'accent', 'foliage', 'soil', 'blossom',
]

export const OPAQUE_ARCH_ROLES: readonly ArchMaterialRole[] = [
  'shell', 'deck', 'trim', 'accent', 'glow', 'soil', 'foliage', 'blossom',
]

type V3 = [number, number, number]

function normAngle(a: number): number {
  let r = a % (Math.PI * 2)
  if (r < -Math.PI) r += Math.PI * 2
  if (r > Math.PI) r -= Math.PI * 2
  return r
}

function inOpening(angle: number, openings?: readonly { readonly angle: number; readonly halfArc: number }[]): boolean {
  if (!openings || openings.length === 0) return false
  for (let i = 0; i < openings.length; i++) {
    const o = openings[i]
    if (Math.abs(normAngle(angle - o.angle)) <= o.halfArc) return true
  }
  return false
}

class MeshCollector {
  private readonly pos: Record<ArchMaterialRole, number[]> = {
    shell: [], deck: [], glass: [], glow: [], trim: [], accent: [], foliage: [], soil: [], blossom: [],
  }
  private readonly idx: Record<ArchMaterialRole, number[]> = {
    shell: [], deck: [], glass: [], glow: [], trim: [], accent: [], foliage: [], soil: [], blossom: [],
  }
  private readonly colPos: number[] = []
  private readonly colIdx: number[] = []
  readonly biosphereDomes: BiosphereDomeAnchor[] = []

  addTri(role: ArchMaterialRole, a: V3, b: V3, c: V3, collide = false): void {
    const p = this.pos[role], id = this.idx[role]
    const base = p.length / 3
    p.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
    id.push(base, base + 1, base + 2)
    if (collide) {
      const cb = this.colPos.length / 3
      this.colPos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2])
      this.colIdx.push(cb, cb + 1, cb + 2)
    }
  }

  addQuad(role: ArchMaterialRole, a: V3, b: V3, c: V3, d: V3, collide = false): void {
    this.addTri(role, a, b, c, collide)
    this.addTri(role, a, c, d, collide)
  }

  addBeam(role: ArchMaterialRole, a: V3, b: V3, radius: number, collide = false): void {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2]
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-4) return
    const tx = dx / len, ty = dy / len, tz = dz / len
    // Pick stable perpendicular basis
    let ux = 0, uy = 1, uz = 0
    if (Math.abs(ty) > 0.92) { ux = 1; uy = 0; uz = 0 }
    let bx = ty * uz - tz * uy
    let by = tz * ux - tx * uz
    let bz = tx * uy - ty * ux
    const bl = Math.hypot(bx, by, bz) || 1
    bx = (bx / bl) * radius; by = (by / bl) * radius; bz = (bz / bl) * radius
    let nx = by * tz - bz * ty
    let ny = bz * tx - bx * tz
    let nz = bx * ty - by * tx
    const nl = Math.hypot(nx, ny, nz) || 1
    nx = (nx / nl) * radius; ny = (ny / nl) * radius; nz = (nz / nl) * radius

    const a0: V3 = [a[0] + bx, a[1] + by, a[2] + bz]
    const a1: V3 = [a[0] + nx, a[1] + ny, a[2] + nz]
    const a2: V3 = [a[0] - bx, a[1] - by, a[2] - bz]
    const a3: V3 = [a[0] - nx, a[1] - ny, a[2] - nz]
    const b0: V3 = [b[0] + bx, b[1] + by, b[2] + bz]
    const b1: V3 = [b[0] + nx, b[1] + ny, b[2] + nz]
    const b2: V3 = [b[0] - bx, b[1] - by, b[2] - bz]
    const b3: V3 = [b[0] - nx, b[1] - ny, b[2] - nz]
    this.addQuad(role, a0, a1, b1, b0, collide)
    this.addQuad(role, a1, a2, b2, b1, collide)
    this.addQuad(role, a2, a3, b3, b2, collide)
    this.addQuad(role, a3, a0, b0, b3, collide)
  }

  addBox(
    role: ArchMaterialRole,
    cx: number, cy: number, cz: number,
    hx: number, hy: number, hz: number,
    yaw = 0,
    collide = false,
  ): void {
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
    const pt = (lx: number, ly: number, lz: number): V3 => [
      cx + lx * cosY + lz * sinY,
      cy + ly,
      cz - lx * sinY + lz * cosY,
    ]
    const p000 = pt(-hx, -hy, -hz), p100 = pt(hx, -hy, -hz), p110 = pt(hx, hy, -hz), p010 = pt(-hx, hy, -hz)
    const p001 = pt(-hx, -hy, hz), p101 = pt(hx, -hy, hz), p111 = pt(hx, hy, hz), p011 = pt(-hx, hy, hz)
    this.addQuad(role, p010, p110, p111, p011, collide)
    this.addQuad(role, p001, p101, p100, p000, collide)
    this.addQuad(role, p001, p011, p111, p101, collide)
    this.addQuad(role, p100, p110, p010, p000, collide)
    this.addQuad(role, p101, p111, p110, p100, collide)
    this.addQuad(role, p000, p010, p011, p001, collide)
  }

  addCylinder(
    role: ArchMaterialRole,
    x: number, y0: number, z: number,
    rBottom: number, rTop: number, height: number,
    sides: number,
    collide = false,
    leanX = 0, leanZ = 0,
  ): void {
    const y1 = y0 + height
    const topCenter: V3 = [x + leanX, y1, z + leanZ]
    const botCenter: V3 = [x, y0, z]
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2
      const a1 = ((i + 1) / sides) * Math.PI * 2
      const b0: V3 = [x + Math.cos(a0) * rBottom, y0, z + Math.sin(a0) * rBottom]
      const b1: V3 = [x + Math.cos(a1) * rBottom, y0, z + Math.sin(a1) * rBottom]
      const t0: V3 = [x + leanX + Math.cos(a0) * rTop, y1, z + leanZ + Math.sin(a0) * rTop]
      const t1: V3 = [x + leanX + Math.cos(a1) * rTop, y1, z + leanZ + Math.sin(a1) * rTop]
      this.addQuad(role, b0, t0, t1, b1, collide)
      if (rTop > 1e-3) this.addTri(role, topCenter, t1, t0, collide)
      if (rBottom > 1e-3) this.addTri(role, botCenter, b0, b1, collide)
    }
  }

  addTorusRing(
    role: ArchMaterialRole,
    cx: number, cy: number, cz: number,
    majorR: number, minorR: number,
    segU: number, segV = 6,
  ): void {
    for (let i = 0; i < segU; i++) {
      const u0 = (i / segU) * Math.PI * 2
      const u1 = ((i + 1) / segU) * Math.PI * 2
      const cu0 = Math.cos(u0), su0 = Math.sin(u0)
      const cu1 = Math.cos(u1), su1 = Math.sin(u1)
      for (let j = 0; j < segV; j++) {
        const v0 = (j / segV) * Math.PI * 2
        const v1 = ((j + 1) / segV) * Math.PI * 2
        const r0 = majorR + Math.cos(v0) * minorR, y0 = cy + Math.sin(v0) * minorR
        const r1 = majorR + Math.cos(v1) * minorR, y1 = cy + Math.sin(v1) * minorR
        this.addQuad(
          role,
          [cx + cu0 * r0, y0, cz + su0 * r0],
          [cx + cu1 * r0, y0, cz + su1 * r0],
          [cx + cu1 * r1, y1, cz + su1 * r1],
          [cx + cu0 * r1, y1, cz + su0 * r1],
          false,
        )
      }
    }
  }

  finish(plan: SpaceBasePlan): BuiltSpaceBase {
    const meshes = {} as Record<ArchMaterialRole, RoleMeshData>
    let triCount = 0
    const min: [number, number, number] = [Infinity, Infinity, Infinity]
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
    for (const role of ALL_ARCH_ROLES) {
      const pArr = new Float32Array(this.pos[role])
      const iArr = new Uint32Array(this.idx[role])
      const nArr = new Float32Array(pArr.length)
      for (let i = 0; i < pArr.length; i += 3) {
        if (pArr[i] < min[0]) min[0] = pArr[i]
        if (pArr[i] > max[0]) max[0] = pArr[i]
        if (pArr[i + 1] < min[1]) min[1] = pArr[i + 1]
        if (pArr[i + 1] > max[1]) max[1] = pArr[i + 1]
        if (pArr[i + 2] < min[2]) min[2] = pArr[i + 2]
        if (pArr[i + 2] > max[2]) max[2] = pArr[i + 2]
      }
      for (let i = 0; i < iArr.length; i += 3) {
        const a = iArr[i] * 3, b = iArr[i + 1] * 3, c = iArr[i + 2] * 3
        const ux = pArr[b] - pArr[a], uy = pArr[b + 1] - pArr[a + 1], uz = pArr[b + 2] - pArr[a + 2]
        const vx = pArr[c] - pArr[a], vy = pArr[c + 1] - pArr[a + 1], vz = pArr[c + 2] - pArr[a + 2]
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
        const l = Math.hypot(nx, ny, nz) || 1
        nx /= l; ny /= l; nz /= l
        nArr[a] = nx; nArr[a + 1] = ny; nArr[a + 2] = nz
        nArr[b] = nx; nArr[b + 1] = ny; nArr[b + 2] = nz
        nArr[c] = nx; nArr[c + 1] = ny; nArr[c + 2] = nz
      }
      triCount += iArr.length / 3
      meshes[role] = { positions: pArr, normals: nArr, indices: iArr }
    }
    return {
      plan,
      meshes,
      collider: { vertices: new Float32Array(this.colPos), indices: new Uint32Array(this.colIdx) },
      biosphereDomes: this.biosphereDomes,
      triangleCount: triCount,
      bounds: { min, max },
    }
  }
}

/** Tapered ground plinth retaining skirt so every station anchors solidly into rolling terrain. */
function emitPlinth(m: MeshCollector, p: PlinthSkirtSpec): void {
  const { x, y, z, topRadius, bottomRadius, depth, sides, yaw = 0 } = p
  const yTop = y - 0.12
  const yBot = y - depth
  for (let i = 0; i < sides; i++) {
    const a0 = yaw + (i / sides) * Math.PI * 2
    const a1 = yaw + ((i + 1) / sides) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const t0: V3 = [x + c0 * topRadius, yTop, z + s0 * topRadius]
    const t1: V3 = [x + c1 * topRadius, yTop, z + s1 * topRadius]
    const b0: V3 = [x + c0 * bottomRadius, yBot, z + s0 * bottomRadius]
    const b1: V3 = [x + c1 * bottomRadius, yBot, z + s1 * bottomRadius]
    m.addQuad('trim', b0, t0, t1, b1, true)
  }
}

function emitDeck(m: MeshCollector, d: DeckSpec): void {
  const { x, y, z, radius, innerRadius = 0, sides, thickness, yaw = 0, guardRails, railHeight = 1.05, railOpenings } = d
  const yTop = y, yBot = y - thickness
  for (let i = 0; i < sides; i++) {
    const a0 = yaw + (i / sides) * Math.PI * 2
    const a1 = yaw + ((i + 1) / sides) * Math.PI * 2
    const aMid = (a0 + a1) * 0.5
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const oT0: V3 = [x + c0 * radius, yTop, z + s0 * radius]
    const oT1: V3 = [x + c1 * radius, yTop, z + s1 * radius]
    const oB0: V3 = [x + c0 * (radius * 0.96), yBot, z + s0 * (radius * 0.96)]
    const oB1: V3 = [x + c1 * (radius * 0.96), yBot, z + s1 * (radius * 0.96)]
    m.addQuad('shell', oB0, oT0, oT1, oB1, true)
    if (innerRadius > 0.2) {
      const iT0: V3 = [x + c0 * innerRadius, yTop, z + s0 * innerRadius]
      const iT1: V3 = [x + c1 * innerRadius, yTop, z + s1 * innerRadius]
      const iB0: V3 = [x + c0 * innerRadius, yBot, z + s0 * innerRadius]
      const iB1: V3 = [x + c1 * innerRadius, yBot, z + s1 * innerRadius]
      m.addQuad('deck', iT0, oT0, oT1, iT1, true)
      m.addQuad('shell', oB0, iB0, iB1, oB1, false)
      m.addQuad('shell', iT0, iB0, iB1, iT1, true)
    } else {
      m.addTri('deck', [x, yTop, z], oT1, oT0, true)
      m.addTri('shell', [x, yBot, z], oB0, oB1, false)
    }

    // Sleek futuristic guard railings along exposed elevated deck rim segments (leaving ramp openings clear!).
    if (guardRails && y > 1.5 && !inOpening(aMid, railOpenings)) {
      const rr = radius - 0.16
      const p0: V3 = [x + c0 * rr, yTop, z + s0 * rr]
      const p1: V3 = [x + c1 * rr, yTop, z + s1 * rr]
      // Stanchion post at segment start
      m.addBeam('trim', p0, [p0[0], yTop + railHeight, p0[2]], 0.08, false)
      // Upper glowing handrail + lower safety rail
      m.addBeam('glow', [p0[0], yTop + railHeight, p0[2]], [p1[0], yTop + railHeight, p1[2]], 0.065, false)
      m.addBeam('trim', [p0[0], yTop + railHeight * 0.5, p0[2]], [p1[0], yTop + railHeight * 0.5, p1[2]], 0.055, false)
      // Low beveled safety curb collider so vehicles feel safe along sky decks
      m.addQuad('trim', p0, [p0[0], yTop + 0.42, p0[2]], [p1[0], yTop + 0.42, p1[2]], p1, true)
    }
    if (guardRails && innerRadius > 1.2 && y > 1.5) {
      const ir = innerRadius + 0.16
      const q0: V3 = [x + c0 * ir, yTop, z + s0 * ir]
      const q1: V3 = [x + c1 * ir, yTop, z + s1 * ir]
      m.addBeam('trim', q0, [q0[0], yTop + railHeight, q0[2]], 0.08, false)
      m.addBeam('glow', [q0[0], yTop + railHeight, q0[2]], [q1[0], yTop + railHeight, q1[2]], 0.06, false)
      m.addQuad('trim', q1, [q1[0], yTop + 0.42, q1[2]], [q0[0], yTop + 0.42, q0[2]], q0, true)
    }
  }
  if (d.glowRim) {
    m.addTorusRing('glow', x, yTop - thickness * 0.25, z, radius + 0.08, 0.16, sides, 5)
    if (innerRadius > 0.2) {
      m.addTorusRing('glow', x, yTop - thickness * 0.25, z, innerRadius - 0.08, 0.14, sides, 5)
    }
  }
  if (d.columns && d.columns > 0 && yBot > 0.2) {
    const colR = innerRadius > 0 ? (radius + innerRadius) * 0.5 : radius * 0.72
    for (let i = 0; i < d.columns; i++) {
      const a = yaw + ((i + 0.5) / d.columns) * Math.PI * 2
      m.addCylinder('shell', x + Math.cos(a) * colR, -6.0, z + Math.sin(a) * colR, 1.4, 0.95, yBot + 6.05, 8, true)
      m.addTorusRing('glow', x + Math.cos(a) * colR, yBot - 0.8, z + Math.sin(a) * colR, 1.15, 0.14, 10, 5)
    }
  }
}

function emitRibbon(
  m: MeshCollector,
  pts: readonly (readonly [number, number, number])[],
  halfWidth: number,
  thickness: number,
  closed: boolean,
  curbHeight: number,
  supportEvery: number,
  glowRails: boolean,
  guardRails: boolean,
  railHeight: number,
  openTip: boolean,
): void {
  const n = pts.length
  if (n < 2) return
  const count = closed ? n : n - 1
  const rightVecs: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const prev = pts[i > 0 ? i - 1 : closed ? n - 1 : 0]
    const next = pts[i + 1 < n ? i + 1 : closed ? 0 : n - 1]
    const dx = next[0] - prev[0], dz = next[2] - prev[2]
    const len = Math.hypot(dx, dz) || 1
    rightVecs.push([-dz / len, dx / len])
  }
  for (let i = 0; i < count; i++) {
    const j = (i + 1) % n
    const p0 = pts[i], p1 = pts[j]
    const r0 = rightVecs[i], r1 = rightVecs[j]
    const lT0: V3 = [p0[0] - r0[0] * halfWidth, p0[1], p0[2] - r0[1] * halfWidth]
    const rT0: V3 = [p0[0] + r0[0] * halfWidth, p0[1], p0[2] + r0[1] * halfWidth]
    const lT1: V3 = [p1[0] - r1[0] * halfWidth, p1[1], p1[2] - r1[1] * halfWidth]
    const rT1: V3 = [p1[0] + r1[0] * halfWidth, p1[1], p1[2] + r1[1] * halfWidth]
    const subW = halfWidth * 0.88
    const lB0: V3 = [p0[0] - r0[0] * subW, p0[1] - thickness, p0[2] - r0[1] * subW]
    const rB0: V3 = [p0[0] + r0[0] * subW, p0[1] - thickness, p0[2] + r0[1] * subW]
    const lB1: V3 = [p1[0] - r1[0] * subW, p1[1] - thickness, p1[2] - r1[1] * subW]
    const rB1: V3 = [p1[0] + r1[0] * subW, p1[1] - thickness, p1[2] + r1[1] * subW]

    m.addQuad('deck', lT0, rT0, rT1, lT1, true)
    m.addQuad('shell', rB0, lB0, lB1, rB1, false)
    m.addQuad('shell', lB0, lT0, lT1, lB1, true)
    m.addQuad('shell', rT0, rB0, rB1, rT1, true)

    const isElevated = p0[1] > 1.0 || p1[1] > 1.0
    if (curbHeight > 0) {
      const cw = 0.34
      for (const s of [-1, 1]) {
        const inner = halfWidth - cw
        const outer = halfWidth + 0.08
        const a0: V3 = [p0[0] + r0[0] * s * inner, p0[1] + curbHeight, p0[2] + r0[1] * s * inner]
        const b0: V3 = [p0[0] + r0[0] * s * outer, p0[1] + curbHeight, p0[2] + r0[1] * s * outer]
        const a1: V3 = [p1[0] + r1[0] * s * inner, p1[1] + curbHeight, p1[2] + r1[1] * s * inner]
        const b1: V3 = [p1[0] + r1[0] * s * outer, p1[1] + curbHeight, p1[2] + r1[1] * s * outer]
        const role: ArchMaterialRole = glowRails ? 'glow' : 'trim'
        m.addQuad(role, a0, b0, b1, a1, false)
        const base0: V3 = [p0[0] + r0[0] * s * outer, p0[1], p0[2] + r0[1] * s * outer]
        const base1: V3 = [p1[0] + r1[0] * s * outer, p1[1], p1[2] + r1[1] * s * outer]
        const inBase0: V3 = [p0[0] + r0[0] * s * inner, p0[1], p0[2] + r0[1] * s * inner]
        const inBase1: V3 = [p1[0] + r1[0] * s * inner, p1[1], p1[2] + r1[1] * s * inner]
        m.addQuad(role, base0, b0, b1, base1, false)
        // Collidable low safety curb along elevated bridges/ramps (keeps vehicles comfortably on track).
        if (isElevated) {
          m.addQuad('trim', inBase0, a0, a1, inBase1, true)
        }
      }
    }

    // Futuristic stanchion + glowing top handrail along elevated ribbons (skip jump tip lip if openTip).
    if (guardRails && isElevated && !(openTip && i === count - 1)) {
      const railOff = halfWidth - 0.1
      for (const s of [-1, 1]) {
        const b0: V3 = [p0[0] + r0[0] * s * railOff, p0[1], p0[2] + r0[1] * s * railOff]
        const b1: V3 = [p1[0] + r1[0] * s * railOff, p1[1], p1[2] + r1[1] * s * railOff]
        const t0: V3 = [b0[0], b0[1] + railHeight, b0[2]]
        const t1: V3 = [b1[0], b1[1] + railHeight, b1[2]]
        const mid0: V3 = [b0[0], b0[1] + railHeight * 0.55, b0[2]]
        const mid1: V3 = [b1[0], b1[1] + railHeight * 0.55, b1[2]]
        if (i % 2 === 0 || i === count - 1) {
          m.addBeam('trim', b0, t0, 0.075, false)
        }
        m.addBeam(glowRails ? 'glow' : 'accent', t0, t1, 0.06, false)
        m.addBeam('trim', mid0, mid1, 0.048, false)
      }
    }

    if (supportEvery > 0 && i > 0 && i % supportEvery === 0 && p0[1] > 1.8) {
      m.addCylinder('shell', p0[0], -6.0, p0[2], 1.15, 0.85, p0[1] - thickness + 6.05, 8, true)
      m.addTorusRing('glow', p0[0], p0[1] - thickness - 0.5, p0[2], 1.0, 0.12, 8, 5)
    }
  }
}

function emitRamp(m: MeshCollector, r: RampSpec): void {
  emitRibbon(
    m, r.points, r.halfWidth, r.thickness, false,
    r.curbHeight ?? 0.35, r.supportEvery ?? 4, Boolean(r.glowRails),
    Boolean(r.guardRails), r.railHeight ?? 1.05, Boolean(r.openTip),
  )
}

function emitOverpass(m: MeshCollector, o: OverpassSpec): void {
  const step = o.pylons && o.pylons > 0 ? Math.max(2, Math.floor(o.points.length / o.pylons)) : 4
  emitRibbon(
    m, o.points, o.halfWidth, o.thickness, Boolean(o.closed),
    0.42, step, Boolean(o.glowRails),
    Boolean(o.guardRails), o.railHeight ?? 1.08, false,
  )
}

function emitSkybridge(m: MeshCollector, s: SkybridgeSpec): void {
  const steps = 8
  const pts: [number, number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    // Subtle graceful upward camber (+0.45 m at midpoint) makes skybridges read like utopian spans.
    const arch = Math.sin(t * Math.PI) * 0.45
    pts.push([
      s.from[0] + (s.to[0] - s.from[0]) * t,
      s.from[1] + (s.to[1] - s.from[1]) * t + arch,
      s.from[2] + (s.to[2] - s.from[2]) * t,
    ])
  }
  const supportStep = s.pylons && s.pylons > 0 ? Math.max(2, Math.floor(steps / (s.pylons + 1))) : 0
  emitRibbon(
    m, pts, s.halfWidth, s.thickness, false,
    0.42, supportStep, s.glowRails ?? true,
    s.guardRails ?? true, s.railHeight ?? 1.12, false,
  )
}

function emitRoom(m: MeshCollector, r: RoomSpec): void {
  const { x, y, z, yaw, halfWidth, length, ceilingHeight, wallThickness, portalHalfWidth, portalHeight, ribCount = 6 } = r
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): V3 => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]
  const halfL = length * 0.5

  // Drivable hangar floor slab.
  m.addBox('deck', x, y - 0.35, z, halfWidth + wallThickness, 0.35, halfL, yaw, true)

  const archSteps = 10
  const lenSteps = ribCount
  for (let iz = 0; iz < lenSteps; iz++) {
    const z0 = -halfL + (iz / lenSteps) * length
    const z1 = -halfL + ((iz + 1) / lenSteps) * length
    const inSkylight = Boolean(r.skylight) && iz >= 1 && iz < lenSteps - 1
    for (let ia = 0; ia < archSteps; ia++) {
      const a0 = (ia / archSteps) * Math.PI
      const a1 = ((ia + 1) / archSteps) * Math.PI
      const isCrown = ia === 4 || ia === 5
      const role: ArchMaterialRole = inSkylight && isCrown ? 'glass' : 'shell'
      const innerR0X = Math.cos(a0) * halfWidth, innerR0Y = Math.sin(a0) * ceilingHeight
      const innerR1X = Math.cos(a1) * halfWidth, innerR1Y = Math.sin(a1) * ceilingHeight
      const outerR0X = Math.cos(a0) * (halfWidth + wallThickness), outerR0Y = Math.sin(a0) * (ceilingHeight + 1.2)
      const outerR1X = Math.cos(a1) * (halfWidth + wallThickness), outerR1Y = Math.sin(a1) * (ceilingHeight + 1.2)
      m.addQuad(role, pt(outerR0X, outerR0Y, z0), pt(outerR1X, outerR1Y, z0), pt(outerR1X, outerR1Y, z1), pt(outerR0X, outerR0Y, z1), role === 'shell')
      m.addQuad(role, pt(innerR1X, innerR1Y, z0), pt(innerR0X, innerR0Y, z0), pt(innerR0X, innerR0Y, z1), pt(innerR1X, innerR1Y, z1), role === 'shell')
    }
    for (let ia = 0; ia < archSteps; ia++) {
      const a0 = (ia / archSteps) * Math.PI
      const a1 = ((ia + 1) / archSteps) * Math.PI
      const rx0 = Math.cos(a0) * (halfWidth - 0.15), ry0 = Math.sin(a0) * (ceilingHeight - 0.15)
      const rx1 = Math.cos(a1) * (halfWidth - 0.15), ry1 = Math.sin(a1) * (ceilingHeight - 0.15)
      m.addQuad('glow', pt(rx0, ry0, z0 - 0.18), pt(rx1, ry1, z0 - 0.18), pt(rx1, ry1, z0 + 0.18), pt(rx0, ry0, z0 + 0.18), false)
    }
  }

  // Flat drivable roof sky-terrace flanks on top of the pavilion vault + outer roof guard rails.
  for (const side of [-1, 1]) {
    const [bx, by, bz] = pt(side * (halfWidth * 0.62), ceilingHeight + 0.65, 0)
    m.addBox('deck', bx, by, bz, halfWidth * 0.36, 0.35, halfL * 0.94, yaw, true)
    const railX = side * (halfWidth * 0.96)
    const rY = ceilingHeight + 1.0
    const zStart = -halfL * 0.9, zEnd = halfL * 0.9
    m.addBeam('glow', pt(railX, rY + 1.0, zStart), pt(railX, rY + 1.0, zEnd), 0.06, false)
    m.addBeam('trim', pt(railX, rY + 0.5, zStart), pt(railX, rY + 0.5, zEnd), 0.05, false)
    for (let ip = 0; ip <= 5; ip++) {
      const zp = zStart + (ip / 5) * (zEnd - zStart)
      m.addBeam('trim', pt(railX, rY, zp), pt(railX, rY + 1.0, zp), 0.075, false)
    }
  }

  for (const end of [-1, 1]) {
    const ez = end * halfL
    const wingW = (halfWidth - portalHalfWidth) * 0.5
    if (wingW > 0.2) {
      for (const side of [-1, 1]) {
        const [wx, wy, wz] = pt(side * (portalHalfWidth + wingW), portalHeight * 0.5, ez)
        m.addBox('trim', wx, wy, wz, wingW, portalHeight * 0.5, 0.7, yaw, true)
      }
    }
    const lintelH = Math.max(0.8, (ceilingHeight - portalHeight) * 0.5)
    const [lx, ly, lz] = pt(0, portalHeight + lintelH, ez)
    m.addBox('accent', lx, ly, lz, portalHalfWidth + 1.4, lintelH, 0.65, yaw, true)
  }

  if (r.interiorBalconies) {
    const balcY = 5.4
    const balcW = Math.max(2.2, (halfWidth - portalHalfWidth - 1.2) * 0.5)
    for (const side of [-1, 1]) {
      const [bx, by, bz] = pt(side * (halfWidth - balcW - 0.5), balcY, 0)
      m.addBox('deck', bx, by, bz, balcW, 0.35, halfL * 0.78, yaw, true)
    }
  }
}

/**
 * Build a unit regular icosahedron oriented with a vertex cleanly at the north pole (0, 1, 0),
 * so frequency-2 and frequency-3 Buckminster Fuller geodesic domes sit symmetrically level.
 */
function buildPolarIcosahedron(): { verts: V3[]; faces: [number, number, number][] } {
  const lat = Math.atan(0.5) // ~26.565 deg
  const c = Math.cos(lat), s = Math.sin(lat)
  const verts: V3[] = [[0, 1, 0]]
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2
    verts.push([Math.cos(a) * c, s, Math.sin(a) * c])
  }
  for (let i = 0; i < 5; i++) {
    const a = ((i + 0.5) / 5) * Math.PI * 2
    verts.push([Math.cos(a) * c, -s, Math.sin(a) * c])
  }
  verts.push([0, -1, 0])

  const faces: [number, number, number][] = []
  for (let i = 0; i < 5; i++) {
    const ni = (i + 1) % 5
    // North cap
    faces.push([0, 1 + ni, 1 + i])
    // Upper equatorial belt
    faces.push([1 + i, 1 + ni, 6 + i])
    // Lower equatorial belt
    faces.push([1 + ni, 6 + ni, 6 + i])
    // South cap
    faces.push([11, 6 + i, 6 + ni])
  }
  return { verts, faces }
}

const POLAR_ICO = buildPolarIcosahedron()

/**
 * Emit lush procedural interior garden inside a Buckminster Fuller Biosphere Greenhouse Dome:
 * tiered terraced soil planters, glowing center spring, arching radial ferns, Fibonacci agave /
 * succulent rosettes, and glowing alien botanical blossoms (all merged into static buffers!).
 */
function emitBiosphereGarden(m: MeshCollector, d: DomeSpec, bio: BiosphereSpec): void {
  const next = archRng(bio.seed ^ 0x55aa33cc)
  const { x, y, z, radius } = d
  const usableR = radius * 0.84

  // 1. Tiered concentric terraced garden beds + central glowing botanical spring pool.
  const tiers = Math.max(2, bio.terraces)
  for (let t = 0; t < tiers; t++) {
    const frac = 1 - t / (tiers + 0.4)
    const tr = usableR * frac
    const th = 0.45 + t * 0.42
    m.addCylinder('soil', x, y + 0.04, z, tr, tr * 0.96, th, 18, false)
    m.addTorusRing('trim', x, y + th, z, tr * 0.98, 0.1, 18, 5)
  }
  const crownY = y + 0.45 + (tiers - 1) * 0.42 + 0.06
  m.addCylinder('glow', x, crownY, z, usableR * 0.22, usableR * 0.20, 0.14, 14, false)

  const groundHeightAt = (rDist: number): number => {
    for (let t = tiers - 1; t >= 0; t--) {
      const tr = usableR * (1 - t / (tiers + 0.4))
      if (rDist <= tr * 0.94) return y + 0.45 + t * 0.42
    }
    return y + 0.42
  }

  // 2. Lush arching radial ferns (multi-frond curved rachis with angled pinnae leaflets).
  for (let f = 0; f < bio.ferns; f++) {
    const ang = (f / bio.ferns) * Math.PI * 2 + range(next, -0.22, 0.22)
    const dist = usableR * range(next, 0.28, 0.82)
    const fx = x + Math.cos(ang) * dist
    const fz = z + Math.sin(ang) * dist
    const fy = groundHeightAt(dist)
    const fernScale = range(next, 0.85, 1.45) * Math.min(1.25, radius / 8.5)
    const fronds = 6
    const baseYaw = range(next, 0, Math.PI * 2)

    for (let k = 0; k < fronds; k++) {
      const fa = baseYaw + (k / fronds) * Math.PI * 2 + range(next, -0.18, 0.18)
      const dx = Math.cos(fa), dz = Math.sin(fa)
      const px = -dz, pz = dx
      const frondLen = 1.9 * fernScale
      const archH = 1.45 * fernScale
      const segs = 4
      for (let s = 0; s < segs; s++) {
        const u0 = s / segs, u1 = (s + 1) / segs
        const r0 = u0 * frondLen, r1 = u1 * frondLen
        const h0 = Math.sin(u0 * Math.PI * 0.78) * archH
        const h1 = Math.sin(u1 * Math.PI * 0.78) * archH
        const w0 = (0.42 * (1 - u0 * 0.75) + 0.08) * fernScale
        const w1 = (0.42 * (1 - u1 * 0.75) + 0.04) * fernScale
        const c0: V3 = [fx + dx * r0, fy + h0, fz + dz * r0]
        const c1: V3 = [fx + dx * r1, fy + h1, fz + dz * r1]
        const l0: V3 = [c0[0] - px * w0, c0[1] - 0.06 * fernScale, c0[2] - pz * w0]
        const rgt0: V3 = [c0[0] + px * w0, c0[1] - 0.06 * fernScale, c0[2] + pz * w0]
        const l1: V3 = [c1[0] - px * w1, c1[1] - 0.05 * fernScale, c1[2] - pz * w1]
        const rgt1: V3 = [c1[0] + px * w1, c1[1] - 0.05 * fernScale, c1[2] + pz * w1]
        // Angled V-shaped fern leaflet blades (visible from both sides!)
        m.addQuad('foliage', c0, l0, l1, c1, false)
        m.addQuad('foliage', c0, c1, rgt1, rgt0, false)
      }
    }
  }

  // 3. Sculptural Fibonacci agave & succulent rosettes (fleshy pointed leaves curving outward).
  const goldenAngle = 2.399963229728653
  for (let s = 0; s < bio.succulents; s++) {
    const ang = ((s + 0.5) / bio.succulents) * Math.PI * 2 + range(next, -0.25, 0.25)
    const dist = usableR * range(next, 0.22, 0.78)
    const sx = x + Math.cos(ang) * dist
    const sz = z + Math.sin(ang) * dist
    const sy = groundHeightAt(dist)
    const sc = range(next, 0.75, 1.35) * Math.min(1.2, radius / 8.5)
    const leaves = 11
    for (let l = 0; l < leaves; l++) {
      const ring = l / leaves // 0 = inner upright, 1 = outer splayed
      const la = l * goldenAngle + s
      const dx = Math.cos(la), dz = Math.sin(la)
      const px = -dz, pz = dx
      const len = (0.65 + ring * 0.95) * sc
      const tipH = (1.15 - ring * 0.65) * sc
      const midW = (0.20 + ring * 0.10) * sc
      const base: V3 = [sx + dx * 0.08 * sc, sy + 0.05, sz + dz * 0.08 * sc]
      const midL: V3 = [sx + dx * len * 0.52 - px * midW, sy + tipH * 0.58, sz + dz * len * 0.52 - pz * midW]
      const midR: V3 = [sx + dx * len * 0.52 + px * midW, sy + tipH * 0.58, sz + dz * len * 0.52 + pz * midW]
      const midSpine: V3 = [sx + dx * len * 0.48, sy + tipH * 0.68 + 0.08 * sc, sz + dz * len * 0.48]
      const tip: V3 = [sx + dx * len, sy + tipH, sz + dz * len]
      const role: ArchMaterialRole = l < 3 ? 'accent' : 'foliage'
      m.addTri(role, base, midL, midSpine, false)
      m.addTri(role, base, midSpine, midR, false)
      m.addTri(role, midSpine, midL, tip, false)
      m.addTri(role, midSpine, tip, midR, false)
    }
  }

  // 4. Glowing alien botanical blossom & spore stalks reaching gracefully toward the dome zenith.
  for (let b = 0; b < bio.blossoms; b++) {
    const ang = (b / bio.blossoms) * Math.PI * 2 + range(next, -0.3, 0.3)
    const dist = usableR * range(next, 0.14, 0.68)
    const bx = x + Math.cos(ang) * dist
    const bz = z + Math.sin(ang) * dist
    const by = groundHeightAt(dist)
    const stalkH = range(next, 1.8, Math.min(4.8, radius * 0.48))
    const leanX = Math.cos(ang + 0.6) * range(next, 0.25, 0.75)
    const leanZ = Math.sin(ang + 0.6) * range(next, 0.25, 0.75)
    const top: V3 = [bx + leanX, by + stalkH, bz + leanZ]
    m.addBeam('foliage', [bx, by, bz], top, 0.075, false)
    // Multi-petal glowing lotus crown
    const petals = 5
    const petalR = range(next, 0.38, 0.65)
    for (let p = 0; p < petals; p++) {
      const pa = (p / petals) * Math.PI * 2 + b
      const pdx = Math.cos(pa), pdz = Math.sin(pa)
      const ppx = -pdz * petalR * 0.36, ppz = pdx * petalR * 0.36
      const tip: V3 = [top[0] + pdx * petalR, top[1] + petalR * 0.32, top[2] + pdz * petalR]
      const sideL: V3 = [top[0] + pdx * petalR * 0.45 - ppx, top[1] + petalR * 0.12, top[2] + pdz * petalR * 0.45 - ppz]
      const sideR: V3 = [top[0] + pdx * petalR * 0.45 + ppx, top[1] + petalR * 0.12, top[2] + pdz * petalR * 0.45 + ppz]
      m.addTri('blossom', top, sideL, tip, false)
      m.addTri('blossom', top, tip, sideR, false)
    }
    m.addCylinder('glow', top[0], top[1], top[2], 0.16, 0.04, 0.28, 6, false)
  }

  m.biosphereDomes.push({
    x, y, z, radius,
    seed: bio.seed,
    butterflies: bio.butterflies,
    mistColor: bio.mistColor ?? '#86f2ff',
  })
}

/**
 * Emit a true Buckminster Fuller icosahedral geodesic dome (frequency 1, 2, or 3):
 * triangulated faceted crystal glass panels framed by deduplicated tubular structural struts,
 * vertex hub medallions, circular retaining foundation ring, and optional living Biosphere interior.
 */
function emitDome(m: MeshCollector, d: DomeSpec): void {
  const { x, y, z, radius, subdivisions, portalHalfWidth = 0, portalHeight = 0, portalAxes = 4, biosphere } = d
  const freq = subdivisions === 3 ? 3 : subdivisions === 2 ? 2 : 1

  const inPortal = (px: number, py: number, pz: number): boolean => {
    if (biosphere || portalHalfWidth <= 0 || portalHeight <= 0 || py > portalHeight) return false
    const onZAxis = Math.abs(px) < portalHalfWidth && Math.abs(pz) > radius * 0.45
    const onXAxis = portalAxes === 4 && Math.abs(pz) < portalHalfWidth && Math.abs(px) > radius * 0.45
    return onZAxis || onXAxis
  }

  // Build deduplicated geodesic vertices and triangles on the upper hemisphere.
  const vertMap = new Map<string, number>()
  const verts: V3[] = []
  const getVert = (vx: number, vy: number, vz: number): number => {
    const l = Math.hypot(vx, vy, vz) || 1
    let nx = vx / l, ny = vy / l, nz = vz / l
    // Snap near-equator vertices flush onto y = 0 for a crisp level dome rim.
    if (ny >= -0.06 && ny < 0.06) {
      const h = Math.hypot(nx, nz) || 1
      nx /= h; ny = 0; nz /= h
    }
    const key = `${Math.round(nx * 2000)},${Math.round(ny * 2000)},${Math.round(nz * 2000)}`
    const existing = vertMap.get(key)
    if (existing !== undefined) return existing
    const idx = verts.length
    verts.push([x + nx * radius, y + ny * radius, z + nz * radius])
    vertMap.set(key, idx)
    return idx
  }

  const tris: [number, number, number][] = []
  for (const [ia, ib, ic] of POLAR_ICO.faces) {
    const va = POLAR_ICO.verts[ia], vb = POLAR_ICO.verts[ib], vc = POLAR_ICO.verts[ic]
    // Barycentric frequency-f subdivision lattice
    const grid: number[][] = []
    for (let row = 0; row <= freq; row++) {
      const line: number[] = []
      for (let col = 0; col <= freq - row; col++) {
        const u = row / freq
        const v = col / freq
        const w = 1 - u - v
        const px = va[0] * w + vb[0] * u + vc[0] * v
        const py = va[1] * w + vb[1] * u + vc[1] * v
        const pz = va[2] * w + vb[2] * u + vc[2] * v
        line.push(getVert(px, py, pz))
      }
      grid.push(line)
    }
    for (let row = 0; row < freq; row++) {
      for (let col = 0; col < freq - row; col++) {
        const t1: [number, number, number] = [grid[row][col], grid[row + 1][col], grid[row][col + 1]]
        tris.push(t1)
        if (col + 1 < freq - row) {
          const t2: [number, number, number] = [grid[row + 1][col], grid[row + 1][col + 1], grid[row][col + 1]]
          tris.push(t2)
        }
      }
    }
  }

  const drawnEdges = new Set<string>()
  const drawnHubs = new Set<number>()
  const strutR = Math.max(0.08, radius * (freq === 3 ? 0.011 : 0.014))

  for (const [i0, i1, i2] of tris) {
    const p0 = verts[i0], p1 = verts[i1], p2 = verts[i2]
    const cy = (p0[1] + p1[1] + p2[1]) / 3 - y
    // Keep triangles cleanly on the upper hemisphere
    if (cy < -0.02 || p0[1] < y - 0.15 || p1[1] < y - 0.15 || p2[1] < y - 0.15) continue
    const cx = (p0[0] + p1[0] + p2[0]) / 3 - x
    const cz = (p0[2] + p1[2] + p2[2]) / 3 - z
    if (inPortal(cx, cy, cz)) continue

    // Faceted Buckminster glass triangle (collidable solid dome surface!)
    m.addTri('glass', p0, p1, p2, true)

    // Deduplicated tubular Buckminster geodesic struts along every triangle edge
    const pairs: [number, number][] = [[i0, i1], [i1, i2], [i2, i0]]
    for (const [a, b] of pairs) {
      const k = a < b ? `${a}:${b}` : `${b}:${a}`
      if (drawnEdges.has(k)) continue
      drawnEdges.add(k)
      m.addBeam('shell', verts[a], verts[b], strutR, false)
    }

    // Geodesic hub connector medallions at vertices
    for (const vi of [i0, i1, i2]) {
      if (drawnHubs.has(vi)) continue
      drawnHubs.add(vi)
      const v = verts[vi]
      const hubS = strutR * 1.45
      m.addBox('trim', v[0], v[1], v[2], hubS, hubS, hubS, 0, false)
    }
  }

  // Sleek circular retaining foundation ring around the dome equator.
  m.addTorusRing('shell', x, y + 0.25, z, radius, Math.max(0.28, radius * 0.03), 24, 6)

  if (d.haloRing) {
    m.addTorusRing('glow', x, y + 0.55, z, radius + 0.16, 0.16, 24, 5)
    m.addTorusRing('glow', x, y + radius * 0.94, z, radius * 0.34, 0.18, 16, 5)
  }

  if (biosphere) {
    emitBiosphereGarden(m, d, biosphere)
  }
}

function emitSpire(m: MeshCollector, s: SpireSpec): void {
  const { x, y, z, baseRadius, height, fins, haloRings, leanX = 0, leanZ = 0 } = s
  // Anchor spire base 5 m into ground so outer spires never float on slopes.
  m.addCylinder('shell', x, y - 5.0, z, baseRadius * 1.08, baseRadius * 0.16, height * 0.88 + 5.0, 10, true, leanX, leanZ)
  m.addCylinder('glow', x + leanX * 0.88, y + height * 0.84, z + leanZ * 0.88, baseRadius * 0.32, 0.05, height * 0.18, 8, false, leanX * 0.12, leanZ * 0.12)

  for (let i = 0; i < fins; i++) {
    const a = (i / fins) * Math.PI * 2
    const ca = Math.cos(a), sa = Math.sin(a)
    const finR = baseRadius * 1.48
    const finH = height * 0.72
    const bIn: V3 = [x + ca * baseRadius * 0.6, y, z + sa * baseRadius * 0.6]
    const bOut: V3 = [x + ca * finR, y, z + sa * finR]
    const midOut: V3 = [x + leanX * 0.45 + ca * (finR * 0.82), y + finH * 0.45, z + leanZ * 0.45 + sa * (finR * 0.82)]
    const tip: V3 = [x + leanX * 0.75 + ca * baseRadius * 0.35, y + finH, z + leanZ * 0.75 + sa * baseRadius * 0.35]
    const px = -sa * 0.22, pz = ca * 0.22
    const off = (p: V3, sgn: number): V3 => [p[0] + px * sgn, p[1], p[2] + pz * sgn]
    m.addQuad('accent', off(bIn, 1), off(bOut, 1), off(midOut, 1), off(tip, 1), false)
    m.addQuad('accent', off(bOut, -1), off(bIn, -1), off(tip, -1), off(midOut, -1), false)
    m.addQuad('glow', off(bOut, -1), off(midOut, -1), off(midOut, 1), off(bOut, 1), false)
    m.addQuad('glow', off(midOut, -1), off(tip, -1), off(tip, 1), off(midOut, 1), false)
  }

  for (let i = 0; i < haloRings; i++) {
    const t = 0.28 + (i / Math.max(1, haloRings)) * 0.56
    const ringR = baseRadius * (1.55 - t * 0.65)
    m.addTorusRing('glow', x + leanX * t, y + height * t, z + leanZ * t, ringR, 0.18, 16, 5)
  }
}

function emitSweepingArch(m: MeshCollector, a: SweepingArchSpec): void {
  const { x, y, z, yaw, halfSpan, height, thickness, sweep, glowSpine } = a
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): V3 => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]
  const segs = 18
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs, t1 = (i + 1) / segs
    const ang0 = Math.PI * (1 - t0), ang1 = Math.PI * (1 - t1)
    const archPt = (ang: number, radOff: number, zOff: number): V3 => {
      const crown = Math.sin(ang)
      const lx = Math.cos(ang) * (halfSpan + radOff)
      const ly = crown * (height + radOff)
      const lz = crown * crown * sweep + zOff
      return pt(lx, ly, lz)
    }
    const hz = thickness * 0.55
    const iF0 = archPt(ang0, 0, hz), iF1 = archPt(ang1, 0, hz)
    const iB0 = archPt(ang0, 0, -hz), iB1 = archPt(ang1, 0, -hz)
    const oF0 = archPt(ang0, thickness, hz * 0.72), oF1 = archPt(ang1, thickness, hz * 0.72)
    const oB0 = archPt(ang0, thickness, -hz * 0.72), oB1 = archPt(ang1, thickness, -hz * 0.72)
    m.addQuad('shell', iF0, oF0, oF1, iF1, true)
    m.addQuad('shell', oB0, iB0, iB1, oB1, true)
    m.addQuad('shell', iB0, iF0, iF1, iB1, true)
    m.addQuad(glowSpine ? 'glow' : 'accent', oF0, oB0, oB1, oF1, true)
  }
}

/** Smooth cubic Hermite segment evaluation for classical Arabian Nights bulbous onion dome curves. */
function hermite1D(p0: number, m0: number, p1: number, m1: number, u: number): number {
  const u2 = u * u, u3 = u2 * u
  return (2 * u3 - 3 * u2 + 1) * p0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * p1 + (u3 - u2) * m1
}

/**
 * Evaluate classical Persian/Mughal bulbous onion dome radius factor at normalized height `t` in [0, 1].
 * Swells cleanly beyond base drum radius (`swell` ~ 1.18) around t=0.28, passes through a graceful
 * reverse-curve inflection around t=0.64, and sweeps upward into a crisp pointed lotus tip at t=1.
 */
export function onionDomeProfile(t: number, swell = 1.18): number {
  const clamped = Math.max(0, Math.min(1, t))
  if (clamped <= 0.28) {
    const u = clamped / 0.28
    return hermite1D(0.93, 0.42, swell, 0.0, u)
  }
  if (clamped <= 0.64) {
    const u = (clamped - 0.28) / 0.36
    return hermite1D(swell, 0.0, 0.56, -0.74, u)
  }
  const u = (clamped - 0.64) / 0.36
  return Math.max(0, hermite1D(0.56, -0.74, 0.0, -0.14, u))
}

/**
 * Emit a procedural 8-fold or 12-fold Islamic `girih` geometric star filigree rosette (#546).
 */
function emitGirihRosette(m: MeshCollector, g: GirihRosetteSpec): void {
  const { x, y, z, radius, points, orientation, yaw = 0, glowCenter = true } = g
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): V3 => {
    if (orientation === 'horizontal') {
      return [x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY]
    }
    // Vertical wall relief: lx right, ly up, lz outward normal thickness
    return [x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY]
  }
  const toLocal = (u: number, v: number, depth: number): V3 =>
    orientation === 'horizontal' ? pt(u, depth, v) : pt(u, v, depth)

  const n = points
  const innerR = radius * 0.34
  const midR = radius * 0.68
  const outerR = radius * 0.94
  const rimR = radius
  const relief = Math.max(0.08, radius * 0.07)

  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2
    const aMid = ((i + 0.5) / n) * Math.PI * 2
    const a1 = ((i + 1) / n) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0)
    const cm = Math.cos(aMid), sm = Math.sin(aMid)
    const c1 = Math.cos(a1), s1 = Math.sin(a1)

    // Interlaced star-petal kites radiating around the center
    const center = toLocal(0, 0, relief * 1.45)
    const pIn0 = toLocal(c0 * innerR, s0 * innerR, relief * 0.85)
    const pIn1 = toLocal(c1 * innerR, s1 * innerR, relief * 0.85)
    const pMid = toLocal(cm * midR, sm * midR, relief * 1.25)
    const pOut = toLocal(c0 * outerR, s0 * outerR, relief * 1.15)
    const pRim0 = toLocal(c0 * rimR, s0 * rimR, relief * 0.55)
    const pRimM = toLocal(cm * rimR, sm * rimR, relief * 0.55)
    const pRim1 = toLocal(c1 * rimR, s1 * rimR, relief * 0.55)

    // Glowing inner star jewel core
    m.addTri(glowCenter ? 'glow' : 'accent', center, pIn0, pIn1, false)
    // Raised golden kite ridges + deep turquoise/lapis recessed filigree pockets
    m.addTri('accent', pIn0, pMid, pIn1, false)
    m.addTri('trim', pIn0, pOut, pMid, false)
    m.addTri('trim', pMid, pOut, pRimM, false)
    m.addQuad('accent', pRim0, pRimM, pRim1, pMid, false)
  }
}

/**
 * Emit a classical ribbed Arabian Nights bulbous onion dome with fenestrated clerestory drum,
 * sculpted vertical ribs, upturned lotus cap, golden alam finial, and optional drive-through portals (#546).
 */
function emitOnionDome(m: MeshCollector, d: OnionDomeSpec): void {
  const {
    x, y, z, radius, domeHeight, drumHeight, ribs,
    swell = 1.18, finialHeight = radius * 0.52,
    domeRole = 'shell', ribRole = 'accent',
    portalHalfWidth = 0, portalHeight = 0, portalAxes = 4,
    glowClerestory = true,
  } = d

  const drumSides = Math.max(12, ribs)
  const yDrumTop = y + drumHeight

  // 1. Fenestrated octagonal/polygonal drum supporting the onion dome (with optional drive-through portals).
  const inPortal = (ax: number, az: number): boolean => {
    if (portalHalfWidth <= 0 || portalHeight <= 0) return false
    const onZ = Math.abs(ax) < portalHalfWidth && Math.abs(az) > radius * 0.45
    const onX = portalAxes === 4 && Math.abs(az) < portalHalfWidth && Math.abs(ax) > radius * 0.45
    return onZ || onX
  }

  for (let i = 0; i < drumSides; i++) {
    const a0 = (i / drumSides) * Math.PI * 2
    const a1 = ((i + 1) / drumSides) * Math.PI * 2
    const aMid = (a0 + a1) * 0.5
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const mx = Math.cos(aMid) * radius, mz = Math.sin(aMid) * radius
    const portalHere = inPortal(mx, mz)
    const wallStartY = portalHere ? Math.min(yDrumTop - 0.8, y + portalHeight) : y - 0.5
    const rOut = radius
    const rIn = radius * 0.88

    if (yDrumTop - wallStartY > 0.25) {
      const oB0: V3 = [x + c0 * rOut, wallStartY, z + s0 * rOut]
      const oB1: V3 = [x + c1 * rOut, wallStartY, z + s1 * rOut]
      const oT0: V3 = [x + c0 * rOut, yDrumTop, z + s0 * rOut]
      const oT1: V3 = [x + c1 * rOut, yDrumTop, z + s1 * rOut]
      m.addQuad('shell', oB0, oT0, oT1, oB1, true)
      const iB0: V3 = [x + c0 * rIn, wallStartY, z + s0 * rIn]
      const iB1: V3 = [x + c1 * rIn, wallStartY, z + s1 * rIn]
      const iT0: V3 = [x + c0 * rIn, yDrumTop, z + s0 * rIn]
      const iT1: V3 = [x + c1 * rIn, yDrumTop, z + s1 * rIn]
      m.addQuad('shell', iB1, iT1, iT0, iB0, true)
      if (portalHere) {
        // Pointed arch lintel soffit over the drive-through portal
        m.addQuad('accent', oB0, oB1, iB1, iB0, true)
      }
    }

    // Glowing clerestory lancet window alcoves encircling the upper drum collar
    if (glowClerestory && drumHeight >= 3.2) {
      const winBot = yDrumTop - Math.min(2.6, drumHeight * 0.46)
      const winTop = yDrumTop - 0.55
      const wa0 = a0 + (a1 - a0) * 0.24
      const wa1 = a0 + (a1 - a0) * 0.76
      const wr = radius + 0.08
      const wb0: V3 = [x + Math.cos(wa0) * wr, winBot, z + Math.sin(wa0) * wr]
      const wb1: V3 = [x + Math.cos(wa1) * wr, winBot, z + Math.sin(wa1) * wr]
      const wt0: V3 = [x + Math.cos(wa0) * wr, winTop - 0.35, z + Math.sin(wa0) * wr]
      const wt1: V3 = [x + Math.cos(wa1) * wr, winTop - 0.35, z + Math.sin(wa1) * wr]
      const wPeak: V3 = [x + Math.cos(aMid) * (wr + 0.04), winTop, z + Math.sin(aMid) * (wr + 0.04)]
      m.addQuad('glow', wb0, wt0, wt1, wb1, false)
      m.addTri('glow', wt0, wPeak, wt1, false)
    }
  }

  // Carved golden drum cornice + glowing turquoise/amber collar ring below the bulbous swell
  m.addTorusRing('accent', x, yDrumTop - 0.12, z, radius + 0.22, 0.28, drumSides, 6)
  m.addTorusRing('glow', x, yDrumTop + 0.14, z, radius * 0.96, 0.15, drumSides, 5)

  // 2. Sculpted ribbed bulbous onion dome body (C1 double-curved profile).
  const latSteps = 16
  const lonSteps = Math.max(16, ribs * 2)
  const ribAmp = radius * 0.048

  for (let il = 0; il < latSteps; il++) {
    const t0 = il / latSteps
    const t1 = (il + 1) / latSteps
    const p0 = onionDomeProfile(t0, swell)
    const p1 = onionDomeProfile(t1, swell)
    const y0 = yDrumTop + t0 * domeHeight
    const y1 = yDrumTop + t1 * domeHeight
    // Fade rib flute relief smoothly at the drum neck and pointed apex
    const flute0 = Math.sin(t0 * Math.PI)
    const flute1 = Math.sin(t1 * Math.PI)

    for (let j = 0; j < lonSteps; j++) {
      const a0 = (j / lonSteps) * Math.PI * 2
      const a1 = ((j + 1) / lonSteps) * Math.PI * 2
      const isRib0 = j % 2 === 0
      const isRib1 = (j + 1) % 2 === 0
      const r00 = radius * p0 + (isRib0 ? ribAmp * flute0 : 0)
      const r10 = radius * p0 + (isRib1 ? ribAmp * flute0 : 0)
      const r01 = radius * p1 + (isRib0 ? ribAmp * flute1 : 0)
      const r11 = radius * p1 + (isRib1 ? ribAmp * flute1 : 0)

      const v00: V3 = [x + Math.cos(a0) * r00, y0, z + Math.sin(a0) * r00]
      const v10: V3 = [x + Math.cos(a1) * r10, y0, z + Math.sin(a1) * r10]
      const v01: V3 = [x + Math.cos(a0) * r01, y1, z + Math.sin(a0) * r01]
      const v11: V3 = [x + Math.cos(a1) * r11, y1, z + Math.sin(a1) * r11]

      // Sculptural alternating ceramic & gilded rib relief along each lobe
      const role: ArchMaterialRole = il === latSteps - 1
        ? 'accent'
        : isRib0 && (j % 4 === 0)
          ? ribRole
          : domeRole
      if (il < latSteps - 1) {
        m.addQuad(role, v00, v01, v11, v10, il < 10)
      } else {
        const apex: V3 = [x, yDrumTop + domeHeight, z]
        m.addTri('accent', v00, apex, v10, false)
      }

      // Raised slender metallic/golden rib spine along every major flute crest
      if (isRib0 && j % 2 === 0 && il < latSteps - 1) {
        const lift = Math.max(0.06, radius * 0.011)
        const s0: V3 = [x + Math.cos(a0) * (r00 + lift), y0, z + Math.sin(a0) * (r00 + lift)]
        const s1: V3 = [x + Math.cos(a0) * (r01 + lift), y1, z + Math.sin(a0) * (r01 + lift)]
        m.addBeam(ribRole, s0, s1, Math.max(0.055, radius * 0.0085), false)
      }
    }
  }

  // 3. Upturned golden lotus crown & traditional Islamic graduated-orb `alam` finial spire + sci-fi halo.
  const apexY = yDrumTop + domeHeight
  const fh = Math.max(2.6, finialHeight)
  m.addCylinder('accent', x, apexY - 0.3, z, radius * 0.14, radius * 0.04, 0.85, 10, false)
  m.addCylinder('accent', x, apexY + 0.3, z, 0.22, 0.05, fh, 8, false)
  // Graduated burnished-gold orbs ascending the finial
  for (const [frac, orbR] of [[0.22, 0.56], [0.46, 0.42], [0.68, 0.28]] as const) {
    const oy = apexY + fh * frac
    m.addCylinder('accent', x, oy - orbR * 0.6, z, orbR * 0.55, orbR, orbR * 0.6, 10, false)
    m.addCylinder('accent', x, oy, z, orbR, orbR * 0.4, orbR * 0.65, 10, false)
  }
  // Luminous futuristic crescent/beacon halo ring crowning the finial
  m.addTorusRing('glow', x, apexY + fh * 0.82, z, Math.max(0.7, radius * 0.09), 0.11, 14, 5)
  m.addCylinder('glow', x, apexY + fh * 0.84, z, 0.16, 0.02, fh * 0.22, 8, false)
}

/**
 * Emit a monumental pointed ogee / horseshoe drive-through arch with rectangular pishtaq frame,
 * recessed turquoise spandrels, procedural girih star rosettes, and suspended twilight lantern (#546).
 */
function emitOgeeArch(m: MeshCollector, a: OgeeArchSpec): void {
  const { x, y, z, yaw, halfSpan, height, depth, frameWidth, pishtaq = true, lantern = true, horseshoe = false } = a
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): V3 => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]

  const halfD = depth * 0.5
  const outerHalfW = halfSpan + frameWidth
  const topY = height + (pishtaq ? frameWidth * 1.05 : frameWidth * 0.55)
  const springY = height * 0.50

  // Sample half-profile of the pointed ogee curve from springline (u=0) to pointed crown (u=1)
  const curveSteps = 12
  const archHalf = (u: number): [number, number] => {
    // Smooth double-S ogee: bows gently outward near springline if horseshoe, inflects at u=0.58, sharp pointed tip at u=1
    const baseArcX = Math.cos(u * Math.PI * 0.5) * halfSpan
    const ogeePinch = Math.sin(u * Math.PI) * (u > 0.52 ? -0.14 * halfSpan * ((u - 0.52) / 0.48) : (horseshoe ? 0.07 * halfSpan : 0.02 * halfSpan))
    const rx = Math.max(0, baseArcX + ogeePinch)
    const ry = springY + (height - springY) * (Math.sin(u * Math.PI * 0.5) * 0.72 + u * 0.28)
    return [rx, ry]
  }

  // Side jamb piers from y = -1.5 m (seated into plinth) up to springline
  for (const side of [-1, 1]) {
    const pierCenterX = side * (halfSpan + frameWidth * 0.5)
    const [px, py, pz] = pt(pierCenterX, (springY - 1.5) * 0.5, 0)
    m.addBox('shell', px, py, pz, frameWidth * 0.5, (springY + 1.5) * 0.5, halfD, yaw, true)
    // Decorative slender golden colonnettes framing the portal jambs
    for (const faceZ of [-1, 1]) {
      const [cx, , cz] = pt(side * (halfSpan + 0.18), 0, faceZ * (halfD + 0.12))
      m.addCylinder('accent', cx, y, cz, 0.22, 0.20, springY, 8, false)
    }
  }

  // Pointed ogee arch vault & spandrel wall faces on both sides
  for (const side of [-1, 1]) {
    for (let i = 0; i < curveSteps; i++) {
      const u0 = i / curveSteps, u1 = (i + 1) / curveSteps
      const [x0, y0] = archHalf(u0)
      const [x1, y1] = archHalf(u1)
      const ix0 = side * x0, ix1 = side * x1
      const ox0 = pishtaq ? side * outerHalfW : side * (x0 + frameWidth * 0.85)
      const ox1 = pishtaq ? side * outerHalfW : side * (x1 + frameWidth * 0.85)
      const oy0 = pishtaq ? topY : y0 + frameWidth * 0.75
      const oy1 = pishtaq ? topY : y1 + frameWidth * 0.75

      // Intrados (underside vault soffit of the pointed arch, collidable!)
      if (side === 1) {
        m.addQuad('shell', pt(ix0, y0, -halfD), pt(ix0, y0, halfD), pt(ix1, y1, halfD), pt(ix1, y1, -halfD), true)
      } else {
        m.addQuad('shell', pt(ix0, y0, halfD), pt(ix0, y0, -halfD), pt(ix1, y1, -halfD), pt(ix1, y1, halfD), true)
      }

      // Recessed turquoise/lapis ceramic spandrel front & back walls (solid vertical fill to topY!)
      const spandrelRole: ArchMaterialRole = pishtaq ? 'trim' : 'shell'
      const fz = halfD * 0.88
      const sx0 = pishtaq ? ix0 : ox0
      const sx1 = pishtaq ? ix1 : ox1
      if (side === 1) {
        m.addQuad(spandrelRole, pt(ix0, y0, fz), pt(sx0, oy0, fz), pt(sx1, oy1, fz), pt(ix1, y1, fz), false)
        m.addQuad(spandrelRole, pt(sx0, oy0, -fz), pt(ix0, y0, -fz), pt(ix1, y1, -fz), pt(sx1, oy1, -fz), false)
      } else {
        m.addQuad(spandrelRole, pt(sx0, oy0, fz), pt(ix0, y0, fz), pt(ix1, y1, fz), pt(sx1, oy1, fz), false)
        m.addQuad(spandrelRole, pt(ix0, y0, -fz), pt(sx0, oy0, -fz), pt(sx1, oy1, -fz), pt(ix1, y1, -fz), false)
      }

      // Glowing golden ogee arch trim molding outlining the pointed curve on both facades
      for (const faceZ of [-1, 1]) {
        m.addBeam('accent', pt(ix0, y0, faceZ * (halfD + 0.04)), pt(ix1, y1, faceZ * (halfD + 0.04)), 0.14, false)
        m.addBeam('glow', pt(ix0, y0, faceZ * (halfD - 0.12)), pt(ix1, y1, faceZ * (halfD - 0.12)), 0.06, false)
      }
    }
    // Fill side spandrel cheeks between halfSpan and outerHalfW cleanly up to topY
    if (pishtaq) {
      const fz = halfD * 0.88
      const innerX = side * halfSpan
      const outerX = side * outerHalfW
      if (side === 1) {
        m.addQuad('trim', pt(innerX, springY, fz), pt(outerX, springY, fz), pt(outerX, topY, fz), pt(innerX, topY, fz), false)
        m.addQuad('trim', pt(outerX, springY, -fz), pt(innerX, springY, -fz), pt(innerX, topY, -fz), pt(outerX, topY, -fz), false)
      } else {
        m.addQuad('trim', pt(outerX, springY, fz), pt(innerX, springY, fz), pt(innerX, topY, fz), pt(outerX, topY, fz), false)
        m.addQuad('trim', pt(innerX, springY, -fz), pt(outerX, springY, -fz), pt(outerX, topY, -fz), pt(innerX, topY, -fz), false)
      }
    }
  }

  // Monumental pishtaq top cornice, outer side pilasters, and inlaid girih spandrel medallions
  if (pishtaq) {
    const [tx, ty, tz] = pt(0, topY + 0.45, 0)
    m.addBox('shell', tx, ty, tz, outerHalfW + 0.55, 0.55, halfD + 0.25, yaw, true)
    const [gx, gy, gz] = pt(0, topY + 1.05, 0)
    m.addBox('accent', gx, gy, gz, outerHalfW + 0.72, 0.18, halfD + 0.34, yaw, false)
    for (const side of [-1, 1]) {
      const [px, py, pz] = pt(side * (outerHalfW - 0.35), (topY + springY) * 0.5, 0)
      m.addBox('shell', px, py, pz, 0.45, (topY - springY) * 0.5, halfD + 0.12, yaw, true)
      // Inlaid 8-fold girih geometric star rosettes on front & rear spandrel cheeks
      const rosR = Math.min(frameWidth * 0.62, (topY - springY) * 0.28)
      if (rosR >= 0.7) {
        for (const faceZ of [-1, 1]) {
          const [rx, ry, rz] = pt(side * (halfSpan + frameWidth * 0.18), height - rosR * 0.45, faceZ * (halfD * 0.92))
          emitGirihRosette(m, {
            kind: 'girih-rosette',
            x: rx, y: ry, z: rz,
            radius: rosR,
            points: 8,
            orientation: 'vertical',
            yaw: yaw + (faceZ < 0 ? Math.PI : 0),
            glowCenter: true,
          })
        }
      }
    }
  }

  // Suspended glowing Arabian Nights geometric twilight lantern hanging cleanly from pointed crown
  if (lantern && height >= 6.0) {
    const [lx, , lz] = pt(0, 0, 0)
    const chainTop = y + height - 0.1
    const lanternY = y + height - 1.35
    m.addBeam('accent', [lx, chainTop, lz], [lx, lanternY + 0.45, lz], 0.04, false)
    m.addCylinder('accent', lx, lanternY + 0.35, lz, 0.38, 0.06, 0.35, 6, false)
    m.addCylinder('glow', lx, lanternY - 0.28, lz, 0.30, 0.34, 0.64, 6, false)
    m.addCylinder('accent', lx, lanternY - 0.58, lz, 0.05, 0.30, 0.30, 6, false)
  }
}

/**
 * Emit a slender fluted futuristic Arabian Nights minaret sky-spire with cantilevered
 * muqarnas balconies, open lantern pavilion, miniature ribbed onion cupola & glowing beacon rings (#546).
 */
function emitMinaret(m: MeshCollector, s: MinaretSpireSpec): void {
  const { x, y, z, baseRadius, height, flutes, balconies, haloRings, finialHeight = height * 0.16 } = s

  // Grounded octagonal alabaster plinth base anchored into terrain
  const plinthH = Math.min(6.0, height * 0.14)
  m.addCylinder('shell', x, y - 5.5, z, baseRadius * 1.48, baseRadius * 1.28, plinthH + 5.5, 8, true)
  m.addTorusRing('accent', x, y + plinthH, z, baseRadius * 1.30, 0.22, 8, 5)

  // Slender fluted shaft ascending from plinth to lantern pavilion
  const shaftStart = y + plinthH
  const pavilionH = Math.max(4.2, height * 0.11)
  const shaftH = height - plinthH - pavilionH
  const topR = baseRadius * 0.58
  const sides = Math.max(10, flutes)
  const shaftSegs = 6
  for (let seg = 0; seg < shaftSegs; seg++) {
    const t0 = seg / shaftSegs, t1 = (seg + 1) / shaftSegs
    const y0 = shaftStart + t0 * shaftH, y1 = shaftStart + t1 * shaftH
    const r0 = baseRadius + (topR - baseRadius) * t0
    const r1 = baseRadius + (topR - baseRadius) * t1
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2
      const a1 = ((i + 1) / sides) * Math.PI * 2
      const f0 = i % 2 === 0 ? 1.04 : 0.96
      const f1 = (i + 1) % 2 === 0 ? 1.04 : 0.96
      const b0: V3 = [x + Math.cos(a0) * r0 * f0, y0, z + Math.sin(a0) * r0 * f0]
      const b1: V3 = [x + Math.cos(a1) * r0 * f1, y0, z + Math.sin(a1) * r0 * f1]
      const u0: V3 = [x + Math.cos(a0) * r1 * f0, y1, z + Math.sin(a0) * r1 * f0]
      const u1: V3 = [x + Math.cos(a1) * r1 * f1, y1, z + Math.sin(a1) * r1 * f1]
      m.addQuad(i % 4 === 0 ? 'trim' : 'shell', b0, u0, u1, b1, seg < 2)
    }
  }

  // Cantilevered muqarnas-corbeled balconies with carved gold parapets and warm twilight glow bands
  for (let b = 0; b < balconies; b++) {
    const frac = 0.44 + (b / Math.max(1, balconies)) * 0.46
    const by = shaftStart + shaftH * frac
    const sr = baseRadius + (topR - baseRadius) * frac
    const balcR = sr * 1.62
    m.addCylinder('trim', x, by - 1.15, z, sr * 1.02, balcR, 1.15, 10, false)
    m.addTorusRing('glow', x, by - 0.15, z, balcR + 0.08, 0.14, 12, 5)
    m.addCylinder('accent', x, by, z, balcR, balcR * 1.02, 0.95, 10, false)
  }

  // Open-columned upper lantern pavilion housing a glowing starlight beacon core
  const pavY = shaftStart + shaftH
  const pavR = topR * 1.28
  m.addCylinder('accent', x, pavY - 0.35, z, pavR * 1.15, pavR * 1.15, 0.35, 8, false)
  const cols = 8
  for (let i = 0; i < cols; i++) {
    const a = (i / cols) * Math.PI * 2
    m.addCylinder('shell', x + Math.cos(a) * (pavR * 0.88), pavY, z + Math.sin(a) * (pavR * 0.88), 0.15, 0.13, pavilionH, 6, false)
  }
  m.addCylinder('glow', x, pavY + 0.35, z, pavR * 0.48, pavR * 0.42, pavilionH - 0.7, 10, false)

  // Miniature ribbed onion cupola + slender golden finial crowning the minaret
  emitOnionDome(m, {
    kind: 'onion-dome',
    x, y: pavY + pavilionH, z,
    radius: pavR * 1.02,
    domeHeight: pavR * 2.1,
    drumHeight: 0.75,
    ribs: 12,
    swell: 1.20,
    finialHeight,
    domeRole: 'trim',
    ribRole: 'accent',
    glowClerestory: false,
  })

  // Playful floating sci-fi luminous halo rings encircling the upper minaret
  for (let h = 0; h < haloRings; h++) {
    const hf = 0.58 + (h / Math.max(1, haloRings)) * 0.38
    const hr = (baseRadius + (topR - baseRadius) * hf) * 1.95
    m.addTorusRing('glow', x, shaftStart + shaftH * hf, z, hr, 0.14, 16, 5)
  }
}

/**
 * Emit a reflective geometric octagonal/dodecagonal desert oasis court basin (#546).
 */
function emitOasisPool(m: MeshCollector, p: OasisPoolSpec): void {
  const { x, y, z, radius, sides, fountain = true } = p
  const yFloor = y - 0.12
  const yWater = y + 0.16
  const yRim = y + 0.44
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2
    const a1 = ((i + 1) / sides) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const rIn = radius * 0.90
    const rOut = radius
    // Stepped alabaster & gold coping rim around pool perimeter
    const inB0: V3 = [x + c0 * rIn, yFloor, z + s0 * rIn]
    const inB1: V3 = [x + c1 * rIn, yFloor, z + s1 * rIn]
    const inT0: V3 = [x + c0 * rIn, yRim, z + s0 * rIn]
    const inT1: V3 = [x + c1 * rIn, yRim, z + s1 * rIn]
    const outT0: V3 = [x + c0 * rOut, yRim, z + s0 * rOut]
    const outT1: V3 = [x + c1 * rOut, yRim, z + s1 * rOut]
    const outB0: V3 = [x + c0 * (rOut + 0.45), y - 0.25, z + s0 * (rOut + 0.45)]
    const outB1: V3 = [x + c1 * (rOut + 0.45), y - 0.25, z + s1 * (rOut + 0.45)]
    m.addQuad('accent', inT0, outT0, outT1, inT1, true)
    m.addQuad('shell', outB0, outT0, outT1, outB1, true)
    m.addQuad('trim', inB0, inT0, inT1, inB1, false)
    // Submerged turquoise mosaic bed + crystal reflective water sheet
    m.addTri('trim', [x, yFloor, z], inB1, inB0, true)
    m.addTri('glass', [x, yWater, z], [x + c1 * rIn, yWater, z + s1 * rIn], [x + c0 * rIn, yWater, z + s0 * rIn], false)
  }
  m.addTorusRing('glow', x, yWater + 0.04, z, radius * 0.88, 0.08, sides, 5)
  if (fountain) {
    m.addCylinder('shell', x, yFloor, z, radius * 0.20, radius * 0.14, 0.95, 8, true)
    m.addCylinder('accent', x, yFloor + 0.95, z, radius * 0.24, radius * 0.18, 0.28, 8, false)
    m.addCylinder('glow', x, yFloor + 1.15, z, 0.35, 0.08, 1.85, 8, false)
  }
}

/** Build all visual meshes, biosphere anchors, and collider triangles from a `SpaceBasePlan`. */
export function buildSpaceBaseGeometry(plan: SpaceBasePlan): BuiltSpaceBase {
  const m = new MeshCollector()
  for (const prim of plan.primitives) {
    switch (prim.kind) {
      case 'plinth': emitPlinth(m, prim); break
      case 'deck': emitDeck(m, prim); break
      case 'ramp': emitRamp(m, prim); break
      case 'overpass': emitOverpass(m, prim); break
      case 'skybridge': emitSkybridge(m, prim); break
      case 'room': emitRoom(m, prim); break
      case 'dome': emitDome(m, prim); break
      case 'spire': emitSpire(m, prim); break
      case 'arch': emitSweepingArch(m, prim); break
      case 'onion-dome': emitOnionDome(m, prim); break
      case 'ogee-arch': emitOgeeArch(m, prim); break
      case 'minaret': emitMinaret(m, prim); break
      case 'girih-rosette': emitGirihRosette(m, prim); break
      case 'oasis-pool': emitOasisPool(m, prim); break
    }
  }
  return m.finish(plan)
}

/** Surface PBR + emissive metadata per opaque role: [roughness, metalness, emissiveBoost, pulseAmount]. */
const ROLE_SURFACE: Readonly<Record<Exclude<ArchMaterialRole, 'glass'>, readonly [number, number, number, number]>> = {
  shell: [0.38, 0.22, 0.0, 0.0],
  deck: [0.64, 0.14, 0.0, 0.0],
  trim: [0.34, 0.56, 0.0, 0.0],
  accent: [0.40, 0.28, 0.12, 0.0],
  glow: [0.20, 0.08, 2.25, 0.18],
  soil: [0.90, 0.02, 0.0, 0.0],
  foliage: [0.58, 0.04, 0.14, 0.0],
  blossom: [0.32, 0.06, 1.35, 0.22],
}

/**
 * Merge all opaque architectural + botanical roles into 1 vertex-coloured `BufferGeometry`
 * with packed `aSurface` (`vec4(roughness, metalness, emissiveBoost, pulseAmount)`) so a whole
 * multi-structure space base draws in ONE opaque draw call.
 */
export function buildMergedSolidBuffer(built: BuiltSpaceBase): THREE.BufferGeometry {
  let totalVerts = 0
  let totalIdx = 0
  for (const role of OPAQUE_ARCH_ROLES) {
    const d = built.meshes[role]
    totalVerts += d.positions.length / 3
    totalIdx += d.indices.length
  }
  const positions = new Float32Array(totalVerts * 3)
  const normals = new Float32Array(totalVerts * 3)
  const colors = new Float32Array(totalVerts * 3)
  const surfaces = new Float32Array(totalVerts * 4)
  const indices = new Uint32Array(totalIdx)
  const tmpColor = new THREE.Color()

  let vCursor = 0
  let iCursor = 0
  const pal = built.plan.palette
  for (const role of OPAQUE_ARCH_ROLES) {
    const d = built.meshes[role]
    const vCount = d.positions.length / 3
    if (vCount === 0) continue
    positions.set(d.positions, vCursor * 3)
    normals.set(d.normals, vCursor * 3)
    tmpColor.set(pal[role])
    const [rough, metal, emis, pulse] = ROLE_SURFACE[role as Exclude<ArchMaterialRole, 'glass'>]
    for (let v = 0; v < vCount; v++) {
      const cOff = (vCursor + v) * 3
      colors[cOff] = tmpColor.r
      colors[cOff + 1] = tmpColor.g
      colors[cOff + 2] = tmpColor.b
      const sOff = (vCursor + v) * 4
      surfaces[sOff] = rough
      surfaces[sOff + 1] = metal
      surfaces[sOff + 2] = emis
      surfaces[sOff + 3] = pulse
    }
    for (let k = 0; k < d.indices.length; k++) {
      indices[iCursor + k] = d.indices[k] + vCursor
    }
    vCursor += vCount
    iCursor += d.indices.length
  }

  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geom.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geom.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geom.setAttribute('aSurface', new THREE.BufferAttribute(surfaces, 4))
  geom.setIndex(new THREE.BufferAttribute(indices, 1))
  geom.computeBoundingBox()
  geom.computeBoundingSphere()
  return geom
}

/** Build the crystal glass `BufferGeometry` for all Buckminster domes & hangar skylights in 1 draw call. */
export function buildGlassBuffer(built: BuiltSpaceBase): THREE.BufferGeometry | null {
  const d = built.meshes.glass
  if (d.indices.length === 0) return null
  const geom = new THREE.BufferGeometry()
  geom.setAttribute('position', new THREE.BufferAttribute(d.positions, 3))
  geom.setAttribute('normal', new THREE.BufferAttribute(d.normals, 3))
  geom.setIndex(new THREE.BufferAttribute(d.indices, 1))
  geom.computeBoundingBox()
  geom.computeBoundingSphere()
  return geom
}

/** Create a Three.js `Group` wearing the archetype's palette for standalone tests or lab display. */
export function buildSpaceBaseThreeGroup(built: BuiltSpaceBase): THREE.Group {
  const group = new THREE.Group()
  group.name = `space-base-${built.plan.archetype}-${built.plan.seed}`
  const pal = built.plan.palette
  for (const role of ALL_ARCH_ROLES) {
    const data = built.meshes[role]
    if (data.indices.length === 0) continue
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
    geom.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3))
    geom.setIndex(new THREE.BufferAttribute(data.indices, 1))
    geom.computeBoundingBox()
    geom.computeBoundingSphere()
    const isGlass = role === 'glass'
    const isGlow = role === 'glow' || role === 'blossom'
    const mat = new THREE.MeshStandardMaterial({
      color: pal[role],
      roughness: isGlass ? 0.14 : isGlow ? 0.22 : role === 'deck' ? 0.65 : role === 'soil' ? 0.9 : 0.42,
      metalness: isGlass ? 0.15 : role === 'trim' ? 0.55 : role === 'foliage' || role === 'soil' ? 0.04 : 0.18,
      emissive: isGlow ? pal[role] : isGlass ? pal.glass : 0x000000,
      emissiveIntensity: role === 'glow' ? 2.2 : role === 'blossom' ? 1.3 : isGlass ? 0.22 : 0,
      transparent: isGlass,
      opacity: isGlass ? 0.36 : 1,
      side: THREE.DoubleSide,
    })
    const mesh = new THREE.Mesh(geom, mat)
    mesh.name = `${group.name}-${role}`
    mesh.castShadow = !isGlass
    mesh.receiveShadow = true
    group.add(mesh)
  }
  return group
}

/** Attach Rapier static trimesh collider for all drivable decks, ramps, skybridges, curbs, and domes. */
export function attachSpaceBaseCollider(
  world: RAPIER.World,
  built: BuiltSpaceBase,
  origin: { readonly x: number; readonly y: number; readonly z: number } = { x: 0, y: 0, z: 0 },
  yaw = 0,
): RAPIER.Collider {
  const halfYaw = yaw * 0.5
  const desc = RAPIER.ColliderDesc.trimesh(
    built.collider.vertices,
    built.collider.indices,
    RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
  )
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    .setFriction(0.9)
    .setTranslation(origin.x, origin.y, origin.z)
    .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
  return world.createCollider(desc)
}

/** Export a `BuiltSpaceBase` (plus an optional Omega Leviathan scale silhouette) to OBJ text for Blender renders. */
export function exportSpaceBaseObj(built: BuiltSpaceBase, includeScaleVehicle = true): string {
  const lines: string[] = [`# Mira SpaceBase ${built.plan.archetype} seed=${built.plan.seed}`]
  let vOffset = 1
  for (const role of ALL_ARCH_ROLES) {
    const data = built.meshes[role]
    if (data.indices.length === 0) continue
    lines.push(`o base_${role}`, `usemtl ${role}`)
    for (let i = 0; i < data.positions.length; i += 3) {
      lines.push(`v ${data.positions[i].toFixed(4)} ${data.positions[i + 1].toFixed(4)} ${data.positions[i + 2].toFixed(4)}`)
    }
    for (let i = 0; i < data.indices.length; i += 3) {
      lines.push(`f ${data.indices[i] + vOffset} ${data.indices[i + 1] + vOffset} ${data.indices[i + 2] + vOffset}`)
    }
    vOffset += data.positions.length / 3
  }
  if (includeScaleVehicle) {
    const pose = built.plan.scaleVehiclePose
    const vm = new MeshCollector()
    const cosY = Math.cos(pose.yaw), sinY = Math.sin(pose.yaw)
    const pt = (lx: number, ly: number, lz: number): V3 => [
      pose.x + lx * cosY + lz * sinY, pose.y + ly, pose.z - lx * sinY + lz * cosY,
    ]
    const [bx, by, bz] = pt(0, 1.35, 0)
    vm.addBox('accent', bx, by, bz, LEVIATHAN_ENVELOPE.width * 0.44, 0.58, LEVIATHAN_ENVELOPE.length * 0.48, pose.yaw)
    const [cx, cy, cz] = pt(0, 2.38, -0.35)
    vm.addBox('glass', cx, cy, cz, LEVIATHAN_ENVELOPE.width * 0.38, 0.48, LEVIATHAN_ENVELOPE.length * 0.28, pose.yaw)
    for (const wz of [-1.9, 1.0, 2.25]) {
      for (const side of [-1, 1]) {
        const [wx, wy, wzz] = pt(side * 1.18, 0.62, wz)
        vm.addBox('trim', wx, wy, wzz, 0.24, 0.62, 0.62, pose.yaw)
      }
    }
    const [hx, hy, hz] = pt(0, 1.45, -LEVIATHAN_ENVELOPE.length * 0.49)
    vm.addBox('glow', hx, hy, hz, 0.9, 0.14, 0.08, pose.yaw)
    const vBuilt = vm.finish(built.plan)
    for (const role of ALL_ARCH_ROLES) {
      const data = vBuilt.meshes[role]
      if (data.indices.length === 0) continue
      lines.push(`o leviathan_${role}`, `usemtl vehicle_${role}`)
      for (let i = 0; i < data.positions.length; i += 3) {
        lines.push(`v ${data.positions[i].toFixed(4)} ${data.positions[i + 1].toFixed(4)} ${data.positions[i + 2].toFixed(4)}`)
      }
      for (let i = 0; i < data.indices.length; i += 3) {
        lines.push(`f ${data.indices[i] + vOffset} ${data.indices[i + 1] + vOffset} ${data.indices[i + 2] + vOffset}`)
      }
      vOffset += data.positions.length / 3
    }
  }
  return lines.join('\n') + '\n'
}
