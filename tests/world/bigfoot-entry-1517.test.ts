import { expect, it, vi } from 'vitest'
import { type BufferGeometry, PerspectiveCamera, Scene } from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { flashSwitches } from '../../src/core/flashSwitches'
import { createForestWalker } from '../../src/world/creatures/bigfootAlpine'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel, seaLevel } from '../../src/world/seaLevel'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createWorld, initPhysics } from '../../src/core/physics'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { groveFloor } from '../../src/world/terrain/groveFernSites'
import { sharedTerrain } from './sharedTerrain'


function alpine() {
  const seed = 373048
  applyPlanet('alpine', seed, { fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  applyRealHoleOpenings(data)
  return data
}

// A stand-in with a different vertex layout makes the renderer ask for
// a new pipeline when the first actual mesh is drawn.
function layout(geometry: BufferGeometry) {
  return {
    index: geometry.index?.array.constructor.name,
    attributes: Object.entries(geometry.attributes).map(([name, a]) =>
      [name, a.itemSize, a.normalized, a.array.constructor.name]),
  }
}

it('shows the whole clearing on the first frame from the link and on return without the link', async () => {
  await initPhysics()
  const data = alpine(), sampler = new HeightSampler(data)
  const world = createWorld(0), camera = new PerspectiveCamera(60, 1.6, .1, 500)
  const systems = new Set<System>()
  const game = { scene: new Scene(), camera, world, isPaused: false, worldInView: false,
    add: systems.add.bind(systems), remove: systems.delete.bind(systems) }
  const ctx = { game: game as unknown as Game, data, sampler, liquidHeightAt: faunaGround(sampler, seaLevel()).stillWater }
  const previous = flashSwitches.meet
  try {
    for (const meet of ['bigfoot-home', '']) {
      flashSwitches.meet = meet
      game.worldInView = false
      const actor = createForestWalker(ctx)
      try {
        if (meet) {
          const { eye, aim } = actor.whereabouts(meet, 0)!.about!().view!
          camera.position.set(eye.x, eye.y, eye.z)
          camera.lookAt(aim.x, aim.y, aim.z)
          camera.updateMatrixWorld()
        }
        const parts = [...actor.house.warm()]
        const warmed = parts.map(m => layout(m.geometry))
        for (const system of systems) {
          for (const group of system.farGroups?.() ?? []) {
            if (group.name === 'Bigfoot hollow') expect(group.unseenFrom([camera.position])).toBe(false)
          }
          await system.warmCpuDuringBatch?.(async () => {})
        }
        game.worldInView = true
        actor.update(1)
        const hollow = game.scene.getObjectByName('Redwood hollow')!
        expect(hollow.visible).toBe(true)
        expect(hollow.getObjectByName('Fire hollow')!.visible).toBe(true)
        expect(actor.house.obstacles?.length).toBeGreaterThan(0)
        expect(groveFloor(data)).toBeDefined()
        expect(actor.home?.hollow).toBeDefined()
        expect(parts.filter(m => m.visible).every(m => m.geometry.getAttribute('position').count > 3)).toBe(true)
        expect(parts.map(m => layout(m.geometry))).toEqual(warmed)
        // A neighbouring stroke invalidates his walk but leaves the tree standing.
        const log = actor.home!.log
        actor.reseat(ctx)
        expect(hollow.visible).toBe(true)
        let t = 1, gap = false
        await vi.waitFor(() => {
          actor.update(t += .05)
          if (!hollow.visible || !actor.house.obstacles?.length || !groveFloor(data)) gap = true
          expect(actor.home?.log).toBeDefined()
          expect(actor.home!.log).not.toBe(log)
        }, { timeout: 9000 })
        expect(gap).toBe(false)
      } finally {
        actor.dispose()
        expect(groveFloor(data)).toBeUndefined()
      }
    }
  } finally {
    world.free()
    flashSwitches.meet = previous
  }
}, 30000)
