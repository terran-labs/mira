/**
 * Core biome outcropping recipes (`DEFAULT_OUTCROP_RECIPES`) over Mira's biome-agnostic
 * spherical `TerrainOutcroppings` engine (#762).
 *
 * Includes Alpine's granite cliff-wall and outcropping recipe (`ALPINE_OUTCROP_RECIPE`),
 * building four high-detail fractured granite cliff-wall archetypes (~2,112 tris desktop LOD0,
 * ~528 tris mobile LOD1, smoothly welded with zero flat-faceted low-poly triangles per
 * docs/ART-STYLE.md) sharing ONE world-space dual-scale KTX2 PBR + weathering TSL material
 * (+0 extra sampled textures, live procedural fallback):
 *
 *   0: Towering dihedral buttress monolith (deep vertical fault chimneys, 3 stepped ledges)
 *   1: Sheer exfoliation cliff-wall slab (broad vertical granite sheet, overhanging brow)
 *   2: Hillside granite outcrop shelf / hogback (drivable forested slopes & meadows)
 *   3: Split-chimney cliff tower / wall wing (deep central couloir, stepped flank shoulders)
 *
 * Contiguous sheer cliff-wall composition + full-planet 2,048 x 2,048 m coverage:
 *   - Strictly gated to Alpine revision >= 1 (`hasGlacialLandform`); revision 0 returns `[]`.
 *   - Band A composes interlocking 3-to-5-slab sheer granite cliff-wall assemblies across
 *     far-shore and valley massifs so they read as towering 150-250 m walls rising out of the
 *     conifers; Band B frames near-valley hillsides; Band C stratifies across the entire
 *     `[-size/2, size/2)` wrapping planet (all 4 quadrants + antipode, spherically horizon-culled).
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cameraViewMatrix, color, float, max, mix, normalView, normalWorld,
  positionView, positionWorld, smoothstep as nodeSmoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { applyCurve } from '../curve'
import { nearCavern } from './caves/cavernLayout'
import { ZONE_BANDS, zoneTop } from './elevationZones'
import { TREE_STRIDE } from './forest'
import type { TerrainData } from './generate'
import { onGraniteShelf } from './alpineGeo/shelfKeepOut'
import { hash2, lerp, perlin, smoothstep, subSeed } from './noise'
import {
  ensureTerrainPbrPackLoaded, onPbrRocksReady, onTerrainPbrStateChange,
  pbrOutcropSurface, pbrPackVersion, pbrRocksActive,
} from './pbrTerrainPacks'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { sierraBasinFrame } from './glacialBasinFrame'
import { HERO_CLIFF_SKIRT_LOCAL_Y } from './heroCliffKit'
import { homeIn, multiLakeFaunaFrame, SIERRA_DEER_FAMILY } from '../creatures/worldFauna/species'
import { SIERRA_SMALL_GROUPS } from '../creatures/worldFauna/speciesSmall'
import { freshwaterLakesOf, isMultiLakeWorld, sierraWildlifeClear } from './forestLayout'
import {
  OUTCROP_ARCHETYPES,
  type OutcropArchetype, type OutcropMaterialBundle as CoreOutcropMaterialBundle,
  type OutcropRecipe, type OutcropStats, type TerrainOutcropping,
} from './TerrainOutcroppings'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { rockSnowColour, rockSnowCover } from './alpineRockSnow'
import { hasGlacialLandform, usesGlacialBasinPasses } from './worldTraits'

export { OUTCROP_ARCHETYPES, type OutcropArchetype, type OutcropStats, type TerrainOutcropping }

/** Planet-wide cap across the 2,048 x 2,048 m spherical Alpine world (horizon-culled per frame). */
export const OUTCROP_MAX_INSTANCES = 180
/** Local Y of the deep flared buried skirt base (guarantees zero floating even on steep 55-deg walls). */
export const OUTCROP_SKIRT_LOCAL_Y = -0.75

const TAU = Math.PI * 2
const D = Math.SQRT1_2
const COMPASS: readonly [number, number][] = [
  [1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D],
]
const unit = (h: number, shift: number) => ((h >>> shift) & 1023) / 1023

/** Shortest signed angle in [-PI, PI]. */
function wrapAngle(a: number): number {
  let r = (a + Math.PI) % TAU
  if (r < 0) r += TAU
  return r - Math.PI
}

/** Smoothly beveled vertical dihedral chimney recess carved into a cliff face. */
function chimneyCut(angle: number, center: number, halfWidth: number, depth: number): number {
  const d = Math.abs(wrapAngle(angle - center)) / halfWidth
  if (d >= 1) return 0
  // Steep flanked trough with crisp beveled shoulders (zero flat-faceted low-poly pinching).
  const t = 1 - d
  return depth * t * t * (1.85 - 0.85 * t)
}

/** Smooth planar granite cleavage trim: eases vertices past `planeDist` without flat-faceted creases. */
function easePlaneCut(
  px: number, py: number, pz: number,
  nx: number, ny: number, nz: number,
  planeDist: number, knee: number,
): [number, number, number, number] {
  const over = px * nx + py * ny + pz * nz - planeDist
  if (over <= 0) return [px, py, pz, 0]
  const cut = (over * over) / (over + knee)
  return [px - nx * cut, py - ny * cut, pz - nz * cut, cut]
}

interface ChimneySpec {
  readonly angle: number
  readonly halfWidth: number
  readonly depth: number
  readonly drift: number
  readonly vMin: number
  readonly vMax: number
}

const ARCHETYPE_CHIMNEYS: readonly (readonly ChimneySpec[])[] = [
  // 0: Towering dihedral buttress monolith — 5 deep vertical fault chimneys across forward & flank faces.
  [
    { angle: 0.42, halfWidth: 0.34, depth: 0.34, drift: 0.08, vMin: -0.20, vMax: 0.98 },
    { angle: 1.48, halfWidth: 0.30, depth: 0.32, drift: -0.07, vMin: -0.15, vMax: 0.96 },
    { angle: 2.38, halfWidth: 0.36, depth: 0.30, drift: 0.06, vMin: -0.10, vMax: 0.94 },
    { angle: -1.18, halfWidth: 0.32, depth: 0.28, drift: -0.05, vMin: -0.15, vMax: 0.92 },
    { angle: -2.28, halfWidth: 0.30, depth: 0.24, drift: 0.07, vMin: 0.05, vMax: 0.92 },
  ],
  // 1: Sheer exfoliation cliff-wall slab — crisp vertical dihedral cracks & dramatic fluted ribs.
  [
    { angle: 0.86, halfWidth: 0.28, depth: 0.31, drift: 0.05, vMin: -0.18, vMax: 0.98 },
    { angle: 1.62, halfWidth: 0.26, depth: 0.34, drift: -0.06, vMin: -0.20, vMax: 0.98 },
    { angle: 2.32, halfWidth: 0.28, depth: 0.29, drift: 0.04, vMin: -0.12, vMax: 0.95 },
    { angle: -0.58, halfWidth: 0.30, depth: 0.25, drift: -0.05, vMin: 0.0, vMax: 0.90 },
    { angle: -2.05, halfWidth: 0.32, depth: 0.24, drift: 0.06, vMin: 0.0, vMax: 0.90 },
  ],
  // 2: Hillside granite shelf / hogback — stepped oblique joint clefts.
  [
    { angle: 0.55, halfWidth: 0.38, depth: 0.24, drift: 0.10, vMin: -0.10, vMax: 0.92 },
    { angle: 1.95, halfWidth: 0.34, depth: 0.26, drift: -0.08, vMin: -0.10, vMax: 0.94 },
    { angle: -1.35, halfWidth: 0.36, depth: 0.22, drift: 0.07, vMin: 0.0, vMax: 0.88 },
  ],
  // 3: Split-chimney cliff tower / wall wing — massive central couloir + flanking fissures.
  [
    { angle: 1.54, halfWidth: 0.36, depth: 0.38, drift: -0.05, vMin: -0.22, vMax: 1.0 },
    { angle: 0.52, halfWidth: 0.28, depth: 0.27, drift: 0.08, vMin: -0.12, vMax: 0.94 },
    { angle: 2.58, halfWidth: 0.30, depth: 0.28, drift: -0.06, vMin: -0.10, vMax: 0.94 },
    { angle: -1.56, halfWidth: 0.34, depth: 0.30, drift: 0.05, vMin: -0.15, vMax: 0.95 },
  ],
]

/**
 * Build one of the four high-detail fractured granite cliff-wall archetypes as a smoothly welded
 * radial-ring formation (`computeVertexNormals()` across shared vertices, zero flat facets):
 *   - Desktop LOD0: 44 x 24 = 2,112 triangles (crisp vertical dihedral ribs, deep fault chimneys,
 *     stepped horizontal exfoliation ledges, fractured blocky crowns).
 *   - Mobile LOD1:  22 x 12 = 528 triangles (retains key chimneys & ledges inside mobile budgets).
 *
 * Bakes two per-vertex attributes:
 *   - `aOutcropAo`  in [0, 1]: deep cavity AO (0.22-0.38 in chimneys & under ledges vs 1.0 on ribs)
 *     multiplied by buried base-seam grounding AO.
 *   - `aOutcropEdge` in [0, 1]: discrete ridge/ledge curvature from welded neighbor Laplacian so
 *     exposed granite ribs and ledge lips catch crisp warm sunlit edge-wear highlights.
 */
export function buildOutcropGeometry(archetype: OutcropArchetype, mobile = false): THREE.BufferGeometry {
  const segs = mobile ? 22 : 44
  // Non-uniform vertical ring spacing clusters extra resolution around horizontal exfoliation ledges
  // and crown crenellations so overhangs and stepped shelves stay razor-clean without wasted rings.
  const ringV = mobile
    ? [-0.75, -0.34, 0.0, 0.16, 0.29, 0.43, 0.54, 0.65, 0.76, 0.86, 0.94, 1.0]
    : [
        -0.75, -0.44, -0.16, 0.0, 0.09, 0.18, 0.26, 0.31, 0.38, 0.46, 0.53, 0.58,
        0.64, 0.70, 0.76, 0.80, 0.85, 0.89, 0.93, 0.96, 0.985, 0.995, 0.999, 1.0,
      ]
  const rings = ringV.length
  const ringVerts = rings * segs
  const vertCount = ringVerts + 2 // +1 top cap center, +1 bottom skirt center

  const positions = new Float32Array(vertCount * 3)
  const ao = new Float32Array(vertCount)
  const edgeWear = new Float32Array(vertCount)
  const indices: number[] = []

  const seed = 8762 + archetype * 131
  const chimneys = ARCHETYPE_CHIMNEYS[archetype]
  const topCapIdx = ringVerts
  const botCapIdx = ringVerts + 1

  for (let r = 0; r < rings; r++) {
    const v = ringV[r]
    const h01 = Math.max(0, Math.min(1, (v - OUTCROP_SKIRT_LOCAL_Y) / (1 - OUTCROP_SKIRT_LOCAL_Y)))
    const above = Math.max(0, v)

    // Stepped vertical cliff profiles with sheer lower-to-mid granite sheets, crisp horizontal
    // exfoliation benches/overhangs, and a deep flared buried skirt (v = -0.75..0).
    let radialProfile: number
    let ledgeUnderAo = 0
    if (archetype === 0) {
      // Towering dihedral buttress: sheer vertical wall up to 0.78 with 3 crisp exfoliation steps.
      const baseSpread = 1 + 0.34 * (1 - smoothstep(-0.75, 0.16, v))
      const ledge1 = 0.09 * smoothstep(0.26, 0.32, above)
      const brow2 = -0.055 * smoothstep(0.46, 0.54, above) * (1 - smoothstep(0.56, 0.62, above))
      const ledge2 = 0.13 * smoothstep(0.54, 0.60, above)
      const ledge3 = 0.12 * smoothstep(0.77, 0.83, above)
      const upperTaper = 1 - 0.18 * smoothstep(0.78, 1.0, above)
      radialProfile = baseSpread * (0.98 - ledge1 - ledge2 - ledge3 - brow2) * upperTaper
      ledgeUnderAo =
        smoothstep(0.22, 0.28, above) * (1 - smoothstep(0.28, 0.34, above)) * 0.36 +
        smoothstep(0.49, 0.55, above) * (1 - smoothstep(0.55, 0.62, above)) * 0.46 +
        smoothstep(0.73, 0.79, above) * (1 - smoothstep(0.79, 0.85, above)) * 0.34
    } else if (archetype === 1) {
      // Sheer exfoliation granite sheet: broad vertical face with strong mid-wall overhang brow.
      const baseSpread = 1 + 0.30 * (1 - smoothstep(-0.75, 0.14, v))
      const brow = 0.065 * smoothstep(0.44, 0.55, above) * (1 - smoothstep(0.57, 0.63, above))
      const stepMain = 0.17 * smoothstep(0.55, 0.61, above)
      const stepCrown = 0.11 * smoothstep(0.80, 0.86, above)
      const upperTaper = 1 - 0.14 * smoothstep(0.82, 1.0, above)
      radialProfile = baseSpread * (1.0 + brow - stepMain - stepCrown) * upperTaper
      ledgeUnderAo =
        smoothstep(0.47, 0.55, above) * (1 - smoothstep(0.56, 0.63, above)) * 0.52 +
        smoothstep(0.76, 0.82, above) * (1 - smoothstep(0.82, 0.88, above)) * 0.34
    } else if (archetype === 2) {
      // Hillside granite outcrop shelf: broader spreading foot, angled tabular step.
      const baseSpread = 1 + 0.50 * (1 - smoothstep(-0.75, 0.34, v))
      const midStep = 0.16 * smoothstep(0.38, 0.48, above)
      const topTaper = 1 - 0.44 * smoothstep(0.50, 1.0, above)
      radialProfile = baseSpread * (0.97 - midStep) * topTaper
      ledgeUnderAo = smoothstep(0.33, 0.40, above) * (1 - smoothstep(0.40, 0.50, above)) * 0.34
    } else {
      // Split-chimney cliff tower / wall wing: crisp dual-tier vertical pillar.
      const baseSpread = 1 + 0.38 * (1 - smoothstep(-0.75, 0.22, v))
      const plinthStep = 0.18 * smoothstep(0.32, 0.40, above)
      const highStep = 0.14 * smoothstep(0.66, 0.73, above)
      const upperTaper = 1 - 0.24 * smoothstep(0.72, 1.0, above)
      radialProfile = baseSpread * (0.99 - plinthStep - highStep) * upperTaper
      ledgeUnderAo =
        smoothstep(0.28, 0.35, above) * (1 - smoothstep(0.35, 0.42, above)) * 0.42 +
        smoothstep(0.62, 0.68, above) * (1 - smoothstep(0.68, 0.75, above)) * 0.36
    }

    // Crisp crown closure across the final 3 rings so tops read as fractured blocky granite shelves,
    // not pointed cones or puffy domes.
    const capPinch =
      r === rings - 1 ? (archetype === 1 ? 0.32 : archetype === 0 ? 0.28 : 0.30)
      : r === rings - 2 ? (archetype === 1 ? 0.68 : 0.62)
      : r === rings - 3 ? (archetype === 1 ? 0.88 : 0.84)
      : 1.0

    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * TAU
      const ca = Math.cos(a)
      const sa = Math.sin(a)

      // Blocky architectural granite planform (crisp corner shoulders, broader front wall on arch 1).
      const boxiness = archetype === 1 ? 0.38 : archetype === 0 ? 0.34 : archetype === 3 ? 0.34 : 0.26
      const linf = Math.max(Math.abs(ca), Math.abs(sa), 0.50)
      const blockR = 1 + boxiness * (1 / linf - 1)

      // Deep carved vertical dihedral chimneys with crisp beveled flanking ribs.
      let chimneyDepth = 0
      const chimneyFade = smoothstep(-0.62, -0.08, v)
      for (let c = 0; c < chimneys.length; c++) {
        const ch = chimneys[c]
        const vMask = smoothstep(ch.vMin - 0.12, ch.vMin + 0.08, v) * (1 - smoothstep(ch.vMax - 0.06, ch.vMax + 0.06, v))
        if (vMask <= 0) continue
        const center = ch.angle + ch.drift * (v - 0.3)
        chimneyDepth = Math.max(chimneyDepth, chimneyCut(a, center, ch.halfWidth, ch.depth) * vMask)
      }
      chimneyDepth *= chimneyFade

      // Secondary crisp vertical flute ribs (sharp ridge peaks between dihedral clefts).
      const ribFreq = archetype === 1 ? 7 : archetype === 0 ? 6 : 5
      const ribTwist = v * 0.08
      const ribWave = Math.sin(a * ribFreq + ribTwist + archetype * 1.37)
      const ribSharp = 0.085 * (1 - Math.abs(ribWave)) - 0.038
      const microCleft = Math.max(0, -Math.cos(a * (ribFreq + 4) - ribTwist * 1.4 + archetype * 2.1) - 0.55) * 0.14 * chimneyFade

      // Multi-octave granite fracture displacement (strong vertical fracture bias on cliff walls).
      const vStretch = archetype <= 1 ? 0.42 : 0.72
      const warp = 0.095 * perlin(ca * 1.55 + v * vStretch + 3.2, sa * 1.55 - v * vStretch * 0.8 + 1.9, seed)
        + 0.048 * perlin(ca * 3.6 - v * 0.85, sa * 3.6 + v * 0.95, seed + 17)
        + (mobile ? 0 : 0.022 * perlin(ca * 7.2 + v * 1.8, sa * 7.2 - v * 1.5, seed + 43))

      const totalRecess = chimneyDepth + microCleft
      const rad = Math.max(0.14, radialProfile * capPinch * blockR * (1 + ribSharp - totalRecess + warp))

      let px = ca * rad
      let pz = sa * rad
      let py = v

      // Broaden slab face along X for Archetype 1 so interlocking cliff walls span wide granite curtains.
      if (archetype === 1) {
        px *= 1.16
        pz *= 0.84
      }

      // Asymmetric jagged fractured Yosemite crowns + crisp beveled cleavage planes.
      const upper = smoothstep(0.16, 1.0, above)
      const crownJagged =
        (0.10 * Math.sin(a * 3 + archetype * 1.1) + 0.065 * Math.cos(a * 5 - 0.7) + 0.04 * Math.sin(a * 9 + 0.4))
        * smoothstep(0.68, 1.0, above) * (1 - chimneyDepth * 1.4)

      if (archetype === 0) {
        // Forward sheer prow face (+Z) with stepped back shoulder sloping into the mountain massif.
        pz += 0.12 * smoothstep(0.08, 0.78, above)
        const ridgeSlope = 0.14 * Math.max(0, sa) - 0.22 * Math.max(0, -sa) + crownJagged
        py += ridgeSlope * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.82, 0.24, 0.52, 0.82, 0.11)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.80, 0.26, 0.54, 0.80, 0.11)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.06, 0.74, -0.67, 0.76, 0.14)
      } else if (archetype === 1) {
        // Monumental vertical exfoliation sheet with crisp stepped tabular crenellations.
        const stepShoulder = (ca > -0.15 ? 0.08 : -0.14 * smoothstep(-0.15, -0.72, ca)) - 0.16 * Math.max(0, -sa) + crownJagged
        py += stepShoulder * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.84, 0.22, 0.49, 0.90, 0.10)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.82, 0.24, -0.52, 0.88, 0.10)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.08, 0.18, 0.98, 0.76, 0.11)
      } else if (archetype === 2) {
        // Hillside hogback granite bench.
        pz += 0.12 * smoothstep(0.08, 0.70, above)
        const hogback = 0.18 * ca + 0.14 * sa - 0.26 * Math.max(0, -ca) - 0.20 * Math.max(0, -sa) + crownJagged * 0.6
        py += hogback * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.24, 0.82, -0.52, 0.68, 0.15)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.66, 0.56, 0.50, 0.74, 0.16)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.64, 0.40, 0.66, 0.80, 0.15)
      } else {
        // Split-chimney cliff tower with dramatic twin spires flanking the central couloir.
        const splitNotch = chimneyCut(a, 1.54, 0.40, 0.26) * smoothstep(0.30, 1.0, above)
        const slopeBack = 0.12 * sa - 0.24 * Math.max(0, -sa) + 0.09 * ca + crownJagged
        py += (slopeBack - splitNotch) * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.74, 0.42, 0.52, 0.80, 0.12)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.74, 0.40, -0.54, 0.78, 0.12)
      }

      const maxReach = v <= 0.05 ? 1.24 : 1.14
      const reach = Math.hypot(px, pz)
      if (reach > maxReach) {
        const inv = maxReach / reach
        px *= inv
        pz *= inv
      }

      const idx = r * segs + s
      positions[idx * 3] = px
      positions[idx * 3 + 1] = py
      positions[idx * 3 + 2] = pz

      // Deep per-vertex cavity AO: 0.22..0.38 inside deep vertical chimneys & under overhang ledges vs 1.0 on exposed ribs.
      const baseAo = smoothstep(-0.24, 0.26, v)
      const chimneyAo = 1 - Math.min(0.76, totalRecess * 2.25 + ledgeUnderAo)
      ao[idx] = Math.max(0, Math.min(1, baseAo * Math.max(0.22, chimneyAo) * (0.88 + 0.12 * h01)))
    }
  }

  let tx = 0, ty = 0, tz = 0
  const topStart = (rings - 1) * segs
  for (let s = 0; s < segs; s++) {
    tx += positions[(topStart + s) * 3]
    ty += positions[(topStart + s) * 3 + 1]
    tz += positions[(topStart + s) * 3 + 2]
  }
  const crownLift = archetype === 0 ? 0.035 : archetype === 1 ? 0.02 : archetype === 2 ? 0.03 : 0.025
  positions[topCapIdx * 3] = tx / segs
  positions[topCapIdx * 3 + 1] = ty / segs + crownLift
  positions[topCapIdx * 3 + 2] = tz / segs
  ao[topCapIdx] = 1.0

  positions[botCapIdx * 3] = 0
  positions[botCapIdx * 3 + 1] = OUTCROP_SKIRT_LOCAL_Y
  positions[botCapIdx * 3 + 2] = 0
  ao[botCapIdx] = 0.0

  for (let r = 0; r < rings - 1; r++) {
    const r0 = r * segs
    const r1 = (r + 1) * segs
    for (let s = 0; s < segs; s++) {
      const sNext = (s + 1) % segs
      const a = r0 + s
      const b = r0 + sNext
      const c = r1 + sNext
      const d = r1 + s
      indices.push(a, c, b, a, d, c)
    }
  }
  for (let s = 0; s < segs; s++) {
    const sNext = (s + 1) % segs
    indices.push(topStart + s, topCapIdx, topStart + sNext)
  }
  for (let s = 0; s < segs; s++) {
    const sNext = (s + 1) % segs
    indices.push(sNext, botCapIdx, s)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setIndex(indices)
  geo.computeVertexNormals()

  // Bake per-vertex discrete ridge/ledge curvature (`aOutcropEdge` in [0, 1]) directly from the
  // welded mesh topology so vertical rib corners and horizontal exfoliation ledge lips catch crisp
  // warm sunlit edge-wear highlights while concave chimneys deepen AO.
  const norm = geo.getAttribute('normal')
  for (let r = 0; r < rings; r++) {
    const rPrev = Math.max(0, r - 1)
    const rNext = Math.min(rings - 1, r + 1)
    for (let s = 0; s < segs; s++) {
      const idx = r * segs + s
      const sPrev = (s + segs - 1) % segs
      const sNext = (s + 1) % segs
      const n0 = r * segs + sPrev
      const n1 = r * segs + sNext
      const n2 = rPrev * segs + s
      const n3 = rNext * segs + s
      const ax = (positions[n0 * 3] + positions[n1 * 3] + positions[n2 * 3] + positions[n3 * 3]) * 0.25
      const ay = (positions[n0 * 3 + 1] + positions[n1 * 3 + 1] + positions[n2 * 3 + 1] + positions[n3 * 3 + 1]) * 0.25
      const az = (positions[n0 * 3 + 2] + positions[n1 * 3 + 2] + positions[n2 * 3 + 2] + positions[n3 * 3 + 2]) * 0.25
      const dx = positions[idx * 3] - ax
      const dy = positions[idx * 3 + 1] - ay
      const dz = positions[idx * 3 + 2] - az
      const curv = dx * norm.getX(idx) + dy * norm.getY(idx) + dz * norm.getZ(idx)
      edgeWear[idx] = smoothstep(0.004, 0.055, curv)
      if (curv < -0.005) {
        const cavityDark = smoothstep(-0.005, -0.06, curv)
        ao[idx] = Math.max(0.18, ao[idx] * (1 - 0.36 * cavityDark))
      }
    }
  }
  edgeWear[topCapIdx] = 0.65
  edgeWear[botCapIdx] = 0.0

  geo.setAttribute('aOutcropAo', new THREE.BufferAttribute(ao, 1))
  geo.setAttribute('aOutcropEdge', new THREE.BufferAttribute(edgeWear, 1))
  geo.computeBoundingSphere()
  return geo
}

export interface OutcropMaterialBundle extends CoreOutcropMaterialBundle {
  snowLine: { value: number }
  zoneTop: { value: number }
  pbrRockArray: THREE.Texture | null
  setPbrRockArray(tex: THREE.Texture | null): void
}

/**
 * Single shared world-space dual-scale KTX2 PBR + weathering granite material for all 4 cliff-wall
 * archetypes (+0 extra sampled textures, live procedural fallback when `terrain.pbrRocks=0`,
 * `#771 AirVolume` `leanFog = 'fx'` on mobile).
 *
 * Adds non-repeating rotated macro block modulation, vertical dark mineral/water runoff streaks
 * below horizontal ledges, warm sunlit cream granite vs cool blue-slate shadow chimney contrast,
 * baked edge-wear highlights (`aOutcropEdge`), and upward-facing snow/lichen shelves (`ny > 0.62`).
 */
export function createOutcropMaterial(): OutcropMaterialBundle {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.89 })
  material.name = 'Sierra granite outcroppings'
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.89)

  const snowLine = uniform(210)
  const zoneTopU = uniform(550)
  const p = positionWorld
  const nW = normalWorld
  const ny = nW.y
  const outcropAo = attribute('aOutcropAo', 'float')
  const outcropEdge = attribute('aOutcropEdge', 'float')
  const distance = cameraPosition.distance(p).toVarying('vSierraOutcropDistance')
  const near = float(1).sub(nodeSmoothstep(24, 130, distance))

  // Rotated 37-degree macro coordinates break visible repetition across 200 m sheer cliff walls.
  const rotX = p.x.mul(0.7986).sub(p.z.mul(0.6018))
  const rotZ = p.x.mul(0.6018).add(p.z.mul(0.7986))
  const pRot = vec3(rotX, p.y, rotZ)

  const macro = fastNoise3(pRot.mul(0.026)).mul(0.5).add(0.5).toVar()
  const mid = fastNoise3(p.mul(0.135)).mul(0.5).add(0.5).toVar()
  // Vertical dark mineral/water runoff streaks dripping cleanly below horizontal exfoliation ledges.
  const streakField = fastNoise3(vec3(rotX.mul(0.068), p.y.mul(0.0085), rotZ.mul(0.068)).add(macro.mul(1.3))).mul(0.5).add(0.5)
  const streakFine = fastNoise3(vec3(p.x.mul(0.21), p.y.mul(0.022), p.z.mul(0.21))).mul(0.5).add(0.5)
  const steep = float(1).sub(nodeSmoothstep(0.45, 0.78, ny))
  const drainage = nodeSmoothstep(0.52, 0.84, streakField.mul(0.72).add(streakFine.mul(0.28))).mul(steep)

  const strata = fastNoise3(vec3(rotX.mul(0.036), p.y.mul(0.145), rotZ.mul(0.036)).add(mid.mul(0.65))).mul(0.5).add(0.5)
  const fissure = nodeSmoothstep(0.66, 0.89, fastNoise3(p.mul(vec3(0.26, 0.54, 0.26))).mul(0.5).add(0.5))

  const grain = Fn(() => {
    const g = float(0.5).toVar()
    If(distance.lessThan(130), () => {
      g.assign(fastNoise3(p.mul(3.4)).mul(0.5).add(0.5))
    })
    return g
  })().toVar()
  const feldsparGlint = nodeSmoothstep(0.62, 0.84, grain).mul(near)

  // Warm sunlit Yosemite cream granite vs cool blue-slate shadowed dihedral recesses.
  const chimneyShadow = float(1).sub(nodeSmoothstep(0.24, 0.74, outcropAo))
  const warmCoolMix = nodeSmoothstep(0.32, 0.84, outcropAo).mul(float(0.65).add(outcropEdge.mul(0.35)))

  const paleGranite = mix(color(0x9b9f9e), color(0xc2b8a8), macro)
  const midGranite = mix(color(0x5b6472), color(0x827d75), mid)
  const rockTone = mix(midGranite, paleGranite, strata.mul(0.50).add(mid.mul(0.50)))
  const contrastRock = rockTone
    .mul(mix(vec3(0.68, 0.75, 0.88), vec3(1.14, 1.10, 1.03), warmCoolMix))
    .add(vec3(0.085, 0.080, 0.068).mul(outcropEdge).mul(outcropAo))
  const weathered = contrastRock
    .mul(float(1).add(nodeSmoothstep(0.28, 0.86, ny).mul(0.12)))
    .mul(float(1).sub(drainage.mul(0.42)))
    .mul(float(1).sub(fissure.mul(0.38)))
  const speckled = mix(weathered, color(0xe0dad0), feldsparGlint.mul(0.08))

  // Upward-facing horizontal ledges (ny > 0.62): mountain lichen below snowline, snow above.
  const belowSnow = float(1).sub(nodeSmoothstep(snowLine.sub(50), snowLine.add(25), p.y))
  const shelfUp = nodeSmoothstep(0.60, 0.84, ny)
  const lichen = nodeSmoothstep(0.42, 0.78, mid.add(strata.sub(0.5).mul(0.3))).mul(shelfUp).mul(belowSnow).mul(0.22)
  const dryRock = mix(speckled, color(0x5a6846), lichen)

  const seam = nodeSmoothstep(0.0, 1.0, outcropAo.add(mid.sub(0.5).mul(0.10)))
  const underShade = float(0.62).add(float(0.38).mul(nodeSmoothstep(-0.35, 0.45, ny)))
  const aoFactor = float(0.24).add(seam.mul(underShade).mul(0.76))
  const footSoil = float(1).sub(nodeSmoothstep(0.02, 0.22, outcropAo)).mul(belowSnow).mul(0.36)
  const grounded = mix(dryRock, color(0x36362c), footSoil).mul(aoFactor)
    .mul(mix(vec3(1), vec3(0.82, 0.89, 1.04), chimneyShadow.mul(0.42)))

  // Snow cutting across the facets, caught in upward crevices, granular close up (#807, alpineRockSnow.ts).
  const snowMask = rockSnowCover(p, nW, outcropAo, snowLine, zoneTopU, distance).toVar()
  const snowTone = rockSnowColour(p, outcropAo, distance).mul(float(0.94).add(macro.mul(0.06)))
  const surface = mix(grounded, snowTone, snowMask)

  const procColor = skipInNormalsPrePass(surface, vec3(0.5))
  const procRoughness = skipInNormalsPrePass(
    max(0.56, float(0.91).sub(feldsparGlint.mul(0.06)).sub(drainage.mul(0.08)).sub(snowMask.mul(0.14))),
    float(1),
  )

  const relief = grain.sub(0.5).mul(0.018).sub(fissure.mul(0.056)).add(strata.sub(0.5).mul(0.026)).mul(near).toVar()
  const hx = relief.dFdx().toVar(), hy = relief.dFdy().toVar()
  const sx = positionView.dFdx().toVar(), sy = positionView.dFdy().toVar()
  const n = normalView.toVar()
  const procNormal = Fn(() => {
    const out = vec3(n).toVar()
    const t = sy.cross(n).toVar(), b = n.cross(sx)
    const det = sx.dot(t).toVar()
    If(hx.abs().add(hy.abs()).greaterThan(1e-6).and(det.abs().greaterThan(1e-8)), () => {
      const slope = t.mul(hx).add(b.mul(hy)).mul(det.sign())
      out.assign(n.mul(det.abs()).sub(slope).normalize())
    })
    return out
  })()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pbrNodes: { colorNode: any; roughnessNode: any; normalNode: any } | null = null
  const applyMode = () => {
    if (pbrRocksActive('alpine')) {
      void ensureTerrainPbrPackLoaded('alpine')
      if (!pbrNodes) {
        const pbr = pbrOutcropSurface(p, normalWorld, outcropAo, snowLine, zoneTopU)
        // Layer rotated non-repeating macro fracture variation, vertical dark mineral runoff streaks,
        // warm sunlit cream vs cool blue-slate chimney contrast, and baked ridge edge-wear on top of
        // the shared 1-binding KTX2 PBR array (+0 extra sampled textures!).
        const macroMod = float(0.86).add(macro.mul(0.28))
        const pbrEnhanced = pbr.colour
          .mul(macroMod)
          // #807: the old (0.72, 0.79, 0.92) chimney tint stacked on toGranite's cool cast and read teal.
          .mul(mix(vec3(0.84, 0.86, 0.9), vec3(1.12, 1.08, 1.0), warmCoolMix))
          .mul(float(1).sub(drainage.mul(0.38)))
          .add(vec3(0.075, 0.070, 0.060).mul(outcropEdge).mul(outcropAo))
        // Sierra crustose lichen is mostly dark olive-black with sparse chartreuse, not a green wash.
        const pbrShelf = mix(pbrEnhanced, mix(color(0x3a3d30), color(0x6f7440), mid), lichen.mul(0.6))

        const nNorm = normalWorld.normalize()
        const delta = pbr.normalDelta
        const tangent = delta.sub(nNorm.mul(nNorm.dot(delta)))
        const viewDelta = cameraViewMatrix.mul(vec4(tangent, 0)).xyz
        pbrNodes = {
          colorNode: skipInNormalsPrePass(pbrShelf, vec3(0.5)),
          roughnessNode: skipInNormalsPrePass(max(float(0.54), pbr.roughness.sub(drainage.mul(0.06))), float(1)),
          normalNode: normalView.add(viewDelta.mul(0.62)).normalize(),
        }
      }
      material.colorNode = pbrNodes.colorNode
      material.roughnessNode = pbrNodes.roughnessNode
      material.normalNode = pbrNodes.normalNode
    } else {
      material.colorNode = procColor
      material.roughnessNode = procRoughness
      material.normalNode = procNormal
    }
    material.needsUpdate = true
  }
  material.customProgramCacheKey = () =>
    pbrRocksActive('alpine') ? `sierra-granite-outcroppings:pbr${pbrPackVersion('alpine')}` : 'sierra-granite-outcroppings'
  applyMode()
  const stopPbrReady = onPbrRocksReady((packId) => {
    if (packId === 'alpine' && pbrRocksActive('alpine')) material.needsUpdate = true
  })
  const stopPbrState = onTerrainPbrStateChange(() => { applyMode() })
  material.addEventListener('dispose', () => { stopPbrState(); stopPbrReady() })
  applyCurve(material)

  const bundle: OutcropMaterialBundle = {
    material,
    snowLine,
    zoneTop: zoneTopU,
    pbrRockArray: null,
    syncTerrain(data: TerrainData) {
      const top = zoneTop(data)
      zoneTopU.value = top
      snowLine.value = top * ZONE_BANDS.snow
    },
    setPbrRockArray(tex: THREE.Texture | null) {
      bundle.pbrRockArray = tex
      material.userData.pbrRockArray = tex
    },
  }
  return bundle
}

/** Distance from point (px, pz) to segment AB in wrapped world space. */
function segmentDist2D(
  px: number, pz: number, ax: number, az: number, bx: number, bz: number, size: number,
): number {
  const abx = wrapDelta(ax, bx, size), abz = wrapDelta(az, bz, size)
  const apx = wrapDelta(ax, px, size), apz = wrapDelta(az, pz, size)
  const len2 = abx * abx + abz * abz
  const t = len2 > 1e-6 ? Math.max(0, Math.min(1, (apx * abx + apz * abz) / len2)) : 0
  return Math.hypot(apx - abx * t, apz - abz * t)
}

/** Spatial hash over tree trunks so lower/mid-slope outcrops avoid poking trunks through rock. */
function buildTreeGrid(trees: Float32Array, size: number) {
  const cell = 32
  const buckets = new Map<number, number[]>()
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    const gx = Math.floor(trees[i] / cell)
    const gz = Math.floor(trees[i + 2] / cell)
    const key = (gx + 4096) * 8192 + (gz + 4096)
    let list = buckets.get(key)
    if (!list) { list = []; buckets.set(key, list) }
    list.push(i)
  }
  return (x: number, z: number, radius: number): boolean => {
    const r = radius + 1.5
    const r2 = r * r
    const minX = Math.floor((x - r) / cell), maxX = Math.floor((x + r) / cell)
    const minZ = Math.floor((z - r) / cell), maxZ = Math.floor((z + r) / cell)
    for (let gz = minZ; gz <= maxZ; gz++) {
      for (let gx = minX; gx <= maxX; gx++) {
        const list = buckets.get((gx + 4096) * 8192 + (gz + 4096))
        if (!list) continue
        for (let k = 0; k < list.length; k++) {
          const i = list[k]
          const dx = wrapDelta(x, trees[i], size)
          const dz = wrapDelta(z, trees[i + 2], size)
          if (dx * dx + dz * dz < r2) return false
        }
      }
    }
    return true
  }
}

/**
 * Deterministic full-planet (2,048 x 2,048 m wrapping sphere) placement of contiguous sheer
 * granite cliff-wall assemblies and monumental 3D outcroppings for Alpine revision 1.
 * Strictly returns `[]` for revision 0 and non-Alpine worlds.
 */
export function plantAlpineOutcroppings(data: TerrainData, sampler: HeightSampler): TerrainOutcropping[] {
  if (!hasGlacialLandform(data)) return []

  const seed = subSeed(data.seed, 7629)
  const size = data.size
  const half = size * 0.5
  const basinMode = usesGlacialBasinPasses(data)
  const multiLake = !basinMode && isMultiLakeWorld(data)
  const freshwaterLakes = multiLake ? freshwaterLakesOf(data) : []
  const basinFrame = basinMode ? sierraBasinFrame(data) : undefined
  const faunaFrame = basinFrame ?? multiLakeFaunaFrame(data, sampler)
  const top = zoneTop(data)
  const treeLineCeiling = top * ZONE_BANDS.krummholz
  const treeClear = buildTreeGrid(data.trees, size)
  const animalHomes = [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => homeIn(faunaFrame, g))
  const caverns = data.caverns ?? []
  const out: TerrainOutcropping[] = []
  const assemblyIds: number[] = []
  const normal = { x: 0, y: 1, z: 0 }

  const primaryLake = freshwaterLakes.find(l => l.primary) ?? freshwaterLakes[0]
  const pad = basinFrame ? basinFrame.pad : faunaFrame.pad
  const padMinDist = Math.max(pad.keepOut + 15, pad.radius)
  const lakeC = basinFrame
    ? basinFrame.lake.centre
    : (primaryLake ? { x: primaryLake.x, z: primaryLake.z } : faunaFrame.lake.centre)
  let viewEye: { x: number; z: number }
  let viewDirX: number
  let viewDirZ: number
  if (basinFrame) {
    viewEye = basinFrame.view.eye
    viewDirX = basinFrame.view.dirX
    viewDirZ = basinFrame.view.dirZ
  } else {
    viewEye = { x: pad.x, z: pad.z }
    const vdx = wrapDelta(pad.x, lakeC.x, size)
    const vdz = wrapDelta(pad.z, lakeC.z, size)
    const vLen = Math.hypot(vdx, vdz) || 1
    viewDirX = vdx / vLen
    viewDirZ = vdz / vLen
  }
  const viewRightX = -viewDirZ, viewRightZ = viewDirX
  const spawns = data.layout.spawns
  let nextAssemblyId = 1

  /** True when point `(px, pz)` at ground height `h` sits dry above any freshwater lake surface. */
  function isDryPoint(px: number, pz: number, h: number): boolean {
    if (!Number.isFinite(h) || h < 2.2) return false
    for (let li = 0; li < freshwaterLakes.length; li++) {
      const fl = freshwaterLakes[li]
      const d = Math.hypot(wrapDelta(px, fl.x, size), wrapDelta(pz, fl.z, size))
      if (d < fl.radius + 4 && h < fl.elevation + 2.2) return false
    }
    return true
  }

  function tryPlace(
    rawX: number, rawZ: number,
    archetype: OutcropArchetype,
    sx: number, sy: number, sz: number,
    yaw: number,
    minY: number, maxY: number,
    minNy: number, maxNy: number,
    checkTrees: boolean,
    assemblyId = 0,
  ): TerrainOutcropping | null {
    if (out.length >= OUTCROP_MAX_INSTANCES) return null
    const x = wrapCoord(rawX, size)
    const z = wrapCoord(rawZ, size)
    const radius = Math.max(sx, sz) * 1.12
    // Granite shelves and their approaches stay open (#820).
    if (onGraniteShelf(data, x, z, radius)) return null

    // Keep clear of spawn pad (+15 m beyond keepOut, and clear of the full 53 m arrival shelf).
    if (Math.hypot(wrapDelta(x, pad.x, size), wrapDelta(z, pad.z, size)) < padMinDist + radius) return null
    if (multiLake) {
      for (let si = 0; si < spawns.length; si++) {
        if (Math.hypot(wrapDelta(x, spawns[si].x, size), wrapDelta(z, spawns[si].z, size)) < padMinDist + radius) return null
      }
      if (Math.hypot(wrapDelta(x, faunaFrame.inlet.x, size), wrapDelta(z, faunaFrame.inlet.z, size)) < 28 + radius) return null
    } else if (basinFrame) {
      // Keep foreground eye, inlet and pad-to-lake sightline corridor clean.
      if (Math.hypot(wrapDelta(x, basinFrame.nearShore.x, size), wrapDelta(z, basinFrame.nearShore.z, size)) < 36 + radius) return null
      if (Math.hypot(wrapDelta(x, basinFrame.inlet.x, size), wrapDelta(z, basinFrame.inlet.z, size)) < 38 + radius) return null
      if (!sierraWildlifeClear(x, z, radius + 4, basinFrame)) return null
    }

    // Keep clear of every animal home & foraging reach.
    for (const h of animalHomes) {
      if (Math.hypot(wrapDelta(x, h.home.x, size), wrapDelta(z, h.home.z, size)) < h.home.radius + h.reach + radius + 4) {
        return null
      }
    }

    // Keep clear of the carved lakeside shelter mouth, pit AND its opening-view sightline.
    if (nearCavern(data, x, z, radius + 30)) return null
    for (const c of caverns) {
      if (Math.hypot(wrapDelta(x, c.centreX, size), wrapDelta(z, c.centreZ, size)) < c.clearRadius + radius + 30) return null
      if (segmentDist2D(x, z, viewEye.x, viewEye.z, c.x, c.z, size) < radius + 26) return null
    }

    // Keep clear of roads, caves, space bases, monument, arches.
    for (const road of data.roads) {
      const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + radius + 6
      if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return null
    }
    for (const cave of data.caves ?? []) {
      if (Math.hypot(wrapDelta(x, cave.x, size), wrapDelta(z, cave.z, size)) < cave.clearRadius + radius + 8) return null
    }
    for (const base of data.spaceBases ?? []) {
      if (Math.hypot(wrapDelta(x, base.x, size), wrapDelta(z, base.z, size)) < Math.max(base.footprintRadius, base.gradeRadius ?? 0) + radius + 12) return null
    }
    if (data.monument) {
      if (Math.hypot(wrapDelta(x, data.monument.x, size), wrapDelta(z, data.monument.z, size)) < data.monument.radius + radius + 16) return null
    }
    for (const arch of data.arches ?? []) {
      if (Math.hypot(wrapDelta(x, arch.x, size), wrapDelta(z, arch.z, size)) < arch.halfSpan + arch.pierRadius + radius + 12) return null
    }

    // Slabs inside the same cliff-wall assembly interlock cleanly (~18% overlap); distinct formations stay cleanly spaced.
    for (let i = 0; i < out.length; i++) {
      const o = out[i]
      const sameWall = assemblyId > 0 && assemblyIds[i] === assemblyId
      const minGap = sameWall
        ? (o.radius + radius) * 0.62
        : (o.radius + radius) * 1.02 + (archetype <= 1 && o.archetype <= 1 ? 16 : 10)
      if (Math.hypot(wrapDelta(x, o.x, size), wrapDelta(z, o.z, size)) < minGap) return null
    }

    const centerY = sampler.heightAndNormalAt(x, z, normal)
    if (!Number.isFinite(centerY) || centerY < minY || centerY > maxY) return null
    if (!isDryPoint(x, z, centerY)) return null
    if (normal.y < minNy || normal.y > maxNy) return null

    // Full 8-point perimeter check at the TRUE outer skirt rim (1.06x for normalized [-1..1] hero
    // cliff monoliths, 1.26x for flared procedural hillside outcrops): guarantees dry land (zero
    // water overlap with sea or any elevated inland lake) & zero exposed bottom edge even on steep flanks.
    let footMinY = centerY
    let footMaxY = centerY
    const footR = Math.max(sx, sz) * (archetype <= 1 ? 1.06 : 1.26)
    for (let k = 0; k < COMPASS.length; k++) {
      const [dx, dz] = COMPASS[k]
      const rx = x + dx * footR, rz = z + dz * footR
      const h = sampler.heightAt(rx, rz)
      if (!isDryPoint(rx, rz, h)) return null
      if (h < footMinY) footMinY = h
      if (h > footMaxY) footMaxY = h
    }

    // Reject sheer near-vertical walls where the downhill skirt could expose from below.
    const slopeSpan = footMaxY - footMinY
    if (slopeSpan > sy * 0.95) return null

    // Deeply grounded skirt: both solid-backed Hero Cliff Kit monoliths (HERO_CLIFF_SKIRT_LOCAL_Y = -0.75)
    // and procedural outcrops (OUTCROP_SKIRT_LOCAL_Y = -0.75) extend down to -0.75, keeping the bottom
    // rim >= 0.27 * sy strictly underground at every perimeter sample while standing proudly above trees.
    const skirtLocalY = archetype <= 1 ? HERO_CLIFF_SKIRT_LOCAL_Y : OUTCROP_SKIRT_LOCAL_Y
    const y = Math.min(centerY, footMinY + sy * 0.48)
    const skirtBottomY = y + skirtLocalY * sy
    if (skirtBottomY > footMinY - 2.0) return null

    const exposedAboveCenter = (y + sy * 0.88) - centerY
    const exposedAboveUphill = (y + sy * 0.88) - footMaxY
    if (exposedAboveCenter < sy * 0.34 || exposedAboveUphill < -sy * 0.22) return null

    // Keep conifer trunks clear of lower/mid-slope outcrop cores while letting trees hug the outer skirt.
    if (checkTrees && centerY < treeLineCeiling + 15 && !treeClear(x, z, radius * 0.62)) return null

    const pitch = Math.max(-0.12, Math.min(0.12, normal.z * 0.14))
    const roll = Math.max(-0.12, Math.min(0.12, -normal.x * 0.14))
    const solid = ((archetype === 2 || archetype === 3) && centerY < 145 && normal.y >= 0.56)
      || (archetype <= 1 && centerY < 105 && normal.y >= 0.52)
    const topY = y + sy * 1.05

    const item: TerrainOutcropping = {
      x, y, z, sx, sy, sz, yaw, pitch, roll, radius, archetype, solid,
      footMinY, footMaxY, skirtBottomY, topY,
    }
    out.push(item)
    assemblyIds.push(assemblyId)
    return item
  }

  /**
   * Compose a contiguous interlocking 3-to-5-slab sheer granite cliff-wall assembly along the
   * massif face tangent so slabs knit into one towering 150-250 m Yosemite granite wall.
   */
  function placeWallAssembly(
    cx: number, cz: number,
    facingYaw: number,
    bits: number,
    wingPairs: 1 | 2,
    minY: number, maxY: number,
  ): number {
    const id = nextAssemblyId++
    const coreArch: OutcropArchetype = 0
    const coreSy = lerp(58, 90, unit(bits, 8))
    const coreSx = lerp(24, 36, unit(bits, 14))
    const coreSz = coreSx * lerp(0.76, 0.92, unit(bits, 20))
    const core = tryPlace(cx, cz, coreArch, coreSx, coreSy, coreSz, facingYaw, minY, maxY, 0.44, 0.88, false, id)
    if (!core) return 0

    let placed = 1
    // Wall tangent perpendicular to facing direction (facing forward = sin(yaw), cos(yaw)).
    const tx = Math.cos(facingYaw)
    const tz = -Math.sin(facingYaw)
    const fx = Math.sin(facingYaw)
    const fz = Math.cos(facingYaw)

    for (const side of [-1, 1] as const) {
      let anchor = core
      for (let w = 1; w <= wingPairs; w++) {
        const wBits = hash2(id * 17 + w, side > 0 ? 501 : 701, seed)
        const wingArch: OutcropArchetype = w === 1 ? 1 : 3
        const falloff = w === 1 ? lerp(0.74, 0.90, unit(wBits, 4)) : lerp(0.56, 0.72, unit(wBits, 4))
        const wsx = coreSx * falloff
        const wsy = coreSy * lerp(0.72, 0.92, unit(wBits, 10)) * (w === 1 ? 1 : 0.80)
        const wsz = wsx * lerp(0.76, 0.94, unit(wBits, 16))
        const stepAlong = (anchor.radius + Math.max(wsx, wsz) * 1.12) * 0.74
        const stepBack = (unit(wBits, 22) - 0.55) * 10
        const wx = anchor.x + tx * side * stepAlong - fx * stepBack
        const wz = anchor.z + tz * side * stepAlong - fz * stepBack
        const wingYaw = facingYaw + side * lerp(0.06, 0.24, unit(wBits, 26))
        const wing = tryPlace(wx, wz, wingArch, wsx, wsy, wsz, wingYaw, minY - 6, maxY, 0.44, 0.90, false, id)
        if (!wing) break
        anchor = wing
        placed++
      }
    }
    return placed
  }

  // --- Band A: Contiguous opening-view Yosemite cliff-wall assemblies across the lake ---
  // Compose interlocking 3-to-5-slab sheer walls along left, center, and right far-shore massifs.
  const wallAngles = [-0.66, -0.34, -0.06, 0.26, 0.58, -0.82, 0.78]
  const wallMinY = multiLake ? (primaryLake?.elevation ?? 10) + 18 : 32
  const wallMinNy = multiLake ? 0.36 : 0.44
  const wallMaxNy = multiLake ? 0.90 : 0.86
  let bandACount = 0
  for (let i = 0; i < wallAngles.length && bandACount < 22; i++) {
    const bits = hash2(i, 101, seed)
    const ang = wallAngles[i] + (unit(bits, 0) - 0.5) * 0.06
    const ca = Math.cos(ang), sa = Math.sin(ang)
    const rx = viewDirX * ca + viewRightX * sa
    const rz = viewDirZ * ca + viewRightZ * sa
    const startD = (multiLake ? 190 : 250) + unit(bits, 6) * 65
    for (let dist = startD; dist <= 860; dist += 24) {
      const px = viewEye.x + rx * dist
      const pz = viewEye.z + rz * dist
      const h = sampler.heightAndNormalAt(px, pz, normal)
      if (h < wallMinY || h > top * 0.72 || normal.y < wallMinNy || normal.y > wallMaxNy) continue
      const yaw = Math.atan2(-rx, -rz) + (unit(bits, 22) - 0.5) * 0.32
      const wingPairs: 1 | 2 = i < 3 ? 2 : 1
      const added = placeWallAssembly(px, pz, yaw, bits, wingPairs, wallMinY - 4, top * 0.74)
      if (added > 0) {
        bandACount += added
        break
      }
    }
  }
  // On multi-lake worlds, also frame steep mountain backdrops behind secondary distributed lakes/tarns.
  if (multiLake && freshwaterLakes.length > 1) {
    let secAdded = 0
    for (let li = 0; li < freshwaterLakes.length && secAdded < 14; li++) {
      const fl = freshwaterLakes[li]
      if (fl.primary || fl.radius < 45) continue
      for (let a = 0; a < 8 && secAdded < 14; a++) {
        const bits = hash2(li * 19 + a, 211, seed)
        const ang = (a / 8) * TAU + (unit(bits, 0) - 0.5) * 0.35
        const rx = Math.cos(ang), rz = Math.sin(ang)
        for (let dist = fl.radius + 55; dist <= fl.radius + 260; dist += 28) {
          const px = fl.x + rx * dist
          const pz = fl.z + rz * dist
          const h = sampler.heightAndNormalAt(px, pz, normal)
          if (h < fl.elevation + 20 || h > top * 0.74 || normal.y < 0.36 || normal.y > 0.90) continue
          const yaw = Math.atan2(-rx, -rz)
          const added = placeWallAssembly(px, pz, yaw, bits, 1, fl.elevation + 14, top * 0.74)
          if (added > 0) { secAdded += added; break }
        }
      }
    }
  }

  // --- Band B: Near-valley framing hillside shelves & treeline bastions around the opening lake ---
  const nearTarget = Math.min(OUTCROP_MAX_INSTANCES, out.length + 14)
  const nearMinY = multiLake ? (primaryLake?.elevation ?? 10) + 4.5 : 6.0
  for (let i = 0; i < 42 && out.length < nearTarget; i++) {
    const bits = hash2(i, 404, seed)
    const ang = Math.atan2(viewDirZ, viewDirX) + (unit(bits, 0) - 0.5) * 2.5
    const dist = lerp(88, 360, unit(bits, 6))
    const baseX = lakeC.x + Math.cos(ang) * dist
    const baseZ = lakeC.z + Math.sin(ang) * dist
    const sx = lerp(10.5, 18.0, unit(bits, 11))
    const sy = lerp(7.5, 13.5, unit(bits, 16))
    const sz = sx * lerp(0.58, 0.85, unit(bits, 21))
    const yaw = Math.atan2(lakeC.x - baseX, lakeC.z - baseZ) + (unit(bits, 2) - 0.5) * 1.1
    for (let s = 0; s < 7; s++) {
      const rOff = s === 0 ? 0 : 7 + s * 3.5
      const aOff = s * 2.39996 + unit(bits, 14) * TAU
      if (tryPlace(baseX + Math.cos(aOff) * rOff, baseZ + Math.sin(aOff) * rOff, 2, sx, sy, sz, yaw, nearMinY, Math.max(82, nearMinY + 75), 0.54, 0.94, true)) break
    }
  }

  // --- Band C: Full-planet 2,048 x 2,048 m stratified spherical coverage ---
  // Covers ALL 4 quadrants, the closed backdrop chain, cross range, far-side massifs, ridgelines,
  // forested flanks, and the exact antipode (~1,024-1,448 m from lake.centre).
  const gridN = 14
  const cellSpan = size / gridN
  const cells: { gx: number; gz: number; key: number }[] = []
  for (let gz = 0; gz < gridN; gz++) {
    for (let gx = 0; gx < gridN; gx++) {
      cells.push({ gx, gz, key: hash2(gx + 17, gz + 53, seed + 911) })
    }
  }
  cells.sort((a, b) => a.key - b.key)

  let farWallAssemblies = 0
  for (let pass = 0; pass < 3 && out.length < OUTCROP_MAX_INSTANCES; pass++) {
    const passLimit = pass === 0 ? Math.min(OUTCROP_MAX_INSTANCES, 132) : OUTCROP_MAX_INSTANCES
    for (let ci = 0; ci < cells.length && out.length < passLimit; ci++) {
      const { gx, gz } = cells[ci]
      const x0 = -half + gx * cellSpan
      const z0 = -half + gz * cellSpan

      for (let probe = 0; probe < 12; probe++) {
        const bits = hash2(ci * 13 + probe, pass * 71 + 303, seed)
        const px = x0 + (0.12 + 0.76 * unit(bits, 0)) * cellSpan
        const pz = z0 + (0.12 + 0.76 * unit(bits, 10)) * cellSpan
        const h = sampler.heightAndNormalAt(px, pz, normal)
        if (!Number.isFinite(h) || h < 6.0 || h > top * 0.74) continue

        const slopeLen = Math.hypot(normal.x, normal.z)
        const downhillYaw = slopeLen > 0.06
          ? Math.atan2(normal.x, normal.z)
          : unit(bits, 20) * TAU
        const yaw = downhillYaw + (unit(bits, 22) - 0.5) * 0.8

        const roll = unit(bits, 4)
        let placed = false
        const towerMaxY = multiLake ? 165 : 135
        const shelfMaxY = multiLake ? 115 : 88
        if (h >= 38 && normal.y >= (multiLake ? 0.36 : 0.44) && normal.y <= (multiLake ? 0.90 : 0.88) && (!multiLake || roll >= 0.36 || h > shelfMaxY)) {
          // Compose interlocking 3-slab sheer cliff assemblies on major far-side massifs, plus bold monoliths.
          if (pass === 0 && farWallAssemblies < 10 && roll < 0.34 && out.length <= OUTCROP_MAX_INSTANCES - 3) {
            if (placeWallAssembly(px, pz, yaw, bits, 1, 34, top * 0.74) > 0) {
              farWallAssemblies++
              placed = true
            }
          }
          if (!placed) {
            const arch: OutcropArchetype = roll < 0.52 ? 0 : 1
            const sy = arch === 0 ? lerp(32, 58, unit(bits, 8)) : lerp(26, 48, unit(bits, 8))
            const sx = arch === 0 ? lerp(17, 27, unit(bits, 14)) : lerp(17, 26, unit(bits, 14))
            const sz = sx * lerp(0.76, 1.04, unit(bits, 18))
            placed = Boolean(tryPlace(px, pz, arch, sx, sy, sz, yaw, 34, top * 0.74, multiLake ? 0.38 : 0.46, multiLake ? 0.90 : 0.88, false))
          }
        } else if (h >= 16 && h <= towerMaxY && normal.y >= 0.50 && normal.y <= 0.92 && roll < 0.55) {
          // Mid-elevation treeline shoulders: craggy cliff towers & talus bastions (solid when drivable).
          const sx = lerp(13.5, 22.5, unit(bits, 8))
          const sy = lerp(15.0, 26.0, unit(bits, 14))
          const sz = sx * lerp(0.62, 0.90, unit(bits, 18))
          placed = Boolean(tryPlace(px, pz, 3, sx, sy, sz, yaw, 15, towerMaxY, 0.50, 0.92, true))
        } else if (h >= 6.0 && h <= shelfMaxY && normal.y >= 0.56 && normal.y <= 0.96) {
          // Lower-to-mid forested hillsides & valley slopes: drivable hogback granite shelves.
          const sx = lerp(10.0, 17.5, unit(bits, 8))
          const sy = lerp(7.5, 13.0, unit(bits, 14))
          const sz = sx * lerp(0.58, 0.85, unit(bits, 18))
          placed = Boolean(tryPlace(px, pz, 2, sx, sy, sz, yaw, 6.0, shelfMaxY, 0.56, 0.96, true))
        }
        if (placed) break
      }
    }
  }

  return out
}

/** Alpine revision >= 1 granite cliff-wall & outcropping recipe for `TerrainOutcroppings`. */
export const ALPINE_OUTCROP_RECIPE: OutcropRecipe = {
  id: 'alpine-granite',
  groupName: 'alpine-granite-outcroppings',
  meshPrefix: 'alpine-outcrop',
  heroCliffKitId: 'alpine',
  matches: (data: TerrainData) => hasGlacialLandform(data),
  plant: plantAlpineOutcroppings,
  buildGeometry: buildOutcropGeometry,
  createMaterial: createOutcropMaterial,
}

/** Registered biome outcropping recipes; future biomes append here without changing core engine code. */
export const DEFAULT_OUTCROP_RECIPES: readonly OutcropRecipe[] = [ALPINE_OUTCROP_RECIPE]
