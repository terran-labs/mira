/**
 * Blocking invariants for Alpine Rev 2 multi-lake wheeled bot avoidance (#798),
 * Alpine Rev 2 wildlife registry & minimap marks (#795, #799), and bot navigation
 * around #710 Astra solid flora trunk capsules.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { BotBrain, isSafeGround, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { SolidAvoidBuffer, solidAvoidMargin } from '../../src/bots/mind/obstacleSteer'
import { createPilot } from '../../src/bots/pilot'
import { createNavigator } from '../../src/bots/nav'
import { applyPlanet } from '../../src/world/planets'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, isLandlocked } from '../../src/world/terrain/settings'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { AstraFloraPhysics } from '../../src/world/terrain/astraFloraPhysics'
import { createWorldFauna, hasWorldFaunaRecipe } from '../../src/world/creatures/worldFauna'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { WildlifeMarks } from '../../src/ui/wildlifeMarks'

beforeAll(initPhysics)
const savedParams = params.snapshot('all')
afterEach(() => params.applySnapshot(savedParams, 'preset'))

function buildAlpineRev2(seed: number): { data: TerrainData; sampler: HeightSampler; terrain: BotTerrain; sea: number } {
  applyPlanet('alpine', seed, { fresh: true })
  const settings = { ...currentTerrainSettings(), alpineRevision: 2 }
  const data = generateTerrain(seed, settings)
  const sampler = new HeightSampler(data)
  const sea = isLandlocked(data.settings) ? -1e6 : worldLavaAltitude.value
  const spawn = data.layout.spawns[0]
  const terrain: BotTerrain = {
    size: data.size,
    wrapSize: data.size,
    heightAt: (x, z) => sampler.heightAt(x, z),
    normalAt: (x, z, out) => sampler.normalAt(x, z, out),
    liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, sea),
    liquidLevelAt: (x, z) => lavaSurfaceAt(data.lava, x, z, sea),
    liquidKindAt: (x, z) => (lavaSurfaceAt(data.lava, x, z, sea) > sampler.heightAt(x, z) ? 'water' : null),
    spawnPoint: () => ({ position: new Vector3(spawn.x, sampler.heightAt(spawn.x, spawn.z) + 1.2, spawn.z), heading: 0 }),
    dispose() {},
  }
  return { data, sampler, terrain, sea }
}

describe('Alpine Rev 2 multi-lake bot avoidance, wildlife marks, and #710 Astra trunk steering', () => {
  it('detects every elevated Rev 2 lake and enforces the 0.5 m shoreline buffer across Seeds 1, 4, and 373048', () => {
    for (const seed of [1, 4, 373048]) {
      const { data, sampler, terrain } = buildAlpineRev2(seed)
      const lakes = freshwaterLakesOf(data)
      expect(lakes.length).toBeGreaterThanOrEqual(4)
      for (const lake of lakes) {
        expect(terrain.liquidHeightAt!(lake.x, lake.z)).toBeGreaterThanOrEqual(lake.elevation - 0.01)
        expect(isSafeGround(terrain, lake.x, lake.z)).toBe(false)
        for (let ang = 0; ang < 8; ang++) {
          const a = (ang * Math.PI) / 4
          const ux = Math.cos(a), uz = Math.sin(a)
          for (let d = 0; d <= lake.radius; d += 2) {
            const px = lake.x + ux * d, pz = lake.z + uz * d
            const g = sampler.heightAt(px, pz)
            const surf = terrain.liquidHeightAt!(px, pz)
            if (g <= surf + 0.45) {
              expect(isSafeGround(terrain, px, pz), `seed ${seed} lake (${lake.x},${lake.z}) wet bank must be unsafe`).toBe(false)
            }
          }
        }
      }
    }
  })

  it('keeps wheeled Buggy, Omega, and Cyber bots dry on Alpine Rev 2 Seed 4 near-pad tarn when chasing a target inside the lake', () => {
    const { data, sampler, terrain } = buildAlpineRev2(4)
    const lakes = freshwaterLakesOf(data)
    const primary = lakes.find(l => l.primary) ?? lakes[0]
    const spawn = data.layout.spawns[0]

    const world = createWorld(9.81)
    createTerrainCollider(world, data)
    const navigator = createNavigator(terrain)
    const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game

    params.set('bots.followYou', 1)
    params.set('bots.playfulness', 1)
    params.set('bots.playfulZorb', true)

    const dx = primary.x - spawn.x, dz = primary.z - spawn.z
    const dist = Math.hypot(dx, dz) || 1
    const ux = dx / dist, uz = dz / dist
    const rx = -uz, rz = ux
    const heading = Math.atan2(-ux, -uz)

    let shoreD = Math.max(20, dist - primary.radius)
    for (let d = 10; d < dist; d += 1) {
      if (sampler.heightAt(spawn.x + ux * d, spawn.z + uz * d) < primary.elevation) { shoreD = d; break }
    }
    const startD = Math.max(0, shoreD - 22)
    const sx = spawn.x + ux * startD, sz = spawn.z + uz * startD
    const player = new MiraBuggy(game, terrain, new Vector3(primary.x, primary.elevation - 1, primary.z), heading)
    player.id = 'player'

    const bots = [
      new MiraBuggy(game, terrain, new Vector3(sx, sampler.heightAt(sx, sz) + 1.1, sz), heading),
      new Omega(game, terrain, new Vector3(sx + rx * 6, sampler.heightAt(sx + rx * 6, sz + rz * 6) + 1.4, sz + rz * 6), heading),
      new Cyber(game, terrain, new Vector3(sx - rx * 6, sampler.heightAt(sx - rx * 6, sz - rz * 6) + 1.4, sz - rz * 6), heading),
    ]
    const all = [player, ...bots]
    const brains = bots.map((v, i) => {
      v.id = `rev2-bot-${v.kind}`
      const brain = new BotBrain(game, terrain, v, player, i)
      brain.navigator = navigator
      brain.mind = new Mind(v, terrain, createPilot(v, terrain)!, { seed: `rev2-4-${v.kind}`, navigator, others: () => all })
      brain.mood = 'chase'
      brain.setTargets([player])
      brain.setPeers(bots)
      return { v, brain, minClearance: Infinity }
    })

    try {
      const steps = Math.round(12 / FIXED_DT)
      for (let step = 0; step < steps; step++) {
        player.body.setTranslation({ x: primary.x, y: primary.elevation - 1, z: primary.z }, true)
        player.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        for (const item of brains) {
          item.brain.fixedUpdate(FIXED_DT)
          item.v.fixedUpdate(FIXED_DT)
        }
        world.step()
        for (const item of brains) {
          const p = item.v.body.translation()
          const clr = sampler.heightAt(p.x, p.z) - terrain.liquidHeightAt!(p.x, p.z)
          if (clr < item.minClearance) item.minClearance = clr
        }
      }
      for (const item of brains) {
        expect(item.minClearance, `${item.v.kind} stayed dry on Alpine Rev 2 Seed 4`).toBeGreaterThan(0.2)
      }
    } finally {
      for (const v of all) v.dispose()
      world.free()
    }
  })

  it('registers Alpine Rev 2 wildlife marks (#799) and wildlife clearance sources (#795) on Seed 4 near-pad tarn', () => {
    const { data, sampler, terrain } = buildAlpineRev2(4)
    expect(hasWorldFaunaRecipe(data)).toBe(true)
    const scene = new Scene()
    const fakeGame = {
      scene,
      camera: { position: new Vector3() },
      add<T>(sys: T) { return sys },
      remove() {},
    } as unknown as Game
    const fauna = createWorldFauna({
      game: fakeGame,
      data,
      sampler,
      liquidHeightAt: (x, z) => terrain.liquidHeightAt!(x, z),
      clear: () => true,
    })
    expect(fauna).toBeDefined()
    try {
      const marks = new WildlifeMarks()
      marks.update(data.size, true)
      expect(marks.count).toBeGreaterThanOrEqual(1)
      expect(marks.points[0]!.kind).toBe('deer')
      expect(marks.points[0]!.members).toBeGreaterThanOrEqual(2)

      let registeredCount = 0
      forEachWildlife(() => { registeredCount++ })
      expect(registeredCount).toBeGreaterThanOrEqual(3)
    } finally {
      fauna!.dispose()
    }
    const afterMarks = new WildlifeMarks()
    afterMarks.update(data.size, true)
    expect(afterMarks.count).toBe(0)
  })

  it('exposes #710 Astra solid trunks to SolidAvoidBuffer across wrap seams and lets wheeled bots steer clear without wedging', () => {
    const worldSize = 1024

    // 1. Unit check: wrap-seam visibility & clean disposal in SolidAvoidBuffer
    const flora = new AstraFloraPhysics(undefined, worldSize)
    flora.setSites(worldSize, [{ x: 510, y: 0, z: 0, radius: 1.4, height: 14 }], [])
    const flatTerrain: BotTerrain = {
      size: worldSize,
      wrapSize: worldSize,
      heightAt: () => 0,
      normalAt: (_x, _z, out) => out.set(0, 1, 0),
      spawnPoint: () => ({ position: new Vector3(0, 1.2, 0), heading: 0 }),
      dispose() {},
    }
    const buf = new SolidAvoidBuffer()
    try {
      // Query across the +/- 512 wrap seam from x = -506 (8 m away from x = +510)
      const found = buf.collect(flatTerrain, -506, 0, 16, solidAvoidMargin('buggy'))
      expect(found).toBe(1)
      // Looking toward -X (crossing seam toward +510) sees the trunk at ~4.55 m (8 - (1.4 + 2.05))
      const hit = buf.firstHit(-1, 0, 16)
      expect(hit).toBeLessThan(6)
      expect(hit).toBeGreaterThan(2)
      const ahead = buf.nearestAhead(-1, 0, 10)
      expect(ahead).not.toBeNull()
    } finally {
      flora.dispose()
    }
    expect(buf.collect(flatTerrain, -506, 0, 16, solidAvoidMargin('buggy'))).toBe(0)

    // 2. Real Rapier physics simulation: Buggy bot steered straight at a #710 Cathedral Fig trunk swerves cleanly past it
    const simWorld = createWorld(9.81)
    simWorld.createCollider(RAPIER.ColliderDesc.cuboid(200, 1, 200).setTranslation(0, -1, 0))
    const trunkZ = -22
    const simFlora = new AstraFloraPhysics(simWorld, worldSize)
    simFlora.setSites(worldSize, [{ x: 0, y: 0, z: trunkZ, radius: 1.5, height: 14 }], [])
    simFlora.syncColliders(0, 0)

    const game = { world: simWorld, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
    const goal = new MiraBuggy(game, flatTerrain, new Vector3(0, 1.1, -52), 0)
    const bot = new MiraBuggy(game, flatTerrain, new Vector3(0, 1.1, 0), 0)
    const brain = new BotBrain(game, flatTerrain, bot, goal, 0)
    brain.mind = new Mind(bot, flatTerrain, createPilot(bot, flatTerrain)!, { seed: 'astra-trunk-bot', others: () => [goal, bot] })
    brain.mood = 'chase'
    brain.setTargets([goal])
    brain.setPeers([bot])

    try {
      const steps = Math.round(8 / FIXED_DT)
      for (let step = 0; step < steps; step++) {
        goal.body.setTranslation({ x: 0, y: 1.1, z: -52 }, true)
        goal.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        brain.fixedUpdate(FIXED_DT)
        bot.fixedUpdate(FIXED_DT)
        simWorld.step()
      }
      const end = bot.body.translation()
      // Bot steered smoothly past the trunk at z = -22 instead of getting wedged in front of it!
      expect(end.z).toBeLessThan(-32)
    } finally {
      simFlora.dispose()
      bot.dispose()
      goal.dispose()
      simWorld.free()
    }
  })
})
