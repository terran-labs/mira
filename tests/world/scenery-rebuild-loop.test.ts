/**
 * Scenery built while the sea is moving (issue 419). Entering the Moon moves the sea from 0 to
 * -80 m over a second and a half. A scenery system made in that time must plant once and wait,
 * and plant again once when the sea comes to rest: never rebuild itself without end. The fault
 * was a player-facing crash: "Maximum call stack size exceeded" on the way into the Moon.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { qualityLevel } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { GLIDE_SECONDS, seaLevel, seaSettled, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { Grottos, worldGrottos } from '../../src/world/terrain/Grottos'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { buildBedTexture } from '../../src/world/water/bed'
import { sharedTerrain } from './sharedTerrain'

let now = 100
afterEach(() => {
  vi.restoreAllMocks()
  params.set(worldLavaAltitude.def.id, worldLavaAltitude.def.default)
  snapSeaLevel()
  setSeaClock()
  applyPlanet('volcanic', 1)
  params.set(worldGrottos.def.id, worldGrottos.def.default)
})

function world() {
  applyPlanet('alpine', 1)
  const data = sharedTerrain(1, currentTerrainSettings())
  const s = new HeightSampler(data)
  return { s, liquidTop: (): number => seaLevel(), wet: (x: number, z: number): boolean => s.heightAt(x, z) < seaLevel() }
}

describe('scenery made while the sea is moving', () => {
  it('keeps water depth and buried-ring culling current when quality changes over edited ground or a rising sea', () => {
    const previous = qualityLevel.value
    setSeaClock(() => now)
    params.set(worldLavaAltitude.def.id, 0)
    snapSeaLevel()
    const sampler = new HeightSampler(generateTerrain(4, currentTerrainSettings(), { resolution: 9, passes: [] }))
    const water = new Volcanics(new THREE.Scene(), sampler)
    const center = (sampler.data.heights.length - 1) / 2
    const checkGround = () => {
      const fresh = buildBedTexture(sampler.data, seaLevel())
      try {
        const bed = water['bed']!
        expect(bed.reference).toBe(fresh.reference)
        expect(bed.texture.image.data).toEqual(fresh.texture.image.data)
        expect(water['minGroundInSquare'](0, 0, 1)).toBe(sampler.data.heights[center])
      } finally { fresh.texture.dispose() }
    }
    const changeQuality = () => {
      params.set(qualityLevel.def.id, qualityLevel.value === 1 ? 2 : 1)
      water.update()
      checkGround()
    }
    try {
      changeQuality()
      sampler.data.heights[center] = -12
      water.rebuild()
      checkGround()
      // The sampler changes before the scenery in a staged world swap.
      sampler.data = { ...sampler.data, heights: new Float32Array(sampler.data.heights.length) }
      changeQuality()
      params.set(worldLavaAltitude.def.id, 10)
      now += GLIDE_SECONDS / 2
      expect(seaSettled()).toBe(false)
      changeQuality()
    } finally {
      water.dispose()
      params.set(qualityLevel.def.id, previous)
    }
  })

  it('plants the grottos once, waits for the sea, and plants once more when it rests', async () => {
    await initPhysics()
    const w = world()
    // The sea at rest, then sent to the Moon's level: it is now gliding.
    now = 100
    setSeaClock(() => now)
    snapSeaLevel()
    params.set(worldGrottos.def.id, 1)
    params.set(worldLavaAltitude.def.id, -80)
    now += 0.2
    expect(seaSettled()).toBe(false)

    const rebuilds = vi.spyOn(Grottos.prototype, 'rebuild')
    const scene = new THREE.Scene(), physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    // Before the fix this line threw RangeError: rebuild and update called each other without end.
    const grottos = new Grottos(scene, physics, w.s, undefined, w.liquidTop, w.wet)
    expect(rebuilds).toHaveBeenCalledTimes(1)

    // While the sea is still moving, frames go by and nothing is planted again.
    for (let i = 0; i < 20; i++) { now += 0.02; grottos.update() }
    expect(seaSettled()).toBe(false)
    expect(rebuilds).toHaveBeenCalledTimes(1)

    // The sea comes to rest: one planting for the new level, then quiet.
    now += GLIDE_SECONDS
    grottos.update()
    expect(seaSettled()).toBe(true)
    expect(rebuilds).toHaveBeenCalledTimes(2)
    for (let i = 0; i < 20; i++) { now += 0.02; grottos.update() }
    expect(rebuilds).toHaveBeenCalledTimes(2)
    grottos.dispose()
  })

  it('never calls a rebuild from inside itself, whatever a setting reads', async () => {
    await initPhysics()
    const w = world()
    now = 100
    setSeaClock(() => now)
    snapSeaLevel()
    params.set(worldGrottos.def.id, 1)
    const scene = new THREE.Scene(), physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const grottos = new Grottos(scene, physics, w.s, undefined, w.liquidTop, w.wet)
    // A setting that never compares equal to itself (a broken number) is the general case of the fault.
    let depth = 0, deepest = 0
    const real = Grottos.prototype.rebuild
    vi.spyOn(Grottos.prototype, 'rebuild').mockImplementation(function (this: Grottos) {
      depth++; deepest = Math.max(deepest, depth)
      try { if (depth < 50) real.call(this) } finally { depth-- }
    })
    ;(grottos as unknown as { builtDensity: number }).builtDensity = NaN
    expect(() => grottos.update()).not.toThrow()
    expect(deepest).toBe(1)
    grottos.dispose()
  })
})
