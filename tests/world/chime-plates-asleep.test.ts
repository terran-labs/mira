/**
 * The Chime's glass behind a world arch crossing (#993). The picture over the screen does not have the
 * plates. A driver let go behind the picture would stop dead against a plate nobody can see.
 */
import { afterEach, beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics } from '../../src/core/physics'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import { UnseenSolids } from '../../src/world/arch/unseenSolids'
import { ChimePlates } from '../../src/world/chime/ChimePlates'
import { chimePlates, chimePlateTilt } from '../../src/world/chime/params'
import { chimeSites } from '../../src/world/chime/sites'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import type { TerrainData } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'

const before = params.snapshot('world')
let plates: ChimePlates | undefined
beforeAll(() => initPhysics())
afterEach(() => {
  plates?.dispose()
  params.applySnapshot(before, 'preset')
})

/** A Fire world with plates on it. */
function fire(): TerrainData {
  const settings = { ...settingsForRecipe(PLANETS.find(p => p.id === 'volcanic')!), spaceBases: 2 }
  return [1, 4].map(seed => sharedTerrain(seed, settings)).find(data => chimeSites(data).length > 0)!
}

function stage() {
  const world = createWorld(9.81)
  const leans = () => {
    const all: number[] = []
    world.forEachCollider(c => { all.push(c.rotation().x) })
    return all.sort((a, b) => a - b)
  }
  const solid = () => {
    let there = 0, on = 0
    world.forEachCollider(c => { there++; if (c.isEnabled()) on++ })
    return { there, on }
  }
  params.set(chimePlates.def.id, true)
  return { game: { scene: new THREE.Scene(), world } as unknown as Game, world, solid, leans }
}

it('is solid once the world is shown and not before, and at once where nothing hides it', () => {
  const { game, world, solid } = stage(), listeners = new Set<() => void>()
  const terrain = {
    data: undefined as TerrainData | undefined, unseen: null as UnseenSolids | null,
    onRegenerate(heard: () => void) { listeners.add(heard); return () => { listeners.delete(heard) } },
  }
  const arrive = () => { for (const heard of listeners) heard() }
  plates = new ChimePlates(game, terrain)
  terrain.data = fire()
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
}, 60_000)

// The rebuild makes them over several frames. A host who leans them another way in one of those frames would
// leave everybody the old lean, solid where the new one is drawn, until the next change.
it('stands as last asked when a setting changes while the rebuild is making them', () => {
  const { game, solid, leans } = stage()
  let steps: () => Iterator<unknown> = function* () {}
  const terrain = {
    data: undefined as TerrainData | undefined,
    buildsWithGround(_: string, made: () => Iterator<unknown>) { steps = made; return () => {} },
  }
  plates = new ChimePlates(game, terrain)
  terrain.data = fire()
  const job = steps() as Generator<undefined>
  job.next()
  job.next()
  expect(solid().there, 'none before the last piece').toBe(0)
  params.set(chimePlateTilt.def.id, 10, 'remote')
  const asked = leans()
  expect(asked.length).toBeGreaterThan(0)
  drain(job)
  expect(leans()).toEqual(asked)
  drain(steps() as Generator<undefined>)
  expect(leans()).toEqual(asked)
}, 60_000)
