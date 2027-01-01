/** A sea-level drag used to search the whole ocean on every input. Exercise both users of
 * the shark routes, the floor and the live physics together, with the real Tropic bed. */
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createWorld, initPhysics } from '../../src/core/physics'
import { createTropicSea } from '../../src/world/creatures/seaFauna'
import { applyPlanet } from '../../src/world/planets'
import { GLIDE_SECONDS, seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { mountSkyFloor } from '../../src/world/seabed/skyFloor/mount'
import * as floorSites from '../../src/world/seabed/skyFloor/site'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { passagesOf } from '../../src/world/water/seaPassages'
import { whaleSharkOfBody } from '../../src/world/water/whaleSharks/bodies'
import { mountWhaleSharks } from '../../src/world/water/whaleSharks/mount'
import * as routes from '../../src/world/water/whaleSharks/plan'
import { newPose } from '../../src/world/water/whaleSharks/pose'
import { sharkKey } from '../../src/world/water/whaleSharks/WhaleSharks'
import { planWorldWhaleSharks, whaleSharkOptions } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from '../world/sharedTerrain'

beforeAll(initPhysics)
afterEach(() => {
  vi.restoreAllMocks()
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it('one survey after twenty inputs, including a stroke, with the same routes and floor as a fresh load', async () => {
  applyPlanet('archipelago', 7)
  snapSeaLevel()
  let ms = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => ms)
  const original = sharedTerrain(7, currentTerrainSettings()), sea = seaLevel()
  let data = original
  const eye = new THREE.Vector3(), camera = new THREE.PerspectiveCamera(), world = createWorld(0)
  const game = { scene: new THREE.Scene(), camera, world, isPaused: false } as unknown as Game
  const m = mountWhaleSharks(game, { data: () => data, vehicle: out => out.copy(eye), selfId: () => 1, others: () => [], towed: () => false })
  const sharks = m.sharks
  const floor = mountSkyFloor(game, { data: () => data })
  const reef = createTropicSea({ game, data }, [])
  const move = (height: number) => params.set(worldLavaAltitude.def.id, height)
  try {
    sharks.shapeJob.now()
    m.renderUpdate!(0, 0)
    floor.renderUpdate!(0, 0)
    const before = sharks.currentPlan(), site = floor.site(), homes = reef.plan()
    expect(site).toBeTruthy()
    const planning = vi.spyOn(routes, 'planWhaleSharkSteps')
    const searching = vi.spyOn(floorSites, 'findSkyFloorSiteSteps')
    // Swim beside an adult near the surface, away from a natural breach or curious visit.
    const adult = before.families[0].members.findIndex(a => a.adult)
    let t = 0
    for (; t < before.cycle; t += 5) {
      if (sharks.poseAt(0, adult, t).y < sea - 9) continue
      if (!before.families.some((f, fi) => f.members.some((_, mi) => ['breach', 'curious'].includes(sharks.poseAt(fi, mi, t).mood)))) break
    }
    expect(t).toBeLessThan(before.cycle)
    sharks.holdClock(t)
    const p = sharks.poseAt(0, adult, t)
    eye.set(p.x, p.y, p.z)
    camera.position.copy(eye)
    const cord = () => sharks.anchorAt(sharkKey(0, adult), [0, 0, 0], new THREE.Vector3(), new THREE.Vector3())
    const frame = () => {
      m.fixedUpdate!(1 / 50)
      world.step()
      m.renderUpdate!(1 / 60, 0)
      floor.renderUpdate!(1 / 60, 0)
      reef.plan()
      const level = seaLevel()
      let drawn = 0, solid = 0
      for (const mesh of sharks.meshes) {
        const at = mesh.geometry.getAttribute('sharkAt')
        if (!at) continue
        const n = (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount
        for (let i = 0; i < n; i++) { drawn++; expect(at.getY(i)).toBeLessThan(level) }
      }
      world.forEachRigidBody(body => {
        if (whaleSharkOfBody(body.handle)) { solid++; expect(body.translation().y).toBeLessThan(level) }
      })
      return { drawn, solid }
    }
    const rest = frame()
    expect(rest.drawn).toBeGreaterThan(0)
    expect(rest.solid).toBeGreaterThan(0)
    expect(cord()).toBe(true)
    for (let i = 1; i <= 20; i++) {
      move(sea - i)
      ms += 100
      if (i === 10) {
        data = { ...original, made: original, shaped: true }
        reef.stays({ data })
      }
      if (i === 14) {
        data = original // Undo the stroke before letting go.
        reef.stays({ data })
      }
      frame()
      expect(sharks.currentPlan()).toBe(before)
      expect(floor.site()).toBe(site)
      expect(reef.plan()).toBe(homes)
    }
    expect(planning).not.toHaveBeenCalled()
    expect(searching).not.toHaveBeenCalled()
    expect(seaLevel()).toBeLessThan(p.y)
    expect(cord()).toBe(false)
    expect(sharks.encounterPose(0, adult, newPose())).toBeNull()

    // Each timer turn lets runSliced take a frame. A fixed clock gives it unlimited time in that frame.
    const settle = async () => {
      for (let i = 0; i < GLIDE_SECONDS * 10 + 3; i++) {
        ms += 100
        frame()
        await new Promise(resolve => setTimeout(resolve, 0))
      }
    }
    await settle()
    expect(planning).toHaveBeenCalledTimes(1)
    expect(searching).toHaveBeenCalledTimes(1)
    expect(reef.plan().whaleSharks).toBe(sharks.currentPlan())
    const fresh = { ...data }
    const cold = planWorldWhaleSharks(fresh, { sea: sea - 20, seaKind: 1, frozen: false }, whaleSharkOptions())
    expect(sharks.currentPlan()).toEqual(cold)
    const arriving = mountSkyFloor(game, { data: () => fresh })
    try {
      arriving.renderUpdate!(0, 0)
      expect(floor.site()).toEqual(arriving.site())
    } finally { arriving.dispose!() }

    // Now the plan rises faster than the water. A cached route must restore its passage chart too.
    move(sea)
    await settle()
    expect(sharks.currentPlan()).toBe(before)
    expect(passagesOf(data)?.sea).toBe(sea)
    expect(floor.site()).toEqual(site)
    expect(frame()).toEqual(rest)
    expect(cord()).toBe(true)
    move(sea - 1)
    frame()
    params.set(worldSeaKind.def.id, 0)
    frame()
    expect(sharks.currentPlan().families).toHaveLength(0)
    expect(reef.plan().dolphins.members).toHaveLength(0)
    expect(floor.site()).toBeNull()
  } finally {
    reef.dispose()
    floor.dispose!()
    m.dispose!()
    world.free()
  }
}, 30_000)
