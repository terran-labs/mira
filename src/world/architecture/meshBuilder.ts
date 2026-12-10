/**
 * Composable procedural mesh & Rapier collider builder for `src/world/architecture/` (#542).
 *
 * Turns any `SpaceBasePlan` into indexed triangle buffers grouped by `ArchMaterialRole`,
 * automatic drivable/structural Rapier trimesh collider descriptors, Three.js groups, and
 * lossless OBJ export for headless Blender preview renders.
 */
import * as THREE from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import {
  LEVIATHAN_ENVELOPE,
  type ArchMaterialRole,
  type DeckSpec,
  type DomeSpec,
  type OverpassSpec,
  type RampSpec,
  type RoomSpec,
  type SpaceBasePlan,
  type SpireSpec,
  type SweepingArchSpec,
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

export interface BuiltSpaceBase {
  readonly plan: SpaceBasePlan
  readonly meshes: Readonly<Record<ArchMaterialRole, RoleMeshData>>
  /** Combined drivable decks, ramps, overpasses, and solid walls for Rapier trimesh collision. */
  readonly collider: ColliderMeshData
  readonly triangleCount: number
  readonly bounds: { readonly min: [number, number, number]; readonly max: [number, number, number] }
}

const ROLES: readonly ArchMaterialRole[] = ['shell', 'deck', 'glass', 'glow', 'trim', 'accent']

class MeshCollector {
  private readonly pos: Record<ArchMaterialRole, number[]> = { shell: [], deck: [], glass: [], glow: [], trim: [], accent: [] }
  private readonly idx: Record<ArchMaterialRole, number[]> = { shell: [], deck: [], glass: [], glow: [], trim: [], accent: [] }
  private readonly colPos: number[] = []
  private readonly colIdx: number[] = []

  addTri(role: ArchMaterialRole, a: [number, number, number], b: [number, number, number], c: [number, number, number], collide = false): void {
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

  addQuad(role: ArchMaterialRole, a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number], collide = false): void {
    this.addTri(role, a, b, c, collide)
    this.addTri(role, a, c, d, collide)
  }

  addBox(
    role: ArchMaterialRole,
    cx: number, cy: number, cz: number,
    hx: number, hy: number, hz: number,
    yaw = 0,
    collide = false,
  ): void {
    const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
    const pt = (lx: number, ly: number, lz: number): [number, number, number] => [
      cx + lx * cosY + lz * sinY,
      cy + ly,
      cz - lx * sinY + lz * cosY,
    ]
    const p000 = pt(-hx, -hy, -hz), p100 = pt(hx, -hy, -hz), p110 = pt(hx, hy, -hz), p010 = pt(-hx, hy, -hz)
    const p001 = pt(-hx, -hy, hz), p101 = pt(hx, -hy, hz), p111 = pt(hx, hy, hz), p011 = pt(-hx, hy, hz)
    this.addQuad(role, p010, p110, p111, p011, collide) // +Y top
    this.addQuad(role, p001, p101, p100, p000, collide) // -Y bottom
    this.addQuad(role, p001, p011, p111, p101, collide) // +Z
    this.addQuad(role, p100, p110, p010, p000, collide) // -Z
    this.addQuad(role, p101, p111, p110, p100, collide) // +X
    this.addQuad(role, p000, p010, p011, p001, collide) // -X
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
    const topCenter: [number, number, number] = [x + leanX, y1, z + leanZ]
    const botCenter: [number, number, number] = [x, y0, z]
    for (let i = 0; i < sides; i++) {
      const a0 = (i / sides) * Math.PI * 2
      const a1 = ((i + 1) / sides) * Math.PI * 2
      const b0: [number, number, number] = [x + Math.cos(a0) * rBottom, y0, z + Math.sin(a0) * rBottom]
      const b1: [number, number, number] = [x + Math.cos(a1) * rBottom, y0, z + Math.sin(a1) * rBottom]
      const t0: [number, number, number] = [x + leanX + Math.cos(a0) * rTop, y1, z + leanZ + Math.sin(a0) * rTop]
      const t1: [number, number, number] = [x + leanX + Math.cos(a1) * rTop, y1, z + leanZ + Math.sin(a1) * rTop]
      this.addQuad(role, b0, t0, t1, b1, collide)
      if (rTop > 1e-3) this.addTri(role, topCenter, t1, t0, collide)
      if (rBottom > 1e-3) this.addTri(role, botCenter, b0, b1, collide)
    }
  }

  addTorusRing(
    role: ArchMaterialRole,
    cx: number, cy: number, cz: number,
    majorR: number, minorR: number,
    segU: number, segV = 8,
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
    for (const role of ROLES) {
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
      triangleCount: triCount,
      bounds: { min, max },
    }
  }
}

function emitDeck(m: MeshCollector, d: DeckSpec): void {
  const { x, y, z, radius, innerRadius = 0, sides, thickness, yaw = 0 } = d
  const yTop = y, yBot = y - thickness
  for (let i = 0; i < sides; i++) {
    const a0 = yaw + (i / sides) * Math.PI * 2
    const a1 = yaw + ((i + 1) / sides) * Math.PI * 2
    const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1)
    const oT0: [number, number, number] = [x + c0 * radius, yTop, z + s0 * radius]
    const oT1: [number, number, number] = [x + c1 * radius, yTop, z + s1 * radius]
    const oB0: [number, number, number] = [x + c0 * (radius * 0.96), yBot, z + s0 * (radius * 0.96)]
    const oB1: [number, number, number] = [x + c1 * (radius * 0.96), yBot, z + s1 * (radius * 0.96)]
    m.addQuad('shell', oB0, oT0, oT1, oB1, true)
    if (innerRadius > 0.2) {
      const iT0: [number, number, number] = [x + c0 * innerRadius, yTop, z + s0 * innerRadius]
      const iT1: [number, number, number] = [x + c1 * innerRadius, yTop, z + s1 * innerRadius]
      const iB0: [number, number, number] = [x + c0 * innerRadius, yBot, z + s0 * innerRadius]
      const iB1: [number, number, number] = [x + c1 * innerRadius, yBot, z + s1 * innerRadius]
      m.addQuad('deck', iT0, oT0, oT1, iT1, true)
      m.addQuad('shell', oB0, iB0, iB1, oB1, false)
      m.addQuad('shell', iT0, iB0, iB1, iT1, true)
    } else {
      m.addTri('deck', [x, yTop, z], oT1, oT0, true)
      m.addTri('shell', [x, yBot, z], oB0, oB1, false)
    }
  }
  if (d.glowRim) {
    m.addTorusRing('glow', x, yTop - thickness * 0.25, z, radius + 0.08, 0.16, sides, 6)
    if (innerRadius > 0.2) {
      m.addTorusRing('glow', x, yTop - thickness * 0.25, z, innerRadius - 0.08, 0.14, sides, 6)
    }
  }
  if (d.columns && d.columns > 0 && yBot > 0.2) {
    const colR = innerRadius > 0 ? (radius + innerRadius) * 0.5 : radius * 0.72
    for (let i = 0; i < d.columns; i++) {
      const a = yaw + ((i + 0.5) / d.columns) * Math.PI * 2
      m.addCylinder('shell', x + Math.cos(a) * colR, -1.0, z + Math.sin(a) * colR, 1.35, 0.95, yBot + 1.05, 8, true)
      m.addTorusRing('glow', x + Math.cos(a) * colR, yBot - 0.8, z + Math.sin(a) * colR, 1.15, 0.14, 10, 6)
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
    const lT0: [number, number, number] = [p0[0] - r0[0] * halfWidth, p0[1], p0[2] - r0[1] * halfWidth]
    const rT0: [number, number, number] = [p0[0] + r0[0] * halfWidth, p0[1], p0[2] + r0[1] * halfWidth]
    const lT1: [number, number, number] = [p1[0] - r1[0] * halfWidth, p1[1], p1[2] - r1[1] * halfWidth]
    const rT1: [number, number, number] = [p1[0] + r1[0] * halfWidth, p1[1], p1[2] + r1[1] * halfWidth]
    const subW = halfWidth * 0.88
    const lB0: [number, number, number] = [p0[0] - r0[0] * subW, p0[1] - thickness, p0[2] - r0[1] * subW]
    const rB0: [number, number, number] = [p0[0] + r0[0] * subW, p0[1] - thickness, p0[2] + r0[1] * subW]
    const lB1: [number, number, number] = [p1[0] - r1[0] * subW, p1[1] - thickness, p1[2] - r1[1] * subW]
    const rB1: [number, number, number] = [p1[0] + r1[0] * subW, p1[1] - thickness, p1[2] + r1[1] * subW]

    m.addQuad('deck', lT0, rT0, rT1, lT1, true)
    m.addQuad('shell', rB0, lB0, lB1, rB1, false)
    m.addQuad('shell', lB0, lT0, lT1, lB1, true)
    m.addQuad('shell', rT0, rB0, rB1, rT1, true)

    if (curbHeight > 0) {
      const cw = 0.34
      for (const s of [-1, 1]) {
        const inner = halfWidth - cw
        const outer = halfWidth + 0.08
        const a0: [number, number, number] = [p0[0] + r0[0] * s * inner, p0[1] + curbHeight, p0[2] + r0[1] * s * inner]
        const b0: [number, number, number] = [p0[0] + r0[0] * s * outer, p0[1] + curbHeight, p0[2] + r0[1] * s * outer]
        const a1: [number, number, number] = [p1[0] + r1[0] * s * inner, p1[1] + curbHeight, p1[2] + r1[1] * s * inner]
        const b1: [number, number, number] = [p1[0] + r1[0] * s * outer, p1[1] + curbHeight, p1[2] + r1[1] * s * outer]
        const role: ArchMaterialRole = glowRails ? 'glow' : 'trim'
        m.addQuad(role, a0, b0, b1, a1, false)
        const base0: [number, number, number] = [p0[0] + r0[0] * s * outer, p0[1], p0[2] + r0[1] * s * outer]
        const base1: [number, number, number] = [p1[0] + r1[0] * s * outer, p1[1], p1[2] + r1[1] * s * outer]
        m.addQuad(role, base0, b0, b1, base1, false)
      }
    }

    if (supportEvery > 0 && i > 0 && i % supportEvery === 0 && p0[1] > 1.8) {
      m.addCylinder('shell', p0[0], -1.0, p0[2], 1.15, 0.85, p0[1] - thickness + 1.05, 8, true)
      m.addTorusRing('glow', p0[0], p0[1] - thickness - 0.5, p0[2], 1.0, 0.12, 8, 6)
    }
  }
}

function emitRamp(m: MeshCollector, r: RampSpec): void {
  emitRibbon(m, r.points, r.halfWidth, r.thickness, false, r.curbHeight ?? 0.35, r.supportEvery ?? 4, Boolean(r.glowRails))
}

function emitOverpass(m: MeshCollector, o: OverpassSpec): void {
  const step = o.pylons && o.pylons > 0 ? Math.max(2, Math.floor(o.points.length / o.pylons)) : 4
  emitRibbon(m, o.points, o.halfWidth, o.thickness, Boolean(o.closed), 0.42, step, Boolean(o.glowRails))
}

function emitRoom(m: MeshCollector, r: RoomSpec): void {
  const { x, y, z, yaw, halfWidth, length, ceilingHeight, wallThickness, portalHalfWidth, portalHeight, ribCount = 6 } = r
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): [number, number, number] => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]
  const halfL = length * 0.5

  // Drivable hangar floor slab.
  m.addBox('deck', x, y - 0.35, z, halfWidth + wallThickness, 0.35, halfL, yaw, true)

  // Curved arched side walls + roof vault with optional skylight oculus strip.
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
      // Outer shell
      m.addQuad(role, pt(outerR0X, outerR0Y, z0), pt(outerR1X, outerR1Y, z0), pt(outerR1X, outerR1Y, z1), pt(outerR0X, outerR0Y, z1), role === 'shell')
      // Inner shell
      m.addQuad(role, pt(innerR1X, innerR1Y, z0), pt(innerR0X, innerR0Y, z0), pt(innerR0X, innerR0Y, z1), pt(innerR1X, innerR1Y, z1), role === 'shell')
    }
    // Glowing interior architectural structural rib rings.
    for (let ia = 0; ia < archSteps; ia++) {
      const a0 = (ia / archSteps) * Math.PI
      const a1 = ((ia + 1) / archSteps) * Math.PI
      const rx0 = Math.cos(a0) * (halfWidth - 0.15), ry0 = Math.sin(a0) * (ceilingHeight - 0.15)
      const rx1 = Math.cos(a1) * (halfWidth - 0.15), ry1 = Math.sin(a1) * (ceilingHeight - 0.15)
      m.addQuad('glow', pt(rx0, ry0, z0 - 0.18), pt(rx1, ry1, z0 - 0.18), pt(rx1, ry1, z0 + 0.18), pt(rx0, ry0, z0 + 0.18), false)
    }
  }

  // Flat drivable roof sky-terrace flanks on top of the pavilion vault.
  for (const side of [-1, 1]) {
    const [bx, by, bz] = pt(side * (halfWidth * 0.62), ceilingHeight + 0.65, 0)
    m.addBox('deck', bx, by, bz, halfWidth * 0.36, 0.35, halfL * 0.94, yaw, true)
  }

  // Front and rear end bulkheads leaving wide arched drive-through portals (`portalHalfWidth x portalHeight`).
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

  // Layered interior viewing balconies along both sides, keeping center lane >= 2 * portalHalfWidth wide.
  if (r.interiorBalconies) {
    const balcY = 5.4
    const balcW = Math.max(2.2, (halfWidth - portalHalfWidth - 1.2) * 0.5)
    for (const side of [-1, 1]) {
      const [bx, by, bz] = pt(side * (halfWidth - balcW - 0.5), balcY, 0)
      m.addBox('deck', bx, by, bz, balcW, 0.35, halfL * 0.78, yaw, true)
    }
  }
}

function emitDome(m: MeshCollector, d: DomeSpec): void {
  const { x, y, z, radius, subdivisions, portalHalfWidth = 0, portalHeight = 0, portalAxes = 4 } = d
  const latSteps = subdivisions === 2 ? 7 : 5
  const lonSteps = subdivisions === 2 ? 16 : 12

  const inPortal = (px: number, py: number, pz: number): boolean => {
    if (portalHalfWidth <= 0 || portalHeight <= 0 || py > portalHeight) return false
    const onZAxis = Math.abs(px) < portalHalfWidth && Math.abs(pz) > radius * 0.45
    const onXAxis = portalAxes === 4 && Math.abs(pz) < portalHalfWidth && Math.abs(px) > radius * 0.45
    return onZAxis || onXAxis
  }

  for (let il = 0; il < latSteps; il++) {
    const phi0 = (il / latSteps) * (Math.PI * 0.5)
    const phi1 = ((il + 1) / latSteps) * (Math.PI * 0.5)
    const r0 = Math.cos(phi0) * radius, y0 = Math.sin(phi0) * radius
    const r1 = Math.cos(phi1) * radius, y1 = Math.sin(phi1) * radius
    const stagger0 = (il % 2) * (Math.PI / lonSteps)
    const stagger1 = ((il + 1) % 2) * (Math.PI / lonSteps)
    for (let j = 0; j < lonSteps; j++) {
      const a0 = stagger0 + (j / lonSteps) * Math.PI * 2
      const a1 = stagger0 + ((j + 1) / lonSteps) * Math.PI * 2
      const b0 = stagger1 + (j / lonSteps) * Math.PI * 2
      const b1 = stagger1 + ((j + 1) / lonSteps) * Math.PI * 2
      const p00: [number, number, number] = [x + Math.cos(a0) * r0, y + y0, z + Math.sin(a0) * r0]
      const p10: [number, number, number] = [x + Math.cos(a1) * r0, y + y0, z + Math.sin(a1) * r0]
      const p01: [number, number, number] = [x + Math.cos(b0) * r1, y + y1, z + Math.sin(b0) * r1]
      const p11: [number, number, number] = [x + Math.cos(b1) * r1, y + y1, z + Math.sin(b1) * r1]
      const cx = (p00[0] + p10[0] + p01[0] + p11[0]) * 0.25 - x
      const cy = (p00[1] + p10[1] + p01[1] + p11[1]) * 0.25 - y
      const cz = (p00[2] + p10[2] + p01[2] + p11[2]) * 0.25 - z
      if (inPortal(cx, cy, cz)) continue
      // Geodesic triangulated glass panels + crisp white ceramic structural ribs.
      const role: ArchMaterialRole = il === 0 ? 'shell' : (j + il) % 3 === 0 ? 'shell' : 'glass'
      m.addTri(role, p00, p01, p10, true)
      if (il < latSteps - 1) m.addTri(role, p10, p01, p11, true)
    }
  }
  // Glowing equatorial/apex geodesic rings.
  if (d.haloRing) {
    m.addTorusRing('glow', x, y + radius * 0.52, z, radius * Math.cos(Math.PI * 0.17) + 0.12, 0.22, 24, 6)
    m.addTorusRing('glow', x, y + radius * 0.94, z, radius * 0.34, 0.22, 16, 6)
  }
}

function emitSpire(m: MeshCollector, s: SpireSpec): void {
  const { x, y, z, baseRadius, height, fins, haloRings, leanX = 0, leanZ = 0 } = s
  // Tapered main ceramic obelisk core.
  m.addCylinder('shell', x, y, z, baseRadius, baseRadius * 0.16, height * 0.88, 10, true, leanX, leanZ)
  // Glowing crystal beacon tip soaring into the sky.
  m.addCylinder('glow', x + leanX * 0.88, y + height * 0.84, z + leanZ * 0.88, baseRadius * 0.32, 0.05, height * 0.18, 8, false, leanX * 0.12, leanZ * 0.12)

  // Swept vertical architectural fins with glowing spine accents.
  for (let i = 0; i < fins; i++) {
    const a = (i / fins) * Math.PI * 2
    const ca = Math.cos(a), sa = Math.sin(a)
    const finR = baseRadius * 1.48
    const finH = height * 0.72
    const bIn: [number, number, number] = [x + ca * baseRadius * 0.6, y, z + sa * baseRadius * 0.6]
    const bOut: [number, number, number] = [x + ca * finR, y, z + sa * finR]
    const midOut: [number, number, number] = [x + leanX * 0.45 + ca * (finR * 0.82), y + finH * 0.45, z + leanZ * 0.45 + sa * (finR * 0.82)]
    const tip: [number, number, number] = [x + leanX * 0.75 + ca * baseRadius * 0.35, y + finH, z + leanZ * 0.75 + sa * baseRadius * 0.35]
    const px = -sa * 0.22, pz = ca * 0.22
    const off = (p: [number, number, number], sgn: number): [number, number, number] => [p[0] + px * sgn, p[1], p[2] + pz * sgn]
    m.addQuad('accent', off(bIn, 1), off(bOut, 1), off(midOut, 1), off(tip, 1), false)
    m.addQuad('accent', off(bOut, -1), off(bIn, -1), off(tip, -1), off(midOut, -1), false)
    m.addQuad('glow', off(bOut, -1), off(midOut, -1), off(midOut, 1), off(bOut, 1), false)
    m.addQuad('glow', off(midOut, -1), off(tip, -1), off(tip, 1), off(midOut, 1), false)
  }

  // Playful floating luminous halo rings encircling the spire.
  for (let i = 0; i < haloRings; i++) {
    const t = 0.28 + (i / Math.max(1, haloRings)) * 0.56
    const ringR = baseRadius * (1.55 - t * 0.65)
    m.addTorusRing('glow', x + leanX * t, y + height * t, z + leanZ * t, ringR, 0.18, 18, 6)
  }
}

function emitSweepingArch(m: MeshCollector, a: SweepingArchSpec): void {
  const { x, y, z, yaw, halfSpan, height, thickness, sweep, glowSpine } = a
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const pt = (lx: number, ly: number, lz: number): [number, number, number] => [
    x + lx * cosY + lz * sinY, y + ly, z - lx * sinY + lz * cosY,
  ]
  const segs = 18
  for (let i = 0; i < segs; i++) {
    const t0 = i / segs, t1 = (i + 1) / segs
    const ang0 = Math.PI * (1 - t0), ang1 = Math.PI * (1 - t1)
    const archPt = (ang: number, radOff: number, zOff: number): [number, number, number] => {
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

/** Build all visual meshes and drivable/structural collider triangles from a `SpaceBasePlan`. */
export function buildSpaceBaseGeometry(plan: SpaceBasePlan): BuiltSpaceBase {
  const m = new MeshCollector()
  for (const prim of plan.primitives) {
    switch (prim.kind) {
      case 'deck': emitDeck(m, prim); break
      case 'ramp': emitRamp(m, prim); break
      case 'overpass': emitOverpass(m, prim); break
      case 'room': emitRoom(m, prim); break
      case 'dome': emitDome(m, prim); break
      case 'spire': emitSpire(m, prim); break
      case 'arch': emitSweepingArch(m, prim); break
    }
  }
  return m.finish(plan)
}

/** Create a Three.js `Group` wearing the archetype's palette for live or lab display. */
export function buildSpaceBaseThreeGroup(built: BuiltSpaceBase): THREE.Group {
  const group = new THREE.Group()
  group.name = `space-base-${built.plan.archetype}-${built.plan.seed}`
  const pal = built.plan.palette
  for (const role of ROLES) {
    const data = built.meshes[role]
    if (data.indices.length === 0) continue
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
    geom.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3))
    geom.setIndex(new THREE.BufferAttribute(data.indices, 1))
    geom.computeBoundingBox()
    geom.computeBoundingSphere()
    const isGlass = role === 'glass'
    const isGlow = role === 'glow'
    const mat = new THREE.MeshStandardMaterial({
      color: pal[role],
      roughness: isGlass ? 0.14 : isGlow ? 0.2 : role === 'deck' ? 0.65 : 0.42,
      metalness: isGlass ? 0.15 : role === 'trim' ? 0.55 : 0.18,
      emissive: isGlow ? pal.glow : isGlass ? pal.glass : 0x000000,
      emissiveIntensity: isGlow ? 2.4 : isGlass ? 0.22 : 0,
      transparent: isGlass,
      opacity: isGlass ? 0.58 : 1,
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

/** Attach Rapier static trimesh collider for all drivable decks, ramps, overpasses, and walls. */
export function attachSpaceBaseCollider(
  world: RAPIER.World,
  built: BuiltSpaceBase,
  origin: { readonly x: number; readonly y: number; readonly z: number } = { x: 0, y: 0, z: 0 },
): RAPIER.Collider {
  const desc = RAPIER.ColliderDesc.trimesh(
    built.collider.vertices,
    built.collider.indices,
    RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
  )
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
    .setFriction(0.9)
    .setTranslation(origin.x, origin.y, origin.z)
  return world.createCollider(desc)
}

/** Export a `BuiltSpaceBase` (plus an optional Omega Leviathan scale silhouette) to OBJ text for Blender preview renders. */
export function exportSpaceBaseObj(built: BuiltSpaceBase, includeScaleVehicle = true): string {
  const lines: string[] = [`# Mira SpaceBase ${built.plan.archetype} seed=${built.plan.seed}`]
  let vOffset = 1
  for (const role of ROLES) {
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
    // Emit a recognizable 6x6 Omega Leviathan scale silhouette beside the main ramp/entrance.
    const pose = built.plan.scaleVehiclePose
    const vm = new MeshCollector()
    const cosY = Math.cos(pose.yaw), sinY = Math.sin(pose.yaw)
    const pt = (lx: number, ly: number, lz: number): [number, number, number] => [
      pose.x + lx * cosY + lz * sinY, pose.y + ly, pose.z - lx * sinY + lz * cosY,
    ]
    const [bx, by, bz] = pt(0, 1.35, 0)
    vm.addBox('accent', bx, by, bz, LEVIATHAN_ENVELOPE.width * 0.44, 0.58, LEVIATHAN_ENVELOPE.length * 0.48, pose.yaw)
    const [cx, cy, cz] = pt(0, 2.38, -0.35)
    vm.addBox('glass', cx, cy, cz, LEVIATHAN_ENVELOPE.width * 0.38, 0.48, LEVIATHAN_ENVELOPE.length * 0.28, pose.yaw)
    // 6 oversized wheels on 3 axles
    for (const wz of [-1.9, 1.0, 2.25]) {
      for (const side of [-1, 1]) {
        const [wx, wy, wzz] = pt(side * 1.18, 0.62, wz)
        vm.addBox('trim', wx, wy, wzz, 0.24, 0.62, 0.62, pose.yaw)
      }
    }
    const [hx, hy, hz] = pt(0, 1.45, -LEVIATHAN_ENVELOPE.length * 0.49)
    vm.addBox('glow', hx, hy, hz, 0.9, 0.14, 0.08, pose.yaw)
    const vBuilt = vm.finish(built.plan)
    for (const role of ROLES) {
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
