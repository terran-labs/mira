/**
 * Core biome-agnostic Hero Cliff Kit registry, lazy asset loader, and shared 1-pipeline TSL
 * shader (#762).
 *
 * Powers monumental 120 to 250 m sheer cliff massifs across any biome that registers a kit
 * ('alpine' first; future volcanic basalt walls, badlands mesas, and glacial walls plug into the
 * exact same registry and shader path with zero engine changes).
 *
 * Strict runtime & budget invariants:
 *   - Strictly lazy: makes ZERO GLB, KTX2, or Basis transcoder requests in the lobby or on
 *     biomes without a hero cliff kit.
 *   - 1 single `texture_2d_array` binding for baked 1K macro tangent-space normal (RG) + cavity
 *     AO (B) across both Face (layer 0) and Wing (layer 1), layered with Mira's existing 1-binding
 *     8-layer biome KTX2 micro-detail PBR (`pbrOutcropSurface`).
 *   - 1 single `MeshStandardNodeMaterial` / WebGPU pipeline shared by Face and Wing batches via
 *     `userData.cliffMapLayer` (`0` or `1`), with `#771 AirVolume` `leanFog = 'fx'` on mobile,
 *     curved-planet support (`applyCurve`), and live procedural fallback when `terrain.pbrRocks=0`.
 */
import * as THREE from 'three/webgpu'
import {
  cameraPosition, cameraViewMatrix, color, float, max, mix, normalMap, normalView, normalWorld,
  positionWorld, smoothstep as nodeSmoothstep, texture, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { resolvedQualityProfile } from '../../core/quality'
import { fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { ZONE_BANDS, zoneTop } from './elevationZones'
import type { TerrainData } from './generate'
import {
  ensureTerrainPbrPackLoaded, onPbrRocksReady, onTerrainPbrStateChange,
  pbrOutcropSurface, pbrPackVersion, pbrRocksActive, type TerrainPbrPackId,
} from './pbrTerrainPacks'
import { useAdaptiveRoughEnvironment } from './vegBlend'
import { rockSnowColour, rockSnowCover } from './alpineRockSnow'

/** Registered biome Hero Cliff Kit identifiers; append future biomes here. */
export type HeroCliffKitId = 'alpine'

/** Local Y bottom of normalized Hero Cliff Kit meshes (`[-0.75, +1.00]`). */
export const HERO_CLIFF_SKIRT_LOCAL_Y = -0.75

export interface HeroCliffKitSpec {
  readonly id: HeroCliffKitId
  /** Matching biome micro-detail PBR pack ID for close-up granite/rock micro-relief. */
  readonly pbrPackId: TerrainPbrPackId
}

export const HERO_CLIFF_KITS: Readonly<Record<HeroCliffKitId, HeroCliffKitSpec>> = {
  alpine: {
    id: 'alpine',
    pbrPackId: 'alpine',
  },
}

export interface LoadedHeroCliffKit {
  readonly id: HeroCliffKitId
  readonly tier: 'mobile' | 'desktop'
  readonly faceGeo: THREE.BufferGeometry
  readonly wingGeo: THREE.BufferGeometry
  readonly mapsTexture: THREE.CompressedArrayTexture
  readonly faceTris: number
  readonly wingTris: number
  readonly wireBytes: number
  readonly totalMs: number
}

export interface HeroCliffMaterialBundle {
  readonly material: THREE.MeshStandardNodeMaterial
  readonly snowLine: { value: number }
  readonly zoneTop: { value: number }
  syncTerrain(data: TerrainData): void
  dispose(): void
}

interface KitSlot {
  tier: 'mobile' | 'desktop' | null
  loaded: LoadedHeroCliffKit | null
  loading: Promise<LoadedHeroCliffKit | null> | null
  failed: boolean
  requests: number
}

const slots: Record<HeroCliffKitId, KitSlot> = {
  alpine: { tier: null, loaded: null, loading: null, failed: false, requests: 0 },
}

let activeRenderer: THREE.WebGPURenderer | null = null
const readyListeners = new Set<(kitId: HeroCliffKitId, kit: LoadedHeroCliffKit) => void>()

function publishDiagnostics(): void {
  if (typeof globalThis === 'undefined') return
  const out: Record<string, unknown> = {}
  for (const id of Object.keys(slots) as HeroCliffKitId[]) {
    const s = slots[id]
    out[id] = {
      ready: s.loaded !== null,
      loading: s.loading !== null,
      failed: s.failed,
      tier: s.loaded?.tier ?? s.tier,
      requests: s.requests,
      faceTris: s.loaded?.faceTris ?? 0,
      wingTris: s.loaded?.wingTris ?? 0,
      mapsBytes: s.loaded?.wireBytes ?? 0,
      totalMs: s.loaded?.totalMs ?? 0,
    }
  }
  ;(globalThis as Record<string, unknown>).__miraHeroCliffKitState = out
}

/** Register the active WebGPU renderer used to Basis-transcode hero cliff KTX2 arrays. */
export function registerHeroCliffRenderer(renderer: THREE.WebGPURenderer | null): void {
  activeRenderer = renderer
}

/** Subscribe to lazy hero cliff kit completion events. */
export function onHeroCliffKitReady(listener: (kitId: HeroCliffKitId, kit: LoadedHeroCliffKit) => void): () => void {
  readyListeners.add(listener)
  return () => readyListeners.delete(listener)
}

/** Current synchronously available loaded kit for the active quality tier, or null while pending. */
export function getLoadedHeroCliffKit(kitId: HeroCliffKitId): LoadedHeroCliffKit | null {
  const tier: 'mobile' | 'desktop' = resolvedQualityProfile() === 'mobile' ? 'mobile' : 'desktop'
  const slot = slots[kitId]
  return slot.loaded && slot.loaded.tier === tier ? slot.loaded : null
}

/** Diagnostic snapshot of lazy kit request counts and load state (used by tests & browser probes). */
export function heroCliffKitLoadCount(kitId: HeroCliffKitId): number {
  return slots[kitId].requests
}

/**
 * Begin lazy loading a biome Hero Cliff Kit if not already resident for the active quality tier.
 * Safe no-op in headless/unit-test environments without a live browser WebGPU renderer.
 */
export function ensureHeroCliffKitLoaded(kitId: HeroCliffKitId): Promise<LoadedHeroCliffKit | null> {
  const slot = slots[kitId]
  const tier: 'mobile' | 'desktop' = resolvedQualityProfile() === 'mobile' ? 'mobile' : 'desktop'
  if (slot.loaded && slot.loaded.tier === tier) return Promise.resolve(slot.loaded)
  if (slot.loading && slot.tier === tier) return slot.loading
  if (typeof window === 'undefined' || !activeRenderer) return Promise.resolve(null)

  const renderer = activeRenderer
  slot.tier = tier
  slot.failed = false
  slot.requests++
  publishDiagnostics()

  const job = import('./heroCliffKitLoad')
    .then(({ fetchAndDecodeHeroCliffKit }) => fetchAndDecodeHeroCliffKit(kitId, tier, renderer))
    .then((decoded) => {
      if (slot.tier !== tier) {
        decoded.faceGeo.dispose()
        decoded.wingGeo.dispose()
        deferTextureDispose(decoded.mapsTexture)
        return null
      }
      if (slot.loaded) {
        slot.loaded.faceGeo.dispose()
        slot.loaded.wingGeo.dispose()
        deferTextureDispose(slot.loaded.mapsTexture)
      }
      slot.loaded = decoded
      slot.loading = null
      publishDiagnostics()
      for (const cb of readyListeners) cb(kitId, decoded)
      return decoded
    })
    .catch((err) => {
      if (slot.tier === tier) {
        slot.loading = null
        slot.failed = true
        publishDiagnostics()
      }
      console.warn(`[heroCliffKit] Failed loading ${kitId} (${tier}); keeping procedural fallback:`, err)
      return null
    })

  slot.loading = job
  return job
}

/**
 * Create the single shared hybrid Hero Cliff TSL material for a loaded kit:
 * combines the kit's 1-binding 2-layer baked macro normal (RG) + cavity AO (B) KTX2 array
 * (selecting Face=0 vs Wing=1 per mesh via `userData.cliffMapLayer`) with Mira's shared
 * 1-binding 8-layer biome KTX2 micro-detail PBR (`pbrOutcropSurface`), rotated macro fracture
 * modulation, vertical mineral runoff streaks, warm sunlit cream vs cool blue-slate recesses,
 * lichen, snow shelves, `#771` AirVolume fog on mobile, and curved-planet displacement.
 */
export function createHeroCliffMaterial(
  kitId: HeroCliffKitId,
  mapsTexture: THREE.Texture,
): HeroCliffMaterialBundle {
  const spec = HERO_CLIFF_KITS[kitId]
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.89, side: THREE.DoubleSide })
  material.name = `Hero cliff massif (${kitId})`
  if (resolvedQualityProfile() === 'mobile') material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.89)

  const snowLine = uniform(210)
  const zoneTopU = uniform(550)
  const layerU = uniform(0, 'int').onObjectUpdate(({ object }) => Number(object?.userData.cliffMapLayer ?? 0))

  const p = positionWorld
  const nW = normalWorld
  const ny = nW.y
  const uv0 = uv()

  // Unpack RG tangent-space normal + B cavity AO from the single 2-layer KTX2 array texture.
  const packed = texture(mapsTexture, uv0).depth(layerU).toVar()
  const nxy = packed.rg.mul(2).sub(1)
  const nz = float(1).sub(nxy.x.mul(nxy.x)).sub(nxy.y.mul(nxy.y)).max(0.05).sqrt()
  const macroNormalView = normalMap(vec3(packed.r, packed.g, nz.mul(0.5).add(0.5)), vec2(1.15, 1.15))
  const bakedAo = packed.b.clamp(0.18, 1.0).toVar()

  // Non-repeating rotated macro variation & vertical mineral drainage streaks across 150-250 m walls.
  const rotX = p.x.mul(0.7986).sub(p.z.mul(0.6018))
  const rotZ = p.x.mul(0.6018).add(p.z.mul(0.7986))
  const macro = fastNoise3(vec3(rotX, p.y, rotZ).mul(0.026)).mul(0.5).add(0.5).toVar()
  const mid = fastNoise3(p.mul(0.135)).mul(0.5).add(0.5).toVar()
  const streakField = fastNoise3(vec3(rotX.mul(0.068), p.y.mul(0.0085), rotZ.mul(0.068)).add(macro.mul(1.3))).mul(0.5).add(0.5)
  const steep = float(1).sub(nodeSmoothstep(0.45, 0.78, ny))
  const drainage = nodeSmoothstep(0.52, 0.84, streakField).mul(steep)

  const belowSnow = float(1).sub(nodeSmoothstep(snowLine.sub(50), snowLine.add(25), p.y))
  const shelfUp = nodeSmoothstep(0.60, 0.84, ny)
  const lichen = nodeSmoothstep(0.42, 0.78, mid).mul(shelfUp).mul(belowSnow).mul(0.20)
  const warmCoolMix = nodeSmoothstep(0.32, 0.84, bakedAo)

  // #807: the same rock snow as the KTX2 path (alpineRockSnow.ts), once per fragment.
  const heroDist = cameraPosition.distance(p)
  const snowMask = rockSnowCover(p, nW, bakedAo, snowLine, zoneTopU, heroDist).toVar('heroSnowCover')
  const snowTone = rockSnowColour(p, bakedAo, heroDist).mul(float(0.94).add(macro.mul(0.06)))

  const procBase = mix(color(0x5b6472), color(0xbcb2a4), macro.mul(0.5).add(mid.mul(0.5)))
    .mul(mix(vec3(0.70, 0.77, 0.90), vec3(1.12, 1.08, 1.01), warmCoolMix))
    .mul(float(0.26).add(bakedAo.mul(0.74)))
    .mul(float(1).sub(drainage.mul(0.38)))
  const procColor = skipInNormalsPrePass(mix(mix(procBase, color(0x586644), lichen), snowTone, snowMask), vec3(0.5))
  const procRoughness = skipInNormalsPrePass(max(float(0.58), float(0.88).sub(snowMask.mul(0.14))), float(1))
  const procNormal = macroNormalView.add(normalView.mul(0.0001)).normalize()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pbrNodes: { colorNode: any; roughnessNode: any; normalNode: any } | null = null
  const applyMode = () => {
    if (pbrRocksActive(spec.pbrPackId)) {
      void ensureTerrainPbrPackLoaded(spec.pbrPackId)
      if (!pbrNodes) {
        const pbr = pbrOutcropSurface(p, normalWorld, bakedAo, snowLine, zoneTopU, spec.pbrPackId)
        const macroMod = float(0.88).add(macro.mul(0.24))
        const lit = pbr.colour
          .mul(macroMod)
          // #807: warm Sierra granite; the old (0.72, 0.79, 0.92) recess tint read teal.
          .mul(mix(vec3(0.84, 0.86, 0.9), vec3(1.12, 1.08, 1.0), warmCoolMix))
          .mul(float(1).sub(drainage.mul(0.36)))
        // Dark crustose lichen with sparse chartreuse, not a green wash on every ledge.
        const surface = mix(lit, mix(color(0x3a3d30), color(0x6f7440), mid), lichen.mul(0.6))

        const nNorm = normalWorld.normalize()
        const delta = pbr.normalDelta
        const tangent = delta.sub(nNorm.mul(nNorm.dot(delta)))
        const viewMicro = cameraViewMatrix.mul(vec4(tangent, 0)).xyz

        pbrNodes = {
          colorNode: skipInNormalsPrePass(surface, vec3(0.5)),
          roughnessNode: skipInNormalsPrePass(max(float(0.54), pbr.roughness.sub(drainage.mul(0.06))), float(1)),
          normalNode: macroNormalView.add(viewMicro.mul(0.52)).normalize(),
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
    pbrRocksActive(spec.pbrPackId)
      ? `hero-cliff-massif:${kitId}:pbr${pbrPackVersion(spec.pbrPackId)}`
      : `hero-cliff-massif:${kitId}`
  applyMode()

  const stopReady = onPbrRocksReady((packId) => {
    if (packId === spec.pbrPackId && pbrRocksActive(spec.pbrPackId)) material.needsUpdate = true
  })
  const stopState = onTerrainPbrStateChange(() => applyMode())
  material.addEventListener('dispose', () => { stopReady(); stopState() })
  applyCurve(material)

  return {
    material,
    snowLine,
    zoneTop: zoneTopU,
    syncTerrain(data: TerrainData) {
      const top = zoneTop(data)
      zoneTopU.value = top
      snowLine.value = top * ZONE_BANDS.snow
    },
    dispose() {
      material.dispose()
    },
  }
}

/** Test-only reset of kit slot state (never called at runtime). */
export function resetHeroCliffKitStateForTest(): void {
  for (const id of Object.keys(slots) as HeroCliffKitId[]) {
    const s = slots[id]
    if (s.loaded) {
      s.loaded.faceGeo.dispose()
      s.loaded.wingGeo.dispose()
      deferTextureDispose(s.loaded.mapsTexture)
    }
    s.tier = null
    s.loaded = null
    s.loading = null
    s.failed = false
    s.requests = 0
  }
  publishDiagnostics()
}
