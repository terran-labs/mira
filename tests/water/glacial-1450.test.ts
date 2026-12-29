import { Scene, Vector3, type Mesh, type Material } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { gripAt, surfaceGrip } from '../../src/vehicles/surfaceGrip'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { alpineIceLine } from '../../src/world/terrain/alpineIce'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SEA_ICE_FRICTION } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import * as riverBed from '../../src/world/water/riverBed'
import { sharedTerrain } from '../world/sharedTerrain'

it('keeps Glacial rivers solid below the snow line, with no running water or spray', async () => {
  await initPhysics()
  const saved = params.snapshot('all')
  const world = createWorld(9.81)
  const gravel = vi.spyOn(riverBed, 'setRiverBed')
  let ice: Volcanics | undefined
  try {
    const seed = 526290
    applyPlanet('ice', seed, { fresh: true, nameSeed: 1 })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    ice = new Volcanics(new Scene(), sampler, undefined, undefined, undefined, undefined, world)
    world.step()
    const terrain = Object.assign(Object.create(ProceduralTerrain.prototype), {
      data, sampler, volcanics: ice, version: 1, iceTop: 0, leads: { tops: null }, surfaceNormal: new Vector3(),
      bodies: { sea: { kind: 'sea' }, inland: { kind: 'inland' } },
    }) as ProceduralTerrain
    const view = ice as unknown as {
      meshes: { mesh: Mesh }[]; seaIce: Material; riverIce: Material; hasFalls: boolean
    }
    // Wet stones showing through translucent ice outline the terrain grid on both banks (#1470).
    expect(gravel.mock.calls.flatMap(([, reaches]) => reaches)).toEqual([])
    expect(view.hasFalls).toBe(false)
    expect(view.meshes.some(({ mesh }) => mesh.material === view.riverIce)).toBe(true)
    expect(view.meshes.every(({ mesh }) => mesh.material === view.riverIce || mesh.material === view.seaIce)).toBe(true)
    // At the mouth a submerged bed must not leave an opaque last row across the sea ice.
    let lowestContact = Infinity
    for (const { mesh } of view.meshes) {
      if (mesh.material !== view.riverIce) continue
      const contact = mesh.geometry.getAttribute('groundHeight')
      for (let i = 0; i < contact.count; i++) lowestContact = Math.min(lowestContact, contact.getX(i))
    }
    expect(lowestContact).toBe(Math.fround(seaLevel()))
    const checkIce = (x: number, z: number) => {
      const y = terrain.heightAt(x, z)
      expect(terrain.surfaceAt(x, z)).toBe('ice')
      expect(gripAt(terrain, x, z, y)).toBe(surfaceGrip.ice.value)
      expect(terrain.liquidHeightAt(x, z)).toBe(-Infinity)
      expect(terrain.liquidLevelAt(x, z)).toBe(-Infinity)
      const hit = world.castRay(new RAPIER.Ray({ x, y: y + 1, z }, { x: 0, y: -1, z: 0 }), 2, true)
      expect(hit?.timeOfImpact).toBeCloseTo(1, 3)
      expect(hit?.collider.friction()).toBeCloseTo(SEA_ICE_FRICTION)
    }
    let low = 0
    for (const river of data.lava.rivers) {
      for (const p of river.points) {
        expect(terrain.liquidKindAt(p.x, p.z)).toBeNull()
        expect(terrain.waterfallProximity(p)).toBe(0)
        const y = ice.inlandIceHeightAt(p.x, p.z)
        if (y > Math.max(0, sampler.heightAt(p.x, p.z)) && y < alpineIceLine(data)) {
          checkIce(p.x, p.z)
          low++
        }
      }
    }
    expect(low).toBeGreaterThan(0)
    for (const pool of [data.lava.lake, ...data.lava.pools]) {
      if (pool && pool.surface > Math.max(0, sampler.heightAt(pool.x, pool.z))) checkIce(pool.x, pool.z)
    }
  } finally {
    gravel.mockRestore()
    ice?.dispose()
    world.free()
    params.applySnapshot(saved)
    snapSeaLevel()
  }
})
