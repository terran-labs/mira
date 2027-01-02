/**
 * A crossing into Alpine (#993): the animals, birds, seams and trails in sight of the ring's exit are whole before its
 * picture gives way, and nothing of theirs is made in one go under a driver. All this while the camera stands elsewhere:
 * behind the picture it may still be in the world that is being left.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import type { Game, System } from '../../src/core/Game'
import type { SliceStep } from '../../src/core/sliced'
import { faunaRange } from '../../shared/faunaParams'
import { EXIT_ROOM, comesOutAt } from '../../src/world/comingOut'
import { createWorldFauna, faunaFrameOf, worldFaunaSteps, type WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { mountainGoatSteps } from '../../src/world/creatures/worldFauna/goats'
import { ALPINE_SKY_FAMILY, createAlpineSky } from '../../src/world/creatures/skyFauna/alpineSky'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { GoatTrails } from '../../src/world/terrain/goatTrails/GoatTrails'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const NOW = 1_800_000_000

/** Alpine behind a crossing's picture: the world is in view as far as the game knows, and the landing has not settled. */
function alpine() {
  applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  setDayClock(() => NOW)
  const data = sharedTerrain(373048, currentTerrainSettings(), { sealed: true }), sampler = new HeightSampler(data)
  const ground = faunaGround(sampler, seaLevel()), forest = forestOccupancy(data)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), systems: System[] = []
  const game = {
    backend: 'webgpu', scene, camera, worldInView: true, landingSettled: false, isPaused: false, isApplyingQuality: false,
    quality: { isUltraCapturing: false, preparePostChange() {} }, pendingResumes: () => [],
    add(system: System) { systems.push(system) },
    remove(system: System) { const i = systems.indexOf(system); if (i >= 0) systems.splice(i, 1) },
    warmHiddenMeshes: () => () => {},
  } as unknown as Game
  const ctx: WorldFaunaContext = {
    game, data, sampler, clear: (x, z, r) => !forest.overlaps(x, z, r),
    stillWater: ground.stillWater, liquidHeightAt: ground.stillWater, grassy: ground.grassy,
  }
  const stand = (x: number, z: number, y = sampler.heightAt(x, z)) => ({ x, y, z })
  const lookFrom = (at: { x: number; y: number; z: number }) => { camera.position.copy(at as THREE.Vector3); camera.updateMatrixWorld(true) }
  const away = (at: { x: number; z: number }) => ({ x: at.x + data.size * .45, y: 400, z: at.z + data.size * .45 })
  return { ctx, data, sampler, scene, camera, systems, stand, lookFrom, away }
}

const skins = (root: THREE.Object3D) => {
  let n = 0
  root.traverse(o => { if (o instanceof THREE.SkinnedMesh && !o.name.includes('warm-up')) n++ })
  return n
}

/** Runs it to its end, and how many turns the page got on the way. */
function pieces<T>(job: Generator<SliceStep, T>): { made: T; turns: number } {
  for (let turns = 0; ; turns++) {
    const step = job.next()
    if (step.done) return { made: step.value, turns }
  }
}

afterEach(() => {
  comesOutAt(null)
  setDayClock(() => Date.now() / 1000)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

describe('a crossing into Alpine', () => {
  it('has the valley and the sky at its exit whole, and leaves what is far from it for later', () => {
    const { ctx, data, sampler, scene, stand, lookFrom, away } = alpine()
    const { lake } = faunaFrameOf(data, sampler), valley = stand(lake.centre.x, lake.centre.z)
    const probe = createAlpineSky(ctx), eagle = probe.whereabouts!('golden-eagle', NOW)!
    probe.dispose()
    for (const [exit, make] of [[valley, createWorldFauna], [eagle, createAlpineSky]] as const) {
      lookFrom(away(exit))
      comesOutAt(exit)
      const near = make(ctx)!, whole = skins(scene)
      expect(whole).toBeGreaterThan(0)
      // The picture gives way: nothing was left for the first frames in sight.
      comesOutAt(null)
      lookFrom(exit)
      near.update(.1)
      expect(skins(scene)).toBe(whole)
      near.dispose()

      // The old world's camera stands where these animals are. Nobody comes out there.
      comesOutAt(away(exit))
      const far = make(ctx)!
      far.update(.1)
      expect(skins(scene)).toBe(0)
      far.dispose()
    }
  }, 120_000)

  it('has the goats beside its exit, their seam and their trail whole, a piece at a time', () => {
    const { ctx, sampler, scene, camera, stand, lookFrom, away } = alpine()
    const goats = pieces(mountainGoatSteps(ctx)).made, home = goats.bands().homes[0], exit = stand(home.x, home.z)
    const trails = new GoatTrails(scene, sampler, { at: () => 0, sun: new THREE.Vector3(0, 1, 0) })
    try {
      lookFrom(away(exit))
      comesOutAt(exit)
      trails.update(goats.bands(), camera, false)
      goats.update(.1)
      expect(goats.seams.size, 'not asked for by the camera').toBe(0)
      expect(pieces(goats.seamSteps(exit.x, exit.z)).turns).toBeGreaterThan(5)
      expect(pieces(trails.entrySteps(exit, goats)).turns).toBeGreaterThan(5)
      trails.wearSeams(goats)
      expect(goats.seams.size).toBe(1)
      const drawn = trails.triangles()
      expect(drawn).toBeGreaterThan(0)
      comesOutAt(null)
      lookFrom(exit)
      goats.update(.2)
      trails.update(goats.bands(), camera, true)
      trails.wearSeams(goats)
      expect(goats.seams.size).toBe(1)
      expect(trails.triangles()).toBe(drawn)
    } finally { trails.dispose(); goats.dispose() }

    // Just out of sight of it is near enough: a driver let go early is there before the next job would be done.
    const beside = pieces(mountainGoatSteps(ctx)).made, { homes, sight } = beside.bands()
    try {
      const out = Math.min(220 * faunaRange.value, sight[0]) + homes[0].radius + EXIT_ROOM / 2
      comesOutAt(stand(homes[0].x + out, homes[0].z))
      pieces(beside.seamSteps(homes[0].x + out, homes[0].z))
      expect(beside.seams.size).toBeGreaterThan(0)
    } finally { beside.dispose() }
  }, 120_000)

  it('leaves nothing behind when it is broken off', () => {
    const { ctx, data, sampler, scene, systems, stand } = alpine()
    const { lake } = faunaFrameOf(data, sampler)
    const probe = createAlpineSky(ctx), eagle = probe.whereabouts!('golden-eagle', NOW)!
    probe.dispose()
    const before = scene.children.length
    for (const [exit, job] of [
      [stand(lake.centre.x, lake.centre.z), () => worldFaunaSteps(ctx)], [eagle, () => ALPINE_SKY_FAMILY.create(ctx)],
    ] as const) {
      comesOutAt(exit)
      const making = job() as Generator<SliceStep, unknown>
      while (scene.children.length === before) if (making.next().done) throw Error('whole before it could be broken off')
      for (let i = 0; i < 20; i++) if (making.next().done) throw Error('whole before it could be broken off')
      making.return(undefined)
      expect(scene.children.length).toBe(before)
      expect(systems).toHaveLength(0)
    }
  }, 120_000)
})
