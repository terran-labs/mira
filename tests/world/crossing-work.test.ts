/**
 * What is mounted once plans for a ring's far world in pieces behind the picture (#993), never in the one frame that
 * finds the new ground. Until then there is nobody of either world, and a crossing that is broken off leaves the old plan.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import type { TerrainData } from '../../src/world/terrain/generate'
import { floesUnderWay, mountFloes } from '../../src/world/terrain/floes/mount'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import type { LeadPlan } from '../../src/world/terrain/seaLeads'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { mountSkyFloor } from '../../src/world/seabed/skyFloor/mount'
import { mountWhaleSharks } from '../../src/world/water/whaleSharks/mount'
import { planWorldWhaleSharks, whaleSharkOptions } from '../../src/world/water/whaleSharks/world'
import { sharedTerrain } from './sharedTerrain'

/** The terrain as it is to them, and its rebuild. */
function crossing() {
  const builders = new Map<string, () => Iterator<unknown>>()
  return {
    spreadsSlowWork: false, ready: true,
    buildsWithGround(name: string, steps: () => Iterator<unknown>, crossingsOnly?: boolean) {
      expect(crossingsOnly, 'no other rebuild may ask').toBe(true)
      builders.set(name, steps)
      return () => { builders.delete(name) }
    },
    begin() { this.spreadsSlowWork = true; this.ready = false },
    /** The pieces a rebuild gets through, at most `most`. Cut short, they are closed. */
    build(most = Infinity) {
      let pieces = 0
      for (const steps of builders.values()) {
        const job = steps()
        for (;;) {
          if (pieces >= most) { job.return?.(); return pieces }
          if (job.next().done) break
          pieces++
        }
      }
      return pieces
    },
    end() { this.ready = true; this.spreadsSlowWork = false },
  }
}

const world = (planet: string, seed: number): TerrainData => {
  applyPlanet(planet, seed)
  snapSeaLevel()
  return sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
}
const game = () => ({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), worldInView: true, isPaused: false }) as unknown as Game
const AT = { x: 0, y: -10, z: 0 }

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

describe('work that is mounted once, in a crossing', () => {
  it('plans the whale sharks and the sky floor of a Tropic in pieces', () => {
    const ground = crossing()
    let data = world('alpine', 7), placed: unknown
    const hooks = { ground, data: () => data, awaitsGround: () => false }
    const mount = mountWhaleSharks(game(), { ...hooks, vehicle: out => out.copy(AT as THREE.Vector3), selfId: () => 0, *others() {}, towed: () => false })
    const sky = mountSkyFloor(game(), { ...hooks, placed: site => { placed = site } })
    const frame = () => { mount.renderUpdate!(.016, 1); sky.renderUpdate!(.016, 1); return mount.sharks.currentPlan().families.length }
    try {
      frame()
      ground.begin()
      data = world('archipelago', 8526)
      for (let i = 0; i < 3; i++) expect(frame(), 'nobody asks by planning it there and then').toBe(0)
      expect(sky.site()).toBe(null)
      expect(ground.build()).toBeGreaterThan(100)
      expect(frame()).toBeGreaterThan(0)
      // The same as anybody finds who opens this world.
      const sea = { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }
      expect(mount.sharks.currentPlan().families).toEqual(planWorldWhaleSharks({ ...data }, sea, whaleSharkOptions()).families)
      expect(sky.site()).not.toBe(null)
      expect(placed).toBe(sky.site())
      ground.end()

      // On to another world, and broken off half way: the routes and the floor are the old ones.
      const plan = mount.sharks.currentPlan(), site = sky.site(), home = data
      ground.begin()
      data = world('archipelago', 3)
      expect(frame()).toBe(0)
      expect(placed, 'no mark on the map for a floor that is not there').toBe(null)
      ground.build(40)
      expect(frame()).toBe(0)
      world('archipelago', 8526)
      data = home
      ground.end()
      frame()
      expect(mount.sharks.currentPlan()).toBe(plan)
      expect(placed).toBe(site)
    } finally { mount.dispose!(); sky.dispose!() }
  }, 120_000)

  it('plans the slabs of a Glacial in pieces', () => {
    const ground = crossing()
    let data = world('alpine', 7), leads: LeadPlan | null = null
    const mount = mountFloes(game(), { ground, data: () => data, seed: () => data.seed, leads: () => leads, riders: () => [] })
    try {
      ground.begin()
      data = world('ice', 526290)
      const keeper = new LeadKeeper()
      keeper.sync(data, 1, true)
      leads = keeper.plan
      for (let i = 0; i < 3; i++) { mount.renderUpdate!(.016, 1); expect(mount.floes.count).toBe(0) }
      expect(floesUnderWay(), 'the animals wait for them').toBe(true)
      expect(ground.build()).toBeGreaterThan(100)
      mount.renderUpdate!(.016, 1)
      expect(mount.floes.count).toBeGreaterThan(0)
      expect(floesUnderWay()).toBe(false)
    } finally { mount.dispose!() }
  }, 120_000)
})
