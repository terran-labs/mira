import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFogMapTexture, writeFogMap, type FogMap } from '../../src/world/weather/fogMap'
import { writeFogBridge } from '../../src/world/weather/fogBridge'
import { AirVolume } from '../../src/world/weather/airVolume'
import { devilsNear, DEVIL } from '../../src/world/weather/dustDevilsField'
import { DustDevils } from '../../src/world/weather/dustDevils'
import { ThermalPlumes } from '../../src/world/weather/ThermalPlumes'
import {
  cloudShadowFade,
  cloudShadowLight,
  cloudShadowPlace,
  cloudShadowUniforms,
  resetCloudShadow,
  updateCloudShadow,
} from '../../src/world/weather/cloudShadow'
import { createWeatherMap } from '../../src/world/weather/weatherMap'
import { createFogBanks } from '../../src/world/weather/fogBanks'

afterEach(() => { vi.unstubAllGlobals() })

describe('Weather wrap-seam, fog-bridge alpha upload, AirVolume deferred disposal, and non-finite guards', () => {
  it('encodes fogMap channel 3 (rising cloud-fog bridge mist) in writeFogMap instead of zeroing it', () => {
    const fog: FogMap = {
      data: new Float32Array(4 * 4),
      cells: 2,
      size: 2048,
      sea: 0,
    }
    // Cell 0 has valley fog under cloud cover -> writeFogBridge fills channel 3 > 0.
    fog.data[1] = 0.9
    const weather = {
      data: new Uint8Array([230, 128, 200, 150, 230, 128, 200, 150, 230, 128, 200, 150, 230, 128, 200, 150]),
      cells: 2,
      size: 2048,
    }
    writeFogBridge(fog, weather, 1, true)
    expect(fog.data[3]).toBeGreaterThan(0.5)

    const tex = createFogMapTexture(2)
    try {
      writeFogMap(tex, fog)
      const encoded = (tex.image.data as Uint16Array)[3]
      expect(encoded).toBeGreaterThan(0)
      expect(THREE.DataUtils.fromHalfFloat(encoded)).toBeCloseTo(fog.data[3], 2)
    } finally {
      tex.dispose()
    }
  })

  it('defers AirVolume RenderTarget disposal across two frames so in-flight WebGPU submits never see a destroyed atlas', () => {
    const queue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.push(cb); return queue.length })
    const flushFrame = () => { const batch = queue.splice(0, queue.length); for (const cb of batch) cb(0) }

    const vol = new AirVolume({ airAt: () => ({ inscatter: 0, transmit: 1 }) } as never)
    const disposeSpy = vi.spyOn(vol.target, 'dispose')
    vol.dispose()
    expect(disposeSpy).not.toHaveBeenCalled()
    vol.dispose()
    flushFrame()
    expect(disposeSpy).not.toHaveBeenCalled()
    flushFrame()
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })

  it('clears Mars dust devils near the local player across the ±1024 m toroidal wrap seam', () => {
    const wrap = 2048
    const flatTerrain = { heightAt: () => 20, wrapSize: wrap }
    const out: ReturnType<typeof devilsNear> extends number ? Parameters<typeof devilsNear>[2] : never = []
    // Find a live devil near the edge without player clearance first.
    let target: { x: number; z: number } | null = null
    for (let t = 50; t < 2000 && !target; t += 25) {
      const n = devilsNear(flatTerrain, {
        seed: 7, time: t, camX: 1020, camZ: 0, range: 900, max: 6, sea: 0, heading: () => 0,
      }, out)
      if (n > 0) {
        const d = out[0]
        target = { x: d.x, z: d.z }
        // Place the player at the exact wrapped mirror image (x - 2048 m): wrapped distance is 0 < clearIn!
        const wrappedOut: typeof out = []
        const nWrapped = devilsNear(flatTerrain, {
          seed: 7, time: t, camX: 1020, camZ: 0, range: 900, max: 6, sea: 0, heading: () => 0,
          playerX: d.x - wrap, playerZ: d.z,
        }, wrappedOut)
        expect(wrappedOut.find(item => item.id === d.id)).toBeUndefined()
        // Place player well clear (half a world away): the devil remains visible.
        const farOut: typeof out = []
        devilsNear(flatTerrain, {
          seed: 7, time: t, camX: 1020, camZ: 0, range: 900, max: 6, sea: 0, heading: () => 0,
          playerX: d.x + DEVIL.clearOut + 200, playerZ: d.z,
        }, farOut)
        expect(farOut.find(item => item.id === d.id)).toBeDefined()
        expect(nWrapped).toBeLessThanOrEqual(n)
      }
    }
    expect(target).not.toBeNull()
  })

  it('guards non-finite cloudShadow inputs and post-dispose WeatherMap/FogBanks/DustDevils/ThermalPlumes calls', () => {
    expect(cloudShadowFade(NaN)).toBe(0)
    expect(cloudShadowLight(NaN, 0.5, 0.5)).toBe(1)
    expect(cloudShadowLight(0.5, NaN, 0.5)).toBe(1)

    const map = { data: new Uint8Array([128, 128, 128, 0]), cells: 1, size: 2048 }
    const placed = cloudShadowPlace(map, NaN, NaN, Infinity, { x: 0, y: 1, z: 0 }, NaN, 0.5, 0.5)
    expect(Number.isFinite(placed.x)).toBe(true)
    expect(Number.isFinite(placed.z)).toBe(true)

    updateCloudShadow({
      setting: 1, lightY: 0.5, cover: 0.5, atmosphere: 1, matchesClouds: true,
      light: { x: 0.5, y: 0.5, z: 0 }, base: NaN, thickness: NaN, worldSize: NaN,
      cells: NaN, driftX: NaN, driftZ: Infinity, speed: NaN, planetCover: NaN,
      weatherAmount: NaN, weatherTexture: null,
    })
    expect(Number.isFinite(cloudShadowUniforms.deckHeight.value)).toBe(true)
    expect(Number.isFinite(cloudShadowUniforms.invSize.value)).toBe(true)
    expect(Number.isFinite(cloudShadowUniforms.drift.value.x)).toBe(true)
    expect(Number.isFinite(cloudShadowUniforms.drift.value.y)).toBe(true)
    resetCloudShadow()

    // Post-dispose guards on WeatherMap and FogBanks never rebuild or touch deferred-disposed textures.
    const terrain = { size: 64, heightAt: () => 5 } as unknown as import('../../src/world/Terrain').Terrain
    const wm = createWeatherMap(terrain)
    const revBefore = wm.revision
    wm.dispose()
    wm.rebuild()
    wm.refresh()
    expect(wm.ensureResolution()).toBe(false)
    expect(wm.revision).toBe(revBefore)

    const fb = createFogBanks(terrain)
    fb.dispose()
    expect(() => fb.refreshMap()).not.toThrow()

    // DustDevils & ThermalPlumes handle non-finite camera/sun and idempotent dispose cleanly.
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(NaN, NaN, Infinity)
    const game = { scene, camera } as unknown as import('../../src/core/Game').Game
    const devils = new DustDevils(game, { heightAt: () => 10, wrapSize: 2048 }, { sunDirection: new THREE.Vector3(0, 1, 0), sunColor: new THREE.Color(1, 1, 1) })
    devils.update()
    devils.dispose()
    expect(() => devils.dispose()).not.toThrow()

    const plumes = new ThermalPlumes(game, terrain, new THREE.Vector3(0, NaN, 0))
    plumes.update(NaN)
    plumes.dispose()
    expect(() => plumes.dispose()).not.toThrow()
  })
})
