/**
 * Better cliffs reach worlds already saved (#830, #1054), so rock can stand where a player parked, and so can a landmark's stone.
 * Bugs caught: a reload that leaves the vehicle inside a cliff, which is hollow, so it falls to the ground under it and cannot drive out;
 * one that leaves it inside a landmark; and one that lifts a vehicle that was only parked close to either.
 *
 * An old shared link to Alpine 373048, entered as the game enters it, with the walls' own colliders
 * streaming in round the vehicle as in play.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Quaternion, Scene, Vector3 } from 'three/webgpu'
import { worldSeed } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { Input } from '../../src/core/Input'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { onRescue, type RescueCause } from '../../src/core/rescueLog'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { applyStartWorld } from '../../src/core/startWorld'
import { createVehicle } from '../../src/vehicles'
import { accessoriesOf, newAccessoryState } from '../../src/vehicles/accessories'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { SolidRocks } from '../../src/world/terrain/cliffClearance'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'

/** Surface heights in v26.12.2401, at places level enough to park on. */
const OLD_CLIFF_TOP = { x: -59, z: -201.5, surface: 423.1 }, OPEN_GROUND = { x: -36, z: -472.5, surface: 498.2 }
/** Level ground that is still open, 8 m from a wall 24 m tall. */
const BESIDE_A_WALL = { x: 393, z: -480, surface: 14.22 }
/** A person's walking pace, m/s. */
const WALKING_PACE = 1.4
/** Seconds a slide off steep rock may last: the longest of 450 in three worlds took 81. */
const SETTLED_WITHIN = 120

let sim: RAPIER.World, game: Game, terrain: Terrain, cliffs: TerrainOutcroppings, landmark: Monument, rocks: SolidRocks, data: TerrainData
/** The world an old shared link opens now, with as much of it as holds a vehicle up. */
function open(link: string): void {
  sim?.free()
  applyStartWorld(new URLSearchParams(`world=${link}`), null)
  snapSeaLevel()
  data = generateTerrain(worldSeed.value, currentTerrainSettings())
  const sampler = new HeightSampler(data), scene = new Scene(), pad = () => { throw new Error('sent to a pad') }
  sim = createWorld(9.81)
  createTerrainCollider(sim, data, 0, 0)
  cliffs = new TerrainOutcroppings(scene, sim, sampler, new PerspectiveCamera(), DEFAULT_OUTCROP_RECIPES, true)
  landmark = new Monument(scene, sim, sampler, new PerspectiveCamera(), true, true)
  // As ProceduralTerrain answers it.
  rocks = { inside: (x, y, z) => cliffs.inside(x, y, z) || landmark.inside(x, y, z), topAt: (x, z) => Math.max(cliffs.topAt(x, z), landmark.topAt(x, z)) }
  const here = data
  terrain = {
    size: data.size, wrapSize: data.size, rocks,
    heightAt: (x: number, z: number) => sampler.heightAt(x, z),
    normalAt: (x: number, z: number, out: Vector3) => sampler.normalAt(x, z, out),
    // As ProceduralTerrain answers them.
    supportBelow: (x: number, y: number, z: number) => supportBelowAt(here, x, y, z, sampler.heightAt(x, z)).y,
    spawnPoint: pad, materializationPoint: pad, dispose() {},
  } as unknown as Terrain
  game = { world: sim, scene, tick: 0, time: 0, input: new Input(new EventTarget() as unknown as Window) } as unknown as Game
}
beforeAll(async () => {
  await initPhysics()
  // The engine takes its clock from the real window on its first step, so that comes before the stand-in.
  const first = createWorld(9.81); first.step(); first.free()
  vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
  open('alpine.373048~terrain.alpineRevision=2')
}, 60_000)
afterAll(() => { vi.unstubAllGlobals(); sim?.free(); applyPlanet('volcanic', 1, { nameSeed: 0 }) })

/** Inside rock or stone by the engine's own colliders: an odd number of one shell's surfaces straight overhead, or within a solid piece. */
function insideRock(p: { x: number; y: number; z: number }): boolean {
  // The engine allows no question about a collider while it is walking the list of them.
  const walls: RAPIER.Collider[] = []
  sim.forEachCollider(c => { walls.push(c) })
  return walls.some(c => {
    if (c.parent() || c.shapeType() === RAPIER.ShapeType.HeightField) return false
    if (c.shapeType() !== RAPIER.ShapeType.TriMesh) return c.containsPoint(p)
    let y = p.y, over = 0
    for (let i = 0; i < 40; i++) {
      const hit = c.castRay(new RAPIER.Ray({ x: p.x, y, z: p.z }, { x: 0, y: 1, z: 0 }), 200, false)
      if (hit < 0) break
      over++; y += hit + 1e-3
    }
    return over % 2 === 1
  })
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
        cliffs.syncColliders(at.x, at.z); landmark.syncColliders(at.x, at.z)
        buggy.fixedUpdate(FIXED_DT); sim.step(); buggy.postPhysics(FIXED_DT)
        ;(game as { time: number }).time += FIXED_DT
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
function reload(buggy: Vehicle, spot: { x: number; z: number; surface: number }, turn?: { x: number; y: number; z: number; w: number }): number[] {
  const q = turn ?? new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.7), p = [spot.x, spot.surface + buggy.restHeight(), spot.z]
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
  console.info(`[830 parked] ${name}: from ${from.map(n => n.toFixed(1))} to ${[p.x, p.y, p.z].map(n => n.toFixed(1))}, inside ${insideRock(p)}, ${JSON.stringify(more)}`)
}

const WAYS: Record<string, [ahead: number, wheel: number][]> = { ahead: [[1, 0]], astern: [[-1, 0]], 'with the wheel over': [[1, 1], [1, -1], [-1, 1], [-1, -1]] }
/** Whether the player's list of controls offers the Zorb now. */
const zorbOffered = (buggy: Vehicle) => accessoriesOf(buggy.kind).some(a => a.id === 'zorb' && a.shown?.(buggy) !== false && !a.read(buggy, game.input.state, newAccessoryState()).unavailable)
/** Let it come to rest: the seconds that took. */
function settle(play: (seconds: number) => { speed: number }): number {
  let seconds = 0
  while (seconds < SETTLED_WITHIN && play(1).speed > WALKING_PACE / 10) seconds++
  return seconds
}
/**
 * The first of the player's own controls that takes it a vehicle's length away, or null when none does.
 * Where it cannot drive, the Zorb has to be offered, to open and to roll it out: each half fails by its own name.
 */
function getsAway(buggy: Vehicle, play: (seconds: number) => { moved: number }): string | null {
  const state = game.input.state
  const drive = () => Object.entries(WAYS).find(([, tries]) => tries.some(([y, x]) => { state.y = y; state.x = x; return play(4).moved > length(buggy) }))?.[0]
  try {
    const way = drive()
    if (way) return way
    state.y = state.x = 0; play(1)
    const flipped = buggy.flipUpright() && drive()
    if (flipped) return `flipped, then ${flipped}`
    state.y = state.x = 0
    expect(zorbOffered(buggy), 'it cannot drive, so the Zorb is offered').toBe(true)
    game.input.toggleZorb(); play(1)
    expect(buggy.zorbed, 'the Zorb opens').toBe(true)
    const rolled = drive()
    return rolled ? `in the Zorb, ${rolled}` : null
  } finally { state.y = state.x = 0; if (state.zorb) { state.zorb = false; play(1) } }
}
const length = (buggy: Vehicle) => 2 * hullOf(buggy.body).halfLength

it('a vehicle saved on open ground now under a cliff is on top of it after a reload', () => {
  withBuggy((buggy, play) => {
    const p = reload(buggy, OPEN_GROUND), put = { ...buggy.body.translation() }
    expect(rocks.inside(p[0], p[1], p[2]), 'the saved spot is inside a cliff').toBe(true)
    const after = play(5), aside = Math.hypot(put.x - p[0], put.z - p[2])
    report('open ground now under a cliff', p, buggy, { ...after, aside, up: put.y - p[1] })
    expect(insideRock(buggy.body.translation()), 'inside a cliff').toBe(false)
    expect(aside, 'no further than its own length').toBeLessThanOrEqual(length(buggy) + 1e-3)
    expect(put.y, 'on top of the rock').toBeGreaterThan(rocks.topAt(put.x, put.z))
    expect(after.writes, 'moved only by physics from there').toBe(0)
    expect(after.speed, 'at rest').toBeLessThan(WALKING_PACE)
    expect(getsAway(buggy, play), 'a way out by the player\'s own controls').not.toBeNull()
  })
}, 30_000)

it('a vehicle saved where the rock is now too steep to stand on ends in the open and can get away', () => {
  withBuggy((buggy, play) => {
    const p = reload(buggy, OLD_CLIFF_TOP), put = { ...buggy.body.translation() }
    expect(rocks.inside(p[0], p[1], p[2]), 'the saved spot is inside a cliff').toBe(true)
    expect(Math.hypot(put.x - p[0], put.z - p[2]), 'no further than its own length').toBeLessThanOrEqual(length(buggy) + 1e-3)
    const seconds = settle(play), at = { ...buggy.body.translation() }
    expect(insideRock(at), 'inside a cliff').toBe(false)
    const away = getsAway(buggy, play)
    report('rock too steep to stand on', p, buggy, { seconds, fell: put.y - at.y, away })
    expect(seconds, 'comes to rest').toBeLessThan(SETTLED_WITHIN)
    expect(away, 'a way out by the player\'s own controls').not.toBeNull()
  })
}, 30_000)

it('a vehicle saved on open ground beside a cliff stays where it was', () => {
  withBuggy((buggy, play) => {
    const p = reload(buggy, BESIDE_A_WALL), put = buggy.body.translation()
    ;[put.x, put.y, put.z].forEach((n, i) => expect(n, 'comes back as saved').toBeCloseTo(p[i], 3))
    const after = play(5)
    report('beside a wall', p, buggy, after)
    expect(after.moved, 'no more than its suspension settling').toBeLessThan(buggy.restHeight())
    expect(after.writes).toBe(0)
  })
}, 30_000)

/** Every landmark and structure of the world, and the places on its ground a few metres apart. */
function* aroundLandmarks(step: number): Generator<{ x: number; z: number; surface: number }> {
  for (const s of [...(data.monument ? [data.monument] : []), ...(data.architectures ?? [])]) {
    for (let dx = -s.radius; dx <= s.radius; dx += step) for (let dz = -s.radius; dz <= s.radius; dz += step) {
      yield { x: s.x + dx, z: s.z + dz, surface: terrain.heightAt(s.x + dx, s.z + dz) }
    }
  }
}

it('a vehicle saved where a landmark now stands is in the open after a reload', () => {
  withBuggy((buggy, play) => {
    const within = [...aroundLandmarks(3)].filter(s => landmark.inside(s.x, s.surface + buggy.restHeight(), s.z))
    console.info(`[830 parked] places inside a landmark's stone ${within.length}`)
    expect(within.length, 'the world has a landmark to be inside').toBeGreaterThan(0)
    // Spread over all of them, whatever their shapes.
    for (const spot of within.filter((_, i) => i % Math.ceil(within.length / 6) === 0)) {
      const p = reload(buggy, spot), put = { ...buggy.body.translation() }, after = play(5)
      const seconds = settle(play), out = !insideRock(buggy.body.translation()), away = getsAway(buggy, play)
      report('inside a landmark', p, buggy, { ...after, up: put.y - p[1], seconds, away })
      expect(out, 'outside the stone').toBe(true)
      expect(away, 'a way out by the player\'s own controls').not.toBeNull()
      expect(Math.hypot(put.x - p[0], put.z - p[2]), 'no further than its own length').toBeLessThanOrEqual(length(buggy) + 1e-3)
      expect(after.writes, 'moved only by physics from there').toBe(0)
    }
  })
}, 60_000)

it('a vehicle that came to rest on or against a landmark comes back exactly as it was', () => {
  withBuggy((buggy, play) => {
    // Let go just above the highest stone within a hull's reach, so it starts clear and settles where physics takes it.
    const near = [-3, 0, 3], over = [...aroundLandmarks(5)].filter(s => landmark.topAt(s.x, s.z) > s.surface)
    console.info(`[830 parked] places over a landmark ${over.length}`)
    expect(over.length).toBeGreaterThan(0)
    for (const spot of over.filter((_, i) => i % Math.ceil(over.length / 20) === 0)) {
      const top = Math.max(...near.flatMap(dx => near.map(dz => landmark.topAt(spot.x + dx, spot.z + dz))))
      buggy.teleport(new Vector3(spot.x, top + buggy.restHeight() + 0.5, spot.z), 0.7)
      play(4)
      const at = { ...buggy.body.translation() }, p = reload(buggy, { x: at.x, z: at.z, surface: at.y - buggy.restHeight() }, { ...buggy.body.rotation() }), put = buggy.body.translation()
      report('at rest by a landmark', p, buggy, { fell: top - at.y })
      ;[put.x, put.y, put.z].forEach((n, i) => expect(n, 'comes back as saved').toBeCloseTo(p[i], 3))
    }
  })
}, 60_000)
