/**
 * Indoor Forest Valley, Terraced Civic Plaza, and Luminous Rain-Light Vortex (#2086).
 *
 * Centerpiece interior of the Mars Metropolis Grand Conservatory, inspired by
 * Singapore's Jewel Changi Rain Vortex & Forest Valley, Gardens by the Bay Cloud Forest,
 * and the MIT Redwood Forest:
 *  - Sunken turquoise reflecting basin (`r = 14 m`, gentle drive-out walls so no vehicle traps)
 *  - Circular drivable civic promenade deck (`r = 15.2..35.0 m`, widening to `47.6 m` at cardinal portals)
 *  - 4 diagonal quadrant botanical terrace zones with:
 *      * Tier 1 planter terraces (`r = 34.8..38.0 m`)
 *      * Tier 2 drivable scenic overlook gallery (`r = 38.0..44.0 m`, `y = 4.4 m`) with gentle
 *        drive-through UP and DOWN curved ramps (`slope <= 0.36 < MAX_DRIVABLE_RAMP_TAN`)
 *      * Tier 3 high cloud-forest terraces (`r = 44.2..49.0 m`, `y = 6.2..9.4 m`)
 *  - Procedural Redwood & Cloud-Forest canopy trees, arching giant fern fronds, cascading vines,
 *    and subtle dusk understory lantern blossoms (100% procedural geometry + backlit TSL shader)
 *  - Central catenoid Luminous Rain-Light Vortex descending 36 m from the skylight oculus into
 *    the reflecting basin, animated purely in TSL (zero CPU particle allocs, zero bitmaps)
 */
import * as THREE from 'three/webgpu'
import {
  abs,
  attribute,
  cameraPosition,
  clamp,
  cos,
  dot,
  float,
  mix,
  normalView,
  normalWorld,
  positionLocal,
  positionViewDirection,
  positionWorld,
  pow,
  sin,
  smoothstep,
  vec3,
} from 'three/tsl'
import { archRng, MAX_DRIVABLE_RAMP_TAN, range } from '../grammar'
import { SPACE_BASE_FINISH, SPACE_BASE_PARTS } from '../meshBuilder'
import type { UniformFloat } from '../biosphereFx'
import { applyCurve } from '../../curve'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { useAdaptiveRoughEnvironment } from '../../terrain/vegBlend'
import { applySpaceBaseNightFloor } from '../spaceBaseNightFloor'
import { showroomLights } from '../../../vehicles/skins/showroomLights'

export type ConservatoryLod = 0 | 1 | 2 | 3

export type Vec3Tuple = readonly [number, number, number]

/** Shared architectural metrics for the Grand Conservatory and indoor Forest Valley. */
export const CONSERVATORY_METRICS = {
  domeRadius: 50.0,
  domeHeight: 36.0,
  oculusRadius: 7.6,
  basinRadius: 14.0,
  basinRimOuter: 15.2,
  basinWaterY: -0.32,
  basinFloorY: -1.30,
  basinFlatRadius: 7.6,
  promenadeOuter: 47.6,
  portalCount: 4,
  portalHalfAngle: 0.235, // ~13.46 deg; leaves >= 16.3 m clear width even at r = 35 m
  portalClearWidth: 16.4, // >= 14.0 m required
  portalCrownHeight: 12.0, // >= 9.5 m required across the entire 14.0 m drive lane
  portalJambHeight: 7.6,
  tier1Inner: 34.8,
  tier1Outer: 38.0,
  tier1Height: 2.1,
  overlookInner: 38.0,
  overlookOuter: 44.0,
  overlookHeight: 4.4,
  overlookRampAngle: 0.36,
  tier3AInner: 44.2,
  tier3AOuter: 46.8,
  tier3AHeight: 6.2,
  tier3BInner: 46.2,
  tier3BOuter: 49.0,
  tier3BHeight: 9.4,
  plinthOuter: 56.2,
  approachOuter: 66.0,
} as const

/** Architectural dome height at horizontal radius `r` (`0 <= r <= domeRadius`). */
export function domeHeightAtRadius(r: number): number {
  const { domeRadius, domeHeight, oculusRadius } = CONSERVATORY_METRICS
  const clamped = Math.max(oculusRadius, Math.min(domeRadius, r))
  const u = Math.acos(clamped / domeRadius)
  const uTop = Math.acos(oculusRadius / domeRadius)
  const norm = Math.pow(Math.sin(uTop), 0.82)
  return domeHeight * (Math.pow(Math.sin(u), 0.82) / norm)
}

/** Architectural dome radius and height at normalized meridian parameter `t in [0, 1]`. */
export function domeProfileAt(t: number): { readonly r: number; readonly y: number; readonly nx: number; readonly ny: number } {
  const { domeRadius, domeHeight, oculusRadius } = CONSERVATORY_METRICS
  const uTop = Math.acos(oculusRadius / domeRadius)
  const tc = Math.max(0, Math.min(1, t))
  const u = tc * uTop
  const cosU = Math.cos(u)
  const sinU = Math.sin(u)
  const norm = Math.pow(Math.sin(uTop), 0.82)
  const r = domeRadius * cosU
  const y = domeHeight * (Math.pow(Math.max(0, sinU), 0.82) / norm)
  // Analytic outward unit normal in (r, y) cross-section.
  const dr = -domeRadius * sinU
  const dy = sinU > 1e-4 ? (domeHeight / norm) * 0.82 * Math.pow(sinU, -0.18) * cosU : domeHeight * 8
  const len = Math.hypot(dy, -dr) || 1
  return { r, y, nx: dy / len, ny: -dr / len }
}

/** Portal arch ceiling height at signed lateral offset `s` from portal centerline. */
export function portalArchHeightAtOffset(offset: number): number {
  const half = CONSERVATORY_METRICS.portalClearWidth * 0.5
  const u = Math.min(1, Math.abs(offset) / half)
  const archSpan = CONSERVATORY_METRICS.portalCrownHeight - CONSERVATORY_METRICS.portalJambHeight
  return CONSERVATORY_METRICS.portalJambHeight + archSpan * Math.pow(Math.max(0, 1 - u * u), 0.45)
}

/** Lookup packed `SPACE_BASE_PARTS` role indices dynamically so `aPaint` matches `createSpaceBaseSolidMaterial`. */
function findPartIndex(pred: (p: (typeof SPACE_BASE_PARTS)[number]) => boolean): number {
  const idx = SPACE_BASE_PARTS.findIndex(pred)
  return idx >= 0 ? idx : 0
}

export const CONSERVATORY_PARTS = {
  shell: findPartIndex(p => p.finish === SPACE_BASE_FINISH.shell),
  deck: findPartIndex(p => p.finish === SPACE_BASE_FINISH.concrete),
  trim: findPartIndex(p => p.finish === SPACE_BASE_FINISH.trim),
  accent: findPartIndex(p => p.finish === SPACE_BASE_FINISH.plain && p.surface[1] >= 0.30),
  glow: findPartIndex(p => p.surface[2] > 1.0 && p.surface[2] < 1.2),
  blossom: findPartIndex(p => p.surface[2] > 1.2),
  soil: findPartIndex(p => p.finish === SPACE_BASE_FINISH.plain && p.surface[0] >= 0.88),
  foliage: findPartIndex(p => p.surface[2] === 0.14),
} as const

export interface PaintSpec {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly part: number
}

const _tmpColor = new THREE.Color()

/** Encode an sRGB hex colour + `SPACE_BASE_PARTS` index into the sqrt-linear Uint8 `aPaint` tuple. */
export function makePaint(hex: string, part: number): PaintSpec {
  _tmpColor.set(hex)
  return {
    r: Math.round(Math.sqrt(Math.max(0, Math.min(1, _tmpColor.r))) * 255),
    g: Math.round(Math.sqrt(Math.max(0, Math.min(1, _tmpColor.g))) * 255),
    b: Math.round(Math.sqrt(Math.max(0, Math.min(1, _tmpColor.b))) * 255),
    part,
  }
}

/** Curated Mars Protopian Solarpunk Conservatory architectural palette (matching Vision Board plates). */
export const CONSERVATORY_PALETTE = {
  alabaster: makePaint('#efe9de', CONSERVATORY_PARTS.shell),
  alabasterShade: makePaint('#d6cdbe', CONSERVATORY_PARTS.shell),
  titanium: makePaint('#b8bec4', CONSERVATORY_PARTS.trim),
  titaniumDark: makePaint('#6b727a', CONSERVATORY_PARTS.trim),
  champagneMetal: makePaint('#d2b48a', CONSERVATORY_PARTS.accent),
  sandstoneWarm: makePaint('#c47d56', CONSERVATORY_PARTS.shell),
  sandstoneDeep: makePaint('#97583a', CONSERVATORY_PARTS.shell),
  travertine: makePaint('#dfd2be', CONSERVATORY_PARTS.deck),
  travertineInlay: makePaint('#c2b29b', CONSERVATORY_PARTS.deck),
  basinStone: makePaint('#6d9799', CONSERVATORY_PARTS.deck),
  timberWarm: makePaint('#8f5d3b', CONSERVATORY_PARTS.shell),
  timberDark: makePaint('#664128', CONSERVATORY_PARTS.shell),
  soilRich: makePaint('#3f2c1f', CONSERVATORY_PARTS.soil),
  barkRedwood: makePaint('#5c3826', CONSERVATORY_PARTS.soil),
  barkHighlight: makePaint('#7a4d34', CONSERVATORY_PARTS.soil),
  amberGlow: makePaint('#ffbe6b', CONSERVATORY_PARTS.glow),
  warmWhiteGlow: makePaint('#fff0d1', CONSERVATORY_PARTS.glow),
  cyanGlow: makePaint('#6ff4e8', CONSERVATORY_PARTS.glow),
  emeraldBlossom: makePaint('#64f2b8', CONSERVATORY_PARTS.blossom),
} as const

/** Indexed geometry collector for opaque `aPaint` conservatory architecture. */
export class SolidBuilder {
  readonly pos: number[] = []
  readonly norm: number[] = []
  readonly paint: number[] = []
  readonly idx: number[] = []

  addVertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, p: PaintSpec): number {
    const id = this.pos.length / 3
    this.pos.push(x, y, z)
    this.norm.push(nx, ny, nz)
    this.paint.push(p.r, p.g, p.b, p.part)
    return id
  }

  addTri(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, p: PaintSpec, customNormals?: readonly [Vec3Tuple, Vec3Tuple, Vec3Tuple]): void {
    let n0: Vec3Tuple, n1: Vec3Tuple, n2: Vec3Tuple
    if (customNormals) {
      ;[n0, n1, n2] = customNormals
    } else {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
      const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
      const nx = uy * vz - uz * vy
      const ny = uz * vx - ux * vz
      const nz = ux * vy - uy * vx
      const len = Math.hypot(nx, ny, nz) || 1
      n0 = n1 = n2 = [nx / len, ny / len, nz / len]
    }
    const i0 = this.addVertex(a[0], a[1], a[2], n0[0], n0[1], n0[2], p)
    const i1 = this.addVertex(b[0], b[1], b[2], n1[0], n1[1], n1[2], p)
    const i2 = this.addVertex(c[0], c[1], c[2], n2[0], n2[1], n2[2], p)
    this.idx.push(i0, i1, i2)
  }

  addQuad(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, d: Vec3Tuple, p: PaintSpec): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2]
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const nx = uy * vz - uz * vy
    const ny = uz * vx - ux * vz
    const nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    const n: Vec3Tuple = [nx / len, ny / len, nz / len]
    const i0 = this.addVertex(a[0], a[1], a[2], n[0], n[1], n[2], p)
    const i1 = this.addVertex(b[0], b[1], b[2], n[0], n[1], n[2], p)
    const i2 = this.addVertex(c[0], c[1], c[2], n[0], n[1], n[2], p)
    const i3 = this.addVertex(d[0], d[1], d[2], n[0], n[1], n[2], p)
    this.idx.push(i0, i1, i2, i0, i2, i3)
  }

  /** Emit a smooth-normal tapered cylinder or fluted trunk segment with optional base flare. */
  addTaperedCylinder(
    cx: number,
    y0: number,
    cz: number,
    r0: number,
    r1: number,
    height: number,
    sides: number,
    p0: PaintSpec,
    p1: PaintSpec = p0,
    fluteAmp = 0,
    tiltX = 0,
    tiltZ = 0,
  ): void {
    const base = this.pos.length / 3
    for (let ring = 0; ring <= 1; ring++) {
      const y = ring === 0 ? y0 : y0 + height
      const rad = ring === 0 ? r0 : r1
      const ox = ring === 0 ? cx : cx + tiltX
      const oz = ring === 0 ? cz : cz + tiltZ
      const paint = ring === 0 ? p0 : p1
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * Math.PI * 2
        const flute = fluteAmp > 0 ? 1 + fluteAmp * Math.cos(a * 6) * (ring === 0 ? 1 : 0.25) : 1
        const ca = Math.cos(a), sa = Math.sin(a)
        const x = ox + ca * rad * flute
        const z = oz + sa * rad * flute
        const slopeN = (r0 - r1) / Math.max(height, 0.1)
        const nLen = Math.hypot(ca, slopeN, sa) || 1
        this.addVertex(x, y, z, ca / nLen, slopeN / nLen, sa / nLen, paint)
      }
    }
    const stride = sides + 1
    for (let i = 0; i < sides; i++) {
      const a = base + i
      const b = a + 1
      const c = a + stride
      const d = c + 1
      this.idx.push(a, c, b, b, c, d)
    }
  }

  /** Sweep a crisp machined beveled rib along a 3D spine (shared normals along length, split at beveled edges). */
  addBeveledSweep(
    spine: readonly Vec3Tuple[],
    outwardDirs: readonly Vec3Tuple[],
    halfWidth: readonly number[],
    halfDepth: readonly number[],
    primaryPaint: PaintSpec,
    bevelPaint: PaintSpec,
    beveled: boolean,
  ): void {
    if (spine.length < 2) return
    // Cross-section profile in (side, outward) coordinates:
    // Beveled 6-sided chamfered beam at LOD0/LOD1, crisp 4-sided beam at LOD2/LOD3.
    const profile: readonly [number, number][] = beveled
      ? [
          [-1.0, -0.72],
          [-0.72, -1.0],
          [0.72, -1.0],
          [1.0, -0.72],
          [1.0, 0.72],
          [0.72, 1.0],
          [-0.72, 1.0],
          [-1.0, 0.72],
        ]
      : [
          [-1.0, -1.0],
          [1.0, -1.0],
          [1.0, 1.0],
          [-1.0, 1.0],
        ]

    const rings: Vec3Tuple[][] = []
    for (let i = 0; i < spine.length; i++) {
      const p = spine[i]
      const prev = spine[Math.max(0, i - 1)]
      const next = spine[Math.min(spine.length - 1, i + 1)]
      let tx = next[0] - prev[0], ty = next[1] - prev[1], tz = next[2] - prev[2]
      const tLen = Math.hypot(tx, ty, tz) || 1
      tx /= tLen; ty /= tLen; tz /= tLen

      // Orthonormalize outward direction against tangent
      const rawOut = outwardDirs[i]
      const dotTO = rawOut[0] * tx + rawOut[1] * ty + rawOut[2] * tz
      let ox = rawOut[0] - tx * dotTO
      let oy = rawOut[1] - ty * dotTO
      let oz = rawOut[2] - tz * dotTO
      let oLen = Math.hypot(ox, oy, oz)
      if (oLen < 1e-4) {
        ox = 0; oy = 1; oz = 0
        oLen = 1
      } else {
        ox /= oLen; oy /= oLen; oz /= oLen
      }
      // side = normalize(outward x tangent)
      let sx = oy * tz - oz * ty
      let sy = oz * tx - ox * tz
      let sz = ox * ty - oy * tx
      const sLen = Math.hypot(sx, sy, sz) || 1
      sx /= sLen; sy /= sLen; sz /= sLen

      const w = halfWidth[i]
      const d = halfDepth[i]
      const ring: Vec3Tuple[] = []
      for (const [pu, pv] of profile) {
        ring.push([
          p[0] + sx * (pu * w) + ox * (pv * d),
          p[1] + sy * (pu * w) + oy * (pv * d),
          p[2] + sz * (pu * w) + oz * (pv * d),
        ])
      }
      rings.push(ring)
    }

    const sides = profile.length
    for (let f = 0; f < sides; f++) {
      const fNext = (f + 1) % sides
      const isBevelFace = beveled && (f % 2 === 0)
      const facePaint = isBevelFace ? bevelPaint : primaryPaint
      for (let i = 0; i < rings.length - 1; i++) {
        this.addQuad(rings[i][f], rings[i][fNext], rings[i + 1][fNext], rings[i + 1][f], facePaint)
      }
    }
  }

  toGeometry(): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry()
    const vCount = this.pos.length / 3
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3))
    geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.norm), 3))
    geom.setAttribute('aPaint', new THREE.BufferAttribute(new Uint8Array(this.paint), 4, true))
    const indexArr = vCount <= 65535 ? new Uint16Array(this.idx) : new Uint32Array(this.idx)
    geom.setIndex(new THREE.BufferAttribute(indexArr, 1))
    geom.computeBoundingBox()
    geom.computeBoundingSphere()
    return geom
  }
}

/** Indexed geometry collector for opaque backlit procedural botanical foliage (1 draw call). */
export class FoliageBuilder {
  readonly pos: number[] = []
  readonly norm: number[] = []
  readonly col: number[] = []
  /** vec4(swayPhase, swayAmp, backlitWeight, duskGlowWeight) */
  readonly meta: number[] = []
  readonly idx: number[] = []

  addVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    r: number,
    g: number,
    b: number,
    phase: number,
    swayAmp: number,
    backlit: number,
    glow: number,
  ): number {
    // Keep every procedural branch/frond tip strictly inside the crystal dome envelope.
    let vx = x, vy = y, vz = z
    const horizR = Math.hypot(vx, vz)
    if (horizR > 48.4) {
      const s = 48.4 / horizR
      vx *= s
      vz *= s
    }
    const clampedR = Math.hypot(vx, vz)
    if (clampedR > CONSERVATORY_METRICS.oculusRadius + 0.5) {
      const maxDomeY = domeHeightAtRadius(Math.min(CONSERVATORY_METRICS.domeRadius - 0.5, clampedR + 0.6)) - 0.65
      if (vy > maxDomeY) vy = maxDomeY
    }
    const id = this.pos.length / 3
    this.pos.push(vx, vy, vz)
    this.norm.push(nx, ny, nz)
    this.col.push(r, g, b)
    this.meta.push(phase, swayAmp, backlit, glow)
    return id
  }

  /** Add a graceful curved arching giant fern / palm frond with smooth shared normals. */
  addArchedFrond(
    ox: number,
    oy: number,
    oz: number,
    dirX: number,
    dirZ: number,
    length: number,
    width: number,
    rise: number,
    droop: number,
    segs: number,
    phase: number,
    hueShift: number,
    glowTip = 0,
  ): void {
    const sx = -dirZ
    const sz = dirX
    const baseR = 0.08 + hueShift * 0.04
    const baseG = 0.28 + hueShift * 0.06
    const baseB = 0.11 + hueShift * 0.02
    const tipR = 0.26 + hueShift * 0.08
    const tipG = 0.56 + hueShift * 0.07
    const tipB = 0.15 + hueShift * 0.03

    const startIdx = this.pos.length / 3
    // Root vertex
    this.addVertex(ox, oy, oz, 0, 1, 0, baseR, baseG, baseB, phase, 0.0, 0.2, 0)

    for (let s = 1; s < segs; s++) {
      const t = s / segs
      const dist = length * t
      const archY = oy + rise * Math.sin(t * Math.PI * 0.85) - droop * t * t
      const w = width * Math.sin(Math.pow(t, 0.72) * Math.PI)
      const cx = ox + dirX * dist
      const cz = oz + dirZ * dist
      // Slight V-fold along frond midrib for organic 3D light catch
      const lift = w * 0.18
      const dArch = rise * Math.PI * 0.85 * Math.cos(t * Math.PI * 0.85) - 2 * droop * t
      const slopeLen = Math.hypot(length, dArch) || 1
      const ny = length / slopeLen
      const nr = -dArch / slopeLen
      const cr = baseR + (tipR - baseR) * t
      const cg = baseG + (tipG - baseG) * t
      const cb = baseB + (tipB - baseB) * t
      const sway = t * t * 0.14 * Math.min(2.2, length * 0.35)
      const backlit = 0.35 + 0.55 * t
      const glow = glowTip * t * t

      // Left edge
      const lnx = nr * dirX - sx * 0.22
      const lny = ny
      const lnz = nr * dirZ - sz * 0.22
      const lLen = Math.hypot(lnx, lny, lnz) || 1
      this.addVertex(cx - sx * w, archY + lift, cz - sz * w, lnx / lLen, lny / lLen, lnz / lLen, cr, cg, cb, phase, sway, backlit, glow)

      // Right edge
      const rnx = nr * dirX + sx * 0.22
      const rny = ny
      const rnz = nr * dirZ + sz * 0.22
      const rLen = Math.hypot(rnx, rny, rnz) || 1
      this.addVertex(cx + sx * w, archY + lift, cz + sz * w, rnx / rLen, rny / rLen, rnz / rLen, cr, cg, cb, phase, sway, backlit, glow)
    }

    // Tip vertex
    const tipDist = length
    const tipY = oy + rise * Math.sin(Math.PI * 0.85) - droop
    const tipSway = 0.18 * Math.min(2.2, length * 0.35)
    this.addVertex(
      ox + dirX * tipDist,
      tipY,
      oz + dirZ * tipDist,
      dirX * 0.35,
      0.88,
      dirZ * 0.35,
      tipR,
      tipG,
      tipB,
      phase,
      tipSway,
      0.95,
      glowTip,
    )

    // Root triangle
    this.idx.push(startIdx, startIdx + 1, startIdx + 2)
    // Mid ribbon quads
    for (let s = 1; s < segs - 1; s++) {
      const a = startIdx + 1 + (s - 1) * 2
      const b = a + 1
      const c = a + 2
      const d = a + 3
      this.idx.push(a, c, b, b, c, d)
    }
    // Tip triangle
    const lastPair = startIdx + 1 + (segs - 2) * 2
    const tipIdx = lastPair + 2
    this.idx.push(lastPair, tipIdx, lastPair + 1)
  }

  /** Add a layered smooth organic canopy umbrella/cloud crown (no boxy blobs!). */
  addCanopyTier(
    cx: number,
    cy: number,
    cz: number,
    radius: number,
    height: number,
    radialSegs: number,
    rings: number,
    phase: number,
    hueShift: number,
    seed: number,
  ): void {
    const startIdx = this.pos.length / 3
    const darkR = 0.06 + hueShift * 0.03
    const darkG = 0.24 + hueShift * 0.05
    const darkB = 0.10 + hueShift * 0.02
    const sunR = 0.20 + hueShift * 0.07
    const sunG = 0.50 + hueShift * 0.08
    const sunB = 0.14 + hueShift * 0.03

    for (let ir = 0; ir <= rings; ir++) {
      const v = ir / rings
      // Sculpted umbrella crown: tucked underside -> flared lobed skirt -> softly domed top
      const angleV = v * Math.PI * 0.88
      const sinV = Math.sin(angleV)
      const cosV = Math.cos(angleV)
      const ringR = radius * (0.14 + 0.86 * Math.pow(sinV, 0.72))
      const ringY = cy + height * (0.45 - 0.55 * cosV)
      for (let is = 0; is <= radialSegs; is++) {
        const a = (is / radialSegs) * Math.PI * 2
        // Organic botanical crown lobing (continuous harmonic modulation, smooth normals)
        const lobe =
          1 +
          0.14 * Math.sin(a * 5 + seed * 1.7) * sinV +
          0.08 * Math.cos(a * 8 - seed * 2.3) * sinV
        const ca = Math.cos(a), sa = Math.sin(a)
        const x = cx + ca * ringR * lobe
        const z = cz + sa * ringR * lobe
        const y = ringY + 0.18 * height * Math.sin(a * 3 + seed) * sinV * (1 - v * 0.4)
        const nx = ca * sinV
        const ny = Math.max(-0.35, -cosV * 0.8 + 0.45)
        const nz = sa * sinV
        const nLen = Math.hypot(nx, ny, nz) || 1
        const lit = Math.max(0, Math.min(1, v * 0.85 + 0.15 * lobe))
        const r = darkR + (sunR - darkR) * lit
        const g = darkG + (sunG - darkG) * lit
        const b = darkB + (sunB - darkB) * lit
        const sway = (0.2 + 0.8 * sinV) * 0.14 * Math.min(1.6, radius * 0.25)
        const backlit = 0.25 + 0.7 * lit
        this.addVertex(x, y, z, nx / nLen, ny / nLen, nz / nLen, r, g, b, phase + a * 0.2, sway, backlit, 0)
      }
    }

    const stride = radialSegs + 1
    for (let ir = 0; ir < rings; ir++) {
      for (let is = 0; is < radialSegs; is++) {
        const a = startIdx + ir * stride + is
        const b = a + 1
        const c = a + stride
        const d = c + 1
        this.idx.push(a, c, b, b, c, d)
      }
    }
  }

  toGeometry(): THREE.BufferGeometry | null {
    if (this.idx.length === 0) return null
    const geom = new THREE.BufferGeometry()
    const vCount = this.pos.length / 3
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3))
    geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.norm), 3))
    geom.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3))
    geom.setAttribute('aFoliage', new THREE.BufferAttribute(new Float32Array(this.meta), 4))
    const indexArr = vCount <= 65535 ? new Uint16Array(this.idx) : new Uint32Array(this.idx)
    geom.setIndex(new THREE.BufferAttribute(indexArr, 1))
    geom.computeBoundingBox()
    geom.computeBoundingSphere()
    return geom
  }
}

/** Indexed geometry collector for the translucent animated Rain-Light Vortex + Reflecting Basin (1 draw call). */
export class VortexBuilder {
  readonly pos: number[] = []
  readonly norm: number[] = []
  /** vec4(uAngle, vFlow, layerKind, radialNorm): layerKind 0=outer funnel, 1=inner mist core, 2=basin water */
  readonly meta: number[] = []
  readonly idx: number[] = []

  addVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    uAngle: number,
    vFlow: number,
    layerKind: number,
    radialNorm: number,
  ): number {
    const id = this.pos.length / 3
    this.pos.push(x, y, z)
    this.norm.push(nx, ny, nz)
    this.meta.push(uAngle, vFlow, layerKind, radialNorm)
    return id
  }

  toGeometry(): THREE.BufferGeometry | null {
    if (this.idx.length === 0) return null
    const geom = new THREE.BufferGeometry()
    const vCount = this.pos.length / 3
    geom.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3))
    geom.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.norm), 3))
    geom.setAttribute('aVortex', new THREE.BufferAttribute(new Float32Array(this.meta), 4))
    const indexArr = vCount <= 65535 ? new Uint16Array(this.idx) : new Uint32Array(this.idx)
    geom.setIndex(new THREE.BufferAttribute(indexArr, 1))
    geom.computeBoundingBox()
    geom.computeBoundingSphere()
    return geom
  }
}

/** Pure triangle mesh collider accumulator split cleanly by physics surface role, with watertight vertex welding. */
export class ColliderAccumulator {
  readonly roadPos: number[] = []
  readonly roadIdx: number[] = []
  readonly wallPos: number[] = []
  readonly wallIdx: number[] = []
  readonly guardPos: number[] = []
  readonly guardIdx: number[] = []
  readonly shellPos: number[] = []
  readonly shellIdx: number[] = []

  private readonly roadWeld = new Map<string, number>()
  private readonly wallWeld = new Map<string, number>()
  private readonly guardWeld = new Map<string, number>()
  private readonly shellWeld = new Map<string, number>()

  private vertex(pos: number[], map: Map<string, number>, p: Vec3Tuple): number {
    // Weld within 0.1 mm so FIX_INTERNAL_EDGES shares exact indices across radial and longitudinal seams.
    const key = `${Math.round(p[0] * 10000)},${Math.round(p[1] * 10000)},${Math.round(p[2] * 10000)}`
    const existing = map.get(key)
    if (existing !== undefined) return existing
    const id = pos.length / 3
    pos.push(p[0], p[1], p[2])
    map.set(key, id)
    return id
  }

  private pushQuad(
    pos: number[],
    idx: number[],
    map: Map<string, number>,
    a: Vec3Tuple,
    b: Vec3Tuple,
    c: Vec3Tuple,
    d: Vec3Tuple,
  ): void {
    const i0 = this.vertex(pos, map, a)
    const i1 = this.vertex(pos, map, b)
    const i2 = this.vertex(pos, map, c)
    const i3 = this.vertex(pos, map, d)
    if (i0 !== i1 && i1 !== i2 && i2 !== i0) idx.push(i0, i1, i2)
    if (i0 !== i2 && i2 !== i3 && i3 !== i0) idx.push(i0, i2, i3)
  }

  addRoadQuad(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, d: Vec3Tuple): void {
    // Guarantee upward (+Y) normal so FIX_INTERNAL_EDGES road trimeshes never reject wheels from above.
    const ux = b[0] - a[0], uz = b[2] - a[2]
    const vx = c[0] - a[0], vz = c[2] - a[2]
    const ny = uz * vx - ux * vz
    if (ny < 0) {
      this.pushQuad(this.roadPos, this.roadIdx, this.roadWeld, a, d, c, b)
    } else {
      this.pushQuad(this.roadPos, this.roadIdx, this.roadWeld, a, b, c, d)
    }
  }

  addWallQuad(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, d: Vec3Tuple): void {
    this.pushQuad(this.wallPos, this.wallIdx, this.wallWeld, a, b, c, d)
  }

  addGuardQuad(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, d: Vec3Tuple): void {
    this.pushQuad(this.guardPos, this.guardIdx, this.guardWeld, a, b, c, d)
  }

  addShellQuad(a: Vec3Tuple, b: Vec3Tuple, c: Vec3Tuple, d: Vec3Tuple): void {
    this.pushQuad(this.shellPos, this.shellIdx, this.shellWeld, a, b, c, d)
  }
}

export interface RampSlopeSpec {
  readonly name: string
  readonly width: number
  readonly rise: number
  readonly run: number
  readonly maxSlopeTan: number
}

/** Smooth C1 ramp profile (0 at u=0, 1 at u=1) with gentle 12% entry/exit fillets and low peak slope (~1.13x avg). */
export function rampEase(u: number): number {
  const t = Math.max(0, Math.min(1, u))
  const f = 0.12
  // Piecewise quadratic-linear-quadratic with continuous derivative:
  // slope in middle = 1 / (1 - f) ~= 1.1364
  const midSlope = 1 / (1 - f)
  if (t < f) return 0.5 * (midSlope / f) * t * t
  if (t > 1 - f) {
    const s = 1 - t
    return 1 - 0.5 * (midSlope / f) * s * s
  }
  return 0.5 * midSlope * f + midSlope * (t - f)
}

/** Derivative of `rampEase(u)` for exact slope verification. */
export function rampEaseDerivative(u: number): number {
  const t = Math.max(0, Math.min(1, u))
  const f = 0.12
  const midSlope = 1 / (1 - f)
  if (t < f) return (midSlope / f) * t
  if (t > 1 - f) return (midSlope / f) * (1 - t)
  return midSlope
}

/**
 * Overlook elevation along a quadrant arc `u in [0, 1]` (`a0` to `a1`):
 * smooth ramp up -> level scenic 2nd-level overlook balcony -> smooth ramp down.
 */
export function overlookHeightAtFraction(u: number): number {
  const M = CONSERVATORY_METRICS
  const quadrantSpan = Math.PI * 0.5 - 2 * M.portalHalfAngle
  const rampFrac = M.overlookRampAngle / quadrantSpan
  if (u <= rampFrac) return M.overlookHeight * rampEase(u / rampFrac)
  if (u >= 1 - rampFrac) return M.overlookHeight * rampEase((1 - u) / rampFrac)
  return M.overlookHeight
}

/**
 * Pure procedural TSL backlit botanical foliage material:
 *  - Subtle vertex-shader canopy breath/sway (zero CPU loop, zero bitmaps)
 *  - Golden-emerald subsurface sunlight translucency (#430 art style)
 *  - Warm dusk interior uplift + restrained understory blossom luminescence
 *  - Shared scene atmosphere fog + `applyCurve`
 */
export function createConservatoryFoliageMaterial(
  clock: UniformFloat,
  night: UniformFloat,
): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({
    side: THREE.DoubleSide,
  })
  mat.name = 'mars-conservatory-foliage'
  mat.shadowSide = THREE.FrontSide
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'underwater'
  useAdaptiveRoughEnvironment(mat, 0.78)

  const leafColor = attribute('color', 'vec3')
  const meta = attribute('aFoliage', 'vec4') // phase, swayAmp, backlitWeight, glowWeight
  const phase = meta.x
  const swayAmp = meta.y
  const backlitWeight = meta.z
  const glowWeight = meta.w

  // Gentle indoor conservatory air-current sway driven purely in vertex shader.
  const waveA = sin(clock.mul(1.15).add(phase).add(positionLocal.x.mul(0.18)))
  const waveB = cos(clock.mul(0.82).add(phase.mul(1.7)).add(positionLocal.z.mul(0.21)))
  const swayOffset = vec3(waveA.mul(swayAmp), waveB.mul(swayAmp.mul(0.35)), waveB.mul(swayAmp.mul(0.85)))
  mat.positionNode = positionLocal.add(swayOffset)

  // Backlit golden-green subsurface glow when sun shines through the conservatory glass.
  const viewWorld = cameraPosition.sub(positionWorld).normalize()
  const viewDir = positionViewDirection.normalize()
  const sunDir = showroomLights.sunDir
  const backDot = clamp(dot(viewWorld.negate(), sunDir), 0.0, 1.0)
  const rimDot = pow(float(1.0).sub(clamp(abs(dot(normalView.normalize(), viewDir)), 0.0, 1.0)), 1.8)
  const daylight = float(1.0).sub(clamp(night, 0.0, 1.0))
  const sunTranslucency = pow(backDot, 2.2).mul(0.55).add(rimDot.mul(0.28)).mul(backlitWeight).mul(daylight)
  const backlitTint = vec3(0.46, 0.74, 0.16).mul(sunTranslucency)

  // Subtle warm amber terrace bounce + restrained dusk bioluminescent understory buds.
  const duskMix = clamp(night, 0.0, 1.0)
  const pavilionWarmth = vec3(0.28, 0.19, 0.07).mul(duskMix.mul(0.42)).mul(clamp(float(1.0).sub(normalWorld.y.mul(0.6)), 0.25, 1.0))
  const budPulse = sin(clock.mul(1.4).add(phase.mul(3.1))).mul(0.22).add(0.78)
  const budGlow = vec3(0.32, 0.92, 0.68).mul(glowWeight).mul(budPulse).mul(mix(float(0.18), float(1.15), duskMix))

  mat.colorNode = skipInNormalsPrePass(leafColor, vec3(0.2, 0.4, 0.15))
  mat.roughnessNode = skipInNormalsPrePass(float(0.62), float(0.62))
  mat.metalnessNode = skipInNormalsPrePass(float(0.02), float(0.0))
  mat.emissiveNode = skipInNormalsPrePass(backlitTint.add(pavilionWarmth).add(budGlow), vec3(0.0))

  applySpaceBaseNightFloor(mat, leafColor)
  applyCurve(mat)
  return mat
}

/**
 * Pure procedural TSL Rain-Light Vortex & Turquoise Reflecting Basin material:
 *  - Zero CPU particle allocations, zero bitmaps, zero extra texture samplers
 *  - Animated cascading water-curtain ribbons descending 36 m from the oculus (`layerKind = 0`)
 *  - Counter-spiraling luminous mist core (`layerKind = 1`)
 *  - Expanding concentric basin ripples + caustic shimmer + plunge foam collar (`layerKind = 2`)
 *  - Daylight crystal turquoise-white brilliance shifting into emerald-cyan bioluminescent pulse at dusk/night
 *  - NormalBlending + `fog: true` (shared Mira scene atmosphere fog) + `applyCurve`
 */
export function createForestVortexMaterial(
  clock: UniformFloat,
  night: UniformFloat,
): THREE.MeshBasicNodeMaterial {
  const mat = new THREE.MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  })
  mat.name = 'mars-conservatory-vortex'
  mat.forceSinglePass = true
  if (resolvedQualityProfile() === 'mobile') mat.userData.leanFog = 'fx'

  const meta = attribute('aVortex', 'vec4') // uAngle, vFlow (0 bottom .. 1 top), layerKind, radialNorm
  const uAngle = meta.x
  const vFlow = meta.y
  const layerKind = meta.z
  const radialNorm = meta.w

  const isOuterFunnel = layerKind.lessThan(0.5)
  const isInnerMist = layerKind.greaterThanEqual(0.5).and(layerKind.lessThan(1.5))
  const dusk = clamp(night, 0.0, 1.0)

  const ndv = clamp(abs(dot(normalView.normalize(), positionViewDirection.normalize())), 0.0, 1.0)
  const fresnel = pow(float(1.0).sub(ndv), 2.1)

  // --- Layer 0: Outer cascading Jewel Changi Rain Vortex water-curtain ribbons ---
  // Fast falling curtains + gentle helical twist + staggered shimmer harmonics.
  const fallA = sin(uAngle.mul(14.0).add(vFlow.mul(12.0)).add(clock.mul(4.8))).mul(0.5).add(0.5)
  const fallB = cos(uAngle.mul(23.0).sub(vFlow.mul(19.0)).sub(clock.mul(6.4))).mul(0.5).add(0.5)
  const fallC = sin(uAngle.mul(7.0).add(vFlow.mul(28.0)).add(clock.mul(8.2))).mul(0.5).add(0.5)
  const curtain = smoothstep(0.18, 0.90, fallA.mul(0.45).add(fallB.mul(0.35)).add(fallC.mul(0.20)))
  // Mist intensification near the plunge base (vFlow ~ 0) and sunlit lip at the oculus (vFlow ~ 1)
  const plungeMist = smoothstep(0.26, 0.0, vFlow)
  const oculusRim = smoothstep(0.84, 1.0, vFlow)
  const bioPulse = sin(vFlow.mul(6.28318).add(clock.mul(1.35))).mul(0.22).add(0.78)
  const funnelDayCol = mix(vec3(0.42, 0.88, 0.94), vec3(0.94, 0.99, 1.0), clamp(curtain.mul(0.65).add(plungeMist.mul(0.45)).add(fresnel.mul(0.3)), 0.0, 1.0))
  const funnelNightCol = mix(vec3(0.14, 0.84, 0.76), vec3(0.68, 1.0, 0.94), clamp(curtain.mul(0.55).add(plungeMist.mul(0.4)).add(oculusRim.mul(0.35)), 0.0, 1.0))
    .mul(bioPulse.mul(0.45).add(0.95))
  const funnelCol = mix(funnelDayCol, funnelNightCol, dusk)
  const funnelAlpha = clamp(
    curtain.mul(0.34).add(fresnel.mul(0.32)).add(plungeMist.mul(0.26)).add(oculusRim.mul(0.18)).add(0.14),
    0.12,
    0.82,
  )

  // --- Layer 1: Inner counter-spiraling luminous mist veil ---
  const mistA = sin(uAngle.mul(6.0).sub(vFlow.mul(10.0)).add(clock.mul(2.1))).mul(0.5).add(0.5)
  const mistB = cos(uAngle.mul(11.0).add(vFlow.mul(14.0)).sub(clock.mul(2.9))).mul(0.5).add(0.5)
  const mistVeil = smoothstep(0.22, 0.85, mistA.mul(0.58).add(mistB.mul(0.42)))
  const mistFade = smoothstep(0.0, 0.14, vFlow).mul(smoothstep(1.0, 0.82, vFlow))
  const mistCol = mix(vec3(0.68, 0.95, 0.98), vec3(0.34, 0.98, 0.86), dusk).mul(mix(float(1.0), bioPulse.mul(0.4).add(0.9), dusk))
  const mistAlpha = clamp(mistVeil.mul(mistFade).mul(ndv.mul(0.55).add(0.35)).mul(0.38), 0.0, 0.42)

  // --- Layer 2: Sunken turquoise reflecting basin surface with expanding ripples & dusk caustics ---
  const rCoord = radialNorm.mul(CONSERVATORY_METRICS.basinRadius)
  const ringRippleA = sin(rCoord.mul(2.4).sub(clock.mul(3.4))).mul(0.5).add(0.5)
  const ringRippleB = cos(rCoord.mul(4.1).sub(clock.mul(4.9)).add(uAngle.mul(3.0))).mul(0.5).add(0.5)
  const caustics = pow(
    sin(positionLocal.x.mul(0.95).add(clock.mul(1.2))).mul(cos(positionLocal.z.mul(1.05).sub(clock.mul(1.05)))).mul(0.5).add(0.5),
    2.4,
  )
  const splashCollar = smoothstep(0.44, 0.14, radialNorm).mul(smoothstep(0.04, 0.18, radialNorm))
  const edgeCalm = smoothstep(1.0, 0.78, radialNorm)
  const rippleEnergy = ringRippleA.mul(0.58).add(ringRippleB.mul(0.42)).mul(edgeCalm)
  const basinBaseDay = mix(vec3(0.09, 0.46, 0.54), vec3(0.36, 0.86, 0.88), clamp(rippleEnergy.mul(0.55).add(caustics.mul(0.4)), 0.0, 1.0))
  const basinDayCol = mix(basinBaseDay, vec3(0.92, 0.99, 1.0), clamp(splashCollar.mul(0.75).add(fresnel.mul(0.32)), 0.0, 1.0))
  const basinNightCol = mix(vec3(0.05, 0.36, 0.44), vec3(0.28, 0.95, 0.84), clamp(caustics.mul(0.65).add(splashCollar.mul(0.7)).add(rippleEnergy.mul(0.35)), 0.0, 1.0))
    .mul(bioPulse.mul(0.3).add(0.88))
  const basinCol = mix(basinDayCol, basinNightCol, dusk)
  const basinAlpha = clamp(float(0.62).add(splashCollar.mul(0.24)).add(fresnel.mul(0.18)).add(caustics.mul(0.08)), 0.55, 0.92)

  // Gentle vertical micro-shimmer on the basin water and slight breathing on the inner mist.
  const rippleDisp = sin(rCoord.mul(2.4).sub(clock.mul(3.4))).mul(0.032).mul(edgeCalm)
  const vertOffset = isOuterFunnel.select(
    vec3(0, 0, 0),
    isInnerMist.select(vec3(0, 0, 0), vec3(0, rippleDisp, 0)),
  )
  mat.positionNode = positionLocal.add(vertOffset)

  // Subtle world-space vertical gradient so the vortex feels atmospherically anchored in the dome.
  const heightSparkle = smoothstep(0.0, 36.0, positionWorld.y).mul(0.08)
  const chosenCol = isOuterFunnel.select(funnelCol, isInnerMist.select(mistCol, basinCol))
  const chosenAlpha = isOuterFunnel.select(funnelAlpha, isInnerMist.select(mistAlpha, basinAlpha))

  mat.colorNode = chosenCol.add(vec3(heightSparkle))
  mat.opacityNode = chosenAlpha

  applyCurve(mat)
  return mat
}

/**
 * Append the circular drivable promenade deck, sunken reflecting basin, 4 quadrant multi-tier
 * botanical terraces, 2nd-level overlook galleries & gentle curved ramps, botanical canopy trees,
 * giant ferns, and the central Jewel Changi Rain-Light Vortex to the supplied batch builders.
 */
export function appendForestValleyAndVortex(opts: {
  readonly lod: ConservatoryLod
  readonly seed: number
  readonly solid: SolidBuilder
  readonly foliage: FoliageBuilder
  readonly vortex: VortexBuilder
  readonly collider?: ColliderAccumulator
  readonly rampSpecs?: RampSlopeSpec[]
}): void {
  const { lod, seed, solid, foliage, vortex, collider, rampSpecs } = opts
  const M = CONSERVATORY_METRICS
  const P = CONSERVATORY_PALETTE
  const rng = archRng(seed ^ 0x51a7c2d)

  // ---------------------------------------------------------------------------
  // 1. Central Sunken Reflecting Basin + Circular Drivable Promenade (LOD0/LOD1)
  // ---------------------------------------------------------------------------
  if (lod <= 1) {
    const segs = lod === 0 ? 64 : 32
    const pt = (r: number, a: number, y: number): Vec3Tuple => [Math.cos(a) * r, y, Math.sin(a) * r]

    // Watertight center collider cap so the basin origin (0, 0) lies strictly inside a road triangle
    // rather than on a 64-way radial fan vertex singularity.
    collider?.addRoadQuad(
      [-1.5, M.basinFloorY, -1.2],
      [-1.5, M.basinFloorY, 1.8],
      [1.5, M.basinFloorY, 1.8],
      [1.5, M.basinFloorY, -1.2],
    )

    // Basin radial profile (gently sloped drive-out ramp: 1.30 m rise / 7.2 m run = 0.181 <= MAX_DRIVABLE_RAMP_TAN)
    const basinProfile: readonly [number, number, PaintSpec][] = [
      [0.0, M.basinFloorY, P.basinStone],
      [M.basinFlatRadius, M.basinFloorY, P.basinStone],
      [11.2, -0.78, P.basinStone],
      [M.basinRadius, M.basinWaterY + 0.02, P.travertineInlay],
      [M.basinRimOuter, 0.0, P.travertine],
    ]

    for (let i = 0; i < segs; i++) {
      // Offset radial ring seams by half a segment so the 4 cardinal drive-through axes (0, pi/2, pi, 3pi/2)
      // cross straight through quad interiors rather than along a triangle boundary seam.
      const a0 = ((i + 0.5) / segs) * Math.PI * 2
      const a1 = ((i + 1.5) / segs) * Math.PI * 2

      // Basin floor & gentle sloped edge
      for (let k = 0; k < basinProfile.length - 1; k++) {
        const [r0, y0, paint] = basinProfile[k]
        const [r1, y1] = basinProfile[k + 1]
        const q0 = pt(r0, a0, y0)
        const q1 = pt(r1, a0, y1)
        const q2 = pt(r1, a1, y1)
        const q3 = pt(r0, a1, y0)
        if (r0 <= 1e-6) {
          solid.addTri(q0, q2, q1, paint)
        } else {
          solid.addQuad(q0, q3, q2, q1, paint)
        }
        collider?.addRoadQuad(q0, q3, q2, q1)
      }

      // Soft recessed perimeter glow ring around the basin coping rim
      if (lod === 0) {
        const g0 = pt(M.basinRadius + 0.18, a0, -0.14)
        const g1 = pt(M.basinRadius + 0.42, a0, -0.06)
        const g2 = pt(M.basinRadius + 0.42, a1, -0.06)
        const g3 = pt(M.basinRadius + 0.18, a1, -0.14)
        solid.addQuad(g0, g3, g2, g1, P.cyanGlow)
      }

      // Circular drivable promenade deck from basinRimOuter (15.2 m) out to promenadeOuter (47.6 m)
      // Subdivided radially so curved-planet vertex dropping stays ultra-smooth (< 15 m chord rule #1519).
      const promRings = lod === 0
        ? [M.basinRimOuter, 17.0, 23.0, 29.0, 34.8, 41.2, M.promenadeOuter]
        : [M.basinRimOuter, 25.0, 34.8, M.promenadeOuter]

      for (let k = 0; k < promRings.length - 1; k++) {
        const r0 = promRings[k]
        const r1 = promRings[k + 1]
        const isTrimBand = lod === 0 && (k === 0 || k === 2)
        const isGlowRing = lod === 0 && k === 0
        const paint = isTrimBand ? P.travertineInlay : P.travertine
        const p0 = pt(r0, a0, 0)
        const p1 = pt(r1, a0, 0)
        const p2 = pt(r1, a1, 0)
        const p3 = pt(r0, a1, 0)
        solid.addQuad(p0, p3, p2, p1, paint)
        collider?.addRoadQuad(p0, p3, p2, p1)

        // Subtle inset warm amber boulevard guide strip ringing the promenade
        if (isGlowRing) {
          const gr0 = M.basinRimOuter + 1.35
          const gr1 = M.basinRimOuter + 1.62
          solid.addQuad(pt(gr0, a0, 0.015), pt(gr0, a1, 0.015), pt(gr1, a1, 0.015), pt(gr1, a0, 0.015), P.amberGlow)
        }
      }
    }

    // 4 Cardinal luminous guide strips on the promenade leading straight through the portals
    if (lod === 0) {
      for (let p = 0; p < M.portalCount; p++) {
        const ang = p * Math.PI * 0.5
        const ca = Math.cos(ang), sa = Math.sin(ang)
        const sx = -sa, sz = ca
        for (const side of [-5.8, 5.8]) {
          const rStart = M.basinRimOuter + 2.5
          const rEnd = M.promenadeOuter
          const stripW = 0.16
          const q0: Vec3Tuple = [ca * rStart + sx * (side - stripW), 0.018, sa * rStart + sz * (side - stripW)]
          const q1: Vec3Tuple = [ca * rEnd + sx * (side - stripW), 0.018, sa * rEnd + sz * (side - stripW)]
          const q2: Vec3Tuple = [ca * rEnd + sx * (side + stripW), 0.018, sa * rEnd + sz * (side + stripW)]
          const q3: Vec3Tuple = [ca * rStart + sx * (side + stripW), 0.018, sa * rStart + sz * (side + stripW)]
          solid.addQuad(q0, q1, q2, q3, P.amberGlow)
        }
      }
    }

    // Record the reflecting basin drive-out slope for verification
    if (rampSpecs) {
      const basinRise = Math.abs(M.basinFloorY)
      const basinRun = M.basinRimOuter - M.basinFlatRadius
      rampSpecs.push({
        name: 'reflecting-basin-egress',
        width: M.basinRadius * 2,
        rise: basinRise,
        run: basinRun,
        maxSlopeTan: basinRise / basinRun,
      })
    }

    // 4 Sculptural lotus-moss basin islets at diagonal angles (clear of all 4 cardinal sightlines!)
    if (lod === 0) {
      for (let q = 0; q < 4; q++) {
        const ang = (q + 0.5) * Math.PI * 0.5
        const ix = Math.cos(ang) * 10.6
        const iz = Math.sin(ang) * 10.6
        solid.addTaperedCylinder(ix, M.basinFloorY, iz, 2.35, 1.85, 1.52, 12, P.travertineInlay, P.travertine)
        solid.addTaperedCylinder(ix, 0.20, iz, 1.72, 1.45, 0.22, 12, P.soilRich, P.soilRich)
        // Lotus glow lantern pod
        solid.addTaperedCylinder(ix, 0.42, iz, 0.34, 0.14, 0.38, 8, P.emeraldBlossom, P.cyanGlow)
        for (let f = 0; f < 9; f++) {
          const fa = ang + (f / 9) * Math.PI * 2 + range(rng, -0.15, 0.15)
          foliage.addArchedFrond(
            ix + Math.cos(fa) * 0.4,
            0.38,
            iz + Math.sin(fa) * 0.4,
            Math.cos(fa),
            Math.sin(fa),
            range(rng, 2.1, 3.0),
            range(rng, 0.38, 0.52),
            range(rng, 0.85, 1.35),
            range(rng, 0.55, 0.85),
            4,
            range(rng, 0, Math.PI * 2),
            range(rng, -0.15, 0.25),
            0.35,
          )
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Four Diagonal Quadrant Botanical Terraces + 2nd-Level Drivable Overlook Gallery
  // ---------------------------------------------------------------------------
  if (lod <= 1) {
    const qSegs = lod === 0 ? 18 : 8
    const quadrantSpan = Math.PI * 0.5 - 2 * M.portalHalfAngle
    const rampFrac = M.overlookRampAngle / quadrantSpan
    const innerRampArc = M.overlookInner * M.overlookRampAngle
    const peakOverlookSlope = (M.overlookHeight / innerRampArc) * rampEaseDerivative(0.5)

    if (rampSpecs) {
      rampSpecs.push({
        name: 'overlook-gallery-ramp',
        width: M.overlookOuter - M.overlookInner,
        rise: M.overlookHeight,
        run: innerRampArc,
        maxSlopeTan: peakOverlookSlope,
      })
    }

    const pt = (r: number, a: number, y: number): Vec3Tuple => [Math.cos(a) * r, y, Math.sin(a) * r]

    for (let q = 0; q < 4; q++) {
      const aStart = q * Math.PI * 0.5 + M.portalHalfAngle
      const aEnd = (q + 1) * Math.PI * 0.5 - M.portalHalfAngle

      // --- Tier 1: Curved Botanical Planter Ring (r = 34.8..38.0, stepped timber & sandstone) ---
      // Kept gently tapered down at the two ramp mouths so drivers enter the Tier 2 overlook ramp effortlessly!
      for (let i = 0; i < qSegs; i++) {
        const u0 = i / qSegs
        const u1 = (i + 1) / qSegs
        const a0 = aStart + u0 * quadrantSpan
        const a1 = aStart + u1 * quadrantSpan

        // Taper Tier 1 planter height gracefully near the ramp mouths (u < 0.14 or u > 0.86)
        const hMask = (u: number) => {
          const edge = Math.min(u, 1 - u)
          return Math.min(1, edge / 0.14)
        }
        const t1h0 = 0.28 + (M.tier1Height - 0.28) * hMask(u0)
        const t1h1 = 0.28 + (M.tier1Height - 0.28) * hMask(u1)

        // Inner retaining wall (facing central promenade)
        const w0 = pt(M.tier1Inner, a0, 0)
        const w1 = pt(M.tier1Inner, a1, 0)
        const w2 = pt(M.tier1Inner + 0.35, a1, t1h1)
        const w3 = pt(M.tier1Inner + 0.35, a0, t1h0)
        solid.addQuad(w0, w3, w2, w1, P.sandstoneWarm)
        collider?.addWallQuad(w0, w3, w2, w1)

        // Recessed warm amber pavilion cove light along Tier 1 planter base
        if (lod === 0 && hMask((u0 + u1) * 0.5) > 0.4) {
          solid.addQuad(
            pt(M.tier1Inner - 0.04, a0, 0.24),
            pt(M.tier1Inner - 0.04, a0, 0.46),
            pt(M.tier1Inner - 0.04, a1, 0.46),
            pt(M.tier1Inner - 0.04, a1, 0.24),
            P.amberGlow,
          )
        }

        // Warm timber planter lip + dark organic forest soil bed
        const lip0 = pt(M.tier1Inner + 0.35, a0, t1h0)
        const lip1 = pt(M.tier1Inner + 0.35, a1, t1h1)
        const lip2 = pt(M.tier1Inner + 0.72, a1, t1h1 + 0.12)
        const lip3 = pt(M.tier1Inner + 0.72, a0, t1h0 + 0.12)
        solid.addQuad(lip0, lip1, lip2, lip3, P.timberWarm)
        solid.addQuad(
          pt(M.tier1Inner + 0.72, a0, t1h0),
          pt(M.tier1Inner + 0.72, a1, t1h1),
          pt(M.tier1Outer, a1, t1h1),
          pt(M.tier1Outer, a0, t1h0),
          P.soilRich,
        )

        // --- Tier 2: Drivable Scenic Overlook Gallery & Curved Ramps (r = 38.0..44.0, y = 0..4.4 m) ---
        const ovY0 = overlookHeightAtFraction(u0)
        const ovY1 = overlookHeightAtFraction(u1)

        const deck0 = pt(M.overlookInner, a0, ovY0)
        const deck1 = pt(M.overlookOuter, a0, ovY0)
        const deck2 = pt(M.overlookOuter, a1, ovY1)
        const deck3 = pt(M.overlookInner, a1, ovY1)
        solid.addQuad(deck0, deck3, deck2, deck1, P.travertine)
        collider?.addRoadQuad(deck0, deck3, deck2, deck1)

        // Solid sandstone & timber retaining fascia under the overlook ramp/balcony (no crawlspace gaps!)
        const subInner0 = pt(M.overlookInner, a0, 0)
        const subInner1 = pt(M.overlookInner, a1, 0)
        solid.addQuad(subInner0, deck0, deck3, subInner1, P.timberDark)
        collider?.addWallQuad(subInner0, deck0, deck3, subInner1)

        const subOuter0 = pt(M.overlookOuter, a0, 0)
        const subOuter1 = pt(M.overlookOuter, a1, 0)
        solid.addQuad(subOuter1, deck2, deck1, subOuter0, P.sandstoneDeep)
        collider?.addWallQuad(subOuter1, deck2, deck1, subOuter0)

        // Sleek low timber & brushed-titanium safety balustrade along inner overlook edge (h = 0.85 m)
        const railH = 0.85
        const railMask0 = u0 > 0.04 && u0 < 0.96 ? 1 : 0
        const railMask1 = u1 > 0.04 && u1 < 0.96 ? 1 : 0
        if (railMask0 || railMask1) {
          const rh0 = railH * railMask0
          const rh1 = railH * railMask1
          const rIn0 = pt(M.overlookInner + 0.14, a0, ovY0)
          const rIn1 = pt(M.overlookInner + 0.14, a1, ovY1)
          const rTop0 = pt(M.overlookInner + 0.14, a0, ovY0 + rh0)
          const rTop1 = pt(M.overlookInner + 0.14, a1, ovY1 + rh1)
          solid.addQuad(rIn0, rTop0, rTop1, rIn1, P.titanium)
          collider?.addGuardQuad(rIn0, rTop0, rTop1, rIn1)
          if (lod === 0) {
            // Soft amber balcony handrail glow ribbon
            const g0 = pt(M.overlookInner + 0.05, a0, ovY0 + rh0 * 0.78)
            const g1 = pt(M.overlookInner + 0.05, a0, ovY0 + rh0 * 0.95)
            const g2 = pt(M.overlookInner + 0.05, a1, ovY1 + rh1 * 0.95)
            const g3 = pt(M.overlookInner + 0.05, a1, ovY1 + rh1 * 0.78)
            solid.addQuad(g0, g1, g2, g3, P.amberGlow)
          }
        }

        // Warm pavilion alcove lantern posts along the level scenic overlook balcony
        if (lod === 0 && u0 >= rampFrac && u0 <= 1 - rampFrac && i % 3 === 0) {
          const lx = Math.cos(a0) * (M.overlookOuter - 0.55)
          const lz = Math.sin(a0) * (M.overlookOuter - 0.55)
          solid.addTaperedCylinder(lx, ovY0, lz, 0.20, 0.14, 2.35, 6, P.titaniumDark, P.titanium)
          solid.addTaperedCylinder(lx, ovY0 + 2.35, lz, 0.24, 0.28, 0.58, 6, P.amberGlow, P.warmWhiteGlow)
          solid.addTaperedCylinder(lx, ovY0 + 2.93, lz, 0.34, 0.06, 0.24, 6, P.champagneMetal, P.champagneMetal)
        }

        // --- Tier 3A & 3B: High Cloud-Forest Hanging Botanical Terraces (r = 44.2..49.0, y = 6.2..9.4 m) ---
        const t3A0 = pt(M.tier3AInner, a0, M.overlookHeight)
        const t3A1 = pt(M.tier3AInner, a1, M.overlookHeight)
        const t3ATop0 = pt(M.tier3AInner, a0, M.tier3AHeight)
        const t3ATop1 = pt(M.tier3AInner, a1, M.tier3AHeight)
        solid.addQuad(t3A0, t3ATop0, t3ATop1, t3A1, P.sandstoneWarm)
        collider?.addWallQuad(t3A0, t3ATop0, t3ATop1, t3A1)
        solid.addQuad(
          t3ATop0,
          pt(M.tier3AOuter, a0, M.tier3AHeight),
          pt(M.tier3AOuter, a1, M.tier3AHeight),
          t3ATop1,
          P.soilRich,
        )
        if (lod === 0) {
          // Warm amber cove ribbon on Tier 3A balcony lip
          solid.addQuad(
            pt(M.tier3AInner - 0.08, a0, M.tier3AHeight - 0.26),
            pt(M.tier3AInner - 0.08, a0, M.tier3AHeight),
            pt(M.tier3AInner - 0.08, a1, M.tier3AHeight),
            pt(M.tier3AInner - 0.08, a1, M.tier3AHeight - 0.26),
            P.amberGlow,
          )
        }

        // Tier 3B upper shelf hugging the dome haunches
        const t3B0 = pt(M.tier3BInner, a0, M.tier3AHeight)
        const t3B1 = pt(M.tier3BInner, a1, M.tier3AHeight)
        const t3BTop0 = pt(M.tier3BInner, a0, M.tier3BHeight)
        const t3BTop1 = pt(M.tier3BInner, a1, M.tier3BHeight)
        solid.addQuad(t3B0, t3BTop0, t3BTop1, t3B1, P.timberWarm)
        solid.addQuad(
          t3BTop0,
          pt(M.tier3BOuter, a0, M.tier3BHeight),
          pt(M.tier3BOuter, a1, M.tier3BHeight),
          t3BTop1,
          P.soilRich,
        )
      }

      // Close the radial end-walls of Tier 3 terraces at aStart and aEnd so they look cleanly sculpted
      for (const endAng of [aStart, aEnd]) {
        const sign = endAng === aStart ? 1 : -1
        const p0 = pt(M.tier3AInner, endAng, 0)
        const p1 = pt(M.tier3BOuter, endAng, 0)
        const p2 = pt(M.tier3BOuter, endAng, M.tier3BHeight)
        const p3 = pt(M.tier3AInner, endAng, M.tier3AHeight)
        if (sign > 0) {
          solid.addQuad(p0, p1, p2, p3, P.sandstoneDeep)
          collider?.addWallQuad(p0, p1, p2, p3)
        } else {
          solid.addQuad(p1, p0, p3, p2, P.sandstoneDeep)
          collider?.addWallQuad(p1, p0, p3, p2)
        }
      }

      // -----------------------------------------------------------------------
      // 3. Lush Procedural Forest Valley (MIT Redwood + Cloud Forest Trees, Ferns, Vines)
      // -----------------------------------------------------------------------
      const addConservatoryTree = (
        tx: number,
        ty: number,
        tz: number,
        desiredHeight: number,
        baseRad: number,
        treeSeed: number,
        inwardLean = 0.8,
      ): void => {
        const r = Math.hypot(tx, tz) || 1
        // Phototropic inward lean toward the central sunlit skylight oculus
        const inX = -tx / r
        const inZ = -tz / r
        const leanX = inX * inwardLean + range(rng, -0.35, 0.35)
        const leanZ = inZ * inwardLean + range(rng, -0.35, 0.35)
        // Strict ceiling guard: crown stays well inside the geodesic dome shell!
        const crownCheckR = Math.max(CONSERVATORY_METRICS.oculusRadius + 2, r - inwardLean * 0.4 + baseRad * 3.0)
        const maxCeiling = domeHeightAtRadius(crownCheckR) - 2.2
        const h = Math.max(4.0, Math.min(desiredHeight, maxCeiling - ty))
        if (h < 3.6) return

        const trunkSegs = lod === 0 ? 7 : 5
        // Lower fluted redwood trunk -> upper slender crown trunk
        const midY = ty + h * 0.52
        solid.addTaperedCylinder(
          tx, ty - 0.15, tz,
          baseRad * 1.25, baseRad * 0.65, h * 0.54,
          trunkSegs, P.barkRedwood, P.barkHighlight, lod === 0 ? 0.12 : 0, leanX * 0.45, leanZ * 0.45,
        )
        solid.addTaperedCylinder(
          tx + leanX * 0.45, midY - 0.05, tz + leanZ * 0.45,
          baseRad * 0.65, baseRad * 0.22, h * 0.42,
          trunkSegs, P.barkHighlight, P.timberWarm, 0, leanX * 0.55, leanZ * 0.55,
        )

        // Multi-tiered lush sculpted emerald canopy umbrellas
        const tiers = lod === 0 ? 3 : 2
        const hueShift = range(rng, -0.35, 0.45)
        const phase = range(rng, 0, Math.PI * 2)
        for (let k = 0; k < tiers; k++) {
          const frac = k / Math.max(1, tiers - 1)
          const cy = ty + h * (0.56 + 0.36 * frac)
          const cx = tx + leanX * (0.55 + 0.45 * frac)
          const cz = tz + leanZ * (0.55 + 0.45 * frac)
          const crownR = (baseRad * 4.6) * (1.06 - 0.34 * frac)
          const crownH = h * (0.24 - 0.05 * frac)
          foliage.addCanopyTier(
            cx, cy, cz,
            crownR, crownH,
            lod === 0 ? 9 : 6,
            lod === 0 ? 4 : 2,
            phase + k * 0.8,
            hueShift + frac * 0.15,
            treeSeed + k * 13,
          )
        }

        // Graceful arching fronds sprouting beneath the lower crown at LOD0
        if (lod === 0) {
          const frondCount = 5
          for (let f = 0; f < frondCount; f++) {
            const fa = (f / frondCount) * Math.PI * 2 + treeSeed * 0.7
            foliage.addArchedFrond(
              tx + leanX * 0.5,
              ty + h * 0.52,
              tz + leanZ * 0.5,
              Math.cos(fa),
              Math.sin(fa),
              baseRad * 4.8,
              baseRad * 1.05,
              h * 0.15,
              h * 0.17,
              4,
              phase + f,
              hueShift,
              0.08,
            )
          }
        }
      }

      // Tier 1 majestic tall MIT Redwood / Cloud-Forest cathedral trees (under 26.5 m dome ceiling!)
      const tier1TreeFracs = lod === 0 ? [0.22, 0.41, 0.60, 0.79] : [0.30, 0.70]
      for (let ti = 0; ti < tier1TreeFracs.length; ti++) {
        const u = tier1TreeFracs[ti]
        const ang = aStart + u * quadrantSpan
        const tr = 36.4
        addConservatoryTree(
          Math.cos(ang) * tr,
          M.tier1Height - 0.05,
          Math.sin(ang) * tr,
          range(rng, 11.5, 16.5),
          range(rng, 0.52, 0.68),
          q * 100 + ti * 17,
          0.9,
        )
      }

      // Tier 3A inward-leaning cloud-forest canopy trees arching gracefully over the scenic overlook gallery
      const tier3TreeFracs = lod === 0 ? [0.16, 0.38, 0.62, 0.84] : [0.25, 0.75]
      for (let ti = 0; ti < tier3TreeFracs.length; ti++) {
        const u = tier3TreeFracs[ti]
        const ang = aStart + u * quadrantSpan
        const tr = 44.8
        addConservatoryTree(
          Math.cos(ang) * tr,
          M.tier3AHeight - 0.1,
          Math.sin(ang) * tr,
          range(rng, 7.2, 10.2),
          range(rng, 0.44, 0.56),
          q * 200 + ti * 23,
          2.2,
        )
      }

      // Tier 3B upper haunch dwarf cloud-forest fern palms cascading inward under the curved glass shoulder
      if (lod === 0) {
        const tier3BFernFracs = [0.20, 0.40, 0.60, 0.80]
        for (let ti = 0; ti < tier3BFernFracs.length; ti++) {
          const ang = aStart + tier3BFernFracs[ti] * quadrantSpan
          const px = Math.cos(ang) * 46.8
          const pz = Math.sin(ang) * 46.8
          const inX = -Math.cos(ang), inZ = -Math.sin(ang)
          for (let f = 0; f < 4; f++) {
            const spread = (f - 1.5) * 0.42
            const cs = Math.cos(spread), sn = Math.sin(spread)
            const dx = inX * cs - inZ * sn
            const dz = inX * sn + inZ * cs
            foliage.addArchedFrond(
              px, M.tier3BHeight + 0.08, pz,
              dx, dz,
              range(rng, 2.8, 3.8),
              range(rng, 0.52, 0.70),
              range(rng, 1.1, 1.6),
              range(rng, 1.4, 2.2),
              4,
              range(rng, 0, Math.PI * 2),
              range(rng, 0.0, 0.4),
              0.22,
            )
          }
        }
      }

      // Arching giant fern clusters along Tier 1 planter rim + cascading vines from Tier 3 ledges
      const fernCount = lod === 0 ? 11 : 4
      for (let fi = 0; fi < fernCount; fi++) {
        const u = 0.14 + (fi / Math.max(1, fernCount - 1)) * 0.72
        const ang = aStart + u * quadrantSpan
        const fx = Math.cos(ang) * 35.6
        const fz = Math.sin(ang) * 35.6
        const fronds = lod === 0 ? 4 : 2
        for (let k = 0; k < fronds; k++) {
          const fa = ang + Math.PI + (k - (fronds - 1) * 0.5) * 0.58
          foliage.addArchedFrond(
            fx, M.tier1Height + 0.05, fz,
            Math.cos(fa), Math.sin(fa),
            range(rng, 2.2, 3.4),
            range(rng, 0.44, 0.64),
            range(rng, 0.9, 1.5),
            range(rng, 0.85, 1.35),
            lod === 0 ? 4 : 3,
            range(rng, 0, Math.PI * 2),
            range(rng, -0.2, 0.35),
            k === 1 ? 0.25 : 0,
          )
        }

        // Hanging emerald fern cascades draped from Tier 3A & 3B balconies overlooking the gallery
        if (lod === 0 && fi % 2 === 0) {
          const vx = Math.cos(ang) * (M.tier3AInner + 0.2)
          const vz = Math.sin(ang) * (M.tier3AInner + 0.2)
          const inDirX = -Math.cos(ang)
          const inDirZ = -Math.sin(ang)
          foliage.addArchedFrond(
            vx, M.tier3AHeight + 0.05, vz,
            inDirX, inDirZ,
            range(rng, 2.4, 3.5),
            range(rng, 0.48, 0.66),
            0.45,
            range(rng, 1.8, 2.6),
            4,
            range(rng, 0, Math.PI * 2),
            range(rng, 0.05, 0.4),
            0.18,
          )
        }
      }
    }
  } else if (lod === 2) {
    // LOD2: Glowing interior botanical canopy silhouette ring visible through the crystal dome
    const segs = 24
    for (let i = 0; i < segs; i++) {
      // Offset radial ring seams by half a segment so the 4 cardinal drive-through axes (0, pi/2, pi, 3pi/2)
      // cross straight through quad interiors rather than along a triangle boundary seam.
      const a0 = ((i + 0.5) / segs) * Math.PI * 2
      const a1 = ((i + 1.5) / segs) * Math.PI * 2
      const rIn = 34.0, rOut = 47.0
      solid.addQuad(
        [Math.cos(a0) * rIn, 6.5, Math.sin(a0) * rIn],
        [Math.cos(a0) * rOut, 10.5, Math.sin(a0) * rOut],
        [Math.cos(a1) * rOut, 10.5, Math.sin(a1) * rOut],
        [Math.cos(a1) * rIn, 6.5, Math.sin(a1) * rIn],
        P.timberWarm,
      )
      solid.addQuad(
        [Math.cos(a0) * 36.0, 2.8, Math.sin(a0) * 36.0],
        [Math.cos(a0) * 36.0, 5.2, Math.sin(a0) * 36.0],
        [Math.cos(a1) * 36.0, 5.2, Math.sin(a1) * 36.0],
        [Math.cos(a1) * 36.0, 2.8, Math.sin(a1) * 36.0],
        P.amberGlow,
      )
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Central Luminous Rain-Light Vortex Funnel + Inner Mist Core + Reflecting Basin Water
  // ---------------------------------------------------------------------------
  if (lod <= 2) {
    const radialSegs = lod === 0 ? 36 : lod === 1 ? 20 : 12
    const heightSegs = lod === 0 ? 22 : lod === 1 ? 12 : 6
    const yBottom = M.basinWaterY
    const yTop = M.domeHeight - 0.35

    // Hyperbolic catenoid profile: wide skylight oculus lip (7.3 m) -> slender waist (1.7 m) -> splash flare (4.6 m)
    const funnelRadius = (v: number): number => {
      const topFlare = 5.6 * Math.pow(Math.max(0, v - 0.38) / 0.62, 2.15)
      const bottomFlare = 2.9 * Math.pow(Math.max(0, 0.38 - v) / 0.38, 1.85)
      return 1.7 + topFlare + bottomFlare
    }

    const emitFunnelLayer = (layerKind: number, rScale: number, yInsetTop: number): void => {
      const baseV = vortex.pos.length / 3
      const yMin = yBottom
      const yMax = yTop - yInsetTop
      for (let ih = 0; ih <= heightSegs; ih++) {
        const v = ih / heightSegs
        const y = yMin + (yMax - yMin) * v
        const rad = funnelRadius(v) * rScale
        const dr = (funnelRadius(Math.min(1, v + 0.02)) - funnelRadius(Math.max(0, v - 0.02))) * rScale
        const dy = (yMax - yMin) * 0.04
        const nLen = Math.hypot(dy, -dr) || 1
        const nr = dy / nLen
        const ny = -dr / nLen
        for (let ir = 0; ir <= radialSegs; ir++) {
          const ang = (ir / radialSegs) * Math.PI * 2
          const ca = Math.cos(ang), sa = Math.sin(ang)
          vortex.addVertex(ca * rad, y, sa * rad, ca * nr, ny, sa * nr, ang, v, layerKind, rad / M.oculusRadius)
        }
      }
      const stride = radialSegs + 1
      for (let ih = 0; ih < heightSegs; ih++) {
        for (let ir = 0; ir < radialSegs; ir++) {
          const a = baseV + ih * stride + ir
          const b = a + 1
          const c = a + stride
          const d = c + 1
          vortex.idx.push(a, c, b, b, c, d)
        }
      }
    }

    // Outer cascading Rain Vortex water curtain
    emitFunnelLayer(0, 1.0, 0)
    // Inner counter-spiraling luminous mist core (LOD0 & LOD1)
    if (lod <= 1) {
      emitFunnelLayer(1, 0.62, 1.8)
    }

    // Turquoise reflecting basin water disc (LOD0 & LOD1)
    if (lod <= 1) {
      const basinRings = lod === 0 ? 10 : 5
      const basinSegs = lod === 0 ? 40 : 20
      const baseV = vortex.pos.length / 3
      for (let ir = 0; ir <= basinRings; ir++) {
        const rn = ir / basinRings
        const rad = Math.max(0.05, rn * M.basinRadius)
        for (let is = 0; is <= basinSegs; is++) {
          const ang = (is / basinSegs) * Math.PI * 2
          vortex.addVertex(Math.cos(ang) * rad, M.basinWaterY, Math.sin(ang) * rad, 0, 1, 0, ang, 0, 2, rn)
        }
      }
      const stride = basinSegs + 1
      for (let ir = 0; ir < basinRings; ir++) {
        for (let is = 0; is < basinSegs; is++) {
          const a = baseV + ir * stride + is
          const b = a + 1
          const c = a + stride
          const d = c + 1
          vortex.idx.push(a, b, c, b, d, c)
        }
      }
    }
  }
}

export { MAX_DRIVABLE_RAMP_TAN }
