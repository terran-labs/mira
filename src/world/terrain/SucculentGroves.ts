/**
 * Giant terrestrial succulent groves on Mire (#568):
 * Owner-selected mixed clustered groves of tall branching jade paddles (open drive-under
 * clearings, canopy overhang >= 3.99 m) and low sculptural spiral rosettes tucked along
 * driving routes and outer grove margins, growing alongside Mire's existing space mushrooms.
 *
 * 100% procedural instanced geometry and shared TSL material (zero baked assets, zero bitmaps):
 *  - Two discrete LODs per archetype. Both keep every arm, paddle and spiral blade.
 *  - Per-grove toroidal-wrapping static groups (`matrixAutoUpdate = false`, `freezeMatrix`,
 *    explicit `root.updateMatrix()` + `root.updateMatrixWorld(true)` on wrap, zero per-frame matrix uploads).
 *  - Fog parity (#681): full terrain-matched `weatherFog` on desktop, height-aware `leanFog = 'fx'` on mobile.
 *  - Rooted springs (#568, issue 710): every paddle and rosette bends on the shared SpringFlora with
 *    the mushroom contact sized to its height (`succulentContact`), so it answers a vehicle as the
 *    mushroom of its height does. Static trunk cylinders remain only with world.scenerySpringPhysics 0.
 *    The canopy cap starts at the paddle's clear height, keeping drive-under clearance open.
 *  - Active strictly on Mire (`terrain.look === 8`); builds zero meshes and zero colliders elsewhere.
 */
import * as THREE from 'three/webgpu'
import { attribute, vec3 } from 'three/tsl'
import { scenerySpringPhysics } from '../../../shared/previewParams'
import { nearestImage } from '../../../shared/wrap'
import { effectiveSubsystemCeiling } from '../../core/captureLimits'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { qualityBudget, resolvedQualityProfile } from '../../core/quality'
import { applyCurve, markStaticCurveTree } from '../curve'
import { lodDitherKeep } from '../lod/lodFadeNode'
import { LodSlots, lodWholeShape } from '../lod/lodInstances'
import { lodEdge, LodField, lodViewFactor, registerLodKind, solidMask } from '../lod/lodTransitions'
import { freezeMatrix } from '../staticMatrix'
import { stationaryHistory } from './chainSlots'
import { addPartingPlants, landPartingPosition, partInMeshes, refreshPartingKeys, type PartingPlant } from './landParting'
import type { TerrainData } from './generate'
import { buildGrottoLayout } from './Grottos'
import { GROTTO_HEIGHT } from './grottoShapes'
import type { MushroomContact } from './mushroomContact'
import { SpringFlora, mushroomShapes, type FloraWheels } from './springFlora'
import { nearEnclosurePlan } from './caves/enclosurePlan'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { materializationPointOf } from './spawn'
import { useAdaptiveRoughEnvironment } from './vegBlend'

/** Mire / swamp biome look index (`terrain.look === 8`). */
export const LOOK_MIRE = 8

export type SucculentKind = 'paddles' | 'rosettes'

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
  kind: SucculentKind
  colliderHalfH: number
}

export interface SucculentGeometryMetrics {
  lod0Triangles: number
  lod1Triangles: number
  lod0Vertices: number
  lod1Vertices: number
  /** Lowest vertical height of any spreading blade/paddle overhanging beyond trunkRadius (m at scale=1). */
  overhangClearY: number
}

export interface MixedSucculentLayout {
  paddles: SucculentInstance[]
  rosettes: SucculentInstance[]
  groveCenters: { x: number; z: number }[]
}

/**
 * Succulents a world as a share of its mushrooms (#568). The owner on 16 December 2026: "you have
 * far, far too many of them on mire at the moment. They should be slightly more rare than the
 * mushrooms even." Each seed gets this share of its own mushroom plants, so the two keep their
 * proportion whatever a seed's grottos hold. Mushroom placement is never changed by it.
 */
export const SUCCULENT_SHARE_OF_MUSHROOMS = 0.85
/** The mushrooms a world is counted against when no grotto layout is to hand (a default Mire holds 56 to 68). */
const NOMINAL_MUSHROOMS = 62
/** Paddles' share of a world's succulents; the rest are rosettes (64 : 56 before #568's thinning). */
const PADDLE_SHARE = 0.55
/** Groves a world: fewer than its mushroom stands (seven on a default Mire), so a driver meets them a little less often. */
const GROVE_COUNT = 6
/**
 * The succulents' two levels (issue 1015): each plant's own distance for its own scale. Before, a
 * whole grove swapped in one frame.
 */
export const SUCCULENT_LOD = registerLodKind({
  id: 'mire.succulent', levels: ['near', 'far'], transition: 'dither', shadow: 'none',
  reaches: () => {
    const profile = resolvedQualityProfile()
    return [(profile === 'mobile' ? 135 : 200) * qualityBudget(profile).detail]
  },
})
const DEFAULT_DRAW_DIST = 620
const COLLIDER_ACTIVATE_DIST = 130
const COLLIDER_PRUNE_DIST = 165
const COLLIDER_MOVER_ACTIVATE = 55
const COLLIDER_MOVER_PRUNE = 75
const COLLIDER_SYNC_STEP = 12

const UP = new THREE.Vector3(0, 1, 0)
const unit = (h: number, shift: number): number => ((h >>> shift) & 1023) / 1023

/** A paddle's height to the top of its canopy, and its canopy's radius, at scale 1 (buildSucculentGeometries). */
const PADDLE_HEIGHT = 8.6
const PADDLE_CAP = 3.6
/** A rosette's height to its leaf tips, its caudex radius, leaf spread and the height its leaves start, at scale 1. */
const ROSETTE_HEIGHT = 3.4
const ROSETTE_STEM = 0.62
const ROSETTE_CAP = 2.9
const ROSETTE_NECK = 0.9
/** The largest mushroom-unit scale that is still a young, soft plant (mushroomContact.ts, smallMushroom). */
const YOUNG_PLANT_SCALE = 0.9
/**
 * A rosette's share of the young plant's launch (#568). At the full pop a truck driving over one at
 * 15 to 20 m/s was thrown past vertical before it landed; at this share it still feels the hop and
 * stays on its wheels. Mushrooms and paddles keep the full launch.
 */
const ROSETTE_POP = 0.3

/**
 * The spring contact a succulent bends on (#568, issue 710): the mushroom contact (mushroomContact.ts)
 * sized to the plant, so a vehicle meets it as it meets the mushroom of its height. Its `scale` is its
 * height in mushroom units (GROTTO_HEIGHT a unit), which sets its stiffness (mushroomResistance).
 * A paddle is an elder stem, its trunk, with its canopy as the cap above its clear height. A rosette
 * is a young plant whatever its size: fleshy leaves on a short caudex that a hull drives into and
 * bends, over a solid foot, with a share of the young mushroom's pop (ROSETTE_POP). The owner,
 * 16 December 2026: "Both should spring much like the mushrooms do."
 */
export function succulentContact(it: SucculentInstance): MushroomContact {
  const s = it.scale
  if (it.kind === 'paddles') {
    const height = PADDLE_HEIGHT * s
    return { height, stem: it.trunkRadius, cap: PADDLE_CAP * s, neckHeight: it.minCanopyClearY, scale: height / GROTTO_HEIGHT }
  }
  const height = ROSETTE_HEIGHT * s
  return {
    height, stem: ROSETTE_STEM * s, cap: ROSETTE_CAP * s, neckHeight: ROSETTE_NECK * s,
    scale: Math.min(YOUNG_PLANT_SCALE, height / GROTTO_HEIGHT), pop: ROSETTE_POP,
  }
}

class GeoAcc {
  pos: number[] = []
  nor: number[] = []
  col: number[] = []
  idx: number[] = []

  tri(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    ca: [number, number, number],
    cb = ca,
    cc = ca,
  ): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    const base = this.pos.length / 3
    const pts = [a, b, c]
    const cols = [ca, cb, cc]
    for (let i = 0; i < 3; i++) {
      this.pos.push(pts[i][0], pts[i][1], pts[i][2])
      this.nor.push(nx, ny, nz)
      this.col.push(cols[i][0], cols[i][1], cols[i][2])
    }
    this.idx.push(base, base + 1, base + 2)
  }

  quad(
    a: [number, number, number],
    b: [number, number, number],
    c: [number, number, number],
    d: [number, number, number],
    ca: [number, number, number],
    cb = ca,
    cc = ca,
    cd = ca,
  ): void {
    this.tri(a, b, c, ca, cb, cc)
    this.tri(a, c, d, ca, cc, cd)
  }

  /** Smooth-shaded tapered organic caudex/stem segment with radially interpolated normals. */
  limb(
    p0: [number, number, number],
    p1: [number, number, number],
    r0: number,
    r1: number,
    segs: number,
    c0: [number, number, number],
    c1: [number, number, number],
  ): void {
    const dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2]
    const len = Math.hypot(dx, dy, dz) || 1
    const ax = dx / len, ay = dy / len, az = dz / len
    const up: [number, number, number] = Math.abs(ay) < 0.9 ? [0, 1, 0] : [1, 0, 0]
    let tx = ay * up[2] - az * up[1]
    let ty = az * up[0] - ax * up[2]
    let tz = ax * up[1] - ay * up[0]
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
    origin: [number, number, number],
    yaw: number,
    pitch: number,
    length: number,
    width: number,
    thickness: number,
    segs: number,
    baseCol: [number, number, number],
    midCol: [number, number, number],
    rimCol: [number, number, number],
  ): void {
    const cy = Math.cos(yaw), sy = Math.sin(yaw)
    const cp = Math.cos(pitch), sp = Math.sin(pitch)
    const fx = sy * cp, fy = sp, fz = cy * cp
    const rx = cy, ry = 0, rz = -sy
    const ux = -sy * sp, uy = cp, uz = -cy * sp
    const cx = origin[0] + fx * length * 0.48
    const cyy = origin[1] + fy * length * 0.48
    const cz = origin[2] + fz * length * 0.48
    const hl = length * 0.52, hw = width * 0.5, ht = thickness * 0.5
    const base = this.pos.length / 3
    this.pos.push(cx + ux * ht, cyy + uy * ht, cz + uz * ht)
    this.nor.push(ux, uy, uz)
    this.col.push(midCol[0], midCol[1], midCol[2])
    this.pos.push(cx - ux * ht, cyy - uy * ht, cz - uz * ht)
    this.nor.push(-ux, -uy, -uz)
    this.col.push(baseCol[0], baseCol[1], baseCol[2])
    for (let k = 0; k < segs; k++) {
      const a = (k / segs) * Math.PI * 2
      const cs = Math.cos(a), sn = Math.sin(a)
      const rimBias = Math.max(0, cs)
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
      this.idx.push(base, ringStart + k1, ringStart + k)
      this.idx.push(base + 1, ringStart + k, ringStart + k1)
    }
  }

  /** Sculpted fleshy succulent rosette blade with diamond cross-section and curved arch. */
  blade(
    origin: [number, number, number],
    yaw: number,
    pitch: number,
    length: number,
    maxWidth: number,
    thickness: number,
    droop: number,
    segs: number,
    baseCol: [number, number, number],
    midCol: [number, number, number],
    tipCol: [number, number, number],
  ): void {
    const cy = Math.cos(yaw), sy = Math.sin(yaw)
    const cp = Math.cos(pitch), sp = Math.sin(pitch)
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
        ? [
            baseCol[0] + (midCol[0] - baseCol[0]) * (t / 0.6),
            baseCol[1] + (midCol[1] - baseCol[1]) * (t / 0.6),
            baseCol[2] + (midCol[2] - baseCol[2]) * (t / 0.6),
          ]
        : [
            midCol[0] + (tipCol[0] - midCol[0]) * ((t - 0.6) / 0.4),
            midCol[1] + (tipCol[1] - midCol[1]) * ((t - 0.6) / 0.4),
            midCol[2] + (tipCol[2] - midCol[2]) * ((t - 0.6) / 0.4),
          ]
      return {
        top: [cx + ux * h, cyy + uy * h, cz + uz * h] as [number, number, number],
        bot: [cx - ux * h, cyy - uy * h, cz - uz * h] as [number, number, number],
        left: [cx - rx * w, cyy - ry * w, cz - rz * w] as [number, number, number],
        right: [cx + rx * w, cyy + ry * w, cz + rz * w] as [number, number, number],
        col,
      }
    }
    if (segs === 2) {
      // Keep the arch and both faces. Each side needs just two shoulders
      // between the base and the pointed tip, joined across the midrib.
      const root = slice(0), lower = slice(0.3), mid = slice(0.5), upper = slice(0.72), tip = slice(1)
      for (const [side, a, b] of [['left', mid.top, mid.bot], ['right', mid.bot, mid.top]] as const) {
        this.tri(root[side], a, lower[side], root.col, mid.col, lower.col)
        this.tri(lower[side], a, upper[side], lower.col, mid.col, upper.col)
        this.tri(upper[side], a, tip[side], upper.col, mid.col, tip.col)
        this.tri(root[side], lower[side], b, root.col, lower.col, mid.col)
        this.tri(lower[side], upper[side], b, lower.col, upper.col, mid.col)
        this.tri(upper[side], tip[side], b, upper.col, tip.col, mid.col)
      }
      return
    }
    const rings = []
    for (let i = 0; i <= segs; i++) rings.push(slice(i / segs))
    for (let i = 0; i < segs; i++) {
      const r0 = rings[i], r1 = rings[i + 1]
      this.quad(r0.left, r0.top, r1.top, r1.left, r0.col, r0.col, r1.col, r1.col)
      this.quad(r0.top, r0.right, r1.right, r1.top, r0.col, r0.col, r1.col, r1.col)
      this.quad(r0.right, r0.bot, r1.bot, r1.right, r0.col, r0.col, r1.col, r1.col)
      this.quad(r0.bot, r0.left, r1.left, r1.bot, r0.col, r0.col, r1.col, r1.col)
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

/** Build discrete LOD0 / LOD1 procedural geometries for branching jade paddles or spiral rosettes. */
export function buildSucculentGeometries(kind: SucculentKind): {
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
    const tealCrown: [number, number, number] = [0.42, 0.88, 0.78]

    if (kind === 'rosettes') {
      // Spiral agave/echeveria rosette mounted on a grounded basal caudex
      acc.limb([0, -0.7, 0], [0, 1.3, 0], 0.85, 0.62, 8, trunkDark, trunkMid)
      const count = 22
      const golden = 2.39996323
      for (let i = 0; i < count; i++) {
        const f = i / count
        const yaw = i * golden
        const pitch = 0.24 + f * 0.92
        const len = (1.05 - 0.48 * f) * 3.6
        const wid = (0.95 - 0.35 * f) * 1.15
        acc.blade([0, 0.9 + f * 0.7, 0], yaw, pitch, len, hi ? wid : wid * 1.12, 0.34, 0.16, hi ? 4 : 2, jadeBase, jadeMid, roseTip)
      }
    } else {
      // Sculpted giant jade-paddle canopy: swollen bottle-caudex trunk up to 3.8 m, smooth arms,
      // and overlapping plump opuntia/jade paddles at 4.0..8.6 m (clear for Cyber Leviathan / Omega).
      acc.limb([0, -0.9, 0], [0, 1.4, 0], 1.15, 0.92, hi ? 10 : 8, trunkDark, trunkMid)
      acc.limb([0, 1.4, 0], [0, 3.8, 0], 0.92, 0.56, hi ? 10 : 8, trunkMid, jadeBase)
      // Fewer sides cut inside a round arm or pad. Give the shorter
      // polygons the same apparent girth while keeping the tips fixed.
      const arms = 6, girth = hi ? 1 : 1.16
      for (let a = 0; a < arms; a++) {
        const ang = (a / arms) * Math.PI * 2 + 0.3
        const pMid: [number, number, number] = [Math.sin(ang) * 1.45, 5.0 + (a % 2) * 0.45, Math.cos(ang) * 1.45]
        const pEnd: [number, number, number] = [Math.sin(ang) * 2.85, 6.2 + (a % 3) * 0.45, Math.cos(ang) * 2.85]
        acc.limb([0, 3.4, 0], pMid, 0.46 * girth, 0.34 * girth, hi ? 8 : 3, trunkMid, jadeBase)
        acc.limb(pMid, pEnd, 0.34 * girth, 0.24 * girth, hi ? 8 : 3, jadeBase, jadeMid)
        acc.fleshyPaddle(pMid, ang + 0.35, 0.35, 2.1, hi ? 1.65 : 1.86, 0.52, hi ? 10 : 5, jadeBase, jadeMid, roseTip)
        const subCount = 3
        for (let s = 0; s < subCount; s++) {
          const syaw = ang + (s - (subCount - 1) * 0.5) * 0.82
          const spitch = 0.22 + (s % 2) * 0.42
          acc.fleshyPaddle(pEnd, syaw, spitch, 2.35, hi ? 1.85 : 2, 0.56, hi ? 10 : 6, jadeBase, jadeMid, s === 1 ? amberTip : roseTip)
        }
      }
      const crownCount = 5
      for (let k = 0; k < crownCount; k++) {
        const ka = (k / crownCount) * Math.PI * 2 + 0.2
        acc.fleshyPaddle([Math.sin(ka) * 0.4, 4.4, Math.cos(ka) * 0.4], ka, 0.92, 2.5, hi ? 1.9 : 2.2, 0.58, hi ? 10 : 4, jadeBase, tealCrown, amberTip)
      }
    }
    return acc.toGeometry()
  }

  const lod0 = build(true)
  const lod1 = build(false)
  const overhangClearY = kind === 'rosettes' ? 2.1 : 3.8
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

/**
 * Deterministic mixed clustered Mire succulent grove layout (#568):
 * Active strictly on Mire (`terrain.look === 8`), producing at most SUCCULENT_SHARE_OF_MUSHROOMS of
 * the world's mushroom plants (slightly rarer than the mushrooms) across up to GROVE_COUNT groves:
 *  - PADDLE_SHARE of them tall branching jade paddles (scale 1.05..1.52, overhang >= 3.99 m, trunk gap >= 12 m)
 *  - the rest low sculptural spiral rosettes (scale 0.56..0.84) tucked along route edges and grove rims
 * Guarantees clear driving corridors, wide-vehicle clearance, mushroom grotto spacing (>= 15 m),
 * dry bank margins (>= 2.0 m above liquid), and zero placement on roads or spawn pads.
 */
export function buildMixedSucculentLayout(
  data: TerrainData,
  sampler: HeightSampler,
  liquidTop: (x: number, z: number) => number,
  wet: (x: number, z: number) => boolean,
  existingGrottos?: readonly { x: number; z: number; plants?: readonly unknown[] }[],
): MixedSucculentLayout {
  if (Math.round(data.settings.look) !== LOOK_MIRE) {
    return { paddles: [], rosettes: [], groveCenters: [] }
  }

  const size = data.size
  const half = size * 0.5
  const invSize = 1 / size
  const wrapCoord = (v: number): number => v - Math.round(v * invSize) * size
  const wrapDelta = (d: number): number => d - Math.round(d * invSize) * size

  const pad0 = materializationPointOf(sampler)
  const structures = structuralOccupancy(data)
  const slopeAt = (x: number, z: number): number => {
    const d = 2
    const gx = (sampler.heightAt(x + d, z) - sampler.heightAt(x - d, z)) / (2 * d)
    const gz = (sampler.heightAt(x, z + d) - sampler.heightAt(x, z - d)) / (2 * d)
    return Math.hypot(gx, gz)
  }
  const grottoPoints: readonly { x: number; z: number; plants?: readonly unknown[] }[] = existingGrottos
    ?? buildGrottoLayout(data, (x, z) => sampler.heightAt(x, z), slopeAt, liquidTop, wet, 1, 0, 0.5)
  // Count the world's mushrooms when every site says how many it holds. A known count of zero
  // grows none; only a count that is unavailable (sites given without their plants) uses a default Mire's.
  let mushrooms: number | null = 0
  for (let i = 0; i < grottoPoints.length; i++) {
    const plants = grottoPoints[i].plants
    if (!plants) { mushrooms = null; break }
    mushrooms += plants.length
  }
  const instanceTarget = Math.floor((mushrooms ?? NOMINAL_MUSHROOMS) * SUCCULENT_SHARE_OF_MUSHROOMS)
  if (instanceTarget <= 0) return { paddles: [], rosettes: [], groveCenters: [] }
  const paddleTarget = Math.round(instanceTarget * PADDLE_SHARE)
  const rosetteTarget = instanceTarget - paddleTarget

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
    if (Math.hypot(wrapDelta(x - pad0.x), wrapDelta(z - pad0.z)) < 46) return null
    if (structures.overlaps(x, z, 6, 6)) return null
    // Never in a cave's mouth or lane (#705), nor under a spring hood's vault (#724): a trunk is a solid collider.
    if (nearEnclosurePlan(data, x, z, 8, y)) return null
    for (let i = 0; i < grottoPoints.length; i++) {
      const g = grottoPoints[i]
      if (Math.hypot(wrapDelta(x - g.x), wrapDelta(z - g.z)) < 15) return null
    }
    for (let i = 0; i < allPlaced.length; i++) {
      const e = allPlaced[i]
      if (Math.hypot(wrapDelta(x - e.x), wrapDelta(z - e.z)) < minGap) return null
    }
    return y
  }

  const seed = (data.seed * 269 + 5681) | 0
  const centers: { x: number; z: number }[] = []

  // Anchor the first two groves cleanly beside real Mire mushroom grottos (36..46 m away) for coexistence.
  for (let gi = 0; gi < grottoPoints.length && centers.length < 2; gi++) {
    const g = grottoPoints[gi]
    for (let k = 0; k < 24; k++) {
      const ang = (k / 24) * Math.PI * 2
      const rad = 36 + (k % 3) * 5
      const x = wrapCoord(g.x + Math.cos(ang) * rad)
      const z = wrapCoord(g.z + Math.sin(ang) * rad)
      if (canPlace(x, z, 0, 18) === null) continue
      if (centers.some(c => Math.hypot(wrapDelta(x - c.x), wrapDelta(z - c.z)) < 75)) continue
      centers.push({ x, z })
      break
    }
  }
  for (let attempt = 0; attempt < 900 && centers.length < GROVE_COUNT; attempt++) {
    const h = hash2(attempt, 31, seed)
    const x = wrapCoord(
      centers.length < 4 && attempt < 250
        ? pad0.x + Math.cos(unit(h, 0) * Math.PI * 2) * (62 + unit(h, 10) * 105)
        : (unit(h, 0) - 0.5) * size * 0.86,
    )
    const z = wrapCoord(
      centers.length < 4 && attempt < 250
        ? pad0.z + Math.sin(unit(h, 0) * Math.PI * 2) * (62 + unit(h, 10) * 105)
        : (unit(h, 10) - 0.5) * size * 0.86,
    )
    if (canPlace(x, z, 0, 18) === null) continue
    if (centers.some(c => Math.hypot(wrapDelta(x - c.x), wrapDelta(z - c.z)) < 75)) continue
    centers.push({ x, z })
  }

  const paddles: SucculentInstance[] = []
  const rosettes: SucculentInstance[] = []

  // Phase 1: Tall branching jade paddles forming open drive-under clearings (trunk gap >= 12 m, road >= 18 m).
  const perGrovePaddles = Math.ceil(paddleTarget / Math.max(1, centers.length))
  for (let gi = 0; gi < centers.length && paddles.length < paddleTarget; gi++) {
    const c = centers[gi]
    let placed = 0
    for (let k = 0; k < 140 && placed < perGrovePaddles && paddles.length < paddleTarget; k++) {
      const h = hash2(gi * 211 + k, 73, seed)
      const ang = unit(h, 0) * Math.PI * 2
      const rad = 8.5 + Math.sqrt(unit(h, 10)) * 21.5
      const x = wrapCoord(c.x + Math.cos(ang) * rad)
      const z = wrapCoord(c.z + Math.sin(ang) * rad)
      const y = canPlace(x, z, 12.0, 18)
      if (y === null) continue
      const scale = 1.05 + unit(h, 20) * 0.47
      const inst: SucculentInstance = {
        x, y, z, scale, yaw: unit(h, 6) * Math.PI * 2,
        trunkRadius: 0.72 * scale,
        canopyRadius: 4.4 * scale,
        minCanopyClearY: 3.8 * scale,
        groveId: gi,
        kind: 'paddles',
        colliderHalfH: 1.9 * scale,
      }
      paddles.push(inst)
      allPlaced.push(inst)
      placed++
    }
  }

  // Phase 2: Low sculptural spiral rosettes grouped along driving route edges & outer grove margins.
  const perGroveRosettes = Math.ceil(rosetteTarget / Math.max(1, centers.length))
  for (let gi = 0; gi < centers.length && rosettes.length < rosetteTarget; gi++) {
    const c = centers[gi]
    let placed = 0
    for (let k = 0; k < 180 && placed < perGroveRosettes && rosettes.length < rosetteTarget; k++) {
      const h = hash2(gi * 257 + k, 139, seed ^ 0x9e3)
      const ang = unit(h, 0) * Math.PI * 2
      const rad = 18 + unit(h, 10) * 24
      const x = wrapCoord(c.x + Math.cos(ang) * rad)
      const z = wrapCoord(c.z + Math.sin(ang) * rad)
      const y = canPlace(x, z, 6.8, 11.5)
      if (y === null) continue
      const scale = 0.56 + unit(h, 20) * 0.28
      const inst: SucculentInstance = {
        x, y, z, scale, yaw: unit(h, 6) * Math.PI * 2,
        trunkRadius: 0.95 * scale,
        canopyRadius: 3.8 * scale,
        minCanopyClearY: 2.1 * scale,
        groveId: gi,
        kind: 'rosettes',
        colliderHalfH: 0.75 * scale,
      }
      rosettes.push(inst)
      allPlaced.push(inst)
      placed++
    }
  }

  return { paddles, rosettes, groveCenters: centers }
}

interface GroveRenderGroup {
  cx: number
  cz: number
  root: THREE.Group
  /** Its paddles and its rosettes, each with the place of its first plant in the field. */
  kinds: { plants: readonly SucculentInstance[]; slots: LodSlots; first: number }[]
}

/** Which succulent it is in its grove's two level-of-detail meshes. */
interface SucculentSlot {
  slots: LodSlots
  index: number
  gx: number
  gz: number
}

interface TrunkColliderSpec {
  x: number
  y: number
  z: number
  halfH: number
  radius: number
  collider: RAPIER.Collider | null
  wx: number
  wz: number
}

export class SucculentGroves implements System {
  readonly group = new THREE.Group()
  readonly material: THREE.MeshStandardNodeMaterial

  private readonly paddleGeos: { lod0: THREE.BufferGeometry; lod1: THREE.BufferGeometry; metrics: SucculentGeometryMetrics }
  private readonly rosetteGeos: { lod0: THREE.BufferGeometry; lod1: THREE.BufferGeometry; metrics: SucculentGeometryMetrics }
  private groves: GroveRenderGroup[] = []
  private field = new LodField(SUCCULENT_LOD, 0)
  /** Whether plants hand over through a screen mask; the material is built once, so this is settled with it. */
  private readonly masked = solidMask(resolvedQualityProfile() === 'mobile')
  /** Shapes that carry one mesh's own hand-overs. */
  private readonly shapes: THREE.BufferGeometry[] = []
  /** Seconds since the plants last chose their levels. */
  private elapsed = 0
  private items: SucculentInstance[] = []
  private groveCenters: { x: number; z: number }[] = []
  private colliderSpecs: TrunkColliderSpec[] = []
  private activeFlag = false
  private size = 0
  private drawDistSq = DEFAULT_DRAW_DIST * DEFAULT_DRAW_DIST
  private lastCamX = NaN
  private lastCamZ = NaN
  private syncX = NaN
  private syncZ = NaN
  private readonly syncPos = { x: 0, y: 0, z: 0 }
  private readonly moverCoords: number[] = []
  /** The rosettes' roots and keys, for their leaves to part round a hull (issue 710, landParting.ts). */
  private partList: PartingPlant[] = []
  private readonly stopParting = addPartingPlants(() => this.partList)
  /** The succulents' rooted springs (#568); none with world.scenerySpringPhysics 0, when trunks are static. */
  private springs?: SpringFlora
  private readonly tiltM = new THREE.Matrix4()
  private readonly tiltQ = new THREE.Quaternion()
  private readonly yawQ = new THREE.Quaternion()
  private readonly tiltP = new THREE.Vector3()
  private readonly tiltS = new THREE.Vector3()

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World | undefined,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly liquidTop: (x: number, z: number) => number,
    private readonly wet: (x: number, z: number) => boolean,
    private readonly grottoSites?: () => readonly { x: number; z: number }[],
  ) {
    this.group.name = 'mire-succulent-groves'
    this.group.matrixAutoUpdate = false

    const isMobile = resolvedQualityProfile() === 'mobile'
    this.material = new THREE.MeshStandardNodeMaterial({
      vertexColors: false,
      roughness: 0.52,
      metalness: 0.04,
      side: THREE.DoubleSide,
    })
    this.material.name = 'mire-succulents'
    // Fog parity (#681): desktop uses full terrain-matched weatherFog; mobile uses height-aware leanFog='fx'.
    if (isMobile) this.material.userData.leanFog = 'fx'
    useAdaptiveRoughEnvironment(this.material, 0.56)
    this.material.colorNode = skipInNormalsPrePass(attribute('color', 'vec3'), vec3(0.5))
    // Rosette leaves part round a hull instead of standing in its bodywork (issue 710). Paddle
    // meshes carry no patch and are placed exactly as before: their trunks stop a hull under a
    // canopy it drives beneath (#568).
    this.material.positionNode = landPartingPosition()
    Object.assign(this.material, { stationaryPositionHistory: stationaryHistory() })
    if (this.masked) {
      this.material.opacityNode = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
      this.material.alphaTest = 0.5
    }
    applyCurve(this.material)

    this.paddleGeos = buildSucculentGeometries('paddles')
    this.rosetteGeos = buildSucculentGeometries('rosettes')
    scene.add(this.group)
    this.rebuild()
  }

  get active(): boolean {
    return this.activeFlag
  }

  layout(): readonly SucculentInstance[] {
    return this.items
  }

  centers(): readonly { x: number; z: number }[] {
    return this.groveCenters
  }

  colliderCount(): number {
    let n = 0
    for (let i = 0; i < this.colliderSpecs.length; i++) if (this.colliderSpecs[i].collider !== null) n++
    return n
  }

  setDrawDistance(metres: number): void {
    const far = Math.max(200, Math.min(effectiveSubsystemCeiling(900), metres))
    this.drawDistSq = far * far
    this.lastCamX = NaN
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    this.size = data.size
    if (Math.round(data.settings.look) !== LOOK_MIRE) {
      this.activeFlag = false
      return
    }

    const existing = this.grottoSites?.()
    const mixed = buildMixedSucculentLayout(
      data,
      this.sampler,
      this.liquidTop,
      this.wet,
      // The grottos' own sites whenever there is a grotto system, even none: a world with its
      // mushrooms switched off is a known zero and grows no succulents.
      existing,
    )
    const all = [...mixed.paddles, ...mixed.rosettes]
    this.items = all
    this.groveCenters = mixed.groveCenters
    if (!all.length) {
      this.activeFlag = false
      return
    }
    this.activeFlag = true

    const isMobile = resolvedQualityProfile() === 'mobile'
    const invSize = this.size > 0 ? 1 / this.size : 0
    const wrapDelta = (d: number): number => (this.size > 0 ? d - Math.round(d * invSize) * this.size : d)
    const dummy = new THREE.Object3D()
    const slots = new Map<SucculentInstance, SucculentSlot>()

    const byGrove = new Map<number, { paddles: SucculentInstance[]; rosettes: SucculentInstance[] }>()
    for (const p of mixed.paddles) {
      let bucket = byGrove.get(p.groveId)
      if (!bucket) { bucket = { paddles: [], rosettes: [] }; byGrove.set(p.groveId, bucket) }
      bucket.paddles.push(p)
    }
    for (const r of mixed.rosettes) {
      let bucket = byGrove.get(r.groveId)
      if (!bucket) { bucket = { paddles: [], rosettes: [] }; byGrove.set(r.groveId, bucket) }
      bucket.rosettes.push(r)
    }

    const buildInstanced = (
      geo: THREE.BufferGeometry,
      list: SucculentInstance[],
      gx: number,
      gz: number,
      name: string,
      lod: 0 | 1,
    ): THREE.InstancedMesh => {
      const shape = this.masked ? lodWholeShape(geo, list.length) : geo
      if (this.masked) this.shapes.push(shape)
      const mesh = new THREE.InstancedMesh(shape, this.material, list.length)
      mesh.name = name
      mesh.userData.lod = lod
      mesh.frustumCulled = false
      mesh.castShadow = false
      mesh.receiveShadow = !isMobile
      for (let i = 0; i < list.length; i++) {
        const it = list[i]
        dummy.position.set(wrapDelta(it.x - gx), it.y, wrapDelta(it.z - gz))
        dummy.rotation.set(0, it.yaw, 0)
        dummy.scale.setScalar(it.scale)
        dummy.updateMatrix()
        mesh.setMatrixAt(i, dummy.matrix)
      }
      mesh.instanceMatrix.needsUpdate = true
      freezeMatrix(mesh)
      return mesh
    }

    this.field = new LodField(SUCCULENT_LOD, all.length)
    let first = 0
    for (const [gi, bucket] of byGrove) {
      const center = mixed.groveCenters[gi] ?? { x: (bucket.paddles[0] ?? bucket.rosettes[0]).x, z: (bucket.paddles[0] ?? bucket.rosettes[0]).z }
      const root = new THREE.Group()
      root.name = `mire-succulent-grove-${gi}`
      root.matrixAutoUpdate = false
      root.position.set(center.x, 0, center.z)
      root.updateMatrix()

      const kinds: GroveRenderGroup['kinds'] = []
      const add = (plants: SucculentInstance[], meshes: THREE.InstancedMesh[], parting?: PartingPlant[]): void => {
        const levels = new LodSlots(meshes, this.field, first, parting && partInMeshes(meshes, parting))
        plants.forEach((p, index) => slots.set(p, { slots: levels, index, gx: center.x, gz: center.z }))
        kinds.push({ plants, slots: levels, first })
        first += plants.length
        root.add(...meshes)
      }
      if (bucket.paddles.length) {
        const m0 = buildInstanced(this.paddleGeos.lod0, bucket.paddles, center.x, center.z, 'mire-succulent-paddles', 0)
        const m1 = buildInstanced(this.paddleGeos.lod1, bucket.paddles, center.x, center.z, 'mire-succulent-paddles', 1)
        add(bucket.paddles, [m0, m1])
      }
      if (bucket.rosettes.length) {
        const m0 = buildInstanced(this.rosetteGeos.lod0, bucket.rosettes, center.x, center.z, 'mire-succulent-rosettes', 0)
        const m1 = buildInstanced(this.rosetteGeos.lod1, bucket.rosettes, center.x, center.z, 'mire-succulent-rosettes', 1)
        const parting = bucket.rosettes.map((r): PartingPlant => ({ x: r.x, y: r.y, z: r.z, reach: r.canopyRadius, keys: [] }))
        this.partList.push(...parting)
        add(bucket.rosettes, [m0, m1], parting)
      }
      root.updateMatrixWorld(true)
      this.group.add(root)
      this.groves.push({ cx: center.x, cz: center.z, root, kinds })
    }

    markStaticCurveTree(this.group)

    // Rooted springs (#568): each plant bends on the shared SpringFlora with its mushroom contact.
    const springWorld = this.springsWanted() ? this.world : undefined
    if (springWorld) {
      const springs = new SpringFlora(springWorld, this.size)
      this.springs = springs
      for (let i = 0; i < all.length; i++) {
        const it = all[i]
        const slot = slots.get(it)
        if (!slot) continue
        const contact = succulentContact(it)
        const reach = contact.height + contact.cap
        springs.register({
          x: it.x, y: it.y, z: it.z, yaw: it.yaw, radius: reach, mushroom: contact,
          // Bots and other players wake the plants they reach too, as the trunks were streamed round them.
          wake: reach + 16,
          shapes: () => mushroomShapes(contact.height, contact.stem, contact.cap),
          draw: tilt => this.drawTilt(it, slot, tilt),
          visible: () => this.activeFlag,
        })
      }
      this.lastCamX = NaN
      this.lastCamZ = NaN
      return
    }
    // Register trunk collider specs (streamed cleanly around player & active bots in syncColliders).
    for (let i = 0; i < all.length; i++) {
      const it = all[i]
      this.colliderSpecs.push({
        x: it.x,
        y: it.y + it.colliderHalfH - 0.15,
        z: it.z,
        halfH: it.colliderHalfH,
        radius: it.trunkRadius,
        collider: null,
        wx: NaN,
        wz: NaN,
      })
    }
    this.lastCamX = NaN
    this.lastCamZ = NaN
  }

  /** Whether plants get springs: a physics world to hold them and the spring switch on. Rebuild and update share it. */
  private springsWanted(): boolean {
    return Boolean(this.world) && scenerySpringPhysics.value > 0
  }

  /** Draw one succulent leaning on its spring about its root, in both of its grove's level-of-detail meshes. */
  private drawTilt(it: SucculentInstance, slot: SucculentSlot, tilt: THREE.Quaternion): void {
    const size = this.size, inv = size > 0 ? 1 / size : 0
    const wrap = (d: number): number => (size > 0 ? d - Math.round(d * inv) * size : d)
    this.yawQ.setFromAxisAngle(UP, it.yaw)
    this.tiltQ.copy(tilt).multiply(this.yawQ)
    this.tiltP.set(wrap(it.x - slot.gx), it.y, wrap(it.z - slot.gz))
    this.tiltM.compose(this.tiltP, this.tiltQ, this.tiltS.setScalar(it.scale))
    slot.slots.pose(slot.index, this.tiltM)
  }

  /** Every vehicle near the succulents meets their springs (#568, issue 710), as the mushrooms' do. */
  interact(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], wheelsOf?: FloraWheels): void {
    this.springs?.step(body, dt, extraBodies, wheelsOf)
  }

  /** The succulents' springs, for gear, gusts and the grapple; undefined when their trunks are static. */
  get floraSprings(): SpringFlora | undefined {
    return this.springs
  }

  private createSpecCollider(s: TrunkColliderSpec, wx: number, wz: number): RAPIER.Collider | null {
    if (!this.world) return null
    const desc = RAPIER.ColliderDesc.cylinder(s.halfH, s.radius)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      .setFriction(0.6)
      .setRestitution(0.15)
      .setTranslation(wx, s.y, wz)
    return this.world.createCollider(desc)
  }

  /** Stream and wrap static trunk cylinder colliders around the player and moving bots (`keepSeam()`). */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (!this.world || !this.colliderSpecs.length) return
    const moved = !(Math.abs(px - this.syncX) < COLLIDER_SYNC_STEP && Math.abs(pz - this.syncZ) < COLLIDER_SYNC_STEP)
    const hasMovers = Boolean(movers && movers.length > 0)
    if (!moved && !hasMovers) return
    if (moved) {
      this.syncX = px
      this.syncZ = pz
    }

    const coords = this.moverCoords
    coords.length = 0
    if (movers) {
      for (let i = 0; i < movers.length; i++) {
        const b = movers[i]
        if (!b.isValid()) continue
        const p = b.translation()
        coords.push(p.x, p.z)
      }
    }
    const activeMovers = coords.length >> 1
    const size = this.size
    const actSq = COLLIDER_ACTIVATE_DIST * COLLIDER_ACTIVATE_DIST
    const pruneSq = COLLIDER_PRUNE_DIST * COLLIDER_PRUNE_DIST
    const mActSq = COLLIDER_MOVER_ACTIVATE * COLLIDER_MOVER_ACTIVATE
    const mPruneSq = COLLIDER_MOVER_PRUNE * COLLIDER_MOVER_PRUNE
    const pos = this.syncPos

    for (let i = 0; i < this.colliderSpecs.length; i++) {
      const s = this.colliderSpecs[i]
      const wx = size > 0 ? nearestImage(s.x, px, size) : s.x
      const wz = size > 0 ? nearestImage(s.z, pz, size) : s.z
      const pdx = wx - px, pdz = wz - pz
      const pd2 = pdx * pdx + pdz * pdz
      let tx = wx, tz = wz
      let keep = false

      if (s.collider !== null) {
        if (pd2 <= pruneSq) {
          keep = true
        } else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2], mz = coords[j * 2 + 1]
            const mwx = size > 0 ? nearestImage(s.x, mx, size) : s.x
            const mwz = size > 0 ? nearestImage(s.z, mz, size) : s.z
            const mdx = mwx - mx, mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= mPruneSq) { tx = mwx; tz = mwz; keep = true; break }
          }
        }
        if (!keep) {
          if (s.collider.isValid()) this.world.removeCollider(s.collider, true)
          s.collider = null
          s.wx = NaN; s.wz = NaN
        } else if (tx !== s.wx || tz !== s.wz) {
          s.wx = tx; s.wz = tz
          if (s.collider.isValid()) {
            pos.x = tx; pos.y = s.y; pos.z = tz
            s.collider.setTranslation(pos)
          }
        }
      } else {
        if (pd2 <= actSq) {
          keep = true
        } else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2], mz = coords[j * 2 + 1]
            const mwx = size > 0 ? nearestImage(s.x, mx, size) : s.x
            const mwz = size > 0 ? nearestImage(s.z, mz, size) : s.z
            const mdx = mwx - mx, mdz = mwz - mz
            if (mdx * mdx + mdz * mdz <= mActSq) { tx = mwx; tz = mwz; keep = true; break }
          }
        }
        if (keep) {
          s.collider = this.createSpecCollider(s, tx, tz)
          s.wx = tx; s.wz = tz
        }
      }
    }
  }

  /** Yield one representative instanced mesh for covered shader warmup (1 shared material -> 0 late GPU builds). */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const first = this.groves[0]
    if (!first) return
    if (first.kinds[0]) yield first.kinds[0].slots.meshes[0]
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  update(dt = 0): void {
    // The spring switch changed: plant springs or static trunks to match (as trees.ts does).
    if (this.activeFlag && !!this.springs !== this.springsWanted()) this.rebuild()
    if (!this.groves.length) return
    const camX = this.camera.position.x
    const camZ = this.camera.position.z
    this.elapsed += Math.max(0, Math.min(0.1, dt))
    // A change of level runs on the clock, so it is drawn to its end with a still camera too.
    if (camX === this.lastCamX && camZ === this.lastCamZ && !this.field.fading) {
      this.elapsed = 0
      return
    }
    this.lastCamX = camX
    this.lastCamZ = camZ

    const size = this.size
    const half = size * 0.5
    const invSize = size > 0 ? 1 / size : 0
    const far = Math.sqrt(this.drawDistSq), { field } = this
    const zoom = lodViewFactor((this.camera as THREE.PerspectiveCamera).fov), reaches = SUCCULENT_LOD.reaches()
    field.begin()

    for (let i = 0; i < this.groves.length; i++) {
      const g = this.groves[i]
      let dx = g.cx - camX
      let wx = g.cx
      if (size > 0 && (dx > half || dx < -half)) {
        dx -= Math.round(dx * invSize) * size
        wx = camX + dx
      }
      let dz = g.cz - camZ
      let wz = g.cz
      if (size > 0 && (dz > half || dz < -half)) {
        dz -= Math.round(dz * invSize) * size
        wz = camZ + dz
      }
      let shown = false
      for (const { plants, slots, first } of g.kinds) {
        for (let slot = 0; slot < plants.length; slot++) {
          const p = plants[slot], gx = p.x - g.cx, gz = p.z - g.cz
          const distance = Math.hypot(dx + gx - Math.round(gx * invSize) * size, dz + gz - Math.round(gz * invSize) * size)
          // The last stretch before the end of the reach shrinks a plant into the ground.
          const left = lodEdge(distance, far)
          if (left > 0) {
            field.step(first + slot, distance * zoom / p.scale, this.elapsed, reaches)
            shown = true
          }
          slots.draw(slot, left)
        }
        slots.finish()
      }
      if (shown && (g.root.position.x !== wx || g.root.position.z !== wz)) {
        g.root.position.set(wx, 0, wz)
        g.root.updateMatrix()
        g.root.updateMatrixWorld(true)
      }
    }
    this.elapsed = 0
    refreshPartingKeys()
  }

  private clear(): void {
    this.partList = []
    this.springs?.dispose()
    this.springs = undefined
    if (this.world) {
      for (let i = 0; i < this.colliderSpecs.length; i++) {
        const c = this.colliderSpecs[i].collider
        if (c && c.isValid()) this.world.removeCollider(c, true)
      }
    }
    this.colliderSpecs = []
    this.syncX = NaN
    this.syncZ = NaN
    for (let i = 0; i < this.groves.length; i++) {
      const g = this.groves[i]
      this.group.remove(g.root)
      for (const { slots } of g.kinds) for (const m of slots.meshes) m.dispose()
    }
    this.groves = []
    for (const shape of this.shapes) shape.dispose()
    this.shapes.length = 0
    this.items = []
    this.groveCenters = []
    this.activeFlag = false
  }

  dispose(): void {
    this.clear()
    this.stopParting()
    this.paddleGeos.lod0.dispose()
    this.paddleGeos.lod1.dispose()
    this.rosetteGeos.lod0.dispose()
    this.rosetteGeos.lod1.dispose()
    this.material.dispose()
    this.group.parent?.remove(this.group)
  }
}
