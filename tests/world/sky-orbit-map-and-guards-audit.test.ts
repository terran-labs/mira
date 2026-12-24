import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { SkyEnvironmentMap } from '../../src/world/sky/SkyEnvironmentMap'
import { cascadeFar } from '../../src/world/lowSunShadow'
import { advanceCloudDrift } from '../../src/world/weather/clouds'

afterEach(() => { vi.unstubAllGlobals() })

describe('Sky orbitMap deferred disposal, non-finite guards, and lowSunShadow edges', () => {
  it('defers orbitMap disposal across two frames and stays idempotent when AlienSkyMesh material disposes', () => {
    const queue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { queue.push(cb); return queue.length })
    const flushFrame = () => { const batch = queue.splice(0, queue.length); for (const cb of batch) cb(0) }

    const sky = new AlienSkyMesh()
    const mat = sky.material as THREE.Material
    const disposeSpy = vi.spyOn(sky.orbitMap, 'dispose')
    const terrain = { size: 2048 } as unknown as import('../../src/world/Terrain').Terrain
    sky.updateOrbitMap(terrain, NaN, Infinity)
    const tile = (sky as unknown as { orbitTile: { value: THREE.Vector3 } }).orbitTile.value
    expect(tile.x).toBe(0)
    expect(tile.y).toBe(0)
    expect(Number.isFinite(tile.z)).toBe(true)

    mat.dispose()
    // Deferred disposal keeps texture alive across in-flight WebGPU submits until 2 frames flush.
    expect(disposeSpy).not.toHaveBeenCalled()
    mat.dispose()
    flushFrame()
    expect(disposeSpy).not.toHaveBeenCalled()
    flushFrame()
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })

  it('sanitizes non-finite ground bounce values in SkyEnvironmentMap.setGroundBounce', () => {
    const scene = new THREE.Scene()
    const renderer = {} as unknown as THREE.WebGPURenderer
    const sky = new AlienSkyMesh()
    const envMap = new SkyEnvironmentMap(scene, renderer, sky)
    try {
      const badColor = new THREE.Color(NaN, -5, Infinity)
      envMap.setGroundBounce(badColor, NaN, Infinity)
      const gb = (envMap as unknown as { groundBounce: { value: THREE.Vector3 }; groundBounceGain: { value: number }; groundBounceReplace: { value: number } })
      expect(gb.groundBounce.value.x).toBe(0)
      expect(gb.groundBounce.value.y).toBe(0)
      expect(gb.groundBounce.value.z).toBe(0)
      expect(gb.groundBounceGain.value).toBe(0)
      expect(gb.groundBounceReplace.value).toBe(0)
    } finally {
      envMap.dispose()
      ;(sky.material as THREE.Material).dispose()
    }
  })

  it('guards non-finite cascadeFar inputs and pre-poisoned cloud drift offsets', () => {
    expect(cascadeFar(NaN, 100, 10, 0.5)).toBe(0)
    expect(cascadeFar(200, NaN, NaN, 0.5)).toBeGreaterThan(0)
    expect(Number.isFinite(cascadeFar(200, Infinity, 10, 0.5))).toBe(true)

    const offset = { x: NaN, y: Infinity }
    advanceCloudDrift(offset, 0.001, 0.1)
    expect(Number.isFinite(offset.x)).toBe(true)
    expect(Number.isFinite(offset.y)).toBe(true)
  })
})
