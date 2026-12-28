/**
 * The whale sharks' routes through a brush stroke (#542). Planned again in one go, each stroke held the
 * picture for a quarter of a second, mostly to arrive at the same routes. A stroke must hold no frame for
 * it, and must still leave every player with the routes somebody opening the world now would get.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { openGround } from './homeGround'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { mountWhaleSharks } from '../../src/world/water/whaleSharks/mount'
import type { WhaleSharkPlan } from '../../src/world/water/whaleSharks/plan'
import { passagesOf } from '../../src/world/water/seaPassages'
import { newPose, whaleSharkPose } from '../../src/world/water/whaleSharks/pose'
import { planWorldWhaleSharks, replanWhaleSharksSteps, whaleSharkOptions } from '../../src/world/water/whaleSharks/world'

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function world(planet: string, seed: number) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  const settings = { ...currentTerrainSettings() }
  const make = (hill?: { x: number; z: number; r: number; a: number }): TerrainData => {
    const data = generateTerrain(seed, settings, hill ? { sculpt: [{ t: SCULPT.raise, ...hill }], made: true } : {})
    openGround(data)
    return data
  }
  const sea = { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }, options = whaleSharkOptions(), before = make()
  return { make, sea, options, before, plan: planWorldWhaleSharks(before, sea, options) }
}

/** High ground with no water anywhere near it. */
function inland(data: TerrainData, sea: number): { x: number; z: number } {
  const ground = new HeightSampler(data)
  for (let i = 0; i < 4000; i++) {
    const x = ((i * 137.5) % 1800) - 900, z = ((i * 61.8) % 1800) - 900
    let least = Infinity
    for (let dx = -96; dx <= 96; dx += 16) for (let dz = -96; dz <= 96; dz += 16) least = Math.min(least, ground.heightAt(x + dx, z + dz))
    if (least > sea + 4) return { x, z }
  }
  throw new Error('no inland ground')
}

/** Where a family swims, over open sea. */
function onRoute(plan: WhaleSharkPlan): { x: number; z: number } {
  const pose = whaleSharkPose(plan, 0, 0, 40, newPose())
  return { x: pose.x, z: pose.z }
}

/** Frames go by until it is so. */
async function until(so: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !so(); i++) await new Promise(done => setTimeout(done, 16))
}

it.each([['alpine', 7], ['archipelago', 7]] as const)('%s: a hill inland leaves the routes alone, a shoal on one does not', (planet, seed) => {
  const { make, sea, options, before, plan } = world(planet, seed)
  expect(plan.families.length).toBeGreaterThan(0)

  const hill = make({ ...inland(before, sea.sea), r: 18, a: 4 })
  expect(drain(replanWhaleSharksSteps(plan, before, hill, sea, options))).toBe(plan)
  // What a player who opens the world now would get.
  expect(planWorldWhaleSharks(hill, sea, options).families).toEqual(plan.families)

  const shoal = make({ ...onRoute(plan), r: 60, a: 40 }), now = drain(replanWhaleSharksSteps(plan, before, shoal, sea, options))
  expect(now.families).toEqual(planWorldWhaleSharks(shoal, sea, options).families)
  // On Alpine's route the shoal stands in the way, so a route that never changed would be a fault.
  if (planet === 'alpine') expect(now.families).not.toEqual(plan.families)
}, 60_000)

it('keeps the small swimmers out of the sharks\' lane for whoever comes to a world with a house in it', () => {
  const { sea, options, before, plan } = world('archipelago', 7), at = inland(before, sea.sea), lane = passagesOf(before)
  expect(lane).toBeDefined()
  const withHouse = () => ({ ...before, built: [{ ...at, x2: at.x, z2: at.z, r: 7 }] })
  // Whoever comes now, and whoever saw it go up. The second has the plan ready for the next who asks.
  const arriving = withHouse(), there = withHouse()
  expect(planWorldWhaleSharks(arriving, sea, options).families).toEqual(plan.families)
  expect(passagesOf(arriving)).toEqual(lane)
  expect(drain(replanWhaleSharksSteps(plan, before, there, sea, options))).toBe(plan)
  expect(passagesOf(there)).toEqual(lane)
  expect(planWorldWhaleSharks(there, sea, options)).toBe(plan)
}, 60_000)

it('the sharks swim on by the old routes until the new ones are ready', async () => {
  const { make, sea, options, before, plan } = world('alpine', 7)
  let data = before
  const mounted = mountWhaleSharks({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false } as unknown as Game, {
    data: () => data, vehicle: out => out.set(0, 0, 0), selfId: () => 0, others: () => [], towed: () => false,
  })
  const current = (mounted.sharks as unknown as { hooks: { plan(): WhaleSharkPlan } }).hooks
  const old = current.plan()
  expect(old.families).toEqual(plan.families)
  const shoal = make({ ...onRoute(plan), r: 60, a: 40 }), wanted = planWorldWhaleSharks(shoal, sea, options)
  data = shoal
  expect(current.plan()).toBe(old)
  await until(() => current.plan() !== old)
  expect(current.plan().families).toEqual(wanted.families)
  // Taken back: the first routes again, and again not all in one frame.
  const after = current.plan()
  data = make()
  expect(current.plan()).toBe(after)
  await until(() => current.plan() !== after)
  expect(current.plan().families).toEqual(plan.families)
  mounted.dispose?.()
}, 60_000)
