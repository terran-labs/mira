import { expect, it, vi } from 'vitest'
import { type BufferGeometry, PerspectiveCamera, Scene } from 'three/webgpu'
import type { Game, System } from '../../src/core/Game'
import { flashSwitches } from '../../src/core/flashSwitches'
import { createForestWalker } from '../../src/world/creatures/bigfootAlpine'
import { meetThrough, meetView, type MeetGround } from '../../src/world/creatures/meet'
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
        const log = actor.home!.log
        if (meet) {
          const up = { x: 0, y: 1, z: 0 }
          const ground: MeetGround = {
            heightAt: (x, z) => sampler.heightAt(x, z), liquidHeightAt: ctx.liquidHeightAt, size: data.size,
            upAt: (x, z) => sampler.normalAt(x, z, up).y, lavaAt: () => false,
          }
          const view = actor.whereabouts(meet, 0)!.about!().view!
          const door = actor.home!.hollow!, rest = actor.trail!.group.stops[0]
          const wide = meetView(view, [door], ground, camera.aspect)
          expect(wide?.pose).toBeDefined()
          expect(wide).toEqual(meetView({ ...view, portrait: undefined }, [door], ground, camera.aspect))
          const aspect = 390 / 844, pose = meetView(view, [door], ground, aspect)!.pose!
          const inFrame = (x: number, z: number, height: number) => {
            const p = meetThrough(pose, x, ground.heightAt(x, z) + height, z, aspect, data.size)
            expect(p.ahead > 0 && p.at > 0 && p.at < 1 && p.up > 0 && p.up < 1, JSON.stringify(p)).toBe(true)
          }
          // Both ends of the knocking log, including the outside of the bark.
          for (const end of [-1.36, 1.36]) for (const side of [-.55, .55])
            inFrame(log.x + log.dz * end + log.dx * side, log.z - log.dx * end + log.dz * side, .4)
          for (const body of [door, rest]) for (const height of [0, 3.4]) inFrame(body.x, body.z, height)
        }
        // A neighbouring stroke invalidates his walk but leaves the tree standing.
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
