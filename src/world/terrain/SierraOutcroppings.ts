/**
 * Monumental 3D instanced Yosemite granite outcroppings for Alpine revision 1 (#762).
 *
 * A 4 m heightfield alone cannot express overhanging granite brows, sheer vertical buttress
 * spurs or bold rock crags bursting out of forested hillsides. This system builds four
 * sculpted, smoothly welded granite archetypes (zero flat-faceted low-poly triangles,
 * docs/ART-STYLE.md) sharing ONE world-space triplanar TSL material:
 *
 *   0 — Tall buttress rib / spire spur (25–65 m tall, jutting out of steep valley walls)
 *   1 — Blocky Yosemite monolith / tabular crag (18–45 m wide, stepped snow-holding crown)
 *   2 — Hillside granite outcrop shelf (12–28 m wide, bursting out of forested slopes)
 *   3 — Low angular cliff shoulder / talus bastion (15–35 m wide, wall-to-treeline anchor)
 *
 * Performance & pipeline discipline:
 *   - Strictly gated to Alpine revision >= 1 (`isGlacialLandform`); revision 0 builds nothing.
 *   - 1 shared material (`Sierra granite outcroppings`), `leanFog = 'fx'` on mobile (#771
 *     AirVolume so Medium -> High veil never recompiles), uniform `receiveShadow = true`,
 *     `castShadow = false` on mobile -> strictly 1 WebGPU pipeline on mobile.
 *   - 4 `InstancedMesh` draws total (<= 8 draw budget), <= 11k triangles on Phone Medium
 *     (<= 14k budget), zero extra sampled texture bindings, and a `setPbrRockArray(tex)` hook
 *     ready to plug into the incoming 8-layer KTX2 PBR array.
 *   - Streamed Rapier cylinder colliders strictly for ground-level drivable-zone outcrops.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cameraViewMatrix, color, float, max, mix, normalView, normalWorld,
  positionView, positionWorld, smoothstep as nodeSmoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import RAPIER from '@dimforge/rapier3d-compat'
import type { System } from '../../core/Game'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { nearestImage, wrapCoord, wrapDelta } from '../../../shared/wrap'
import { applyCurve, markStaticCurveTree } from '../curve'
import { freezeMatrix } from '../staticMatrix'
import type { TerrainStaticObstacle } from '../Terrain'
import { nearCavern } from './caves/cavernLayout'
import { ZONE_BANDS, zoneTop } from './elevationZones'
import { TREE_STRIDE } from './forest'
import type { TerrainData } from './generate'
import { hash2, lerp, perlin, smoothstep, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import {
  ensureTerrainPbrPackLoaded, onPbrRocksReady, onTerrainPbrStateChange,
  pbrOutcropSurface, pbrPackVersion, pbrRocksActive,
} from './pbrTerrainPacks'
import type { HeightSampler } from './sampler'
import { isGlacialLandform } from './sierraBasin'
import { sierraBasinFrame } from './sierraBasinFrame'
import { homeIn, SIERRA_DEER_FAMILY } from './sierraFauna/species'
import { SIERRA_SMALL_GROUPS } from './sierraFauna/speciesSmall'
import { sierraWildlifeClear } from './sierraForest'
import { useAdaptiveRoughEnvironment } from './vegBlend'

export type OutcropArchetype = 0 | 1 | 2 | 3
export const OUTCROP_ARCHETYPES = 4
/** Maximum total outcroppings planted across the 2048 m Alpine tile. */
export const OUTCROP_MAX_INSTANCES = 52
/** Local Y of the deep flared buried skirt base (guarantees zero floating even on steep 55-deg walls). */
export const OUTCROP_SKIRT_LOCAL_Y = -0.75

export interface SierraOutcropping {
  x: number
  y: number
  z: number
  sx: number
  sy: number
  sz: number
  yaw: number
  pitch: number
  roll: number
  radius: number
  archetype: OutcropArchetype
  solid: boolean
  footMinY: number
  footMaxY: number
  skirtBottomY: number
}

export interface OutcropStats {
  total: number
  byArchetype: [number, number, number, number]
  solid: number
  drawCalls: number
  triangles: number
}

const TAU = Math.PI * 2
const D = Math.SQRT1_2
const COMPASS: readonly [number, number][] = [
  [1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D],
]
const unit = (h: number, shift: number) => ((h >>> shift) & 1023) / 1023

/** Smooth planar granite cleavage trim: eases vertices past `planeDist` without sharp low-poly creases. */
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

/**
 * Build one of the four sculpted monumental granite archetypes as a smoothly welded radial-ring
 * formation (`computeVertexNormals()` across shared vertices, zero flat facets).
 *
 * Vertical rings align naturally with horizontal exfoliation benches, overhanging brows,
 * flat snow-holding top crowns and a deep flared buried skirt (`y = -0.50`).
 *
 * Per-vertex `aOutcropAo` encodes base contact AO (0 at buried skirt -> 1 on upper rock)
 * multiplied by recessed vertical dihedral crevice darkening.
 */
export function buildOutcropGeometry(archetype: OutcropArchetype, mobile = false): THREE.BufferGeometry {
  const segs = mobile ? 14 : 16
  // Ring heights from deep buried skirt (-0.75) to sculpted stepped crown (+1.0).
  const ringV = mobile
    ? [-0.75, -0.32, 0.0, 0.24, 0.48, 0.72, 0.90, 1.0]
    : [-0.75, -0.34, 0.0, 0.20, 0.42, 0.60, 0.76, 0.91, 1.0]
  const rings = ringV.length
  const ringVerts = rings * segs
  const vertCount = ringVerts + 2 // +1 top cap center, +1 bottom skirt center

  const positions = new Float32Array(vertCount * 3)
  const ao = new Float32Array(vertCount)
  const indices: number[] = []

  const seed = 8762 + archetype * 131
  const topCapIdx = ringVerts
  const botCapIdx = ringVerts + 1

  for (let r = 0; r < rings; r++) {
    const v = ringV[r]
    // Normalized height 0 at base (v=-0.50) to 1 at crown (v=1.0).
    const h01 = Math.max(0, Math.min(1, (v - OUTCROP_SKIRT_LOCAL_Y) / (1 - OUTCROP_SKIRT_LOCAL_Y)))
    // Normalized above-ground height 0 at v=0 to 1 at v=1.
    const above = Math.max(0, v)

    // Base radial taper & horizontal exfoliation bench ledges per archetype.
    // Every outcrop spreads broadly at ground level (v=0) and tapers asymmetrically upward into
    // stepped, glacially plucked granite crags (never vertical-sided marshmallows or flat cubes).
    let radialProfile: number
    let ledgeCrevice = 0
    if (archetype === 0) {
      // 0: Broad Yosemite buttress rib / cliff promontory: wide flaring bedrock apron tapering into ribbed sheer spur.
      const baseSpread = 1 + 0.48 * (1 - smoothstep(-0.75, 0.32, v))
      const step1 = 0.16 * smoothstep(0.44, 0.56, above)
      const upperTaper = 1 - 0.44 * smoothstep(0.54, 1.0, above)
      radialProfile = baseSpread * (0.96 - step1) * upperTaper
      ledgeCrevice = smoothstep(0.40, 0.48, above) * (1 - smoothstep(0.48, 0.58, above)) * 0.30
    } else if (archetype === 1) {
      // 1: Blocky Yosemite monolith / stepped tabular crag: broad talus apron, stepped mid-bench, angular bevelled crown.
      const baseSpread = 1 + 0.42 * (1 - smoothstep(-0.75, 0.28, v))
      const midStep = 0.20 * smoothstep(0.42, 0.52, above)
      const upperTaper = 1 - 0.36 * smoothstep(0.58, 1.0, above)
      radialProfile = baseSpread * (0.98 - midStep) * upperTaper
      ledgeCrevice = smoothstep(0.38, 0.45, above) * (1 - smoothstep(0.45, 0.55, above)) * 0.30
    } else if (archetype === 2) {
      // 2: Hillside granite outcrop shelf (roche moutonnee / exfoliated hogback): wide spreading base tapering to a canted ridge.
      const baseSpread = 1 + 0.54 * (1 - smoothstep(-0.75, 0.36, v))
      const midStep = 0.14 * smoothstep(0.38, 0.50, above)
      const topTaper = 1 - 0.50 * smoothstep(0.48, 1.0, above)
      radialProfile = baseSpread * (0.96 - midStep) * topTaper
      ledgeCrevice = smoothstep(0.34, 0.42, above) * (1 - smoothstep(0.42, 0.52, above)) * 0.24
    } else {
      // 3: Low angular cliff shoulder / talus bastion: wide terraced rock shoulder tapering into a jagged twin-stepped crag.
      const baseSpread = 1 + 0.52 * (1 - smoothstep(-0.75, 0.34, v))
      const plinthStep = 0.24 * smoothstep(0.34, 0.46, above)
      const upperTaper = 1 - 0.42 * smoothstep(0.52, 1.0, above)
      radialProfile = baseSpread * (0.98 - plinthStep) * upperTaper
      ledgeCrevice = smoothstep(0.30, 0.38, above) * (1 - smoothstep(0.38, 0.48, above)) * 0.28
    }

    // Angular tapered granite ridge crests (never flat boxy plateaus or boxy cubes).
    const capPinch = r === rings - 1 ? (archetype === 0 ? 0.38 : archetype === 1 ? 0.50 : archetype === 2 ? 0.40 : 0.42) : 1.0

    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * TAU
      const ca = Math.cos(a)
      const sa = Math.sin(a)

      // Elongated angular granite planform (fractured rib/hogback, never a round tube or square block).
      const boxiness = archetype === 1 ? 0.32 : archetype === 0 ? 0.26 : archetype === 3 ? 0.30 : 0.24
      const linf = Math.max(Math.abs(ca), Math.abs(sa), 0.52)
      const blockR = 1 + boxiness * (1 / linf - 1)

      // Vertical dihedral ribs & deep recessed fracture chimneys running cleanly up the rock face.
      const ribFreq = archetype === 0 ? 3 : archetype === 1 ? 4 : 3
      const twist = v * (archetype === 0 ? 0.18 : 0.12)
      const ribWave = Math.sin(a * ribFreq + twist + archetype * 1.1)
      const ribSub = Math.cos(a * (ribFreq + 2) - twist * 1.2 + archetype * 2.3)
      const ribPeak = 0.15 * (1 - Math.abs(ribWave)) - 0.06
      const cleft = Math.max(0, -ribWave - 0.30) * 0.28 + Math.max(0, -ribSub - 0.40) * 0.16

      // Organic weathered granite contour modulation.
      const warp = 0.12 * perlin(ca * 1.45 + v * 0.75 + 3.2, sa * 1.45 - v * 0.55 + 1.9, seed)
        + 0.05 * perlin(ca * 3.1 - v * 1.2, sa * 3.1 + v * 1.4, seed + 17)

      const rad = Math.max(0.16, radialProfile * capPinch * blockR * (1 + ribPeak - cleft + warp))

      let px = ca * rad
      let pz = sa * rad
      let py = v

      // Archetype-specific asymmetric Yosemite geology: sheer glacially plucked front (+z),
      // long sloping exfoliation back (-z) merging naturally into the mountainside, and stepped angular crowns!
      const upper = smoothstep(0.18, 1.0, above)
      if (archetype === 0) {
        // Buttress rib: sheer ribbed front (+z) rising to an angular notched shoulder, sloping back (-z) into cliff.
        pz += 0.14 * smoothstep(0.10, 0.75, above)
        const asymmetricRidge = 0.14 * Math.max(0, sa) - 0.24 * Math.max(0, -sa) + 0.12 * Math.sin(a * 2 + 0.6)
        py += asymmetricRidge * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.76, 0.34, 0.55, 0.78, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.74, 0.36, 0.56, 0.76, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.08, 0.76, -0.64, 0.72, 0.20)
      } else if (archetype === 1) {
        // Stepped Yosemite monolith crag: twin-level asymmetric granite crown (higher peak on +x, lower bench on -x).
        const stepShoulder = (ca > -0.1 ? 0.06 : -0.18 * smoothstep(-0.1, -0.65, ca)) - 0.18 * Math.max(0, -sa)
        py += stepShoulder * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.78, 0.30, 0.54, 0.82, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.76, 0.34, -0.55, 0.80, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.12, 0.28, 0.95, 0.78, 0.18)
      } else if (archetype === 2) {
        // Hillside granite outcrop shelf (hogback / roche moutonnee): steep fractured nose (+x/+z), long sloping ramp back (-x/-z).
        pz += 0.12 * smoothstep(0.08, 0.70, above)
        const hogback = 0.18 * ca + 0.14 * sa - 0.26 * Math.max(0, -ca) - 0.20 * Math.max(0, -sa)
        py += hogback * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.24, 0.82, -0.52, 0.66, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.64, 0.58, 0.50, 0.72, 0.20)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.62, 0.42, 0.66, 0.80, 0.18)
      } else {
        // Talus bastion / cliff shoulder: broad sloping rock apron with a dramatic asymmetric split crag ridge.
        const splitCleft = Math.exp(-(((ca + 0.22 * sa) / 0.26) ** 2)) * smoothstep(0.32, 1.0, above)
        const slopeBack = 0.12 * sa - 0.28 * Math.max(0, -sa) + 0.10 * ca
        py += (slopeBack - 0.20 * splitCleft) * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.68, 0.50, 0.53, 0.78, 0.20)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.68, 0.48, -0.55, 0.76, 0.20)
      }

      // Allow broader flared base while keeping upper reach bounded for collider/spacing accuracy.
      const maxReach = v <= 0.05 ? 1.24 : 1.12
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

      // Per-vertex grounding AO & crevice occlusion.
      const baseAo = smoothstep(-0.22, 0.30, v)
      const creviceAo = 1 - Math.min(0.42, cleft * 1.45 + ledgeCrevice)
      ao[idx] = Math.max(0, Math.min(1, baseAo * creviceAo * (0.85 + 0.15 * h01)))
    }
  }

  // Top crown cap vertex: average of the top ring with slight archetype crown lift.
  let tx = 0, ty = 0, tz = 0
  const topStart = (rings - 1) * segs
  for (let s = 0; s < segs; s++) {
    tx += positions[(topStart + s) * 3]
    ty += positions[(topStart + s) * 3 + 1]
    tz += positions[(topStart + s) * 3 + 2]
  }
  const crownLift = archetype === 0 ? 0.04 : archetype === 1 ? 0.02 : archetype === 2 ? 0.04 : 0.03
  positions[topCapIdx * 3] = tx / segs
  positions[topCapIdx * 3 + 1] = ty / segs + crownLift
  positions[topCapIdx * 3 + 2] = tz / segs
  ao[topCapIdx] = 1.0

  // Bottom skirt closure vertex.
  positions[botCapIdx * 3] = 0
  positions[botCapIdx * 3 + 1] = OUTCROP_SKIRT_LOCAL_Y
  positions[botCapIdx * 3 + 2] = 0
  ao[botCapIdx] = 0.0

  // Side wall quads (outward CCW winding).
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
  // Top crown cap fan.
  for (let s = 0; s < segs; s++) {
    const sNext = (s + 1) % segs
    indices.push(topStart + s, topCapIdx, topStart + sNext)
  }
  // Bottom closure fan (keeps volume watertight).
  for (let s = 0; s < segs; s++) {
    const sNext = (s + 1) % segs
    indices.push(sNext, botCapIdx, s)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('aOutcropAo', new THREE.BufferAttribute(ao, 1))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

export interface OutcropMaterialBundle {
  material: THREE.MeshStandardNodeMaterial
  snowLine: { value: number }
  zoneTop: { value: number }
  pbrRockArray: THREE.Texture | null
  setPbrRockArray(tex: THREE.Texture | null): void
}

/**
 * Single shared world-space triplanar Sierra granite material for all 4 monumental outcropping
 * archetypes. Zero sampled texture bindings today (procedural fallback matching sierraStone.ts),
 * with a clean `setPbrRockArray(tex)` hook ready for the incoming 8-layer KTX2 PBR array.
 * Uses `#771 AirVolume` (`leanFog = 'fx'`) on mobile so Medium -> High veil stays fast.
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
  const distance = cameraPosition.distance(p).toVarying('vSierraOutcropDistance')
  const near = float(1).sub(nodeSmoothstep(24, 115, distance))

  // Macro Yosemite granite plate variation: cool pale silver granite to warm sunlit feldspar.
  const macro = fastNoise3(p.mul(0.032)).mul(0.5).add(0.5).toVar()
  const mid = fastNoise3(p.mul(0.145)).mul(0.5).add(0.5).toVar()
  // Vertical Yosemite water-runoff / drainage streaks on steep rock faces.
  const streakField = fastNoise3(p.mul(vec3(0.088, 0.013, 0.088)).add(macro.mul(1.4))).mul(0.5).add(0.5)
  const steep = float(1).sub(nodeSmoothstep(0.45, 0.82, ny))
  const drainage = nodeSmoothstep(0.56, 0.88, streakField).mul(steep)

  // Slanted horizontal exfoliation bands & weathered fracture seams.
  const strata = fastNoise3(p.mul(vec3(0.038, 0.16, 0.038)).add(mid.mul(0.65))).mul(0.5).add(0.5)
  const fissure = nodeSmoothstep(0.68, 0.90, fastNoise3(p.mul(vec3(0.28, 0.58, 0.28))).mul(0.5).add(0.5))

  // Close-up crystalline mineral grain (skipped beyond 115 m for zero distance shimmer, #431).
  const grain = Fn(() => {
    const g = float(0.5).toVar()
    If(distance.lessThan(115), () => {
      g.assign(fastNoise3(p.mul(3.4)).mul(0.5).add(0.5))
    })
    return g
  })().toVar()
  const feldsparGlint = nodeSmoothstep(0.62, 0.84, grain).mul(near)

  // Granite albedo matching sierraStone.ts (0.25..0.38 linear reflectance, bright sunlit Yosemite stone).
  const paleGranite = mix(color(0x9b9b98), color(0xb0a99d), macro)
  const midGranite = mix(color(0x696b6e), color(0x7c7870), mid)
  const rockTone = mix(midGranite, paleGranite, strata.mul(0.55).add(mid.mul(0.45)))
  // Slight upward crown brightening and crisp dark drainage streaks & fissures.
  const weathered = rockTone
    .mul(float(1).add(nodeSmoothstep(0.25, 0.85, ny).mul(0.13)))
    .mul(float(1).sub(drainage.mul(0.36)))
    .mul(float(1).sub(fissure.mul(0.38)))
  const speckled = mix(weathered, color(0xd8d3c9), feldsparGlint.mul(0.08))

  // Restrained mountain lichen on sheltered lower-elevation ledges below snowline.
  const belowSnow = float(1).sub(nodeSmoothstep(snowLine.sub(50), snowLine.add(25), p.y))
  const lichen = nodeSmoothstep(0.58, 0.80, mid.add(strata.sub(0.5).mul(0.25)))
    .mul(nodeSmoothstep(0.22, 0.72, ny))
    .mul(belowSnow)
    .mul(0.14)
  const dryRock = mix(speckled, color(0x686e56), lichen)

  // Grounded base contact AO + subtle soil/talus creep right at the buried root below snowline.
  const seam = nodeSmoothstep(0.0, 1.0, outcropAo.add(mid.sub(0.5).mul(0.12)))
  const underShade = float(0.66).add(float(0.34).mul(nodeSmoothstep(-0.35, 0.45, ny)))
  const aoFactor = float(0.34).add(seam.mul(underShade).mul(0.66))
  const footSoil = float(1).sub(nodeSmoothstep(0.02, 0.24, outcropAo)).mul(belowSnow).mul(0.38)
  const grounded = mix(dryRock, color(0x3a382d), footSoil).mul(aoFactor)

  // Crisp snow / high-altitude frost resting on flat upward ledges & monolith crowns above snowline.
  const lee = nW.x.mul(0.49).sub(nW.z.mul(0.87))
  const drift = p.y.sub(snowLine).div(max(float(120), zoneTopU))
    .add(lee.mul(0.035))
    .add(macro.sub(0.5).mul(0.12))
    .add(mid.sub(0.5).mul(0.05))
  const snowMask = nodeSmoothstep(-0.045, 0.045, drift).mul(nodeSmoothstep(0.54, 0.84, ny))
  const snowTone = mix(color(0xc5cdd4), color(0xf5f3ea), macro)
  const surface = mix(grounded, snowTone, snowMask)

  const procColor = skipInNormalsPrePass(surface, vec3(0.5))
  const procRoughness = skipInNormalsPrePass(
    max(0.58, float(0.91).sub(feldsparGlint.mul(0.06)).sub(snowMask.mul(0.14))),
    float(1),
  )

  // Close-up granite fissure & stratification normal relief (fades cleanly by 115 m).
  const relief = grain.sub(0.5).mul(0.018).sub(fissure.mul(0.052)).add(strata.sub(0.5).mul(0.024)).mul(near).toVar()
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

  // Live-switchable shared Alpine 8-layer KTX2 PBR array (Layers 0/1/4/5, zero extra VRAM/bindings)
  // with instant procedural fallback when terrain.pbrRocks=0 or ?pbrRocks=0.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pbrNodes: { colorNode: any; roughnessNode: any; normalNode: any } | null = null
  const applyMode = () => {
    if (pbrRocksActive('alpine')) {
      void ensureTerrainPbrPackLoaded('alpine')
      if (!pbrNodes) {
        const pbr = pbrOutcropSurface(p, normalWorld, outcropAo, snowLine, zoneTopU)
        const nNorm = normalWorld.normalize()
        const delta = pbr.normalDelta
        const tangent = delta.sub(nNorm.mul(nNorm.dot(delta)))
        const viewDelta = cameraViewMatrix.mul(vec4(tangent, 0)).xyz
        pbrNodes = {
          colorNode: skipInNormalsPrePass(pbr.colour, vec3(0.5)),
          roughnessNode: skipInNormalsPrePass(pbr.roughness, float(1)),
          normalNode: normalView.add(viewDelta.mul(0.55)).normalize(),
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

/** Build a spatial hash over tree trunks so lower/mid-slope outcrops avoid poking trees through rock. */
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
 * Deterministic seeded placement of monumental 3D granite outcroppings for Alpine revision 1.
 * Strictly returns `[]` for revision 0 and all non-Alpine worlds.
 */
export function plantSierraOutcroppings(data: TerrainData, sampler: HeightSampler): SierraOutcropping[] {
  if (!isGlacialLandform(data)) return []

  const seed = subSeed(data.seed, 7629)
  const size = data.size
  const half = size * 0.5
  const frame = sierraBasinFrame(data)
  const top = zoneTop(data)
  const treeLineCeiling = top * ZONE_BANDS.krummholz
  const treeClear = buildTreeGrid(data.trees, size)
  const animalHomes = [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => homeIn(frame, g))
  const caverns = data.caverns ?? []
  const out: SierraOutcropping[] = []
  const normal = { x: 0, y: 1, z: 0 }

  const padMinDist = Math.max(frame.pad.keepOut + 15, frame.pad.radius)
  const viewEye = frame.view.eye
  const viewDirX = frame.view.dirX, viewDirZ = frame.view.dirZ
  const viewRightX = -viewDirZ, viewRightZ = viewDirX
  const lakeC = frame.lake.centre

  function tryPlace(
    rawX: number, rawZ: number,
    archetype: OutcropArchetype,
    sx: number, sy: number, sz: number,
    yaw: number,
    minY: number, maxY: number,
    minNy: number, maxNy: number,
    checkTrees: boolean,
  ): SierraOutcropping | null {
    if (out.length >= OUTCROP_MAX_INSTANCES) return null
    const x = wrapCoord(rawX, size)
    const z = wrapCoord(rawZ, size)
    const radius = Math.max(sx, sz) * 1.12

    // Keep clear of spawn pad (+15 m beyond keepOut, and clear of the full 53 m arrival shelf).
    if (Math.hypot(wrapDelta(x, frame.pad.x, size), wrapDelta(z, frame.pad.z, size)) < padMinDist + radius) return null
    // Keep foreground eye, inlet and pad-to-lake sightline corridor clean.
    if (Math.hypot(wrapDelta(x, frame.nearShore.x, size), wrapDelta(z, frame.nearShore.z, size)) < 36 + radius) return null
    if (Math.hypot(wrapDelta(x, frame.inlet.x, size), wrapDelta(z, frame.inlet.z, size)) < 38 + radius) return null
    if (!sierraWildlifeClear(x, z, radius + 4, frame)) return null

    // Keep clear of every animal home & foraging reach.
    for (const h of animalHomes) {
      if (Math.hypot(wrapDelta(x, h.home.x, size), wrapDelta(z, h.home.z, size)) < h.home.radius + h.reach + radius + 4) {
        return null
      }
    }

    // Keep clear of the carved lakeside shelter mouth, pit AND its opening-view sightline!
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

    // Keep outcroppings nicely spaced so silhouettes read boldly without colliding meshes.
    for (let i = 0; i < out.length; i++) {
      const o = out[i]
      const minGap = (o.radius + radius) * 1.05 + (archetype <= 1 && o.archetype <= 1 ? 20 : 12)
      if (Math.hypot(wrapDelta(x, o.x, size), wrapDelta(z, o.z, size)) < minGap) return null
    }

    // Sample terrain height and slope.
    const centerY = sampler.heightAndNormalAt(x, z, normal)
    if (!Number.isFinite(centerY) || centerY < minY || centerY > maxY) return null
    if (normal.y < minNy || normal.y > maxNy) return null

    // Sample full 8-point perimeter footprint: verify dry land (zero water overlap) & compute exact skirt seating.
    let footMinY = centerY
    let footMaxY = centerY
    const footR = radius * 1.04
    for (let k = 0; k < COMPASS.length; k++) {
      const [dx, dz] = COMPASS[k]
      const h = sampler.heightAt(x + dx * footR, z + dz * footR)
      if (!Number.isFinite(h) || h < 2.2) return null
      if (h < footMinY) footMinY = h
      if (h > footMaxY) footMaxY = h
    }

    // Reject extreme vertical knife-edges where the downhill skirt could expose or the core would vanish.
    const slopeSpan = footMaxY - footMinY
    if (slopeSpan > sy * 1.45) return null

    // Seat deeply into the terrain so skirtBottomY = y - 0.75*sy is strictly below footMinY - 0.18*sy (never floats!).
    const y = Math.min(centerY + sy * 0.08, footMinY + sy * 0.56)
    const skirtBottomY = y + OUTCROP_SKIRT_LOCAL_Y * sy
    if (skirtBottomY > footMinY - 1.2) return null

    // Ensure the rock face rises boldly above the center and downhill ground while allowing its back shoulder
    // to merge naturally into the uphill mountainside (so outcrops erupt out of slopes instead of sitting on top).
    const exposedAboveCenter = (y + sy * 0.88) - centerY
    const exposedAboveUphill = (y + sy * 0.88) - footMaxY
    if (exposedAboveCenter < sy * 0.42 || exposedAboveUphill < -sy * 0.18) return null

    // Keep trees out of lower/mid-elevation outcrop cores while letting conifers hug the outer skirt edge.
    if (checkTrees && centerY < treeLineCeiling + 15 && !treeClear(x, z, radius * 0.62)) return null

    // Subtle organic tilt aligned gently toward slope normal (never tipping over).
    const pitch = Math.max(-0.14, Math.min(0.14, normal.z * 0.16))
    const roll = Math.max(-0.14, Math.min(0.14, -normal.x * 0.16))

    // Solid physics colliders strictly for ground-level drivable-zone outcrops.
    const solid = (archetype === 2 || archetype === 3) && centerY < 130 && normal.y >= 0.56

    const item: SierraOutcropping = {
      x, y, z, sx, sy, sz, yaw, pitch, roll, radius, archetype, solid,
      footMinY, footMaxY, skirtBottomY,
    }
    out.push(item)
    return item
  }

  // --- Band A: Opening-view Yosemite cliff framing spurs & monoliths (14 targets across left/center/right walls) ---
  // Sweep rays across the lake from the arrival eye so EVERY seed gets broad, blocky granite
  // buttress spurs and tabular monoliths anchored on the mid-to-upper valley walls (never thin thumbs on the skyline).
  const framingAngles = [
    -0.82, -0.68, -0.54, -0.40, -0.26, -0.14, -0.02, 0.10,
    0.22, 0.35, 0.48, 0.62, 0.76, -0.46, 0.30, 0.04,
  ]
  for (let i = 0; i < framingAngles.length && out.length < 14; i++) {
    const bits = hash2(i, 101, seed)
    const ang = framingAngles[i] + (unit(bits, 0) - 0.5) * 0.08
    const ca = Math.cos(ang), sa = Math.sin(ang)
    const rx = viewDirX * ca + viewRightX * sa
    const rz = viewDirZ * ca + viewRightZ * sa
    const arch: OutcropArchetype = (i % 2 === 0) ? 0 : 1
    // March outward from across the lake (240 m to 860 m) to find a commanding mid-wall shoulder/face.
    const startD = 240 + unit(bits, 6) * 70
    for (let dist = startD; dist <= 860; dist += 24) {
      const px = viewEye.x + rx * dist
      const pz = viewEye.z + rz * dist
      const h = sampler.heightAndNormalAt(px, pz, normal)
      if (h < 34 || h > top * 0.68 || normal.y < 0.28 || normal.y > 0.85) continue
      const sy = arch === 0 ? lerp(28, 48, unit(bits, 10)) : lerp(22, 38, unit(bits, 10))
      const sx = arch === 0 ? lerp(16, 25, unit(bits, 16)) : lerp(16, 24, unit(bits, 16))
      const sz = arch === 0 ? lerp(14, 22, unit(bits, 20)) : lerp(14, 22, unit(bits, 20))
      // Face the spur's prow toward the valley / arrival eye.
      const yaw = Math.atan2(-rx, -rz) + (unit(bits, 22) - 0.5) * 0.55
      if (tryPlace(px, pz, arch, sx, sy, sz, yaw, 32, top * 0.72, 0.26, 0.86, false)) break
    }
  }

  // --- Band B: 360-degree valley wall & upper-flank crags (12 targets around surrounding cirque walls) ---
  const wallTarget = out.length + 12
  for (let i = 0; i < 64 && out.length < wallTarget; i++) {
    const bits = hash2(i, 202, seed)
    const ang = (i / 64) * TAU + (unit(bits, 0) - 0.5) * 0.14
    const dist = lerp(300, Math.min(920, half - 90), unit(bits, 6))
    const px = lakeC.x + Math.cos(ang) * dist
    const pz = lakeC.z + Math.sin(ang) * dist
    const arch: OutcropArchetype = (bits & 1) === 0 ? 0 : 1
    const sy = arch === 0 ? lerp(26, 46, unit(bits, 10)) : lerp(20, 36, unit(bits, 10))
    const sx = arch === 0 ? lerp(15, 24, unit(bits, 15)) : lerp(15, 23, unit(bits, 15))
    const sz = sx * lerp(0.78, 1.12, unit(bits, 21))
    const yaw = Math.atan2(lakeC.x - px, lakeC.z - pz) + (unit(bits, 22) - 0.5) * 0.9
    tryPlace(px, pz, arch, sx, sy, sz, yaw, 38, top * 0.72, 0.28, 0.86, false)
  }

  // --- Band C: Treeline-to-wall angular cliff shoulders & talus bastions (12 targets) ---
  const bastionTarget = Math.min(OUTCROP_MAX_INSTANCES - 12, out.length + 12)
  for (let i = 0; i < 110 && out.length < bastionTarget; i++) {
    const bits = hash2(i, 303, seed)
    const ang = i < 28
      ? Math.atan2(viewDirZ, viewDirX) + (unit(bits, 2) - 0.5) * 2.1
      : (i / 110) * TAU + (unit(bits, 2) - 0.5) * 0.12
    const dist = lerp(155, 620, unit(bits, 8))
    const px = lakeC.x + Math.cos(ang) * dist
    const pz = lakeC.z + Math.sin(ang) * dist
    const sx = lerp(14, 24, unit(bits, 12))
    const sy = lerp(14, 24, unit(bits, 17))
    const sz = sx * lerp(0.62, 0.90, unit(bits, 21))
    const yaw = Math.atan2(lakeC.x - px, lakeC.z - pz) + (unit(bits, 4) - 0.5) * 0.9
    tryPlace(px, pz, 3, sx, sy, sz, yaw, 16, 130, 0.42, 0.90, true)
  }

  // --- Band D: Forested lower-to-mid hillside granite outcrop shelves (drivable, bursting out of slopes) ---
  // Search both near-valley framing flanks and general forested slopes, using a small spiral
  // around each candidate to nestle cleanly into natural forest clearings without overlapping trunks.
  for (let i = 0; i < 140 && out.length < OUTCROP_MAX_INSTANCES; i++) {
    const bits = hash2(i, 404, seed)
    // First 36 probes bias toward flanks visible from pad/lake/shore; remainder sweeps the full valley floor.
    const ang = i < 36
      ? Math.atan2(viewDirZ, viewDirX) + (unit(bits, 0) - 0.5) * 2.5
      : (i / 140) * TAU + (unit(bits, 0) - 0.5) * 0.25
    const dist = i < 36 ? lerp(88, 340, unit(bits, 6)) : lerp(88, 480, unit(bits, 6))
    const baseX = lakeC.x + Math.cos(ang) * dist
    const baseZ = lakeC.z + Math.sin(ang) * dist
    // Elongated low-slung granite hogback shelves (width ~1.8-2.4x height) erupting out of hillsides.
    const sx = lerp(10.5, 18.0, unit(bits, 11))
    const sy = lerp(7.5, 13.5, unit(bits, 16))
    const sz = sx * lerp(0.58, 0.85, unit(bits, 21))
    // Face the steep fractured nose broadly downhill / toward the valley so the back slopes into the hill.
    const yaw = Math.atan2(lakeC.x - baseX, lakeC.z - baseZ) + (unit(bits, 2) - 0.5) * 1.1
    // Try center + 6 tight clearing offsets to nestle cleanly between conifer trunks.
    for (let s = 0; s < 7; s++) {
      const rOff = s === 0 ? 0 : 7 + s * 3.5
      const aOff = s * 2.39996 + unit(bits, 14) * TAU
      const px = baseX + Math.cos(aOff) * rOff
      const pz = baseZ + Math.sin(aOff) * rOff
      if (tryPlace(px, pz, 2, sx, sy, sz, yaw, 6.0, 82, 0.54, 0.94, true)) break
    }
  }

  return out
}

const STREAM_ACTIVATE_R = 190
const STREAM_PRUNE_R = 240
const STREAM_STEP = 8
const MOVER_ACTIVATE_R = 100
const MOVER_PRUNE_R = 135
const MOVER_POLL_TICKS = 15

interface SolidOutcropSpec {
  x: number
  y: number
  z: number
  halfH: number
  radius: number
  collider: RAPIER.Collider | null
  wx: number
  wz: number
}

interface ArchetypeBatch {
  mesh: THREE.InstancedMesh
  items: SierraOutcropping[]
  wrappedX: Float64Array
  wrappedZ: Float64Array
}

export class SierraOutcroppings implements System {
  readonly group = new THREE.Group()
  private geometries: [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry] | null = null
  private matBundle: OutcropMaterialBundle | null = null
  private batches: ArchetypeBatch[] = []
  private solidSpecs: SolidOutcropSpec[] = []
  private solidObstaclesList: TerrainStaticObstacle[] = []
  private size = 0
  private lastWrapX = NaN
  private lastWrapZ = NaN
  private syncX = NaN
  private syncZ = NaN
  private moverSyncTick = 0
  private lastMoverCount = 0
  private moverCoords = new Float64Array(0)
  private readonly syncPos = { x: 0, y: 0, z: 0 }
  private readonly matScratch = new THREE.Matrix4()
  private readonly quatScratch = new THREE.Quaternion()
  private readonly eulerScratch = new THREE.Euler()
  private readonly posScratch = new THREE.Vector3()
  private readonly scaleScratch = new THREE.Vector3()
  private lastActive = false
  stats: OutcropStats = { total: 0, byArchetype: [0, 0, 0, 0], solid: 0, drawCalls: 0, triangles: 0 }

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera,
    private readonly streamColliders = false,
  ) {
    this.group.name = 'sierra-granite-outcroppings'
    freezeMatrix(this.group)
    this.scene.add(this.group)
    this.rebuild()
  }

  private ensureAssets(): {
    geometries: [THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry, THREE.BufferGeometry]
    matBundle: OutcropMaterialBundle
  } {
    if (!this.geometries) {
      const mobile = resolvedQualityProfile() === 'mobile'
      this.geometries = [
        buildOutcropGeometry(0, mobile),
        buildOutcropGeometry(1, mobile),
        buildOutcropGeometry(2, mobile),
        buildOutcropGeometry(3, mobile),
      ]
    }
    if (!this.matBundle) this.matBundle = createOutcropMaterial()
    return { geometries: this.geometries, matBundle: this.matBundle }
  }

  get active(): boolean {
    return this.lastActive
  }

  get material(): THREE.MeshStandardNodeMaterial {
    return this.ensureAssets().matBundle.material
  }

  /** Hook for plugging in the 1-binding 8-layer KTX2 PBR rock array once merged. */
  setPbrRockArray(tex: THREE.Texture | null): void {
    this.ensureAssets().matBundle.setPbrRockArray(tex)
  }

  obstacles(): readonly TerrainStaticObstacle[] {
    return this.solidObstaclesList
  }

  setDrawDistance(_distance: number): void {
    // Monumental cliff outcroppings stay visible across the entire Alpine valley (no pop-in).
  }

  rebuild(): void {
    this.clear()
    const data = this.sampler.data
    this.size = data.size
    const items = plantSierraOutcroppings(data, this.sampler)
    this.lastActive = items.length > 0
    if (!items.length) return

    const { geometries, matBundle } = this.ensureAssets()
    const top = zoneTop(data)
    matBundle.zoneTop.value = top
    matBundle.snowLine.value = top * ZONE_BANDS.snow

    const buckets: [SierraOutcropping[], SierraOutcropping[], SierraOutcropping[], SierraOutcropping[]] = [[], [], [], []]
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      buckets[it.archetype].push(it)
      if (it.solid) {
        this.addSolidCollider(it)
        this.solidObstaclesList.push({ x: it.x, z: it.z, radius: it.radius * 0.88 + 0.6, topY: it.y + it.sy * 0.92 })
      }
    }

    const mobile = resolvedQualityProfile() === 'mobile'
    let totalTris = 0
    for (let arch = 0; arch < OUTCROP_ARCHETYPES; arch++) {
      const list = buckets[arch]
      if (!list.length) continue
      const geo = geometries[arch]
      const mesh = new THREE.InstancedMesh(geo, matBundle.material, list.length)
      mesh.name = `sierra-outcrop-${arch}`
      // Uniform shadow flags across all 4 archetypes: strictly 1 WebGPU pipeline on mobile.
      mesh.receiveShadow = true
      mesh.castShadow = !mobile
      const wrappedX = new Float64Array(list.length)
      const wrappedZ = new Float64Array(list.length)
      for (let i = 0; i < list.length; i++) {
        const it = list[i]
        wrappedX[i] = it.x
        wrappedZ[i] = it.z
        this.writeInstanceMatrix(mesh, i, it, it.x, it.z)
      }
      mesh.instanceMatrix.needsUpdate = true
      mesh.computeBoundingSphere()
      freezeMatrix(mesh)
      this.group.add(mesh)
      this.batches.push({ mesh, items: list, wrappedX, wrappedZ })
      const triPerInst = (geo.index ? geo.index.count : geo.getAttribute('position').count) / 3
      totalTris += triPerInst * list.length
    }

    this.stats = {
      total: items.length,
      byArchetype: [buckets[0].length, buckets[1].length, buckets[2].length, buckets[3].length],
      solid: this.solidSpecs.length,
      drawCalls: this.batches.length,
      triangles: Math.round(totalTris),
    }
    this.lastWrapX = NaN
    this.lastWrapZ = NaN
    markStaticCurveTree(this.group)
  }

  private writeInstanceMatrix(mesh: THREE.InstancedMesh, i: number, it: SierraOutcropping, wx: number, wz: number): void {
    this.eulerScratch.set(it.pitch, it.yaw, it.roll, 'YXZ')
    this.quatScratch.setFromEuler(this.eulerScratch)
    this.matScratch.compose(
      this.posScratch.set(wx, it.y, wz),
      this.quatScratch,
      this.scaleScratch.set(it.sx, it.sy, it.sz),
    )
    mesh.setMatrixAt(i, this.matScratch)
  }

  private addSolidCollider(it: SierraOutcropping): void {
    // Simple upright cylinder collider covering the core granite mass (fast, zero snagging).
    const r = Math.max(1.5, Math.min(it.sx, it.sz) * 0.78)
    const halfH = Math.max(1.5, it.sy * 0.56)
    const cy = it.y + it.sy * 0.24
    if (this.streamColliders) {
      this.solidSpecs.push({ x: it.x, y: cy, z: it.z, halfH, radius: r, collider: null, wx: NaN, wz: NaN })
      return
    }
    const desc = RAPIER.ColliderDesc.cylinder(halfH, r)
      .setTranslation(it.x, cy, it.z)
      .setFriction(0.85)
      .setRestitution(0.12)
    const collider = this.world.createCollider(desc)
    this.solidSpecs.push({ x: it.x, y: cy, z: it.z, halfH, radius: r, collider, wx: it.x, wz: it.z })
  }

  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (!this.solidSpecs.length) return
    const size = this.size
    const pos = this.syncPos

    if (!this.streamColliders) {
      if (Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP) return
      this.syncX = px
      this.syncZ = pz
      for (let i = 0; i < this.solidSpecs.length; i++) {
        const s = this.solidSpecs[i]
        const wx = nearestImage(s.x, px, size)
        const wz = nearestImage(s.z, pz, size)
        if (wx === s.wx && wz === s.wz) continue
        s.wx = wx
        s.wz = wz
        if (s.collider && s.collider.isValid()) {
          pos.x = wx; pos.y = s.y; pos.z = wz
          s.collider.setTranslation(pos)
        }
      }
      return
    }

    const moved = !(Math.abs(px - this.syncX) < STREAM_STEP && Math.abs(pz - this.syncZ) < STREAM_STEP)
    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (moverCount === 0) {
        if (this.lastMoverCount === 0) return
        this.lastMoverCount = 0
        this.moverSyncTick = 0
      } else if (moverCount === this.lastMoverCount) {
        if (++this.moverSyncTick < MOVER_POLL_TICKS) return
        this.moverSyncTick = 0
      } else {
        this.lastMoverCount = moverCount
        this.moverSyncTick = 0
      }
    } else {
      this.syncX = px
      this.syncZ = pz
      this.moverSyncTick = 0
      this.lastMoverCount = moverCount
    }

    let activeMovers = 0
    if (movers && moverCount > 0) {
      if (this.moverCoords.length < moverCount * 2) this.moverCoords = new Float64Array(moverCount * 2)
      for (let i = 0; i < moverCount; i++) {
        const m = movers[i]
        if (!m.isValid()) continue
        const t = m.translation()
        this.moverCoords[activeMovers * 2] = t.x
        this.moverCoords[activeMovers * 2 + 1] = t.z
        activeMovers++
      }
    }

    const actSq = STREAM_ACTIVATE_R * STREAM_ACTIVATE_R
    const pruneSq = STREAM_PRUNE_R * STREAM_PRUNE_R
    const mActSq = MOVER_ACTIVATE_R * MOVER_ACTIVATE_R
    const mPruneSq = MOVER_PRUNE_R * MOVER_PRUNE_R

    for (let i = 0; i < this.solidSpecs.length; i++) {
      const s = this.solidSpecs[i]
      const wx = nearestImage(s.x, px, size)
      const wz = nearestImage(s.z, pz, size)
      const pd2 = (wx - px) * (wx - px) + (wz - pz) * (wz - pz)
      let tx = wx, tz = wz, keep = false

      if (s.collider !== null) {
        if (pd2 <= pruneSq) keep = true
        else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = this.moverCoords[j * 2], mz = this.moverCoords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size), mwz = nearestImage(s.z, mz, size)
            if ((mwx - mx) * (mwx - mx) + (mwz - mz) * (mwz - mz) <= mPruneSq) {
              tx = mwx; tz = mwz; keep = true; break
            }
          }
        }
        if (!keep) {
          if (s.collider.isValid()) this.world.removeCollider(s.collider, true)
          s.collider = null; s.wx = NaN; s.wz = NaN
        } else if (tx !== s.wx || tz !== s.wz) {
          s.wx = tx; s.wz = tz
          if (s.collider.isValid()) {
            pos.x = tx; pos.y = s.y; pos.z = tz
            s.collider.setTranslation(pos)
          }
        }
      } else {
        if (pd2 <= actSq) keep = true
        else if (activeMovers > 0) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = this.moverCoords[j * 2], mz = this.moverCoords[j * 2 + 1]
            const mwx = nearestImage(s.x, mx, size), mwz = nearestImage(s.z, mz, size)
            if ((mwx - mx) * (mwx - mx) + (mwz - mz) * (mwz - mz) <= mActSq) {
              tx = mwx; tz = mwz; keep = true; break
            }
          }
        }
        if (keep) {
          const desc = RAPIER.ColliderDesc.cylinder(s.halfH, s.radius)
            .setTranslation(tx, s.y, tz)
            .setFriction(0.85)
            .setRestitution(0.12)
          s.collider = this.world.createCollider(desc)
          s.wx = tx; s.wz = tz
        }
      }
    }
  }

  /** Re-wrap outcroppings to nearest tile image only when the camera travels > 64 m. */
  update(): void {
    if (!this.batches.length || this.size <= 0) return
    const camX = this.camera.position.x
    const camZ = this.camera.position.z
    if (Math.abs(camX - this.lastWrapX) < 64 && Math.abs(camZ - this.lastWrapZ) < 64) return
    this.lastWrapX = camX
    this.lastWrapZ = camZ

    const size = this.size
    for (let b = 0; b < this.batches.length; b++) {
      const batch = this.batches[b]
      let dirty = false
      for (let i = 0; i < batch.items.length; i++) {
        const it = batch.items[i]
        const wx = nearestImage(it.x, camX, size)
        const wz = nearestImage(it.z, camZ, size)
        if (wx === batch.wrappedX[i] && wz === batch.wrappedZ[i]) continue
        batch.wrappedX[i] = wx
        batch.wrappedZ[i] = wz
        this.writeInstanceMatrix(batch.mesh, i, it, wx, wz)
        dirty = true
      }
      if (dirty) {
        batch.mesh.instanceMatrix.needsUpdate = true
        batch.mesh.computeBoundingSphere()
      }
    }
  }

  /** One mesh for covered shader precompile (all 4 archetypes share 1 material & 1 pipeline). */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.batches.length) yield this.batches[0].mesh
  }

  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    return this.precompileMeshes()
  }

  private clear(): void {
    for (let i = 0; i < this.solidSpecs.length; i++) {
      const c = this.solidSpecs[i].collider
      if (c && c.isValid()) this.world.removeCollider(c, true)
    }
    this.solidSpecs = []
    this.solidObstaclesList = []
    this.syncX = NaN
    this.syncZ = NaN
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    for (let i = 0; i < this.batches.length; i++) {
      this.group.remove(this.batches[i].mesh)
      this.batches[i].mesh.dispose()
    }
    this.batches = []
    this.lastActive = false
    this.stats = { total: 0, byArchetype: [0, 0, 0, 0], solid: 0, drawCalls: 0, triangles: 0 }
  }

  dispose(): void {
    this.clear()
    if (this.geometries) {
      for (let i = 0; i < this.geometries.length; i++) this.geometries[i].dispose()
      this.geometries = null
    }
    if (this.matBundle) {
      this.matBundle.material.dispose()
      this.matBundle = null
    }
    this.group.parent?.remove(this.group)
  }
}
