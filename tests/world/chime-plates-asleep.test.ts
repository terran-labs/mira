/**
 * The Chime's glass behind a world arch crossing (#993). The picture over the screen does not have the
 * plates, and they are made in the same step as the ground, before anything that hides the rest. A driver
 * let go behind the picture would stop dead against a plate nobody can see.
 */
import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { UnseenSolids } from '../../src/world/arch/unseenSolids'
import { ChimePlates } from '../../src/world/chime/ChimePlates'
import { chimePlates, chimePlateTilt } from '../../src/world/chime/params'
import { chimeSites } from '../../src/world/chime/sites'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import type { TerrainData } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'

it('is solid once the world is shown and not before, and at once where nothing hides it', async () => {
  await initPhysics()
  const before = params.snapshot('world')
  const world = createWorld(9.81), listeners = new Set<() => void>()
  const terrain = {
    data: undefined as TerrainData | undefined, unseen: null as UnseenSolids | null,
    onRegenerate(heard: () => void) { listeners.add(heard); return () => { listeners.delete(heard) } },
  }
  const arrive = () => { for (const heard of listeners) heard() }
  const solid = () => {
    let there = 0, on = 0
    world.forEachCollider(c => { there++; if (c.isEnabled()) on++ })
    return { there, on }
  }
  params.set(chimePlates.def.id, true)
  const plates = new ChimePlates({ scene: new THREE.Scene(), world } as unknown as Game, terrain)
  try {
    const settings = { ...settingsForRecipe(PLANETS.find(p => p.id === 'volcanic')!), spaceBases: 2 }
    terrain.data = [1, 4].map(seed => sharedTerrain(seed, settings)).find(data => chimeSites(data).length > 0)
    const unseen = terrain.unseen = new UnseenSolids(world)
    arrive()
    expect(plates.sites.length, 'a world with plates').toBeGreaterThan(0)
    // A plate's glass and its foot.
    const there = plates.sites.length * 2
    expect(solid()).toEqual({ there, on: 0 })
    // The far room leans them another way, which makes them anew.
    params.set(chimePlateTilt.def.id, 10, 'remote')
    expect(solid()).toEqual({ there, on: 0 })
    unseen.hiding = false
    expect(unseen.wake(null, 0)).toBe(true)
    expect(solid()).toEqual({ there, on: there })
    terrain.unseen = null
    arrive()
    expect(solid()).toEqual({ there, on: there })
  } finally {
    plates.dispose()
    params.applySnapshot(before, 'preset')
  }
}, 60_000)
