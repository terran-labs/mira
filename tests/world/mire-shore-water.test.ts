import * as T from 'three/webgpu'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { params, worldLavaAltitude, worldSeed } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, seaSettled, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { stem } from '../../src/world/terrain/mireFlora/sites'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createStarBlooms } from '../../src/world/terrain/starBloom/StarBlooms'
import { sharedTerrain } from './sharedTerrain'

/**
 * Bugs caught: somebody moves the water of the Mire. The host keeps the plants of the old level, so the star-blooms stand
 * under water and the pads vanish, while a friend who joins afterwards gets another forest and drives through trees that
 * the host sees.
 */
let clock = 100
beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  snapSeaLevel(); setSeaClock(); vi.restoreAllMocks()
})

function build() {
  const systems: System[] = []
  const game = {
    scene: new T.Scene(), camera: new T.PerspectiveCamera(60, 1, .1, 20000), world: createWorld(9.81), canvas: {}, input: { state: emptyInput() },
    renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, coveredIdle: false, worldDrawDue: () => false,
    add<S extends System>(s: S) { systems.push(s); return s },
    remove(s: System) { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1); s.dispose?.() },
  } as unknown as Game
  return { terrain: new ProceduralTerrain(game, worldSeed.value), systems }
}

const at = ({ x, y, z }: { x: number; y: number; z: number }) => [x, y, z]
/** What grows there now. The plants come with the next picture, so ask for one first. */
async function planted({ terrain, systems }: ReturnType<typeof build>) {
  for (const s of systems) (s as { prepareCoveredDraw?: () => void }).prepareCoveredDraw?.()
  const flora = terrain['mireFlora']
  await vi.waitUntil(() => flora['grove'], { timeout: 20_000 })
  const grove = flora['grove']!, blooms = terrain['starBlooms']!
  const plants = grove.sites.map(({ kind, scale, yaw, floating, ...p }) => ({ kind, scale, yaw, floating, at: at(p) }))
  return {
    trees: plants.filter(p => !p.floating),
    lobes: grove.cups!.items.map(({ p }) => ({ kind: p.kind, at: at(p) })),
    mushrooms: terrain['grottos'].layout().flatMap(g => g.plants.map(at)),
    pads: plants.filter(p => p.floating),
    blooms: blooms.sites.map(p => ({ scale: p.scale, yaw: p.yaw, at: at(p) })),
    animals: terrain['faunaSea'],
  }
}

it('keeps every tree of the Mire where it stands, and gives a player who was there and one who joins the same shore', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 25, 11))
  setSeaClock(() => clock)
  applyPlanet('swamp', 1); snapSeaLevel()
  const host = build(), before = await planted(host)
  for (const some of [before.trees, before.lobes, before.mushrooms, before.pads, before.blooms]) expect(some.length).toBeGreaterThan(0)
  for (const level of [2, -1]) {
    params.set(worldLavaAltitude.def.id, level)
    clock += 10
    expect(seaSettled()).toBe(true)
    expect(seaLevel()).toBe(level)
    const there = await planted(host), guest = build(), joined = await planted(guest)
    guest.terrain.dispose()
    expect(joined).toEqual(there)
    const { trees, lobes, mushrooms, pads, blooms } = there
    expect({ trees, lobes, mushrooms }).toEqual({ trees: before.trees, lobes: before.lobes, mushrooms: before.mushrooms })
    expect(pads.length).toBeGreaterThan(0)
    expect(blooms.length).toBeGreaterThan(0)
    const { size } = host.terrain.data
    for (const b of blooms) {
      expect(host.terrain['plantWaterAt'](b.at[0], b.at[2]) - b.at[1]).toBeLessThan(.8)
      for (const p of trees) expect(wrapDistance(b.at[0], b.at[2], p.at[0], p.at[2], size)).toBeGreaterThan(stem(p.kind, p.scale))
    }
  }
  params.set(worldLavaAltitude.def.id, 0)
  clock += 10
  expect(seaSettled()).toBe(true)
  expect(await planted(host)).toEqual(before)
  host.terrain.dispose()
}, 120_000)

it('lets a vehicle drive out of a star-bloom that came up under it, and is solid after that', () => {
  applyPlanet('swamp', 1); snapSeaLevel()
  const sampler = new HeightSampler(sharedTerrain(1, currentTerrainSettings()))
  const world = createWorld(9.81), car = { x: 0, z: 0 }
  const blooms = (parked?: (x: number, z: number, radius: number) => boolean) =>
    createStarBlooms(new T.Scene(), sampler, () => 0, [], () => new T.Texture(), world, parked)!
  const open = blooms(), p = open.sites[0]
  const solid = (b: typeof open) => {
    let met = false
    b.physics.syncColliders(p.x, p.z)
    b.physics.forEachSolidTrunkNear(p.x, p.z, .1, () => { met = true })
    return met
  }
  expect(solid(open)).toBe(true)
  open.dispose()
  Object.assign(car, { x: p.x + 2, z: p.z })
  const under = blooms((x, z, radius) => Math.hypot(x - car.x, z - car.z) < radius)
  // It stands there for everybody, but does not hold the car.
  expect(under.sites.map(at)).toEqual(open.sites.map(at))
  expect(solid(under)).toBe(false)
  under.update(.016, p, { x: car.x, y: 0, z: car.z }, 1)
  expect(solid(under)).toBe(false)
  car.x += 40
  under.update(.016, p, { x: car.x, y: 0, z: car.z }, 1)
  expect(solid(under)).toBe(true)
  // Driving back does not make it soft again.
  car.x -= 40
  under.update(.016, p, { x: car.x, y: 0, z: car.z }, 1)
  expect(solid(under)).toBe(true)
  under.dispose()
  world.free()
})
