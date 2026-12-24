/**
 * World arch (#993): one world has one arch, however a player's page came to build it.
 *
 * A page that opens straight into a world generates its ground in the constructor; one that comes
 * from another world rebuilds it, on the main thread or from the worker's heights. The first load
 * once looked for the arch before the cave openings were cut and a rebuild looked after, so two
 * players in one world could have driven at arches in two places. All three ways go through the
 * terrain's own code here, on every public world as it is played.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { createWorld, initPhysics } from '../../src/core/physics'
import { archWorldSea, archWorldSettings, asPlayed } from '../../src/world/arch/archGround'
import { archGroundOf, archSite } from '../../src/world/arch/archLayout'
import type { ArchSite } from '../../src/world/arch/contract'
import { worldArch } from '../../src/world/arch/params'
import { LOBBY_ORBIT_HIDDEN, PLANETS } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { applyRealHoleOpenings, serializeRealHoleState } from '../../src/world/terrain/caves/realHoles'
import type { TerrainData } from '../../src/world/terrain/generate'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import '../../src/world/water/params'
import { sharedTerrain } from './sharedTerrain'

type Ground = Pick<ProceduralTerrain, 'worldArchSite'> & {
  data: TerrainData; prepared: Map<string, unknown>
  settleGround(): void; rebuildSteps(token: number): Generator<unknown>
  reseatWorldArch(): void; regenerate(): void; offerWorldArch: ProceduralTerrain['offerWorldArch']
}

const previous = params.snapshot('world')
beforeAll(async () => { await initPhysics() })
afterAll(() => { params.applySnapshot(previous, 'preset'); snapSeaLevel() })

const offered = PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id)).map(p => p.id)

/** A ProceduralTerrain with only its ground: no renderer, meshes or vegetation. `fresh` stands in for the generator. */
function ground(seed: number, fresh: () => TerrainData): Ground {
  const quiet = new Proxy({}, { get: () => () => {} })
  const data = fresh()
  return Object.assign(Object.create(ProceduralTerrain.prototype), {
    seed, data, generate: fresh, lastGenerateMs: 0, sampler: new HeightSampler(data), look: quiet, game: { world: createWorld(9.81) },
    listeners: new Set(), prepared: new Map(), preparing: new Map(), building: 0, serial: 0, version: 0,
    colliderX: 0, colliderZ: 0, ice: null, iceKey: '', iceTop: -Infinity, restSurface: 0, restGround: 0,
    bodies: { sea: { kind: 'sea', liquid: 'water', frozen: false }, inland: { kind: 'inland', liquid: 'water', frozen: false } },
  }) as Ground
}

describe('world arch ground (#993)', () => {
  it.each(offered)('%s: the arch stands in one place on first load, on a rebuild and from the worker', recipe => {
    const seed = canonicalSeed(recipe)
    applyPlanet(recipe, seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 2, 'preset')
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const settings = currentTerrainSettings()
    const fresh = () => structuredClone(sharedTerrain(seed, settings, { sealed: true }))

    // As the constructor does it.
    const page = ground(seed, fresh)
    page.settleGround()
    const first = page.worldArchSite() as ArchSite
    expect(first).not.toBeNull()

    // The same page rebuilds the same world on the main thread.
    page.rebuildSteps(0).next()
    expect(page.worldArchSite()).toEqual(first)

    // And takes the worker's heights, with the openings already cut (terrainWorker.ts).
    const made = fresh(), holes = applyRealHoleOpenings(made)
    page.prepared.set(`${seed}:${JSON.stringify(settings)}`, { data: made, seam: 0, ms: 1, ...(holes ? { realHoles: serializeRealHoleState(holes) } : {}) })
    page.rebuildSteps(0).next()
    expect(page.prepared.size).toBe(0)
    expect(page.worldArchSite()).toEqual(first)

    // And takes the place the far view's worker found, which is that same one: the far view's own
    // steps to it, by the settings and the sea that world's recipe names.
    const there = { recipe, seed }
    const found = archSite(archGroundOf(asPlayed(fresh()), archWorldSea(there)), recipe, seed)
    expect(found).toEqual(first)
    page.offerWorldArch(recipe, seed, archWorldSettings(there), archWorldSea(there), found)
    page.rebuildSteps(0).next()
    expect(page.worldArchSite()).toBe(found)
  }, 60_000)

  /**
   * The place found for a world as its recipe has it is not the place in a room whose host has moved
   * the sea or the ground. Taken there, two players in one room would drive at two arches.
   */
  it('ice: a place found for the recipe is not taken in a room with another sea or another ground', () => {
    const seed = canonicalSeed('ice'), there = { recipe: 'ice', seed }
    applyPlanet('ice', seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 2, 'preset')
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    let made = seed
    const fresh = () => structuredClone(sharedTerrain(made, currentTerrainSettings(), { sealed: true }))
    const page = ground(seed, fresh), wrong = { pose: { p: [1, 2, 3], n: [0, 0, 1], up: [0, 1, 0] }, groundY: 0, wet: false } as ArchSite
    const taken = () => { page.rebuildSteps(0).next(); return page.worldArchSite() === wrong }
    page.offerWorldArch('ice', seed, archWorldSettings(there), archWorldSea(there), wrong)
    expect(taken()).toBe(true)

    const level = worldLavaAltitude.value as number, frozen = params.get('world.seaFrozen')!.value
    for (const [id, value, back] of [[worldLavaAltitude.def.id, level + 6, level], ['world.seaFrozen', !frozen, frozen], ['world.spaceBases', 1, 2]] as const) {
      params.set(id, value, 'preset'); snapSeaLevel()
      expect(taken(), id).toBe(false)
      params.set(id, back, 'preset'); snapSeaLevel()
    }
    made = page.seed = seed + 1
    expect(taken(), 'another seed').toBe(false)
  }, 60_000)

  /**
   * A host may raise, freeze or thaw the sea in play, and the arch's place depends on it. The map's
   * mark once moved without the stone, and a player who joined later found the arch elsewhere.
   */
  it.each([[15, false], [15, true], [6, false], [-12, true]])('ice, the sea set to %i m, frozen %s: the arch stands where a later player finds it', async (level, frozen) => {
    const seed = canonicalSeed('ice')
    applyPlanet('ice', seed, { source: 'preset', fresh: true })
    params.set('world.spaceBases', 2, 'preset')
    params.set(worldArch.def.id, true, 'preset')
    snapSeaLevel()
    const fresh = () => structuredClone(sharedTerrain(seed, currentTerrainSettings(), { sealed: true }))
    const page = ground(seed, fresh)
    page.settleGround()
    const before = page.worldArchSite()
    let rebuilds = 0
    page.regenerate = () => { rebuilds++; page.rebuildSteps(0).next() }

    params.set(worldLavaAltitude.def.id, level, 'preset')
    params.set('world.seaFrozen', frozen, 'preset')
    snapSeaLevel()
    page.reseatWorldArch()
    await Promise.resolve()

    const later = ground(seed, fresh)
    later.settleGround()
    expect(page.worldArchSite()).toEqual(later.worldArchSite())
    // The world is built again only for an arch that moves.
    expect(rebuilds).toBe(JSON.stringify(before) === JSON.stringify(later.worldArchSite()) ? 0 : 1)
  }, 60_000)
})
