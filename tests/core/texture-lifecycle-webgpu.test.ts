import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { deferTextureDispose, stampSwappableTexture } from '../../src/core/textureLifecycle'
import { buildBedTexture, NO_BED } from '../../src/world/water/bed'
import { createCanopyBed } from '../../src/world/water/canopyBed'
import { LavaBankField, setBankHistoryData } from '../../src/world/terrain/lavaBanks'
import { createWeatherMap, neutralWeatherTexture } from '../../src/world/weather/weatherMap'
import { createTerrainShade } from '../../src/world/weather/terrainShade'
import {
  buildWaterLevelMap,
  clearWaterLevelMap,
  waterField,
  waterFieldTex,
} from '../../src/world/weather/waterLevelMap'

afterEach(() => {
  vi.unstubAllGlobals()
  clearWaterLevelMap()
  setBankHistoryData(null, 0)
})

describe('WebGPU swappable TextureNode lifecycle (generation uniqueness & deferred disposal)', () => {
  it('stamps strictly monotonic unique versions above stand-in version 1 and defers disposal across 2 rAFs', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })

    const a = stampSwappableTexture(new THREE.DataTexture(new Uint8Array(4), 1, 1))
    const b = stampSwappableTexture(new THREE.DataTexture(new Uint8Array(4), 1, 1))
    const c = stampSwappableTexture(new THREE.DataTexture(new Uint8Array(4), 1, 1), false)
    expect(a.version).toBeGreaterThan(1)
    expect(b.version).toBeGreaterThan(a.version)
    expect(c.version).toBeGreaterThan(b.version)

    const dispose = vi.fn()
    deferTextureDispose({ dispose })
    expect(dispose).not.toHaveBeenCalled()
    expect(rafQueue).toHaveLength(1)
    rafQueue.shift()!(16)
    expect(dispose).not.toHaveBeenCalled()
    expect(rafQueue).toHaveLength(1)
    rafQueue.shift()!(32)
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('reuses waterLevelMap backing GPU textures across world switches and clearWaterLevelMap without disposing them', () => {
    buildWaterLevelMap(1024, 0, () => 2, () => 0, 16)
    const firstTex = waterField.texture
    expect(firstTex).toBe(waterFieldTex.value)
    expect(firstTex.version).toBeGreaterThan(1)
    const disposeSpy = vi.spyOn(firstTex, 'dispose')

    clearWaterLevelMap()
    expect(waterField.live).toBe(false)
    expect(disposeSpy).not.toHaveBeenCalled()

    buildWaterLevelMap(1024, 0, () => 4, () => 1, 16)
    expect(waterField.texture).toBe(firstTex)
    expect(disposeSpy).not.toHaveBeenCalled()
  })

  it('stamps unique versions on water bed, canopy bed, lava bank, weather map, and terrain shade textures', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })

    const data = { heights: new Float32Array(25), resolution: 5, size: 100 }
    const bed1 = buildBedTexture(data, 0)
    const bed2 = buildBedTexture(data, 0)
    expect(bed1.texture.version).toBeGreaterThan(NO_BED.version)
    expect(bed2.texture.version).toBeGreaterThan(bed1.texture.version)

    let bound: THREE.DataTexture | null = null
    const canopy = createCanopyBed(t => { bound = t })
    canopy.setBed(bed1)
    expect(bound).toBe(bed1.texture)
    canopy.dispose()

    const bank1 = new LavaBankField()
    const bank2 = new LavaBankField()
    expect(bank1.texture.version).toBeGreaterThan(1)
    expect(bank2.texture.version).toBeGreaterThan(bank1.texture.version)
    const bankDisposeSpy = vi.spyOn(bank1.texture, 'dispose')
    bank1.dispose()
    expect(bankDisposeSpy).not.toHaveBeenCalled()
    bank2.dispose()

    const terrainStub = { size: 512, heightAt: () => 10 }
    const neutralTex = neutralWeatherTexture()
    let wantCells = 128
    const weather = createWeatherMap(terrainStub, () => wantCells)
    const weatherTex1 = weather.texture
    expect(weatherTex1.version).toBeGreaterThan(neutralTex.version)
    const weatherDisposeSpy = vi.spyOn(weatherTex1, 'dispose')
    wantCells = 256
    expect(weather.ensureResolution()).toBe(true)
    expect(weather.texture).not.toBe(weatherTex1)
    expect(weather.texture.version).toBeGreaterThan(weatherTex1.version)
    expect(weatherDisposeSpy).not.toHaveBeenCalled()
    weather.dispose()

    const shade = createTerrainShade(terrainStub)
    const shadeTex = shade.map.value as THREE.DataTexture
    expect(shadeTex.version).toBeGreaterThan(1)
    const shadeDisposeSpy = vi.spyOn(shadeTex, 'dispose')
    shade.dispose()
    expect(shadeDisposeSpy).not.toHaveBeenCalled()

    // Flush deferred disposals cleanly.
    while (rafQueue.length > 0) rafQueue.shift()!(performance.now())
    expect(bankDisposeSpy).toHaveBeenCalledTimes(1)
    expect(weatherDisposeSpy).toHaveBeenCalledTimes(1)
    expect(shadeDisposeSpy).toHaveBeenCalledTimes(1)
  })
})
