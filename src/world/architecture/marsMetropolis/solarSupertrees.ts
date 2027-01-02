/**
 * Luminous Solar Supertrees, Solar-Petal Boulevard Lamps & Curved Outer Heliostat Mirror Crescents (#2086).
 *
 * Brings the soaring solarpunk botanical-energy skyline of the Martian Citadel to life:
 *  - 8 Monumental Solar Supertree Canopy Towers (`h = 24..38 m`, inspired by Gardens by the Bay &
 *    `direction_a_helios.jpg`): flared emerald-clad botanical lattice trunks blossoming into wide
 *    upturned ribbed translucent photovoltaic umbrellas that catch golden Martian sunset light and
 *    softly glow warm-amber / cool-cyan at dusk and night.
 *  - Curved Outer Solar Heliostat Mirror Crescents (`InstancedMesh`, crisp dark-blue/gold mirror-metallic
 *    photovoltaic sheen) flanking the outer citadel rim (`r ~ 225..275 m`, strictly road-clear).
 *  - Luminous Solar-Petal Boulevard Lamps: delicate upturned glowing photovoltaic umbrella canopies
 *    flanking approach promenades (inspired by `direction_c_solstice.jpg`).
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
import type { MarsLivingSystemStats, MarsMetropolisLivingOptions } from './maglevLoop'

export interface SupertreeSummary {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly height: number
  readonly trunkBaseRadius: number
  readonly canopyRadius: number
}

export interface HeliostatSummary {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly radius: number
  readonly angle: number
}

export interface SolarLampSummary {
  readonly x: number
  readonly y: number
  readonly z: number
  readonly height: number
}

export interface SolarSupertreesPlacements {
  readonly supertrees: readonly SupertreeSummary[]
  readonly heliostats: readonly HeliostatSummary[]
  readonly boulevardLamps: readonly SolarLampSummary[]
}

export interface SolarSupertreesHandle {
  readonly group: THREE.Group
  readonly colliders: readonly RAPIER.Collider[]
  readonly stats: MarsLivingSystemStats
  readonly placements: SolarSupertreesPlacements
  draw(dt: number, camPos: { readonly x: number; readonly y: number; readonly z: number }, night?: number, roomTimeSec?: number): void
  fixedUpdate(playerPos?: { readonly x: number; readonly y: number; readonly z: number }): void
  dispose(): void
}

type RGB = readonly [number, number, number]
/** `[roughness, metalness, dayEmissive, nightEmissive]` */
type MatProps = readonly [number, number, number, number]

const SUPERTREES_LOD_REACHES = [130, 295, 620] as const
const supertreesLodKind = registerLodKind({
  id: 'mars.metropolis.supertrees',
  levels: ['hero', 'near', 'mid', 'horizon'],
  reaches: () => SUPERTREES_LOD_REACHES,
  transition: 'dither',
  shadow: 'none',
})

const TWO_PI = Math.PI * 2

const COL_BASALT: RGB = [0.23, 0.17, 0.15]
const COL_SANDSTONE: RGB = [0.78, 0.56, 0.40]
const COL_ALABASTER: RGB = [0.92, 0.89, 0.83]
const COL_BRONZE: RGB = [0.68, 0.47, 0.30]
const COL_EMERALD: RGB = [0.20, 0.58, 0.31]
const COL_MOSS: RGB = [0.33, 0.68, 0.36]
const COL_PINE: RGB = [0.14, 0.40, 0.25]
const COL_AMBER_GLOW: RGB = [1.0, 0.74, 0.35]
const COL_CYAN_GLOW: RGB = [0.32, 0.92, 1.0]
const COL_SOLAR_CELL: RGB = [0.07, 0.17, 0.34]
const COL_SOLAR_FRAME: RGB = [0.78, 0.79, 0.82]

const MAT_BASALT: MatProps = [0.85, 0.05, 0.0, 0.0]
const MAT_SANDSTONE: MatProps = [0.80, 0.05, 0.0, 0.0]
const MAT_ALABASTER: MatProps = [0.40, 0.14, 0.0, 0.0]
const MAT_BRONZE: MatProps = [0.34, 0.70, 0.0, 0.0]
const MAT_BOTANICAL: MatProps = [0.76, 0.02, 0.03, 0.18]
const MAT_TRUNK_GLOW: MatProps = [0.24, 0.08, 0.22, 1.85]
const MAT_SOLAR_PANEL: MatProps = [0.14, 0.86, 0.02, 0.10]
const MAT_SOLAR_FRAME: MatProps = [0.32, 0.76, 0.0, 0.0]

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

interface InternalSupertree {
  readonly lx: number
  readonly ly: number
  readonly lz: number
  readonly wx: number
  readonly wy: number
  readonly wz: number
  readonly height: number
  readonly trunkBaseRadius: number
  readonly canopyRadius: number
  readonly phase: number
}

interface InternalLamp {
  readonly lx: number
  readonly ly: number
  readonly lz: number
  readonly wx: number
  readonly wy: number
  readonly wz: number
  readonly height: number
  readonly canopyRadius: number
  readonly tiltYaw: number
  readonly phase: number
}

/** Hyperboloid trunk profile radius as a function of normalized height `t in [0, 1]`. */
function supertreeRadiusAt(t: number, baseR: number, canopyR: number): number {
  const waist = 0.54
  const waistR = baseR * 0.46
  if (t <= waist) {
    const u = t / waist
    return waistR + (baseR - waistR) * Math.pow(1 - u, 1.65)
  }
  const u = (t - waist) / (1 - waist)
  return waistR + (canopyR * 0.34 - waistR) * Math.pow(u, 1.9)
}

/** Build merged opaque Supertree trunks, exoskeleton ribs, umbrella arms, and boulevard lamp stalks. */
function buildSupertreesSolidGeometry(
  trees: readonly InternalSupertree[],
  lamps: readonly InternalLamp[],
  lod: 0 | 1 | 2 | 3,
): THREE.BufferGeometry {
  const b = new GeomBuilder()

  // 1. Monumental Solar Supertree Canopy Towers (`h = 24..38 m`)
  const radialSegs = lod === 0 ? 18 : lod === 1 ? 14 : lod === 2 ? 10 : 7
  const heightSegs = lod === 0 ? 12 : lod === 1 ? 8 : lod === 2 ? 6 : 4

  for (const tree of trees) {
    const { lx, ly, lz, height, trunkBaseRadius, canopyRadius } = tree
    const trunkTopY = height * 0.86

    // Grounded dark basalt + sandstone planter plinth buried -3.5 m into canyon slope
    b.addCylinder(lx, ly - 3.5, lz, trunkBaseRadius * 1.48, trunkBaseRadius * 1.24, 4.7, radialSegs, COL_BASALT, MAT_BASALT, true)
    b.addCylinder(lx, ly + 1.2, lz, trunkBaseRadius * 1.22, trunkBaseRadius * 1.04, 0.75, radialSegs, COL_SANDSTONE, MAT_SANDSTONE, true)

    // Flared emerald-clad botanical hyperboloid trunk (smooth shared normals)
    const base = b.pos.length / 3
    for (let ih = 0; ih <= heightSegs; ih++) {
      const t = ih / heightSegs
      const r = supertreeRadiusAt(t, trunkBaseRadius, canopyRadius)
      const y = ly + 1.7 + t * (trunkTopY - 1.7)
      const rNext = supertreeRadiusAt(Math.min(1, t + 0.04), trunkBaseRadius, canopyRadius)
      const drdt = (rNext - r) / (0.04 * trunkTopY)
      const col = ih % 3 === 0 ? COL_PINE : ih % 3 === 1 ? COL_EMERALD : COL_MOSS
      for (let is = 0; is <= radialSegs; is++) {
        const a = (is / radialSegs) * TWO_PI
        const ca = Math.cos(a), sa = Math.sin(a)
        b.pushVertex(lx + ca * r, y, lz + sa * r, ca, -drdt, sa, col, MAT_BOTANICAL)
      }
    }
    const stride = radialSegs + 1
    for (let ih = 0; ih < heightSegs; ih++) {
      for (let is = 0; is < radialSegs; is++) {
        const k0 = base + ih * stride + is
        const k1 = k0 + stride
        b.idx.push(k0, k1, k1 + 1, k0, k1 + 1, k0 + 1)
      }
    }

    // Crisscrossing helical alabaster-titanium exoskeleton diagrid ribs wrapping trunk (LOD0/1)
    if (lod <= 1) {
      const helixCount = lod === 0 ? 8 : 6
      const hSteps = lod === 0 ? 8 : 5
      for (const dir of [-1, 1]) {
        for (let k = 0; k < helixCount; k++) {
          const a0 = (k / helixCount) * TWO_PI
          for (let j = 0; j < hSteps; j++) {
            const t0 = j / hSteps
            const t1 = (j + 1) / hSteps
            const r0 = supertreeRadiusAt(t0, trunkBaseRadius, canopyRadius) + 0.16
            const r1 = supertreeRadiusAt(t1, trunkBaseRadius, canopyRadius) + 0.16
            const ang0 = a0 + dir * t0 * 1.15
            const ang1 = a0 + dir * t1 * 1.15
            const y0 = ly + 1.8 + t0 * (trunkTopY - 1.8)
            const y1 = ly + 1.8 + t1 * (trunkTopY - 1.8)
            b.addTaperedStrut(
              lx + Math.cos(ang0) * r0, y0, lz + Math.sin(ang0) * r0, 0.15,
              lx + Math.cos(ang1) * r1, y1, lz + Math.sin(ang1) * r1, 0.13,
              5, COL_ALABASTER, MAT_ALABASTER,
            )
          }
        }
      }
    }

    // Upturned radial umbrella structural ribs blossoming out to `canopyRadius`!
    const armCount = lod === 0 ? 16 : lod === 1 ? 12 : lod === 2 ? 8 : 6
    const crownBaseY = ly + trunkTopY - 0.6
    const crownRimY = ly + height
    const hubR = canopyRadius * 0.30

    // Glowing warm-amber / cyan central crown hub ring
    b.addCylinder(lx, crownBaseY - 0.5, lz, hubR * 0.95, hubR * 1.08, 1.0, radialSegs, COL_AMBER_GLOW, MAT_TRUNK_GLOW, true)

    for (let k = 0; k < armCount; k++) {
      const a = (k / armCount) * TWO_PI
      const ca = Math.cos(a), sa = Math.sin(a)
      const p0x = lx + ca * hubR * 0.85
      const p0z = lz + sa * hubR * 0.85
      const pMidX = lx + ca * (canopyRadius * 0.66)
      const pMidZ = lz + sa * (canopyRadius * 0.66)
      const pMidY = crownBaseY + (crownRimY - crownBaseY) * 0.38
      const pEndX = lx + ca * canopyRadius
      const pEndZ = lz + sa * canopyRadius
      const armCol = k % 2 === 0 ? COL_ALABASTER : COL_BRONZE
      const armMat = k % 2 === 0 ? MAT_ALABASTER : MAT_BRONZE
      if (lod <= 1) {
        b.addTaperedStrut(p0x, crownBaseY, p0z, 0.28, pMidX, pMidY, pMidZ, 0.20, 6, armCol, armMat)
        b.addTaperedStrut(pMidX, pMidY, pMidZ, 0.20, pEndX, crownRimY, pEndZ, 0.11, 6, armCol, armMat)
      } else {
        b.addTaperedStrut(p0x, crownBaseY, p0z, 0.26, pEndX, crownRimY, pEndZ, 0.14, 5, armCol, armMat)
      }
    }

    // Concentric canopy tension rim ring with subtle cool-cyan dusk accent
    if (lod <= 2) {
      const ringR = canopyRadius * 0.96
      for (let k = 0; k < armCount; k++) {
        const a0 = (k / armCount) * TWO_PI
        const a1 = ((k + 1) / armCount) * TWO_PI
        b.addTaperedStrut(
          lx + Math.cos(a0) * ringR, crownRimY - 0.12, lz + Math.sin(a0) * ringR, 0.14,
          lx + Math.cos(a1) * ringR, crownRimY - 0.12, lz + Math.sin(a1) * ringR, 0.14,
          5, k % 2 === 0 ? COL_ALABASTER : COL_CYAN_GLOW, k % 2 === 0 ? MAT_ALABASTER : MAT_TRUNK_GLOW,
        )
      }
    }
  }

  // 2. Solar-Petal Boulevard Lamp Stalks (merged cleanly into Draw Call 1, dropped at LOD3!)
  if (lod <= 2) {
    const stalkSegs = lod === 0 ? 8 : 6
    for (const lamp of lamps) {
      b.addCylinder(lamp.lx, lamp.ly - 1.4, lamp.lz, 0.44, 0.32, 1.85, stalkSegs, COL_BASALT, MAT_BASALT, true)
      b.addCylinder(lamp.lx, lamp.ly + 0.42, lamp.lz, 0.18, 0.11, lamp.height - 0.42, stalkSegs, COL_ALABASTER, MAT_ALABASTER, false)
      // Glowing warm luminaire collar just beneath the upturned solar-petal umbrella
      b.addCylinder(lamp.lx, lamp.ly + lamp.height - 0.22, lamp.lz, 0.24, 0.36, 0.28, stalkSegs, COL_AMBER_GLOW, MAT_TRUNK_GLOW, true)
    }
  }

  return b.build()
}

/**
 * Build merged translucent upturned ribbed photovoltaic canopy membranes for BOTH
 * the 8 Monumental Solar Supertrees AND all Solar-Petal Boulevard Lamps (1 draw call!).
 * Packs `aCanopy(radialFrac [0 hub..1 rim], ribPhase, treePhase, isLamp)` for dual-tone TSL glow!
 */
function buildSolarCanopyGeometry(
  trees: readonly InternalSupertree[],
  lamps: readonly InternalLamp[],
  lod: 0 | 1 | 2,
): THREE.BufferGeometry {
  const pos: number[] = []
  const norm: number[] = []
  const canopyAttr: number[] = []
  const idx: number[] = []

  const addUmbrella = (
    cx: number, baseY: number, cz: number,
    rIn: number, rOut: number, rise: number,
    segs: number, rings: number,
    phase: number, isLamp: number,
  ) => {
    const base = pos.length / 3
    for (let ir = 0; ir <= rings; ir++) {
      const f = ir / rings
      const r = rIn + (rOut - rIn) * f
      // Graceful upturned concave chalice curve
      const y = baseY + rise * Math.pow(f, 1.45)
      const slope = (rise * 1.45 * Math.pow(Math.max(0.05, f), 0.45)) / Math.max(0.1, rOut - rIn)
      for (let is = 0; is <= segs; is++) {
        const u = is / segs
        const a = u * TWO_PI
        const ca = Math.cos(a), sa = Math.sin(a)
        // Subtle petal-scalloped rim contour!
        const scallop = 1.0 + 0.045 * Math.cos(a * (isLamp > 0.5 ? 8 : 16)) * f
        const px = cx + ca * r * scallop
        const pz = cz + sa * r * scallop
        const nx = -ca * slope
        const ny = 1.0
        const nz = -sa * slope
        const nLen = Math.hypot(nx, ny, nz) || 1
        pos.push(px, y, pz)
        norm.push(nx / nLen, ny / nLen, nz / nLen)
        canopyAttr.push(f, u * (isLamp > 0.5 ? 8 : 16), phase, isLamp)
      }
    }
    const stride = segs + 1
    for (let ir = 0; ir < rings; ir++) {
      for (let is = 0; is < segs; is++) {
        const k0 = base + ir * stride + is
        const k1 = k0 + stride
        idx.push(k0, k0 + 1, k1 + 1, k0, k1 + 1, k1)
      }
    }
  }

  // Supertree upturned ribbed PV umbrellas
  const treeSegs = lod === 0 ? 32 : lod === 1 ? 20 : 14
  const treeRings = lod === 0 ? 5 : lod === 1 ? 4 : 3
  for (const tree of trees) {
    const baseY = tree.ly + tree.height * 0.86 - 0.35
    const rise = tree.height * 0.14 + 0.35
    addUmbrella(tree.lx, baseY, tree.lz, tree.canopyRadius * 0.24, tree.canopyRadius, rise, treeSegs, treeRings, tree.phase, 0)
  }

  // Solar-petal boulevard lamp umbrellas (LOD0/1/2)
  const lampSegs = lod === 0 ? 16 : lod === 1 ? 12 : 8
  const lampRings = lod === 0 ? 3 : 2
  for (const lamp of lamps) {
    addUmbrella(lamp.lx, lamp.ly + lamp.height, lamp.lz, 0.26, lamp.canopyRadius, 0.72, lampSegs, lampRings, lamp.phase, 1)
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3))
  g.setAttribute('aCanopy', new THREE.Float32BufferAttribute(canopyAttr, 4))
  g.setIndex(idx)
  g.computeBoundingBox()
  g.computeBoundingSphere()
  return g
}

/**
 * Build one unit curved-crescent solar heliostat mirror collector assembly (for `InstancedMesh`).
 * Grounded pedestal pylon + tilted brushed-aluminum mirror frame + crisp dark-blue/gold solar mirror face!
 */
function buildHeliostatGeometry(lod: 0 | 1 | 2 | 3): THREE.BufferGeometry {
  const b = new GeomBuilder()
  const halfW = 3.55
  const halfH = 2.15
  const pivotY = 2.65
  const tilt = 0.56 // ~32 deg Martian sun-catch cant
  const ct = Math.cos(tilt), st = Math.sin(tilt)

  // Grounded basalt + titanium pedestal pylon buried -2.4 m into terrain
  const pylonSegs = lod <= 1 ? 8 : 6
  b.addCylinder(0, -2.4, 0, 0.42, 0.30, pivotY + 2.35, pylonSegs, COL_BASALT, MAT_BASALT, true)

  // Tilted panel local helper: u across width, v along tilted height, w normal offset
  const pt = (u: number, v: number, w: number): [number, number, number] => [
    u,
    pivotY + v * ct + w * st,
    -v * st + w * ct,
  ]

  // Active photovoltaic mirror face (front)
  const f0 = pt(-halfW, -halfH, 0.10)
  const f1 = pt(halfW, -halfH, 0.10)
  const f2 = pt(halfW, halfH, 0.10)
  const f3 = pt(-halfW, halfH, 0.10)
  b.addQuad(f0[0], f0[1], f0[2], f1[0], f1[1], f1[2], f2[0], f2[1], f2[2], f3[0], f3[1], f3[2], COL_SOLAR_CELL, MAT_SOLAR_PANEL)

  // Metallic backing plate + beveled perimeter frame (LOD0/1/2)
  const b0 = pt(-halfW - 0.12, -halfH - 0.12, -0.06)
  const b1 = pt(halfW + 0.12, -halfH - 0.12, -0.06)
  const b2 = pt(halfW + 0.12, halfH + 0.12, -0.06)
  const b3 = pt(-halfW - 0.12, halfH + 0.12, -0.06)
  b.addQuad(b1[0], b1[1], b1[2], b0[0], b0[1], b0[2], b3[0], b3[1], b3[2], b2[0], b2[1], b2[2], COL_SOLAR_FRAME, MAT_SOLAR_FRAME)

  if (lod <= 1) {
    // Crisp top/bottom/side aluminum trim bezels
    b.addQuad(f3[0], f3[1], f3[2], f2[0], f2[1], f2[2], b2[0], b2[1], b2[2], b3[0], b3[1], b3[2], COL_SOLAR_FRAME, MAT_SOLAR_FRAME)
    b.addQuad(b0[0], b0[1], b0[2], b1[0], b1[1], b1[2], f1[0], f1[1], f1[2], f0[0], f0[1], f0[2], COL_SOLAR_FRAME, MAT_SOLAR_FRAME)
    b.addQuad(b0[0], b0[1], b0[2], f0[0], f0[1], f0[2], f3[0], f3[1], f3[2], b3[0], b3[1], b3[2], COL_SOLAR_FRAME, MAT_SOLAR_FRAME)
    b.addQuad(f1[0], f1[1], f1[2], b1[0], b1[1], b1[2], b2[0], b2[1], b2[2], f2[0], f2[1], f2[2], COL_SOLAR_FRAME, MAT_SOLAR_FRAME)
  }

  return b.build()
}

/** Shared procedural TSL material for opaque Supertree trunks, ribs, and boulevard lamp stalks. */
function createSupertreesSolidMaterial(
  uNight: UniformFloat,
  uTime: UniformFloat,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
    vertexColors: false,
  })
  mat.name = 'mars-supertrees-solid'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'

  const baseCol = attribute('color', 'vec3')
  const aMat = attribute('aMat', 'vec4')
  const foliageNoise = mx_noise_float(positionLocal.mul(0.55)).mul(0.10)
  const albedo = clamp(baseCol.mul(foliageNoise.add(1.0)), vec3(0.0), vec3(1.0))

  mat.colorNode = skipInNormalsPrePass(albedo, vec3(0.5))
  mat.roughnessNode = skipInNormalsPrePass(clamp(aMat.x.add(foliageNoise.mul(0.4)), 0.16, 0.96), float(0.5))
  mat.metalnessNode = skipInNormalsPrePass(clamp(aMat.y, 0.0, 0.90), float(0.0))

  const breath = sin(uTime.mul(0.9).add(positionLocal.y.mul(0.14))).mul(0.10).add(0.94)
  const glow = mix(aMat.z, aMat.w, clamp(uNight, 0.0, 1.0)).mul(breath)
  mat.emissiveNode = skipInNormalsPrePass(baseCol.mul(glow), vec3(0.0))

  const lodFade = uniform(1).onObjectUpdate(({ object }) => (object?.userData?.lodFade as number | undefined) ?? 1)
  mat.maskNode = lodDitherKeep(lodFade)

  applySpaceBaseNightFloor(mat, albedo)
  applyCurve(mat)
  return mat
}

/**
 * Pure TSL mirror-metallic dark-blue / gold heliostat crescent material (`InstancedMesh`).
 * Zero textures, zero samplers, zero dFdx bump hacks — crisp photovoltaic Fresnel gold-blue sheen!
 */
function createHeliostatMaterial(
  uNight: UniformFloat,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    side: THREE.FrontSide,
    vertexColors: false,
  })
  mat.name = 'mars-heliostat-crescents'
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'

  const baseCol = attribute('color', 'vec3')
  const aMat = attribute('aMat', 'vec4')
  const isPanel = smoothstep(0.78, 0.85, aMat.y)

  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnel = pow(float(1.0).sub(ndv), 2.8)
  const dayFactor = float(1.0).sub(clamp(uNight, 0.0, 1.0))

  // Subtle fine photovoltaic wafer grid sheen (smooth sine, damped cleanly at grazing/distance)
  const cellA = smoothstep(0.92, 0.99, abs(sin(positionLocal.x.mul(3.8))))
  const cellB = smoothstep(0.92, 0.99, abs(sin(positionLocal.y.mul(3.8))))
  const gridLine = clamp(cellA.add(cellB), 0.0, 1.0).mul(isPanel).mul(0.28)

  const goldSheen = vec3(1.0, 0.78, 0.36)
  const sapphire = vec3(0.08, 0.22, 0.48)
  const panelColor = mix(mix(baseCol, sapphire, isPanel.mul(0.65)), goldSheen, fresnel.mul(isPanel).mul(0.58).mul(dayFactor.add(0.25)))
  const albedo = clamp(panelColor.add(vec3(0.22, 0.28, 0.36).mul(gridLine)), vec3(0.0), vec3(1.0))

  mat.colorNode = skipInNormalsPrePass(albedo, vec3(0.3))
  mat.roughnessNode = skipInNormalsPrePass(clamp(aMat.x.add(gridLine.mul(0.18)), 0.10, 0.92), float(0.4))
  mat.metalnessNode = skipInNormalsPrePass(clamp(aMat.y, 0.0, 0.92), float(0.0))
  // Warm golden solar glint catching low Martian sunset + subtle cool indigo night sky catch
  const solarGlint = goldSheen.mul(fresnel.mul(isPanel).mul(dayFactor.mul(0.45).add(0.08)))
  mat.emissiveNode = skipInNormalsPrePass(solarGlint, vec3(0.0))

  applySpaceBaseNightFloor(mat, albedo)
  applyCurve(mat, 'instance')
  return mat
}

/**
 * Pure TSL luminous translucent photovoltaic canopy shader for Solar Supertree umbrellas
 * and Solar-Petal Boulevard Lamps: catches golden Martian sunset light by day and softly
 * blooms warm-amber -> cool-cyan at dusk & night!
 */
function createSolarCanopyMaterial(
  uTime: UniformFloat,
  uNight: UniformFloat,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  mat.name = 'mars-solar-canopies-petals'
  mat.forceSinglePass = true
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'

  const canopy = attribute('aCanopy', 'vec4')
  const radial = clamp(canopy.x, 0.0, 1.0)
  const ribCoord = canopy.y
  const phase = canopy.z
  const isLamp = canopy.w
  const nightW = clamp(uNight, 0.0, 1.0)

  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnel = pow(float(1.0).sub(ndv), 2.1)

  // Crisp luminous radial ribs & concentric photovoltaic rings
  const ribLine = smoothstep(0.84, 0.98, abs(sin(ribCoord.mul(Math.PI))))
  const ringLine = smoothstep(0.86, 0.98, abs(sin(radial.mul(Math.PI * 5.0))))
  const vein = clamp(ribLine.add(ringLine.mul(0.55)), 0.0, 1.0)

  // Staggered gentle twilight breathing rhythm (never synchronized flashing)
  const breath = sin(uTime.mul(0.75).add(phase)).mul(0.14).add(0.92)

  // Golden sunset catch by day; warm-amber core -> cool-cyan outer petal tips at dusk/night!
  const sunsetGold = vec3(1.0, 0.78, 0.42)
  const warmAmber = vec3(1.0, 0.72, 0.34)
  const coolCyan = vec3(0.32, 0.90, 1.0)
  const pvDayTint = mix(vec3(0.86, 0.74, 0.54), vec3(0.34, 0.62, 0.78), radial.mul(0.72))
  const duskGradient = mix(warmAmber, coolCyan, smoothstep(0.28, 0.95, radial).mul(float(1.0).sub(isLamp.mul(0.55))))

  mat.colorNode = mix(pvDayTint, duskGradient, nightW.mul(0.72)).add(sunsetGold.mul(fresnel.mul(0.28)))
  mat.roughnessNode = float(0.22)
  mat.metalnessNode = float(0.24)
  const dayGlow = sunsetGold.mul(fresnel.mul(0.26).add(vein.mul(0.12)).add(0.06))
  const nightGlow = duskGradient.mul(float(0.62).add(vein.mul(0.58)).add(fresnel.mul(0.32))).mul(breath)
  mat.emissiveNode = mix(dayGlow, nightGlow, nightW)
  mat.opacityNode = clamp(float(0.26).add(fresnel.mul(0.42)).add(vein.mul(0.24)).add(nightW.mul(0.12)), 0.22, 0.86)

  applyCurve(mat)
  return mat
}

/**
 * Build Monumental Solar Supertree Canopy Towers, Curved Outer Heliostat Mirror Crescents,
 * and Luminous Solar-Petal Boulevard Lamps (`solarSupertrees.ts`).
 */
export function buildSolarSupertrees(opts: MarsMetropolisLivingOptions = {}): SolarSupertreesHandle {
  const cx = opts.center?.x ?? 0
  const cy = opts.center?.y ?? 0
  const cz = opts.center?.z ?? 0
  const heightAt = opts.heightAt ?? (() => cy)
  const isSiteClear = opts.isSiteClear ?? (() => true)
  const wrapSize = opts.wrapSize ?? 0
  const fovDeg = opts.fovDeg ?? (() => 80)

  // 1. Place 8 Monumental Solar Supertree Canopy Towers (`h = 24..38 m`, strictly road-clear).
  const supertrees: InternalSupertree[] = []
  const treeSpecs: ReadonlyArray<{ ringR: number; angle: number; height: number; baseR: number; canopyR: number }> = [
    { ringR: 96, angle: 0.22, height: 34, baseR: 3.8, canopyR: 15.5 },
    { ringR: 102, angle: 1.05, height: 28, baseR: 3.2, canopyR: 12.8 },
    { ringR: 98, angle: 1.88, height: 37, baseR: 4.1, canopyR: 16.8 },
    { ringR: 106, angle: 2.72, height: 30, baseR: 3.4, canopyR: 13.6 },
    { ringR: 146, angle: 3.55, height: 36, baseR: 4.0, canopyR: 16.2 },
    { ringR: 154, angle: 4.38, height: 26, baseR: 3.1, canopyR: 12.0 },
    { ringR: 148, angle: 5.18, height: 32, baseR: 3.6, canopyR: 14.5 },
    { ringR: 162, angle: 5.95, height: 25, baseR: 3.0, canopyR: 11.6 },
  ]
  const treeSearchOffsets = [0, 0.08, -0.08, 0.16, -0.16, 0.26, -0.26]
  for (let i = 0; i < treeSpecs.length; i++) {
    const spec = treeSpecs[i]
    for (const dA of treeSearchOffsets) {
      const a = ((spec.angle + dA) % TWO_PI + TWO_PI) % TWO_PI
      const lx = Math.cos(a) * spec.ringR
      const lz = Math.sin(a) * spec.ringR
      const wx = cx + lx
      const wz = cz + lz
      if (!isSiteClear(wx, wz, spec.baseR + 3.2)) continue
      const wy = heightAt(wx, wz)
      supertrees.push({
        lx,
        ly: wy - cy,
        lz,
        wx,
        wy,
        wz,
        height: spec.height,
        trunkBaseRadius: spec.baseR,
        canopyRadius: spec.canopyR,
        phase: i * 1.17,
      })
      break
    }
  }

  // 2. Place Curved Outer Solar Heliostat Mirror Crescents (`r = 228..272 m`, strictly road-clear).
  const heliostats: Array<HeliostatSummary & { lx: number; ly: number; lz: number; yaw: number }> = []
  const crescentArcs: ReadonlyArray<{ startA: number; endA: number }> = [
    { startA: 0.28, endA: 1.48 },
    { startA: 2.12, endA: 3.42 },
    { startA: 4.10, endA: 5.55 },
  ]
  const crescentRadii = [232, 245, 258, 270]
  for (const arc of crescentArcs) {
    for (const r of crescentRadii) {
      const span = arc.endA - arc.startA
      const count = Math.max(4, Math.floor((span * r) / 10.5))
      for (let i = 0; i < count; i++) {
        const a = arc.startA + (span * (i + 0.5)) / count
        const lx = Math.cos(a) * r
        const lz = Math.sin(a) * r
        const wx = cx + lx
        const wz = cz + lz
        if (!isSiteClear(wx, wz, 4.4)) continue
        const wy = heightAt(wx, wz)
        // Face smoothly inward/sunward along the curved crescent arc
        const yaw = Math.atan2(-lx, -lz)
        heliostats.push({ lx, ly: wy - cy, lz, x: wx, y: wy, z: wz, radius: r, angle: a, yaw })
      }
    }
  }

  // 3. Place Luminous Solar-Petal Boulevard Lamps flanking approach promenades (`direction_c_solstice.jpg`).
  const boulevardLamps: InternalLamp[] = []
  const approachAngles = opts.approachAngles && opts.approachAngles.length > 0
    ? opts.approachAngles
    : [0, Math.PI * 0.5, Math.PI, Math.PI * 1.5]
  const lampDistances = [84, 102, 120, 138, 156, 174, 192, 210]
  const lateralOffset = 12.6
  let lampIdx = 0
  for (const az of approachAngles) {
    const dirX = Math.cos(az), dirZ = Math.sin(az)
    const sideX = -dirZ, sideZ = dirX
    for (const dist of lampDistances) {
      for (const side of [-1, 1]) {
        const lx = dirX * dist + sideX * side * lateralOffset
        const lz = dirZ * dist + sideZ * side * lateralOffset
        const wx = cx + lx
        const wz = cz + lz
        if (!isSiteClear(wx, wz, 1.5)) continue
        const wy = heightAt(wx, wz)
        boulevardLamps.push({
          lx,
          ly: wy - cy,
          lz,
          wx,
          wy,
          wz,
          height: 6.2,
          canopyRadius: 2.35,
          tiltYaw: az + side * Math.PI * 0.5,
          phase: (lampIdx++) * 0.63,
        })
      }
    }
  }

  // 4. Create shared procedural TSL materials (0 bitmaps, 0 extra samplers).
  const uNight = uniform(0).setGroup(renderGroup)
  const uTime = uniform(0).setGroup(renderGroup)
  const solidMat = createSupertreesSolidMaterial(uNight, uTime)
  const heliostatMat = createHeliostatMaterial(uNight)
  const canopyMat = createSolarCanopyMaterial(uTime, uNight)

  const group = new THREE.Group()
  group.name = 'MarsMetropolisSolarSupertrees'
  group.position.set(cx, cy, cz)

  // 5. Build discrete LOD0..3 meshes (<= 3 draw calls combined at steady state!).
  const solidMeshes: THREE.Mesh[] = []
  const heliostatMeshes: THREE.InstancedMesh[] = []
  const canopyMeshes: (THREE.Mesh | null)[] = []
  const trianglesByLod: [number, number, number, number] = [0, 0, 0, 0]

  const tmpMat = new THREE.Matrix4()
  const tmpPos = new THREE.Vector3()
  const tmpQuat = new THREE.Quaternion()
  const tmpScale = new THREE.Vector3(1, 1, 1)
  const tmpEuler = new THREE.Euler(0, 0, 0, 'YXZ')

  for (let lod = 0; lod < 4; lod++) {
    const l = lod as 0 | 1 | 2 | 3
    const solidGeom = buildSupertreesSolidGeometry(supertrees, boulevardLamps, l)
    const solidMesh = new THREE.Mesh(solidGeom, solidMat)
    solidMesh.name = `mars-supertrees-solid-lod${l}`
    solidMesh.receiveShadow = true
    solidMesh.castShadow = l <= 1
    solidMesh.visible = l === 0
    solidMesh.userData.lodFade = 1
    group.add(solidMesh)
    solidMeshes.push(solidMesh)

    const helioGeom = buildHeliostatGeometry(l)
    const hCount = Math.max(1, heliostats.length)
    const helioInst = new THREE.InstancedMesh(helioGeom, heliostatMat, hCount)
    helioInst.name = `mars-heliostats-lod${l}`
    helioInst.count = heliostats.length
    helioInst.frustumCulled = false
    helioInst.receiveShadow = true
    helioInst.castShadow = l === 0
    helioInst.visible = l === 0 && heliostats.length > 0
    for (let i = 0; i < heliostats.length; i++) {
      const h = heliostats[i]
      tmpPos.set(h.lx, h.ly, h.lz)
      tmpEuler.set(0, h.yaw, 0)
      tmpQuat.setFromEuler(tmpEuler)
      tmpMat.compose(tmpPos, tmpQuat, tmpScale)
      helioInst.setMatrixAt(i, tmpMat)
    }
    helioInst.instanceMatrix.needsUpdate = true
    group.add(helioInst)
    heliostatMeshes.push(helioInst)

    let canopyTris = 0
    if (l <= 2) {
      const canopyGeom = buildSolarCanopyGeometry(supertrees, boulevardLamps, l as 0 | 1 | 2)
      const canopyMesh = new THREE.Mesh(canopyGeom, canopyMat)
      canopyMesh.name = `mars-solar-canopies-lod${l}`
      canopyMesh.visible = l === 0
      registerAcrossWater(canopyMesh, 'above')
      group.add(canopyMesh)
      canopyMeshes.push(canopyMesh)
      canopyTris = (canopyGeom.index?.count ?? 0) / 3
    } else {
      canopyMeshes.push(null)
    }

    const solidTris = (solidGeom.index?.count ?? 0) / 3
    const helioTris = ((helioGeom.index?.count ?? 0) / 3) * heliostats.length
    trianglesByLod[l] = Math.round(solidTris + helioTris + canopyTris)
  }

  // 6. Attach solid Rapier colliders on Supertree bases (and inner-row heliostat pedestals).
  const colliders: RAPIER.Collider[] = []
  const colliderLocalOffsets: Array<{ lx: number; ly: number; lz: number }> = []
  const physicsWorld = opts.world ?? null
  if (physicsWorld) {
    for (const tree of supertrees) {
      const halfH = 6.5
      const ly = tree.ly + halfH - 2.0
      const desc = RAPIER.ColliderDesc.cylinder(halfH, tree.trunkBaseRadius * 1.15)
        .setTranslation(cx + tree.lx, cy + ly, cz + tree.lz)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      colliders.push(physicsWorld.createCollider(desc))
      colliderLocalOffsets.push({ lx: tree.lx, ly, lz: tree.lz })
    }
    for (const lamp of boulevardLamps) {
      const halfH = 2.6
      const ly = lamp.ly + halfH - 0.6
      const desc = RAPIER.ColliderDesc.cylinder(halfH, 0.42)
        .setTranslation(cx + lamp.lx, cy + ly, cz + lamp.lz)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
      colliders.push(physicsWorld.createCollider(desc))
      colliderLocalOffsets.push({ lx: lamp.lx, ly, lz: lamp.lz })
    }
  }

  const lodField = new LodField(supertreesLodKind, 1)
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

    const distCenter = Math.hypot(camPos.x - wx, camPos.z - wz)
    const edgeDist = Math.hypot(Math.max(0, distCenter - 165), camPos.y - (cy + 16))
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
      heliostatMeshes[l].visible = l === level && heliostats.length > 0
      const cm = canopyMeshes[l]
      if (cm) cm.visible = l === level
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
    for (const m of heliostatMeshes) m.geometry.dispose()
    for (const m of canopyMeshes) {
      if (!m) continue
      unregisterAcrossWater(m)
      m.geometry.dispose()
    }
    solidMat.dispose()
    heliostatMat.dispose()
    canopyMat.dispose()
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
      instanceCounts: {
        supertrees: supertrees.length,
        heliostats: heliostats.length,
        boulevardLamps: boulevardLamps.length,
      },
      colliderCount: colliders.length,
      transparentMeshCount: canopyMeshes.filter(Boolean).length,
    },
    placements: {
      supertrees: supertrees.map(t => ({
        x: t.wx,
        y: t.wy,
        z: t.wz,
        height: t.height,
        trunkBaseRadius: t.trunkBaseRadius,
        canopyRadius: t.canopyRadius,
      })),
      heliostats: heliostats.map(({ x, y, z, radius, angle }) => ({ x, y, z, radius, angle })),
      boulevardLamps: boulevardLamps.map(l => ({ x: l.wx, y: l.wy, z: l.wz, height: l.height })),
    },
  }
}
