import { PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import * as diagnostics from '../../src/core/diagnostics'
import type { FarGroup } from '../../src/core/farGroup'
import type { Game, System } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { groveFloor } from '../../src/world/terrain/groveFernSites'
import { createForestWalker } from '../../src/world/creatures/bigfootAlpine'
import { createCast } from '../../src/world/creatures/cast'
import { GOLDEN_TROUT } from '../../src/world/creatures/goldenTrout'
import { MIRE_CAST } from '../../src/world/creatures/mireFauna'
import { lilySteps } from '../../src/world/creatures/mireFauna/waterLife'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

function stage(planet: 'alpine' | 'swamp') {
  const seed = canonicalSeed(planet)
  applyPlanet(planet, seed, { resetWorld: true, fresh: true, nameSeed: 1 })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  const sampler = new HeightSampler(data)
  const scene = new Scene(), camera = new PerspectiveCamera(), systems: System[] = []
  const game = { scene, camera, worldInView: false, landingSettled: true, isPaused: false,
    add: (s: System) => systems.push(s), remove() {} }
  const ctx = { data, sampler, game: game as unknown as Game, liquidHeightAt: () => 0 }
  const group = (name: string) => systems.flatMap(s => [...s.farGroups?.() ?? []]).find(g => g.name === name)!
  return { game, ctx, systems, group }
}

afterEach(() => {
  vi.restoreAllMocks()
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

function hold(group: FarGroup, asleep = false) {
  let finish = () => {}
  const meshes = group.leave((_meshes, ready) => { finish = ready; return () => {} }, asleep)
  expect(meshes.length).toBeGreaterThan(0)
  return finish
}

// A near landing, including over the seam, waits. If somebody reaches
// a distant animal early, it waits out of view and reports the fault once.
function keepsTheRule(group: FarGroup, camera: PerspectiveCamera, size: number,
  update: (t: number) => void, seen: () => boolean) {
  const near = camera.position.clone()
  near.x += size
  const far = near.clone()
  far.x += size / 2
  far.z += size / 2
  expect(group.unseenFrom([far])).toBe(true)
  expect(group.unseenFrom([far, near])).toBe(false)
  const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
  const finish = hold(group)
  expect(group.mayDraw(far)).toBe(false)
  expect(fault).not.toHaveBeenCalled()
  update(1)
  update(2)
  expect(seen()).toBe(false)
  expect(fault).toHaveBeenCalledOnce()
  finish()
  update(3)
  expect(seen()).toBe(true)
}

it('keeps the trout link while bodies made under cover wait for the coat', async () => {
  const { game, ctx, group, systems } = stage('alpine')
  const forest = forestOccupancy(ctx.data), water = faunaGround(ctx.sampler, seaLevel()).stillWater
  const cast = createCast({ ...ctx, stillWater: water, liquidHeightAt: water,
    clear: (x, z, r) => !forest.overlaps(x, z, r) }, [GOLDEN_TROUT])!
  try {
    const trout = group('Golden trout')
    const finish = hold(trout)
    const { x, y, z } = cast.whereabouts('golden-trout', 0)!
    game.camera.position.set(x, y + 1, z)
    const warm = systems.find(s => s.warmCpuDuringBatch)!
    const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
    await warm.warmCpuDuringBatch!(async () => {})
    expect([...warm.precompileMeshes!()]).toHaveLength(0)
    expect(fault).toHaveBeenCalledOnce()
    finish()
    fault.mockRestore()
    keepsTheRule(trout, game.camera, ctx.data.size, t => cast.update(t),
      () => game.scene.children.some(m => m.userData.articulatedFauna && m.visible))
  } finally { cast.dispose() }
})

it('keeps both lily links and draws the school only with its shaders', () => {
  const { game, ctx, group } = stage('swamp')
  const lilies = drain(lilySteps(ctx))
  try {
    lilies.bodies.now()
    const { x, z, water } = lilies.pools[0].p
    game.camera.position.set(x, water, z)
    const top = game.scene.getObjectByName('Among the lilies')!
    keepsTheRule(group('Mire lily pools'), game.camera, ctx.data.size, lilies.update, () => top.visible)
    for (const name of ['glow-shrimp', 'archerfish']) expect(lilies.whereabouts(name)).toBeDefined()
  } finally { lilies.dispose() }
})

it('waits for the frog coat and light together, including between hops', () => {
  const { game, ctx, group } = stage('swamp')
  const family = drain(MIRE_CAST.create(ctx))
  try {
    const { x, y, z } = family.plan!.frogs[0]
    game.camera.position.set(x, y + 1, z)
    keepsTheRule(group('Mire tree frogs'), game.camera, ctx.data.size, family.update,
      () => family.roots.some(root => root.name.startsWith('Tree frog') && root.visible))
  } finally { family.dispose() }
})

it('keeps a site found in play private until the hollow can be drawn', async () => {
  const { game, ctx, group } = stage('alpine')
  const walker = createForestWalker({ ...ctx, liquidHeightAt: faunaGround(ctx.sampler, seaLevel()).stillWater })
  try {
    const hollow = group('Bigfoot hollow')
    game.camera.position.set(-833, 10, 393)
    expect(hollow.unseenFrom([game.camera.position])).toBe(true)
    expect(hollow.from([game.camera.position])).toBe(Number.MAX_VALUE)
    const finish = hold(hollow, true)
    game.worldInView = true
    game.landingSettled = false
    walker.update(.5)
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(walker.trail).toBeUndefined()
    game.landingSettled = true
    walker.update(1)
    await vi.waitFor(() => expect(walker.trail).toBeDefined(), { timeout: 6000 })
    const { log } = walker.walker!.day!.site
    game.camera.position.set(log.x + 90, log.y + 3, log.z)
    game.camera.lookAt(log.x, log.y, log.z)
    game.camera.updateMatrixWorld()
    const issue = vi.spyOn(diagnostics, 'recordEntryWarmIssue')
    // Start work after the first landing, then hand back the controls.
    // The second pause must stop scheduled slices too, with no partial site.
    const day = walker.walker!.day!
    const clearing = game.scene.getObjectByName('Redwood hollow')!
    vi.useFakeTimers()
    try {
      walker.update(2)
      const work = walker.house.stage(day.site,day)
      expect(work.steps().next().done).toBe(false)
      game.landingSettled = false
      await vi.advanceTimersByTimeAsync(50)
      walker.update(2.1)
      expect(work.done).toBe(false)
      expect(clearing.visible).toBe(false)
      expect(groveFloor(ctx.data)).toBeUndefined()
      expect(walker.house.obstacles).toBeUndefined()
      game.landingSettled = true
      await vi.advanceTimersByTimeAsync(100)
      expect(work.done).toBe(true)
    } finally { vi.useRealTimers() }
    expect(issue).not.toHaveBeenCalled()
    expect(walker.home).toBeUndefined()
    expect(walker.house.obstacles).toBeUndefined()
    expect(walker.whereabouts('bigfoot-home', 2)).toBeUndefined()
    finish()
    walker.update(2.5)
    expect(walker.home).toBeUndefined()
    expect(walker.house.obstacles).toBeUndefined()
    expect(game.scene.getObjectByName('Redwood hollow')!.visible).toBe(false)
    game.camera.lookAt(log.x + 180, log.y, log.z)
    game.camera.updateMatrixWorld()
    walker.update(3)
    expect(walker.home?.log).toBe(log)
    expect(hollow.unseenFrom([log])).toBe(false)
    expect(walker.whereabouts('bigfoot-home', 3)).toBeDefined()
  } finally { walker.dispose() }
})

it('waits for the approach and warms one hollow mesh at a time, distant view first', async () => {
  const { game, ctx, systems } = stage('alpine')
  const walker = createForestWalker({ ...ctx, liquidHeightAt: faunaGround(ctx.sampler, seaLevel()).stillWater })
  const eye = game.camera.position
  const asked: string[] = []
  let finish = () => {}
  try {
    eye.set(-833, 10, 393)
    const groups = systems.flatMap(s => [...s.farGroups?.() ?? []])
    for (const group of groups) {
      expect(group.unseenFrom([eye])).toBe(true)
      group.leave((meshes, ready) => {
        asked.push(...meshes.map(m => m.name))
        finish = ready
        return () => {}
      }, group.from([eye]) === Number.MAX_VALUE)
    }
    game.worldInView = true
    walker.update(1)
    await vi.waitFor(() => expect(walker.trail).toBeDefined(), { timeout: 6000 })
    const day = walker.walker!.day!
    const { log } = day.site
    walker.house.stage(day.site,day).now()
    eye.set(log.x + 601, log.y, log.z)
    walker.update(2)
    expect(asked).toEqual([])
    vi.useFakeTimers()
    try {
      eye.x = log.x + 599
      walker.update(3)
      expect(asked).toEqual(['Redwood clearing'])
      eye.x = log.x + 700
      walker.update(4)
      eye.x = log.x + 560
      walker.update(5)
      expect(asked).toHaveLength(1)
      expect(walker.home).toBeUndefined()
      finish()
      walker.update(6)
      expect(walker.home?.log).toBe(log)
      eye.x = log.x + 45
      game.camera.lookAt(log.x, log.y, log.z)
      game.camera.updateMatrixWorld()
      const clearing = game.scene.getObjectByName('Redwood hollow')!
      for (let i = 1; i < groups.length; i++) {
        await vi.advanceTimersByTimeAsync(999)
        walker.update(6 + i - .001)
        expect(asked).toHaveLength(i)
        expect(clearing.visible).toBe(true)
        expect(clearing.getObjectByName('Redwood base')!.visible)
          .toBe(clearing.getObjectByName('Redwood base interior')!.visible)
        if (i < 3) expect(clearing.getObjectByName('Redwood clearing')!.visible).toBe(true)
        await vi.advanceTimersByTimeAsync(1)
        walker.update(6 + i)
        expect(asked).toHaveLength(i + 1)
        finish()
        walker.update(6 + i)
      }
      expect(new Set(asked).size).toBe([...walker.house.warm()].length)
      expect(clearing.getObjectByName('Redwood base')!.visible).toBe(true)
    } finally { vi.useRealTimers() }
  } finally { walker.dispose() }
}, 15000)
