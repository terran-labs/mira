import * as THREE from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import type { FarGroup } from '../../src/core/farGroup'
import type { Game } from '../../src/core/Game'
import { PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { SpaceCrabs } from '../../src/world/terrain/SpaceCrabs'
import { mountWhaleSharks } from '../../src/world/water/whaleSharks/mount'
import { planWorldWhaleSharks, whaleSharkOptions } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from './sharedTerrain'

// The bugs this file would catch (#1477): an entry that waits for the shaders of crabs and whale sharks on a world where none can
// live, crabs or sharks that stay away from a world that has them, and an empty batch that has its shader built in the picture.

afterEach(() => { vi.restoreAllMocks(); applyPlanet('volcanic', 1); snapSeaLevel() })

const LANDING = { x: 0, y: 20, z: 0 }
function world(planet: string, seed: number) {
  applyPlanet(planet, seed, planet === 'alpine' ? { fresh: true } : {})
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data)
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  const crabs = new SpaceCrabs(game, { data, size: data.size, heightAt: (x: number, z: number) => sampler.heightAt(x, z) }, { fillVehicles() {} })
  const sharks = mountWhaleSharks(game, { data: () => data, vehicle: out => out.set(0, 20, 0), selfId: () => 0, others: () => [], towed: () => false })
  crabs.prepareEntryMaterials()
  const beach = [...crabs.farGroups()][0], sea = [...sharks.farGroups!()][0] as FarGroup
  return { data, crabs, sharks, beach, sea, dispose() { crabs.dispose(); sharks.dispose!() } }
}

// Not a list of worlds: whatever places them says whether their shaders are needed.
it.each(PLANETS.map(({ id }) => id))('asks for crabs and whale sharks on %s only if the world places some', planet => {
  const { data, crabs, beach, sea, dispose } = world(planet, 7)
  try {
    const families = planWorldWhaleSharks(data, { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }, whaleSharkOptions()).families.length
    console.info(`${planet}: ${crabs.crabs.length} crabs, ${families} shark families`)
    expect(beach.unseenFrom([LANDING]), 'crabs').toBe(crabs.crabs.length === 0)
    // The sharks' plan may still find no route on a sea where they could live: then their shader is asked for as before.
    if (families) expect(sea.unseenFrom([LANDING]), 'whale sharks').toBe(false)
    if (planet === 'ice' || planet === 'volcanic' || planet === 'moon') expect(sea.unseenFrom([LANDING]), 'no sea to swim in').toBe(true)
  } finally { dispose() }
}, 60_000)

it('keeps the empty shark batches out of the picture on a frozen sea, and asks for nothing', () => {
  const fault = vi.spyOn(console, 'error').mockImplementation(() => {}), { sharks, sea, dispose } = world('ice', 526290), ask = vi.fn(() => () => {})
  try {
    expect(sea.leave(ask, sea.from([LANDING]) === Number.MAX_VALUE)).toEqual(sharks.sharks.meshes)
    sharks.renderUpdate!(1 / 60, 0)
    expect(sharks.sharks.meshes.some(mesh => mesh.visible), 'an empty batch has its shader built as soon as it is in the picture').toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(fault).not.toHaveBeenCalled()
  } finally { dispose() }
})
