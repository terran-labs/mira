/**
 * Alpine Yosemite granite outcropping recipe (`SIERRA_OUTCROP_RECIPE`) and `SierraOutcroppings`
 * adapter over Mira's biome-agnostic spherical `TerrainOutcroppings` engine (#762).
 *
 * Builds four sculpted, smoothly welded granite archetypes (zero flat-faceted low-poly
 * triangles, docs/ART-STYLE.md) sharing ONE world-space triplanar TSL material (live-wired
 * into the shared 1-binding 8-layer Alpine KTX2 PBR array with procedural fallback):
 *
 *   0 — Broad buttress rib / cliff promontory (steep valley & far-side massif walls)
 *   1 — Blocky Yosemite monolith / stepped tabular crag (flanks & upper shoulders)
 *   2 — Hillside granite outcrop shelf / hogback (drivable forested slopes & meadows)
 *   3 — Low angular cliff shoulder / talus bastion (wall-to-treeline transition)
 *
 * Full-planet 2,048 x 2,048 m coverage:
 *   - Strictly gated to Alpine revision >= 1 (`isGlacialLandform`); revision 0 returns `[]`.
 *   - Band A preserves opening-view cliff framing across the lake; Band B frames near-valley
 *     hillsides; Band C stratifies across the ENTIRE `[-size/2, size/2)` wrapping planet
 *     (12 x 12 shuffled cells) so all 4 quadrants, the backdrop range, cross range, far-side
 *     massifs and antipode (~1,024–1,448 m from the lake) carry grounded monumental granite
 *     outcroppings (~140–180 total, spherically horizon-culled by `TerrainOutcroppings`).
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, attribute, cameraPosition, cameraViewMatrix, color, float, max, mix, normalView, normalWorld,
  positionView, positionWorld, smoothstep as nodeSmoothstep, uniform, vec3, vec4,
} from 'three/tsl'
import type RAPIER from '@dimforge/rapier3d-compat'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { applyCurve } from '../curve'
import { nearCavern } from './caves/cavernLayout'
import { ZONE_BANDS, zoneTop } from './elevationZones'
import { TREE_STRIDE } from './forest'
import type { TerrainData } from './generate'
import { hash2, lerp, perlin, smoothstep, subSeed } from './noise'
import {
  ensureTerrainPbrPackLoaded, onPbrRocksReady, onTerrainPbrStateChange,
  pbrOutcropSurface, pbrPackVersion, pbrRocksActive,
} from './pbrTerrainPacks'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { isGlacialLandform } from './sierraBasin'
import { sierraBasinFrame } from './sierraBasinFrame'
import { homeIn, SIERRA_DEER_FAMILY } from './sierraFauna/species'
import { SIERRA_SMALL_GROUPS } from './sierraFauna/speciesSmall'
import { sierraWildlifeClear } from './sierraForest'
import {
  OUTCROP_ARCHETYPES, TerrainOutcroppings,
  type OutcropArchetype, type OutcropMaterialBundle as CoreOutcropMaterialBundle,
  type OutcropRecipe, type OutcropStats, type TerrainOutcropping,
} from './TerrainOutcroppings'
import { useAdaptiveRoughEnvironment } from './vegBlend'

export { OUTCROP_ARCHETYPES, type OutcropArchetype, type OutcropStats }
export type SierraOutcropping = TerrainOutcropping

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
 * angular stepped granite crowns and a deep flared buried skirt (`y = -0.75`).
 * Per-vertex `aOutcropAo` encodes base contact AO multiplied by vertical dihedral crevice darkening.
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
    const h01 = Math.max(0, Math.min(1, (v - OUTCROP_SKIRT_LOCAL_Y) / (1 - OUTCROP_SKIRT_LOCAL_Y)))
    const above = Math.max(0, v)

    // Broad spreading bedrock apron at ground level (v=0) tapering asymmetrically upward into
    // stepped, glacially plucked granite crags (never vertical-sided marshmallows or flat cubes).
    let radialProfile: number
    let ledgeCrevice = 0
    if (archetype === 0) {
      const baseSpread = 1 + 0.48 * (1 - smoothstep(-0.75, 0.32, v))
      const step1 = 0.16 * smoothstep(0.44, 0.56, above)
      const upperTaper = 1 - 0.44 * smoothstep(0.54, 1.0, above)
      radialProfile = baseSpread * (0.96 - step1) * upperTaper
      ledgeCrevice = smoothstep(0.40, 0.48, above) * (1 - smoothstep(0.48, 0.58, above)) * 0.30
    } else if (archetype === 1) {
      const baseSpread = 1 + 0.42 * (1 - smoothstep(-0.75, 0.28, v))
      const midStep = 0.20 * smoothstep(0.42, 0.52, above)
      const upperTaper = 1 - 0.36 * smoothstep(0.58, 1.0, above)
      radialProfile = baseSpread * (0.98 - midStep) * upperTaper
      ledgeCrevice = smoothstep(0.38, 0.45, above) * (1 - smoothstep(0.45, 0.55, above)) * 0.30
    } else if (archetype === 2) {
      const baseSpread = 1 + 0.54 * (1 - smoothstep(-0.75, 0.36, v))
      const midStep = 0.14 * smoothstep(0.38, 0.50, above)
      const topTaper = 1 - 0.50 * smoothstep(0.48, 1.0, above)
      radialProfile = baseSpread * (0.96 - midStep) * topTaper
      ledgeCrevice = smoothstep(0.34, 0.42, above) * (1 - smoothstep(0.42, 0.52, above)) * 0.24
    } else {
      const baseSpread = 1 + 0.52 * (1 - smoothstep(-0.75, 0.34, v))
      const plinthStep = 0.24 * smoothstep(0.34, 0.46, above)
      const upperTaper = 1 - 0.42 * smoothstep(0.52, 1.0, above)
      radialProfile = baseSpread * (0.98 - plinthStep) * upperTaper
      ledgeCrevice = smoothstep(0.30, 0.38, above) * (1 - smoothstep(0.38, 0.48, above)) * 0.28
    }

    const capPinch = r === rings - 1 ? (archetype === 0 ? 0.38 : archetype === 1 ? 0.50 : archetype === 2 ? 0.40 : 0.42) : 1.0

    for (let s = 0; s < segs; s++) {
      const a = (s / segs) * TAU
      const ca = Math.cos(a)
      const sa = Math.sin(a)

      const boxiness = archetype === 1 ? 0.32 : archetype === 0 ? 0.26 : archetype === 3 ? 0.30 : 0.24
      const linf = Math.max(Math.abs(ca), Math.abs(sa), 0.52)
      const blockR = 1 + boxiness * (1 / linf - 1)

      const ribFreq = archetype === 0 ? 3 : archetype === 1 ? 4 : 3
      const twist = v * (archetype === 0 ? 0.18 : 0.12)
      const ribWave = Math.sin(a * ribFreq + twist + archetype * 1.1)
      const ribSub = Math.cos(a * (ribFreq + 2) - twist * 1.2 + archetype * 2.3)
      const ribPeak = 0.15 * (1 - Math.abs(ribWave)) - 0.06
      const cleft = Math.max(0, -ribWave - 0.30) * 0.28 + Math.max(0, -ribSub - 0.40) * 0.16

      const warp = 0.12 * perlin(ca * 1.45 + v * 0.75 + 3.2, sa * 1.45 - v * 0.55 + 1.9, seed)
        + 0.05 * perlin(ca * 3.1 - v * 1.2, sa * 3.1 + v * 1.4, seed + 17)

      const rad = Math.max(0.16, radialProfile * capPinch * blockR * (1 + ribPeak - cleft + warp))

      let px = ca * rad
      let pz = sa * rad
      let py = v

      const upper = smoothstep(0.18, 1.0, above)
      if (archetype === 0) {
        pz += 0.14 * smoothstep(0.10, 0.75, above)
        const asymmetricRidge = 0.14 * Math.max(0, sa) - 0.24 * Math.max(0, -sa) + 0.12 * Math.sin(a * 2 + 0.6)
        py += asymmetricRidge * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.76, 0.34, 0.55, 0.78, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.74, 0.36, 0.56, 0.76, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.08, 0.76, -0.64, 0.72, 0.20)
      } else if (archetype === 1) {
        const stepShoulder = (ca > -0.1 ? 0.06 : -0.18 * smoothstep(-0.1, -0.65, ca)) - 0.18 * Math.max(0, -sa)
        py += stepShoulder * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.78, 0.30, 0.54, 0.82, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.76, 0.34, -0.55, 0.80, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.12, 0.28, 0.95, 0.78, 0.18)
      } else if (archetype === 2) {
        pz += 0.12 * smoothstep(0.08, 0.70, above)
        const hogback = 0.18 * ca + 0.14 * sa - 0.26 * Math.max(0, -ca) - 0.20 * Math.max(0, -sa)
        py += hogback * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.24, 0.82, -0.52, 0.66, 0.18)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.64, 0.58, 0.50, 0.72, 0.20)
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.62, 0.42, 0.66, 0.80, 0.18)
      } else {
        const splitCleft = Math.exp(-(((ca + 0.22 * sa) / 0.26) ** 2)) * smoothstep(0.32, 1.0, above)
        const slopeBack = 0.12 * sa - 0.28 * Math.max(0, -sa) + 0.10 * ca
        py += (slopeBack - 0.20 * splitCleft) * upper
        ;[px, py, pz] = easePlaneCut(px, py, pz, 0.68, 0.50, 0.53, 0.78, 0.20)
        ;[px, py, pz] = easePlaneCut(px, py, pz, -0.68, 0.48, -0.55, 0.76, 0.20)
      }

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

      const baseAo = smoothstep(-0.22, 0.30, v)
      const creviceAo = 1 - Math.min(0.42, cleft * 1.45 + ledgeCrevice)
      ao[idx] = Math.max(0, Math.min(1, baseAo * creviceAo * (0.85 + 0.15 * h01)))
    }
  }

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
  geo.setAttribute('aOutcropAo', new THREE.BufferAttribute(ao, 1))
  geo.setIndex(indices)
  geo.computeVertexNormals()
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
 * Single shared world-space triplanar Sierra granite material for all 4 monumental outcropping
 * archetypes. Uses the shared 1-binding 8-layer Alpine KTX2 PBR array (Layers 0/1/4/5) with
 * live procedural fallback when `terrain.pbrRocks=0`, and `#771 AirVolume` (`leanFog = 'fx'`)
 * on mobile so Medium -> High veil stays fast.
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

  const macro = fastNoise3(p.mul(0.032)).mul(0.5).add(0.5).toVar()
  const mid = fastNoise3(p.mul(0.145)).mul(0.5).add(0.5).toVar()
  const streakField = fastNoise3(p.mul(vec3(0.088, 0.013, 0.088)).add(macro.mul(1.4))).mul(0.5).add(0.5)
  const steep = float(1).sub(nodeSmoothstep(0.45, 0.82, ny))
  const drainage = nodeSmoothstep(0.56, 0.88, streakField).mul(steep)

  const strata = fastNoise3(p.mul(vec3(0.038, 0.16, 0.038)).add(mid.mul(0.65))).mul(0.5).add(0.5)
  const fissure = nodeSmoothstep(0.68, 0.90, fastNoise3(p.mul(vec3(0.28, 0.58, 0.28))).mul(0.5).add(0.5))

  const grain = Fn(() => {
    const g = float(0.5).toVar()
    If(distance.lessThan(115), () => {
      g.assign(fastNoise3(p.mul(3.4)).mul(0.5).add(0.5))
    })
    return g
  })().toVar()
  const feldsparGlint = nodeSmoothstep(0.62, 0.84, grain).mul(near)

  const paleGranite = mix(color(0x9b9b98), color(0xb0a99d), macro)
  const midGranite = mix(color(0x696b6e), color(0x7c7870), mid)
  const rockTone = mix(midGranite, paleGranite, strata.mul(0.55).add(mid.mul(0.45)))
  const weathered = rockTone
    .mul(float(1).add(nodeSmoothstep(0.25, 0.85, ny).mul(0.13)))
    .mul(float(1).sub(drainage.mul(0.36)))
    .mul(float(1).sub(fissure.mul(0.38)))
  const speckled = mix(weathered, color(0xd8d3c9), feldsparGlint.mul(0.08))

  const belowSnow = float(1).sub(nodeSmoothstep(snowLine.sub(50), snowLine.add(25), p.y))
  const lichen = nodeSmoothstep(0.58, 0.80, mid.add(strata.sub(0.5).mul(0.25)))
    .mul(nodeSmoothstep(0.22, 0.72, ny))
    .mul(belowSnow)
    .mul(0.14)
  const dryRock = mix(speckled, color(0x686e56), lichen)

  const seam = nodeSmoothstep(0.0, 1.0, outcropAo.add(mid.sub(0.5).mul(0.12)))
  const underShade = float(0.66).add(float(0.34).mul(nodeSmoothstep(-0.35, 0.45, ny)))
  const aoFactor = float(0.34).add(seam.mul(underShade).mul(0.66))
  const footSoil = float(1).sub(nodeSmoothstep(0.02, 0.24, outcropAo)).mul(belowSnow).mul(0.38)
  const grounded = mix(dryRock, color(0x3a382d), footSoil).mul(aoFactor)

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
 * Deterministic full-planet (2,048 x 2,048 m wrapping sphere) placement of monumental 3D granite
 * outcroppings for Alpine revision 1. Strictly returns `[]` for revision 0 and non-Alpine worlds.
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

    // Keep outcroppings cleanly spaced so silhouettes read boldly without overlapping meshes.
    for (let i = 0; i < out.length; i++) {
      const o = out[i]
      const minGap = (o.radius + radius) * 1.02 + (archetype <= 1 && o.archetype <= 1 ? 16 : 10)
      if (Math.hypot(wrapDelta(x, o.x, size), wrapDelta(z, o.z, size)) < minGap) return null
    }

    const centerY = sampler.heightAndNormalAt(x, z, normal)
    if (!Number.isFinite(centerY) || centerY < minY || centerY > maxY) return null
    if (normal.y < minNy || normal.y > maxNy) return null

    // Full 8-point perimeter check at the TRUE outer flared skirt rim (1.26 * max(sx,sz)):
    // guarantees dry land (zero water overlap) & zero exposed bottom edge even on steep flanks.
    let footMinY = centerY
    let footMaxY = centerY
    const footR = Math.max(sx, sz) * 1.26
    for (let k = 0; k < COMPASS.length; k++) {
      const [dx, dz] = COMPASS[k]
      const h = sampler.heightAt(x + dx * footR, z + dz * footR)
      if (!Number.isFinite(h) || h < 2.2) return null
      if (h < footMinY) footMinY = h
      if (h > footMaxY) footMaxY = h
    }

    // Reject sheer near-vertical walls where the downhill skirt could expose from below.
    const slopeSpan = footMaxY - footMinY
    if (slopeSpan > sy * 0.95) return null

    // Deeply grounded skirt: skirtBottomY = y - 0.75 * sy <= footMinY - 0.27 * sy (strictly underground everywhere!).
    const y = Math.min(centerY, footMinY + sy * 0.48)
    const skirtBottomY = y + OUTCROP_SKIRT_LOCAL_Y * sy
    if (skirtBottomY > footMinY - 2.0) return null

    const exposedAboveCenter = (y + sy * 0.88) - centerY
    const exposedAboveUphill = (y + sy * 0.88) - footMaxY
    if (exposedAboveCenter < sy * 0.36 || exposedAboveUphill < -sy * 0.20) return null

    // Keep conifer trunks clear of lower/mid-slope outcrop cores while letting trees hug the outer skirt.
    if (checkTrees && centerY < treeLineCeiling + 15 && !treeClear(x, z, radius * 0.62)) return null

    const pitch = Math.max(-0.14, Math.min(0.14, normal.z * 0.16))
    const roll = Math.max(-0.14, Math.min(0.14, -normal.x * 0.16))
    const solid = (archetype === 2 || archetype === 3) && centerY < 145 && normal.y >= 0.56
    const topY = y + sy * 1.06

    const item: SierraOutcropping = {
      x, y, z, sx, sy, sz, yaw, pitch, roll, radius, archetype, solid,
      footMinY, footMaxY, skirtBottomY, topY,
    }
    out.push(item)
    return item
  }

  // --- Band A: Opening-view Yosemite cliff framing spurs & monoliths (up to 14 targets across the lake) ---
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
    const startD = 240 + unit(bits, 6) * 70
    for (let dist = startD; dist <= 860; dist += 24) {
      const px = viewEye.x + rx * dist
      const pz = viewEye.z + rz * dist
      const h = sampler.heightAndNormalAt(px, pz, normal)
      if (h < 34 || h > top * 0.68 || normal.y < 0.48 || normal.y > 0.86) continue
      const sy = arch === 0 ? lerp(28, 48, unit(bits, 10)) : lerp(22, 38, unit(bits, 10))
      const sx = arch === 0 ? lerp(16, 25, unit(bits, 16)) : lerp(16, 24, unit(bits, 16))
      const sz = arch === 0 ? lerp(14, 22, unit(bits, 20)) : lerp(14, 22, unit(bits, 20))
      const yaw = Math.atan2(-rx, -rz) + (unit(bits, 22) - 0.5) * 0.55
      if (tryPlace(px, pz, arch, sx, sy, sz, yaw, 32, top * 0.72, 0.48, 0.86, false)) break
    }
  }

  // --- Band B: Near-valley framing hillside shelves & treeline bastions around the opening lake ---
  const nearTarget = Math.min(OUTCROP_MAX_INSTANCES, out.length + 14)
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
      if (tryPlace(baseX + Math.cos(aOff) * rOff, baseZ + Math.sin(aOff) * rOff, 2, sx, sy, sz, yaw, 6.0, 82, 0.54, 0.94, true)) break
    }
  }

  // --- Band C: Full-planet 2,048 x 2,048 m stratified spherical coverage ---
  // Covers ALL 4 quadrants, the closed backdrop chain, cross range, far-side massifs, ridgelines,
  // forested flanks, and the exact antipode (~1,024–1,448 m from lake.centre).
  const gridN = 14
  const cellSpan = size / gridN
  const cells: { gx: number; gz: number; key: number }[] = []
  for (let gz = 0; gz < gridN; gz++) {
    for (let gx = 0; gx < gridN; gx++) {
      cells.push({ gx, gz, key: hash2(gx + 17, gz + 53, seed + 911) })
    }
  }
  cells.sort((a, b) => a.key - b.key)

  // Three passes over the stratified planet grid so every quadrant & antipode hits ~140-175
  // strictly on grounded shoulders/slopes (normal.y >= 0.48, zero floating skirts).
  for (let pass = 0; pass < 3 && out.length < OUTCROP_MAX_INSTANCES; pass++) {
    const passLimit = pass === 0 ? Math.min(OUTCROP_MAX_INSTANCES, 130) : OUTCROP_MAX_INSTANCES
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

        // Face the steep fractured nose broadly downhill along the slope normal so the sloped back
        // merges naturally into any mountain wall or hillside anywhere on the 2,048 m sphere.
        const slopeLen = Math.hypot(normal.x, normal.z)
        const downhillYaw = slopeLen > 0.06
          ? Math.atan2(normal.x, normal.z)
          : unit(bits, 20) * TAU
        const yaw = downhillYaw + (unit(bits, 22) - 0.5) * 0.9

        const roll = unit(bits, 4)
        let placed: SierraOutcropping | null = null
        if (h >= 38 && normal.y >= 0.48 && normal.y <= 0.88) {
          // High cliff shoulders, far-side massifs & backdrop ranges: buttress spurs & monolith crags.
          const arch: OutcropArchetype = roll < 0.52 ? 0 : 1
          const sy = arch === 0 ? lerp(26, 46, unit(bits, 8)) : lerp(20, 36, unit(bits, 8))
          const sx = arch === 0 ? lerp(15, 24, unit(bits, 14)) : lerp(15, 23, unit(bits, 14))
          const sz = sx * lerp(0.76, 1.08, unit(bits, 18))
          placed = tryPlace(px, pz, arch, sx, sy, sz, yaw, 34, top * 0.74, 0.48, 0.88, false)
        } else if (h >= 16 && h <= 135 && normal.y >= 0.50 && normal.y <= 0.92 && roll < 0.55) {
          // Mid-elevation treeline shoulders: broad angular talus bastions (solid when drivable).
          const sx = lerp(13.5, 22.5, unit(bits, 8))
          const sy = lerp(13.5, 23.0, unit(bits, 14))
          const sz = sx * lerp(0.62, 0.90, unit(bits, 18))
          placed = tryPlace(px, pz, 3, sx, sy, sz, yaw, 15, 135, 0.50, 0.92, true)
        } else if (h >= 6.0 && h <= 88 && normal.y >= 0.56 && normal.y <= 0.96) {
          // Lower-to-mid forested hillsides & valley slopes: drivable hogback granite shelves.
          const sx = lerp(10.0, 17.5, unit(bits, 8))
          const sy = lerp(7.5, 13.0, unit(bits, 14))
          const sz = sx * lerp(0.58, 0.85, unit(bits, 18))
          placed = tryPlace(px, pz, 2, sx, sy, sz, yaw, 6.0, 88, 0.56, 0.96, true)
        }
        if (placed) break
      }
    }
  }

  return out
}

/** Alpine revision >= 1 Yosemite granite recipe for `TerrainOutcroppings`. */
export const SIERRA_OUTCROP_RECIPE: OutcropRecipe = {
  id: 'alpine-sierra-granite',
  groupName: 'sierra-granite-outcroppings',
  meshPrefix: 'sierra-outcrop',
  matches: (data: TerrainData) => isGlacialLandform(data),
  plant: plantSierraOutcroppings,
  buildGeometry: buildOutcropGeometry,
  createMaterial: createOutcropMaterial,
}

/** Registered biome outcropping recipes; future biomes append here without changing core engine code. */
export const DEFAULT_OUTCROP_RECIPES: readonly OutcropRecipe[] = [SIERRA_OUTCROP_RECIPE]

/**
 * Thin Alpine/default adapter over `TerrainOutcroppings` so existing imports and tests keep working
 * while running on the biome-agnostic spherical engine.
 */
export class SierraOutcroppings extends TerrainOutcroppings {
  constructor(
    scene: THREE.Scene,
    world: RAPIER.World,
    sampler: HeightSampler,
    camera: THREE.Camera,
    streamColliders = false,
    recipes: readonly OutcropRecipe[] = DEFAULT_OUTCROP_RECIPES,
  ) {
    super(scene, world, sampler, camera, recipes, streamColliders)
  }
}
