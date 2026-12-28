import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import type { FarGroup } from '../../src/core/farGroup'
import { createWorld, initPhysics } from '../../src/core/physics'
import { lowestHeight, setWorldLowest, updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { Grottos } from '../../src/world/terrain/Grottos'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

// The bugs this file would catch (#1477): reef stone or grotto mushrooms whose shader the entry leaves for later although a frame
// from that landing draws them, that show before the shader is there, or that stay away from a player who has come to them.

beforeAll(initPhysics)
afterEach(() => { vi.restoreAllMocks(); setWorldLowest(0); applyPlanet('volcanic', 1); snapSeaLevel() })

it.each(['Reef stone', 'Grotto mushrooms'])('leaves %s for later only where no frame at the landing draws any', name => {
  applyPlanet('ice', 526290)
  snapSeaLevel()
  const data = sharedTerrain(526290, currentTerrainSettings()), sampler = new HeightSampler(data), scene = new THREE.Scene(), world = createWorld(-9.81)
  // Not culled by where it looks: everything in range counts as drawn.
  const camera = new THREE.Camera()
  camera.projectionMatrix.elements[0] = 0
  setWorldLowest(lowestHeight(data.heights))
  const system = name === 'Reef stone' ? new BenthicReef(scene, world, sampler, camera)
    : new Grottos(scene, world, sampler, camera, () => 0, (x, z) => sampler.heightAt(x, z) < 0, true)
  const group = [...system.farGroups()].find((g: FarGroup) => g.name === name)!, fault = vi.spyOn(console, 'error').mockImplementation(() => {})
  const drawnFrom = (at: THREE.Vector3) => {
    camera.position.copy(at)
    updateCurve(camera.position, data.size)
    system.update()
    let drawn = false
    scene.traverse(o => { if (o instanceof THREE.InstancedMesh && o.visible && o.count > 0) drawn = true })
    return drawn
  }
  try {
    const landings = Array.from({ length: 256 }, (_, i) => {
      const x = (i % 16 / 16 - .5) * data.size, z = (Math.floor(i / 16) / 16 - .5) * data.size
      return new THREE.Vector3(x, Math.max(0, sampler.heightAt(x, z)) + 3, z)
    })
    const near = landings.find(drawnFrom)!, far = landings.filter(at => group.unseenFrom([at]))
    console.info(`${name}: left for later at ${far.length} of ${landings.length} places`)
    expect(near, 'drawn from somewhere').toBeDefined()
    expect(far.length).toBeGreaterThan(0)
    for (const at of far) expect(drawnFrom(at), `left for later at ${at.x}, ${at.z}`).toBe(false)
    let built = () => {}
    group.leave((_meshes, ready) => { built = ready; return () => {} })
    expect(drawnFrom(far[0])).toBe(false)
    built()
    expect(drawnFrom(near), 'its shader has come').toBe(true)
    expect(fault).not.toHaveBeenCalled()
    // The shader comes while the camera stands still: they must not wait for it to move.
    const apart = landings.find(at => group.from([at]) >= 130 && drawnFrom(at))
    if (apart) {
      group.leave((_meshes, ready) => { built = ready; return () => {} })
      expect(drawnFrom(apart), 'before its shader').toBe(false)
      built()
      expect(drawnFrom(apart), 'and with it').toBe(true)
    }
  } finally { system.dispose() }
}, 60_000)
