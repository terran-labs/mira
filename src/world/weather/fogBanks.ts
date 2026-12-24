/**
 * The fog banks at run time: the world's fog map (fogMap.ts) as a texture the scene fog reads,
 * rebuilt when the terrain regenerates, and the per-frame numbers that depend only on the hour
 * and the camera. Environment owns one and feeds `input` to heightFog (fog.ts).
 */
import * as THREE from 'three/webgpu'
import { renderGroup, texture, uniform } from 'three/tsl'
import { params } from '../../../shared/params'
import { deferTextureDispose } from '../../core/textureLifecycle'
import type { Terrain } from '../Terrain'
import type { TerrainData } from '../terrain/generate'
import { ALPINE_VALLEY_START, alpineAscentActive } from '../terrain/alpineValley'
import { seaLevel } from '../seaLevel'
import type { FogBanksInput } from './fog'
import { FOG_BANK_DENSITY, FOG_BANK_GLOW, FOG_MAP_CELLS, type FogMap, buildFogMap, createFogMapTexture, fogAllDay, fogBankDetail, fogBankHeight, fogBanks, fogCoast, fogHourWeights, fogValley, sampleFogMap, writeFogMap } from './fogMap'
import { atmosphereValue } from './params'
import { postCloudFogBridge } from '../../fx/post/params'
import { BRIDGE_DENSITY, bridgeHourShare, bridgeReach } from './fogBridge'

type N = any // TSL node

export interface FogBanksOptions {
  /** Defer initial CPU fog-map construction into `warmCpuDuringBatch()` (#151). Default `false` (synchronous). */
  deferInitialBuild?: boolean
}

export interface FogBanks {
  input: FogBanksInput
  /** The current map, for tests and tools (null before the first build completes). */
  readonly map: FogMap | null
  /** True while the initial fog map is deferred awaiting `warmCpuDuringBatch()` or `ensureBuilt()`. */
  readonly pending: boolean
  /** Synchronously build the initial fog map if still deferred; no-op once built. */
  ensureBuilt(): void
  /** Build a deferred initial fog map asynchronously during covered pipeline compilation (#151). */
  warmCpuDuringBatch(yieldFrame?: (label: string) => Promise<void>): Promise<void>
  /**
   * Per frame: the hour shown (Environment's eased hour), the camera's position, the sun's height (sine of
   * its elevation), the cloud deck's base in metres over the sea (for the mist that rises toward it)
   * and how much thicker than the hour's own the banks are (#808: 0 leaves them).
   */
  update(hour: number, camera: THREE.Vector3, sunY?: number, cloudBase?: number, thicken?: number): void
  /** Upload the map again after its rising mist channel was written (fogBridge.ts). */
  refreshMap(): void
  dispose(): void
}

let active: FogBanks | null = null
/** The fog banks of the current Environment, for anything that lights the haze (headlight cones), or null before one exists. */
export function activeFogBanks(): FogBanks | null { return active }

export function createFogBanks(terrain: Terrain, options?: FogBanksOptions): FogBanks {
  // One texture for the life of the Environment; each world's map is written into it.
  const tex = createFogMapTexture()
  const mapNode = texture(tex) as N
  // In the shared render group, not the default per-object one: the banks are part of the
  // height fog in nearly every material, and `atCamera` moving each frame dirtied every mesh's
  // own uniform buffer in every pass. update() writes them once a frame, before any pass draws.
  const shared = (node: N): N => node.setGroup(renderGroup)
  const weights = shared(uniform(new THREE.Vector2(0, 0)))
  const invSize = shared(uniform(1 / 2048))
  const height = shared(uniform(25))
  const invHeight = shared(uniform(1 / 25))
  const detail = shared(uniform(2))
  const atCamera = shared(uniform(new THREE.Vector3(0, 0, 0)))
  const glow = shared(uniform(1))
  // The rising mist (fogBridge.ts): its weight (0 with post.cloudFogBridge off), 1 / its reach, and the map's value at the camera.
  const bridge = shared(uniform(0))
  const invBridgeReach = shared(uniform(1 / 100))
  const bridgeAtCamera = shared(uniform(0))
  let lastBridge = NaN, lastReach = NaN
  const weightsVec = weights.value as THREE.Vector2
  const atCameraVec = atCamera.value as THREE.Vector3
  let map: FogMap | null = null
  let pending = Boolean(options?.deferInitialBuild)
  let disposed = false
  let revision = 0
  let lastCamX = NaN
  let lastCamZ = NaN
  let lastHadSample = false
  let lastHour = NaN
  let lastSunY = NaN
  let lastAir = NaN
  let lastBanks = NaN
  let lastAllDay = NaN
  let lastCoast = NaN
  let lastValley = NaN
  let lastHVal = NaN
  let lastDetail = NaN
  let lastThicken = NaN
  let lastWCoast = NaN
  let lastWValley = NaN
  let lastWeightSum = 0
  let lastBridgeOn = NaN
  const sample = { coast: 0, valley: 0, top: 0, bridge: 0 }
  const hourWeights = { coast: 0, valley: 0 }

  const build = () => {
    pending = false
    revision++
    lastCamX = NaN; lastCamZ = NaN; lastHadSample = false; lastHour = NaN
    const ground = {
      size: terrain.size,
      freshwaterBasin: terrain.isFreshwaterSea?.() ?? false,
      heightAt: (x: number, z: number) => terrain.heightAt(x, z),
      liquidAt: (x: number, z: number) => terrain.liquidKindAt?.(x, z) ?? null,
    }
    if (!(ground.size > 0)) return
    // The spawn pads: the first eight players each get their own (terrain/spawn.ts).
    const pads: { x: number; z: number }[] = []
    for (let i = 0; i < 8; i++) { const p = terrain.spawnPoint?.(i)?.position; if (p) pads.push({ x: p.x, z: p.z }) }
    // ProceduralTerrain exposes the generated route. Placeholder terrains have no plan.
    const data = (terrain as Terrain & { data?: TerrainData }).data
    const sea = seaLevel()
    const lake = data && alpineAscentActive(data) ? data.alpineAscent?.lake : undefined
    const mistLake = lake && lake.surface > sea + 0.02 ? lake : undefined
    const arrival = mistLake ? terrain.materializationPoint?.().position ?? ALPINE_VALLEY_START : undefined
    const ascent = mistLake && arrival ? { lake: mistLake, arrivals: [arrival, ALPINE_VALLEY_START] } : undefined
    map = buildFogMap(ground, sea, Number(params.get('world.seed')?.value ?? 0), FOG_MAP_CELLS, pads, ascent)
    writeFogMap(tex, map)
    invSize.value = 1 / map.size
  }
  const ensureBuilt = () => {
    if (!pending || disposed) return
    build()
  }
  if (!pending) build()
  const stopCoastChange = params.onChange(id => { if (id === 'weather.fogLavaCoast') build() })
  const unsubscribe = terrain.onRegenerate?.(build) ?? (() => {})

  const banks: FogBanks = {
    input: { map: mapNode, weights, invSize, height, invHeight, detail, atCamera, glow, bridge, invBridgeReach, bridgeAtCamera },
    refreshMap() { if (map && !disposed) { writeFogMap(tex, map); lastHadSample = false } },
    get map() { return map },
    get pending() { return pending },
    ensureBuilt,
    async warmCpuDuringBatch(yieldFrame) {
      if (!pending || disposed) return
      const rev = revision
      if (yieldFrame) await yieldFrame('Building fog map')
      if (disposed || !pending || rev !== revision) return
      build()
    },
    update(hour, camera, sunY = 1, cloudBase = 300, thicken = 0) {
      if (disposed) return
      if (pending) ensureBuilt()
      const safeHour = Number.isFinite(hour) ? hour : 12
      const safeSunY = Number.isFinite(sunY) ? sunY : 1
      const safeCloudBase = Number.isFinite(cloudBase) ? cloudBase : 300
      const thicker = thicken > 0 && Number.isFinite(thicken) ? thicken : 0
      const rawAir = atmosphereValue()
      const air = Number.isFinite(rawAir) ? (rawAir < 0 ? 0 : rawAir > 2.5 ? 2.5 : rawAir) : 0
      const banksVal = fogBanks.value
      const allDayVal = fogAllDay.value
      const coastVal = fogCoast.value
      const valleyVal = fogValley.value
      const hVal = fogBankHeight.value
      const detailVal = map ? fogBankDetail.value : 0
      if (safeSunY !== lastSunY) {
        lastSunY = safeSunY
        // Lit by day: brighter than the haze while the sun is up, as the haze itself at night.
        const rawDay = (safeSunY + 0.05) * 5
        const day = rawDay < 0 ? 0 : rawDay > 1 ? 1 : rawDay
        glow.value = 1 + FOG_BANK_GLOW * day * day * (3 - 2 * day)
      }
      if (hVal !== lastHVal) {
        lastHVal = hVal
        height.value = hVal
        invHeight.value = 1 / (hVal > 1e-4 ? hVal : 1e-4)
      }
      if (detailVal !== lastDetail) {
        lastDetail = detailVal
        detail.value = detailVal
      }
      if (
        safeHour !== lastHour || air !== lastAir || banksVal !== lastBanks || postCloudFogBridge.value !== lastBridgeOn ||
        allDayVal !== lastAllDay || coastVal !== lastCoast || valleyVal !== lastValley || thicker !== lastThicken
      ) {
        lastHour = safeHour; lastAir = air; lastBanks = banksVal
        lastAllDay = allDayVal; lastCoast = coastVal; lastValley = valleyVal; lastThicken = thicker
        const strength = banksVal * air * FOG_BANK_DENSITY * (1 + thicker)
        let wCoast = 0
        let wValley = 0
        if (strength > 0) {
          const w = fogHourWeights(safeHour, allDayVal, hourWeights)
          wCoast = strength * coastVal * w.coast
          wValley = strength * valleyVal * w.valley
        }
        // The mist rising toward the cloud keeps a share of itself through the day: cloud holds it.
        const wBridge = strength > 0 && postCloudFogBridge.value > 0 ? strength * valleyVal * BRIDGE_DENSITY * bridgeHourShare(hourWeights.valley) : 0
        if (wBridge !== lastBridge) { lastBridge = wBridge; bridge.value = wBridge }
        lastBridgeOn = postCloudFogBridge.value
        if (wCoast !== lastWCoast || wValley !== lastWValley) {
          lastWCoast = wCoast
          lastWValley = wValley
          weightsVec.set(wCoast, wValley)
        }
        lastWeightSum = wCoast + wValley + wBridge
      }
      const reach = bridgeReach(safeCloudBase, hVal)
      if (reach !== lastReach) { lastReach = reach; invBridgeReach.value = 1 / reach }
      if (map && lastWeightSum > 0.0001 && Number.isFinite(camera.x) && Number.isFinite(camera.z)) {
        if (!lastHadSample || camera.x !== lastCamX || camera.z !== lastCamZ) {
          lastCamX = camera.x; lastCamZ = camera.z; lastHadSample = true
          sampleFogMap(map, camera.x, camera.z, sample)
          // The map at the camera's ground position; the shader weights and profiles it.
          atCameraVec.set(sample.coast, sample.valley, sample.top)
          bridgeAtCamera.value = sample.bridge
        }
      } else if (lastHadSample) {
        lastHadSample = false
        atCameraVec.set(0, 0, 0)
        bridgeAtCamera.value = 0
      }
    },
    dispose() { disposed = true; pending = false; revision++; stopCoastChange(); unsubscribe(); deferTextureDispose(tex); if (active === banks) active = null },
  }
  active = banks
  return banks
}
