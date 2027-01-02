/**
 * ABIBOO Studio Nüwa-Inspired Canyon-Carved Terraced Arcologies for Mars Metropolis (#2086).
 *
 * Stepped curved amphitheater residential megastructures (`4 to 10` cascading tiers, `30 to 65 m`
 * wide) that sample the real Martian canyon slope underneath, face downhill toward the metropolis
 * basin, and step organically UP the canyon walls with deep basalt/sandstone foundations sinking
 * cleanly into bedrock (zero floating corners even on steep canyon scarps).
 *
 * Each terrace tier features:
 *  - Dark basalt anchor footing + warm sintered Martian sandstone curved retaining parapet,
 *  - Deep recessed curved panoramic residential living gallery (staggered 100k warm window grid),
 *  - Overhanging crisp alabaster-titanium sun-louvers & structural fin piers,
 *  - Cascading backlit emerald hanging sky-garden planters spilling over every terrace lip,
 *  - Sleek curved glass promenade balustrades registered with `registerAcrossWater`.
 *
 * Merged into at most 4 compact material batches (`solid`, `windows`, `glass`, `foliage`) across
 * discrete LOD0..3 with `LodField` cross-fades, strict `isSiteClear` road clearance, and solid
 * `GROUP_TERRAIN` Rapier colliders.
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
  sampleTerrainGradient,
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
const BEDROCK_SINK_M = 6.0
const ARCOLOGY_REACHES = [155, 390, 890] as const

const ARCOLOGY_LOD_KIND = registerLodKind({
  id: 'mars.canyonArcologies',
  levels: ['hero', 'standard', 'mid', 'horizon'],
  reaches: () => ARCOLOGY_REACHES,
  transition: 'dither',
  shadow: 'none',
})

export interface CanyonArcologySpec {
  /** World X coordinate of the front-center anchor (m). */
  readonly x: number
  /** World Z coordinate of the front-center anchor (m). */
  readonly z: number
  /** Facing direction (rad, 0 = +Z, PI/2 = +X): points downhill toward the city basin. */
  readonly yaw: number
  /** Front amphitheater arc chord width (30..65 m). */
  readonly width: number
  /** Number of cascading stepped terrace tiers (4..10). */
  readonly tiers: number
  /** Curved amphitheater angular sweep in degrees (50..95 deg). */
  readonly arcDeg?: number
  /** Horizontal setback depth per stepped terrace tier (default 4.8 m). */
  readonly tierDepth?: number
  /** Vertical architectural storey rise per terrace tier (default 4.2 m). */
  readonly tierRise?: number
  /** Deterministic seed for residential apartment occupancy & foliage variation. */
  readonly seed: number
}

export interface PlacedCanyonArcology extends CanyonArcologySpec {
  readonly arcDeg: number
  readonly tierDepth: number
  readonly tierRise: number
  readonly curveRadius: number
  readonly totalDepth: number
  readonly minGroundY: number
  readonly maxGroundY: number
  readonly foundationBottomY: number
  readonly tierElevations: readonly number[]
  readonly topTerraceY: number
  readonly clearanceRadius: number
}

export interface CanyonArcologiesOptions {
  /** Metropolis origin in world coordinates (default `{ x: 0, z: 0 }`). */
  readonly center?: { readonly x: number; readonly y?: number; readonly z: number }
  /** Terrain height query `(x, z) => y`. Optional if `ground` is provided. */
  readonly heightAt?: (x: number, z: number) => number
  /** Optional `HeightSampler`-compatible object. */
  readonly ground?: HeightSamplerLike
  /** Optional Rapier physics world for solid `GROUP_TERRAIN` base/retaining colliders. */
  readonly world?: RAPIER.World
  /** Optional toroidal planet wrap size (m). */
  readonly worldSize?: number
  /** Road & pad clearance predicate: returns `true` iff circle `(x, z, radius)` is clear. */
  readonly isSiteClear?: SiteClearanceFn
  /** Optional explicit arcology placements (filtered by `isSiteClear`). */
  readonly sites?: readonly CanyonArcologySpec[]
  /** Target procedural terraced canyon neighborhood count (default 10). */
  readonly count?: number
  /** Deterministic layout seed (default 2086). */
  readonly seed?: number
  /** Optional shared `ArcologyMaterialSet` (owned by caller if passed). */
  readonly materials?: ArcologyMaterialSet
  /** Apply round-planet curvature shader hook (default true). */
  readonly applyPlanetCurve?: boolean
  /** LOD switch distance multiplier (default 1). */
  readonly lodScale?: number
}

export interface CanyonArcologiesResult extends MarsArchitectureResult {
  readonly arcologies: readonly PlacedCanyonArcology[]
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

/**
 * Evaluate a point on a curved terraced amphitheater tier in world XZ.
 *
 * Frame convention (yaw = 0 faces +Z toward the canyon basin):
 *  - Forward `F = (sin(yaw), cos(yaw))` points downhill / outward toward viewer.
 *  - Right   `R = (cos(yaw), -sin(yaw))` points to the viewer's right so `R x +Y = +F`.
 *  - `alpha` in `[-halfArc, +halfArc]` sweeps left-to-right across the curved facade.
 *  - Increasing `tier` steps back uphill (`-F`) while nesting the curved terrace bowl cleanly.
 */
function arcologyPointXZ(
  cx: number,
  cz: number,
  yaw: number,
  curveRadius: number,
  tierDepth: number,
  tier: number,
  alpha: number,
  radialOffset: number,
): { x: number; z: number; nx: number; nz: number } {
  const fx = Math.sin(yaw)
  const fz = Math.cos(yaw)
  const rx = Math.cos(yaw)
  const rz = -Math.sin(yaw)

  // Outer tiers bow gracefully forward into the canyon; upper tiers step back up the slope.
  const rTier = Math.max(8, curveRadius - tier * tierDepth * 0.45 + radialOffset)
  const backShift = tier * tierDepth * 0.55
  const sa = Math.sin(alpha)
  const ca = Math.cos(alpha)

  const localR = sa * rTier
  const localF = ca * rTier - curveRadius - backShift
  const x = cx + rx * localR + fx * localF
  const z = cz + rz * localR + fz * localF
  const nx = rx * sa + fx * ca
  const nz = rz * sa + fz * ca
  return { x, z, nx, nz }
}

/** Verify every zone of an arcology's curved footprint clears roads via `isSiteClear`. */
function isArcologyFootprintClear(
  spec: { x: number; z: number; yaw: number; width: number; tiers: number; arcDeg: number; tierDepth: number },
  isSiteClear: SiteClearanceFn,
): boolean {
  const halfArc = (spec.arcDeg * DEG2RAD) * 0.5
  const curveR = spec.width / Math.max(0.45, 2 * Math.sin(halfArc))
  const subRadius = Math.max(6, Math.min(spec.width * 0.24, 14)) + ROAD_MARGIN_M

  // Check front, mid, and rear tiers across left, center, and right arc stations.
  const tierChecks = [0, Math.floor(spec.tiers * 0.5), spec.tiers - 1]
  for (const t of tierChecks) {
    for (const frac of [-1, -0.5, 0, 0.5, 1]) {
      const pt = arcologyPointXZ(spec.x, spec.z, spec.yaw, curveR, spec.tierDepth, t, frac * halfArc, 0)
      if (!isSiteClear(pt.x, pt.z, subRadius)) return false
    }
  }
  return true
}

/** Survey terrain elevations beneath every tier of a candidate canyon arcology and compute grounded floor levels. */
function groundArcology(
  spec: CanyonArcologySpec,
  heightAt: (x: number, z: number) => number,
): PlacedCanyonArcology {
  const width = clamp(spec.width, 30, 65)
  const tiers = Math.round(clamp(spec.tiers, 4, 10))
  const arcDeg = clamp(spec.arcDeg ?? 68, 50, 95)
  const tierDepth = clamp(spec.tierDepth ?? 4.8, 3.6, 6.8)
  const tierRise = clamp(spec.tierRise ?? 4.2, 3.4, 5.2)
  const halfArc = (arcDeg * DEG2RAD) * 0.5
  const curveRadius = width / Math.max(0.45, 2 * Math.sin(halfArc))

  let minGroundY = Infinity
  let maxGroundY = -Infinity
  const tierElevations: number[] = []
  const sampleCount = 7

  for (let t = 0; t < tiers; t++) {
    let tierMaxG = -Infinity
    let tierMeanG = 0
    for (let s = 0; s <= sampleCount; s++) {
      const alpha = lerp(-halfArc, halfArc, s / sampleCount)
      const front = arcologyPointXZ(spec.x, spec.z, spec.yaw, curveRadius, tierDepth, t, alpha, 1.4)
      const back = arcologyPointXZ(spec.x, spec.z, spec.yaw, curveRadius, tierDepth, t, alpha, -tierDepth)
      const hf = heightAt(front.x, front.z)
      const hb = heightAt(back.x, back.z)
      minGroundY = Math.min(minGroundY, hf, hb)
      maxGroundY = Math.max(maxGroundY, hf, hb)
      tierMaxG = Math.max(tierMaxG, hf)
      tierMeanG += hf
    }
    tierMeanG /= sampleCount + 1
    // Follow the real canyon slope organically while maintaining full navigable storey headroom.
    const prevY = t === 0 ? Math.max(tierMeanG + 2.2, tierMaxG + 0.6) : tierElevations[t - 1] + tierRise
    const slopeGuidedY = Math.max(prevY, tierMaxG + 0.85)
    tierElevations.push(slopeGuidedY)
  }

  const foundationBottomY = minGroundY - BEDROCK_SINK_M
  const topTerraceY = tierElevations[tierElevations.length - 1] + tierRise
  const totalDepth = tiers * tierDepth
  const clearanceRadius = Math.hypot(width * 0.5, totalDepth * 0.6)

  return {
    ...spec,
    width,
    tiers,
    arcDeg,
    tierDepth,
    tierRise,
    curveRadius,
    totalDepth,
    minGroundY,
    maxGroundY,
    foundationBottomY,
    tierElevations,
    topTerraceY,
    clearanceRadius,
  }
}

/**
 * Emit one Nüwa canyon-carved terraced amphitheater arcology into the 4-batch collector at `lod`.
 *
 * Every retaining foundation wall and side flank drops cleanly below the local sampled terrain
 * (`localGroundY - BEDROCK_SINK_M`) so zero corners float on steep Martian canyon slopes.
 */
function emitCanyonArcology(
  collector: ArcologyBatchCollector,
  arc: PlacedCanyonArcology,
  originX: number,
  originY: number,
  originZ: number,
  heightAt: (x: number, z: number) => number,
  lod: ArcologyLod,
): void {
  const halfArc = (arc.arcDeg * DEG2RAD) * 0.5
  const arcSegs = lod === 0 ? 14 : lod === 1 ? 10 : lod === 2 ? 6 : 4
  const phase = (arc.seed * 0.173) % 1
  const parapetH = 1.15
  const galleryRecess = -1.85
  const louverOverhang = 1.35

  const toLocal = (wx: number, wy: number, wz: number): [number, number, number] => [
    wx - originX,
    wy - originY,
    wz - originZ,
  ]

  // Helper to evaluate a world-space point & local terrain elevation on tier `t`.
  const samplePt = (tier: number, alpha: number, dr: number) => {
    const p = arcologyPointXZ(arc.x, arc.z, arc.yaw, arc.curveRadius, arc.tierDepth, tier, alpha, dr)
    return { ...p, groundY: heightAt(p.x, p.z) }
  }

  for (let t = 0; t < arc.tiers; t++) {
    const deckY = arc.tierElevations[t]
    const nextDeckY = t + 1 < arc.tiers ? arc.tierElevations[t + 1] : deckY + arc.tierRise
    const soffitY = nextDeckY - 0.58
    const galleryTopY = soffitY - 0.12
    const galleryBotY = deckY + parapetH * 0.72
    const prevDeckY = t > 0 ? arc.tierElevations[t - 1] : deckY - 4.0

    // At LOD3, merge thin louver/parapet trims slightly thicker so the cascading silhouette holds from 1+ km.
    const tierArcLength = (arc.curveRadius - t * arc.tierDepth * 0.45) * (halfArc * 2)

    // Precompute arc station coordinates for this tier's front parapet, recessed gallery, and rear wall.
    const frontPts = [] as ReturnType<typeof samplePt>[]
    const recessPts = [] as ReturnType<typeof samplePt>[]
    const rearPts = [] as ReturnType<typeof samplePt>[]
    const overhangPts = [] as ReturnType<typeof samplePt>[]

    for (let s = 0; s <= arcSegs; s++) {
      const alpha = lerp(-halfArc, halfArc, s / arcSegs)
      frontPts.push(samplePt(t, alpha, 0.35))
      recessPts.push(samplePt(t, alpha, galleryRecess))
      rearPts.push(samplePt(t, alpha, -arc.tierDepth - 2.2))
      overhangPts.push(samplePt(t, alpha, louverOverhang))
    }

    // -------------------------------------------------------------------------
    // 1. DEEP BEDROCK BASALT SKIRT & WARM SANDSTONE CURVED RETAINING PARAPET
    // -------------------------------------------------------------------------
    const skirtBottomRing: LoftPt[] = []
    const skirtMidRing: LoftPt[] = []
    const parapetBotRing: LoftPt[] = []
    const parapetTopRing: LoftPt[] = []
    const deckBackRing: LoftPt[] = []

    for (let s = 0; s <= arcSegs; s++) {
      const fp = frontPts[s]
      const rp = recessPts[s]
      // Guarantee every retaining foundation pier sinks deeply into Martian bedrock (zero floating corners!).
      const footY = t === 0
        ? Math.min(fp.groundY - BEDROCK_SINK_M, arc.foundationBottomY)
        : Math.min(prevDeckY - 0.85, fp.groundY - BEDROCK_SINK_M)
      const basaltTopY = Math.min(deckY - 0.35, Math.max(footY + 1.2, fp.groundY + 1.4))
      const flaredX = fp.x + fp.nx * 0.65
      const flaredZ = fp.z + fp.nz * 0.65

      const [bx, by, bz] = toLocal(flaredX, footY, flaredZ)
      const [mx, my, mz] = toLocal(fp.x + fp.nx * 0.25, basaltTopY, fp.z + fp.nz * 0.25)
      const [px, py, pz] = toLocal(fp.x, deckY - 0.2, fp.z)
      const [tx, ty, tz] = toLocal(fp.x, deckY + parapetH, fp.z)
      const [dx, dy, dz] = toLocal(rp.x, deckY, rp.z)

      skirtBottomRing.push({ x: bx, y: by, z: bz, groundClearance: Math.max(0, footY - fp.groundY) })
      skirtMidRing.push({ x: mx, y: my, z: mz, groundClearance: Math.max(0, basaltTopY - fp.groundY) })
      parapetBotRing.push({ x: px, y: py, z: pz, groundClearance: Math.max(0, deckY - 0.2 - fp.groundY) })
      parapetTopRing.push({ x: tx, y: ty, z: tz, groundClearance: Math.max(0, deckY + parapetH - fp.groundY) })
      deckBackRing.push({ x: dx, y: dy, z: dz, groundClearance: Math.max(0, deckY - rp.groundY) })
    }

    // Dark basalt retaining footing anchored into canyon bedrock.
    collector.addLoftStrip(
      'solid',
      [skirtBottomRing, skirtMidRing],
      false,
      MARS_ARCOLOGY_PALETTE.basalt,
      [ARCOLOGY_ROLE.basalt, 0, 0, phase],
    )
    // Warm sintered Martian sandstone retaining fascia & parapet lip.
    collector.addLoftStrip(
      'solid',
      [skirtMidRing, parapetBotRing, parapetTopRing],
      false,
      MARS_ARCOLOGY_PALETTE.sandstone,
      [ARCOLOGY_ROLE.sandstone, 1.5, 0, phase],
    )
    // Sandstone promenade walkway floor connecting parapet to recessed living gallery.
    collector.addLoftStrip(
      'solid',
      [parapetTopRing, deckBackRing],
      false,
      MARS_ARCOLOGY_PALETTE.sandstoneWarm,
      [ARCOLOGY_ROLE.sandstone, 3.5, 0, phase],
    )

    // Left & right grounded sandstone/basalt side cheek walls (sealing both ends into the canyon wall!).
    for (const side of [0, arcSegs] as const) {
      const fp = frontPts[side]
      const bp = rearPts[side]
      const footF = Math.min(fp.groundY - BEDROCK_SINK_M, arc.foundationBottomY)
      const footB = Math.min(bp.groundY - BEDROCK_SINK_M, arc.foundationBottomY)
      const topY = nextDeckY
      const pFrontBot = toLocal(fp.x, footF, fp.z)
      const pFrontTop = toLocal(fp.x, topY, fp.z)
      const pBackTop = toLocal(bp.x, topY, bp.z)
      const pBackBot = toLocal(bp.x, footB, bp.z)
      const clearF = Math.max(0, topY - fp.groundY)
      const clearB = Math.max(0, topY - bp.groundY)
      if (side === 0) {
        // Left cheek faces -R (outward left).
        collector.addQuad(
          'solid',
          pBackBot,
          pFrontBot,
          pFrontTop,
          pBackTop,
          MARS_ARCOLOGY_PALETTE.sandstoneDark,
          [ARCOLOGY_ROLE.sandstone, 1, 0, phase],
          undefined,
          [0, 0, clearF, clearB],
        )
      } else {
        // Right cheek faces +R (outward right).
        collector.addQuad(
          'solid',
          pFrontBot,
          pBackBot,
          pBackTop,
          pFrontTop,
          MARS_ARCOLOGY_PALETTE.sandstoneDark,
          [ARCOLOGY_ROLE.sandstone, 1, 0, phase],
          undefined,
          [0, 0, clearB, clearF],
        )
      }
    }

    // -------------------------------------------------------------------------
    // 2. RECESSED CURVED PANORAMIC LIVING GALLERY (staggered 100k window grid)
    // -------------------------------------------------------------------------
    const winBotRing: LoftPt[] = []
    const winTopRing: LoftPt[] = []
    for (let s = 0; s <= arcSegs; s++) {
      const rp = recessPts[s]
      const uM = (s / arcSegs) * tierArcLength
      const [x0, y0, z0] = toLocal(rp.x, galleryBotY, rp.z)
      const [x1, y1, z1] = toLocal(rp.x, galleryTopY, rp.z)
      winBotRing.push({ x: x0, y: y0, z: z0, u: uM, v: t * arc.tierRise })
      winTopRing.push({ x: x1, y: y1, z: z1, u: uM, v: t * arc.tierRise + (galleryTopY - galleryBotY) })
    }
    collector.addLoftStrip(
      'windows',
      [winBotRing, winTopRing],
      false,
      MARS_ARCOLOGY_PALETTE.alabaster,
      [0, 0, arc.seed + t * 11, WINDOW_STYLE.residential],
    )

    // -------------------------------------------------------------------------
    // 3. OVERHANGING ALABASTER-TITANIUM SUN-LOUVERS & STRUCTURAL EYEBROW SLABS
    // -------------------------------------------------------------------------
    const louverBackBot: LoftPt[] = []
    const louverTipBot: LoftPt[] = []
    const louverTipTop: LoftPt[] = []
    const louverBackTop: LoftPt[] = []
    const louverThick = lod === 3 ? 0.85 : 0.56
    for (let s = 0; s <= arcSegs; s++) {
      const rp = recessPts[s]
      const op = overhangPts[s]
      const [x0, y0, z0] = toLocal(rp.x, soffitY, rp.z)
      const [x1, y1, z1] = toLocal(op.x, soffitY + 0.08, op.z)
      const [x2, y2, z2] = toLocal(op.x, soffitY + louverThick, op.z)
      const [x3, y3, z3] = toLocal(rp.x, soffitY + louverThick + 0.06, rp.z)
      const cVal = Math.max(4, soffitY - op.groundY)
      louverBackBot.push({ x: x0, y: y0, z: z0, groundClearance: cVal })
      louverTipBot.push({ x: x1, y: y1, z: z1, groundClearance: cVal })
      louverTipTop.push({ x: x2, y: y2, z: z2, groundClearance: cVal })
      louverBackTop.push({ x: x3, y: y3, z: z3, groundClearance: cVal })
    }
    // Ordered back-bottom -> tip-bottom -> tip-top -> back-top so bottom faces -Y, fascia faces +out, top faces +Y.
    collector.addLoftStrip(
      'solid',
      [louverBackBot, louverTipBot, louverTipTop, louverBackTop],
      false,
      MARS_ARCOLOGY_PALETTE.alabaster,
      [ARCOLOGY_ROLE.alabaster, 6, 0, phase],
    )

    // Restrained cyan terrace soffit accent line on every third tier (LOD0/1).
    if (lod <= 1 && t % 3 === 0) {
      const cBot: LoftPt[] = []
      const cTop: LoftPt[] = []
      for (let s = 0; s <= arcSegs; s++) {
        const op = overhangPts[s]
        const [x0, y0, z0] = toLocal(op.x + op.nx * 0.06, soffitY + 0.14, op.z + op.nz * 0.06)
        const [x1, y1, z1] = toLocal(op.x + op.nx * 0.06, soffitY + 0.30, op.z + op.nz * 0.06)
        cBot.push({ x: x0, y: y0, z: z0, groundClearance: 6 })
        cTop.push({ x: x1, y: y1, z: z1, groundClearance: 6 })
      }
      collector.addLoftStrip('solid', [cBot, cTop], false, MARS_ARCOLOGY_PALETTE.cyanTrim, [ARCOLOGY_ROLE.cyanTrim, 6, 0.72, phase])
    }

    // Vertical alabaster architectural fin piers framing gallery bays (LOD0 only).
    if (lod === 0) {
      const pierStep = Math.max(2, Math.floor(arcSegs / 4))
      const pierHalfW = 0.24
      for (let s = pierStep; s < arcSegs; s += pierStep) {
        const rp = recessPts[s]
        const fp = frontPts[s]
        // Tangent along arc in right direction: (fp.nz, -fp.nx) -> wait: nx=R*sin+F*cos, tangent = R*cos-F*sin = (nz, -nx)?
        // Check yaw=0, alpha=0: nx=0, nz=1. Tangent = (+1, 0) = (+nz, -nx)! Exact!
        const tx = fp.nz
        const tz = -fp.nx
        const fx0 = rp.x + fp.nx * 0.45
        const fz0 = rp.z + fp.nz * 0.45
        const fx1 = fp.x - fp.nx * 0.15
        const fz1 = fp.z - fp.nz * 0.15
        const yBot = deckY + parapetH * 0.5
        const yTop = soffitY + 0.08
        // Front face of fin pier.
        collector.addQuad(
          'solid',
          toLocal(fx1 - tx * pierHalfW, yBot, fz1 - tz * pierHalfW),
          toLocal(fx1 + tx * pierHalfW, yBot, fz1 + tz * pierHalfW),
          toLocal(fx1 + tx * pierHalfW, yTop, fz1 + tz * pierHalfW),
          toLocal(fx1 - tx * pierHalfW, yTop, fz1 - tz * pierHalfW),
          MARS_ARCOLOGY_PALETTE.titanium,
          [ARCOLOGY_ROLE.alabaster, 6, 0, phase],
        )
        // Left side of fin pier.
        collector.addQuad(
          'solid',
          toLocal(fx0 - tx * pierHalfW, yBot, fz0 - tz * pierHalfW),
          toLocal(fx1 - tx * pierHalfW, yBot, fz1 - tz * pierHalfW),
          toLocal(fx1 - tx * pierHalfW, yTop, fz1 - tz * pierHalfW),
          toLocal(fx0 - tx * pierHalfW, yTop, fz0 - tz * pierHalfW),
          MARS_ARCOLOGY_PALETTE.alabaster,
          [ARCOLOGY_ROLE.alabaster, 6, 0, phase],
        )
        // Right side of fin pier.
        collector.addQuad(
          'solid',
          toLocal(fx1 + tx * pierHalfW, yBot, fz1 + tz * pierHalfW),
          toLocal(fx0 + tx * pierHalfW, yBot, fz0 + tz * pierHalfW),
          toLocal(fx0 + tx * pierHalfW, yTop, fz0 + tz * pierHalfW),
          toLocal(fx1 + tx * pierHalfW, yTop, fz1 + tz * pierHalfW),
          MARS_ARCOLOGY_PALETTE.alabaster,
          [ARCOLOGY_ROLE.alabaster, 6, 0, phase],
        )
      }
    }

    // -------------------------------------------------------------------------
    // 4. CASCADING EMERALD HANGING SKY-GARDEN PLANTERS (backlit at dusk/night)
    // -------------------------------------------------------------------------
    const fScale = lod === 3 ? 1.38 : lod === 2 ? 1.16 : 1.0
    // Cross-section ordered bottom-inner -> drape-tip -> outer-crown -> inner-crown (outward normals!).
    const gardenProfile: readonly [number, number][] = lod <= 1
      ? [
          [-0.25, 0.05],
          [0.95 * fScale, -0.78 * fScale],
          [1.22 * fScale, 0.35 * fScale],
          [0.45, 1.02 * fScale],
          [-0.45, 0.38],
        ]
      : [
          [-0.2, 0.1],
          [1.05 * fScale, -0.65 * fScale],
          [0.95 * fScale, 0.92 * fScale],
          [-0.35, 0.35],
        ]
    const gardenRings: LoftPt[][] = []
    for (let gp = 0; gp < gardenProfile.length; gp++) {
      const [drBase, dyBase] = gardenProfile[gp]
      const ring: LoftPt[] = []
      for (let s = 0; s <= arcSegs; s++) {
        const frac = s / arcSegs
        const fp = frontPts[s]
        // Organic hanging vine & fern mound undulation along every curved terrace rim.
        const wave = 0.76 + 0.34 * Math.sin(frac * 13.5 + t * 2.3 + arc.seed) * Math.cos(frac * 7.2 - t * 1.4)
        const dr = drBase * wave
        const dy = dyBase * (0.84 + 0.28 * Math.cos(frac * 11.0 + t * 1.9))
        const [gx, gy, gz] = toLocal(fp.x + fp.nx * dr, deckY + parapetH + dy, fp.z + fp.nz * dr)
        ring.push({ x: gx, y: gy, z: gz, groundClearance: 6 })
      }
      gardenRings.push(ring)
    }
    const fCol = t % 2 === 0 ? MARS_ARCOLOGY_PALETTE.emeraldMid : MARS_ARCOLOGY_PALETTE.emeraldBright
    collector.addLoftStrip('foliage', gardenRings, false, fCol, [lod <= 1 ? 0.85 : 0.45, 6, 0.88, (phase + t * 0.13) % 1], true)

    // -------------------------------------------------------------------------
    // 5. CURVED GLASS PROMENADE BALUSTRADES (LOD0/1, registered with AcrossWater)
    // -------------------------------------------------------------------------
    if (lod <= 1) {
      const gBot: LoftPt[] = []
      const gTop: LoftPt[] = []
      for (let s = 0; s <= arcSegs; s++) {
        const fp = frontPts[s]
        const [x0, y0, z0] = toLocal(fp.x - fp.nx * 0.22, deckY + parapetH - 0.05, fp.z - fp.nz * 0.22)
        const [x1, y1, z1] = toLocal(fp.x - fp.nx * 0.22, deckY + parapetH + 1.05, fp.z - fp.nz * 0.22)
        gBot.push({ x: x0, y: y0, z: z0 })
        gTop.push({ x: x1, y: y1, z: z1 })
      }
      collector.addLoftStrip('glass', [gBot, gTop], false, MARS_ARCOLOGY_PALETTE.alabaster, [0, 0, 0, 0])
    }

    // -------------------------------------------------------------------------
    // 6. TOP TIER ROOFTOP PARK & CANYON HILLSIDE BACK-SEAL
    // -------------------------------------------------------------------------
    if (t === arc.tiers - 1) {
      const roofFront: LoftPt[] = []
      const roofBack: LoftPt[] = []
      const backSkirtBot: LoftPt[] = []
      const parkMid: LoftPt[] = []
      const roofY = soffitY + louverThick + 0.06
      for (let s = 0; s <= arcSegs; s++) {
        const op = overhangPts[s]
        const bp = rearPts[s]
        const [rx0, ry0, rz0] = toLocal(op.x, roofY, op.z)
        const [rx1, ry1, rz1] = toLocal(bp.x, roofY, bp.z)
        const backFoot = Math.min(bp.groundY - BEDROCK_SINK_M, arc.foundationBottomY)
        const [bx, by, bz] = toLocal(bp.x, backFoot, bp.z)
        const mx = (op.x + bp.x) * 0.5
        const mz = (op.z + bp.z) * 0.5
        const [pmx, pmy, pmz] = toLocal(mx, roofY + 1.15, mz)
        roofFront.push({ x: rx0, y: ry0, z: rz0, groundClearance: Math.max(4, roofY - op.groundY) })
        roofBack.push({ x: rx1, y: ry1, z: rz1, groundClearance: Math.max(0, roofY - bp.groundY) })
        backSkirtBot.push({ x: bx, y: by, z: bz, groundClearance: 0 })
        parkMid.push({ x: pmx, y: pmy, z: pmz, groundClearance: 8 })
      }
      // Roof deck facing +Y (front -> back gives c-a in -F; R x -F = +Y!).
      collector.addLoftStrip('solid', [roofFront, roofBack], false, MARS_ARCOLOGY_PALETTE.sandstoneWarm, [ARCOLOGY_ROLE.sandstone, 4, 0, phase])
      // Rear retaining wall descending deeply into the canyon slope behind the top tier (faces -F).
      collector.addLoftStrip('solid', [roofBack, backSkirtBot], false, MARS_ARCOLOGY_PALETTE.basalt, [ARCOLOGY_ROLE.basalt, 0, 0, phase])
      // Lush emerald crest sky-park crown.
      collector.addLoftStrip('foliage', [roofFront, parkMid, roofBack], false, MARS_ARCOLOGY_PALETTE.emeraldDeep, [0.35, 8, 0.72, phase])
    }
  }
}

/**
 * Deterministically survey canyon rim & valley slope sites around `center` for Nüwa-style
 * terraced arcologies (`4..10` tiers, `30..65 m` wide), orienting each to face downhill toward
 * the canyon basin while strictly obeying `isSiteClear(x, z, radius)`.
 */
export function generateCanyonArcologySites(opts: {
  center: { x: number; z: number }
  heightAt: (x: number, z: number) => number
  isSiteClear: SiteClearanceFn
  count?: number
  seed?: number
}): CanyonArcologySpec[] {
  const rng = arcologyRng((opts.seed ?? 2086) ^ 0x9c4e21)
  const targetCount = opts.count ?? 10
  const candidates = Math.max(targetCount * 3, 30)
  const sites: CanyonArcologySpec[] = []

  for (let i = 0; i < candidates && sites.length < targetCount; i++) {
    const baseAngle = (i / candidates) * TAU + (rng() - 0.5) * 0.24
    const baseDist = lerp(162, 268, rng())
    const width = lerp(34, 63, rng())
    const arcDeg = lerp(56, 88, rng())
    const tierDepth = lerp(4.2, 5.4, rng())
    const tierRise = lerp(3.9, 4.6, rng())

    const nudges: readonly [number, number][] = [
      [0, 0],
      [18, 0.07],
      [-18, -0.07],
      [32, -0.12],
      [-28, 0.12],
    ]

    for (const [dR, dA] of nudges) {
      const dist = baseDist + dR
      const ang = baseAngle + dA
      const wx = opts.center.x + Math.cos(ang) * dist
      const wz = opts.center.z + Math.sin(ang) * dist

      // Sample local Martian canyon gradient: face downhill if on a slope, otherwise face the metropolis center!
      const grad = sampleTerrainGradient(opts.heightAt, wx, wz, 12)
      const yaw = grad.slope >= 0.045
        ? Math.atan2(-grad.dx, -grad.dz)
        : Math.atan2(opts.center.x - wx, opts.center.z - wz)

      // Steeper canyon walls naturally support grander 7..10 tier cascading amphitheaters.
      const slopeBoost = clamp(Math.floor(grad.slope * 14), 0, 4)
      const tiers = clamp(4 + Math.floor(rng() * 4) + slopeBoost, 4, 10)

      const cand = { x: wx, z: wz, yaw, width, tiers, arcDeg, tierDepth }
      if (!isArcologyFootprintClear(cand, opts.isSiteClear)) continue

      // Prevent overlap with sibling terraced canyon neighborhoods.
      const approxR = Math.hypot(width * 0.5, tiers * tierDepth * 0.55)
      let overlaps = false
      for (let j = 0; j < sites.length; j++) {
        const other = sites[j]
        const otherR = Math.hypot(other.width * 0.5, other.tiers * (other.tierDepth ?? 4.8) * 0.55)
        if (Math.hypot(wx - other.x, wz - other.z) < approxR + otherR + 14) {
          overlaps = true
          break
        }
      }
      if (overlaps) continue

      sites.push({
        x: wx,
        z: wz,
        yaw,
        width,
        tiers,
        arcDeg,
        tierDepth,
        tierRise,
        seed: (opts.seed ?? 2086) * 53 + sites.length * 29 + 7,
      })
      break
    }
  }

  return sites
}

/**
 * Build the merged Nüwa canyon-carved terraced amphitheater arcologies ringing the Martian canyon walls.
 *
 * Returns `{ group, colliders, colliderSpecs, arcologies, lodStats, materials,
 * draw(dt, camPos, night, roomTimeSec, fovDeg?), fixedUpdate(playerPos), dispose() }`.
 */
export function buildCanyonArcologies(opts: CanyonArcologiesOptions = {}): CanyonArcologiesResult {
  const centerX = opts.center?.x ?? 0
  const centerZ = opts.center?.z ?? 0
  const heightAt = opts.heightAt ?? (opts.ground ? (x, z) => opts.ground!.heightAt(x, z) : () => opts.center?.y ?? 0)
  const isSiteClear: SiteClearanceFn = opts.isSiteClear ?? (() => true)
  const seed = opts.seed ?? 2086
  const worldSize = opts.worldSize ?? 0
  const lodScale = clamp(opts.lodScale ?? 1, 0.25, 2.0)

  const ownsMaterials = !opts.materials
  const materials = opts.materials ?? createArcologyMaterials({ applyPlanetCurve: opts.applyPlanetCurve })

  const rawSites: readonly CanyonArcologySpec[] = opts.sites
    ? opts.sites.filter(s =>
        isArcologyFootprintClear(
          {
            x: s.x,
            z: s.z,
            yaw: s.yaw,
            width: clamp(s.width, 30, 65),
            tiers: Math.round(clamp(s.tiers, 4, 10)),
            arcDeg: clamp(s.arcDeg ?? 68, 50, 95),
            tierDepth: clamp(s.tierDepth ?? 4.8, 3.6, 6.8),
          },
          isSiteClear,
        ),
      )
    : generateCanyonArcologySites({
        center: { x: centerX, z: centerZ },
        heightAt,
        isSiteClear,
        count: opts.count ?? 10,
        seed,
      })

  const arcologies: PlacedCanyonArcology[] = rawSites.map(s => groundArcology(s, heightAt))

  const originY = opts.center?.y ?? heightAt(centerX, centerZ)
  const group = new THREE.Group()
  group.name = 'MarsMetropolisCanyonArcologies'
  group.position.set(centerX, originY, centerZ)

  // Build merged 4-batch meshes across discrete LOD 0, 1, 2, 3.
  const lodGroups: LodMeshGroup[] = []
  const lodStats: LodBatchStats[] = []
  const transparentMeshes: THREE.Mesh[] = []
  const geometries: THREE.BufferGeometry[] = []

  for (const lod of [0, 1, 2, 3] as const) {
    const collector = new ArcologyBatchCollector()
    for (let i = 0; i < arcologies.length; i++) {
      emitCanyonArcology(collector, arcologies[i], centerX, originY, centerZ, heightAt, lod)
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

    const solidMesh = makeMesh(built.solid, materials.solid, 'mars-arcologies-solid', true, false)
    const winMesh = makeMesh(built.windows, materials.windows, 'mars-arcologies-windows', false, false)
    const glassMesh = makeMesh(built.glass, materials.glass, 'mars-arcologies-glass', false, true)
    const folMesh = makeMesh(built.foliage, materials.foliage, 'mars-arcologies-foliage', true, false)
    const all = [solidMesh, winMesh, glassMesh, folMesh].filter((m): m is THREE.Mesh => m !== null)
    lodGroups.push({ lod, solid: solidMesh, windows: winMesh, glass: glassMesh, foliage: folMesh, all })
  }

  // Build oriented solid Rapier cuboid colliders (`GROUP_TERRAIN`) along every grounded arcology base.
  const colliderSpecs: PlinthColliderSpec[] = []
  for (let i = 0; i < arcologies.length; i++) {
    const a = arcologies[i]
    const fx = Math.sin(a.yaw)
    const fz = Math.cos(a.yaw)
    // Two stepped retaining blocks (lower half + upper half) so vehicles collide cleanly with the terraced mass.
    const midTier = Math.max(1, Math.floor(a.tiers * 0.5))
    const segments: readonly [number, number, number, number][] = [
      [0, midTier, a.width * 0.44, a.tierDepth * midTier * 0.52],
      [midTier, a.tiers, a.width * 0.36, a.tierDepth * (a.tiers - midTier) * 0.52],
    ]
    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
      const [tStart, tEnd, halfX, halfZ] = segments[segIdx]
      const centerBack = (tStart + tEnd) * 0.5 * a.tierDepth * 0.65
      const bx = a.x - fx * centerBack
      const bz = a.z - fz * centerBack
      const topY = tEnd >= a.tiers ? a.topTerraceY : a.tierElevations[tEnd]
      const botY = a.foundationBottomY
      const halfH = Math.max(3, (topY - botY) * 0.5)
      colliderSpecs.push({
        kind: 'box',
        x: bx,
        y: botY + halfH,
        z: bz,
        halfHeight: halfH,
        halfX,
        halfZ,
        yaw: a.yaw,
        label: `canyon-arcology-${i}-${segIdx === 0 ? 'lower' : 'upper'}`,
      })
    }
  }

  const colliders: RAPIER.Collider[] = []
  const baseColliderPos: { x: number; y: number; z: number }[] = []
  if (opts.world) {
    const interactionGroups = groups(GROUP_TERRAIN, GROUP_ALL)
    for (let i = 0; i < colliderSpecs.length; i++) {
      const spec = colliderSpecs[i]
      const halfYaw = (spec.yaw ?? 0) * 0.5
      const desc = RAPIER.ColliderDesc.cuboid(spec.halfX ?? 12, spec.halfHeight, spec.halfZ ?? 8)
        .setTranslation(spec.x, spec.y, spec.z)
        .setRotation({ x: 0, y: Math.sin(halfYaw), z: 0, w: Math.cos(halfYaw) })
        .setCollisionGroups(interactionGroups)
      colliders.push(opts.world.createCollider(desc))
      baseColliderPos.push({ x: spec.x, y: spec.y, z: spec.z })
    }
  }

  // Runtime LOD cross-fade (`LodField`) + toroidal wrap support.
  const lodField = new LodField(ARCOLOGY_LOD_KIND, 1)
  const scaledReaches = ARCOLOGY_REACHES.map(r => r * lodScale)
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

    let nearestDist = Math.hypot(centerX + ox - camPos.x, originY + 25 - camPos.y, centerZ + oz - camPos.z)
    for (let i = 0; i < arcologies.length; i++) {
      const a = arcologies[i]
      const midY = (a.tierElevations[0] + a.topTerraceY) * 0.5
      const d = Math.max(0, Math.hypot(a.x + ox - camPos.x, midY - camPos.y, a.z + oz - camPos.z) - a.clearanceRadius * 0.6)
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
    arcologies,
    lodStats,
    materials,
    draw,
    fixedUpdate,
    dispose,
  }
}
