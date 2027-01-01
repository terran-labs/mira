/**
 * Regression guard for #1346 ("Daydream crawls up the sand bank beside the Desert space base
 * for 10 to 14 seconds"):
 *
 * On worlds with #863 arrival wildlife ahead of spawn (such as Desert seed 42's fennec fox and
 * jerboa colony at x~300, z~228), `WildlifeAvoidBuffer` previously steered only outside
 * `steerR = buf + pad` (~6 m) while `evaluateGuard` enforced `WILDLIFE_GENTLE_SPEED` (2.4 m/s)
 * out to `WILDLIFE_GENTLE_RING` (11.5 m). Cruising vehicles therefore steered 7-9 m wide, sliced
 * straight through the 23 m gentle ring, and crawled at 1.3-2.4 m/s for 11-13 s.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { DAYDREAM_PERSONALITY } from '../../src/bots/Daydream'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import { createGroundPilot } from '../../src/bots/pilot/ground'
import {
  WildlifeAvoidBuffer,
  WILDLIFE_GENTLE_RING,
  WILDLIFE_GENTLE_SPEED,
  WILDLIFE_PASS_RING,
} from '../../src/bots/mind/wildlifeSteer'
import { createNavigator, pointsOfInterest } from '../../src/bots/nav'
import { buildSolidObstacleGrid } from '../../src/world/terrain/solidObstacleGrid'
import { generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { spawnPointAt } from '../../src/world/terrain/spawn'
import { spaceBaseSolids, spaceBaseTop } from '../../src/world/architecture/baseFootprint'
import { Arrival } from '../../src/world/creatures/arrival'
import { locate, mounds, planDrylands } from '../../src/world/creatures/drylandFauna/plan'
import { clearWildlifeSources, registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { applyPlanetForTest, resetPlanet } from './island'
import type { BotTerrain } from '../../src/bots/BotBrain'
import type { TerrainStaticObstacle } from '../../src/world/Terrain'
import '../../src/bots/params'

beforeAll(async () => { await initPhysics() })

const savedParams = params.snapshot('all')
afterEach(() => {
  clearWildlifeSources()
  params.applySnapshot(savedParams, 'preset')
})

describe('Daydream wide wildlife bypass (#1346)', () => {
  it('separates wide bypass clearance from tight halo and skips outer braking when already bypassing outside 11.5 m', () => {
    // Small animal 20 m ahead at (0, -20) with buf = 3.4 m (tight steerR = 6.0 m, wide = 12.5 m).
    registerWildlifeSource(visit => { visit(0, 0, -20, 0.45, 3.4, 'jerboa', 'jerboa', true, 12) })
    const buf = new WildlifeAvoidBuffer()
    buf.collect(0, 0, 0, 40, 2.6)

    // Ray passing 7.5 m to the side: clears tight steerR (6.0 m), but hits wide WILDLIFE_PASS_RING (12.5 m).
    const len75 = Math.hypot(7.5, -20)
    expect(buf.firstHit(7.5 / len75, -20 / len75, 28, false)).toBe(Infinity)
    expect(buf.firstHit(7.5 / len75, -20 / len75, 28, true)).toBeLessThan(Infinity)

    // Ray aimed at (20, -20) has perpendicular miss distance 14.14 m > 12.5 m: clears both tight and wide rings.
    const lenWide = Math.hypot(20, -20)
    expect(buf.firstHit(20 / lenWide, -20 / lenWide, 28, false)).toBe(Infinity)
    expect(buf.firstHit(20 / lenWide, -20 / lenWide, 28, true)).toBe(Infinity)

    // Outer guard check at dist = 14 m, passing cleanly 12.5 m wide (never entering 11.5 m gentle ring).
    clearWildlifeSources()
    registerWildlifeSource(visit => { visit(12.5, 0, -6.3, 0.45, 3.4, 'jerboa', 'jerboa', true, 12) })
    buf.collect(0, 0, 0, 30, 2.6)
    const bypassGuard = buf.evaluateGuard(0, -1, 0, -11, 0.75)
    expect(bypassGuard.speedLimit).toBe(Infinity)

    // Outer guard check at dist = 14 m when heading straight into the gentle ring: still brakes smoothly.
    clearWildlifeSources()
    registerWildlifeSource(visit => { visit(2.0, 0, -13.8, 0.45, 3.4, 'jerboa', 'jerboa', true, 12) })
    buf.collect(0, 0, 0, 30, 2.6)
    const entryGuard = buf.evaluateGuard(0, -1, 0, -11, 0.75)
    expect(entryGuard.speedLimit).toBeLessThan(6.0)

    // Inside WILDLIFE_GENTLE_RING (dist = 9 m): speed stays strictly capped at WILDLIFE_GENTLE_SPEED.
    clearWildlifeSources()
    registerWildlifeSource(visit => { visit(9.0, 0, 0, 0.45, 3.4, 'jerboa', 'jerboa', true, 12) })
    buf.collect(0, 0, 0, 30, 2.6)
    const insideGuard = buf.evaluateGuard(0, -1, 0, -5, 0.75)
    expect(insideGuard.speedLimit).toBeLessThanOrEqual(WILDLIFE_GENTLE_SPEED)
    expect(WILDLIFE_PASS_RING).toBeGreaterThan(WILDLIFE_GENTLE_RING)
  })

  it('clears the Desert seed 42 sand bank at normal pace across multiple Daydream drives while keeping wildlife etiquette', () => {
    const planet = applyPlanetForTest('desert', 42)
    const data = generateTerrain(42, planet.settings)
    const sampler = new HeightSampler(data)
    const solidGrid = buildSolidObstacleGrid(data, false)
    const staticObs: TerrainStaticObstacle[] = []
    if (data.monument) staticObs.push({ x: data.monument.x, z: data.monument.z, radius: data.monument.radius + 2.5, topY: data.monument.y + 45 })
    for (const sb of data.spaceBases ?? []) {
      const topY = spaceBaseTop(sb)
      staticObs.push({ x: sb.x, z: sb.z, radius: sb.footprintRadius + 6, topY, airOnly: true })
      for (const d of spaceBaseSolids(sb)) staticObs.push({ x: d.x, z: d.z, radius: d.r, topY, groundOnly: true })
    }

    const arrival = new Arrival(data, sampler)
    const site = planDrylands({ data, sampler, arrival }, planet.seaLevel)
    expect(site).toBeDefined()
    const animals: { x: number; y: number; z: number; r: number }[] = []
    const pt = { x: 0, z: 0 }
    for (const [u, v] of [...mounds, [0, 0] as const]) {
      locate(site!, u, v, pt)
      animals.push({ x: pt.x, y: sampler.heightAt(pt.x, pt.z), z: pt.z, r: 0.45 })
    }
    registerWildlifeSource(visit => {
      for (const a of animals) visit(a.x, a.y, a.z, a.r, 3.4, 'jerboa', 'jerboa', true, 12)
    })

    try {
      const rim = data.roads.find(r => r.kind === 'rim'), v = data.layout.volcano
      const terrain: BotTerrain = {
        size: data.size,
        wrapSize: data.size,
        heightAt: (x, z) => sampler.heightAt(x, z),
        normalAt: (x, z, out) => sampler.normalAt(x, z, out),
        liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, planet.seaLevel),
        spawnPoint: i => { const s = spawnPointAt(sampler, i); return { position: new Vector3(s.x, s.y, s.z), heading: s.heading } },
        roadPaths: () => data.roads,
        staticObstacles: () => staticObs,
        forEachSolidObstacleNear: (x, z, r, visit) => solidGrid.forEachNear(x, z, r, visit),
        summit: () => rim ? {
          x: v.x, z: v.z,
          rimRadius: rim.points.reduce((sum, p) => sum + Math.hypot(p.x - v.x, p.z - v.z), 0) / rim.points.length,
          rimHeight: rim.points.reduce((sum, p) => sum + p.y, 0) / rim.points.length,
          lake: data.lava.lake ? { radius: data.lava.lake.radius, surface: data.lava.lake.surface } : null,
        } : null,
        dispose() {},
      } as BotTerrain

      const spawn = terrain.spawnPoint(0)
      const navigator = createNavigator(terrain)
      const sights = pointsOfInterest(terrain)
      const DT = 0.02
      let bankDrives = 0

      for (let d = 0; d < 6; d++) {
        const w = createWorld(planet.gravity)
        try {
          createTerrainCollider(w, data)
          const game = { world: w, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
          const buggy = new MiraBuggy(game, terrain, spawn.position, spawn.heading)
          buggy.isLocal = true
          buggy.object.userData.autopilot = true
          const pilot = createPilot(buggy, terrain)!
          const mind = new Mind(buggy, terrain, pilot, {
            seed: `42:daydream:${d}:${120 + d * 17}`,
            personality: DAYDREAM_PERSONALITY,
            navigator,
            places: () => sights,
          })

          let enteredBank = false
          let slowBankS = 0
          let minAnimalDist = Infinity
          let maxSpeedWithin10m = 0

          for (let i = 0; i < 25 / DT; i++) {
            mind.step(DT, game.input.state)
            buggy.fixedUpdate(DT)
            w.step()
            buggy.postPhysics(DT)
            const p = buggy.body.translation()
            const vel = buggy.body.linvel()
            const spd = Math.hypot(vel.x, vel.z)
            if (p.z <= 245 && p.z >= 210 && p.x >= 280 && p.x <= 325) {
              enteredBank = true
              if (spd < 3.0) slowBankS += DT
            }
            for (const a of animals) {
              const dist = Math.hypot(p.x - a.x, p.z - a.z)
              if (dist < minAnimalDist) minAnimalDist = dist
              if (dist <= 10.0 && spd > maxSpeedWithin10m) maxSpeedWithin10m = spd
            }
          }

          if (enteredBank) {
            bankDrives++
            expect(slowBankS, `Drive ${d} crawled on the sand bank for ${slowBankS.toFixed(1)} s`).toBeLessThan(2.5)
          }
          expect(minAnimalDist, `Drive ${d} intruded inside 3.4 m small-fauna halo`).toBeGreaterThanOrEqual(3.4)
          expect(maxSpeedWithin10m, `Drive ${d} exceeded #795 3.5 m/s limit within 10 m`).toBeLessThan(3.5)
        } finally {
          w.free()
        }
      }
      expect(bankDrives, 'Expected several Desert seed 42 drives to cross the bank corridor').toBeGreaterThanOrEqual(4)
    } finally {
      resetPlanet()
    }
  }, 60000)

  it('falls back to the tight wildlife halo in a narrow corridor where no 12.5 m bypass exists', () => {
    // Animal at x = -2, z = -26 inside a narrow corridor bordered by steep walls at x < -6 and x > +10.
    // Tight pass at x ~ +6.5 (8.5 m from animal) is clear, while wide 12.5 m bypass is blocked by terrain walls.
    registerWildlifeSource(visit => { visit(-2, 0, -26, 0.45, 3.4, 'jerboa', 'jerboa', true, 12) })
    const world = createWorld(9.81)
    try {
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(512, 1, 512)
          .setTranslation(0, -1, 0)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      )
      const terrain: BotTerrain = {
        size: 1024,
        wrapSize: 1024,
        // Steep canyon walls outside x in [-6, 10] block wide 12.5 m bypasses while leaving x = +5..+9 flat.
        heightAt: (x) => (x < -6 || x > 10) ? 20 : 0,
        normalAt: (x, _z, out) => (x < -6 || x > 10) ? out.set(0.9, 0.43, 0) : out.set(0, 1, 0),
        spawnPoint: () => ({ position: new Vector3(0, 1.2, 0), heading: 0 }),
        dispose() {},
      }
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const buggy = new MiraBuggy(game, terrain, new Vector3(2, 1.0, 6), 0)
      buggy.isLocal = false
      buggy.botDriven = true
      const mind = new Mind(buggy, terrain, createGroundPilot(buggy, terrain), { seed: 'narrow-wildlife-fallback' })
      mind.hold({ x: 2, y: 0, z: -60 }, 8, 45)

      let minDist = Infinity
      let maxSpeedWithin10m = 0
      const DT = 0.02
      for (let i = 0; i < 1800; i++) {
        mind.step(DT, buggy.input)
        buggy.fixedUpdate(DT)
        world.step()
        buggy.postPhysics(DT)
        const p = buggy.body.translation(), vel = buggy.body.linvel()
        const sp = Math.hypot(vel.x, vel.z)
        const d = Math.hypot(p.x + 2, p.z + 26)
        if (d < minDist) minDist = d
        if (d <= 10.0 && sp > maxSpeedWithin10m) maxSpeedWithin10m = sp
        if (p.z < -52) break
      }
      expect(buggy.body.translation().z, 'Buggy should pass through the narrow corridor using the tight halo').toBeLessThan(-45)
      expect(minDist).toBeGreaterThanOrEqual(3.0)
      expect(maxSpeedWithin10m).toBeLessThan(3.5)
    } finally {
      world.free()
    }
  })
})
