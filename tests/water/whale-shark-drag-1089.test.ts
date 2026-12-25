/**
 * Whale sharks while somebody moves the sea (issue #1089).
 *
 * Bugs these catch: sharks planned again at every step of a slider, a hitch for everybody in the
 * room each time; sharks left swimming in the air, solid and with a player on the cord, while the
 * sea falls away under the plan or rises to a new one; and a plan left at the sea where the drag began.
 */
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import { DRAG_WAIT } from '../../src/core/dragWait'
import type { Game } from '../../src/core/Game'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { GLIDE_SECONDS, seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { whaleSharkOfBody } from '../../src/world/water/whaleSharks/bodies'
import { mountWhaleSharks } from '../../src/world/water/whaleSharks/mount'
import { sharkKey } from '../../src/world/water/whaleSharks/WhaleSharks'
import { sharedTerrain } from '../world/sharedTerrain'

beforeAll(initPhysics)
const sea = worldLavaAltitude.value
afterEach(() => {
  vi.restoreAllMocks()
  params.set(worldLavaAltitude.def.id, sea)
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it('a dragged sea replans the sharks once, and none is left in the air meanwhile', () => {
  // One clock for the drag and for the sea's glide.
  let ms = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => ms)
  applyPlanet('archipelago', 7)
  snapSeaLevel()
  const data = sharedTerrain(7, currentTerrainSettings())
  const eye = new THREE.Vector3(), camera = new THREE.PerspectiveCamera()
  const world = createWorld(0)
  const mounted: ReturnType<typeof mountWhaleSharks>[] = []
  const mount = () => {
    const game = { scene: new THREE.Scene(), camera, world, isPaused: false } as unknown as Game
    const m = mountWhaleSharks(game, { data: () => data, vehicle: out => out.copy(eye), selfId: () => 1, others: () => [], towed: () => false })
    mounted.push(m)
    return m
  }
  try {
    const m = mount(), sharks = m.sharks
    m.renderUpdate!(0, 0)
    const before = sharks.currentPlan()
    // A moment when nobody leaps or goes visiting, held; the player swims beside a grown shark.
    const fam = before.families[0], adult = fam.members.findIndex(a => a.adult)
    let t = 0
    while (before.families.some((f, fi) => f.members.some((_, mi) => ['breach', 'curious'].includes(sharks.poseAt(fi, mi, t).mood)))) t += 5
    sharks.holdClock(t)
    const p = sharks.poseAt(0, adult, t)
    eye.set(p.x, p.y, p.z)
    camera.position.copy(eye)
    const cord = () => sharks.anchorAt(sharkKey(0, adult), [0, 0, 0], new THREE.Vector3(), new THREE.Vector3())
    /** One moment of play: how many sharks are drawn and solid. None may stand above the sea in view. */
    const look = () => {
      m.fixedUpdate!(1 / 50, 0)
      world.step()
      m.renderUpdate!(1 / 60, 0)
      const level = seaLevel()
      let drawn = 0, solid = 0
      for (const mesh of sharks.meshes) {
        const at = mesh.geometry.getAttribute('sharkAt')
        if (!at) continue
        const n = (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount
        for (let i = 0; i < n; i++) { drawn++; expect(at.getY(i)).toBeLessThan(level) }
      }
      world.forEachRigidBody(body => { if (whaleSharkOfBody(body.handle)) { solid++; expect(body.translation().y).toBeLessThan(level) } })
      return { drawn, solid }
    }
    look()
    const rest = look()
    expect(rest.drawn).toBeGreaterThan(0)
    expect(rest.solid).toBeGreaterThan(0)
    expect(cord()).toBe(true)

    for (let i = 1; i <= 20; i++) {
      ms += 100
      params.set(worldLavaAltitude.def.id, sea - i)
      look()
      expect(sharks.currentPlan()).toBe(before)
    }
    // The sea has fallen well past the shark the player was tied to: the cord has let go.
    expect(seaLevel()).toBeLessThan(p.y)
    expect(cord()).toBe(false)

    const settle = () => { for (let left = Math.max(DRAG_WAIT, GLIDE_SECONDS) * 1000 + 200; left > 0; left -= 100) { ms += 100; look() } }
    settle()
    expect(sharks.currentPlan()).not.toBe(before)
    const fresh = mount()
    fresh.renderUpdate!(0, 0)
    expect(sharks.currentPlan()).toEqual(fresh.sharks.currentPlan()) // What a player who arrives now sees.

    // Raised again in one go: the new plan stands higher than the sea for as long as it rises.
    params.set(worldLavaAltitude.def.id, sea)
    settle()
    expect(sharks.currentPlan()).toEqual(before)
    expect(look().drawn).toBe(rest.drawn)
    expect(cord()).toBe(true)
  } finally {
    for (const m of mounted) m.dispose!()
  }
})
