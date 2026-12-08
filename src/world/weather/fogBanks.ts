/**
 * The fog banks at run time: the world's fog map (fogMap.ts) as a texture the scene fog reads,
 * rebuilt when the terrain regenerates, and the per-frame numbers that depend only on the hour
 * and the camera. Environment owns one and feeds `input` to heightFog (fog.ts).
 */
import * as THREE from 'three/webgpu'
import { renderGroup, texture, uniform } from 'three/tsl'
import { params } from '../../../shared/params'
import type { Terrain } from '../Terrain'
import { seaLevel } from '../seaLevel'
import type { FogBanksInput } from './fog'
import { FOG_BANK_DENSITY, FOG_BANK_GLOW, FOG_MAP_CELLS, type FogMap, buildFogMap, createFogMapTexture, fogAllDay, fogBankDetail, fogBankHeight, fogBanks, fogCoast, fogHourWeights, fogValley, sampleFogMap, writeFogMap } from './fogMap'
import { atmosphereValue } from './params'

type N = any // TSL node

export interface FogBanks {
  input: FogBanksInput
  /** The current map, for tests and tools (null before the first world). */
  readonly map: FogMap | null
  /** Per frame: the hour shown (Environment's eased hour), the camera's position and the sun's height (sine of its elevation). */
  update(hour: number, camera: THREE.Vector3, sunY?: number): void
  dispose(): void
}

let active: FogBanks | null = null
/** The fog banks of the current Environment, for anything that lights the haze (headlight cones), or null before one exists. */
export function activeFogBanks(): FogBanks | null { return active }

export function createFogBanks(terrain: Terrain): FogBanks {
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
  const weightsVec = weights.value as THREE.Vector2
  const atCameraVec = atCamera.value as THREE.Vector3
  let map: FogMap | null = null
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
  let lastWCoast = NaN
  let lastWValley = NaN
  let lastWeightSum = 0
  const sample = { coast: 0, valley: 0, top: 0 }
  const hourWeights = { coast: 0, valley: 0 }

  const build = () => {
    lastCamX = NaN; lastCamZ = NaN; lastHadSample = false; lastHour = NaN
    const ground = {
      size: terrain.size,
      heightAt: (x: number, z: number) => terrain.heightAt(x, z),
      liquidAt: (x: number, z: number) => terrain.liquidKindAt?.(x, z) ?? null,
    }
    if (!(ground.size > 0)) return
    // The spawn pads: the first eight players each get their own (terrain/spawn.ts).
    const pads: { x: number; z: number }[] = []
    for (let i = 0; i < 8; i++) { const p = terrain.spawnPoint?.(i)?.position; if (p) pads.push({ x: p.x, z: p.z }) }
    map = buildFogMap(ground, seaLevel(), Number(params.get('world.seed')?.value ?? 0), FOG_MAP_CELLS, pads)
    writeFogMap(tex, map)
    invSize.value = 1 / map.size
  }
  build()
  const stopCoastChange = params.onChange(id => { if (id === 'weather.fogLavaCoast') build() })
  const unsubscribe = terrain.onRegenerate?.(build) ?? (() => {})

  const banks: FogBanks = {
    input: { map: mapNode, weights, invSize, height, invHeight, detail, atCamera, glow },
    get map() { return map },
    update(hour, camera, sunY = 1) {
      const rawAir = atmosphereValue()
      const air = rawAir < 0 ? 0 : rawAir > 2.5 ? 2.5 : rawAir
      const banksVal = fogBanks.value
      const allDayVal = fogAllDay.value
      const coastVal = fogCoast.value
      const valleyVal = fogValley.value
      const hVal = fogBankHeight.value
      const detailVal = map ? fogBankDetail.value : 0
      if (sunY !== lastSunY) {
        lastSunY = sunY
        // Lit by day: brighter than the haze while the sun is up, as the haze itself at night.
        const rawDay = (sunY + 0.05) * 5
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
        hour !== lastHour || air !== lastAir || banksVal !== lastBanks ||
        allDayVal !== lastAllDay || coastVal !== lastCoast || valleyVal !== lastValley
      ) {
        lastHour = hour; lastAir = air; lastBanks = banksVal
        lastAllDay = allDayVal; lastCoast = coastVal; lastValley = valleyVal
        const strength = banksVal * air * FOG_BANK_DENSITY
        let wCoast = 0
        let wValley = 0
        if (strength > 0) {
          const w = fogHourWeights(hour, allDayVal, hourWeights)
          wCoast = strength * coastVal * w.coast
          wValley = strength * valleyVal * w.valley
        }
        if (wCoast !== lastWCoast || wValley !== lastWValley) {
          lastWCoast = wCoast
          lastWValley = wValley
          weightsVec.set(wCoast, wValley)
          lastWeightSum = wCoast + wValley
        }
      }
      if (map && lastWeightSum > 0.0001) {
        if (!lastHadSample || camera.x !== lastCamX || camera.z !== lastCamZ) {
          lastCamX = camera.x; lastCamZ = camera.z; lastHadSample = true
          sampleFogMap(map, camera.x, camera.z, sample)
          // The map at the camera's ground position; the shader weights and profiles it.
          atCameraVec.set(sample.coast, sample.valley, sample.top)
        }
      } else if (lastHadSample) {
        lastHadSample = false
        atCameraVec.set(0, 0, 0)
      }
    },
    dispose() { stopCoastChange(); unsubscribe(); tex.dispose(); if (active === banks) active = null },
  }
  active = banks
  return banks
}
