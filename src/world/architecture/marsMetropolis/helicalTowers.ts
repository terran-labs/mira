/**
 * Vincent Callebaut Helical Bio-Towers & Central Solar Ring Spire for Mars Metropolis (#2086).
 *
 * Replaces repetitive stacked-cylinder Lantern Garden towers with an unmistakable 100,000-person
 * Protopian Solarpunk skyline:
 *  - Parametric double-helix twisting bio-towers (`h = 55..115 m`, `r = 11..18 m`, `60..110 deg`
 *    graceful twist from base to crown) with sweeping bevelled alabaster-titanium exoskeleton ribs,
 *    recessed staggered warm-amber panoramic residential galleries, spiraling backlit emerald
 *    sky-garden terraces, and crowned glass sky-conservatories.
 *  - Iconic `~140 m` Central Solar Ring Spire with 6 sweeping flared alabaster structural fins
 *    supporting an elevated luminous horizontal Solar Collector Ring visible from 2+ km and orbit.
 *  - Merged into at most 4 compact material batches (`solid`, `windows`, `glass`, `foliage`) per
 *    discrete LOD0..3 level, with `LodField` cross-fades, `registerAcrossWater` glass sorting,
 *    strict `isSiteClear(x, z, radius)` road clearance, and solid `GROUP_TERRAIN` Rapier colliders.
 */
import * as THREE from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../../core/physics'
import { lodFadeValue } from '../../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind } from '../../lod/lodTransitions'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import {
  ARCOLOGY_ROLE,
  ArcologyBatchCollector,
  MARS_ARCOLOGY_PALETTE,
  WINDOW_STYLE,
  arcologyRng,
  createArcologyMaterials,
  sampleFootprintElevation,
  type ArcologyLod,
  type ArcologyMaterialSet,
  type HeightSamplerLike,
  type LodBatchStats,
  type MarsArchitectureResult,
  type PlinthColliderSpec,
  type SiteClearanceFn,
} from './arcologyShaders'

const DEG2RAD = Math.PI / 180
const TAU = Math.PI * 2
const ROAD_MARGIN_M = 4.5
const SKYLINE_REACHES = [175, 440, 980] as const

const SKYLINE_LOD_KIND = registerLodKind({
  id: 'mars.helicalSkyline',
  levels: ['hero', 'standard', 'mid', 'horizon'],
  reaches: () => SKYLINE_REACHES,
  transition: 'dither',
  shadow: 'none',
})

export interface HelicalTowerSpec {
  /** World X coordinate (m). */
  readonly x: number
  /** World Z coordinate (m). */
  readonly z: number
  /** Architectural tower height above podium (55..115 m). */
  readonly height: number
  /** Base sculptural radius (11..18 m). */
  readonly radius: number
  /** Total helical twist from base to crown in degrees (60..110 deg). */
  readonly twistDeg: number
  /** Twist handedness (+1 or -1). */
  readonly twistDir?: 1 | -1
  /** Number of primary sweeping exoskeleton ribs (default 4). */
  readonly ribCount?: number
  /** Initial azimuth rotation (rad). */
  readonly yaw?: number
  /** Deterministic seed for staggered apartment windows & foliage variation. */
  readonly seed: number
}

export interface PlacedHelicalTower extends HelicalTowerSpec {
  readonly groundMinY: number
  readonly groundMaxY: number
  readonly plinthBottomY: number
  readonly podiumTopY: number
  readonly crownTopY: number
  readonly footRadius: number
}

export interface SolarSpireSpec {
  readonly x: number
  readonly z: number
  /** Soaring landmark height above podium (default 140 m). */
  readonly height: number
  /** Flared root pier radius at plaza ground (default 23 m). */
  readonly baseRadius: number
  /** Outer radius of the elevated horizontal Solar Collector Ring (default 42 m). */
  readonly ringRadius: number
  /** Inner oculus radius of the Solar Collector Ring (default 23 m). */
  readonly ringInnerRadius: number
  /** Number of sweeping flared alabaster structural fins (default 6). */
  readonly finCount: number
  readonly seed: number
}

export interface PlacedSolarSpire extends SolarSpireSpec {
  readonly groundMinY: number
  readonly groundMaxY: number
  readonly plinthBottomY: number
  readonly podiumTopY: number
  readonly crownTopY: number
  readonly footRadius: number
}

export const SOLAR_RING_SPIRE_DEFAULTS = {
  height: 140,
  baseRadius: 23,
  ringRadius: 42,
  ringInnerRadius: 23,
  finCount: 6,
} as const

export interface HelicalSkylineOptions {
  /** Metropolis origin in world coordinates (default `{ x: 0, z: 0 }`). */
  readonly center?: { readonly x: number; readonly y?: number; readonly z: number }
  /** Terrain height query `(x, z) => y`. Optional if `ground` is provided. */
  readonly heightAt?: (x: number, z: number) => number
  /** Optional `HeightSampler`-compatible object. */
  readonly ground?: HeightSamplerLike
  /** Optional Rapier physics world for solid `GROUP_TERRAIN` plinth colliders. */
  readonly world?: RAPIER.World
  /** Optional toroidal planet wrap size (m). */
  readonly worldSize?: number
  /** Road & pad clearance predicate: returns `true` iff circle `(x, z, radius)` is clear. */
  readonly isSiteClear?: SiteClearanceFn
  /** Optional explicit helical tower specs (skips procedural skyline placement when provided). */
  readonly sites?: readonly HelicalTowerSpec[]
  /** Target procedural helical tower count when `sites` is omitted (default 14). */
  readonly towerCount?: number
  /** Whether to place the iconic ~140 m Central Solar Ring Spire (default true). */
  readonly includeSolarSpire?: boolean
  /** Optional explicit overrides for the Central Solar Ring Spire. */
  readonly solarSpireSite?: Partial<SolarSpireSpec>
  /** Deterministic layout seed (default 2086). */
  readonly seed?: number
  /** Optional shared `ArcologyMaterialSet` (owned by caller if passed). */
  readonly materials?: ArcologyMaterialSet
  /** Apply round-planet curvature shader hook (default true). */
  readonly applyPlanetCurve?: boolean
  /** LOD switch distance multiplier (default 1). */
  readonly lodScale?: number
}

export interface HelicalSkylineResult extends MarsArchitectureResult {
  readonly towers: readonly PlacedHelicalTower[]
  readonly solarSpire: PlacedSolarSpire | null
}

interface LodMeshGroup {
  readonly lod: ArcologyLod
  readonly solid: THREE.Mesh | null
  readonly windows: THREE.Mesh | null
  readonly glass: THREE.Mesh | null
  readonly foliage: THREE.Mesh | null
  readonly all: readonly THREE.Mesh[]
}

interface LoftPt {
  x: number
  y: number
  z: number
  u?: number
  v?: number
  groundClearance?: number
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Smooth spindle cross-section radius for a Callebaut helical bio-tower at normalized height t in [0, 1]. */
function towerProfileRadius(baseR: number, t: number): number {
  const belly = 0.13 * Math.sin(t * Math.PI)
  const taper = -0.17 * Math.pow(t, 1.55)
  return baseR * (0.94 + belly + taper)
}

/** Evaluate elliptical twisted contour point at normalized height `t` and local angle `theta` (CCW around +Y). */
function towerContour(
  cx: number,
  cz: number,
  baseR: number,
  radialOffset: number,
  t: number,
  theta: number,
  yaw: number,
  twistRad: number,
): { x: number; z: number; nx: number; nz: number } {
  const r = Math.max(2.2, towerProfileRadius(baseR, t) + radialOffset)
  const rx = r * 1.04
  const rz = r * 0.87
  const lx = Math.cos(theta) * rx
  const lz = -Math.sin(theta) * rz
  const rot = yaw + t * twistRad
  const cr = Math.cos(rot)
  const sr = Math.sin(rot)
  // Rotate CCW around +Y by `rot`: (x', z') = (x*cos + z*sin, -x*sin + z*cos)
  const wx = cx + lx * cr + lz * sr
  const wz = cz - lx * sr + lz * cr
  // Outward radial unit approximation in XZ.
  const onx = (Math.cos(theta) / rx) * cr + (-Math.sin(theta) / rz) * sr
  const onz = -(Math.cos(theta) / rx) * sr + (-Math.sin(theta) / rz) * cr
  const nLen = Math.hypot(onx, onz) || 1
  return { x: wx, z: wz, nx: onx / nLen, nz: onz / nLen }
}

/** Emit one Vincent Callebaut double-helix twisting bio-tower into the 4-batch collector at `lod`. */
function emitHelicalTower(
  collector: ArcologyBatchCollector,
  tower: PlacedHelicalTower,
  originX: number,
  originY: number,
  originZ: number,
  heightAt: (x: number, z: number) => number,
  lod: ArcologyLod,
): void {
  const cx = tower.x - originX
  const cz = tower.z - originZ
  const baseY = tower.podiumTopY - originY
  const plinthBotY = tower.plinthBottomY - originY
  const h = tower.height
  const r = tower.radius
  const yaw = tower.yaw ?? 0
  const twistRad = tower.twistDeg * DEG2RAD * (tower.twistDir ?? 1)
  const ribCount = tower.ribCount ?? 4
  const seed = tower.seed
  const phase = (seed * 0.137) % 1

  const radSegs = lod === 0 ? 22 : lod === 1 ? 14 : lod === 2 ? 10 : 8
  const vertSegs = lod === 0 ? 22 : lod === 1 ? 14 : lod === 2 ? 8 : 4
  const crownH = clamp(h * 0.095, 6.5, 11.5)
  const shaftH = h - crownH

  const gClear = (lx: number, ly: number, lz: number) =>
    Math.max(0, ly + originY - heightAt(lx + originX, lz + originZ))

  // ---------------------------------------------------------------------------
  // 1. GROUNDED STEPPED BASALT & SANDSTONE PLINTH (zero floating corners!)
  // ---------------------------------------------------------------------------
  const plinthSegs = lod <= 1 ? radSegs : Math.max(8, radSegs)
  const plinthRadii: readonly [number, number][] = [
    [plinthBotY, r * 1.32],
    [baseY - 1.5, r * 1.24],
    [baseY - 1.25, r * 1.18],
    [baseY, r * 1.14],
  ]
  const basaltRings: LoftPt[][] = []
  const stoneRings: LoftPt[][] = []
  for (let level = 0; level < plinthRadii.length; level++) {
    const [py, pr] = plinthRadii[level]
    const ring: LoftPt[] = []
    for (let s = 0; s < plinthSegs; s++) {
      const a = (s / plinthSegs) * TAU
      const px = cx + Math.cos(a) * pr
      const pz = cz - Math.sin(a) * pr
      ring.push({ x: px, y: py, z: pz, groundClearance: gClear(px, py, pz) })
    }
    if (level <= 1) basaltRings.push(ring)
    if (level >= 1) stoneRings.push(ring)
  }
  collector.addLoftStrip('solid', basaltRings, true, MARS_ARCOLOGY_PALETTE.basalt, [ARCOLOGY_ROLE.basalt, 0, 0, phase])
  collector.addLoftStrip('solid', stoneRings, true, MARS_ARCOLOGY_PALETTE.sandstone, [ARCOLOGY_ROLE.sandstone, 2.2, 0, phase])

  // Podium top cap deck.
  const podiumCapRing: [number, number, number][] = stoneRings[stoneRings.length - 1].map(p => [p.x, p.y, p.z])
  collector.addCapFan(
    'solid',
    [cx, baseY, cz],
    podiumCapRing,
    false,
    MARS_ARCOLOGY_PALETTE.sandstoneWarm,
    [ARCOLOGY_ROLE.sandstone, 4.5, 0, phase],
    4.5,
  )

  // Restrained cyan entry trim band around the upper podium waist (LOD0/1).
  if (lod <= 1) {
    const trimR = r * 1.205
    const trimRings: LoftPt[][] = [baseY - 1.38, baseY - 1.10].map(ty => {
      const ring: LoftPt[] = []
      for (let s = 0; s < plinthSegs; s++) {
        const a = (s / plinthSegs) * TAU
        ring.push({ x: cx + Math.cos(a) * trimR, y: ty, z: cz - Math.sin(a) * trimR, groundClearance: 3.5 })
      }
      return ring
    })
    collector.addLoftStrip('solid', trimRings, true, MARS_ARCOLOGY_PALETTE.cyanTrim, [ARCOLOGY_ROLE.cyanTrim, 3.5, 0.9, phase])
  }

  // ---------------------------------------------------------------------------
  // 2. RECESSED CURVED PANORAMIC RESIDENTIAL CORE (100k staggered window grid)
  // ---------------------------------------------------------------------------
  const winRings: LoftPt[][] = []
  const circumApprox = TAU * r * 0.95
  for (let iv = 0; iv <= vertSegs; iv++) {
    const t = iv / vertSegs
    const py = baseY + t * shaftH
    const ring: LoftPt[] = []
    for (let s = 0; s <= radSegs; s++) {
      const frac = s / radSegs
      const theta = frac * TAU
      const pt = towerContour(cx, cz, r, -0.95, t, theta, yaw, twistRad)
      ring.push({
        x: pt.x,
        y: py,
        z: pt.z,
        u: frac * circumApprox,
        v: t * shaftH,
      })
    }
    winRings.push(ring)
  }
  collector.addLoftStrip(
    'windows',
    winRings,
    false,
    MARS_ARCOLOGY_PALETTE.alabaster,
    [0, 0, seed, WINDOW_STYLE.residential],
  )

  // ---------------------------------------------------------------------------
  // 3. SWEEPING ALABASTER-TITANIUM DOUBLE-HELIX EXOSKELETON RIBS
  // ---------------------------------------------------------------------------
  const ribSteps = lod === 0 ? 28 : lod === 1 ? 18 : lod === 2 ? 11 : 6
  const ribHalfW = clamp(r * 0.095, 1.05, 1.65)
  const ribDepth = clamp(r * 0.115, 1.25, 1.95)
  // Chamfered architectural bevel cross-section (6 pts at LOD0/1, 4 pts at LOD2/3).
  const ribProfile: readonly [number, number][] = lod <= 1
    ? [
        [-ribHalfW, -0.25],
        [-ribHalfW * 0.65, ribDepth],
        [ribHalfW * 0.65, ribDepth],
        [ribHalfW, -0.25],
        [ribHalfW * 0.62, -ribDepth * 0.45],
        [-ribHalfW * 0.62, -ribDepth * 0.45],
      ]
    : [
        [-ribHalfW, 0],
        [0, ribDepth],
        [ribHalfW, 0],
        [0, -ribDepth * 0.4],
      ]

  const emitSweptRib = (
    startTheta: number,
    extraTwist: number,
    scaleW: number,
    scaleD: number,
    archCrown: boolean,
  ) => {
    const rings: LoftPt[][] = []
    for (let k = 0; k <= ribSteps; k++) {
      const u = k / ribSteps
      // Extend smoothly over the crown conservatory if `archCrown` is true.
      const inCrown = archCrown && u > 0.86
      const tShaft = archCrown ? Math.min(1, u / 0.86) : u
      const crownU = inCrown ? (u - 0.86) / 0.14 : 0
      const py = inCrown
        ? baseY + shaftH + Math.sin(crownU * Math.PI * 0.5) * crownH
        : baseY + tShaft * shaftH

      const theta = startTheta + u * extraTwist
      const basePt = towerContour(cx, cz, r, 0.45, tShaft, theta, yaw, twistRad)
      // Pull inward smoothly across the crown dome apex.
      const inward = inCrown ? 1 - 0.72 * Math.pow(crownU, 1.45) : 1
      const flareBase = u < 0.1 ? (1 - u / 0.1) * 1.15 : 0
      const px = cx + (basePt.x - cx) * inward + basePt.nx * flareBase
      const pz = cz + (basePt.z - cz) * inward + basePt.nz * flareBase

      // Outward normal (tilting upward over crown) and lateral tangent along circumference.
      const tiltUp = inCrown ? crownU * 0.75 : 0
      const nx = basePt.nx * (1 - tiltUp * 0.6)
      const ny = tiltUp
      const nz = basePt.nz * (1 - tiltUp * 0.6)
      const nLen = Math.hypot(nx, ny, nz) || 1
      const ux = nx / nLen
      const uy = ny / nLen
      const uz = nz / nLen
      // Circumferential tangent perpendicular to radial & +Y.
      const tx = basePt.nz
      const tz = -basePt.nx

      const taperTip = inCrown ? lerp(1, 0.55, crownU) : 1
      const ring: LoftPt[] = []
      for (let p = 0; p < ribProfile.length; p++) {
        const [pw, pd] = ribProfile[p]
        const ox = px + tx * (pw * scaleW * taperTip) + ux * (pd * scaleD * taperTip)
        const oy = py + uy * (pd * scaleD * taperTip)
        const oz = pz + tz * (pw * scaleW * taperTip) + uz * (pd * scaleD * taperTip)
        ring.push({ x: ox, y: oy, z: oz, groundClearance: gClear(ox, oy, oz) })
      }
      rings.push(ring)
    }
    collector.addLoftStrip('solid', rings, true, MARS_ARCOLOGY_PALETTE.alabaster, [ARCOLOGY_ROLE.alabaster, 8, 0, phase])
  }

  // Primary sweeping double-helix exoskeleton blades (wrapping +arching over the crown).
  const primaryExtraTwist = twistRad * 0.62
  for (let b = 0; b < ribCount; b++) {
    const startTheta = (b / ribCount) * TAU
    emitSweptRib(startTheta, primaryExtraTwist, 1.0, 1.0, true)
  }
  // Counter-twisting bionic diagrid ribs at LOD0/1 (completes the Callebaut double-helix weave).
  if (lod <= 1) {
    const counterCount = Math.max(2, Math.floor(ribCount / 2))
    for (let b = 0; b < counterCount; b++) {
      const startTheta = ((b + 0.5) / counterCount) * TAU
      emitSweptRib(startTheta, -twistRad * 1.15, 0.56, 0.68, false)
    }
  }

  // ---------------------------------------------------------------------------
  // 4. SPIRALING EMERALD SKY-GARDEN TERRACE LEDGES & HANGING PLANTERS
  // ---------------------------------------------------------------------------
  const ledgeInterval = lod <= 1 ? 7.0 : lod === 2 ? 10.5 : 18.0
  const ledgeCount = Math.max(3, Math.floor((shaftH - 4) / ledgeInterval))
  const ledgeSegs = lod === 0 ? 20 : lod === 1 ? 14 : lod === 2 ? 10 : 8
  const foliageScale = lod === 3 ? 1.45 : lod === 2 ? 1.18 : 1.0

  for (let li = 1; li <= ledgeCount; li++) {
    const t = clamp((li * ledgeInterval) / shaftH, 0.05, 0.96)
    const ly = baseY + t * shaftH

    // Cantilevered sandstone/alabaster balcony slab ledge.
    const slabH = lod === 3 ? 1.2 : 0.72
    const slabRings: LoftPt[][] = [
      [ly - slabH * 0.5, -0.75],
      [ly - slabH * 0.35, 0.95],
      [ly + slabH * 0.45, 1.15],
      [ly + slabH * 0.5, -0.65],
    ].map(([sy, roff]) => {
      const ring: LoftPt[] = []
      for (let s = 0; s < ledgeSegs; s++) {
        const theta = (s / ledgeSegs) * TAU
        const pt = towerContour(cx, cz, r, roff, t, theta, yaw, twistRad)
        ring.push({ x: pt.x, y: sy, z: pt.z, groundClearance: Math.max(4, sy - baseY + 4) })
      }
      return ring
    })
    collector.addLoftStrip(
      'solid',
      slabRings,
      true,
      li % 2 === 0 ? MARS_ARCOLOGY_PALETTE.alabaster : MARS_ARCOLOGY_PALETTE.sandstoneWarm,
      [li % 2 === 0 ? ARCOLOGY_ROLE.alabaster : ARCOLOGY_ROLE.sandstone, 12, 0, phase],
      true,
    )

    // Lush undulating emerald sky-garden planter bolster overflowing the balcony edge.
    // Profile ordered CCW in (r, y) so all loft normals point cleanly outward.
    const canopyRings: LoftPt[][] = []
    const drapeProf: readonly [number, number][] = lod <= 1
      ? [
          [0.55, -0.35],
          [1.38 * foliageScale, -0.72 * foliageScale],
          [1.62 * foliageScale, 0.45 * foliageScale],
          [0.95, 0.95 * foliageScale],
          [0.05, 0.25],
        ]
      : [
          [0.1, 0.35],
          [1.30 * foliageScale, -0.65 * foliageScale],
          [1.45 * foliageScale, 0.85 * foliageScale],
        ]
    for (let dp = 0; dp < drapeProf.length; dp++) {
      const [roffBase, yoffBase] = drapeProf[dp]
      const ring: LoftPt[] = []
      for (let s = 0; s < ledgeSegs; s++) {
        const theta = (s / ledgeSegs) * TAU
        // Organic leafy cluster wave around each sky-garden ring so it never reads as a rigid ring.
        const cluster = 0.78 + 0.34 * Math.sin(theta * 5 + li * 2.1 + seed) * Math.cos(theta * 3 - li * 1.3)
        const roff = roffBase * cluster
        const yoff = yoffBase * (0.85 + 0.25 * Math.cos(theta * 4 + li * 1.7))
        const pt = towerContour(cx, cz, r, roff, t, theta, yaw, twistRad)
        ring.push({ x: pt.x, y: ly + slabH * 0.45 + yoff, z: pt.z, groundClearance: 10 })
      }
      canopyRings.push(ring)
    }
    const overW = lod <= 1 ? 0.85 : 0.45
    const foliCol = li % 2 === 0 ? MARS_ARCOLOGY_PALETTE.emeraldMid : MARS_ARCOLOGY_PALETTE.emeraldBright
    collector.addLoftStrip('foliage', canopyRings, true, foliCol, [overW, 10, 0.85, (phase + li * 0.17) % 1], true)
  }

  // ---------------------------------------------------------------------------
  // 5. CROWNED GLASS SKY-CONSERVATORY & OBSERVATION HALO
  // ---------------------------------------------------------------------------
  const crownY = baseY + shaftH
  const crownSegs = lod === 0 ? 18 : lod === 1 ? 12 : 8
  const haloRings: LoftPt[][] = [
    [crownY - 0.8, 0.1],
    [crownY + 0.9, 1.05],
    [crownY + 1.5, 0.55],
    [crownY + 0.4, -0.5],
  ].map(([hy, roff]) => {
    const ring: LoftPt[] = []
    for (let s = 0; s < crownSegs; s++) {
      const theta = (s / crownSegs) * TAU
      const pt = towerContour(cx, cz, r, roff, 1.0, theta, yaw, twistRad)
      ring.push({ x: pt.x, y: hy, z: pt.z, groundClearance: h })
    }
    return ring
  })
  collector.addLoftStrip('solid', haloRings, true, MARS_ARCOLOGY_PALETTE.alabaster, [ARCOLOGY_ROLE.alabaster, h, 0, phase], true)

  // Rooftop emerald botanical crown garden inside the glass sky-conservatory.
  const crownGardenR = towerProfileRadius(r, 1.0) * 0.72
  const gardenMoundRings: LoftPt[][] = [0, 0.55, 1.0].map(f => {
    const ring: LoftPt[] = []
    const mr = Math.max(0.6, crownGardenR * (1 - f * 0.88))
    const my = crownY + 0.6 + Math.sin(f * Math.PI * 0.5) * (crownH * 0.42)
    for (let s = 0; s < crownSegs; s++) {
      const a = (s / crownSegs) * TAU
      const bump = 1 + 0.12 * Math.sin(a * 4 + seed)
      ring.push({ x: cx + Math.cos(a) * mr * bump, y: my, z: cz - Math.sin(a) * mr * bump, groundClearance: h })
    }
    return ring
  })
  collector.addLoftStrip('foliage', gardenMoundRings, true, MARS_ARCOLOGY_PALETTE.emeraldBright, [0.4, h, 0.95, phase])

  // Panoramic curved glass sky-conservatory dome (LOD0/1/2; omitted at horizon LOD3).
  if (lod <= 2) {
    const domeRingsCount = lod === 0 ? 5 : lod === 1 ? 4 : 3
    const glassRings: LoftPt[][] = []
    for (let dr = 0; dr <= domeRingsCount; dr++) {
      const phi = (dr / domeRingsCount) * (Math.PI * 0.47)
      const scale = Math.max(0.14, Math.cos(phi))
      const gy = crownY + 0.6 + Math.sin(phi) * crownH * 0.92
      const ring: LoftPt[] = []
      for (let s = 0; s < crownSegs; s++) {
        const theta = (s / crownSegs) * TAU
        const pt = towerContour(cx, cz, r, 0.15, 1.0, theta, yaw, twistRad)
        ring.push({
          x: cx + (pt.x - cx) * scale,
          y: gy,
          z: cz + (pt.z - cz) * scale,
        })
      }
      glassRings.push(ring)
    }
    collector.addLoftStrip('glass', glassRings, true, MARS_ARCOLOGY_PALETTE.alabaster, [0, 0, 0, 0])
  }
}

/**
 * Emit the iconic ~140 m Central Solar Ring Spire (inspired by `direction_b_aurelia.jpg`):
 * sweeping flared alabaster structural fins buttressing wide into the plaza, rising around a
 * warm-lit fluted transit/observation shaft, and flaring out into an elevated glowing horizontal
 * Solar Collector Ring visible from 2+ km across Rift and from orbit.
 */
function emitSolarRingSpire(
  collector: ArcologyBatchCollector,
  spire: PlacedSolarSpire,
  originX: number,
  originY: number,
  originZ: number,
  heightAt: (x: number, z: number) => number,
  lod: ArcologyLod,
): void {
  const cx = spire.x - originX
  const cz = spire.z - originZ
  const baseY = spire.podiumTopY - originY
  const plinthBotY = spire.plinthBottomY - originY
  const h = spire.height
  const baseR = spire.baseRadius
  const ringOuter = spire.ringRadius
  const ringInner = spire.ringInnerRadius
  const finCount = spire.finCount
  const seed = spire.seed
  const phase = (seed * 0.213) % 1

  const radSegs = lod === 0 ? 32 : lod === 1 ? 22 : lod === 2 ? 14 : 10
  const gClear = (lx: number, ly: number, lz: number) =>
    Math.max(0, ly + originY - heightAt(lx + originX, lz + originZ))

  // ---------------------------------------------------------------------------
  // 1. GROUNDED CITADEL PLINTH & PLAZA PODIUM
  // ---------------------------------------------------------------------------
  const plinthLevels: readonly [number, number][] = [
    [plinthBotY, baseR * 1.24],
    [baseY - 2.0, baseR * 1.18],
    [baseY - 1.5, baseR * 1.10],
    [baseY, baseR * 1.04],
  ]
  const basaltR: LoftPt[][] = []
  const sandR: LoftPt[][] = []
  for (let i = 0; i < plinthLevels.length; i++) {
    const [py, pr] = plinthLevels[i]
    const ring: LoftPt[] = []
    for (let s = 0; s < radSegs; s++) {
      const a = (s / radSegs) * TAU
      const px = cx + Math.cos(a) * pr
      const pz = cz - Math.sin(a) * pr
      ring.push({ x: px, y: py, z: pz, groundClearance: gClear(px, py, pz) })
    }
    if (i <= 1) basaltR.push(ring)
    if (i >= 1) sandR.push(ring)
  }
  collector.addLoftStrip('solid', basaltR, true, MARS_ARCOLOGY_PALETTE.basalt, [ARCOLOGY_ROLE.basalt, 0, 0, phase])
  collector.addLoftStrip('solid', sandR, true, MARS_ARCOLOGY_PALETTE.sandstone, [ARCOLOGY_ROLE.sandstone, 2.5, 0, phase])
  collector.addCapFan(
    'solid',
    [cx, baseY, cz],
    sandR[sandR.length - 1].map(p => [p.x, p.y, p.z] as [number, number, number]),
    false,
    MARS_ARCOLOGY_PALETTE.sandstoneWarm,
    [ARCOLOGY_ROLE.sandstone, 5, 0, phase],
    5,
  )

  // Subtle cyan plaza halo ring around the base podium (LOD0/1).
  if (lod <= 1) {
    const cr = baseR * 1.12
    const cRings: LoftPt[][] = [baseY - 1.65, baseY - 1.25].map(cy => {
      const ring: LoftPt[] = []
      for (let s = 0; s < radSegs; s++) {
        const a = (s / radSegs) * TAU
        ring.push({ x: cx + Math.cos(a) * cr, y: cy, z: cz - Math.sin(a) * cr, groundClearance: 3.5 })
      }
      return ring
    })
    collector.addLoftStrip('solid', cRings, true, MARS_ARCOLOGY_PALETTE.cyanTrim, [ARCOLOGY_ROLE.cyanTrim, 3.5, 1.0, phase])
  }

  // ---------------------------------------------------------------------------
  // 2. FLUTED CENTRAL TRANSIT & OBSERVATION SHAFT (warm glowing spire core)
  // ---------------------------------------------------------------------------
  const shaftTopY = baseY + h - 6.5
  const shaftSegs = lod === 0 ? 18 : lod === 1 ? 12 : lod === 2 ? 8 : 5
  const coreRings: LoftPt[][] = []
  const circumCore = TAU * 8.6
  for (let iv = 0; iv <= shaftSegs; iv++) {
    const t = iv / shaftSegs
    const py = baseY + t * (shaftTopY - baseY)
    // Graceful pinched hourglass waist widening into a base hall and upper sky-conservatory atrium.
    const waist = 7.4 + 4.4 * Math.pow(Math.abs(t - 0.52) * 2, 2.2)
    const ring: LoftPt[] = []
    for (let s = 0; s <= radSegs; s++) {
      const frac = s / radSegs
      const a = frac * TAU
      ring.push({
        x: cx + Math.cos(a) * waist,
        y: py,
        z: cz - Math.sin(a) * waist,
        u: frac * circumCore,
        v: py - baseY,
      })
    }
    coreRings.push(ring)
  }
  collector.addLoftStrip('windows', coreRings, false, MARS_ARCOLOGY_PALETTE.alabaster, [0, 0, seed + 77, WINDOW_STYLE.spireCore])

  // Emerald atrium sky-garden collar encircling the spire base plaza (CCW in r,y for outward normals).
  const baseGardenR = baseR * 0.72
  const baseFoliageRings: LoftPt[][] = [
    [baseY + 0.1, baseGardenR - 1.8],
    [baseY + 0.1, baseGardenR + 1.8],
    [baseY + 1.8, baseGardenR + 2.4],
    [baseY + 2.4, baseGardenR],
    [baseY + 0.2, baseGardenR - 2.2],
  ].map(([fy, fr]) => {
    const ring: LoftPt[] = []
    for (let s = 0; s < radSegs; s++) {
      const a = (s / radSegs) * TAU
      const wave = 1 + 0.08 * Math.sin(a * finCount + seed)
      ring.push({ x: cx + Math.cos(a) * fr * wave, y: fy, z: cz - Math.sin(a) * fr * wave, groundClearance: 5 })
    }
    return ring
  })
  collector.addLoftStrip('foliage', baseFoliageRings, true, MARS_ARCOLOGY_PALETTE.emeraldMid, [0.55, 5, 0.9, phase], true)

  // ---------------------------------------------------------------------------
  // 3. SIX SWEEPING FLARED ALABASTER-TITANIUM STRUCTURAL FINS
  // ---------------------------------------------------------------------------
  const finSteps = lod === 0 ? 28 : lod === 1 ? 18 : lod === 2 ? 11 : 6
  const finRingY = baseY + h - 5.2
  for (let f = 0; f < finCount; f++) {
    const ang = (f / finCount) * TAU
    const rx = Math.cos(ang)
    const rz = -Math.sin(ang)
    // CCW tangent around +Y so lofted fin profiles keep strictly outward normals.
    const tx = -Math.sin(ang)
    const tz = -Math.cos(ang)

    const finRings: LoftPt[][] = []
    for (let k = 0; k <= finSteps; k++) {
      const u = k / finSteps
      const py = lerp(baseY - 1.5, finRingY, u)
      // Dramatic sweeping flare: wide roots at base (baseR), sleek pinch at u=0.52 (9.2m), sweeping lotus chalice flare into ring (ringInner + 6.5m)!
      const rootFlare = (baseR - 9.0) * Math.pow(Math.max(0, 1 - u / 0.48), 2.35)
      const crownFlare = (ringInner + 6.5 - 9.0) * Math.pow(Math.max(0, (u - 0.50) / 0.50), 2.45)
      const outerR = 9.0 + rootFlare + crownFlare
      const innerR = Math.max(6.4, outerR - lerp(3.6, 2.5, Math.sin(u * Math.PI)))
      const halfThick = lerp(1.55, 0.95, Math.sin(u * Math.PI)) * (u > 0.8 ? 1.25 : 1.0)
      const bevelW = halfThick * 0.55

      // 6-point bevelled aerodynamic fin cross-section at LOD0/1, 4-point diamond at LOD2/3.
      const pts: readonly [number, number][] = lod <= 1
        ? [
            [innerR, -bevelW],
            [(innerR + outerR) * 0.5, -halfThick],
            [outerR, -bevelW * 0.55],
            [outerR, bevelW * 0.55],
            [(innerR + outerR) * 0.5, halfThick],
            [innerR, bevelW],
          ]
        : [
            [innerR, 0],
            [(innerR + outerR) * 0.5, -halfThick],
            [outerR, 0],
            [(innerR + outerR) * 0.5, halfThick],
          ]

      const ring: LoftPt[] = []
      for (let p = 0; p < pts.length; p++) {
        const [radP, tanP] = pts[p]
        const px = cx + rx * radP + tx * tanP
        const pz = cz + rz * radP + tz * tanP
        ring.push({ x: px, y: py, z: pz, groundClearance: gClear(px, py, pz) })
      }
      finRings.push(ring)
    }
    collector.addLoftStrip('solid', finRings, true, MARS_ARCOLOGY_PALETTE.alabaster, [ARCOLOGY_ROLE.alabaster, 20, 0, phase])
  }

  // ---------------------------------------------------------------------------
  // 4. ELEVATED GLOWING HORIZONTAL SOLAR COLLECTOR RING (~134..140 m altitude!)
  // ---------------------------------------------------------------------------
  const ringMidY = baseY + h - 2.6
  const ringSegs = lod === 0 ? 40 : lod === 1 ? 26 : lod === 2 ? 16 : 12
  // Outer alabaster aerodynamic fairing profile of the Solar Collector Ring (CCW in r,y for outward normals).
  const ringOuterProfile: readonly [number, number][] = lod <= 1
    ? [
        [lerp(ringInner, ringOuter, 0.5), ringMidY - 2.5],
        [ringOuter - 1.4, ringMidY - 1.4],
        [ringOuter, ringMidY + 0.15],
        [ringOuter - 1.4, ringMidY + 1.4],
        [lerp(ringInner, ringOuter, 0.5), ringMidY + 2.6],
        [ringInner, ringMidY + 2.2],
        [ringInner - 1.2, ringMidY - 0.5],
        [ringInner, ringMidY - 2.3],
      ]
    : [
        [ringOuter - 1.2, ringMidY - 1.5],
        [ringOuter, ringMidY + 0.2],
        [ringInner, ringMidY + 2.2],
        [ringInner, ringMidY - 2.2],
      ]
  const haloRingLoft: LoftPt[][] = ringOuterProfile.map(([pr, py]) => {
    const ring: LoftPt[] = []
    for (let s = 0; s < ringSegs; s++) {
      const a = (s / ringSegs) * TAU
      ring.push({ x: cx + Math.cos(a) * pr, y: py, z: cz - Math.sin(a) * pr, groundClearance: h })
    }
    return ring
  })
  collector.addLoftStrip('solid', haloRingLoft, true, MARS_ARCOLOGY_PALETTE.alabaster, [ARCOLOGY_ROLE.alabaster, h, 0, phase], true)

  // Glowing golden-amber Solar Collector outer beacon rim (unmistakable from 2+ km & orbit!).
  const rimProfile: readonly [number, number][] = [
    [ringOuter - 0.3, ringMidY - 0.85],
    [ringOuter + 0.95, ringMidY - 0.25],
    [ringOuter + 0.95, ringMidY + 0.45],
    [ringOuter - 0.3, ringMidY + 0.95],
  ]
  const beaconLoft: LoftPt[][] = rimProfile.map(([pr, py]) => {
    const ring: LoftPt[] = []
    for (let s = 0; s < ringSegs; s++) {
      const a = (s / ringSegs) * TAU
      ring.push({ x: cx + Math.cos(a) * pr, y: py, z: cz - Math.sin(a) * pr, groundClearance: h })
    }
    return ring
  })
  collector.addLoftStrip('solid', beaconLoft, true, MARS_ARCOLOGY_PALETTE.solarGold, [ARCOLOGY_ROLE.solarGold, h, 1.35, phase], true)

  // Luminous golden collector underside disc (`windows` batch with `WINDOW_STYLE.solarCollector`, facing downward -Y).
  const emitterLoft: LoftPt[][] = [ringInner + 1.2, ringOuter - 2.0].map((pr, idx) => {
    const ring: LoftPt[] = []
    const py = idx === 0 ? ringMidY - 2.65 : ringMidY - 1.65
    for (let s = 0; s <= ringSegs; s++) {
      const frac = s / ringSegs
      const a = frac * TAU
      ring.push({
        x: cx + Math.cos(a) * pr,
        y: py,
        z: cz - Math.sin(a) * pr,
        u: frac * TAU * pr,
        v: pr,
      })
    }
    return ring
  })
  collector.addLoftStrip('windows', emitterLoft, false, MARS_ARCOLOGY_PALETTE.solarGold, [0, 0, seed, WINDOW_STYLE.solarCollector])

  // Upper dark photovoltaic collector deck band sitting on top of the ring (facing upward +Y).
  const pvLoft: LoftPt[][] = [
    [ringOuter - 2.6, ringMidY + 1.72],
    [ringInner + 1.5, ringMidY + 2.42],
  ].map(([pr, py]) => {
    const ring: LoftPt[] = []
    for (let s = 0; s < ringSegs; s++) {
      const a = (s / ringSegs) * TAU
      ring.push({ x: cx + Math.cos(a) * pr, y: py, z: cz - Math.sin(a) * pr, groundClearance: h })
    }
    return ring
  })
  collector.addLoftStrip('solid', pvLoft, true, MARS_ARCOLOGY_PALETTE.solarCollectorDark, [ARCOLOGY_ROLE.basalt, h, 0, phase])

  // Radial alabaster oculus spokes connecting central spire atrium to the inner Solar Collector Ring (LOD0/1/2).
  if (lod <= 2) {
    const spokeCount = lod === 0 ? finCount * 2 : finCount
    const spokeInnerR = 8.5
    const spokeOuterR = ringInner + 0.8
    const sW = 0.65
    const sH = 0.85
    for (let k = 0; k < spokeCount; k++) {
      const a = (k / spokeCount) * TAU
      const rx = Math.cos(a)
      const rz = -Math.sin(a)
      const tx = -Math.sin(a)
      const tz = -Math.cos(a)
      const spokeRings: LoftPt[][] = [spokeInnerR, spokeOuterR].map(sr => {
        const y = ringMidY - 0.6
        return [
          { x: cx + rx * sr + tx * sW, y: y - sH, z: cz + rz * sr + tz * sW, groundClearance: h },
          { x: cx + rx * sr + tx * sW, y: y + sH, z: cz + rz * sr + tz * sW, groundClearance: h },
          { x: cx + rx * sr - tx * sW, y: y + sH, z: cz + rz * sr - tz * sW, groundClearance: h },
          { x: cx + rx * sr - tx * sW, y: y - sH, z: cz + rz * sr - tz * sW, groundClearance: h },
        ]
      })
      collector.addLoftStrip('solid', spokeRings, true, MARS_ARCOLOGY_PALETTE.alabaster, [ARCOLOGY_ROLE.alabaster, h, 0, phase])
    }

    // Transparent curved sky-conservatory glass dome crowning the central atrium shaft.
    const oculusSegs = lod === 0 ? 20 : 12
    const domeRings: LoftPt[][] = []
    for (let dr = 0; dr <= 4; dr++) {
      const phi = (dr / 4) * (Math.PI * 0.46)
      const pr = Math.max(1.2, 11.4 * Math.cos(phi))
      const py = shaftTopY - 0.4 + Math.sin(phi) * 8.5
      const ring: LoftPt[] = []
      for (let s = 0; s < oculusSegs; s++) {
        const a = (s / oculusSegs) * TAU
        ring.push({ x: cx + Math.cos(a) * pr, y: py, z: cz - Math.sin(a) * pr })
      }
      domeRings.push(ring)
    }
    collector.addLoftStrip('glass', domeRings, true, MARS_ARCOLOGY_PALETTE.alabaster, [0, 0, 0, 0])
  }
}

/**
 * Deterministically generate iconic Vincent Callebaut helical bio-tower sites around `center`,
 * strictly respecting `isSiteClear(x, z, radius)` and inter-tower / spire clearances.
 */
export function generateHelicalTowerSites(opts: {
  center: { x: number; z: number }
  heightAt: (x: number, z: number) => number
  isSiteClear: SiteClearanceFn
  count?: number
  seed?: number
  spireFootprint?: { x: number; z: number; radius: number } | null
}): HelicalTowerSpec[] {
  const rng = arcologyRng((opts.seed ?? 2086) ^ 0x51a7c3)
  const targetCount = opts.count ?? 14
  const sites: HelicalTowerSpec[] = []

  // Two choreographed radial rings (inner landmark ring 78..135 m, outer boulevard skyline 140..215 m).
  const totalCandidates = Math.max(targetCount * 3, 42)
  for (let i = 0; i < totalCandidates && sites.length < targetCount; i++) {
    const innerRing = i % 2 === 0
    const baseAngle = (i / totalCandidates) * TAU + (rng() - 0.5) * 0.34
    const baseDist = innerRing ? lerp(78, 134, rng()) : lerp(140, 212, rng())
    const radius = lerp(11.2, 17.8, rng())
    // Tallest hero towers stand closer to the central Solar Ring Spire, stepping gracefully down outward.
    const height = innerRing ? lerp(76, 115, rng()) : lerp(55, 92, rng())
    const twistDeg = lerp(62, 108, rng())
    const twistDir: 1 | -1 = i % 2 === 0 ? 1 : -1
    const footRadius = radius * 1.28

    // Try primary position plus small radial/angular nudges to dodge roads cleanly.
    const nudges: readonly [number, number][] = [
      [0, 0],
      [14, 0.08],
      [-14, -0.08],
      [24, -0.14],
      [-22, 0.14],
      [34, 0.22],
    ]
    for (const [dR, dA] of nudges) {
      const dist = baseDist + dR
      const ang = baseAngle + dA
      const wx = opts.center.x + Math.cos(ang) * dist
      const wz = opts.center.z + Math.sin(ang) * dist
      const clearRadius = footRadius + ROAD_MARGIN_M

      if (!opts.isSiteClear(wx, wz, clearRadius)) continue

      // Clearance from Solar Ring Spire.
      if (opts.spireFootprint) {
        const sd = Math.hypot(wx - opts.spireFootprint.x, wz - opts.spireFootprint.z)
        if (sd < opts.spireFootprint.radius + footRadius + 24) continue
      }

      // Clearance from already-placed towers (generous breathing room for skybridges & vistas).
      let overlaps = false
      for (let j = 0; j < sites.length; j++) {
        const other = sites[j]
        const minGap = other.radius * 1.28 + footRadius + 18
        if (Math.hypot(wx - other.x, wz - other.z) < minGap) {
          overlaps = true
          break
        }
      }
      if (overlaps) continue

      // Avoid placing a sheer vertical bio-tower directly on an extreme cliff shear (> 24 m drop across footprint).
      const elev = sampleFootprintElevation(opts.heightAt, wx, wz, footRadius, 8)
      if (elev.max - elev.min > 24) continue

      sites.push({
        x: wx,
        z: wz,
        height,
        radius,
        twistDeg,
        twistDir,
        ribCount: radius >= 14.5 ? 4 : 3,
        yaw: rng() * TAU,
        seed: (opts.seed ?? 2086) * 31 + sites.length * 17 + 13,
      })
      break
    }
  }

  return sites
}

/**
 * Build the merged Vincent Callebaut Helical Bio-Tower skyline and iconic ~140 m Central Solar Ring Spire.
 *
 * Returns a clean runtime handle `{ group, colliders, colliderSpecs, towers, solarSpire, lodStats,
 * materials, draw(dt, camPos, night, roomTimeSec, fovDeg?), fixedUpdate(playerPos), dispose() }`.
 */
export function buildHelicalSkyline(opts: HelicalSkylineOptions = {}): HelicalSkylineResult {
  const centerX = opts.center?.x ?? 0
  const centerZ = opts.center?.z ?? 0
  const heightAt = opts.heightAt ?? (opts.ground ? (x, z) => opts.ground!.heightAt(x, z) : () => opts.center?.y ?? 0)
  const isSiteClear: SiteClearanceFn = opts.isSiteClear ?? (() => true)
  const seed = opts.seed ?? 2086
  const worldSize = opts.worldSize ?? 0
  const lodScale = clamp(opts.lodScale ?? 1, 0.25, 2.0)

  const ownsMaterials = !opts.materials
  const materials = opts.materials ?? createArcologyMaterials({ applyPlanetCurve: opts.applyPlanetCurve })

  // 1. Place the iconic ~140 m Central Solar Ring Spire (strictly honoring `isSiteClear`).
  let placedSpire: PlacedSolarSpire | null = null
  if (opts.includeSolarSpire !== false) {
    const sOverrides = opts.solarSpireSite ?? {}
    const baseRadius = sOverrides.baseRadius ?? SOLAR_RING_SPIRE_DEFAULTS.baseRadius
    const footRadius = baseRadius * 1.24
    const clearR = footRadius + ROAD_MARGIN_M
    const baseX = sOverrides.x ?? centerX
    const baseZ = sOverrides.z ?? centerZ

    // Search center first, then a tight spiral around center if a central road occupies exact origin.
    let spireX: number | null = null
    let spireZ: number | null = null
    const spireOffsets: [number, number][] = [[0, 0]]
    for (let ring = 1; ring <= 4; ring++) {
      const dist = ring * 22
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * TAU
        spireOffsets.push([Math.cos(a) * dist, Math.sin(a) * dist])
      }
    }
    for (const [ox, oz] of spireOffsets) {
      const candX = baseX + ox
      const candZ = baseZ + oz
      if (isSiteClear(candX, candZ, clearR)) {
        spireX = candX
        spireZ = candZ
        break
      }
    }

    if (spireX !== null && spireZ !== null) {
      const elev = sampleFootprintElevation(heightAt, spireX, spireZ, footRadius + 1.5, 16)
      const spireH = sOverrides.height ?? SOLAR_RING_SPIRE_DEFAULTS.height
      const plinthBottomY = elev.min - 7.0
      const podiumTopY = elev.max + 5.0
      placedSpire = {
        x: spireX,
        z: spireZ,
        height: spireH,
        baseRadius,
        ringRadius: sOverrides.ringRadius ?? SOLAR_RING_SPIRE_DEFAULTS.ringRadius,
        ringInnerRadius: sOverrides.ringInnerRadius ?? SOLAR_RING_SPIRE_DEFAULTS.ringInnerRadius,
        finCount: sOverrides.finCount ?? SOLAR_RING_SPIRE_DEFAULTS.finCount,
        seed: sOverrides.seed ?? seed + 9001,
        groundMinY: elev.min,
        groundMaxY: elev.max,
        plinthBottomY,
        podiumTopY,
        crownTopY: podiumTopY + spireH,
        footRadius,
      }
    }
  }

  // 2. Place Helical Bio-Towers (either caller-supplied sites filtered by `isSiteClear`, or procedural skyline).
  const rawSites: readonly HelicalTowerSpec[] = opts.sites
    ? opts.sites.filter(s => isSiteClear(s.x, s.z, s.radius * 1.28 + ROAD_MARGIN_M))
    : generateHelicalTowerSites({
        center: { x: centerX, z: centerZ },
        heightAt,
        isSiteClear,
        count: opts.towerCount ?? 14,
        seed,
        spireFootprint: placedSpire ? { x: placedSpire.x, z: placedSpire.z, radius: placedSpire.footRadius } : null,
      })

  const towers: PlacedHelicalTower[] = rawSites.map(spec => {
    const footRadius = spec.radius * 1.28
    const elev = sampleFootprintElevation(heightAt, spec.x, spec.z, footRadius + 1.2, 12)
    const plinthBottomY = elev.min - 6.0
    const podiumTopY = elev.max + 4.5
    return {
      ...spec,
      groundMinY: elev.min,
      groundMaxY: elev.max,
      plinthBottomY,
      podiumTopY,
      crownTopY: podiumTopY + spec.height,
      footRadius,
    }
  })

  // Local origin anchor at metropolis center for floating-point precision & clean toroidal wrap translation.
  const originY = opts.center?.y ?? heightAt(centerX, centerZ)
  const group = new THREE.Group()
  group.name = 'MarsMetropolisHelicalSkyline'
  group.position.set(centerX, originY, centerZ)

  // 3. Build merged 4-batch meshes for discrete LOD 0, 1, 2, 3.
  const lodGroups: LodMeshGroup[] = []
  const lodStats: LodBatchStats[] = []
  const transparentMeshes: THREE.Mesh[] = []
  const geometries: THREE.BufferGeometry[] = []

  for (const lod of [0, 1, 2, 3] as const) {
    const collector = new ArcologyBatchCollector()
    if (placedSpire) {
      emitSolarRingSpire(collector, placedSpire, centerX, originY, centerZ, heightAt, lod)
    }
    for (let i = 0; i < towers.length; i++) {
      emitHelicalTower(collector, towers[i], centerX, originY, centerZ, heightAt, lod)
    }
    const built = collector.buildGeometries()
    lodStats.push({
      lod,
      drawCalls: built.stats.drawCalls,
      triangles: built.stats.triangles,
      vertices: built.stats.vertices,
      byBatch: built.stats.byBatch,
    })

    const makeMesh = (
      geom: THREE.BufferGeometry | null,
      mat: THREE.MeshStandardNodeMaterial,
      name: string,
      castShadow: boolean,
      isGlass: boolean,
    ): THREE.Mesh | null => {
      if (!geom) return null
      geometries.push(geom)
      const mesh = new THREE.Mesh(geom, mat)
      mesh.name = `${name}-LOD${lod}`
      mesh.castShadow = castShadow && lod <= 1
      mesh.receiveShadow = !isGlass
      mesh.visible = lod === 0
      mesh.userData.lodFade = 1
      if (isGlass) {
        registerAcrossWater(mesh, 'above')
        transparentMeshes.push(mesh)
      }
      group.add(mesh)
      return mesh
    }

    const solidMesh = makeMesh(built.solid, materials.solid, 'mars-skyline-solid', true, false)
    const winMesh = makeMesh(built.windows, materials.windows, 'mars-skyline-windows', false, false)
    const glassMesh = makeMesh(built.glass, materials.glass, 'mars-skyline-glass', false, true)
    const folMesh = makeMesh(built.foliage, materials.foliage, 'mars-skyline-foliage', true, false)
    const all = [solidMesh, winMesh, glassMesh, folMesh].filter((m): m is THREE.Mesh => m !== null)
    lodGroups.push({ lod, solid: solidMesh, windows: winMesh, glass: glassMesh, foliage: folMesh, all })
  }

  // 4. Build solid Rapier base/plinth colliders (`GROUP_TERRAIN`) around every grounded foundation.
  const colliderSpecs: PlinthColliderSpec[] = []
  if (placedSpire) {
    // Grounded podium + lower spire shaft collider.
    const podiumHalfH = Math.max(4, (placedSpire.podiumTopY + 12 - placedSpire.plinthBottomY) * 0.5)
    colliderSpecs.push({
      kind: 'cylinder',
      x: placedSpire.x,
      y: placedSpire.plinthBottomY + podiumHalfH,
      z: placedSpire.z,
      halfHeight: podiumHalfH,
      radius: placedSpire.baseRadius * 1.12,
      label: 'solar-ring-spire-plinth',
    })
    // Fluted central shaft collider up to collector ring underside.
    const shaftBot = placedSpire.podiumTopY + 10
    const shaftTop = placedSpire.crownTopY - 6
    const shaftHalfH = Math.max(4, (shaftTop - shaftBot) * 0.5)
    colliderSpecs.push({
      kind: 'cylinder',
      x: placedSpire.x,
      y: shaftBot + shaftHalfH,
      z: placedSpire.z,
      halfHeight: shaftHalfH,
      radius: 9.2,
      label: 'solar-ring-spire-shaft',
    })
  }
  for (let i = 0; i < towers.length; i++) {
    const t = towers[i]
    const topY = t.podiumTopY + t.height * 0.92
    const halfH = Math.max(4, (topY - t.plinthBottomY) * 0.5)
    colliderSpecs.push({
      kind: 'cylinder',
      x: t.x,
      y: t.plinthBottomY + halfH,
      z: t.z,
      halfHeight: halfH,
      radius: t.radius * 1.14,
      label: `helical-tower-${i}`,
    })
  }

  const colliders: RAPIER.Collider[] = []
  const baseColliderPos: { x: number; y: number; z: number }[] = []
  if (opts.world) {
    const interactionGroups = groups(GROUP_TERRAIN, GROUP_ALL)
    for (let i = 0; i < colliderSpecs.length; i++) {
      const spec = colliderSpecs[i]
      const desc = RAPIER.ColliderDesc.cylinder(spec.halfHeight, spec.radius ?? 10)
        .setTranslation(spec.x, spec.y, spec.z)
        .setCollisionGroups(interactionGroups)
      colliders.push(opts.world.createCollider(desc))
      baseColliderPos.push({ x: spec.x, y: spec.y, z: spec.z })
    }
  }

  // 5. Runtime LOD cross-fade (`LodField`) + toroidal wrap support.
  const lodField = new LodField(SKYLINE_LOD_KIND, 1)
  const scaledReaches = SKYLINE_REACHES.map(r => r * lodScale)
  let wrapOffsetX = 0
  let wrapOffsetZ = 0
  let disposed = false

  function computeWrapOffset(px: number, pz: number): [number, number] {
    if (!(worldSize > 0)) return [0, 0]
    const wx = nearestImage(centerX, px, worldSize)
    const wz = nearestImage(centerZ, pz, worldSize)
    return [wx - centerX, wz - centerZ]
  }

  function draw(
    dt: number,
    camPos: { x: number; y: number; z: number },
    night: number,
    roomTimeSec: number,
    fovDeg = 80,
  ): void {
    if (disposed) return
    materials.uniforms.night.value = clamp(Number.isFinite(night) ? night : 0, 0, 1)
    materials.uniforms.time.value = Number.isFinite(roomTimeSec) ? roomTimeSec : 0

    const [ox, oz] = computeWrapOffset(camPos.x, camPos.z)
    group.position.set(centerX + ox, originY, centerZ + oz)

    // Measure distance to the nearest structure in the skyline so driving up to an outer tower always triggers LOD0.
    let nearestDist = Math.hypot(centerX + ox - camPos.x, originY + 40 - camPos.y, centerZ + oz - camPos.z)
    if (placedSpire) {
      const d = Math.max(0, Math.hypot(placedSpire.x + ox - camPos.x, placedSpire.podiumTopY + 35 - camPos.y, placedSpire.z + oz - camPos.z) - placedSpire.footRadius)
      if (d < nearestDist) nearestDist = d
    }
    for (let i = 0; i < towers.length; i++) {
      const t = towers[i]
      const d = Math.max(0, Math.hypot(t.x + ox - camPos.x, t.podiumTopY + t.height * 0.35 - camPos.y, t.z + oz - camPos.z) - t.footRadius)
      if (d < nearestDist) nearestDist = d
    }

    lodField.begin()
    const activeLod = lodField.step(0, nearestDist * lodViewFactor(fovDeg), Math.max(0, dt), scaledReaches)
    const leavingLod = lodField.from[0]
    const mixVal = lodField.mix[0]

    for (let i = 0; i < lodGroups.length; i++) {
      const g = lodGroups[i]
      const isArriving = g.lod === activeLod
      const isLeaving = !isArriving && g.lod === leavingLod && mixVal < 1
      const vis = isArriving || isLeaving
      const fade = isArriving ? lodFadeValue(mixVal, false) : isLeaving ? lodFadeValue(mixVal, true) : 1
      for (let m = 0; m < g.all.length; m++) {
        g.all[m].visible = vis
        g.all[m].userData.lodFade = fade
      }
    }
  }

  function fixedUpdate(playerPos: { x: number; y: number; z: number }): void {
    if (disposed || colliders.length === 0 || !(worldSize > 0)) return
    const [ox, oz] = computeWrapOffset(playerPos.x, playerPos.z)
    if (ox === wrapOffsetX && oz === wrapOffsetZ) return
    wrapOffsetX = ox
    wrapOffsetZ = oz
    for (let i = 0; i < colliders.length; i++) {
      const b = baseColliderPos[i]
      colliders[i].setTranslation({ x: b.x + ox, y: b.y, z: b.z + oz })
    }
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    for (let i = 0; i < transparentMeshes.length; i++) {
      unregisterAcrossWater(transparentMeshes[i])
    }
    group.removeFromParent()
    for (let i = 0; i < geometries.length; i++) {
      geometries[i].dispose()
    }
    if (ownsMaterials) {
      materials.dispose()
    }
    if (opts.world) {
      for (let i = 0; i < colliders.length; i++) {
        opts.world.removeCollider(colliders[i], true)
      }
    }
  }

  return {
    group,
    colliders,
    colliderSpecs,
    towers,
    solarSpire: placedSpire,
    lodStats,
    materials,
    draw,
    fixedUpdate,
    dispose,
  }
}
