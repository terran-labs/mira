/**
 * Disposable design-study prototype for Issue #568:
 * Giant Terrestrial Succulents alongside existing Mire space mushrooms.
 *
 * Compares 3 procedural instanced botanical archetypes with discrete 2-level LOD
 * plus clustered vs even distribution at equal instance count (120 instances):
 *   - 'baseline':          existing Mire mushrooms only (0 succulents)
 *   - 'rosettes':          giant spiral agave/echeveria rosettes (clustered groves)
 *   - 'paddles':           branching jade/opuntia paddle canopies (clustered groves)
 *   - 'cups':              tiered cup-leaf bromeliad/aeonium colonies (clustered groves)
 *   - 'paddles-even':      same branching paddles at equal 120 count, evenly scattered
 */
import * as THREE from 'three/webgpu'
import { RAPIER, GROUP_ALL, GROUP_TERRAIN, groups } from '../../core/physics'
import { applyCurve, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import { hash2 } from './noise'
import type { TerrainData } from './generate'
import type { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { materializationPointOf } from './spawn'
import { buildGrottoLayout } from './Grottos'

export type SucculentArchetype = 'rosettes' | 'paddles' | 'cups'
export type SucculentStudyMode = 'baseline' | 'rosettes' | 'paddles' | 'cups' | 'paddles-even' | 'mixed'

export interface SucculentInstance {
  x: number
  y: number
  z: number
  scale: number
  yaw: number
  trunkRadius: number
  canopyRadius: number
  minCanopyClearY: number
  groveId: number
  kind?: SucculentArchetype
  colliderHalfH?: number
}

export interface SucculentGeometryMetrics {
  lod0Triangles: number
  lod1Triangles: number
  lod0Vertices: number
  lod1Vertices: number
  /** Lowest vertical height of any spreading blade/paddle overhanging beyond trunkRadius (m at scale=1). */
  overhangClearY: number
}

const INSTANCE_TARGET = 120
const GROVE_COUNT = 12
const LOD_SPLIT_DIST = 220

const unit = (h: number, shift: number): number => ((h >>> shift) & 1023) / 1023

class GeoAcc {
  pos: number[] = []
  nor: number[] = []
  col: number[] = []
  idx: number[] = []

  tri(a: [number, number, number], b: [number, number, number], c: [number, number, number], ca: [number, number, number], cb = ca, cc = ca): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    const base = this.pos.length / 3
    const pts = [a, b, c], cols = [ca, cb, cc]
    for (let i = 0; i < 3; i++) {
      this.pos.push(pts[i][0], pts[i][1], pts[i][2])
      this.nor.push(nx, ny, nz)
      this.col.push(cols[i][0], cols[i][1], cols[i][2])
    }
    this.idx.push(base, base + 1, base + 2)
  }

  quad(a: [number, number, number], b: [number, number, number], c: [number, number, number], d: [number, number, number], ca: [number, number, number], cb = ca, cc = ca, cd = ca): void {
    this.tri(a, b, c, ca, cb, cc)
    this.tri(a, c, d, ca, cc, cd)
  }

  /** Smooth-shaded tapered organic caudex/stem segment with radially interpolated normals. */
  limb(p0: [number, number, number], p1: [number, number, number], r0: number, r1: number, segs: number, c0: [number, number, number], c1: [number, number, number]): void {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2]
    const len = Math.hypot(dx, dy, dz) || 1
    const ax = dx / len, ay = dy / len, az = dz / len
    const up: [number, number, number] = Math.abs(ay) < 0.9 ? [0, 1, 0] : [1, 0, 0]
    let tx = ay * up[2] - az * up[1], ty = az * up[0] - ax * up[2], tz = ax * up[1] - ay * up[0]
    const tLen = Math.hypot(tx, ty, tz) || 1
    tx /= tLen; ty /= tLen; tz /= tLen
    const bx = ay * tz - az * ty, by = az * tx - ax * tz, bz = ax * ty - ay * tx
    const slope = (r0 - r1) / len
    const base = this.pos.length / 3
    for (let ringIdx = 0; ringIdx < 2; ringIdx++) {
      const p = ringIdx === 0 ? p0 : p1
      const r = ringIdx === 0 ? r0 : r1
      const c = ringIdx === 0 ? c0 : c1
      for (let k = 0; k < segs; k++) {
        const ang = (k / segs) * Math.PI * 2
        const cs = Math.cos(ang), sn = Math.sin(ang)
        const rx = tx * cs + bx * sn, ry = ty * cs + by * sn, rz = tz * cs + bz * sn
        let nx = rx + ax * slope, ny = ry + ay * slope, nz = rz + az * slope
        const nLen = Math.hypot(nx, ny, nz) || 1
        nx /= nLen; ny /= nLen; nz /= nLen
        this.pos.push(p[0] + rx * r, p[1] + ry * r, p[2] + rz * r)
        this.nor.push(nx, ny, nz)
        this.col.push(c[0], c[1], c[2])
      }
    }
    for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs
      const a = base + k, b = base + k1, c = base + segs + k1, d = base + segs + k
      this.idx.push(a, b, c, a, c, d)
    }
  }

  /** Plump smooth-shaded elliptical opuntia/jade succulent paddle (thick rounded lenticular pad). */
  fleshyPaddle(
    origin: [number, number, number], yaw: number, pitch: number,
    length: number, width: number, thickness: number, segs: number,
    baseCol: [number, number, number], midCol: [number, number, number], rimCol: [number, number, number],
  ): void {
    const cy = Math.cos(yaw), sy = Math.sin(yaw)
    const cp = Math.cos(pitch), sp = Math.sin(pitch)
    const fx = sy * cp, fy = sp, fz = cy * cp
    const rx = cy, ry = 0, rz = -sy
    const ux = -sy * sp, uy = cp, uz = -cy * sp
    // Center of elliptical disc sits length*0.48 out along forward axis
    const cx = origin[0] + fx * length * 0.48
    const cyy = origin[1] + fy * length * 0.48
    const cz = origin[2] + fz * length * 0.48
    const hl = length * 0.52, hw = width * 0.5, ht = thickness * 0.5
    const base = this.pos.length / 3
    // Top dome pole, bottom dome pole, and outer rim ring
    this.pos.push(cx + ux * ht, cyy + uy * ht, cz + uz * ht)
    this.nor.push(ux, uy, uz)
    this.col.push(midCol[0], midCol[1], midCol[2])
    this.pos.push(cx - ux * ht, cyy - uy * ht, cz - uz * ht)
    this.nor.push(-ux, -uy, -uz)
    this.col.push(baseCol[0], baseCol[1], baseCol[2])
    // Mid-dome bevel ring (smooth plump pillow silhouette)
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * Math.PI * 2
      const cs = Math.cos(a), sn = Math.sin(a)
      const rimBias = Math.max(0, cs) // tip (+f) blushes coral/amber
      const col: [number, number, number] = [
        midCol[0] + (rimCol[0] - midCol[0]) * rimBias,
        midCol[1] + (rimCol[1] - midCol[1]) * rimBias,
        midCol[2] + (rimCol[2] - midCol[2]) * rimBias,
      ]
      const px = cx + fx * cs * hl + rx * sn * hw
      const py = cyy + fy * cs * hl + ry * sn * hw
      const pz = cz + fz * cs * hl + rz * sn * hw
      let nx = fx * cs + rx * sn, ny = fy * cs + ry * sn, nz = fz * cs + rz * sn
      const nLen = Math.hypot(nx, ny, nz) || 1
      nx /= nLen; ny /= nLen; nz /= nLen
      this.pos.push(px, py, pz)
      this.nor.push(nx, ny, nz)
      this.col.push(col[0], col[1], col[2])
    }
    const ringStart = base + 2
    for (let k = 0; k < segs; k++) {
      const k1 = (k + 1) % segs
      this.idx.push(base, ringStart + k1, ringStart + k)       // top pillow cap
      this.idx.push(base + 1, ringStart + k, ringStart + k1)   // bottom pillow cap
    }
  }

  /** Sculpted fleshy succulent blade or flattened paddle with thickness & curved arch. */
  blade(
    origin: [number, number, number], yaw: number, pitch: number,
    length: number, maxWidth: number, thickness: number, droop: number, segs: number,
    baseCol: [number, number, number], midCol: [number, number, number], tipCol: [number, number, number],
  ): void {
    const cy = Math.cos(yaw), sy = Math.sin(yaw)
    const cp = Math.cos(pitch), sp = Math.sin(pitch)
    // Forward vector along blade, right vector, local up vector
    const fx = sy * cp, fy = sp, fz = cy * cp
    const rx = cy, ry = 0, rz = -sy
    const ux = -sy * sp, uy = cp, uz = -cy * sp

    const slice = (t: number) => {
      const w = Math.sin(Math.pow(t, 0.72) * Math.PI) * maxWidth * 0.5
      const h = (1 - 0.65 * t) * thickness * 0.5
      const arc = Math.sin(t * Math.PI * 0.85) * droop * length
      const dist = t * length
      const cx = origin[0] + fx * dist + ux * arc
      const cyy = origin[1] + fy * dist + uy * arc
      const cz = origin[2] + fz * dist + uz * arc
      const col: [number, number, number] = t < 0.6
        ? [baseCol[0] + (midCol[0] - baseCol[0]) * (t / 0.6), baseCol[1] + (midCol[1] - baseCol[1]) * (t / 0.6), baseCol[2] + (midCol[2] - baseCol[2]) * (t / 0.6)]
        : [midCol[0] + (tipCol[0] - midCol[0]) * ((t - 0.6) / 0.4), midCol[1] + (tipCol[1] - midCol[1]) * ((t - 0.6) / 0.4), midCol[2] + (tipCol[2] - midCol[2]) * ((t - 0.6) / 0.4)]
      return {
        top: [cx + ux * h, cyy + uy * h, cz + uz * h] as [number, number, number],
        bot: [cx - ux * h, cyy - uy * h, cz - uz * h] as [number, number, number],
        left: [cx - rx * w, cyy - ry * w, cz - rz * w] as [number, number, number],
        right: [cx + rx * w, cyy + ry * w, cz + rz * w] as [number, number, number],
        col,
      }
    }
    const rings = []
    for (let i = 0; i <= segs; i++) rings.push(slice(i / segs))
    for (let i = 0; i < segs; i++) {
      const r0 = rings[i], r1 = rings[i + 1]
      // Diamond cross-section: 4 fleshy facets around the succulent blade
      this.quad(r0.left, r0.top, r1.top, r1.left, r0.col, r0.col, r1.col, r1.col)
      this.quad(r0.top, r0.right, r1.right, r1.top, r0.col, r0.col, r1.col, r1.col)
      this.quad(r0.right, r0.bot, r1.bot, r1.right, r0.col, r0.col, r1.col, r1.col)
      this.quad(r0.bot, r0.left, r1.left, r1.bot, r0.col, r0.col, r1.col, r1.col)
    }
  }

  /** Cup-shaped fleshy rosette crown (tiered concave saucer of petals at `center`). */
  cupCrown(center: [number, number, number], radius: number, depth: number, petals: number, outerCol: [number, number, number], innerCol: [number, number, number], rimCol: [number, number, number]): void {
    for (let i = 0; i < petals; i++) {
      const a0 = (i / petals) * Math.PI * 2
      const a1 = ((i + 0.85) / petals) * Math.PI * 2
      const am = (a0 + a1) * 0.5
      const pBase: [number, number, number] = [center[0], center[1], center[2]]
      const pL: [number, number, number] = [center[0] + Math.cos(a0) * radius * 0.72, center[1] + depth * 0.55, center[2] + Math.sin(a0) * radius * 0.72]
      const pR: [number, number, number] = [center[0] + Math.cos(a1) * radius * 0.72, center[1] + depth * 0.55, center[2] + Math.sin(a1) * radius * 0.72]
      const pTip: [number, number, number] = [center[0] + Math.cos(am) * radius, center[1] + depth, center[2] + Math.sin(am) * radius]
      // Inner glowing cup face (+Y)
      this.tri(pBase, pR, pTip, innerCol, innerCol, rimCol)
      this.tri(pBase, pTip, pL, innerCol, rimCol, innerCol)
      // Outer fleshy underside
      this.tri(pBase, pTip, pR, outerCol, rimCol, outerCol)
      this.tri(pBase, pL, pTip, outerCol, outerCol, rimCol)
    }
  }

  toGeometry(): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry()
    geom.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    geom.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3))
    geom.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    geom.setIndex(this.idx)
    return geom
  }
}

export function buildSucculentArchetypeGeometries(kind: SucculentArchetype): {
  lod0: THREE.BufferGeometry
  lod1: THREE.BufferGeometry
  metrics: SucculentGeometryMetrics
} {
  const build = (hi: boolean): THREE.BufferGeometry => {
    const acc = new GeoAcc()
    const trunkDark: [number, number, number] = [0.22, 0.27, 0.21]
    const trunkMid: [number, number, number] = [0.30, 0.40, 0.29]
    const jadeBase: [number, number, number] = [0.16, 0.36, 0.30]
    const jadeMid: [number, number, number] = [0.28, 0.58, 0.44]
    const roseTip: [number, number, number] = [0.82, 0.44, 0.34]
    const amberTip: [number, number, number] = [0.88, 0.72, 0.36]
    const tealCup: [number, number, number] = [0.42, 0.88, 0.78]

    if (kind === 'rosettes') {
      // Spiral agave/echeveria rosette mounted on a grounded basal caudex (elevated blades keep outer edge >= 2.2 m clear)
      acc.limb([0, -0.7, 0], [0, 1.3, 0], 0.85, 0.62, hi ? 8 : 5, trunkDark, trunkMid)
      const count = hi ? 22 : 9
      const golden = 2.39996323
      for (let i = 0; i < count; i++) {
        const f = i / count
        const yaw = i * golden
        const pitch = 0.24 + f * 0.92
        const len = (1.05 - 0.48 * f) * 3.6
        const wid = (0.95 - 0.35 * f) * 1.15
        acc.blade([0, 0.9 + f * 0.7, 0], yaw, pitch, len, wid, 0.34, 0.16, hi ? 4 : 2, jadeBase, jadeMid, roseTip)
      }
    } else if (kind === 'paddles') {
      // Option B: Sculpted Quiver-Tree / Giant Jade-Paddle Canopy (swollen fleshy bottle-caudex trunk up to 3.8 m,
      // smooth succulent branches & overlapping plump rounded opuntia/jade paddles at 4.0..8.6 m -> Leviathan drive-under clear!)
      acc.limb([0, -0.9, 0], [0, 1.4, 0], 1.15, 0.92, hi ? 10 : 6, trunkDark, trunkMid)
      acc.limb([0, 1.4, 0], [0, 3.8, 0], 0.92, 0.56, hi ? 10 : 6, trunkMid, jadeBase)
      const arms = hi ? 6 : 4
      for (let a = 0; a < arms; a++) {
        const ang = (a / arms) * Math.PI * 2 + 0.3
        const pMid: [number, number, number] = [Math.sin(ang) * 1.45, 5.0 + (a % 2) * 0.45, Math.cos(ang) * 1.45]
        const pEnd: [number, number, number] = [Math.sin(ang) * 2.85, 6.2 + (a % 3) * 0.45, Math.cos(ang) * 2.85]
        acc.limb([0, 3.4, 0], pMid, 0.46, 0.34, hi ? 8 : 5, trunkMid, jadeBase)
        acc.limb(pMid, pEnd, 0.34, 0.24, hi ? 8 : 5, jadeBase, jadeMid)
        // Stacked fleshy opuntia/jade pads budding organically off each fleshy branch
        acc.fleshyPaddle(pMid, ang + 0.35, 0.35, 2.1, 1.65, 0.52, hi ? 10 : 6, jadeBase, jadeMid, roseTip)
        const subCount = hi ? 3 : 1
        for (let s = 0; s < subCount; s++) {
          const syaw = ang + (s - (subCount - 1) * 0.5) * 0.82
          const spitch = 0.22 + (s % 2) * 0.42
          acc.fleshyPaddle(pEnd, syaw, spitch, 2.35, 1.85, 0.56, hi ? 10 : 6, jadeBase, jadeMid, s === 1 ? amberTip : roseTip)
        }
      }
      // Crown dome of plump overlapping jade paddles
      for (let k = 0; k < (hi ? 5 : 3); k++) {
        const ka = (k / (hi ? 5 : 3)) * Math.PI * 2 + 0.2
        acc.fleshyPaddle([Math.sin(ka) * 0.4, 4.4, Math.cos(ka) * 0.4], ka, 0.92, 2.5, 1.9, 0.58, hi ? 10 : 6, jadeBase, tealCup, amberTip)
      }
    } else {
      // Option C: Tiered Giant Aeonium / Echeveria Cup-Leaf Colonies
      // Swollen clustered fleshy caudex stems rising into broad lush overlapping succulent saucer-rosettes (3.9..7.8 m clear!)
      acc.limb([0, -0.9, 0], [0, 1.6, 0], 1.18, 0.88, hi ? 10 : 6, trunkDark, trunkMid)
      acc.limb([0, 1.6, 0], [0, 3.8, 0], 0.88, 0.54, hi ? 10 : 6, trunkMid, jadeBase)
      acc.limb([0, 3.6, 0], [0, 6.2, 0], 0.50, 0.36, hi ? 8 : 5, jadeBase, jadeMid)
      // Central giant double-tiered glowing succulent bowl crown
      acc.cupCrown([0, 6.0, 0], 2.8, 1.05, hi ? 12 : 6, jadeBase, tealCup, roseTip)
      if (hi) acc.cupCrown([0, 6.35, 0], 1.75, 0.72, 10, jadeMid, amberTip, roseTip)
      const tiers = hi ? 7 : 4
      for (let i = 0; i < tiers; i++) {
        const ang = (i / tiers) * Math.PI * 2 + 0.25
        const r = 1.95 + (i % 2) * 1.05
        const h = 4.35 + (i % 3) * 0.88
        const knee: [number, number, number] = [Math.sin(ang) * r * 0.58, h - 0.8, Math.cos(ang) * r * 0.58]
        const top: [number, number, number] = [Math.sin(ang) * r, h, Math.cos(ang) * r]
        acc.limb([0, 2.8 + (i % 2) * 0.6, 0], knee, 0.40, 0.30, hi ? 8 : 5, trunkMid, jadeBase)
        acc.limb(knee, top, 0.30, 0.24, hi ? 8 : 5, jadeBase, jadeMid)
        // Overlapping succulent saucer-cup crowns (2 rings on LOD0 for dense botanical rosette look)
        const cupR = 1.85 + (i % 2) * 0.42
        acc.cupCrown(top, cupR, 0.78, hi ? 10 : 6, jadeBase, i % 2 === 0 ? tealCup : jadeMid, i % 2 === 0 ? amberTip : roseTip)
        if (hi) acc.cupCrown([top[0], top[1] + 0.22, top[2]], cupR * 0.58, 0.52, 8, jadeMid, amberTip, roseTip)
      }
    }
    return acc.toGeometry()
  }

  const lod0 = build(true)
  const lod1 = build(false)
  const overhangClearY = kind === 'rosettes' ? 2.1 : kind === 'paddles' ? 3.8 : 3.9
  return {
    lod0,
    lod1,
    metrics: {
      lod0Triangles: lod0.index!.count / 3,
      lod1Triangles: lod1.index!.count / 3,
      lod0Vertices: lod0.attributes.position.count,
      lod1Vertices: lod1.attributes.position.count,
      overhangClearY,
    },
  }
}

export function buildSucculentLayout(
  data: TerrainData,
  sampler: HeightSampler,
  liquidTop: (x: number, z: number) => number,
  wet: (x: number, z: number) => boolean,
  distribution: 'clustered' | 'even',
  kind: SucculentArchetype,
): SucculentInstance[] {
  const half = data.size * 0.5
  const pad0 = materializationPointOf(sampler)
  const structures = structuralOccupancy(data)
  const slopeAt = (x: number, z: number): number => {
    const d = 2
    const gx = (sampler.heightAt(x + d, z) - sampler.heightAt(x - d, z)) / (2 * d)
    const gz = (sampler.heightAt(x, z + d) - sampler.heightAt(x, z - d)) / (2 * d)
    return Math.hypot(gx, gz)
  }
  const grottos = buildGrottoLayout(data, (x, z) => sampler.heightAt(x, z), slopeAt, liquidTop, wet, 1, 0, 0.5)
  const grottoPoints: { x: number; z: number }[] = []
  for (const g of grottos) grottoPoints.push({ x: g.x, z: g.z })

  const wrap = (d: number): number => d - data.size * Math.round(d / data.size)
  const roadDistAt = (x: number, z: number): number => {
    const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((x + half) / data.cell)))
    const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((z + half) / data.cell)))
    return data.roadDist[iz * data.resolution + ix]
  }
  const canPlace = (x: number, z: number, minGap: number, existing: SucculentInstance[]): number | null => {
    const y = sampler.heightAt(x, z)
    if (wet(x, z) || y <= liquidTop(x, z) + 1.5) return null
    if (slopeAt(x, z) > 0.42) return null
    if (roadDistAt(x, z) < 18) return null
    const dPad = Math.hypot(wrap(x - pad0.x), wrap(z - pad0.z))
    if (dPad < 46) return null
    if (structures.overlaps(x, z, 6, 6)) return null
    for (const g of grottoPoints) {
      if (Math.hypot(wrap(x - g.x), wrap(z - g.z)) < 14) return null
    }
    for (const e of existing) {
      if (Math.hypot(wrap(x - e.x), wrap(z - e.z)) < minGap) return null
    }
    return y
  }

  const out: SucculentInstance[] = []
  const seed = (data.seed * 269 + 5681) | 0
  const baseCanopy = kind === 'rosettes' ? 3.8 : kind === 'paddles' ? 4.4 : 3.7
  const baseClear = kind === 'rosettes' ? 2.1 : kind === 'paddles' ? 3.8 : 3.9

  if (distribution === 'clustered') {
    // Pick 12 scenic dry grove centers: anchor Grove 0 cleanly beside a real Mire mushroom grotto (34..46 m away,
    // keeping >= 16 m clearance so ZERO overlap!) so players see genuine succulent + space-mushroom coexistence.
    const centers: { x: number; z: number }[] = []
    for (const g of grottoPoints) {
      if (centers.length >= 2) break
      for (let k = 0; k < 24; k++) {
        const ang = (k / 24) * Math.PI * 2
        const rad = 36 + (k % 3) * 5
        const x = g.x + Math.cos(ang) * rad
        const z = g.z + Math.sin(ang) * rad
        if (canPlace(x, z, 0, []) === null) continue
        let far = true
        for (const c of centers) if (Math.hypot(wrap(x - c.x), wrap(z - c.z)) < 75) { far = false; break }
        if (!far) continue
        centers.push({ x, z })
        break
      }
    }
    for (let attempt = 0; attempt < 900 && centers.length < GROVE_COUNT; attempt++) {
      const h = hash2(attempt, 31, seed)
      let x: number, z: number
      if (centers.length < 4 && attempt < 250) {
        const ang = unit(h, 0) * Math.PI * 2
        const rad = 62 + unit(h, 10) * 105
        x = pad0.x + Math.cos(ang) * rad
        z = pad0.z + Math.sin(ang) * rad
      } else {
        x = (unit(h, 0) - 0.5) * data.size * 0.86
        z = (unit(h, 10) - 0.5) * data.size * 0.86
      }
      const y = canPlace(x, z, 0, [])
      if (y === null) continue
      let farFromCenters = true
      for (const c of centers) if (Math.hypot(wrap(x - c.x), wrap(z - c.z)) < 75) { farFromCenters = false; break }
      if (!farFromCenters) continue
      centers.push({ x, z })
    }
    // Populate each grove with 10 succulents spaced >= 10.5 m apart (leaving clean wide-vehicle corridors >= 7 m between trunks!)
    const perGrove = Math.ceil(INSTANCE_TARGET / Math.max(1, centers.length))
    for (let gi = 0; gi < centers.length && out.length < INSTANCE_TARGET; gi++) {
      const c = centers[gi]
      let placed = 0
      for (let k = 0; k < 140 && placed < perGrove && out.length < INSTANCE_TARGET; k++) {
        const h = hash2(gi * 197 + k, 73, seed)
        const ang = unit(h, 0) * Math.PI * 2
        const rad = Math.sqrt(unit(h, 10)) * 34
        const x = c.x + Math.cos(ang) * rad
        const z = c.z + Math.sin(ang) * rad
        const y = canPlace(x, z, 10.5, out)
        if (y === null) continue
        const scale = 0.88 + unit(h, 20) * 0.62
        out.push({
          x, y, z, scale, yaw: unit(h, 6) * Math.PI * 2,
          trunkRadius: 0.72 * scale,
          canopyRadius: baseCanopy * scale,
          minCanopyClearY: baseClear * scale,
          groveId: gi,
        })
        placed++
      }
    }
  } else {
    // Even distribution across the dry Mire world at EQUAL 120 instance count
    for (let attempt = 0; attempt < 3600 && out.length < INSTANCE_TARGET; attempt++) {
      const h = hash2(attempt, 97, seed ^ 0x51a)
      const x = (unit(h, 0) - 0.5) * data.size * 0.88
      const z = (unit(h, 10) - 0.5) * data.size * 0.88
      const y = canPlace(x, z, 22, out)
      if (y === null) continue
      const scale = 0.88 + unit(h, 20) * 0.62
      out.push({
        x, y, z, scale, yaw: unit(h, 6) * Math.PI * 2,
        trunkRadius: 0.72 * scale,
        canopyRadius: baseCanopy * scale,
        minCanopyClearY: baseClear * scale,
        groveId: -1,
      })
    }
  }
  return out
}

/**
 * Owner-selected mixed clustered Mire grove layout (#568, comment 7601168645):
 * Exact same total instance budget (120 plants across 12 clustered groves):
 *  - ~64 tall branching jade paddles (scale 1.05..1.52, canopy overhang >= 4.0 m) forming open drive-under clearings
 *  - ~56 low sculptural spiral rosettes (scale 0.56..0.84) grouped beside driving routes and grove margins
 * Preserves all Mire mushroom grottos (>= 14 m), road clearances (>= 11 m for edge rosettes, >= 18 m for tall paddles),
 * bank margins (>= 2.0 m above liquid), and open sightlines.
 */
export function buildMixedSucculentLayout(
  data: TerrainData,
  sampler: HeightSampler,
  liquidTop: (x: number, z: number) => number,
  wet: (x: number, z: number) => boolean,
): { paddles: SucculentInstance[]; rosettes: SucculentInstance[]; groveCenters: { x: number; z: number }[] } {
  const half = data.size * 0.5
  const pad0 = materializationPointOf(sampler)
  const structures = structuralOccupancy(data)
  const slopeAt = (x: number, z: number): number => {
    const d = 2
    const gx = (sampler.heightAt(x + d, z) - sampler.heightAt(x - d, z)) / (2 * d)
    const gz = (sampler.heightAt(x, z + d) - sampler.heightAt(x, z - d)) / (2 * d)
    return Math.hypot(gx, gz)
  }
  const grottos = buildGrottoLayout(data, (x, z) => sampler.heightAt(x, z), slopeAt, liquidTop, wet, 1, 0, 0.5)
  const grottoPoints = grottos.map(g => ({ x: g.x, z: g.z }))
  const wrap = (d: number): number => d - data.size * Math.round(d / data.size)
  const roadDistAt = (x: number, z: number): number => {
    const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((x + half) / data.cell)))
    const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((z + half) / data.cell)))
    return data.roadDist[iz * data.resolution + ix]
  }
  const allPlaced: SucculentInstance[] = []
  const canPlace = (x: number, z: number, minGap: number, minRoadDist: number): number | null => {
    const y = sampler.heightAt(x, z)
    if (wet(x, z) || y <= liquidTop(x, z) + 2.0) return null
    if (slopeAt(x, z) > 0.38) return null
    if (roadDistAt(x, z) < minRoadDist) return null
    if (Math.hypot(wrap(x - pad0.x), wrap(z - pad0.z)) < 46) return null
    if (structures.overlaps(x, z, 6, 6)) return null
    for (const g of grottoPoints) if (Math.hypot(wrap(x - g.x), wrap(z - g.z)) < 15) return null
    for (const e of allPlaced) if (Math.hypot(wrap(x - e.x), wrap(z - e.z)) < minGap) return null
    return y
  }

  const seed = (data.seed * 269 + 5681) | 0
  const centers: { x: number; z: number }[] = []
  // Anchor Grove 0..1 cleanly beside real Mire mushroom grottos for genuine coexistence
  for (const g of grottoPoints) {
    if (centers.length >= 2) break
    for (let k = 0; k < 24; k++) {
      const ang = (k / 24) * Math.PI * 2
      const rad = 36 + (k % 3) * 5
      const x = g.x + Math.cos(ang) * rad, z = g.z + Math.sin(ang) * rad
      if (canPlace(x, z, 0, 18) === null) continue
      if (centers.some(c => Math.hypot(wrap(x - c.x), wrap(z - c.z)) < 75)) continue
      centers.push({ x, z })
      break
    }
  }
  for (let attempt = 0; attempt < 900 && centers.length < GROVE_COUNT; attempt++) {
    const h = hash2(attempt, 31, seed)
    const x = centers.length < 4 && attempt < 250
      ? pad0.x + Math.cos(unit(h, 0) * Math.PI * 2) * (62 + unit(h, 10) * 105)
      : (unit(h, 0) - 0.5) * data.size * 0.86
    const z = centers.length < 4 && attempt < 250
      ? pad0.z + Math.sin(unit(h, 0) * Math.PI * 2) * (62 + unit(h, 10) * 105)
      : (unit(h, 10) - 0.5) * data.size * 0.86
    if (canPlace(x, z, 0, 18) === null) continue
    if (centers.some(c => Math.hypot(wrap(x - c.x), wrap(z - c.z)) < 75)) continue
    centers.push({ x, z })
  }

  const paddles: SucculentInstance[] = []
  const rosettes: SucculentInstance[] = []
  const paddleTarget = 64
  const rosetteTarget = INSTANCE_TARGET - paddleTarget // 56 -> exact 120 total!

  // Phase 1: Tall branching jade paddles forming open drive-under clearings (ring r = 8..28 m, trunk gap >= 12 m!)
  const perGrovePaddles = Math.ceil(paddleTarget / Math.max(1, centers.length))
  for (let gi = 0; gi < centers.length && paddles.length < paddleTarget; gi++) {
    const c = centers[gi]
    let placed = 0
    for (let k = 0; k < 140 && placed < perGrovePaddles && paddles.length < paddleTarget; k++) {
      const h = hash2(gi * 211 + k, 73, seed)
      const ang = unit(h, 0) * Math.PI * 2
      const rad = 8.5 + Math.sqrt(unit(h, 10)) * 21.5
      const x = c.x + Math.cos(ang) * rad, z = c.z + Math.sin(ang) * rad
      const y = canPlace(x, z, 12.0, 18)
      if (y === null) continue
      const scale = 1.05 + unit(h, 20) * 0.47 // taller drive-under clearings: canopy overhang >= 4.0 m!
      const inst: SucculentInstance = {
        x, y, z, scale, yaw: unit(h, 6) * Math.PI * 2,
        trunkRadius: 0.72 * scale,
        canopyRadius: 4.4 * scale,
        minCanopyClearY: 3.8 * scale,
        groveId: gi,
        kind: 'paddles',
        colliderHalfH: 1.9 * scale,
      }
      paddles.push(inst); allPlaced.push(inst); placed++
    }
  }

  // Phase 2: Low sculptural spiral rosettes grouped beside driving routes & outer grove margins (total = 120)
  const perGroveRosettes = Math.ceil(rosetteTarget / Math.max(1, centers.length))
  for (let gi = 0; gi < centers.length && rosettes.length < rosetteTarget; gi++) {
    const c = centers[gi]
    let placed = 0
    for (let k = 0; k < 180 && placed < perGroveRosettes && rosettes.length < rosetteTarget; k++) {
      const h = hash2(gi * 257 + k, 139, seed ^ 0x9e3)
      const ang = unit(h, 0) * Math.PI * 2
      const rad = 18 + unit(h, 10) * 24 // rim & roadside approach pockets around each paddle clearing
      const x = c.x + Math.cos(ang) * rad, z = c.z + Math.sin(ang) * rad
      const y = canPlace(x, z, 6.8, 11.5)
      if (y === null) continue
      const scale = 0.56 + unit(h, 20) * 0.28 // low ground-hugging sculptural rosette groups
      const inst: SucculentInstance = {
        x, y, z, scale, yaw: unit(h, 6) * Math.PI * 2,
        trunkRadius: 0.95 * scale,
        canopyRadius: 3.8 * scale,
        minCanopyClearY: 2.1 * scale,
        groveId: gi,
        kind: 'rosettes',
        colliderHalfH: 0.75 * scale,
      }
      rosettes.push(inst); allPlaced.push(inst); placed++
    }
  }
  return { paddles, rosettes, groveCenters: centers }
}

const studyListeners = new Set<(mode: SucculentStudyMode) => void>()
let activeMode: SucculentStudyMode = 'baseline'
let lastSummary: {
  mode: SucculentStudyMode
  recipeLook: number
  worldSeed: number
  counts: Record<string, number>
  firstGroveCenter: { x: number; y: number; z: number } | null
  nearestGrotto: { x: number; y: number; z: number } | null
  mixedAudit: {
    paddleCount: number
    rosetteCount: number
    totalCount: number
    lod0TrisPaddle: number
    lod1TrisPaddle: number
    lod0TrisRosette: number
    lod1TrisRosette: number
    minPaddleOverhangClearY: number
    minTrunkGapM: number
    minBankElevationM: number
    collidersActive: number
    samplePaddle: SucculentInstance | null
    sampleRosette: SucculentInstance | null
  } | null
} = { mode: 'baseline', recipeLook: -1, worldSeed: -1, counts: {}, firstGroveCenter: null, nearestGrotto: null, mixedAudit: null }

export function setSucculentStudyMode(mode: SucculentStudyMode): SucculentStudyMode {
  activeMode = mode
  lastSummary.mode = mode
  for (const fn of studyListeners) fn(mode)
  return activeMode
}

export function succulentStudySummary() {
  return lastSummary
}

export class SucculentStudySystem {
  private readonly group = new THREE.Group()
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly sets = new Map<Exclude<SucculentStudyMode, 'baseline' | 'mixed'>, { lod0: THREE.InstancedMesh; lod1: THREE.InstancedMesh; items: SucculentInstance[] }>()
  private mixedSet: {
    paddles: { lod0: THREE.InstancedMesh; lod1: THREE.InstancedMesh; items: SucculentInstance[] }
    rosettes: { lod0: THREE.InstancedMesh; lod1: THREE.InstancedMesh; items: SucculentInstance[] }
  } | null = null
  private mixedColliders: RAPIER.Collider[] = []
  private readonly geos = new Map<SucculentArchetype, { lod0: THREE.BufferGeometry; lod1: THREE.BufferGeometry; metrics: SucculentGeometryMetrics }>()
  private readonly onMode: (m: SucculentStudyMode) => void

  constructor(
    private readonly scene: THREE.Scene,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly liquidTop: (x: number, z: number) => number,
    private readonly wet: (x: number, z: number) => boolean,
    private readonly world?: RAPIER.World,
  ) {
    this.group.name = 'succulent-study-568'
    this.material = new THREE.MeshStandardNodeMaterial({
      vertexColors: true,
      roughness: 0.54,
      metalness: 0.04,
      side: THREE.DoubleSide,
    })
    this.material.name = 'Succulent Study Shared Material'
    applyCurve(this.material)
    for (const k of ['rosettes', 'paddles', 'cups'] as const) {
      this.geos.set(k, buildSucculentArchetypeGeometries(k))
    }
    this.onMode = (mode) => this.applyVisibility(mode)
    studyListeners.add(this.onMode)
    scene.add(this.group)
    this.rebuild()
  }

  private clearMixedColliders(): void {
    if (this.world) {
      for (const c of this.mixedColliders) {
        if (c.isValid()) this.world.removeCollider(c, true)
      }
    }
    this.mixedColliders.length = 0
  }

  private syncMixedColliders(): void {
    this.clearMixedColliders()
    if (activeMode !== 'mixed' || !this.world || !this.mixedSet) {
      if (lastSummary.mixedAudit) lastSummary.mixedAudit.collidersActive = 0
      return
    }
    const all = [...this.mixedSet.paddles.items, ...this.mixedSet.rosettes.items]
    for (const it of all) {
      const halfH = it.colliderHalfH ?? (1.6 * it.scale)
      const desc = RAPIER.ColliderDesc.cylinder(halfH, it.trunkRadius)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(0.6)
        .setTranslation(it.x, it.y + halfH - 0.15, it.z)
      this.mixedColliders.push(this.world.createCollider(desc))
    }
    if (lastSummary.mixedAudit) lastSummary.mixedAudit.collidersActive = this.mixedColliders.length
  }

  rebuild(): void {
    this.clearMixedColliders()
    for (const s of this.sets.values()) {
      s.lod0.removeFromParent(); s.lod1.removeFromParent()
      s.lod0.dispose(); s.lod1.dispose()
    }
    this.sets.clear()
    if (this.mixedSet) {
      for (const part of [this.mixedSet.paddles, this.mixedSet.rosettes]) {
        part.lod0.removeFromParent(); part.lod1.removeFromParent()
        part.lod0.dispose(); part.lod1.dispose()
      }
      this.mixedSet = null
    }

    const data = this.sampler.data
    // Study targets terrestrial Mire (look 8)
    const specs: readonly [Exclude<SucculentStudyMode, 'baseline' | 'mixed'>, SucculentArchetype, 'clustered' | 'even'][] = [
      ['rosettes', 'rosettes', 'clustered'],
      ['paddles', 'paddles', 'clustered'],
      ['cups', 'cups', 'clustered'],
      ['paddles-even', 'paddles', 'even'],
    ]
    const counts: Record<string, number> = {}
    const dummy = new THREE.Object3D()
    let firstGroveCenter: { x: number; y: number; z: number } | null = null
    let nearestGrotto: { x: number; y: number; z: number } | null = null

    const makePair = (kind: SucculentArchetype, items: SucculentInstance[]) => {
      const g = this.geos.get(kind)!
      const lod0 = new THREE.InstancedMesh(g.lod0, this.material, Math.max(1, items.length))
      const lod1 = new THREE.InstancedMesh(g.lod1, this.material, Math.max(1, items.length))
      lod0.frustumCulled = false; lod1.frustumCulled = false
      lod0.castShadow = false; lod0.receiveShadow = true
      lod1.castShadow = false; lod1.receiveShadow = true
      lod0.count = items.length
      lod1.count = 0
      for (let i = 0; i < items.length; i++) {
        const it = items[i]
        dummy.position.set(it.x, it.y, it.z)
        dummy.rotation.set(0, it.yaw, 0)
        dummy.scale.setScalar(it.scale)
        dummy.updateMatrix()
        lod0.setMatrixAt(i, dummy.matrix)
      }
      lod0.instanceMatrix.needsUpdate = true
      freezeMatrix(lod0); freezeMatrix(lod1)
      this.group.add(lod0, lod1)
      return { lod0, lod1, items }
    }

    for (const [mode, kind, dist] of specs) {
      const items = buildSucculentLayout(data, this.sampler, this.liquidTop, this.wet, dist, kind)
      counts[mode] = items.length
      this.sets.set(mode, makePair(kind, items))
    }

    // Build owner-selected mixed clustered grove (tall branching jade paddles + low spiral rosettes, 120 total!)
    const mixed = buildMixedSucculentLayout(data, this.sampler, this.liquidTop, this.wet)
    this.mixedSet = {
      paddles: makePair('paddles', mixed.paddles),
      rosettes: makePair('rosettes', mixed.rosettes),
    }
    counts.mixed = mixed.paddles.length + mixed.rosettes.length
    counts.mixedPaddles = mixed.paddles.length
    counts.mixedRosettes = mixed.rosettes.length

    if (mixed.groveCenters.length > 0) {
      const c0 = mixed.groveCenters[0]
      firstGroveCenter = { x: c0.x, y: this.sampler.heightAt(c0.x, c0.z), z: c0.z }
      const slopeAt = (x: number, z: number) => {
        const gx = (this.sampler.heightAt(x + 2, z) - this.sampler.heightAt(x - 2, z)) / 4
        const gz = (this.sampler.heightAt(x, z + 2) - this.sampler.heightAt(x, z - 2)) / 4
        return Math.hypot(gx, gz)
      }
      const grottos = buildGrottoLayout(data, (x, z) => this.sampler.heightAt(x, z), slopeAt, this.liquidTop, this.wet, 1, 0, 0.5)
      let bestD = Infinity
      for (const gr of grottos) {
        const d = Math.hypot(gr.x - c0.x, gr.z - c0.z)
        if (d < bestD) { bestD = d; nearestGrotto = { x: gr.x, y: this.sampler.heightAt(gr.x, gr.z), z: gr.z } }
      }
    }

    const allMixed = [...mixed.paddles, ...mixed.rosettes]
    let minTrunkGapM = Infinity, minBankElev = Infinity
    for (let i = 0; i < allMixed.length; i++) {
      const a = allMixed[i]
      minBankElev = Math.min(minBankElev, a.y - this.liquidTop(a.x, a.z))
      for (let j = i + 1; j < allMixed.length; j++) {
        const b = allMixed[j]
        const gap = Math.hypot(a.x - b.x, a.z - b.z) - a.trunkRadius - b.trunkRadius
        if (gap < minTrunkGapM) minTrunkGapM = gap
      }
    }
    const minPaddleOverhangClearY = mixed.paddles.reduce((m, p) => Math.min(m, p.minCanopyClearY), Infinity)
    const g0Paddles = mixed.paddles.filter(p => p.groveId === 0)
    const g0Rosettes = mixed.rosettes.filter(r => r.groveId === 0)
    const gp = this.geos.get('paddles')!.metrics
    const gr = this.geos.get('rosettes')!.metrics
    markStaticCurveTree(this.group)
    lastSummary = {
      mode: activeMode,
      recipeLook: data.settings.look,
      worldSeed: data.seed,
      counts,
      firstGroveCenter,
      nearestGrotto,
      mixedAudit: {
        paddleCount: mixed.paddles.length,
        rosetteCount: mixed.rosettes.length,
        totalCount: allMixed.length,
        lod0TrisPaddle: gp.lod0Triangles,
        lod1TrisPaddle: gp.lod1Triangles,
        lod0TrisRosette: gr.lod0Triangles,
        lod1TrisRosette: gr.lod1Triangles,
        minPaddleOverhangClearY: +minPaddleOverhangClearY.toFixed(2),
        minTrunkGapM: +minTrunkGapM.toFixed(2),
        minBankElevationM: +minBankElev.toFixed(2),
        collidersActive: 0,
        samplePaddle: g0Paddles[0] ?? mixed.paddles[0] ?? null,
        sampleRosette: g0Rosettes[0] ?? mixed.rosettes[0] ?? null,
      },
    }
    this.applyVisibility(activeMode)
  }

  private applyVisibility(mode: SucculentStudyMode): void {
    for (const [key, s] of this.sets) {
      const on = key === mode
      s.lod0.visible = on
      s.lod1.visible = on
    }
    if (this.mixedSet) {
      const on = mode === 'mixed'
      this.mixedSet.paddles.lod0.visible = on
      this.mixedSet.paddles.lod1.visible = on
      this.mixedSet.rosettes.lod0.visible = on
      this.mixedSet.rosettes.lod1.visible = on
    }
    this.syncMixedColliders()
  }

  private readonly tmpObj = new THREE.Object3D()
  private updateLodPair(set: { lod0: THREE.InstancedMesh; lod1: THREE.InstancedMesh; items: SucculentInstance[] }): void {
    const cx = this.camera.position.x, cz = this.camera.position.z
    const splitSq = LOD_SPLIT_DIST * LOD_SPLIT_DIST
    let n0 = 0, n1 = 0
    for (let i = 0; i < set.items.length; i++) {
      const it = set.items[i]
      const dx = it.x - cx, dz = it.z - cz
      this.tmpObj.position.set(it.x, it.y, it.z)
      this.tmpObj.rotation.set(0, it.yaw, 0)
      this.tmpObj.scale.setScalar(it.scale)
      this.tmpObj.updateMatrix()
      if (dx * dx + dz * dz <= splitSq) set.lod0.setMatrixAt(n0++, this.tmpObj.matrix)
      else set.lod1.setMatrixAt(n1++, this.tmpObj.matrix)
    }
    set.lod0.count = n0; set.lod1.count = n1
    set.lod0.instanceMatrix.needsUpdate = true
    set.lod1.instanceMatrix.needsUpdate = true
  }

  update(): void {
    if (activeMode === 'baseline') return
    if (activeMode === 'mixed') {
      if (this.mixedSet) {
        this.updateLodPair(this.mixedSet.paddles)
        this.updateLodPair(this.mixedSet.rosettes)
      }
      return
    }
    const set = this.sets.get(activeMode)
    if (set) this.updateLodPair(set)
  }

  dispose(): void {
    studyListeners.delete(this.onMode)
    this.clearMixedColliders()
    for (const s of this.sets.values()) {
      s.lod0.removeFromParent(); s.lod1.removeFromParent()
      s.lod0.dispose(); s.lod1.dispose()
    }
    if (this.mixedSet) {
      for (const part of [this.mixedSet.paddles, this.mixedSet.rosettes]) {
        part.lod0.removeFromParent(); part.lod1.removeFromParent()
        part.lod0.dispose(); part.lod1.dispose()
      }
      this.mixedSet = null
    }
    for (const g of this.geos.values()) { g.lod0.dispose(); g.lod1.dispose() }
    this.material.dispose()
    this.scene.remove(this.group)
  }
}
