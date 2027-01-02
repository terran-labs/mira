/**
 * Illuminated Water-Reclamation Canals, Vaulted Hydroponic Agro-Domes, MIT Redwood Arboretum Domes
 * & Outer Foster + Partners / BIG Sintered-Regolith Neighborhood Clusters (#2086).
 *
 * Brings the lush solarpunk green-belt and 100,000-person outer Martian settlement ring to life:
 *  - Curved sunken turquoise water-reclamation canals (`r ~ 72..105 m`) respecting all road clearances,
 *    with warm Martian sandstone embankments, dark basalt footings, low protective glass vault canopies,
 *    and a pure TSL animated turquoise water-surface shader (analytic ripples, sky & amber city reflection
 *    sheen, zero bitmaps, registered via `registerAcrossWater`).
 *  - 12 varied geodesic & barrel-vaulted hydroponic agro-domes and MIT Redwood Arboretum domes (`r = 10..19 m`)
 *    glowing warmly with tiered emerald crop trays and indoor redwood canopies visible through crisp
 *    white/bronze structural ribs.
 *  - Dense instanced outer sintered-regolith residential neighborhood clusters (48..76 varied 3D-printed
 *    Martian sandstone-terracotta domes stepping out to `r ~ 245 m`) with warm amber portal windows and
 *    dark basalt footings in ONE `InstancedMesh`.
 *
 * 100% procedural TypeScript geometry + TSL shaders (0 bitmaps, 0 binary meshes, 0 extra samplers,
 * shared fog, `applyCurve`, `registerAcrossWater` / `unregisterAcrossWater`, discrete LOD0..3,
 * <= 4 draw calls at steady state).
 */
import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  clamp,
  cos,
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
import type { MarsLivingSystemStats, MarsMetropolisLivingOptions } from './maglevLoop'

export interface CanalArcSummary {
  readonly radius: number
  readonly startAngle: number
  readonly endAngle: number
  readonly halfWidth: number
  readonly waterY: number
}

export interface AgroDomeSummary {
  readonly kind: 'geodesic' | 'barrel' | 'arboretum'
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  readonly height: number
}

export interface SinteredPodSummary {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  readonly height: number
}

export interface CanalsAndAgroPlacements {
  readonly canalArcs: readonly CanalArcSummary[]
  readonly agroDomes: readonly AgroDomeSummary[]
  readonly sinteredPods: readonly SinteredPodSummary[]
}

export interface CanalsAndAgroDomesHandle {
  readonly group: THREE.Group
  readonly colliders: readonly RAPIER.Collider[]
  readonly stats: MarsLivingSystemStats
  readonly placements: CanalsAndAgroPlacements
  draw(dt: number, camPos: { readonly x: number; readonly y: number; readonly z: number }, night?: number, roomTimeSec?: number): void
  fixedUpdate(playerPos?: { readonly x: number; readonly y: number; readonly z: number }): void
  dispose(): void
}

type RGB = readonly [number, number, number]
/** `[roughness, metalness, dayEmissive, nightEmissive]` */
type MatProps = readonly [number, number, number, number]

const CANALS_LOD_REACHES = [125, 285, 600] as const
const canalsLodKind = registerLodKind({
  id: 'mars.metropolis.canals',
  levels: ['hero', 'near', 'mid', 'horizon'],
  reaches: () => CANALS_LOD_REACHES,
  transition: 'dither',
  shadow: 'none',
})

const TWO_PI = Math.PI * 2

// Palette: Martian sandstone, basalt, alabaster/bronze greenhouse ribs, lush emerald foliage & warm amber hearths.
const COL_SANDSTONE: RGB = [0.78, 0.55, 0.39]
const COL_SANDSTONE_DARK: RGB = [0.60, 0.40, 0.28]
const COL_BASALT: RGB = [0.23, 0.17, 0.15]
const COL_ALABASTER: RGB = [0.91, 0.87, 0.80]
const COL_BRONZE: RGB = [0.66, 0.46, 0.31]
const COL_EMERALD: RGB = [0.21, 0.58, 0.31]
const COL_SAGE: RGB = [0.34, 0.69, 0.36]
const COL_PINE: RGB = [0.13, 0.39, 0.24]
const COL_BARK: RGB = [0.41, 0.25, 0.17]
const COL_CANAL_BED: RGB = [0.10, 0.34, 0.38]
const COL_AMBER_GLOW: RGB = [1.0, 0.74, 0.34]
const COL_GROW_GLOW: RGB = [1.0, 0.88, 0.58]
const COL_REGOLITH: RGB = [0.82, 0.56, 0.41]
const COL_REGOLITH_RIB: RGB = [0.70, 0.46, 0.33]

const MAT_SANDSTONE: MatProps = [0.82, 0.04, 0.0, 0.0]
const MAT_BASALT: MatProps = [0.86, 0.05, 0.0, 0.0]
const MAT_ALABASTER: MatProps = [0.44, 0.10, 0.0, 0.0]
const MAT_BRONZE: MatProps = [0.36, 0.68, 0.0, 0.0]
const MAT_FOLIAGE: MatProps = [0.76, 0.02, 0.04, 0.16]
const MAT_BARK: MatProps = [0.88, 0.02, 0.0, 0.0]
const MAT_CANAL_BED: MatProps = [0.72, 0.05, 0.05, 0.12]
const MAT_AMBER_PORTAL: MatProps = [0.22, 0.08, 0.18, 2.05]
const MAT_GROW_LIGHT: MatProps = [0.26, 0.06, 0.32, 1.55]
const MAT_REGOLITH: MatProps = [0.84, 0.04, 0.0, 0.0]

/** Deterministic Mulberry32 PRNG. */
function makeRng(seed: number): () => number {
  let s = (seed | 0) ^ 0x9e3779b9
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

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
      const k = base + i * 2
      this.idx.push(k, k + 1, k + 3, k, k + 3, k + 2)
    }
    if (capTop && r1 > 0.001) {
      const ctr = this.pushVertex(cx, y1, cz, 0, 1, 0, color, m)
      const ringBase = this.pos.length / 3
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * TWO_PI
        this.pushVertex(cx + Math.cos(a) * r1, y1, cz + Math.sin(a) * r1, 0, 1, 0, color, m)
      }
      for (let i = 0; i < segs; i++) {
        this.idx.push(ctr, ringBase + i + 1, ringBase + i)
      }
    }
  }

  addTaperedStrut(
    ax: number, ay: number, az: number, rA: number,
    bx: number, by: number, bz: number, rB: number,
    segs: number, color: RGB, m: MatProps,
  ): void {
    const dx = bx - ax, dy = by - ay, dz = bz - az
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-4) return
    const tx = dx / len, ty = dy / len, tz = dz / len
    const upX = Math.abs(ty) < 0.9 ? 0 : 1
    const upY = Math.abs(ty) < 0.9 ? 1 : 0
    let rx = -tz * upY
    let ry = tz * upX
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

  /** Smooth layered organic evergreen tree crown (no coarse flat cones). */
  addIndoorRedwood(
    x: number, y: number, z: number,
    height: number, crownRadius: number,
    lod: 0 | 1 | 2 | 3,
  ): void {
    const trunkSegs = lod <= 1 ? 8 : 6
    this.addCylinder(x, y, z, crownRadius * 0.17, crownRadius * 0.05, height * 0.84, trunkSegs, COL_BARK, MAT_BARK, false)

    const tiers = lod === 0 ? 4 : lod === 1 ? 3 : 2
    const segs = lod === 0 ? 12 : lod === 1 ? 9 : 7
    const cols: readonly RGB[] = [COL_PINE, COL_EMERALD, COL_SAGE, COL_EMERALD]

    for (let t = 0; t < tiers; t++) {
      const frac = t / Math.max(1, tiers - 1)
      const baseY = y + height * (0.28 + frac * 0.46)
      const tierH = height * (0.34 - frac * 0.10)
      const rMax = crownRadius * (1.0 - frac * 0.48)
      const col = cols[t % cols.length]
      // Smooth bell-shaped dome tier (3 rings of shared smooth normals)
      const rings = lod <= 1 ? 4 : 3
      const base = this.pos.length / 3
      for (let ir = 0; ir <= rings; ir++) {
        const v = ir / rings
        const r = rMax * Math.sin(Math.pow(1 - v, 0.72) * Math.PI * 0.52)
        const py = baseY + tierH * Math.pow(v, 0.85)
        const ny = 0.35 + v * 0.65
        for (let is = 0; is <= segs; is++) {
          const a = (is / segs) * TWO_PI
          const ca = Math.cos(a), sa = Math.sin(a)
          this.pushVertex(x + ca * r, py, z + sa * r, ca, ny, sa, col, MAT_FOLIAGE)
        }
      }
      const stride = segs + 1
      for (let ir = 0; ir < rings; ir++) {
        for (let is = 0; is < segs; is++) {
          const k0 = base + ir * stride + is
          const k1 = k0 + stride
          this.idx.push(k0, k1, k1 + 1, k0, k1 + 1, k0 + 1)
        }
      }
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

interface InternalCanalArc {
  readonly radius: number
  readonly startAngle: number
  readonly endAngle: number
  readonly halfWidth: number
  readonly localWaterY: number
  readonly worldWaterY: number
  readonly localGroundY: number
}

interface InternalAgroDome {
  readonly kind: 'geodesic' | 'barrel' | 'arboretum'
  readonly lx: number
  readonly ly: number
  readonly lz: number
  readonly wx: number
  readonly wy: number
  readonly wz: number
  readonly radius: number
  readonly height: number
  readonly yaw: number
  readonly seed: number
}

/** Add a geodesic dome rib cage (solid) + translucent dome panes (glass). */
function emitGeodesicDome(
  solid: GeomBuilder,
  glass: GeomBuilder | null,
  dome: InternalAgroDome,
  lod: 0 | 1 | 2 | 3,
): void {
  const { lx, ly, lz, radius, height } = dome
  const plinthSegs = lod === 0 ? 24 : lod === 1 ? 16 : 12

  // Grounded basalt & warm sandstone plinth (buried -3.2 m into slope)
  solid.addCylinder(lx, ly - 3.2, lz, radius + 1.4, radius + 0.5, 4.1, plinthSegs, COL_BASALT, MAT_BASALT, true)
  solid.addCylinder(lx, ly + 0.9, lz, radius + 0.45, radius + 0.15, 0.55, plinthSegs, COL_SANDSTONE, MAT_SANDSTONE, true)
  if (lod <= 1) {
    solid.addCylinder(lx, ly + 1.45, lz, radius + 0.18, radius + 0.08, 0.24, plinthSegs, COL_ALABASTER, MAT_ALABASTER, true)
  }

  // Interior lush hydroponic crop trays OR MIT Redwood Arboretum grove!
  const floorY = ly + 1.55
  if (dome.kind === 'arboretum') {
    // Ground emerald moss bed
    solid.addCylinder(lx, floorY - 0.1, lz, radius * 0.92, radius * 0.92, 0.25, plinthSegs, COL_PINE, MAT_FOLIAGE, true)
    // Sculptural indoor Martian redwood grove rising inside the dome
    const treeCount = lod <= 1 ? 6 : 3
    solid.addIndoorRedwood(lx, floorY + 0.12, lz, height * 0.78, radius * 0.30, lod)
    for (let t = 1; t < treeCount; t++) {
      const a = dome.yaw + ((t - 1) / (treeCount - 1)) * TWO_PI
      const dist = radius * 0.44
      const th = height * (0.46 + 0.14 * ((t * 7) % 3) * 0.5)
      solid.addIndoorRedwood(lx + Math.cos(a) * dist, floorY + 0.12, lz + Math.sin(a) * dist, th, radius * 0.22, lod)
    }
    if (lod <= 1) {
      // Warm ground pathway ring luminaire
      solid.addCylinder(lx, floorY + 0.16, lz, radius * 0.74, radius * 0.70, 0.12, plinthSegs, COL_GROW_GLOW, MAT_GROW_LIGHT, false)
    }
  } else {
    // Stepped concentric tiered emerald hydroponic crop trays with warm grow-light rings
    const tiers = lod === 0 ? 4 : lod === 1 ? 3 : 2
    for (let t = 0; t < tiers; t++) {
      const frac = t / tiers
      const trayR = radius * (0.84 - frac * 0.52)
      const trayY = floorY + t * (height * 0.16)
      solid.addCylinder(lx, trayY, lz, trayR + 0.18, trayR + 0.08, 0.42, plinthSegs, COL_ALABASTER, MAT_ALABASTER, false)
      const vegCol = t % 2 === 0 ? COL_EMERALD : COL_SAGE
      solid.addCylinder(lx, trayY + 0.42, lz, trayR, trayR * 0.96, 0.48, plinthSegs, vegCol, MAT_FOLIAGE, true)
      if (lod <= 1) {
        solid.addCylinder(lx, trayY - 0.12, lz, trayR + 0.06, trayR + 0.06, 0.14, plinthSegs, COL_GROW_GLOW, MAT_GROW_LIGHT, false)
      }
    }
  }

  // Geodesic rib cage + inset translucent panes
  const detail = lod === 0 ? 2 : lod === 1 ? 2 : 1
  const sphere = new THREE.IcosahedronGeometry(1, detail)
  try {
    const pos = sphere.getAttribute('position')
    const baseY = ly + 1.5
    const ribFrac = lod === 0 ? 0.075 : lod === 1 ? 0.085 : 0.10
    const glassCol: RGB = [0.72, 0.93, 0.96]
    const glassMat: MatProps = [0.14, 0.04, 0.14, 0.82]

    const edgePts: Array<[number, number, number]> = []
    for (let i = 0; i < pos.count; i += 3) {
      const tri: Array<[number, number, number]> = [
        [pos.getX(i), pos.getY(i), pos.getZ(i)],
        [pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1)],
        [pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2)],
      ]
      edgePts.length = 0
      const pushUnique = (x: number, y: number, z: number) => {
        for (const q of edgePts) {
          if (Math.hypot(x - q[0], y - q[1], z - q[2]) < 1e-4) return
        }
        edgePts.push([x, y, z])
      }
      for (let j = 0; j < 3; j++) {
        const a = tri[j], b = tri[(j + 1) % 3]
        if (a[1] >= 0) pushUnique(a[0], a[1], a[2])
        if (a[1] * b[1] < 0) {
          const t = a[1] / (a[1] - b[1])
          pushUnique(a[0] + (b[0] - a[0]) * t, 0, a[2] + (b[2] - a[2]) * t)
        }
      }
      if (edgePts.length < 3) continue
      let cx = 0, cy = 0, cz = 0
      for (const p of edgePts) {
        p[0] = lx + p[0] * radius
        p[1] = baseY + p[1] * height
        p[2] = lz + p[2] * radius
        cx += p[0]; cy += p[1]; cz += p[2]
      }
      cx /= edgePts.length; cy /= edgePts.length; cz /= edgePts.length

      // Rib flange along each geodesic pane edge
      const inner = edgePts.map(p => [
        p[0] + (cx - p[0]) * ribFrac,
        p[1] + (cy - p[1]) * ribFrac,
        p[2] + (cz - p[2]) * ribFrac,
      ] as [number, number, number])

      const ribCol = dome.kind === 'arboretum' ? COL_BRONZE : COL_ALABASTER
      const ribMat = dome.kind === 'arboretum' ? MAT_BRONZE : MAT_ALABASTER
      for (let j = 0; j < edgePts.length; j++) {
        const k = (j + 1) % edgePts.length
        solid.addQuad(
          edgePts[j][0], edgePts[j][1], edgePts[j][2],
          edgePts[k][0], edgePts[k][1], edgePts[k][2],
          inner[k][0], inner[k][1], inner[k][2],
          inner[j][0], inner[j][1], inner[j][2],
          ribCol, ribMat,
        )
      }

      // Inset translucent crystal glass pane
      if (glass) {
        const p0 = inner[0]
        for (let j = 1; j < inner.length - 1; j++) {
          const p1 = inner[j], p2 = inner[j + 1]
          const nx = (p0[0] + p1[0] + p2[0]) / 3 - lx
          const ny = (p0[1] + p1[1] + p2[1]) / 3 - baseY
          const nz = (p0[2] + p1[2] + p2[2]) / 3 - lz
          const i0 = glass.pushVertex(p0[0], p0[1], p0[2], nx, ny, nz, glassCol, glassMat)
          const i1 = glass.pushVertex(p1[0], p1[1], p1[2], nx, ny, nz, glassCol, glassMat)
          const i2 = glass.pushVertex(p2[0], p2[1], p2[2], nx, ny, nz, glassCol, glassMat)
          glass.idx.push(i0, i1, i2)
        }
      }
    }
  } finally {
    sphere.dispose()
  }
}

/** Add an elongated vaulted barrel-arch hydroponic greenhouse (matching `masterplan_100k.jpg`). */
function emitBarrelGreenhouse(
  solid: GeomBuilder,
  glass: GeomBuilder | null,
  dome: InternalAgroDome,
  lod: 0 | 1 | 2 | 3,
): void {
  const { lx, ly, lz, radius, height, yaw } = dome
  const halfLen = radius * 1.18
  const halfW = radius * 0.62
  const ca = Math.cos(yaw), sa = Math.sin(yaw)
  const toLocal = (u: number, y: number, v: number): [number, number, number] => [
    lx + ca * u - sa * v,
    ly + y,
    lz + sa * u + ca * v,
  ]

  // Grounded basalt + sandstone plinth box
  const addLocalBox = (u0: number, u1: number, y0: number, y1: number, v0: number, v1: number, col: RGB, mat: MatProps) => {
    const p000 = toLocal(u0, y0, v0), p100 = toLocal(u1, y0, v0), p101 = toLocal(u1, y0, v1), p001 = toLocal(u0, y0, v1)
    const p010 = toLocal(u0, y1, v0), p110 = toLocal(u1, y1, v0), p111 = toLocal(u1, y1, v1), p011 = toLocal(u0, y1, v1)
    solid.addQuad(p010[0], p010[1], p010[2], p011[0], p011[1], p011[2], p111[0], p111[1], p111[2], p110[0], p110[1], p110[2], col, mat)
    solid.addQuad(p100[0], p100[1], p100[2], p000[0], p000[1], p000[2], p010[0], p010[1], p010[2], p110[0], p110[1], p110[2], col, mat)
    solid.addQuad(p001[0], p001[1], p001[2], p101[0], p101[1], p101[2], p111[0], p111[1], p111[2], p011[0], p011[1], p011[2], col, mat)
    solid.addQuad(p000[0], p000[1], p000[2], p001[0], p001[1], p001[2], p011[0], p011[1], p011[2], p010[0], p010[1], p010[2], col, mat)
    solid.addQuad(p101[0], p101[1], p101[2], p100[0], p100[1], p100[2], p110[0], p110[1], p110[2], p111[0], p111[1], p111[2], col, mat)
  }

  addLocalBox(-halfLen - 0.6, halfLen + 0.6, -3.2, 1.1, -halfW - 0.6, halfW + 0.6, COL_BASALT, MAT_BASALT)
  addLocalBox(-halfLen - 0.2, halfLen + 0.2, 1.1, 1.55, -halfW - 0.2, halfW + 0.2, COL_SANDSTONE, MAT_SANDSTONE)

  // Parallel longitudinal tiered emerald hydroponic racks inside
  const rackCount = lod <= 1 ? 3 : 2
  for (let r = 0; r < rackCount; r++) {
    const vCenter = -halfW * 0.62 + (halfW * 1.24 * r) / (rackCount - 1)
    const rackH = r === 1 && rackCount === 3 ? height * 0.44 : height * 0.28
    addLocalBox(-halfLen * 0.86, halfLen * 0.86, 1.55, 1.55 + rackH * 0.5, vCenter - 1.1, vCenter + 1.1, COL_ALABASTER, MAT_ALABASTER)
    addLocalBox(-halfLen * 0.84, halfLen * 0.84, 1.55 + rackH * 0.5, 1.55 + rackH, vCenter - 1.0, vCenter + 1.0, r % 2 === 0 ? COL_EMERALD : COL_SAGE, MAT_FOLIAGE)
    if (lod <= 1) {
      addLocalBox(-halfLen * 0.82, halfLen * 0.82, 1.55 + rackH + 0.08, 1.55 + rackH + 0.26, vCenter - 0.35, vCenter + 0.35, COL_GROW_GLOW, MAT_GROW_LIGHT)
    }
  }

  // Parabolic arched structural ribs along length
  const ribCount = lod === 0 ? 9 : lod === 1 ? 6 : lod === 2 ? 4 : 3
  const archSegs = lod === 0 ? 12 : lod === 1 ? 8 : 6
  const baseY = 1.52
  for (let ir = 0; ir < ribCount; ir++) {
    const u = -halfLen + (2 * halfLen * ir) / (ribCount - 1)
    for (let j = 0; j < archSegs; j++) {
      const a0 = -Math.PI * 0.5 + (Math.PI * j) / archSegs
      const a1 = -Math.PI * 0.5 + (Math.PI * (j + 1)) / archSegs
      const p0 = toLocal(u, baseY + Math.cos(a0) * height, Math.sin(a0) * halfW)
      const p1 = toLocal(u, baseY + Math.cos(a1) * height, Math.sin(a1) * halfW)
      solid.addTaperedStrut(p0[0], p0[1], p0[2], 0.22, p1[0], p1[1], p1[2], 0.22, 6, ir % 2 === 0 ? COL_ALABASTER : COL_BRONZE, ir % 2 === 0 ? MAT_ALABASTER : MAT_BRONZE)
    }
  }

  // Translucent barrel vault glass shell
  if (glass) {
    const glassCol: RGB = [0.72, 0.93, 0.96]
    const glassMat: MatProps = [0.14, 0.04, 0.14, 0.82]
    const uSegs = Math.max(2, ribCount - 1)
    const base = glass.pos.length / 3
    for (let iu = 0; iu <= uSegs; iu++) {
      const u = -halfLen + (2 * halfLen * iu) / uSegs
      for (let iv = 0; iv <= archSegs; iv++) {
        const a = -Math.PI * 0.5 + (Math.PI * iv) / archSegs
        const p = toLocal(u, baseY + Math.cos(a) * (height - 0.1), Math.sin(a) * (halfW - 0.1))
        const n = toLocal(0, Math.cos(a), Math.sin(a))
        glass.pushVertex(p[0], p[1], p[2], n[0] - lx, n[1] - ly, n[2] - lz, glassCol, glassMat)
      }
    }
    const stride = archSegs + 1
    for (let iu = 0; iu < uSegs; iu++) {
      for (let iv = 0; iv < archSegs; iv++) {
        const k0 = base + iu * stride + iv
        const k1 = k0 + stride
        glass.idx.push(k0, k1, k1 + 1, k0, k1 + 1, k0 + 1)
      }
    }
  }
}

/** Build opaque canal sandstone embankments, protective vault ribs, and all 12 agro-domes at one LOD. */
function buildCanalsAndAgroSolidGeometry(
  canalArcs: readonly InternalCanalArc[],
  agroDomes: readonly InternalAgroDome[],
  lod: 0 | 1 | 2 | 3,
): THREE.BufferGeometry {
  const b = new GeomBuilder()

  // 1. Curved sunken water-reclamation canal embankments, beds & low protective canopy ribs
  for (const arc of canalArcs) {
    const span = arc.endAngle - arc.startAngle
    const segs = Math.max(4, Math.round((span * arc.radius) / (lod === 0 ? 3.5 : lod === 1 ? 5.5 : lod === 2 ? 9 : 14)))
    const rIn = arc.radius - arc.halfWidth
    const rOut = arc.radius + arc.halfWidth
    const bankW = 2.4
    const yBed = arc.localWaterY - 1.15
    const yLip = arc.localWaterY + 0.42
    const yFoot = arc.localGroundY - 2.6

    for (let i = 0; i < segs; i++) {
      const a0 = arc.startAngle + (span * i) / segs
      const a1 = arc.startAngle + (span * (i + 1)) / segs
      const c0 = Math.cos(a0), s0 = Math.sin(a0)
      const c1 = Math.cos(a1), s1 = Math.sin(a1)

      // Sunken turquoise-mineral canal bed (+Y upward)
      b.addQuad(
        c0 * rIn, yBed, s0 * rIn,
        c1 * rIn, yBed, s1 * rIn,
        c1 * rOut, yBed, s1 * rOut,
        c0 * rOut, yBed, s0 * rOut,
        COL_CANAL_BED, MAT_CANAL_BED,
      )

      // Inner & outer sandstone embankments + basalt footings + promenade coping
      for (const side of [-1, 1]) {
        const rEdge = side < 0 ? rIn : rOut
        const rBack = side < 0 ? rIn - bankW : rOut + bankW
        const rLo = Math.min(rEdge, rBack)
        const rHi = Math.max(rEdge, rBack)
        // Promenade deck top (+Y upward)
        b.addQuad(
          c0 * rLo, yLip, s0 * rLo,
          c1 * rLo, yLip, s1 * rLo,
          c1 * rHi, yLip, s1 * rHi,
          c0 * rHi, yLip, s0 * rHi,
          COL_SANDSTONE, MAT_SANDSTONE,
        )
        // Inner canal wall facing water + outer grounded basalt footing skirt
        if (side > 0) {
          // Outer bank: inner wall faces -r (toward water), outer skirt faces +r (outward)
          b.addQuad(
            c0 * rEdge, yBed, s0 * rEdge,
            c1 * rEdge, yBed, s1 * rEdge,
            c1 * rEdge, yLip, s1 * rEdge,
            c0 * rEdge, yLip, s0 * rEdge,
            COL_SANDSTONE_DARK, MAT_SANDSTONE,
          )
          b.addQuad(
            c0 * rBack, yFoot, s0 * rBack,
            c0 * rBack, yLip, s0 * rBack,
            c1 * rBack, yLip, s1 * rBack,
            c1 * rBack, yFoot, s1 * rBack,
            COL_BASALT, MAT_BASALT,
          )
        } else {
          // Inner bank: inner wall faces +r (toward water), outer skirt faces -r (outward)
          b.addQuad(
            c0 * rEdge, yBed, s0 * rEdge,
            c0 * rEdge, yLip, s0 * rEdge,
            c1 * rEdge, yLip, s1 * rEdge,
            c1 * rEdge, yBed, s1 * rEdge,
            COL_SANDSTONE_DARK, MAT_SANDSTONE,
          )
          b.addQuad(
            c0 * rBack, yFoot, s0 * rBack,
            c1 * rBack, yFoot, s1 * rBack,
            c1 * rBack, yLip, s1 * rBack,
            c0 * rBack, yLip, s0 * rBack,
            COL_BASALT, MAT_BASALT,
          )
        }
        // Subtle warm promenade ribbon light strip along canal lip (LOD0/1, +Y upward)
        if (lod <= 1) {
          const rStripA = side < 0 ? rEdge - 0.35 : rEdge + 0.12
          const rStripB = side < 0 ? rEdge - 0.12 : rEdge + 0.35
          b.addQuad(
            c0 * rStripA, yLip + 0.04, s0 * rStripA,
            c1 * rStripA, yLip + 0.04, s1 * rStripA,
            c1 * rStripB, yLip + 0.04, s1 * rStripB,
            c0 * rStripB, yLip + 0.04, s0 * rStripB,
            COL_AMBER_GLOW, MAT_AMBER_PORTAL,
          )
        }
      }
    }

    // Sandstone bulkhead end-walls cleanly closing each road-clear canal segment
    for (const endA of [arc.startAngle, arc.endAngle]) {
      const ca = Math.cos(endA), sa = Math.sin(endA)
      const sign = endA === arc.startAngle ? -1 : 1
      const tx = -sa * sign * 0.9, tz = ca * sign * 0.9
      b.addQuad(
        ca * (rIn - bankW), yLip, sa * (rIn - bankW),
        ca * (rOut + bankW), yLip, sa * (rOut + bankW),
        ca * (rOut + bankW) + tx, yLip, sa * (rOut + bankW) + tz,
        ca * (rIn - bankW) + tx, yLip, sa * (rIn - bankW) + tz,
        COL_ALABASTER, MAT_ALABASTER,
      )
    }

    // Low protective arched canopy ribs over canal (LOD0/1/2)
    if (lod <= 2) {
      const ribSpacing = lod === 0 ? 11 : lod === 1 ? 16 : 24
      const ribCount = Math.max(2, Math.floor((span * arc.radius) / ribSpacing))
      const archSegs = lod === 0 ? 10 : 6
      const canopyH = arc.halfWidth * 0.56
      for (let ir = 0; ir <= ribCount; ir++) {
        const a = arc.startAngle + (span * ir) / ribCount
        const ca = Math.cos(a), sa = Math.sin(a)
        for (let j = 0; j < archSegs; j++) {
          const t0 = -Math.PI * 0.5 + (Math.PI * j) / archSegs
          const t1 = -Math.PI * 0.5 + (Math.PI * (j + 1)) / archSegs
          const r0 = arc.radius + Math.sin(t0) * (arc.halfWidth + 0.55)
          const r1 = arc.radius + Math.sin(t1) * (arc.halfWidth + 0.55)
          const y0 = yLip + Math.cos(t0) * canopyH
          const y1 = yLip + Math.cos(t1) * canopyH
          b.addTaperedStrut(ca * r0, y0, sa * r0, 0.16, ca * r1, y1, sa * r1, 0.16, 6, COL_ALABASTER, MAT_ALABASTER)
        }
      }
    }
  }

  // 2. All 12 varied hydroponic agro-domes & MIT redwood arboretum domes
  for (const dome of agroDomes) {
    if (dome.kind === 'barrel') emitBarrelGreenhouse(b, null, dome, lod)
    else emitGeodesicDome(b, null, dome, lod)
  }

  return b.build()
}

/** Build merged translucent glass canopies for all agro-domes + low protective canal canopies. */
function buildAgroAndCanalGlassGeometry(
  canalArcs: readonly InternalCanalArc[],
  agroDomes: readonly InternalAgroDome[],
  lod: 0 | 1 | 2,
): THREE.BufferGeometry {
  const dummySolid = new GeomBuilder()
  const glass = new GeomBuilder()
  const glassCol: RGB = [0.72, 0.93, 0.96]
  const glassMat: MatProps = [0.14, 0.04, 0.12, 0.72]

  // Protective translucent curved glass vaults over canals
  const archSegs = lod === 0 ? 8 : lod === 1 ? 6 : 4
  for (const arc of canalArcs) {
    const span = arc.endAngle - arc.startAngle
    const uSegs = Math.max(3, Math.round((span * arc.radius) / (lod === 0 ? 5.5 : lod === 1 ? 9 : 15)))
    const yLip = arc.localWaterY + 0.42
    const canopyH = arc.halfWidth * 0.54
    const base = glass.pos.length / 3
    for (let iu = 0; iu <= uSegs; iu++) {
      const a = arc.startAngle + (span * iu) / uSegs
      const ca = Math.cos(a), sa = Math.sin(a)
      for (let iv = 0; iv <= archSegs; iv++) {
        const t = -Math.PI * 0.46 + (Math.PI * 0.92 * iv) / archSegs
        const r = arc.radius + Math.sin(t) * (arc.halfWidth + 0.42)
        const y = yLip + Math.cos(t) * canopyH
        glass.pushVertex(ca * r, y, sa * r, ca * Math.sin(t), Math.cos(t), sa * Math.sin(t), glassCol, glassMat)
      }
    }
    const stride = archSegs + 1
    for (let iu = 0; iu < uSegs; iu++) {
      for (let iv = 0; iv < archSegs; iv++) {
        const k0 = base + iu * stride + iv
        const k1 = k0 + stride
        glass.idx.push(k0, k1, k1 + 1, k0, k1 + 1, k0 + 1)
      }
    }
  }

  // Agro-dome geodesic & barrel glazing panes
  for (const dome of agroDomes) {
    if (dome.kind === 'barrel') emitBarrelGreenhouse(dummySolid, glass, dome, lod)
    else emitGeodesicDome(dummySolid, glass, dome, lod)
  }

  return glass.build()
}

/** Build curved animated turquoise water-surface ribbon across all road-clear canal arcs. */
function buildCanalWaterGeometry(canalArcs: readonly InternalCanalArc[], lod: 0 | 1 | 2 | 3): THREE.BufferGeometry {
  const pos: number[] = []
  const norm: number[] = []
  const waterInfo: number[] = [] // vec3(radialCenterMask [0 edge..1 center], arcDist, arcIndex)
  const idx: number[] = []

  const crossSegs = lod === 0 ? 6 : lod === 1 ? 4 : 2
  for (let aIdx = 0; aIdx < canalArcs.length; aIdx++) {
    const arc = canalArcs[aIdx]
    const span = arc.endAngle - arc.startAngle
    const uSegs = Math.max(4, Math.round((span * arc.radius) / (lod === 0 ? 3.0 : lod === 1 ? 5.0 : lod === 2 ? 9.0 : 16.0)))
    const base = pos.length / 3
    for (let iu = 0; iu <= uSegs; iu++) {
      const f = iu / uSegs
      const a = arc.startAngle + span * f
      const ca = Math.cos(a), sa = Math.sin(a)
      const arcDist = f * span * arc.radius
      for (let iv = 0; iv <= crossSegs; iv++) {
        const v = -1 + (2 * iv) / crossSegs
        const r = arc.radius + v * (arc.halfWidth - 0.06)
        const depthMask = 1 - v * v // 0 at embankment walls, 1 at channel centerline
        pos.push(ca * r, arc.localWaterY, sa * r)
        norm.push(0, 1, 0)
        waterInfo.push(depthMask, arcDist, aIdx)
      }
    }
    const stride = crossSegs + 1
    for (let iu = 0; iu < uSegs; iu++) {
      for (let iv = 0; iv < crossSegs; iv++) {
        const k0 = base + iu * stride + iv
        const k1 = k0 + stride
        idx.push(k0, k1, k1 + 1, k0, k1 + 1, k0 + 1)
      }
    }
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3))
  g.setAttribute('aWaterInfo', new THREE.Float32BufferAttribute(waterInfo, 3))
  g.setIndex(idx)
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/**
 * Build one unit Foster + Partners / BIG 3D-printed sintered-regolith residential dome (`r = 1`, `h = 1`)
 * with dark basalt grounded skirt, layered horizontal 3D-printed contour ribs, glowing warm amber portal
 * windows, and crown oculus skylight. Instanced 48..76 times in ONE `InstancedMesh`!
 */
function buildSinteredPodGeometry(lod: 0 | 1 | 2 | 3): THREE.BufferGeometry {
  const b = new GeomBuilder()
  const segs = lod === 0 ? 18 : lod === 1 ? 14 : lod === 2 ? 10 : 7
  const rings = lod === 0 ? 8 : lod === 1 ? 6 : lod === 2 ? 4 : 3

  // Grounded dark basalt skirt extending deep (-0.42 unit) so zero floating footings on Martian slopes
  b.addCylinder(0, -0.42, 0, 1.08, 1.01, 0.50, segs, COL_BASALT, MAT_BASALT, false)

  // Parabolic 3D-printed sintered-regolith dome with subtle sculpted horizontal printing flutes
  const base = b.pos.length / 3
  for (let ir = 0; ir <= rings; ir++) {
    const v = ir / rings
    const theta = v * Math.PI * 0.48
    const printFlute = lod <= 1 ? Math.sin(v * Math.PI * 10) * 0.018 : 0
    const r = Math.cos(theta) * (1.0 + printFlute)
    const y = 0.08 + Math.sin(theta) * 0.90
    const ny = Math.sin(theta)
    const nr = Math.cos(theta)
    for (let is = 0; is <= segs; is++) {
      const a = (is / segs) * TWO_PI
      const ca = Math.cos(a), sa = Math.sin(a)
      // Recessed glowing warm-amber portal window band around lower-mid azimuths
      const isPortal = lod <= 2 && ir >= 1 && ir <= 2 && (Math.abs(a - Math.PI * 0.5) < 0.48 || Math.abs(a - Math.PI * 1.5) < 0.42 || Math.abs(a) < 0.34)
      const isCrown = ir === rings
      const col = isPortal || isCrown ? COL_AMBER_GLOW : (ir % 2 === 0 ? COL_REGOLITH : COL_REGOLITH_RIB)
      const mat = isPortal || isCrown ? MAT_AMBER_PORTAL : MAT_REGOLITH
      b.pushVertex(ca * r, y, sa * r, ca * nr, ny, sa * nr, col, mat)
    }
  }
  const stride = segs + 1
  for (let ir = 0; ir < rings; ir++) {
    for (let is = 0; is < segs; is++) {
      const k0 = base + ir * stride + is
      const k1 = k0 + stride
      b.idx.push(k0, k1, k1 + 1, k0, k1 + 1, k0 + 1)
    }
  }

  // Crown skylight collar ring + warm glowing oculus
  b.addCylinder(0, 0.94, 0, 0.24, 0.18, 0.09, Math.max(6, Math.floor(segs * 0.6)), COL_AMBER_GLOW, MAT_AMBER_PORTAL, true)

  // Sculpted front airlock vestibule hood (LOD0/1)
  if (lod <= 1) {
    const vSegs = 6
    b.addTaperedStrut(0, 0.26, 0.84, 0.28, 0, 0.24, 1.18, 0.22, vSegs, COL_SANDSTONE_DARK, MAT_SANDSTONE)
    b.addCylinder(0, 0.12, 1.14, 0.16, 0.15, 0.28, 6, COL_AMBER_GLOW, MAT_AMBER_PORTAL, true)
  }

  return b.build()
}

/** Shared procedural TSL material for opaque canal embankments, agro-domes, and instanced sintered pods. */
function createCanalsSolidMaterial(
  uNight: UniformFloat,
  instanced: boolean,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
    vertexColors: false,
  })
  mat.name = instanced ? 'mars-sintered-pods' : 'mars-canals-agro-solid'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'

  const baseCol = attribute('color', 'vec3')
  const aMat = attribute('aMat', 'vec4')

  // Subtle horizontal 3D-printed sintered regolith strata / sandstone grain (pure TSL, 0 textures)
  const strata = sin(positionLocal.y.mul(instanced ? 24.0 : 5.5)).mul(0.035)
  const grain = mx_noise_float(positionLocal.mul(instanced ? 2.4 : 0.32)).mul(0.07)
  const albedo = clamp(baseCol.mul(grain.add(strata).add(1.0)), vec3(0.0), vec3(1.0))

  // Note: Three automatically multiplies `instanceColor` once for InstancedMesh; never read it manually here.
  mat.colorNode = skipInNormalsPrePass(albedo, vec3(0.5))
  mat.roughnessNode = skipInNormalsPrePass(clamp(aMat.x.add(grain.mul(0.4)), 0.18, 0.96), float(0.5))
  mat.metalnessNode = skipInNormalsPrePass(clamp(aMat.y, 0.0, 0.90), float(0.0))

  const glow = mix(aMat.z, aMat.w, clamp(uNight, 0.0, 1.0))
  mat.emissiveNode = skipInNormalsPrePass(baseCol.mul(glow), vec3(0.0))

  if (!instanced) {
    const lodFade = uniform(1).onObjectUpdate(({ object }) => (object?.userData?.lodFade as number | undefined) ?? 1)
    mat.maskNode = lodDitherKeep(lodFade)
  }

  applySpaceBaseNightFloor(mat, albedo)
  applyCurve(mat, instanced ? 'instance' : undefined)
  return mat
}

/** Shared procedural TSL glass material for agro-domes & protective canal canopies. */
function createAgroGlassMaterial(
  uNight: UniformFloat,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexColors: false,
  })
  mat.name = 'mars-agro-canal-glass'
  mat.forceSinglePass = true
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'

  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnel = pow(float(1.0).sub(ndv), 2.35)
  const nightW = clamp(uNight, 0.0, 1.0)

  const crystal = mix(vec3(0.68, 0.92, 0.95), vec3(0.97, 0.99, 1.0), fresnel.mul(0.52))
  const warmGreenhouse = vec3(1.0, 0.80, 0.44)

  mat.colorNode = mix(crystal, warmGreenhouse, nightW.mul(0.36))
  mat.roughnessNode = float(0.14)
  mat.metalnessNode = float(0.04)
  // Clear center so interior emerald crops & redwoods shine through crisply
  mat.emissiveNode = crystal.mul(fresnel.mul(0.20).add(0.03)).add(warmGreenhouse.mul(nightW.mul(0.38)))
  mat.opacityNode = clamp(fresnel.mul(0.46).add(0.14).add(nightW.mul(0.08)), 0.12, 0.72)

  applyCurve(mat)
  return mat
}

/**
 * Pure TSL animated turquoise water-reclamation canal surface shader (0 bitmaps, 0 samplers,
 * analytic gentle flowing ripples, sky & warm amber city reflection sheen, shared fog, `applyCurve`).
 */
function createCanalWaterMaterial(
  uTime: UniformFloat,
  uNight: UniformFloat,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  mat.name = 'mars-canal-turquoise-water'
  mat.forceSinglePass = true
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'

  const info = attribute('aWaterInfo', 'vec3')
  const depthMask = clamp(info.x, 0.0, 1.0)
  const arcDist = info.y
  const nightW = clamp(uNight, 0.0, 1.0)

  // Analytic gentle flowing ripples along canal tangent & across channel (zero texture reads)
  const flowA = sin(arcDist.mul(0.72).sub(uTime.mul(1.45)).add(positionLocal.x.mul(0.28)))
  const flowB = cos(arcDist.mul(1.25).add(uTime.mul(1.05)).sub(positionLocal.z.mul(0.42)))
  const capC = sin(positionLocal.x.mul(1.8).add(positionLocal.z.mul(1.6)).sub(uTime.mul(2.1)))
  const ripple = flowA.mul(0.48).add(flowB.mul(0.34)).add(capC.mul(0.18))
  const crest = smoothstep(0.35, 0.92, ripple.mul(0.5).add(0.5))

  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnel = pow(float(1.0).sub(ndv), 3.0)

  // Luminous turquoise shallow banks grading to rich deep cyan-teal channel center
  const shallowTurquoise = vec3(0.14, 0.84, 0.82)
  const deepTeal = vec3(0.04, 0.42, 0.49)
  const body = mix(shallowTurquoise, deepTeal, depthMask.mul(0.78))

  // Sky & warm Martian sunset/city reflection sheen
  const skySheen = mix(vec3(0.88, 0.78, 0.68), vec3(0.22, 0.36, 0.56), nightW)
  const amberCity = vec3(1.0, 0.72, 0.34)
  const cityShimmer = smoothstep(0.45, 0.95, flowA.mul(flowB).mul(0.5).add(0.5)).mul(nightW)

  const surfaceCol = mix(body, skySheen, fresnel.mul(0.55)).add(vec3(0.12, 0.24, 0.24).mul(crest.mul(0.35)))
  mat.colorNode = surfaceCol
  mat.roughnessNode = clamp(float(0.14).sub(crest.mul(0.06)), 0.06, 0.24)
  mat.metalnessNode = float(0.12)
  mat.emissiveNode = body.mul(0.18).add(amberCity.mul(cityShimmer.mul(0.42).add(fresnel.mul(nightW).mul(0.22))))
  mat.opacityNode = clamp(float(0.68).add(depthMask.mul(0.18)).add(fresnel.mul(0.14)), 0.64, 0.94)

  applyCurve(mat)
  return mat
}

/**
 * Build Enclosed Turquoise Water-Reclamation Canals, Vaulted Hydroponic Agro-Domes,
 * MIT Redwood Arboretum Domes, and Outer Sintered-Regolith Neighborhood Clusters (`canalsAndAgroDomes.ts`).
 */
export function buildCanalsAndAgroDomes(opts: MarsMetropolisLivingOptions = {}): CanalsAndAgroDomesHandle {
  const cx = opts.center?.x ?? 0
  const cy = opts.center?.y ?? 0
  const cz = opts.center?.z ?? 0
  const seed = opts.seed ?? 2086
  const heightAt = opts.heightAt ?? (() => cy)
  const isSiteClear = opts.isSiteClear ?? (() => true)
  const wrapSize = opts.wrapSize ?? 0
  const fovDeg = opts.fovDeg ?? (() => 80)
  const rng = makeRng(seed ^ 0x4ca11a1)

  // 1. Discover road-clear curved water-reclamation canal arcs across green belt (`r = 86 m` & `r = 100 m`).
  const canalArcs: InternalCanalArc[] = []
  const ringConfigs: ReadonlyArray<{ radius: number; halfWidth: number; minSteps: number }> = [
    { radius: 86, halfWidth: 4.6, minSteps: 6 },
    { radius: 100, halfWidth: 3.4, minSteps: 7 },
  ]
  const sampleCount = 144
  for (const cfg of ringConfigs) {
    const clearFlags = new Uint8Array(sampleCount)
    for (let i = 0; i < sampleCount; i++) {
      const a = (i / sampleCount) * TWO_PI
      const wx = cx + Math.cos(a) * cfg.radius
      const wz = cz + Math.sin(a) * cfg.radius
      clearFlags[i] = isSiteClear(wx, wz, cfg.halfWidth + 2.6) ? 1 : 0
    }
    // Find contiguous runs of clear steps (break at index 0 cleanly to keep angles strictly monotonic)
    let runStart = -1
    for (let i = 0; i <= sampleCount; i++) {
      const isClear = i < sampleCount && clearFlags[i] === 1
      if (isClear && runStart < 0) {
        runStart = i
      } else if (!isClear && runStart >= 0) {
        const len = i - runStart
        if (len >= cfg.minSteps) {
          // Leave a 1-step promenade margin at both ends of each canal arc
          const sIdx = runStart + 1
          const eIdx = i - 1
          if (eIdx - sIdx >= 4) {
            const startAngle = (sIdx / sampleCount) * TWO_PI
            const endAngle = (eIdx / sampleCount) * TWO_PI
            let minG = Infinity
            let avgG = 0
            let cnt = 0
            for (let k = sIdx; k <= eIdx; k++) {
              const a = (k / sampleCount) * TWO_PI
              const gy = heightAt(cx + Math.cos(a) * cfg.radius, cz + Math.sin(a) * cfg.radius) - cy
              if (gy < minG) minG = gy
              avgG += gy
              cnt++
            }
            const localGroundY = cnt > 0 ? avgG / cnt : 0
            const localWaterY = Math.max(minG, localGroundY) + 0.15
            canalArcs.push({
              radius: cfg.radius,
              startAngle,
              endAngle,
              halfWidth: cfg.halfWidth,
              localWaterY,
              worldWaterY: cy + localWaterY,
              localGroundY,
            })
          }
        }
        runStart = -1
      }
    }
  }

  // Helper to check if a circle overlaps any placed canal channel
  const overlapsCanal = (lx: number, lz: number, rad: number): boolean => {
    const r = Math.hypot(lx, lz)
    const a = ((Math.atan2(lz, lx) % TWO_PI) + TWO_PI) % TWO_PI
    for (const arc of canalArcs) {
      if (Math.abs(r - arc.radius) > arc.halfWidth + rad + 1.4) continue
      if (a >= arc.startAngle - 0.08 && a <= arc.endAngle + 0.08) return true
    }
    return false
  }

  // 2. Place 12 varied hydroponic agro-domes & MIT redwood arboretum domes (`r = 10..19 m`),
  // cleanly separated from both water canals (`r = 86, 100`) and the elevated maglev ring (`r = 122`).
  const agroDomes: InternalAgroDome[] = []
  const domeSpecs: ReadonlyArray<{ kind: 'geodesic' | 'barrel' | 'arboretum'; ringR: number; radius: number }> = [
    { kind: 'arboretum', ringR: 146, radius: 17.2 },
    { kind: 'arboretum', ringR: 148, radius: 16.4 },
    { kind: 'arboretum', ringR: 145, radius: 15.6 },
    { kind: 'geodesic', ringR: 67, radius: 11.0 },
    { kind: 'geodesic', ringR: 68, radius: 10.6 },
    { kind: 'geodesic', ringR: 67, radius: 11.2 },
    { kind: 'geodesic', ringR: 141, radius: 13.0 },
    { kind: 'geodesic', ringR: 142, radius: 12.2 },
    { kind: 'barrel', ringR: 112, radius: 10.5 },
    { kind: 'barrel', ringR: 112, radius: 10.8 },
    { kind: 'barrel', ringR: 141, radius: 12.6 },
    { kind: 'barrel', ringR: 140, radius: 11.6 },
  ]
  const angleOffsets = [0, 0.08, -0.08, 0.16, -0.16, 0.25, -0.25, 0.36, -0.36]
  for (let i = 0; i < domeSpecs.length; i++) {
    const spec = domeSpecs[i]
    const radialClear = spec.kind === 'barrel' ? spec.radius * 0.64 : spec.radius
    const baseAngle = ((i * 2.399963 + 0.28) % TWO_PI) // golden-angle spread around the bowl
    let placed = false
    for (const dA of angleOffsets) {
      for (const dR of [0, 4, -4, 9, -8]) {
        const a = ((baseAngle + dA) % TWO_PI + TWO_PI) % TWO_PI
        const dist = Math.max(64, Math.min(156, spec.ringR + dR))
        const lx = Math.cos(a) * dist
        const lz = Math.sin(a) * dist
        const wx = cx + lx
        const wz = cz + lz
        if (!isSiteClear(wx, wz, spec.radius + 2.4)) continue
        if (overlapsCanal(lx, lz, radialClear)) continue
        let collidesSibling = false
        for (const prev of agroDomes) {
          if (Math.hypot(lx - prev.lx, lz - prev.lz) < spec.radius + prev.radius + 4.5) {
            collidesSibling = true
            break
          }
        }
        if (collidesSibling) continue
        const wy = heightAt(wx, wz)
        const hScale = spec.kind === 'arboretum' ? 1.06 : spec.kind === 'barrel' ? 0.68 : 0.88
        agroDomes.push({
          kind: spec.kind,
          lx,
          ly: wy - cy,
          lz,
          wx,
          wy,
          wz,
          radius: spec.radius,
          height: spec.radius * hScale,
          yaw: a + Math.PI * 0.5,
          seed: seed + i * 131,
        })
        placed = true
        break
      }
      if (placed) break
    }
  }

  // 3. Place dense outer Foster + Partners / BIG sintered-regolith neighborhood clusters (target 64 pods, r = 148..244 m).
  const sinteredPods: Array<SinteredPodSummary & { lx: number; ly: number; lz: number; yaw: number; tint: RGB }> = []
  const podTints: readonly RGB[] = [
    [1.00, 0.94, 0.88],
    [0.95, 0.84, 0.76],
    [0.90, 0.79, 0.70],
    [1.02, 0.90, 0.81],
  ]
  const clusterRings: ReadonlyArray<{ r: number; count: number; minRad: number; maxRad: number }> = [
    { r: 170, count: 16, minRad: 6.2, maxRad: 9.4 },
    { r: 194, count: 20, minRad: 6.0, maxRad: 9.8 },
    { r: 216, count: 22, minRad: 5.8, maxRad: 9.2 },
    { r: 237, count: 20, minRad: 5.5, maxRad: 8.6 },
  ]
  for (let rIdx = 0; rIdx < clusterRings.length; rIdx++) {
    const ring = clusterRings[rIdx]
    for (let i = 0; i < ring.count; i++) {
      if (sinteredPods.length >= 76) break
      const baseA = ((i + (rIdx % 2) * 0.5) / ring.count) * TWO_PI + (rng() - 0.5) * 0.08
      const rad = ring.minRad + rng() * (ring.maxRad - ring.minRad)
      const radialJitter = (rng() - 0.5) * 14
      const dist = Math.max(146, Math.min(245, ring.r + radialJitter))
      const lx = Math.cos(baseA) * dist
      const lz = Math.sin(baseA) * dist
      const wx = cx + lx
      const wz = cz + lz
      if (!isSiteClear(wx, wz, rad + 2.2)) continue
      let overlaps = false
      for (const d of agroDomes) {
        if (Math.hypot(lx - d.lx, lz - d.lz) < rad + d.radius + 3.5) { overlaps = true; break }
      }
      if (overlaps) continue
      for (const p of sinteredPods) {
        if (Math.hypot(lx - p.lx, lz - p.lz) < rad + p.radius + 2.8) { overlaps = true; break }
      }
      if (overlaps) continue
      const wy = heightAt(wx, wz)
      const h = rad * (0.72 + rng() * 0.24)
      sinteredPods.push({
        lx,
        ly: wy - cy,
        lz,
        x: wx,
        y: wy,
        z: wz,
        radius: rad,
        height: h,
        yaw: baseA + Math.PI + (rng() - 0.5) * 0.65,
        tint: podTints[Math.floor(rng() * podTints.length)],
      })
    }
  }

  // 4. Create shared procedural TSL materials (0 bitmaps, 0 extra samplers).
  const uNight = uniform(0).setGroup(renderGroup)
  const uTime = uniform(0).setGroup(renderGroup)
  const solidMat = createCanalsSolidMaterial(uNight, false)
  const podMat = createCanalsSolidMaterial(uNight, true)
  const glassMat = createAgroGlassMaterial(uNight)
  const waterMat = createCanalWaterMaterial(uTime, uNight)

  const group = new THREE.Group()
  group.name = 'MarsMetropolisCanalsAndAgroDomes'
  group.position.set(cx, cy, cz)

  // 5. Build discrete LOD0..3 meshes (<= 4 draw calls combined at steady state!).
  const solidMeshes: THREE.Mesh[] = []
  const podMeshes: THREE.InstancedMesh[] = []
  const glassMeshes: (THREE.Mesh | null)[] = []
  const waterMeshes: THREE.Mesh[] = []
  const trianglesByLod: [number, number, number, number] = [0, 0, 0, 0]

  const tmpMat = new THREE.Matrix4()
  const tmpPos = new THREE.Vector3()
  const tmpQuat = new THREE.Quaternion()
  const tmpScale = new THREE.Vector3()
  const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ')
  const tmpCol = new THREE.Color()

  for (let lod = 0; lod < 4; lod++) {
    const l = lod as 0 | 1 | 2 | 3
    const solidGeom = buildCanalsAndAgroSolidGeometry(canalArcs, agroDomes, l)
    const solidMesh = new THREE.Mesh(solidGeom, solidMat)
    solidMesh.name = `mars-canals-agro-solid-lod${l}`
    solidMesh.receiveShadow = true
    solidMesh.castShadow = l <= 1
    solidMesh.visible = l === 0
    solidMesh.userData.lodFade = 1
    group.add(solidMesh)
    solidMeshes.push(solidMesh)

    const podGeom = buildSinteredPodGeometry(l)
    const podCount = Math.max(1, sinteredPods.length)
    const podInst = new THREE.InstancedMesh(podGeom, podMat, podCount)
    podInst.name = `mars-sintered-pods-lod${l}`
    podInst.count = sinteredPods.length
    podInst.frustumCulled = false
    podInst.receiveShadow = true
    podInst.castShadow = l <= 1
    podInst.visible = l === 0 && sinteredPods.length > 0
    for (let i = 0; i < sinteredPods.length; i++) {
      const p = sinteredPods[i]
      tmpPos.set(p.lx, p.ly, p.lz)
      tmpEuler.set(0, p.yaw, 0)
      tmpQuat.setFromEuler(tmpEuler)
      tmpScale.set(p.radius, p.height, p.radius)
      tmpMat.compose(tmpPos, tmpQuat, tmpScale)
      podInst.setMatrixAt(i, tmpMat)
      tmpCol.setRGB(p.tint[0], p.tint[1], p.tint[2])
      podInst.setColorAt(i, tmpCol)
    }
    podInst.instanceMatrix.needsUpdate = true
    if (podInst.instanceColor) podInst.instanceColor.needsUpdate = true
    group.add(podInst)
    podMeshes.push(podInst)

    let glassTris = 0
    if (l <= 2) {
      const glassGeom = buildAgroAndCanalGlassGeometry(canalArcs, agroDomes, l as 0 | 1 | 2)
      const glassMesh = new THREE.Mesh(glassGeom, glassMat)
      glassMesh.name = `mars-agro-canal-glass-lod${l}`
      glassMesh.visible = l === 0
      registerAcrossWater(glassMesh, 'above')
      group.add(glassMesh)
      glassMeshes.push(glassMesh)
      glassTris = (glassGeom.index?.count ?? 0) / 3
    } else {
      glassMeshes.push(null)
    }

    const waterGeom = buildCanalWaterGeometry(canalArcs, l)
    const waterMesh = new THREE.Mesh(waterGeom, waterMat)
    waterMesh.name = `mars-canal-water-lod${l}`
    waterMesh.visible = l === 0 && canalArcs.length > 0
    registerAcrossWater(waterMesh, 'auto')
    group.add(waterMesh)
    waterMeshes.push(waterMesh)

    const solidTris = (solidGeom.index?.count ?? 0) / 3
    const podTris = ((podGeom.index?.count ?? 0) / 3) * sinteredPods.length
    const waterTris = (waterGeom.index?.count ?? 0) / 3
    trianglesByLod[l] = Math.round(solidTris + podTris + glassTris + waterTris)
  }

  // 6. Attach solid Rapier colliders on agro-dome plinths, canal embankments, and outer residential pods.
  const colliders: RAPIER.Collider[] = []
  const colliderLocalOffsets: Array<{ lx: number; ly: number; lz: number }> = []
  const physicsWorld = opts.world ?? null
  if (physicsWorld) {
    // Agro-dome grounded cylinder colliders
    for (const d of agroDomes) {
      const halfH = Math.max(2.5, d.height * 0.45)
      const ly = d.ly + halfH - 1.5
      const desc = RAPIER.ColliderDesc.cylinder(halfH, d.radius * 0.96)
        .setTranslation(cx + d.lx, cy + ly, cz + d.lz)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      colliders.push(physicsWorld.createCollider(desc))
      colliderLocalOffsets.push({ lx: d.lx, ly, lz: d.lz })
    }
    // Canal embankment curb colliders (spaced along road-clear arc banks)
    for (const arc of canalArcs) {
      const span = arc.endAngle - arc.startAngle
      const segs = Math.max(2, Math.round((span * arc.radius) / 14))
      const segLen = (span * arc.radius) / segs
      for (let i = 0; i < segs; i++) {
        const midA = arc.startAngle + (span * (i + 0.5)) / segs
        const ca = Math.cos(midA), sa = Math.sin(midA)
        const yaw = -midA
        const qy = Math.sin(yaw * 0.5)
        const qw = Math.cos(yaw * 0.5)
        for (const side of [-1, 1]) {
          const r = arc.radius + side * (arc.halfWidth + 1.1)
          const lx = ca * r
          const lz = sa * r
          const ly = arc.localWaterY - 0.6
          const desc = RAPIER.ColliderDesc.cuboid(1.15, 1.05, segLen * 0.5)
            .setTranslation(cx + lx, cy + ly, cz + lz)
            .setRotation({ x: 0, y: qy, z: 0, w: qw })
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
          colliders.push(physicsWorld.createCollider(desc))
          colliderLocalOffsets.push({ lx, ly, lz })
        }
      }
    }
    // Sintered-regolith neighborhood pod grounded colliders
    for (const p of sinteredPods) {
      const halfH = Math.max(2.0, p.height * 0.48)
      const ly = p.ly + halfH - 1.2
      const desc = RAPIER.ColliderDesc.cylinder(halfH, p.radius * 0.94)
        .setTranslation(cx + p.lx, cy + ly, cz + p.lz)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      colliders.push(physicsWorld.createCollider(desc))
      colliderLocalOffsets.push({ lx: p.lx, ly, lz: p.lz })
    }
  }

  const lodField = new LodField(canalsLodKind, 1)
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

    // Distance from camera to nearest edge of the green belt / residential ring
    const distCenter = Math.hypot(camPos.x - wx, camPos.z - wz)
    const edgeDist = Math.hypot(Math.max(0, distCenter - 150), camPos.y - cy)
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
      podMeshes[l].visible = l === level && sinteredPods.length > 0
      waterMeshes[l].visible = l === level && canalArcs.length > 0
      const gm = glassMeshes[l]
      if (gm) gm.visible = l === level
    }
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
    for (const m of podMeshes) m.geometry.dispose()
    for (const m of glassMeshes) {
      if (!m) continue
      unregisterAcrossWater(m)
      m.geometry.dispose()
    }
    for (const m of waterMeshes) {
      unregisterAcrossWater(m)
      m.geometry.dispose()
    }
    solidMat.dispose()
    podMat.dispose()
    glassMat.dispose()
    waterMat.dispose()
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
      drawCallsByLod: [4, 4, 4, 3],
      trianglesByLod,
      instanceCounts: {
        canalArcs: canalArcs.length,
        agroDomes: agroDomes.length,
        sinteredPods: sinteredPods.length,
      },
      colliderCount: colliders.length,
      transparentMeshCount: glassMeshes.filter(Boolean).length + waterMeshes.length,
    },
    placements: {
      canalArcs: canalArcs.map(a => ({
        radius: a.radius,
        startAngle: a.startAngle,
        endAngle: a.endAngle,
        halfWidth: a.halfWidth,
        waterY: a.worldWaterY,
      })),
      agroDomes: agroDomes.map(d => ({
        kind: d.kind,
        x: d.wx,
        y: d.wy,
        z: d.wz,
        radius: d.radius,
        height: d.height,
      })),
      sinteredPods: sinteredPods.map(p => ({
        x: p.x,
        y: p.y,
        z: p.z,
        radius: p.radius,
        height: p.height,
      })),
    },
  }
}
