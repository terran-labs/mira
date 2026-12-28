/**
 * The two gardeners of the Mire keep their bed of mushrooms while somebody shapes the marsh round them (#542, #1098).
 *
 * The bug this catches: every brush stroke lays the groves again. The bed planted for the gardeners was not one of
 * them, so a hill raised anywhere on the planet took it away, and the two of them went looking for another home.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { drain, finished } from '../../src/core/sliced'
import { Arrival } from '../../src/world/creatures/arrival'
import { createCast, reshapeCast } from '../../src/world/creatures/cast'
import { homeOf } from '../../src/world/creatures/home'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { manateeHome } from '../../src/world/creatures/mireFauna/manateeSite'
import type { Gardeners } from '../../src/world/creatures/waft/garden'
import { laidBedSteps, WAFT_HOME, type Bed } from '../../src/world/creatures/waft/plant'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { Grottos, worldGrottoSeed } from '../../src/world/terrain/Grottos'
import { NotingSampler, changedGround } from '../../src/world/terrain/groundTiles'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import type { WaterIn } from '../../src/world/terrain/madeGround'
import { mireLaid, mirePlants } from '../../src/world/terrain/mireFlora/planting'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { openGround } from './homeGround'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const done: (() => void)[] = []
afterEach(() => { for (const end of done.splice(0).reverse()) end() })

/** A marsh whose groves are laid again on every stroke, as the terrain does it. `shaped`: as somebody finds it who comes after that. */
async function marsh(seed: number, shaped?: GenerateOptions) {
  await initPhysics()
  applyPlanet('swamp', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const make = (how?: GenerateOptions): TerrainData => {
    const data = generateTerrain(seed, currentTerrainSettings(), how ? { ...how, made: true } : {})
    openGround(data)
    return data
  }
  const sampler = new HeightSampler(make(shaped)), sea = worldLavaAltitude.value, { size } = sampler.data
  const water: WaterIn = (x, z, of) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea)
  const grounds = new Map<TerrainData, HeightSampler>(), groundOf = (of: TerrainData) => grounds.get(of) ?? grounds.set(of, new HeightSampler(of)).get(of)!
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const grottos = new Grottos(game.scene, world, sampler, game.camera, water, (x, z, of) => groundOf(of).heightAt(x, z) <= water(x, z, of), true)
  done.push(() => { grottos.dispose(); world.free() })
  // The ground the animals are given follows the world, and notes what they ask of it (ProceduralTerrain.refreshFauna).
  const ground = new NotingSampler(sampler.data), keep = new Keepsakes()
  const context = (): WorldFaunaContext => {
    const { data } = sampler, forest = forestOccupancy(data), laid = grottos.laid()
    ground.data = data
    return {
      data, game, sampler: ground, clear: (x, z, r) => { ground.note(x, z); return !forest.overlaps(x, z, r) },
      liquidHeightAt: (x, z) => { ground.note(x, z); return water(x, z, data) }, garden: grottos,
      grove: { waterAt: water, grottos: laid, ...mirePlants(ground, water, laid) }, asMade: { grove: { waterAt: water, grottos: laid, ...mireLaid(ground, water, laid) } },
    }
  }
  /** One stroke, or none: true when the animals live on, false when they are made afresh. */
  let cast = createCast(context(), undefined, keep)!
  done.push(() => { cast.dispose(); keep.dispose() })
  const shape = (how: GenerateOptions): boolean => {
    const old = sampler.data, worn = materials(), was = cast
    sampler.data = ground.data = make(how)
    const moved = changedGround(old, sampler.data)!
    grottos.rebuild()
    cast = reshapeCast(cast, context(), asked => !moved.meets(asked), keep)!
    // Made again, they draw with the shaders they had. New ones would be built in the player's view.
    for (const [material, version] of materials()) expect(worn.get(material), `the ${material.name || material.type} was there before`).toBe(version)
    return cast === was
  }
  /** Everything the gardeners and the herd are painted with. */
  function materials(): Map<THREE.Material, number> {
    const out = new Map<THREE.Material, number>()
    for (const child of game.scene.children) if (/^(Waft|Mire wildlife)/.test(child.name)) child.traverse(node => {
      const { material } = node as THREE.Mesh
      if (material) out.set(material as THREE.Material, (material as THREE.Material).version)
    })
    return out
  }
  const stands = (caps: readonly { x: number; z: number }[]) => caps.filter(p => grottos.footprints?.overlaps(p.x, p.z, .1)).length
  // As the cast asks: with a first view. Without one there is no bed by the start, and the answer is a wild grove they do not work in.
  const asked = (): WorldFaunaContext => { const now = context(); return { ...now, arrival: new Arrival(now.data, now.sampler, now.clear) } }
  const home = () => homeOf(asked(), WAFT_HOME)
  /** The slider that lays every grove anew, as a player drags it, and the pause after it. */
  const lay = async (to: number) => {
    params.set(worldGrottoSeed.def.id, to)
    grottos.rebuild()
    waft()
    await new Promise(end => setTimeout(end, 260))
  }
  const waft = () => cast.whereabouts('waft', 1_800_000_000)
  /** Where somebody who joins now finds them. */
  const joined = () => { const other = createCast(context())!, at = other.whereabouts('waft', 1_800_000_000); other.dispose(); return at }
  const member = <T>(id: string) => cast.living.find(one => one.family.id === id)?.member as T | undefined
  const bed = (): Bed | undefined => { const route = member<Gardeners>('waft')?.route; return route && { site: route.site, caps: route.caps } }
  return { size, sampler, grottos, make, shape, stands, home, lay, joined, asked, bed, pool: () => member<Gardeners>('manatees')?.round(), stays: () => cast.living.find(one => one.family.id === 'waft')!.member.stays!(context(), () => true, () => true), waft }
}

const stroke = (t: number, x: number, z: number, r: number, a: number, size: number) => ({ sculpt: [{ t, x: wrapCoord(x, size), z: wrapCoord(z, size), r, a }] }) as unknown as GenerateOptions

it.each([7, 90210, 373048])('keeps their bed through a stroke elsewhere, and finds them another when it is dug away, on marsh %i', async seed => {
  const { size, sampler, shape, stands, home, waft } = await marsh(seed), { plan } = home(), at = waft()
  expect(plan, 'a garden to watch').toBeDefined()
  expect(at, 'gardeners at work').toBeDefined()
  const { site } = plan!, count = site.plants.length, far = { x: site.x + size / 2, z: site.z + 300 }
  expect(stands(site.plants)).toBe(count)

  shape(stroke(SCULPT.raise, far.x, far.z, 24, 12, size))
  expect(stands(site.plants), 'mushrooms left standing by a hill on the far side of the planet').toBe(count)
  expect(home()).toEqual({ plan, asMade: true })
  expect(waft()).toMatchObject({ x: at!.x, y: at!.y, z: at!.z, herd: at!.herd })

  const was = sampler.heightAt(site.x, site.z)
  expect(shape(stroke(SCULPT.carve, site.x, site.z, 20, 9, size)), 'their own ground was dug away').toBe(false)
  if (sampler.heightAt(site.x, site.z) !== was) {
    const { plan: next, asMade } = home(), there = waft()
    expect(asMade).toBe(false)
    expect(!!there).toBe(!!next)
    if (next) {
      expect(Math.hypot(wrapDelta(site.x, next.site.x, size), wrapDelta(site.z, next.site.z, size)), 'metres to their next home').toBeGreaterThan(8)
      expect(stands(next.site.plants)).toBe(next.site.plants.length)
      expect(there!.y).toBe(sampler.heightAt(there!.x, there!.z))
    }
    // Nobody keeps the old bed.
    if (plan!.planted) expect(stands(site.plants), 'mushrooms left in the pit').toBe(0)
  }

  // Put back, they come home.
  shape({ sculpt: [] } as unknown as GenerateOptions)
  expect(home()).toEqual({ plan, asMade: true })
  expect(stands(site.plants)).toBe(count)
  expect(waft()).toMatchObject({ x: at!.x, z: at!.z })
}, 60_000)

/**
 * The bug this catches: the gardeners remembered the world they were mounted on. After a stroke somewhere else, a slider
 * that lays the groves anew sent them to a home on ground that was no longer there, and a later stroke left them in it.
 */
/** The marshes that had another home to offer, so the check below says that some did. */
const movedOn: number[] = []
it.each([7, 90210, 373048])('finds them a home on the ground as it now is when the groves are laid anew, on marsh %i', async seed => {
  const { size, sampler, make, shape, home, lay, joined, stays, waft } = await marsh(seed), first = worldGrottoSeed.value, { plan } = home()
  // Where they would go if the groves were laid anew, away from where they are.
  let to = 0, next = plan
  for (let k = 1; k < 9 && !to; k++) {
    await lay(first + k)
    next = home().plan
    if (next && Math.hypot(wrapDelta(plan!.site.x, next.site.x, size), wrapDelta(plan!.site.z, next.site.z, size)) > 70) to = first + k
  }
  await lay(first)
  if (!to || !next) return
  // That place is dug away, which is nothing to them where they are.
  const { x, z } = next.site, was = sampler.heightAt(x, z)
  shape(stroke(SCULPT.carve, x, z, 20, 9, size))
  if (sampler.heightAt(x, z) === was) return
  expect(home().plan).toEqual(plan)
  await lay(to)
  const at = waft(), place = (p: typeof at) => p && [p.x, p.y, p.z, p.herd]
  expect(place(at), 'where somebody who joins now finds them').toEqual(place(joined()))
  if (!at) return
  expect(at.y).toBe(sampler.heightAt(at.x, at.z))
  // And the next stroke on the ground they moved to is one they hear of.
  const there = home().plan!.site, stood = sampler.heightAt(there.x, there.z)
  sampler.data = make(stroke(SCULPT.carve, there.x, there.z, 20, 9, size))
  if (sampler.heightAt(there.x, there.z) !== stood) movedOn.push(seed), expect(stays()).toBe(false)
}, 60_000)
it('some of those marshes had another home to offer', () => { expect(movedOn.length).toBeGreaterThan(0) })

/** The bug this catches: the sea came up over the gardeners' parking place, every grove came out the same, and they stayed. */
it('lays the groves anew when the sea moves, though every one of them comes out the same', async () => {
  const { grottos } = await marsh(7), before = grottos.laid()
  grottos.rebuild()
  expect(grottos.laid(), 'after a stroke').toBe(before)
  params.set(worldLavaAltitude.def.id, worldLavaAltitude.value + .5)
  snapSeaLevel()
  grottos.rebuild()
  expect(grottos.laid()).toEqual(before)
  expect(grottos.laid()).not.toBe(before)
}, 30_000)

/**
 * The bug this catches: the manatees keep clear of the gardeners' bed. After a stroke had moved it, whoever joined chose the pool
 * of the made world beside the new bed, and those who were there had chosen theirs beside the old one: one family in two pools.
 */
it.each([7, 90210, 373048])('leaves the manatees in one pool for everybody when the bed is dug away, on marsh %i', async seed => {
  const { size, shape, home, bed, pool, asked } = await marsh(seed), { site } = home().plan!, was = bed()
  expect(was, 'gardeners at work').toBeDefined()
  expect(pool(), 'manatees to watch').toBeDefined()
  const spots = (of: Bed) => [of.site, ...of.caps].map(({ x, z }) => [x, z])

  // Wherever they work now, the pool of the made world is the one beside the bed that was laid.
  const made = asked(), choose = (now?: Bed, laid?: Bed) => drain(finished(manateeHome(now, laid).plan(made)))
  const free = choose()!, laid = { site: free, caps: [free] }, far = { site: { x: free.x + size / 2, z: free.z }, caps: [] }
  expect(choose(laid)).not.toEqual(free)
  expect(choose(far, laid)).toEqual(choose(laid))

  const dug = stroke(SCULPT.carve, site.x, site.z, 20, 9, size)
  shape(dug)
  expect(spots(drain(laidBedSteps(asked()))!), 'the bed as it was laid').toEqual(spots(was!))
  const later = await marsh(seed, dug)
  expect(later.bed() && spots(later.bed()!), 'the bed whoever joins finds').toEqual(bed() && spots(bed()!))
  expect(later.pool(), 'the pool whoever joins finds').toEqual(pool())
}, 60_000)
