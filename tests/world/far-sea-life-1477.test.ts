import * as THREE from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import type { FarGroup } from '../../src/core/farGroup'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SpaceCrabs } from '../../src/world/terrain/SpaceCrabs'
import { mountWhaleSharks } from '../../src/world/water/whaleSharks/mount'
import { sharedTerrain } from './sharedTerrain'

// The bugs this file would catch (#1477): an entry that waits for the shaders of crabs and whale sharks on a world where none can
// live, one that leaves them for later where they do, and an empty batch that has its shader built in the picture.

afterEach(() => { vi.restoreAllMocks(); applyPlanet('volcanic', 1); snapSeaLevel() })

it.each([['ice', 526290, true], ['archipelago', 7, false]] as const)('on %s %i leaves crabs and whale sharks for later: %s', (planet, seed, late) => {
  applyPlanet(planet, seed)
  snapSeaLevel()
  const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data)
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  const crabs = new SpaceCrabs(game, { data, size: data.size, heightAt: (x: number, z: number) => sampler.heightAt(x, z) }, { fillVehicles() {} })
  const sharks = mountWhaleSharks(game, { data: () => data, vehicle: out => out.set(0, 20, 0), selfId: () => 0, *others() {}, towed: () => false })
  try {
    crabs.prepareEntryMaterials()
    const beach = [...crabs.farGroups()][0], sea = [...sharks.farGroups!()][0] as FarGroup, landing = { x: 0, y: 20, z: 0 }
    expect([beach.unseenFrom([landing]), sea.unseenFrom([landing])]).toEqual([late, late])
    if (!late) return
    let built = () => {}
    expect(sea.leave((_meshes, ready) => { built = ready; return () => {} })).toEqual(sharks.sharks.meshes)
    sharks.renderUpdate!(1 / 60, 0)
    expect(sharks.sharks.meshes.some(mesh => mesh.visible), 'an empty batch asks for its shader as soon as it is in the picture').toBe(false)
    built()
    sharks.renderUpdate!(1 / 60, 0)
    expect(sharks.sharks.meshes.every(mesh => mesh.visible)).toBe(true)
    expect(sharks.sharks.meshes.map(mesh => (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).every(count => count === 0), 'and there is none to see').toBe(true)
    expect(fault).not.toHaveBeenCalled()
  } finally { crabs.dispose(); sharks.dispose!() }
}, 60_000)
