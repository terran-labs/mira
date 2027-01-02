/**
 * Elevated Circular Maglev / Monorail Transit Loop for the Protopian Solarpunk Mars Metropolis (#2086).
 *
 * Builds the living elevated transit crown encircling the Grand Conservatory & Inner Crown:
 *  - Graceful alabaster-titanium twin-guideway circular transit ring (`r ~ 110..135 m`, riding cleanly
 *    `>= 12 m` above ground/roads at every point) with inlaid cool-cyan electromagnetic rails and
 *    warm-amber soffit ribs.
 *  - Sculpted tapered Calatrava V-piers rising from grounded dark-basalt footings placed strictly via
 *    `isSiteClear` so ZERO piers ever obstruct a roadway.
 *  - 3 sculpted ribbed white-shell Zaha Hadid transit stations cantilevered over ring nodes with
 *    warm golden boarding platforms and translucent curved Fresnel skylights.
 *  - 8 sleek aerodynamic 3-car luminous maglev trains (24 articulated cars in ONE `InstancedMesh`)
 *    gliding deterministically in opposite directions from `roomTimeSec` with zero per-frame allocations.
 *
 * 100% procedural TypeScript geometry + TSL shaders (0 bitmaps, 0 binary meshes, 0 extra samplers,
 * shared fog, `applyCurve`, `registerAcrossWater` / `unregisterAcrossWater`, discrete LOD0..3,
 * <= 3 draw calls at steady state).
 */
import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  clamp,
  dot,
  float,
  mix,
  mx_noise_float,
  normalView,
  positionLocal,
  positionViewDirection,
  pow,
  renderGroup,
  sin,
  smoothstep,
  uniform,
  vec3,
} from 'three/tsl'
import { nearestImage } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { applyCurve } from '../../curve'
import { lodDitherKeep, lodFadeValue } from '../../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind } from '../../lod/lodTransitions'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { applySpaceBaseNightFloor } from '../spaceBaseNightFloor'
import type { UniformFloat } from '../biosphereFx'

/** Shared options accepted by all Lane 4 Mars Metropolis living-system builders. */
export interface MarsMetropolisLivingOptions {
  /** World-space origin of the citadel centre (default `{ x: 0, y: 0, z: 0 }`). */
  readonly center?: { readonly x: number; readonly y: number; readonly z: number }
  /** Deterministic seed (default `2086`). */
  readonly seed?: number
  /** Terrain height sampler in world coordinates (default flat `center.y`). */
  readonly heightAt?: (x: number, z: number) => number
  /**
   * Road / boulevard clearance predicate in world coordinates.
   * Must return `true` only when a grounded footprint at `(x, z)` with `radius` does NOT block any road.
   */
  readonly isSiteClear?: (x: number, z: number, radius: number) => boolean
  /** Optional Rapier physics world for attaching solid grounded colliders. */
  readonly world?: RAPIER.World | null
  /** Optional toroidal world wrap size (`0` disables wrapping). */
  readonly wrapSize?: number
  /** Optional main approach boulevard azimuths (radians) for station / boulevard alignment. */
  readonly approachAngles?: readonly number[]
  /** Optional camera vertical FOV getter (degrees) for LOD view-factor scaling. */
  readonly fovDeg?: () => number
  /** Optional maglev ring radius in metres (default `122`, clamped to `110..135`). */
  readonly maglevRadius?: number
}

/** Diagnostic draw-call and triangle budgets across LOD0..3. */
export interface MarsLivingSystemStats {
  readonly drawCallsByLod: readonly [number, number, number, number]
  readonly trianglesByLod: readonly [number, number, number, number]
  readonly instanceCounts: Readonly<Record<string, number>>
  readonly colliderCount: number
  readonly transparentMeshCount: number
}

export interface MaglevPlacementSummary {
  readonly ringRadius: number
  readonly deckY: number
  readonly minGroundClearance: number
  readonly piers: ReadonlyArray<{ readonly x: number; readonly y: number; readonly z: number; readonly radius: number; readonly angle: number }>
  readonly stations: ReadonlyArray<{ readonly x: number; readonly y: number; readonly z: number; readonly angle: number }>
  readonly trainCount: number
  readonly carCount: number
}

export interface MaglevLoopHandle {
  readonly group: THREE.Group
  readonly colliders: readonly RAPIER.Collider[]
  readonly stats: MarsLivingSystemStats
  readonly placements: MaglevPlacementSummary
  draw(dt: number, camPos: { readonly x: number; readonly y: number; readonly z: number }, night?: number, roomTimeSec?: number): void
  fixedUpdate(playerPos?: { readonly x: number; readonly y: number; readonly z: number }): void
  dispose(): void
}

type RGB = readonly [number, number, number]
/** `[roughness, metalness, dayEmissive, nightEmissive]` */
type MatProps = readonly [number, number, number, number]

const MAGLEV_LOD_REACHES = [120, 275, 580] as const
const maglevLodKind = registerLodKind({
  id: 'mars.metropolis.maglev',
  levels: ['hero', 'near', 'mid', 'horizon'],
  reaches: () => MAGLEV_LOD_REACHES,
  transition: 'dither',
  shadow: 'none',
})

// Palette: alabaster, titanium, Martian basalt footings, warm amber concourses & cool cyan levitation rail.
const COL_ALABASTER: RGB = [0.91, 0.88, 0.82]
const COL_ALABASTER_SHADE: RGB = [0.76, 0.72, 0.66]
const COL_TITANIUM: RGB = [0.46, 0.51, 0.56]
const COL_DARK_TITANIUM: RGB = [0.22, 0.25, 0.29]
const COL_BASALT: RGB = [0.24, 0.18, 0.16]
const COL_BRONZE: RGB = [0.68, 0.45, 0.29]
const COL_CYAN_GLOW: RGB = [0.30, 0.94, 1.0]
const COL_AMBER_GLOW: RGB = [1.0, 0.76, 0.36]
const COL_CREAM_GLOW: RGB = [1.0, 0.91, 0.72]

const MAT_ALABASTER: MatProps = [0.42, 0.10, 0.0, 0.0]
const MAT_TITANIUM: MatProps = [0.28, 0.78, 0.0, 0.0]
const MAT_DARK_METAL: MatProps = [0.34, 0.72, 0.0, 0.0]
const MAT_BASALT: MatProps = [0.84, 0.06, 0.0, 0.0]
const MAT_BRONZE: MatProps = [0.36, 0.66, 0.0, 0.0]
const MAT_CYAN_RAIL: MatProps = [0.22, 0.15, 0.42, 1.75]
const MAT_AMBER_STRIP: MatProps = [0.28, 0.08, 0.18, 1.55]
const MAT_CABIN_WINDOW: MatProps = [0.16, 0.10, 0.24, 2.20]
const MAT_UNDERGLOW: MatProps = [0.20, 0.10, 0.75, 2.35]

const TWO_PI = Math.PI * 2
const TRACK_HALF_OFFSET = 2.35
const PIER_FOOT_RADIUS = 2.4
const PIER_CLEAR_RADIUS = 3.6
const MIN_DECK_CLEARANCE = 14.5
const GUIDEWAY_SOFFIT_DEPTH = 1.75

/** Compact indexed geometry builder with analytic normals and packed per-vertex `aMat`. */
class GeomBuilder {
  readonly pos: number[] = []
  readonly norm: number[] = []
  readonly col: number[] = []
  readonly mat: number[] = []
  readonly idx: number[] = []

  pushVertex(
    px: number, py: number, pz: number,
    nx: number, ny: number, nz: number,
    color: RGB, m: MatProps,
  ): number {
    const id = this.pos.length / 3
    const len = Math.hypot(nx, ny, nz)
    this.pos.push(px, py, pz)
    if (len > 1e-8) {
      this.norm.push(nx / len, ny / len, nz / len)
    } else {
      this.norm.push(0, 1, 0)
    }
    this.col.push(color[0], color[1], color[2])
    this.mat.push(m[0], m[1], m[2], m[3])
    return id
  }

  addQuad(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    dx: number, dy: number, dz: number,
    color: RGB, m: MatProps,
  ): void {
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    if (Math.hypot(nx, ny, nz) < 1e-9) return
    const i0 = this.pushVertex(ax, ay, az, nx, ny, nz, color, m)
    const i1 = this.pushVertex(bx, by, bz, nx, ny, nz, color, m)
    const i2 = this.pushVertex(cx, cy, cz, nx, ny, nz, color, m)
    const i3 = this.pushVertex(dx, dy, dz, nx, ny, nz, color, m)
    this.idx.push(i0, i1, i2, i0, i2, i3)
  }

  addCylinder(
    cx: number, y0: number, cz: number,
    r0: number, r1: number, height: number,
    segs: number, color: RGB, m: MatProps, capTop = true,
  ): void {
    const y1 = y0 + height
    const slopeY = (r0 - r1) / (height || 1)
    const base = this.pos.length / 3
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * TWO_PI
      const ca = Math.cos(a), sa = Math.sin(a)
      this.pushVertex(cx + ca * r0, y0, cz + sa * r0, ca, slopeY, sa, color, m)
      this.pushVertex(cx + ca * r1, y1, cz + sa * r1, ca, slopeY, sa, color, m)
    }
    for (let i = 0; i < segs; i++) {
      const a = base + i * 2
      this.idx.push(a, a + 1, a + 3, a, a + 3, a + 2)
    }
    if (capTop && r1 > 0.001) {
      const centerIdx = this.pushVertex(cx, y1, cz, 0, 1, 0, color, m)
      const ringBase = this.pos.length / 3
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * TWO_PI
        this.pushVertex(cx + Math.cos(a) * r1, y1, cz + Math.sin(a) * r1, 0, 1, 0, color, m)
      }
      for (let i = 0; i < segs; i++) {
        this.idx.push(centerIdx, ringBase + i + 1, ringBase + i)
      }
    }
  }

  /** Sweep a tapered strut between two 3D points with smooth radial normals. */
  addTaperedStrut(
    ax: number, ay: number, az: number, rA: number,
    bx: number, by: number, bz: number, rB: number,
    segs: number, color: RGB, m: MatProps,
  ): void {
    const dx = bx - ax, dy = by - ay, dz = bz - az
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-4) return
    const tx = dx / len, ty = dy / len, tz = dz / len
    // Orthonormal basis perpendicular to axis
    const upX = Math.abs(ty) < 0.9 ? 0 : 1
    const upY = Math.abs(ty) < 0.9 ? 1 : 0
    const upZ = 0
    let rx = ty * upZ - tz * upY
    let ry = tz * upX - tx * upZ
    let rz = tx * upY - ty * upX
    const rLen = Math.hypot(rx, ry, rz) || 1
    rx /= rLen; ry /= rLen; rz /= rLen
    const sx = ty * rz - tz * ry
    const sy = tz * rx - tx * rz
    const sz = tx * ry - ty * rx

    const base = this.pos.length / 3
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * TWO_PI
      const ca = Math.cos(a), sa = Math.sin(a)
      const nx = rx * ca + sx * sa
      const ny = ry * ca + sy * sa
      const nz = rz * ca + sz * sa
      this.pushVertex(ax + nx * rA, ay + ny * rA, az + nz * rA, nx, ny, nz, color, m)
      this.pushVertex(bx + nx * rB, by + ny * rB, bz + nz * rB, nx, ny, nz, color, m)
    }
    for (let i = 0; i < segs; i++) {
      const k = base + i * 2
      this.idx.push(k, k + 2, k + 3, k, k + 3, k + 1)
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.norm, 3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3))
    g.setAttribute('aMat', new THREE.Float32BufferAttribute(this.mat, 4))
    g.setIndex(this.idx)
    g.computeBoundingBox()
    g.computeBoundingSphere()
    return g
  }
}

/** Sweep a continuous ring section `[dr, dy]` around `ringRadius` at elevation `deckY`. */
function addGuidewayStrip(
  b: GeomBuilder,
  ringRadius: number,
  deckY: number,
  segs: number,
  r0: number, y0: number,
  r1: number, y1: number,
  color: RGB,
  mat: MatProps,
): void {
  const dr = r1 - r0
  const dy = y1 - y0
  // Outward normal in (radial, up) plane: perpendicular to (dr, dy)
  const nr = -dy
  const ny = dr
  const nLen = Math.hypot(nr, ny) || 1
  const unr = nr / nLen
  const uny = ny / nLen

  const base = b.pos.length / 3
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * TWO_PI
    const ca = Math.cos(a), sa = Math.sin(a)
    const nx = ca * unr, nz = sa * unr
    const rad0 = ringRadius + r0
    const rad1 = ringRadius + r1
    b.pushVertex(ca * rad0, deckY + y0, sa * rad0, nx, uny, nz, color, mat)
    b.pushVertex(ca * rad1, deckY + y1, sa * rad1, nx, uny, nz, color, mat)
  }
  for (let i = 0; i < segs; i++) {
    const k = base + i * 2
    b.idx.push(k, k + 3, k + 1, k, k + 2, k + 3)
  }
}

/** Build the twin-guideway circular viaduct, Calatrava V-piers, and 3 Zaha Hadid transit stations at one LOD. */
function buildMaglevSolidGeometry(
  ringRadius: number,
  deckY: number,
  piers: ReadonlyArray<{ angle: number; localGroundY: number }>,
  stationAngles: readonly number[],
  lod: 0 | 1 | 2 | 3,
): THREE.BufferGeometry {
  const b = new GeomBuilder()
  const ringSegs = lod === 0 ? 144 : lod === 1 ? 96 : lod === 2 ? 64 : 36

  // 1. Twin-guideway aerodynamic box-girder deck profile (crisp beveled strips).
  const hw = 4.4
  const d = GUIDEWAY_SOFFIT_DEPTH
  // Outer bevel cheek, underside keel, inner bevel cheek
  addGuidewayStrip(b, ringRadius, deckY, ringSegs, hw, 0.52, hw + 0.18, 0.08, COL_ALABASTER, MAT_ALABASTER)
  addGuidewayStrip(b, ringRadius, deckY, ringSegs, hw + 0.18, 0.08, hw - 1.15, -d, COL_ALABASTER_SHADE, MAT_ALABASTER)
  addGuidewayStrip(b, ringRadius, deckY, ringSegs, hw - 1.15, -d, -(hw - 1.15), -d, COL_ALABASTER_SHADE, MAT_ALABASTER)
  addGuidewayStrip(b, ringRadius, deckY, ringSegs, -(hw - 1.15), -d, -(hw + 0.18), 0.08, COL_ALABASTER_SHADE, MAT_ALABASTER)
  addGuidewayStrip(b, ringRadius, deckY, ringSegs, -(hw + 0.18), 0.08, -hw, 0.52, COL_ALABASTER, MAT_ALABASTER)
  // Top deck surface & twin titanium magnetic guideway tracks
  addGuidewayStrip(b, ringRadius, deckY, ringSegs, -hw, 0.52, -hw + 0.35, 0.52, COL_ALABASTER, MAT_ALABASTER)
  addGuidewayStrip(b, ringRadius, deckY, ringSegs, hw - 0.35, 0.52, hw, 0.52, COL_ALABASTER, MAT_ALABASTER)
  addGuidewayStrip(b, ringRadius, deckY, ringSegs, -hw + 0.35, 0.06, hw - 0.35, 0.06, COL_TITANIUM, MAT_TITANIUM)

  // Luminous twin cyan electromagnetic levitation rails & central spine
  if (lod <= 2) {
    for (const sign of [-1, 1]) {
      const tr = sign * TRACK_HALF_OFFSET
      addGuidewayStrip(b, ringRadius, deckY, ringSegs, tr - 0.42, 0.11, tr + 0.42, 0.11, COL_CYAN_GLOW, MAT_CYAN_RAIL)
      if (lod <= 1) {
        addGuidewayStrip(b, ringRadius, deckY, ringSegs, tr - 1.05, 0.18, tr - 0.72, 0.18, COL_DARK_TITANIUM, MAT_DARK_METAL)
        addGuidewayStrip(b, ringRadius, deckY, ringSegs, tr + 0.72, 0.18, tr + 1.05, 0.18, COL_DARK_TITANIUM, MAT_DARK_METAL)
      }
    }
    // Central divider fairing
    addGuidewayStrip(b, ringRadius, deckY, ringSegs, -0.32, 0.08, 0.32, 0.08, COL_ALABASTER, MAT_ALABASTER)
    addGuidewayStrip(b, ringRadius, deckY, ringSegs, -0.18, 0.46, 0.18, 0.46, COL_ALABASTER, MAT_ALABASTER)
    // Subtle warm soffit accent strips visible from ground roads below
    addGuidewayStrip(b, ringRadius, deckY, ringSegs, hw - 1.45, -d - 0.03, hw - 1.20, -d - 0.03, COL_AMBER_GLOW, MAT_AMBER_STRIP)
    addGuidewayStrip(b, ringRadius, deckY, ringSegs, -(hw - 1.20), -d - 0.03, -(hw - 1.45), -d - 0.03, COL_AMBER_GLOW, MAT_AMBER_STRIP)
  }

  // 2. Sculpted Tapered Calatrava V-Piers (grounded strictly at road-clear sites).
  const pierSegs = lod === 0 ? 10 : lod === 1 ? 8 : 6
  for (const pier of piers) {
    const ca = Math.cos(pier.angle), sa = Math.sin(pier.angle)
    const tx = -sa, tz = ca // ring tangent
    const px = ca * ringRadius, pz = sa * ringRadius
    const gY = pier.localGroundY
    const footBottom = gY - 3.2
    const footTop = gY + 1.4
    const topY = deckY - d + 0.12

    // Grounded dark basalt pedestal footing (buried deep so zero floating bases on slopes)
    b.addCylinder(px, footBottom, pz, PIER_FOOT_RADIUS * 1.15, PIER_FOOT_RADIUS * 0.88, footTop - footBottom, pierSegs, COL_BASALT, MAT_BASALT, true)
    if (lod <= 1) {
      b.addCylinder(px, footTop, pz, PIER_FOOT_RADIUS * 0.84, PIER_FOOT_RADIUS * 0.62, 0.55, pierSegs, COL_ALABASTER_SHADE, MAT_ALABASTER, true)
    }

    const crotchY = footTop + Math.min(2.8, Math.max(0.8, (topY - footTop) * 0.16))
    const midY = crotchY + (topY - crotchY) * 0.52

    // Twin tangential + radial flared V-arms (Calatrava sculptural silhouette)
    const tanSpread = 4.6
    const radSpread = 2.6
    for (const s of [-1, 1]) {
      if (lod <= 1) {
        // Two-segment gently curved V-arm
        const mx = px + tx * (s * tanSpread * 0.42) + ca * (s * radSpread * 0.35)
        const mz = pz + tz * (s * tanSpread * 0.42) + sa * (s * radSpread * 0.35)
        const ex = px + tx * (s * tanSpread) + ca * (s * radSpread)
        const ez = pz + tz * (s * tanSpread) + sa * (s * radSpread)
        b.addTaperedStrut(px, crotchY, pz, 0.92, mx, midY, mz, 0.72, pierSegs, COL_ALABASTER, MAT_ALABASTER)
        b.addTaperedStrut(mx, midY, mz, 0.72, ex, topY, ez, 0.56, pierSegs, COL_ALABASTER, MAT_ALABASTER)
        // Opposite radial counter-brace for sculptural twin-V stiffness
        const ex2 = px + tx * (s * tanSpread * 0.72) - ca * (s * radSpread * 0.85)
        const ez2 = pz + tz * (s * tanSpread * 0.72) - sa * (s * radSpread * 0.85)
        b.addTaperedStrut(px, crotchY, pz, 0.64, ex2, topY, ez2, 0.44, Math.max(6, pierSegs - 2), COL_ALABASTER_SHADE, MAT_ALABASTER)
      } else {
        const ex = px + tx * (s * tanSpread)
        const ez = pz + tz * (s * tanSpread)
        b.addTaperedStrut(px, crotchY, pz, 0.88, ex, topY, ez, 0.58, pierSegs, COL_ALABASTER, MAT_ALABASTER)
      }
    }

    // Recessed warm vertical uplight accent inside V-crotch (LOD0/1)
    if (lod <= 1) {
      b.addCylinder(px, footTop + 0.4, pz, 0.24, 0.16, Math.max(1.2, (topY - footTop) * 0.28), 6, COL_AMBER_GLOW, MAT_AMBER_STRIP, false)
    }
  }

  // 3. Three Sculpted Ribbed White-Shell Zaha Hadid Transit Stations cantilevered at ring nodes.
  const archSteps = lod === 0 ? 18 : lod === 1 ? 12 : lod === 2 ? 8 : 5
  const uSteps = lod === 0 ? 14 : lod === 1 ? 10 : lod === 2 ? 6 : 4
  const halfArc = 0.17 // ~41 m graceful station shell length along r=122 m

  for (const stAngle of stationAngles) {
    // Sweeping organic double-curved alabaster canopy shell with open central skylight spine
    const shellProfile = (u: number, v: number): [number, number, number] => {
      // u in [-1, 1] along ring arc, v in [-1, 1] across arch cross-section
      const swell = Math.cos(u * Math.PI * 0.5)
      const halfWidth = 4.9 + 3.6 * swell * swell
      const crownHeight = 4.6 + 4.4 * Math.pow(Math.max(0, swell), 1.4)
      const archAngle = v * Math.PI * 0.5
      const rOff = Math.sin(archAngle) * halfWidth
      const yOff = 0.4 + Math.cos(archAngle) * crownHeight
      const a = stAngle + u * halfArc
      const r = ringRadius + rOff
      return [Math.cos(a) * r, deckY + yOff, Math.sin(a) * r]
    }

    // Solid white-shell outer wings (v in [-1, -0.34] and [0.34, 1], leaving luminous central glass skylight!)
    const wings: ReadonlyArray<[number, number]> = lod === 3 ? [[-1, 1]] : [[-1, -0.34], [0.34, 1]]
    for (const [vStart, vEnd] of wings) {
      const vSteps = Math.max(3, Math.round(archSteps * (vEnd - vStart) * 0.5))
      const base = b.pos.length / 3
      for (let iu = 0; iu <= uSteps; iu++) {
        const u = -1 + (2 * iu) / uSteps
        for (let iv = 0; iv <= vSteps; iv++) {
          const v = vStart + ((vEnd - vStart) * iv) / vSteps
          const [px, py, pz] = shellProfile(u, v)
          // Analytic smooth outward normal (backward-safe at u = 1 / v = 1 boundaries)
          const eps = 0.02
          const [ux0, uy0, uz0] = shellProfile(u > 1 - eps ? u - eps : u, v)
          const [ux1, uy1, uz1] = shellProfile(u > 1 - eps ? u : u + eps, v)
          const [vx0, vy0, vz0] = shellProfile(u, v > 1 - eps ? v - eps : v)
          const [vx1, vy1, vz1] = shellProfile(u, v > 1 - eps ? v : v + eps)
          const dux = ux1 - ux0, duy = uy1 - uy0, duz = uz1 - uz0
          const dvx = vx1 - vx0, dvy = vy1 - vy0, dvz = vz1 - vz0
          const nx = duy * dvz - duz * dvy
          const ny = duz * dvx - dux * dvz
          const nz = dux * dvy - duy * dvx
          const col = Math.abs(v) > 0.78 ? COL_ALABASTER_SHADE : COL_ALABASTER
          b.pushVertex(px, py, pz, nx, ny, nz, col, MAT_ALABASTER)
        }
      }
      const stride = vSteps + 1
      for (let iu = 0; iu < uSteps; iu++) {
        for (let iv = 0; iv < vSteps; iv++) {
          const k0 = base + iu * stride + iv
          const k1 = k0 + stride
          b.idx.push(k0, k1, k1 + 1, k0, k1 + 1, k0 + 1)
        }
      }
    }

    // Crisp external Zaha Hadid boomerang ribs spanning right across the skylight!
    if (lod <= 2) {
      const ribCount = lod === 0 ? 9 : lod === 1 ? 5 : 3
      for (let rIdx = 0; rIdx < ribCount; rIdx++) {
        const u = -0.82 + (1.64 * rIdx) / (ribCount - 1)
        const ribSegs = lod === 0 ? 12 : 8
        for (let j = 0; j < ribSegs; j++) {
          const v0 = -0.98 + (1.96 * j) / ribSegs
          const v1 = -0.98 + (1.96 * (j + 1)) / ribSegs
          const p0 = shellProfile(u, v0)
          const p1 = shellProfile(u, v1)
          const rRad = 0.24 - 0.08 * Math.abs((v0 + v1) * 0.5)
          b.addTaperedStrut(p0[0], p0[1] + 0.14, p0[2], rRad, p1[0], p1[1] + 0.14, p1[2], rRad, 6, COL_ALABASTER, MAT_ALABASTER)
        }
      }
    }

    // Sculpted flanking passenger boarding platforms & golden concourse light strips
    const platSteps = lod <= 1 ? 10 : 5
    for (const side of [-1, 1]) {
      for (let iu = 0; iu < platSteps; iu++) {
        const u0 = -0.86 + (1.72 * iu) / platSteps
        const u1 = -0.86 + (1.72 * (iu + 1)) / platSteps
        const swell0 = Math.cos(u0 * Math.PI * 0.5)
        const swell1 = Math.cos(u1 * Math.PI * 0.5)
        const rIn0 = ringRadius + side * 4.15
        const rOut0 = ringRadius + side * (4.6 + 3.4 * swell0 * swell0)
        const rIn1 = ringRadius + side * 4.15
        const rOut1 = ringRadius + side * (4.6 + 3.4 * swell1 * swell1)
        const a0 = stAngle + u0 * halfArc
        const a1 = stAngle + u1 * halfArc
        const yTop = deckY + 0.72
        const c0 = Math.cos(a0), s0 = Math.sin(a0)
        const c1 = Math.cos(a1), s1 = Math.sin(a1)

        const rLo = Math.min(rIn0, rOut0)
        const rHi = Math.max(rIn0, rOut0)
        const rLo1 = Math.min(rIn1, rOut1)
        const rHi1 = Math.max(rIn1, rOut1)
        b.addQuad(
          c0 * rLo, yTop, s0 * rLo,
          c1 * rLo1, yTop, s1 * rLo1,
          c1 * rHi1, yTop, s1 * rHi1,
          c0 * rHi, yTop, s0 * rHi,
          COL_ALABASTER_SHADE, MAT_ALABASTER,
        )
        // Golden concourse arrival edge strip + bronze edge trim
        if (lod <= 1) {
          const rStrip0 = ringRadius + side * 4.35
          const rStrip1 = ringRadius + side * 4.55
          const sLo = Math.min(rStrip0, rStrip1)
          const sHi = Math.max(rStrip0, rStrip1)
          b.addQuad(
            c0 * sLo, yTop + 0.04, s0 * sLo,
            c1 * sLo, yTop + 0.04, s1 * sLo,
            c1 * sHi, yTop + 0.04, s1 * sHi,
            c0 * sHi, yTop + 0.04, s0 * sHi,
            COL_CREAM_GLOW, MAT_AMBER_STRIP,
          )
          const bLo = Math.min(rOut0 - side * 0.25, rOut0)
          const bHi = Math.max(rOut0 - side * 0.25, rOut0)
          const bLo1 = Math.min(rOut1 - side * 0.25, rOut1)
          const bHi1 = Math.max(rOut1 - side * 0.25, rOut1)
          b.addQuad(
            c0 * bLo, yTop + 0.03, s0 * bLo,
            c1 * bLo1, yTop + 0.03, s1 * bLo1,
            c1 * bHi1, yTop + 0.03, s1 * bHi1,
            c0 * bHi, yTop + 0.03, s0 * bHi,
            COL_BRONZE, MAT_BRONZE,
          )
        }
      }
    }
  }

  return b.build()
}

/** Build merged translucent curved skylight & windscreen glazing across all 3 Zaha Hadid stations. */
function buildStationGlazingGeometry(
  ringRadius: number,
  deckY: number,
  stationAngles: readonly number[],
  lod: 0 | 1 | 2,
): THREE.BufferGeometry {
  const b = new GeomBuilder()
  const uSteps = lod === 0 ? 14 : lod === 1 ? 10 : 6
  const vSteps = lod === 0 ? 8 : lod === 1 ? 6 : 4
  const halfArc = 0.165
  const glassCol: RGB = [0.68, 0.90, 0.98]
  const glassMat: MatProps = [0.14, 0.05, 0.12, 0.65]

  for (const stAngle of stationAngles) {
    const shellPoint = (u: number, v: number): [number, number, number] => {
      const swell = Math.cos(u * Math.PI * 0.5)
      const halfWidth = 4.9 + 3.6 * swell * swell
      const crownHeight = 4.6 + 4.4 * Math.pow(Math.max(0, swell), 1.4)
      const archAngle = v * Math.PI * 0.5
      const rOff = Math.sin(archAngle) * halfWidth
      const yOff = 0.38 + Math.cos(archAngle) * crownHeight
      const a = stAngle + u * halfArc
      const r = ringRadius + rOff
      return [Math.cos(a) * r, deckY + yOff, Math.sin(a) * r]
    }
    const base = b.pos.length / 3
    for (let iu = 0; iu <= uSteps; iu++) {
      const u = -0.92 + (1.84 * iu) / uSteps
      for (let iv = 0; iv <= vSteps; iv++) {
        const v = -0.36 + (0.72 * iv) / vSteps
        const [px, py, pz] = shellPoint(u, v)
        const eps = 0.02
        const [ux0, uy0, uz0] = shellPoint(u > 1 - eps ? u - eps : u, v)
        const [ux1, uy1, uz1] = shellPoint(u > 1 - eps ? u : u + eps, v)
        const [vx0, vy0, vz0] = shellPoint(u, v > 1 - eps ? v - eps : v)
        const [vx1, vy1, vz1] = shellPoint(u, v > 1 - eps ? v : v + eps)
        const dux = ux1 - ux0, duy = uy1 - uy0, duz = uz1 - uz0
        const dvx = vx1 - vx0, dvy = vy1 - vy0, dvz = vz1 - vz0
        const nx = duy * dvz - duz * dvy
        const ny = duz * dvx - dux * dvz
        const nz = dux * dvy - duy * dvx
        b.pushVertex(px, py, pz, nx, ny, nz, glassCol, glassMat)
      }
    }
    const stride = vSteps + 1
    for (let iu = 0; iu < uSteps; iu++) {
      for (let iv = 0; iv < vSteps; iv++) {
        const k0 = base + iu * stride + iv
        const k1 = k0 + stride
        b.idx.push(k0, k1, k1 + 1, k0, k1 + 1, k0 + 1)
      }
    }
  }
  return b.build()
}

/**
 * Build one sleek double-ended aerodynamic maglev passenger car geometry (aligned along +Z, centered at Y=0).
 * 24 cars (8 articulated 3-car trains) share this single geometry in ONE `InstancedMesh`!
 */
function buildMaglevCarGeometry(lod: 0 | 1 | 2 | 3): THREE.BufferGeometry {
  const b = new GeomBuilder()
  const halfLen = 5.45
  const halfW = 1.24
  const height = 2.55
  const lengthSegs = lod === 0 ? 12 : lod === 1 ? 8 : lod === 2 ? 6 : 4
  const ringSegs = lod === 0 ? 10 : lod === 1 ? 8 : 6

  // Smooth aerodynamic fuselage shell with pinched bullet-nose ends & panoramic warm amber window band
  const profileAt = (s: number): { z: number; rx: number; yBot: number; yTop: number } => {
    // s in [-1, 1]
    const absS = Math.abs(s)
    const taper = absS > 0.62 ? Math.cos(((absS - 0.62) / 0.38) * Math.PI * 0.5) : 1
    const smoothTaper = Math.pow(Math.max(0.08, taper), 0.72)
    return {
      z: s * halfLen,
      rx: halfW * smoothTaper,
      yBot: 0.36 + (1 - smoothTaper) * 0.34,
      yTop: 0.36 + height * (0.42 + 0.58 * smoothTaper),
    }
  }

  const base = b.pos.length / 3
  for (let iz = 0; iz <= lengthSegs; iz++) {
    const s = -1 + (2 * iz) / lengthSegs
    const p = profileAt(s)
    const yMid = (p.yBot + p.yTop) * 0.5
    const ry = (p.yTop - p.yBot) * 0.5
    for (let ir = 0; ir <= ringSegs; ir++) {
      const a = (ir / ringSegs) * TWO_PI
      const ca = Math.cos(a), sa = Math.sin(a)
      // Superellipse-ish sleek train cross section
      const px = Math.sign(ca) * Math.pow(Math.abs(ca), 0.78) * p.rx
      const py = yMid + Math.sign(sa) * Math.pow(Math.abs(sa), 0.82) * ry
      // Assign crisp architectural bands: cyan underglow keel, warm-amber panoramic window ribbon, alabaster hull, titanium roof
      let col: RGB = COL_ALABASTER
      let mat: MatProps = MAT_ALABASTER
      if (sa < -0.78) {
        col = COL_CYAN_GLOW
        mat = MAT_UNDERGLOW
      } else if (sa > 0.78) {
        col = COL_DARK_TITANIUM
        mat = MAT_DARK_METAL
      } else if (sa > -0.15 && sa < 0.54 && Math.abs(s) < 0.84) {
        col = COL_AMBER_GLOW
        mat = MAT_CABIN_WINDOW
      } else if (Math.abs(s) >= 0.88 && sa > -0.1 && sa < 0.45) {
        col = COL_CREAM_GLOW
        mat = MAT_AMBER_STRIP
      }
      b.pushVertex(px, py, p.z, ca, sa * 0.85, s * 0.35, col, mat)
    }
  }
  const stride = ringSegs + 1
  for (let iz = 0; iz < lengthSegs; iz++) {
    for (let ir = 0; ir < ringSegs; ir++) {
      const k0 = base + iz * stride + ir
      const k1 = k0 + stride
      b.idx.push(k0, k0 + 1, k1 + 1, k0, k1 + 1, k1)
    }
  }
  return b.build()
}

/** Shared procedural TSL material for opaque maglev architecture & instanced maglev cars. */
function createMaglevSolidMaterial(
  uNight: UniformFloat,
  uTime: UniformFloat,
  instanced: boolean,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
    vertexColors: false,
  })
  mat.name = instanced ? 'mars-maglev-trains' : 'mars-maglev-solid'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'

  const baseCol = attribute('color', 'vec3')
  const aMat = attribute('aMat', 'vec4')

  // Subtle procedural brushed-mineral patina without textures or dFdx bump hacks
  const grain = mx_noise_float(positionLocal.mul(0.22)).mul(0.06)
  const albedo = clamp(baseCol.mul(grain.add(1.0)), vec3(0.0), vec3(1.0))

  mat.colorNode = skipInNormalsPrePass(albedo, vec3(0.5))
  mat.roughnessNode = skipInNormalsPrePass(clamp(aMat.x.add(grain.mul(0.5)), 0.12, 0.96), float(0.5))
  mat.metalnessNode = skipInNormalsPrePass(clamp(aMat.y, 0.0, 0.94), float(0.0))

  // Gentle breathing electromagnetic rail shimmer + smooth dusk/night glow ramp
  const railPulse = sin(uTime.mul(1.8).add(positionLocal.x.mul(0.09)).add(positionLocal.z.mul(0.09))).mul(0.12).add(0.94)
  const glowStrength = mix(aMat.z, aMat.w, clamp(uNight, 0.0, 1.0)).mul(railPulse)
  mat.emissiveNode = skipInNormalsPrePass(baseCol.mul(glowStrength), vec3(0.0))

  if (!instanced) {
    const lodFade = uniform(1).onObjectUpdate(({ object }) => (object?.userData?.lodFade as number | undefined) ?? 1)
    mat.maskNode = lodDitherKeep(lodFade)
  }

  applySpaceBaseNightFloor(mat, albedo)
  applyCurve(mat, instanced ? 'instance' : undefined)
  return mat
}

/** Shared procedural TSL Fresnel translucent skylight glazing for Zaha Hadid transit stations. */
function createMaglevGlassMaterial(
  uNight: UniformFloat,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexColors: false,
  })
  mat.name = 'mars-maglev-glass'
  mat.forceSinglePass = true
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'

  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnel = pow(float(1.0).sub(ndv), 2.3)
  const coolTint = mix(vec3(0.58, 0.86, 0.96), vec3(0.96, 0.99, 1.0), fresnel.mul(0.45))
  const warmAmber = vec3(1.0, 0.74, 0.38)
  const nightW = clamp(uNight, 0.0, 1.0)

  mat.colorNode = mix(coolTint, warmAmber, nightW.mul(0.42))
  mat.roughnessNode = float(0.14)
  mat.metalnessNode = float(0.06)
  mat.emissiveNode = coolTint.mul(fresnel.mul(0.22).add(0.04)).add(warmAmber.mul(nightW.mul(0.48)))
  mat.opacityNode = clamp(fresnel.mul(0.46).add(0.18).add(nightW.mul(0.10)), 0.16, 0.76)

  applyCurve(mat)
  return mat
}

/**
 * Build the Elevated Circular Maglev Transit Loop (`maglevLoop.ts`).
 * Returns `{ group, colliders, draw, fixedUpdate, dispose, stats, placements }`.
 */
export function buildMaglevLoop(opts: MarsMetropolisLivingOptions = {}): MaglevLoopHandle {
  const cx = opts.center?.x ?? 0
  const cy = opts.center?.y ?? 0
  const cz = opts.center?.z ?? 0
  const heightAt = opts.heightAt ?? (() => cy)
  const isSiteClear = opts.isSiteClear ?? (() => true)
  const wrapSize = opts.wrapSize ?? 0
  const fovDeg = opts.fovDeg ?? (() => 80)
  const ringRadius = Math.max(110, Math.min(135, opts.maglevRadius ?? 122))

  // 1. Sample terrain around full ring so viaduct rides strictly >= 12 m above ground/roads everywhere.
  let maxLocalGroundY = -Infinity
  const ringSamples = 144
  for (let i = 0; i < ringSamples; i++) {
    const a = (i / ringSamples) * TWO_PI
    const gx = cx + Math.cos(a) * ringRadius
    const gz = cz + Math.sin(a) * ringRadius
    const gy = heightAt(gx, gz) - cy
    if (gy > maxLocalGroundY) maxLocalGroundY = gy
  }
  if (!Number.isFinite(maxLocalGroundY)) maxLocalGroundY = 0
  const deckLocalY = maxLocalGroundY + MIN_DECK_CLEARANCE
  const minGroundClearance = deckLocalY - GUIDEWAY_SOFFIT_DEPTH - maxLocalGroundY

  // 2. Place tapered Calatrava V-piers around ring strictly via `isSiteClear` (zero road obstruction!).
  const nominalPierCount = 24
  const pierSearchOffsets = [0, 0.04, -0.04, 0.08, -0.08, 0.12, -0.12]
  const placedPiers: Array<{ angle: number; localGroundY: number; x: number; y: number; z: number; radius: number }> = []
  for (let i = 0; i < nominalPierCount; i++) {
    const baseAngle = (i / nominalPierCount) * TWO_PI + 0.06
    for (const delta of pierSearchOffsets) {
      const a = ((baseAngle + delta) % TWO_PI + TWO_PI) % TWO_PI
      const wx = cx + Math.cos(a) * ringRadius
      const wz = cz + Math.sin(a) * ringRadius
      if (!isSiteClear(wx, wz, PIER_CLEAR_RADIUS)) continue
      // Keep healthy minimum angular spacing from existing piers
      let tooClose = false
      for (const prev of placedPiers) {
        const diff = Math.abs(Math.atan2(Math.sin(a - prev.angle), Math.cos(a - prev.angle)))
        if (diff < 0.13) { tooClose = true; break }
      }
      if (tooClose) continue
      const wy = heightAt(wx, wz)
      placedPiers.push({ angle: a, localGroundY: wy - cy, x: wx, y: wy, z: wz, radius: PIER_FOOT_RADIUS })
      break
    }
  }

  // 3. Place 3 Zaha Hadid transit stations evenly around ring (aligned gently with approach angles when supplied).
  const baseStationAngle = opts.approachAngles && opts.approachAngles.length > 0 ? opts.approachAngles[0] + 0.35 : 0.42
  const stationAngles = [
    baseStationAngle,
    baseStationAngle + TWO_PI / 3,
    baseStationAngle + (2 * TWO_PI) / 3,
  ]
  const stationSummaries = stationAngles.map(angle => ({
    x: cx + Math.cos(angle) * ringRadius,
    y: cy + deckLocalY,
    z: cz + Math.sin(angle) * ringRadius,
    angle,
  }))

  // 4. Build shared procedural TSL materials (0 bitmaps, 0 samplers, compiled once upfront).
  const uNight = uniform(0).setGroup(renderGroup)
  const uTime = uniform(0).setGroup(renderGroup)
  const solidMat = createMaglevSolidMaterial(uNight, uTime, false)
  const trainMat = createMaglevSolidMaterial(uNight, uTime, true)
  const glassMat = createMaglevGlassMaterial(uNight)

  const group = new THREE.Group()
  group.name = 'MarsMetropolisMaglevLoop'
  group.position.set(cx, cy, cz)

  // 5. Build discrete LOD0..3 meshes (all 4 LODs share the same 3 materials -> zero shader builds in view).
  const trainCount = 8 // 4 CW outer track + 4 CCW inner track
  const carsPerTrain = 3
  const totalCars = trainCount * carsPerTrain

  const solidMeshes: THREE.Mesh[] = []
  const trainMeshes: THREE.InstancedMesh[] = []
  const glassMeshes: (THREE.Mesh | null)[] = []
  const trianglesByLod: [number, number, number, number] = [0, 0, 0, 0]

  for (let lod = 0; lod < 4; lod++) {
    const l = lod as 0 | 1 | 2 | 3
    const solidGeom = buildMaglevSolidGeometry(ringRadius, deckLocalY, placedPiers, stationAngles, l)
    const solidMesh = new THREE.Mesh(solidGeom, solidMat)
    solidMesh.name = `mars-maglev-solid-lod${l}`
    solidMesh.receiveShadow = true
    solidMesh.castShadow = l <= 1
    solidMesh.visible = l === 0
    solidMesh.userData.lodFade = 1
    group.add(solidMesh)
    solidMeshes.push(solidMesh)

    const carGeom = buildMaglevCarGeometry(l)
    const trainInst = new THREE.InstancedMesh(carGeom, trainMat, totalCars)
    trainInst.name = `mars-maglev-trains-lod${l}`
    trainInst.frustumCulled = false
    trainInst.receiveShadow = true
    trainInst.castShadow = l === 0
    trainInst.visible = l === 0
    group.add(trainInst)
    trainMeshes.push(trainInst)

    let glassTris = 0
    if (l <= 2) {
      const glassGeom = buildStationGlazingGeometry(ringRadius, deckLocalY, stationAngles, l as 0 | 1 | 2)
      const glassMesh = new THREE.Mesh(glassGeom, glassMat)
      glassMesh.name = `mars-maglev-glass-lod${l}`
      glassMesh.visible = l === 0
      registerAcrossWater(glassMesh, 'above')
      group.add(glassMesh)
      glassMeshes.push(glassMesh)
      glassTris = (glassGeom.index?.count ?? 0) / 3
    } else {
      glassMeshes.push(null)
    }

    const solidTris = (solidGeom.index?.count ?? 0) / 3
    const carTris = ((carGeom.index?.count ?? 0) / 3) * totalCars
    trianglesByLod[l] = Math.round(solidTris + carTris + glassTris)
  }

  // 6. Attach solid Rapier colliders to grounded Calatrava V-pier footings (road-clear only).
  const colliders: RAPIER.Collider[] = []
  const colliderLocalOffsets: Array<{ lx: number; ly: number; lz: number }> = []
  const physicsWorld = opts.world ?? null
  if (physicsWorld) {
    for (const pier of placedPiers) {
      const colHeight = Math.max(4, deckLocalY - GUIDEWAY_SOFFIT_DEPTH - pier.localGroundY + 2.5)
      const halfH = colHeight * 0.5
      const ly = pier.localGroundY + halfH - 2.0
      const lx = pier.x - cx
      const lz = pier.z - cz
      const desc = RAPIER.ColliderDesc.cylinder(halfH, PIER_FOOT_RADIUS * 0.88)
        .setTranslation(cx + lx, cy + ly, cz + lz)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      colliders.push(physicsWorld.createCollider(desc))
      colliderLocalOffsets.push({ lx, ly, lz })
    }
  }

  // 7. Zero-allocation scratch objects for deterministic gliding train kinematics.
  const scratchMat = new THREE.Matrix4()
  const scratchPos = new THREE.Vector3()
  const scratchQuat = new THREE.Quaternion()
  const scratchScale = new THREE.Vector3(1, 1, 1)
  const scratchEuler = new THREE.Euler(0, 0, 0, 'YXZ')

  const updateTrains = (roomTimeSec: number): void => {
    const safeT = Number.isFinite(roomTimeSec) ? roomTimeSec : 0
    const outerPeriod = 46 // seconds per full loop (CW)
    const innerPeriod = 50 // seconds per full loop (CCW)
    const outerPhase = (((safeT % outerPeriod) + outerPeriod) % outerPeriod) / outerPeriod
    const innerPhase = (((safeT % innerPeriod) + innerPeriod) % innerPeriod) / innerPeriod

    let anyVisible = false
    for (let l = 0; l < 4; l++) if (trainMeshes[l].visible) { anyVisible = true; break }
    if (!anyVisible) return

    let idx = 0
    for (let t = 0; t < trainCount; t++) {
      const outer = t < 4
      const dir = outer ? 1 : -1
      const trackR = ringRadius + (outer ? TRACK_HALF_OFFSET : -TRACK_HALF_OFFSET)
      const baseAngle = ((t % 4) / 4) * TWO_PI + (outer ? 0 : Math.PI / 4)
      const orbitalAngle = baseAngle + dir * (outer ? outerPhase : innerPhase) * TWO_PI
      const carArcStep = 11.9 / trackR

      for (let c = 0; c < carsPerTrain; c++) {
        const theta = orbitalAngle + (c - 1) * carArcStep * dir
        const x = Math.cos(theta) * trackR
        const z = Math.sin(theta) * trackR
        // Tangent heading along ring: dx/dtheta = -sin(theta), dz/dtheta = cos(theta)
        const tangentX = -Math.sin(theta) * dir
        const tangentZ = Math.cos(theta) * dir
        const yaw = Math.atan2(tangentX, tangentZ)

        scratchPos.set(x, deckLocalY + 0.16, z)
        scratchEuler.set(0, yaw, 0)
        scratchQuat.setFromEuler(scratchEuler)
        scratchMat.compose(scratchPos, scratchQuat, scratchScale)

        for (let l = 0; l < 4; l++) {
          if (trainMeshes[l].visible) trainMeshes[l].setMatrixAt(idx, scratchMat)
        }
        idx++
      }
    }
    for (let l = 0; l < 4; l++) {
      if (trainMeshes[l].visible) trainMeshes[l].instanceMatrix.needsUpdate = true
    }
  }

  // Initialize train poses immediately at t = 0 so bounding volumes and first-frame renders are valid.
  updateTrains(0)

  const lodField = new LodField(maglevLodKind, 1)
  let disposed = false
  let wrappedColX = cx
  let wrappedColZ = cz

  const draw = (
    dt: number,
    camPos: { readonly x: number; readonly y: number; readonly z: number },
    night = 0,
    roomTimeSec = 0,
  ): void => {
    if (disposed) return
    const safeDt = Number.isFinite(dt) ? Math.max(0, Math.min(0.25, dt)) : 0
    const safeNight = Number.isFinite(night) ? Math.max(0, Math.min(1, night)) : 0
    const safeT = Number.isFinite(roomTimeSec) ? roomTimeSec : 0

    uNight.value = safeNight
    uTime.value = ((safeT % 3600) + 3600) % 3600

    const wx = wrapSize > 0 ? nearestImage(cx, camPos.x, wrapSize) : cx
    const wz = wrapSize > 0 ? nearestImage(cz, camPos.z, wrapSize) : cz
    group.position.set(wx, cy, wz)

    // Distance from camera to nearest point on the elevated ring edge
    const radialDist = Math.hypot(camPos.x - wx, camPos.z - wz)
    const edgeDist = Math.hypot(Math.abs(radialDist - ringRadius), camPos.y - (cy + deckLocalY))
    const metric = edgeDist * lodViewFactor(fovDeg())

    lodField.begin()
    const level = lodField.step(0, metric, safeDt)
    const mixVal = lodField.mix[0]
    const fromLevel = lodField.from[0]

    for (let l = 0; l < 4; l++) {
      const leaving = l !== level
      const showSolid = !leaving || (mixVal < 1 && fromLevel === l)
      solidMeshes[l].visible = showSolid
      solidMeshes[l].userData.lodFade = lodFadeValue(mixVal, leaving)
      // Instanced trains & station glazing switch cleanly to active level (zero dither artifacts on glass/pods)
      trainMeshes[l].visible = l === level
      const gm = glassMeshes[l]
      if (gm) gm.visible = l === level
    }

    updateTrains(safeT)
  }

  const fixedUpdate = (playerPos?: { readonly x: number; readonly y: number; readonly z: number }): void => {
    if (disposed || !physicsWorld || wrapSize <= 0 || !playerPos || colliders.length === 0) return
    const wx = nearestImage(cx, playerPos.x, wrapSize)
    const wz = nearestImage(cz, playerPos.z, wrapSize)
    if (wx === wrappedColX && wz === wrappedColZ) return
    wrappedColX = wx
    wrappedColZ = wz
    for (let i = 0; i < colliders.length; i++) {
      const off = colliderLocalOffsets[i]
      colliders[i].setTranslation({ x: wx + off.lx, y: cy + off.ly, z: wz + off.lz })
    }
  }

  const dispose = (): void => {
    if (disposed) return
    disposed = true
    group.removeFromParent()
    for (const m of solidMeshes) m.geometry.dispose()
    for (const m of trainMeshes) m.geometry.dispose()
    for (const m of glassMeshes) {
      if (!m) continue
      unregisterAcrossWater(m)
      m.geometry.dispose()
    }
    solidMat.dispose()
    trainMat.dispose()
    glassMat.dispose()
    if (physicsWorld) {
      for (const c of colliders) physicsWorld.removeCollider(c, true)
    }
  }

  return {
    group,
    colliders,
    draw,
    fixedUpdate,
    dispose,
    stats: {
      drawCallsByLod: [3, 3, 3, 2],
      trianglesByLod,
      instanceCounts: { maglevCars: totalCars, piers: placedPiers.length, stations: stationAngles.length },
      colliderCount: colliders.length,
      transparentMeshCount: glassMeshes.filter(Boolean).length,
    },
    placements: {
      ringRadius,
      deckY: cy + deckLocalY,
      minGroundClearance,
      piers: placedPiers.map(({ x, y, z, radius, angle }) => ({ x, y, z, radius, angle })),
      stations: stationSummaries,
      trainCount,
      carCount: totalCars,
    },
  }
}
