import * as THREE from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDistance } from '../../shared/wrap'
import type { FarGroup } from '../../src/core/farGroup'
import type { Game, System } from '../../src/core/Game'
import { entryFarAway, qualityProfile } from '../../src/core/quality'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { createIceFauna } from '../../src/world/creatures/iceFauna'
import { atBank } from '../../src/world/creatures/obsidianFauna/fireBirds'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { lowestHeight, setWorldLowest, updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { mountFloes } from '../../src/world/terrain/floes/mount'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

// The bugs this file would catch (#1477): animals and ice floes whose shaders the entry leaves for later although somebody stands
// beside them, that show before those shaders are there, or that stay away from a player who has reached them.

const NOW = 1_800_000_000
type Spot = { x: number; z: number }

function stage() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), systems: System[] = []
  const quality = { isUltraCapturing: false, preparePostChange: vi.fn() }
  const game = { scene, camera, quality, backend: 'webgpu', worldInView: true, isPaused: false, isApplyingQuality: false,
    add: (system: System) => { systems.push(system) }, remove() {} } as unknown as Game
  return { scene, camera, systems, quality, game, group: (name: string) => (systems.flatMap(s => [...s.farGroups?.() ?? []]) as FarGroup[]).find(g => g.name === name)! }
}

/** Some place on the map from where the group may be left for later. */
function farFrom(group: FarGroup, size: number): Spot | undefined {
  for (let i = 0; i < 1024; i++) {
    const at = { x: (i % 32 / 32 - .5) * size, y: 20, z: (Math.floor(i / 32) / 32 - .5) * size }
    if (group.unseenFrom([at])) return at
  }
}

/** Left for later from afar, in the picture only once built. Beside a player too soon, what one can hit or stand on is there and all else waits; both are logged. */
function keepsTheRule(group: FarGroup, home: Spot & { y: number }, size: number, seen: () => boolean, standAt: (at: Spot & { y: number }) => void, early: 'there' | 'hidden' = 'there') {
  const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
  const far = farFrom(group, size)
  expect(far, `${group.name}: some landing is far enough`).toBeDefined()
  expect(wrapDistance(far!.x, far!.z, home.x, home.z, size)).toBeGreaterThanOrEqual(entryFarAway.value - 100)
  expect(group.unseenFrom([{ ...far!, y: 20 }, home]), `${group.name}: a vehicle stands beside it`).toBe(false)
  let built = () => {}
  expect(group.leave((_meshes, ready) => { built = ready; return () => {} }).length).toBeGreaterThan(0)
  expect(group.mayDraw({ ...far!, y: 20 }), `${group.name}: before its shaders`).toBe(false)
  built()
  standAt(home)
  expect(seen(), `${group.name}: built, and somebody is there`).toBe(true)
  expect(fault).not.toHaveBeenCalled()
  group.leave((_meshes, ready) => { built = ready; return () => {} })
  standAt(home)
  expect(seen(), `${group.name}: a player is beside it too soon`).toBe(early === 'there')
  expect(fault).toHaveBeenCalledOnce()
  built()
  standAt(home)
  expect(seen(), `${group.name}: a moment later`).toBe(true)
}

afterEach(() => {
  vi.restoreAllMocks()
  setDayClock(() => Date.now() / 1000)
  setSeaLeads(false, () => Infinity, null)
  setWorldLowest(0)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it('leaves the small life under the ice, the seals\' polished ice and the walruses for later only where nobody can see them', async () => {
  applyPlanet('ice', 526290)
  snapSeaLevel()
  const data = sharedTerrain(526290, currentTerrainSettings()), sampler = new HeightSampler(data), keeper = new LeadKeeper()
  keeper.sync(data, 1, true)
  setSeaLeads(true, (x, z) => leadEdgeAt(keeper.plan, x, z), null, keeper.plan)
  setDayClock(() => NOW)
  const { scene, camera, systems, game, group } = stage()
  const fauna = createIceFauna({ game, data, sampler })
  let seconds = 0
  const standAt = (at: Spot & { y: number }) => {
    camera.position.set(at.x, at.y, at.z)
    camera.updateMatrixWorld(true)
    fauna.update(++seconds)
  }
  try {
    for (const system of systems) await system.warmCpuDuringBatch?.(async () => {})
    standAt({ x: 0, y: 1e4, z: 0 })
    const angel = fauna.animals().find(a => a.name.startsWith('Sea angel'))!
    keepsTheRule(group('Glacial small life'), angel, data.size, () => fauna.animals().some(a => a.name.startsWith('Sea angel') && a.shown), standAt, 'hidden')
    vi.restoreAllMocks()
    const which = fauna.plan().seals.findIndex(seal => seal.haulOut)
    expect(which, 'a seal rests beside open water').toBeGreaterThanOrEqual(0)
    // The seal lies on the frozen sea, far above the ground under it.
    const track = scene.getObjectByName('Seal trail')!, seal = fauna.whereabouts('seal', NOW)!
    keepsTheRule(group('Seal trail'), { x: seal.x, y: seal.y + 3, z: seal.z }, data.size, () => track.visible, standAt, 'hidden')
    vi.restoreAllMocks()
    // Their belly prints wear the shader of the seals' polished ice, so an entry that asks for them early has not left that one for later.
    const walruses = group('Walruses'), bank = fauna.walrusHome()!
    expect(walruses.leave(() => () => {}).filter(mesh => mesh.name === 'Wet belly print')).toHaveLength(2)
    walruses.dispose()
    keepsTheRule(walruses, { x: bank.x, y: bank.sea + 3, z: bank.z }, data.size, () => fauna.animals().some(a => a.name.startsWith('Walrus') && a.shown), standAt)
  } finally { fauna.dispose() }
})

it('leaves the ice floes for later only where the planet hides every one of them', () => {
  applyPlanet('ice', 526290)
  snapSeaLevel()
  const data = sharedTerrain(526290, currentTerrainSettings()), keeper = new LeadKeeper()
  keeper.sync(data, 1, true)
  setSeaLeads(true, (x, z) => leadEdgeAt(keeper.plan, x, z), null, keeper.plan)
  const { scene, camera, systems, game, group } = stage()
  const system = mountFloes(game, { leads: () => keeper.plan, seed: () => 526290, data: () => data, riders: () => [] }), { floes } = system
  systems.push(system)
  const shown = () => scene.children.some(mesh => mesh.name.startsWith('ice-floes') && mesh.visible)
  const standAt = (at: Spot & { y: number }) => {
    camera.position.set(at.x, at.y, at.z)
    updateCurve(camera.position, data.size)
    system.renderUpdate!(0, 0)
  }
  try {
    expect([...system.precompileMeshes!()].length).toBeGreaterThan(0)
    const slab = floes.arrival()!, home = { x: slab.x, y: slab.y + 3, z: slab.z }
    // What the entry is told about a landing: never hidden when a frame there draws one, from a driver's seat and from the
    // air, and in a driver's seat exactly what that frame draws.
    const said = new Set<boolean>(), lowest = lowestHeight(data.heights)
    setWorldLowest(lowest)
    for (const above of [3, 60, 300]) for (let i = 0; i < 256; i++) {
      const at = { x: (i % 16 / 16 - .5) * data.size, y: home.y + above, z: (Math.floor(i / 16) / 16 - .5) * data.size }
      standAt(at)
      const told = floes.drawnFrom(at, lowest), where = `${at.x}, ${at.y}, ${at.z}`
      if (above === 3) { expect(told, where).toBe(shown()); said.add(told) } else if (shown()) expect(told, where).toBe(true)
      // The same answer when the last frame showed another planet, half as large and with no ground below 0: a change of world.
      updateCurve(camera.position, data.size / 2)
      setWorldLowest(0)
      expect(floes.drawnFrom(at, lowest), `${where}, after a smaller planet`).toBe(told)
      expect(group('Ice floes').unseenFrom([at]) && told, where).toBe(false)
      setWorldLowest(lowest)
    }
    expect(said.size, 'some places see slabs and some do not').toBe(2)
    standAt(home)
    keepsTheRule(group('Ice floes'), home, data.size, shown, standAt)
    console.info(`metres to the nearest slab from the start: ${floes.awayFrom({ x: 0, z: 0 }).toFixed(0)}`)
  } finally { system.dispose!() }
})

it('leaves the bears\' fishing holes for later only where nobody can see them', () => {
  const glacial = planetById('ice')!, data = sharedTerrain(canonicalSeed(glacial.id), settingsForRecipe(glacial), { sealed: true }), sampler = new HeightSampler(data)
  setDayClock(() => NOW)
  const { scene, camera, game, group } = stage()
  const residents = createGlacialResidents({ game, data, sampler, liquidHeightAt: () => 0 })
  let seconds = 0
  try {
    const hole = scene.getObjectByName('Fishing hole')!
    expect(hole, 'a bear group fishes here').toBeDefined()
    keepsTheRule(group('Fishing holes'), hole.position.clone().setY(hole.position.y + 3), data.size, () => hole.visible, at => {
      camera.position.copy(at as THREE.Vector3)
      residents.update(++seconds)
    })
  } finally { residents.dispose() }
})

it('stages glass wings for a phone dive across the bank even when both ends are out of sight', () => {
  const profile = qualityProfile.value, range = faunaRange.value
  const size = 2048, bank = { x: 0, z: 0, hx: 1, hz: 0, phase: 0, warmth: 1, shore: 12 }
  const { camera, game, group } = stage()
  qualityProfile.value = 1
  faunaRange.value = .6
  camera.position.set(86, 2, 0)
  const birds = atBank({ game, sampler: { heightAt: () => 0 }, liquidHeightAt: () => -10, data: { seed: 982014, size } } as unknown as WorldFaunaContext, bank)
  try {
    const far = group('Fire glass birds')
    expect(far.unseenFrom([camera.position])).toBe(true)
    game.arrivalView = { top: new THREE.Vector3(-86, 10, 0), end: camera.position, startFov: 60, endFov: 60 }
    expect(far.unseenFrom([camera.position])).toBe(false)
    game.arrivalView = undefined
    expect(far.leave(() => () => {}).map(mesh => mesh.name)).toEqual(['Wildlife glass warm-up'])
  } finally {
    birds.dispose()
    qualityProfile.value = profile
    faunaRange.value = range
  }
})

it('keeps approaching glass birds hidden without a cover or a whole build until their shaders arrive', () => {
  const size = 2048, bank = { x: size / 2 - 3, z: 0, hx: 1, hz: 0, phase: 0, warmth: 1, shore: 12 }
  const { camera, quality, game, group } = stage()
  const birds = atBank({ game, sampler: { heightAt: () => 0 }, liquidHeightAt: () => -10, data: { seed: 982014, size } } as unknown as WorldFaunaContext, bank)
  try {
    const far = group('Fire glass birds')
    const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cancel = vi.fn()
    let ready!: () => void
    far.leave((_meshes, done) => { ready = done; return cancel })
    const sight = 160 * faunaRange.value
    camera.position.set(bank.x - 25 - sight * .75, 2, 0)
    expect(far.unseenFrom([camera.position])).toBe(false)
    birds.update(0)
    expect(birds.skins.top.visible).toBe(false)
    expect(birds.skins.bodies.done).toBe(false)
    expect(far.reach([camera.position])).toBeCloseTo(sight * .25)
    expect(cancel).not.toHaveBeenCalled()
    ready()
    birds.update(.1)
    expect(birds.skins.top.visible).toBe(true)
    expect(quality.preparePostChange).not.toHaveBeenCalled()
    expect(fault).not.toHaveBeenCalled()
  } finally { birds.dispose() }
})

it('shows Fire\'s glass birds without a cover once their shaders have come, and never before', () => {
  const size = 2048, bank = { x: size / 2 - 3, z: 0, hx: 1, hz: 0, phase: 0, warmth: 1, shore: 12 }
  const { camera, quality, game, group } = stage()
  const birds = atBank({ game, sampler: { heightAt: () => 0 }, liquidHeightAt: () => -10, data: { seed: 982014, size } } as unknown as WorldFaunaContext, bank)
  try {
    birds.skins.bodies.now()
    const far = group('Fire glass birds')
    // Over the seam: the near image of the bank counts.
    expect(far.unseenFrom([new THREE.Vector3(-size / 2 + 40, 2, 0)])).toBe(false)
    const reach = 160 * faunaRange.value + 26
    expect(far.unseenFrom([new THREE.Vector3(bank.x - Math.max(reach, entryFarAway.value + 26), 2, 0)])).toBe(true)
    let built = () => {}
    far.leave((_meshes, ready) => { built = ready; return () => {} })
    camera.position.set(bank.x - 146, 2, 0)
    birds.update(0)
    expect(birds.skins.top.visible, 'still to come').toBe(false)
    built()
    camera.position.set(bank.x - 20, 2, 0)
    birds.update(.1)
    expect(birds.skins.top.visible, 'there').toBe(true)
    expect(quality.preparePostChange, 'no cover comes over the game').not.toHaveBeenCalled()
    // Reached too soon after a second entry: that is logged.
    const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
    far.leave(() => () => {})
    birds.update(.2)
    expect(fault).toHaveBeenCalledOnce()
  } finally { birds.dispose() }
})
