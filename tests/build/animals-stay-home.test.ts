/**
 * The animals of Kalraith, the Desert, the Badlands and the Mire live where a player met them (#542).
 *
 * The bug this catches: a family's home was the best place in the world as it stood, or in the first view of
 * it. A hill raised in front of the start, a road or a spring somewhere else made another place the best, and a
 * herd somebody was building beside was gone. And the other way round: a pit dug right through a home left
 * the animals walking on ground that was no longer there. And a tower set down on a home was no hindrance to
 * them at all: they went on walking through its walls.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { createCast } from '../../src/world/creatures/cast'
import { Arrival } from '../../src/world/creatures/arrival'
import { DRYLAND_HOME } from '../../src/world/creatures/drylandFauna/plan'
import { homeOf, staysHome, type HomeRecipe } from '../../src/world/creatures/home'
import { MIRE_HOME } from '../../src/world/creatures/mireFauna/bank'
import { TORTOISES } from '../../src/world/creatures/volcanicFauna/plan'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { fireBaseGround, fireLaid, fireSites, FIRE_BANK_MARGIN } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { forestOccupancy } from '../../src/world/terrain/forest'
import type { GenerateOptions, TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { builtOn, makesRoom } from '../../src/world/terrain/madeGround'
import { mireLaid, mirePlants } from '../../src/world/terrain/mireFlora/planting'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { pieceGap } from '../../src/world/terrain/scatter'
import { shapeOpenGround } from './homeGround'
import { sharedTerrain } from '../world/sharedTerrain'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

type Spot = { x: number; z: number }
afterEach(() => setDayClock(() => Date.now() / 1000))

function world(planet: string, seed: number, how?: GenerateOptions): WorldFaunaContext {
  applyPlanet(planet, seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const base = sharedTerrain(seed, currentTerrainSettings())
  const data = shapeOpenGround(base, how)
  const sampler = new HeightSampler(data), sea = worldLavaAltitude.value, forest = forestOccupancy(data)
  const water = (x: number, z: number, of: TerrainData) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea)
  const clear = (x: number, z: number, r: number) => !forest.overlaps(x, z, r) && !builtOn(data, x, z, r)
  const { liquid, banks } = fireBaseGround(sampler), asMade = { plants: planet === 'volcanic' ? fireLaid(sampler).map(fireFootprint) : [] }
  const flora = planet === 'volcanic' ? { plants: data.made ? fireSites(sampler, liquid, banks, FIRE_BANK_MARGIN).map(fireFootprint) : asMade.plants, asMade }
    : planet === 'swamp' ? { grove: { waterAt: water, grottos: [], ...mirePlants(sampler, water, []) }, asMade: { grove: { waterAt: water, grottos: [], ...mireLaid(sampler, water, []) } } } : {}
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  return { data, sampler, clear, game, liquidHeightAt: (x, z) => water(x, z, data), arrival: new Arrival(data, sampler, clear), ...flora }
}

const apart = (size: number, a: Spot, b: Spot) => Math.hypot(wrapDelta(a.x, b.x, size), wrapDelta(a.z, b.z, size))

function holds<T>(planet: string, seed: number, recipe: HomeRecipe<T>, places: (home: T) => Spot[]) {
  const plain = world(planet, seed), living = homeOf(plain, recipe), { plan } = living, { size } = plain.data
  expect(plan, 'a family to watch').toBeDefined()
  const homes = places(plan!), { x, z, hx, hz } = plain.arrival!
  const far = (at: Spot, least: number) => homes.every(home => apart(size, home, at) > least)
  const spots: Spot[] = []
  // Ahead of the start, where the first view is, and all round it.
  for (let i = 0; i < 40 && spots.length < 8; i++) {
    const a = i ? i * 2.4 : 0, r = 60 + (i % 5) * 30, c = Math.cos(a), s = Math.sin(a)
    const at = { x: wrapCoord(x + (hx * c - hz * s) * r, size), z: wrapCoord(z + (hz * c + hx * s) * r, size) }
    if (far(at, 50) && spots.every(other => apart(size, other, at) > 40)) spots.push(at)
  }
  expect(spots.length, 'places to build away from home').toBeGreaterThan(1)
  const stay = (name: string, at: Spot, now: WorldFaunaContext) => {
    expect(staysHome(now, recipe, living), `${name} at ${at.x.toFixed(0)}, ${at.z.toFixed(0)}`).toBe(true)
    // Somebody who joins afterwards meets them in the same place.
    expect(homeOf(now, recipe)).toEqual({ plan, asMade: true })
  }
  for (const at of spots.slice(0, 2)) for (const [name, how] of [
    ['a hill', { sculpt: [{ t: SCULPT.raise, ...at, r: 22, a: 14 }] }],
    ['a pit', { sculpt: [{ t: SCULPT.carve, ...at, r: 22, a: 6 }] }],
    ['a road', { paths: { v: 1, r: [[at.x - 20, at.z, at.x, at.z, at.x + 20, at.z]], s: [] } }],
    ['a tower', { scatterKeepOut: [{ ...at, x2: at.x, z2: at.z, r: 8 }] }],
  ] as const) stay(name, at, world(planet, seed, how as unknown as GenerateOptions))
  // A spring finds its own way down, and some of them lead through somebody's home: the first that does not.
  const poured = spots.some(at => {
    const now = world(planet, seed, { paths: { v: 1, r: [], s: [[at.x, at.z]] } } as unknown as GenerateOptions)
    const rivers = now.data.lava.rivers.filter(r => r.player)
    if (!rivers.length || rivers.some(r => r.points.some(p => !far(p, 30)))) return false
    stay('a spring', at, now)
    return true
  })
  expect(poured, 'a spring that runs clear of every home').toBe(true)
  for (const home of homes) {
    const dug = world(planet, seed, { sculpt: [{ t: SCULPT.carve, x: wrapCoord(home.x, size), z: wrapCoord(home.z, size), r: 16, a: 9 }] } as unknown as GenerateOptions)
    if (dug.sampler.heightAt(home.x, home.z) === plain.sampler.heightAt(home.x, home.z)) continue
    expect(staysHome(dug, recipe, living), 'their own ground was dug away').toBeUndefined()
    expect(homeOf(dug, recipe).asMade).toBe(false)
    // Put back, they come home.
    expect(homeOf(world(planet, seed, { sculpt: [] } as unknown as GenerateOptions), recipe)).toEqual({ plan, asMade: true })
  }
}

/** A tower set down right on a home: build mode is told somebody lives there, and they move clear of it. */
function tower<T>(planet: string, seed: number, recipe: HomeRecipe<T>, places: (home: T) => Spot[]) {
  const plain = world(planet, seed), living = homeOf(plain, recipe), { plan } = living, { size } = plain.data
  for (const { x, z } of places(plan!)) {
    const piece = { x: wrapCoord(x, size), z: wrapCoord(z, size), x2: wrapCoord(x, size), z2: wrapCoord(z, size), r: 8 }
    expect(staysHome(plain, recipe, living)).toBe(true)
    expect(makesRoom(plain.data, piece), 'somebody lives here').toBe(true)
    const now = world(planet, seed, { scatterKeepOut: [piece] }), moved = homeOf(now, recipe)
    expect(moved.asMade).toBe(false)
    for (const p of moved.plan ? places(moved.plan) : []) expect(pieceGap(piece, p.x, p.z, size)).toBeGreaterThan(piece.r)
    // Taken away again, they come home.
    expect(homeOf(world(planet, seed, { scatterKeepOut: [] }), recipe)).toEqual({ plan, asMade: true })
  }
}

/** A hill raised right on a home: whoever lives there is on it, or somewhere else, never in it. */
function hill<T>(planet: string, seed: number, recipe: HomeRecipe<T>, places: (home: T) => Spot[]) {
  const home = homeOf(world(planet, seed), recipe).plan!, at = places(home)[0], size = 2048
  const now = world(planet, seed, { sculpt: [{ t: SCULPT.raise, x: wrapCoord(at.x, size), z: wrapCoord(at.z, size), r: 30, a: 12 }] } as unknown as GenerateOptions)
  expect(homeOf(now, recipe).asMade).toBe(false)
  let clock = 1_800_000_000, seen = 0
  setDayClock(() => clock)
  const cast = createCast(now)!, moved = homeOf(now, recipe).plan, { scene, camera } = now.game, p = new THREE.Vector3()
  for (const by of moved ? places(moved) : []) for (let k = 0; k < 8; k++) {
    clock += 41
    camera.position.set(by.x + 9, now.sampler.heightAt(by.x + 9, by.z) + 2, by.z)
    camera.updateMatrixWorld()
    cast.update(clock - 1_800_000_000)
    scene.updateMatrixWorld(true)
    scene.traverse(node => {
      const mesh = node as THREE.SkinnedMesh
      if (!mesh.isSkinnedMesh || !mesh.visible || mesh.name.endsWith('warm-up')) return
      let root: THREE.Object3D = mesh.skeleton.bones[0], shown = true
      while (root.parent && root.parent !== mesh.parent) root = root.parent
      for (let n: THREE.Object3D | null = root; n; n = n.parent) shown &&= n.visible
      root.getWorldPosition(p)
      if (!shown || apart(now.data.size, p, by) > 25) return
      seen++
      if (p.y < now.sampler.heightAt(p.x, p.z) - .6) throw Error(`${root.name} is ${(now.sampler.heightAt(p.x, p.z) - p.y).toFixed(1)} m inside the ground`)
    })
  }
  if (moved) expect(seen, 'animals looked at').toBeGreaterThan(5)
  cast.dispose()
}

describe('a hill raised on a home', () => {
  it('holds no tortoise', () => hill('volcanic', 7, TORTOISES, ({ groups: [{ stops }] }) => stops), 60_000)
  it('holds no fox', () => hill('desert', 7, DRYLAND_HOME, home => [home]), 60_000)
  it('holds no prairie dog', () => hill('badlands', 7, DRYLAND_HOME, home => [home]), 60_000)
  it('holds no capybara and no frog', () => hill('swamp', 7, MIRE_HOME, ({ bank, lawn, frogs }) => [bank, ...(lawn ? [lawn] : []), ...frogs]), 60_000)
})

it('looks for the home a world was made with once, however often somebody shapes the marsh', () => {
  let searches = 0
  const recipe: HomeRecipe<unknown> = { ...MIRE_HOME, stands: () => true, plan: ctx => { searches++; return MIRE_HOME.plan(ctx) } }
  const plain = world('swamp', 7), living = homeOf(plain, recipe), { x, z } = plain.arrival!
  expect(searches).toBe(1)
  for (const a of [4, 6]) {
    const now = world('swamp', 7, { sculpt: [{ t: SCULPT.raise, x: x + 60, z, r: 12, a }] } as unknown as GenerateOptions)
    now.data.made = plain.data
    expect(staysHome(now, recipe, living)).toBe(true)
  }
  expect(searches, 'searches of the whole marsh after two strokes').toBe(1)
}, 60_000)

describe('a tower built on a home', () => {
  it('is no wall for a tortoise to walk through', () => tower('volcanic', 7, TORTOISES, ({ groups: [{ stops }] }) => stops), 60_000)
  it('nor for a fox', () => tower('desert', 7, DRYLAND_HOME, home => [home]), 60_000)
  it('nor for a prairie dog', () => tower('badlands', 7, DRYLAND_HOME, home => [home]), 60_000)
  it('nor for a capybara or a frog', () => tower('swamp', 7, MIRE_HOME, ({ bank, lawn, rise, frogs }) => [bank, ...[lawn, rise].filter(p => p !== undefined), ...frogs]), 60_000)
})

describe('a world somebody shapes', () => {
  const seed = 7
  it('keeps the tortoises of Kalraith at home', () => holds('volcanic', seed, TORTOISES, ({ groups: [{ stops }] }) => stops), 60_000)
  it('keeps the fox and the jerboa of the Desert at home', () => holds('desert', seed, DRYLAND_HOME, home => [home]), 60_000)
  it('keeps the town of the Badlands where it is', () => holds('badlands', seed, DRYLAND_HOME, home => [home]), 60_000)
  it('keeps the herd and the frogs of the Mire at home', () => holds('swamp', seed, MIRE_HOME, ({ bank, lawn, rise, frogs }) => [bank, ...[lawn, rise].filter(p => p !== undefined), ...frogs]), 60_000)
})
