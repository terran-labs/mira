import { afterAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { SeaWake } from '../../src/world/terrain/seaWake'
import { MushroomTrip } from '../../src/world/terrain/sanctuaryVisit'
import { createStarBlooms } from '../../src/world/terrain/starBloom/StarBlooms'
import { SpaceCrabs } from '../../src/world/terrain/SpaceCrabs'
import { VentFauna } from '../../src/world/terrain/ventFauna'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

describe('terrain structures and vegetation disposal & non-finite edge audit', () => {
  it('defers disposal of both SeaWake texture and coverTexture and ignores non-finite camera updates', () => {
    const wake = new SeaWake()
    const texSpy = vi.spyOn(wake.texture, 'dispose')
    const coverSpy = vi.spyOn(wake.coverTexture, 'dispose')

    wake.update(0.016, 12, -24, [], 0)
    const cx = wake.centre.x
    const cy = wake.centre.y
    wake.update(0.016, NaN, Infinity, [], 0)
    expect(wake.centre.x).toBe(cx)
    expect(wake.centre.y).toBe(cy)

    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    try {
      wake.dispose()
      expect(texSpy).not.toHaveBeenCalled()
      expect(coverSpy).not.toHaveBeenCalled()
      while (rafQueue.length) rafQueue.shift()!(16)
      expect(texSpy).toHaveBeenCalledTimes(1)
      expect(coverSpy).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('guards MushroomTrip.step against Infinity and NaN dt', () => {
    const trip = new MushroomTrip()
    trip.trigger()
    const beforeRem = trip.remaining
    expect(trip.step(Infinity)).toBe(true)
    expect(trip.step(NaN)).toBe(true)
    expect(Number.isFinite(trip.elapsed)).toBe(true)
    expect(trip.remaining).toBe(beforeRem)
    expect(trip.active).toBe(true)
  })

  it('keeps StarBlooms uniforms and responses finite under NaN/Infinity dt, eye, player, and daylight', () => {
    applyPlanet('swamp', 1, { nameSeed: 1, fresh: true })
    const data = generateTerrain(1, currentTerrainSettings(), { resolution: 129 })
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const blooms = createStarBlooms(scene, sampler, () => 0, [])
    expect(blooms).not.toBeNull()
    try {
      blooms!.update(Infinity, { x: 0, y: 5, z: 0 }, { x: NaN, y: 0, z: Infinity }, NaN)
      blooms!.update(0.016, { x: NaN, y: 5, z: Infinity }, { x: 0, y: 0, z: 0 }, 1)
      blooms!.update(0.016, { x: 0, y: 5, z: 0 }, { x: 0, y: 0, z: 0 }, 0.8)
      expect(Number.isFinite(blooms!.surface.seconds.value)).toBe(true)
      expect(Number.isFinite(blooms!.surface.daylight.value)).toBe(true)
      for (const s of blooms!.sites) {
        expect(Number.isFinite(s.response)).toBe(true)
      }
    } finally {
      blooms!.dispose()
    }
  })

  it('keeps SpaceCrabs and VentFauna finite under NaN/Infinity dt and eye inputs', () => {
    applyPlanet('archipelago', 1, { nameSeed: 1, fresh: true })
    const data = generateTerrain(1, currentTerrainSettings(), { resolution: 129 })
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, 10, 0)
    const fakeGame = { scene, camera, isPaused: false } as unknown as ConstructorParameters<typeof SpaceCrabs>[0]
    const crabs = new SpaceCrabs(
      fakeGame,
      {
        data,
        heightAt: (x: number, z: number) => sampler.heightAt(x, z),
        normalAt: (x: number, z: number, out: THREE.Vector3) => sampler.normalAt(x, z, out),
      } as unknown as ConstructorParameters<typeof SpaceCrabs>[1],
      { fillVehicles: () => {} },
    )
    const ventFauna = new VentFauna(scene)
    try {
      crabs.update(NaN)
      crabs.update(Infinity)
      camera.position.set(NaN, 10, Infinity)
      expect(() => crabs.update(0.016)).not.toThrow()
      camera.position.set(0, 10, 0)
      expect(() => crabs.update(0.016)).not.toThrow()

      expect(() => ventFauna.update([], { x: NaN, y: -10, z: Infinity }, sampler, 0, true)).not.toThrow()
      expect(() => ventFauna.update([], { x: 0, y: -10, z: 0 }, sampler, 0, true)).not.toThrow()
    } finally {
      crabs.dispose()
      ventFauna.dispose()
    }
  })
})
