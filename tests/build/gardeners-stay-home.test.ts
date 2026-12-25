/**
 * The two gardeners of the Mire keep their bed of mushrooms while somebody shapes the marsh round them (#542, #1098).
 *
 * The bug this catches: every brush stroke lays the groves again. The bed planted for the gardeners was not one of
 * them, so a hill raised anywhere on the planet took it away, and the two of them went looking for another home.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { worldLavaAltitude } from '../../shared/params'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { Arrival } from '../../src/world/creatures/arrival'
import { createCast } from '../../src/world/creatures/cast'
import { homeOf } from '../../src/world/creatures/home'
import { WAFT_HOME } from '../../src/world/creatures/waft/plant'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { Grottos } from '../../src/world/terrain/Grottos'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import type { WaterIn } from '../../src/world/terrain/madeGround'
import { mireLaid, mireSites } from '../../src/world/terrain/mireFlora/grove'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

const done: (() => void)[] = []
afterEach(() => { for (const end of done.splice(0).reverse()) end() })

/** A marsh whose groves are laid again on every stroke, as the terrain does it. */
async function marsh(seed: number) {
  await initPhysics()
  applyPlanet('swamp', seed, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const make = (how?: GenerateOptions): TerrainData => {
    const data = generateTerrain(seed, currentTerrainSettings(), how ? { ...how, made: true } : {})
    sealSeam(data)
    if (data.made) sealSeam(data.made)
    return data
  }
  const sampler = new HeightSampler(make()), sea = worldLavaAltitude.value, { size } = sampler.data
  const water: WaterIn = (x, z, of) => lavaSurfaceAt(of.lava, wrapCoord(x, of.size), wrapCoord(z, of.size), sea)
  const grounds = new Map<TerrainData, HeightSampler>(), groundOf = (of: TerrainData) => grounds.get(of) ?? grounds.set(of, new HeightSampler(of)).get(of)!
  const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false, add() {}, remove() {} } as unknown as Game
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const grottos = new Grottos(game.scene, world, sampler, game.camera, water, (x, z, of) => groundOf(of).heightAt(x, z) <= water(x, z, of), true)
  done.push(() => { grottos.dispose(); world.free() })
  const context = (): WorldFaunaContext => {
    const { data } = sampler, ground = new HeightSampler(data), forest = forestOccupancy(data), laid = grottos.laid()
    return {
      data, game, sampler: ground, clear: (x, z, r) => !forest.overlaps(x, z, r), liquidHeightAt: (x, z) => water(x, z, data), garden: grottos,
      grove: { waterAt: water, grottos: laid, plants: mireSites(ground, water, laid) }, asMade: { grove: { waterAt: water, grottos: laid, plants: mireLaid(ground, water, laid) } },
    }
  }
  /** One stroke, or none: true when the animals live on, false when they are made afresh. */
  let cast = createCast(context())!
  done.push(() => cast.dispose())
  const shape = (how: GenerateOptions): boolean => {
    sampler.data = make(how)
    grottos.rebuild()
    const now = context()
    if (cast.stays(now)) return true
    cast.dispose()
    cast = createCast(now)!
    return false
  }
  const stands = (caps: readonly { x: number; z: number }[]) => caps.filter(p => grottos.footprints?.overlaps(p.x, p.z, .1)).length
  // As the cast asks: with a first view. Without one there is no bed by the start, and the answer is a wild grove they do not work in.
  const home = () => { const now = context(); return homeOf({ ...now, arrival: new Arrival(now.data, now.sampler, now.clear) }, WAFT_HOME) }
  return { size, sampler, context, shape, stands, home, waft: () => cast.whereabouts('waft', 1_800_000_000) }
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
