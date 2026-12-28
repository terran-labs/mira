/**
 * Wave 36A boot CPU optimizations (#151):
 * - Adaptive 128x128 WeatherMap when clouds, cloudShadows, and limbShafts are all off,
 *   with seamless WebGPU-safe DataTexture swap upgrade to 256x256 when any turns on.
 * - Lazy distant secondary architectures (> 500 m from spawn) in MonumentSystem when
 *   streamColliders is true, with toroidal player, mover, and in-play camera materialization.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { postClouds } from '../../src/fx/post/params'
import '../../src/world/sky/skyParams' // declares one of the readers' settings
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { generateTerrain } from '../../src/world/terrain/generate'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { worldArchitecture } from '../../src/world/terrain/architectureLayout'
import {
  WEATHER_MAP_CELLS,
  WEATHER_MAP_COARSE_CELLS,
  WEATHER_PICTURE_READERS,
  buildWeatherMap,
  createWeatherMap,
  sampleWeatherMap,
  weatherMapTargetCells,
} from '../../src/world/weather/weatherMap'
import { weatherSynoptic } from '../../shared/previewParams'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  worldArchitecture.value = worldArchitecture.def.default
  for (const id of [weatherSynoptic.def.id, ...WEATHER_PICTURE_READERS]) params.set(id, params.get(id)!.def.default)
})

function torusDist(ax: number, az: number, bx: number, bz: number, size: number): number {
  const half = size * 0.5
  let dx = ax - bx, dz = az - bz
  if (dx > half) dx -= size; else if (dx < -half) dx += size
  if (dz > half) dz -= size; else if (dz < -half) dz += size
  return Math.hypot(dx, dz)
}

describe('WeatherMap adaptive 128x128 resolution (Wave 36A, #151)', () => {
  it('selects 128x128 when nothing on the GPU reads the map and 256x256 if anything does', () => {
    for (const id of WEATHER_PICTURE_READERS) params.set(id, 0)
    expect(weatherMapTargetCells()).toBe(WEATHER_MAP_COARSE_CELLS)
    for (const id of [postClouds.def.id, 'weather.cloudShadows', 'sky.limbShafts', 'sky.paintedDeck']) {
      params.set(id, 0.5)
      expect(weatherMapTargetCells(), id).toBe(WEATHER_MAP_CELLS)
      params.set(id, 0)
    }
  })

  it('builds at 128x128 with matching world sampling and swaps to a fresh 256x256 DataTexture on upgrade', () => {
    const terrain = {
      size: 2048,
      heightAt: (x: number, z: number) => 120 * Math.exp(-((x - 300) ** 2 + (z + 200) ** 2) / (2 * 220 * 220)),
    }
    for (const id of WEATHER_PICTURE_READERS) params.set(id, 0)
    const wm = createWeatherMap(terrain, weatherMapTargetCells)
    const defaultWm = createWeatherMap(terrain)
    try {
      // Standalone default stays 256x256.
      expect(defaultWm.map.cells).toBe(WEATHER_MAP_CELLS)

      // Adaptive map starts at 128x128.
      expect(wm.map.cells).toBe(WEATHER_MAP_COARSE_CELLS)
      expect(wm.texture.image.width).toBe(WEATHER_MAP_COARSE_CELLS)
      expect(wm.texture.image.height).toBe(WEATHER_MAP_COARSE_CELLS)
      const coarseTex = wm.texture
      let coarseDisposed = false
      coarseTex.addEventListener('dispose', () => { coarseDisposed = true })

      // Bilinear world sampling matches 256x256 within coarse grid tolerance across the tile.
      const ref256 = buildWeatherMap(
        terrain,
        Number(params.get('world.seed')?.value ?? 0),
        Math.round(Number(params.get('terrain.look')?.value ?? 2)),
        0,
        WEATHER_MAP_CELLS,
        undefined,
        weatherSynoptic.value > 0,
      )
      for (const [wx, wz] of [[0, 0], [300, -200], [-600, 450], [950, -900]]) {
        const a = sampleWeatherMap(wm.map, wx, wz)
        const b = sampleWeatherMap(ref256, wx, wz)
        expect(Math.abs(a.coverage - b.coverage)).toBeLessThan(0.08)
        expect(Math.abs(a.kind - b.kind)).toBeLessThan(0.08)
        expect(Math.abs(a.moisture - b.moisture)).toBeLessThan(0.08)
        expect(Math.abs(a.lift - b.lift)).toBeLessThan(0.08)
      }

      // Calling ensureResolution while still off is a no-op.
      const vBefore = wm.version
      expect(wm.ensureResolution()).toBe(false)
      expect(wm.version).toBe(vBefore)

      // Enabling clouds (or cloudShadows or limbShafts) immediately upgrades to a fresh 256x256 DataTexture.
      params.set(postClouds.def.id, 1)
      expect(wm.ensureResolution()).toBe(true)
      expect(wm.map.cells).toBe(WEATHER_MAP_CELLS)
      expect(wm.texture.image.width).toBe(WEATHER_MAP_CELLS)
      expect(wm.texture.image.height).toBe(WEATHER_MAP_CELLS)
      expect(wm.texture).not.toBe(coarseTex)
      expect(coarseDisposed).toBe(true)
      expect(wm.version).toBe(vBefore + 1)
      expect(wm.ensureResolution()).toBe(false)
    } finally {
      wm.dispose()
      defaultWm.dispose()
    }
  })
})

describe('MonumentSystem lazy distant secondary architectures (Wave 36A, #151)', () => {
  it('keeps eager default intact while deferring distant architectures in streaming mode and materializing on player, mover, or camera approach', () => {
    applyPlanet('volcanic', 4, { nameSeed: 1 })
    worldArchitecture.value = true
    const data = generateTerrain(4, currentTerrainSettings()); sealSeam(data)
    const archs = data.architectures ?? []
    expect(archs.length).toBeGreaterThanOrEqual(4)
    const spawn = data.layout.spawns?.[0] ?? { x: 0, z: 0 }
    const farArchs = archs.filter(a => torusDist(a.x, a.z, spawn.x, spawn.z, data.size) > 500)
    expect(farArchs.length).toBeGreaterThanOrEqual(3)

    const sampler = new HeightSampler(data)
    const eagerScene = new THREE.Scene(), eagerWorld = createWorld(9.81)
    const streamScene = new THREE.Scene(), streamWorld = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera()
    // Pre-spawn camera hovering over a distant arch must NOT prematurely materialize it before syncColliders.
    cam.position.set(farArchs[0].x, farArchs[0].y + 20, farArchs[0].z)

    const eager = new Monument(eagerScene, eagerWorld, sampler, undefined, false)
    const stream = new Monument(streamScene, streamWorld, sampler, cam, true)
    try {
      // Eager mode builds every secondary architecture immediately.
      expect(eager.archSiteCount).toBe(archs.length)
      expect(eager.builtArchCount).toBe(archs.length)

      // Streaming mode defers > 500 m secondary architectures at boot while warming precompileMeshes.
      expect(stream.archSiteCount).toBe(archs.length)
      const bootBuilt = stream.builtArchCount
      expect(bootBuilt).toBeLessThan(archs.length)
      expect(streamWorld.colliders.len()).toBe(0)
      const pre = [...stream.precompileMeshes()]
      expect(pre.some(m => m.name === 'monument-structure')).toBe(true)

      // Pre-spawn update with camera directly over farArchs[0] stays deferred.
      stream.update(1 / 60)
      expect(stream.builtArchCount).toBe(bootBuilt)

      // Sync player at spawn: still deferred.
      cam.position.set(spawn.x, 20, spawn.z)
      stream.syncColliders(spawn.x, spawn.z)
      stream.update(1 / 60)
      expect(stream.builtArchCount).toBe(bootBuilt)

      // 1. Player approaches farArchs[0] on wrapped tile image (+size): builds mesh + activates colliders.
      const a0 = farArchs[0]
      stream.syncColliders(a0.x + data.size, a0.z)
      expect(stream.builtArchCount).toBeGreaterThan(bootBuilt)
      expect(streamWorld.colliders.len()).toBeGreaterThan(0)

      // 2. Player stays back at spawn; remote mover approaches farArchs[1] on wrapped tile image (-size).
      stream.syncColliders(spawn.x, spawn.z)
      const afterReturn = stream.builtArchCount
      const a1 = farArchs[1]
      const mover = streamWorld.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(a1.x - data.size, a1.y + 4, a1.z),
      )
      stream.syncColliders(spawn.x, spawn.z, [mover])
      expect(stream.builtArchCount).toBeGreaterThan(afterReturn)
      expect(streamWorld.colliders.len()).toBeGreaterThan(0)

      // 3. In-play camera approaches farArchs[2] (after syncColliders): builds cleanly in update().
      const a2 = farArchs[2]
      const beforeCam = stream.builtArchCount
      cam.position.set(a2.x + 80, a2.y + 15, a2.z)
      stream.update(1 / 60)
      expect(stream.builtArchCount).toBeGreaterThan(beforeCam)

      // Rebuild resets cleanly to deferred boot count; dispose removes all colliders and scene children.
      cam.position.set(spawn.x, 20, spawn.z)
      stream.rebuild()
      expect(stream.builtArchCount).toBe(bootBuilt)
      expect(streamWorld.colliders.len()).toBe(0)

      stream.dispose()
      expect(streamWorld.colliders.len()).toBe(0)
      expect(streamScene.children).toHaveLength(0)
    } finally {
      eager.dispose()
      eagerWorld.free()
      streamWorld.free()
    }
  })
})
