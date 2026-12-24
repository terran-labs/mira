/**
 * Better cliffs reach worlds already saved (#830, #1054), so rock can stand where a player parked.
 * Bug caught: a reload, or a graphics quality step that rebuilds the world, that leaves the vehicle
 * inside a cliff. The walls are hollow, so it falls to the ground under them and cannot drive out.
 *
 * An old shared link to Alpine 373048, entered as the game enters it, with the walls' own colliders
 * streaming in round the vehicle as in play.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three/webgpu'
import { worldSeed } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { onRescue, type RescueCause } from '../../src/core/rescueLog'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { applyStartWorld } from '../../src/core/startWorld'
import { seatAfterRebuild } from '../../src/core/worldEntry'
import { createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain } from '../../src/world/terrain/generate'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'

/** Surface heights in v26.12.2401, at places level enough to park on. */
const OLD_CLIFF_TOP = { x: -59, z: -201.5, surface: 423.1 }
/** A person's walking pace, m/s. */
const WALKING_PACE = 1.4

let sim: RAPIER.World, game: Game, terrain: Terrain, rocks: TerrainOutcroppings
beforeAll(async () => {
  await initPhysics()
  vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
  applyStartWorld(new URLSearchParams('world=alpine.373048~terrain.alpineRevision=2'), null)
  snapSeaLevel()
  const data = generateTerrain(worldSeed.value, currentTerrainSettings()), sampler = new HeightSampler(data), scene = new Scene()
  sim = createWorld(9.81)
  createTerrainCollider(sim, data, 0, 0)
  rocks = new TerrainOutcroppings(scene, sim, sampler, new PerspectiveCamera(), DEFAULT_OUTCROP_RECIPES, true)
  terrain = {
    size: data.size, wrapSize: data.size, rocks,
    heightAt: (x: number, z: number) => sampler.heightAt(x, z),
    normalAt: (x: number, z: number, out: Vector3) => sampler.normalAt(x, z, out),
    spawnPoint: () => { throw new Error('sent to a pad') }, materializationPoint: () => { throw new Error('sent to a pad') },
    dispose() {},
  } as unknown as Terrain
  game = { world: sim, scene, tick: 0, input: { state: emptyInput() } } as unknown as Game
}, 60_000)
afterAll(() => { vi.unstubAllGlobals(); sim?.free(); applyPlanet('volcanic', 1, { nameSeed: 0 }) })

/** Inside a wall by the engine's own colliders: an odd number of one wall's surfaces straight overhead. */
function insideWall(p: { x: number; y: number; z: number }): boolean {
  let found = false
  sim.forEachCollider(c => {
    if (found || c.parent() || !(c.shape instanceof RAPIER.TriMesh)) return
    let y = p.y, over = 0
    for (let i = 0; i < 40; i++) {
      const hit = c.castRay(new RAPIER.Ray({ x: p.x, y, z: p.z }, { x: 0, y: 1, z: 0 }), 200, false)
      if (hit < 0) break
      over++; y += hit + 1e-3
    }
    found = over % 2 === 1
  })
  return found
}

/** A buggy in the world, stepped as in play, with every write of its place that physics did not make. */
function withBuggy(run: (buggy: Vehicle, play: (seconds: number) => { moved: number; speed: number; writes: number }) => void): void {
  const buggy = createVehicle(game, terrain, 'buggy', new Vector3(0, 900, 0)), rescues: RescueCause[] = [], off = onRescue(c => rescues.push(c))
  buggy.isLocal = true
  try {
    run(buggy, seconds => {
      const from = { ...buggy.body.translation() }, set = vi.spyOn(buggy.body, 'setTranslation')
      for (let i = 0; i < Math.round(seconds / FIXED_DT); i++) {
        const at = buggy.body.translation()
        rocks.syncColliders(at.x, at.z)
        buggy.fixedUpdate(FIXED_DT); sim.step(); buggy.postPhysics(FIXED_DT)
      }
      const p = buggy.body.translation(), v = buggy.body.linvel(), writes = set.mock.calls.length
      set.mockRestore()
      expect(Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)).toBe(true)
      return { moved: Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z), speed: Math.hypot(v.x, v.y, v.z), writes }
    })
    expect(rescues).toEqual([])
  } finally { off(); buggy.dispose() }
}

/** Reload with the vehicle saved at rest on a surface, through the game's own entry. */
function reload(buggy: Vehicle, spot: { x: number; z: number; surface: number }): number[] {
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7), p = [spot.x, spot.surface + buggy.restHeight(), spot.z]
  const saved: ResumeSnapshot = {
    version: 1, savedAt: Date.now(), room: 'lobby', seed: worldSeed.value, wasHost: true, world: {}, kind: 'buggy',
    colors: { body: '#123456', accent: '#abcdef' }, p, q: [q.x, q.y, q.z, q.w], v: [0, 0, 0], w: [0, 0, 0],
    wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
  }
  const session = new ResumeSession({ game, terrain, player: buggy, room: 'lobby', saved, storage: { setItem: () => {} }, toast: () => {} })
  try { expect(session.restoreOnEntry(true), 'resumed').toBe(true) } finally { session.dispose() }
  return p
}

const report = (name: string, from: number[], buggy: Vehicle, more: object) => {
  const p = buggy.body.translation()
  console.info(`[830 parked] ${name}: from ${from.map(n => n.toFixed(1))} to ${[p.x, p.y, p.z].map(n => n.toFixed(1))}, inside ${insideWall(p)}, ${JSON.stringify(more)}`)
}

it.each([['an old cliff top now deep in rock', OLD_CLIFF_TOP]])('a vehicle saved on %s is in the open after a reload', (name, spot) => {
  withBuggy((buggy, play) => {
    const p = reload(buggy, spot), t0 = performance.now(), put = { ...buggy.body.translation() }
    expect(rocks.inside(p[0], p[1], p[2]), 'the saved spot is inside a cliff').toBe(true)
    const rise = rocks.topAt(p[0], p[2]) - p[1]
    const after = play(5), move = Math.hypot(put.x - p[0], put.y - p[1], put.z - p[2])
    report(name, p, buggy, { ...after, move, rise, ms: performance.now() - t0 })
    expect(insideWall(buggy.body.translation()), 'inside a cliff').toBe(false)
    expect(move, 'no farther than straight up onto the rock').toBeLessThan(rise + 5)
    expect(after.writes, 'moved only by physics from there').toBe(0)
    expect(after.speed, 'at rest').toBeLessThan(WALKING_PACE)
  })
}, 30_000)

it('a vehicle parked on a cliff is still in the open after the world is rebuilt', () => {
  withBuggy((buggy, play) => {
    const { x, z } = OLD_CLIFF_TOP, p = [x, rocks.topAt(x, z) + buggy.restHeight(), z]
    buggy.teleport(new Vector3(...p), 0.7)
    seatAfterRebuild(buggy, terrain, false, 0)
    const after = play(5)
    report('rebuilt', p, buggy, after)
    expect(insideWall(buggy.body.translation()), 'inside a cliff').toBe(false)
  })
}, 30_000)
