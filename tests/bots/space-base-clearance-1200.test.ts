/**
 * #1200: Daydream and bots (buggy, hovercraft, jet) leave space-base pads/spots cleanly and
 * navigate through and around space bases without slamming into columns, ramps, decks, or shards.
 *
 * Bugs this catches:
 *  1. `forEachSolidObstacleNear` omitted space-base solids, so local steering (`Mind.steerClear`
 *     and `BotBrain` chase) clipped columns, ramp sides, and overhanging volcanic/obsidian `shard`
 *     blades whose lean extended past `p.width * 0.5`.
 *  2. `SolidAvoidBuffer.firstHit` rejected tangential/outward escape rays when a vehicle grazed the
 *     inflated margin of a large base disc (> 4.5 m).
 *  3. `jet.ts` (`stillSurface`) and `Mind.ts` (aircraft wall/altitude lookahead) ignored
 *     `terrain.staticObstacles()`, so jets taking off from arrival spots or cruising over bases
 *     flew straight into Glacial and Desert space-base decks and ramps.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { cleanRecipeId } from '../../shared/recipes'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Jet } from '../../src/vehicles/Jet'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { solidAvoidMargin } from '../../src/bots/mind/obstacleSteer'
import { createPilot } from '../../src/bots/pilot'
import { createGroundPilot, GROUND_PROFILE } from '../../src/bots/pilot/ground'
import { createNavigator } from '../../src/bots/nav'
import { spaceBaseOverhangs, spaceBaseSolids, spaceBaseSteerSolids, spaceBaseTop } from '../../src/world/architecture/baseFootprint'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { generateWorldSpaceBase } from '../../src/world/architecture/archetypes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { buildSolidObstacleGrid } from '../../src/world/terrain/solidObstacleGrid'
import type { TerrainStaticObstacle } from '../../src/world/Terrain'

beforeAll(async () => { await initPhysics() })
const savedParams = params.snapshot('all')
afterEach(() => params.applySnapshot(savedParams, 'preset'))

const DT = 0.02

function buildBaseWorld(planetId: string, seedOverride?: number) {
  const recipe = PLANETS.find(p => p.id === planetId)!
  const biome = cleanRecipeId(recipe.id)!
  const seed = seedOverride ?? canonicalSeed(biome)
  const data = generateTerrain(seed, { ...settingsForRecipe(recipe), spaceBases: 2 })
  const base = data.spaceBases?.[0]
  if (!base || !base.featured) throw new Error(`No featured space base on ${planetId} seed ${seed}`)
  const sampler = new HeightSampler(data)
  const world = createWorld(9.81)
  createTerrainCollider(world, data)

  const source = base.plan ?? generateWorldSpaceBase(base.archetype, base.look, base.seed)
  const { plan, detail } = gardenDesign(base.featured.biome, source)
  const c = Math.cos(base.yaw), s = Math.sin(base.yaw)
  const localGroundY = (lx: number, lz: number) =>
    sampler.heightAt(base.x + lx * c + lz * s, base.z - lx * s + lz * c) - base.y
  const built = buildSpaceBaseGeometry(plan, 1, true, localGroundY, detail)
  const baseCol = attachSpaceBaseCollider(world, built, { x: base.x, y: base.y, z: base.z }, base.yaw)

  const obs: TerrainStaticObstacle[] = []
  for (const sb of data.spaceBases ?? []) {
    const topY = spaceBaseTop(sb)
    obs.push({ x: sb.x, z: sb.z, radius: sb.footprintRadius + 6, topY, airOnly: true })
    for (const d of spaceBaseSolids(sb)) obs.push({ x: d.x, z: d.z, radius: d.r, topY: d.top, groundOnly: true })
    for (const d of spaceBaseOverhangs(sb)) obs.push({ x: d.x, z: d.z, radius: d.r, topY: d.top, airOnly: true, groundOnly: true })
  }
  const grid = buildSolidObstacleGrid(data, true)
  const size = data.size, half = size * 0.5
  const terrain: BotTerrain = {
    size,
    wrapSize: size,
    data,
    heightAt: (x, z) => sampler.heightAt(x, z),
    normalAt: (x, z, out) => sampler.normalAt(x, z, out),
    liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, -1e3),
    staticObstacles: () => obs,
    forEachSolidObstacleNear: (x, z, queryRadius, visit) => {
      grid.forEachNear(x, z, queryRadius, visit)
      for (const sb of data.spaceBases ?? []) {
        const outer = Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + 12 + queryRadius
        let bdx = sb.x - x
        if (bdx > half || bdx < -half) bdx = wrapDelta(x, sb.x, size)
        if (bdx > outer || bdx < -outer) continue
        let bdz = sb.z - z
        if (bdz > half || bdz < -half) bdz = wrapDelta(z, sb.z, size)
        if (bdz > outer || bdz < -outer) continue
        if (bdx * bdx + bdz * bdz > outer * outer) continue
        for (const d of spaceBaseSteerSolids(sb)) {
          const reach = queryRadius + d.r
          let dx = d.x - x
          if (dx > half || dx < -half) dx = wrapDelta(x, d.x, size)
          if (dx > reach || dx < -reach) continue
          let dz = d.z - z
          if (dz > half || dz < -half) dz = wrapDelta(z, d.z, size)
          if (dz > reach || dz < -reach) continue
          if (dx * dx + dz * dz <= reach * reach) visit(x + dx, z + dz, d.r)
        }
      }
    },
    roadPaths: () => data.roads,
    spawnPoint: () => ({
      position: new Vector3(base.featured!.x, sampler.heightAt(base.featured!.x, base.featured!.z) + 1.2, base.featured!.z),
      heading: base.featured!.heading,
    }),
    dispose() {},
  }
  const nav = createNavigator(terrain)
  const hasBaseContact = (v: MiraBuggy | Jet) => {
    let hit = false
    for (let ci = 0; ci < v.body.numColliders(); ci++) {
      world.contactPair(v.body.collider(ci), baseCol, (m) => { if (m.numContacts() > 0) hit = true })
    }
    return hit
  }
  return { world, data, base, sampler, terrain, nav, hasBaseContact }
}

describe('space-base obstacle clearance for Daydream and bots (#1200)', () => {
  it('covers leaning volcanic/obsidian shard faces at vehicle height and keeps arrival yards clear for steering', () => {
    const buggyMargin = solidAvoidMargin('buggy')
    for (const pid of ['ice', 'archipelago', 'desert', 'volcanic', 'obsidian'] as const) {
      const recipe = PLANETS.find(p => p.id === pid)!
      const biome = cleanRecipeId(recipe.id)!
      const data = generateTerrain(canonicalSeed(biome), { ...settingsForRecipe(recipe), spaceBases: 2 })
      const base = data.spaceBases?.[0]
      if (!base?.featured) continue
      const steer = spaceBaseSteerSolids(base)
      expect(steer.length).toBeGreaterThan(0)
      // Every arrival place keeps clear of local steering solids even with buggy margin added.
      const places = [{ x: base.featured.x, z: base.featured.z }, ...base.featured.spots]
      for (const p of places) {
        for (const d of steer) {
          expect(Math.hypot(p.x - d.x, p.z - d.z) - d.r, `${pid} arrival spot clearance`).toBeGreaterThanOrEqual(buggyMargin)
        }
      }
      // Leaning shards on volcanic/obsidian must be covered past their foot width at car height.
      if (pid === 'volcanic' || pid === 'obsidian') {
        const shards = (base.plan?.primitives ?? []).filter(pr => pr.kind === 'shard')
        expect(shards.length).toBeGreaterThan(0)
        for (const sh of shards) {
          if (sh.kind !== 'shard') continue
          const c = Math.cos(base.yaw), s = Math.sin(base.yaw)
          const wx = base.x + sh.x * c + sh.z * s, wz = base.z - sh.x * s + sh.z * c
          const disc = steer.find(d => Math.hypot(d.x - wx, d.z - wz) < 0.5)
          expect(disc, `${pid} shard solid disc`).toBeDefined()
          expect(disc!.r).toBeGreaterThan(sh.width * 0.5)
        }
      }
    }
  }, 90000) // It makes five worlds of its own.

  it.each([
    { pid: 'ice', label: 'Glacial' },
    { pid: 'archipelago', label: 'Tropic' },
    { pid: 'desert', label: 'Desert' },
    { pid: 'volcanic', label: 'Volcanic' },
  ])('Daydream and wheeled bots leave and cross the $label space base without hard base hits or stalling', ({ pid }) => {
    const { world, base, sampler, terrain, nav, hasBaseContact } = buildBaseWorld(pid)
    try {
      const pad = base.featured!
      // 1. Daydream from the arrival pad leaves promptly with zero hard base hits.
      {
        const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
        const buggy = new MiraBuggy(game, terrain, new Vector3(pad.x, sampler.heightAt(pad.x, pad.z) + 1.2, pad.z), pad.heading)
        buggy.id = `dd-${pid}`; buggy.isLocal = false; buggy.botDriven = true
        const mind = new Mind(buggy, terrain, createGroundPilot(buggy, terrain), { seed: `dd:${pid}:0`, navigator: nav })
        let maxD = 0, hardHits = 0, prevSpd = 0
        for (let step = 0; step < 1200; step++) {
          mind.step(DT, buggy.input); buggy.fixedUpdate(DT); world.step(); buggy.postPhysics(DT)
          const p = buggy.body.translation(), v = buggy.body.linvel(), spd = Math.hypot(v.x, v.z)
          const d = Math.hypot(p.x - pad.x, p.z - pad.z)
          if (d > maxD) maxD = d
          if (hasBaseContact(buggy) && prevSpd - spd > 1.5) hardHits++
          prevSpd = spd
        }
        expect(maxD, `${pid} Daydream should leave the space base`).toBeGreaterThan(40)
        expect(hardHits, `${pid} Daydream hard impacts with base`).toBe(0)
        buggy.dispose()
      }

      // 2. Chasing BotBrain following a moving player from an arrival spot clears the base without hard hits or pinning.
      {
        const sp1 = pad.spots[0] ?? { x: pad.x + 8, z: pad.z }
        const pg = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
        const player = new MiraBuggy(pg, terrain, new Vector3(pad.x, sampler.heightAt(pad.x, pad.z) + 1.2, pad.z), pad.heading)
        player.id = `pl-${pid}`; player.isLocal = false; player.botDriven = true
        const pMind = new Mind(player, terrain, createGroundPilot(player, terrain), { seed: `pl-roam:${pid}`, navigator: nav })

        const bg = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
        const bot = new MiraBuggy(bg, terrain, new Vector3(sp1.x, sampler.heightAt(sp1.x, sp1.z) + 1.2, sp1.z), pad.heading)
        bot.id = `ch-${pid}`; bot.isLocal = false; bot.botDriven = true
        const brain = new BotBrain(bg, terrain, bot, player, 0)
        brain.navigator = nav
        brain.mind = new Mind(bot, terrain, createGroundPilot(bot, terrain), { seed: `ch:${pid}`, navigator: nav, others: () => [player, bot] })
        brain.mood = 'chase'; brain.setTargets([player]); brain.setPeers([player, bot])
        let hardHits = 0, pinnedSteps = 0, prevSpd = 0
        for (let step = 0; step < 1200; step++) {
          pMind.step(DT, player.input); brain.fixedUpdate(DT)
          player.fixedUpdate(DT); bot.fixedUpdate(DT); world.step()
          player.postPhysics(DT); bot.postPhysics(DT)
          const v = bot.body.linvel(), spd = Math.hypot(v.x, v.z)
          if (hasBaseContact(bot)) {
            if (prevSpd - spd > 1.5) hardHits++
            if (spd < 1.2) pinnedSteps++
          }
          prevSpd = spd
        }
        expect(hardHits, `${pid} chasing bot hard impacts with base`).toBe(0)
        expect(pinnedSteps, `${pid} chasing bot pinned against base`).toBeLessThan(25)
        player.dispose(); bot.dispose()
      }

      // 3. Mind bots driving across the space base from outside pass cleanly without pinning or hard hits.
      {
        const R = Math.max(45, base.footprintRadius + 8)
        let hardHits = 0, pinnedBots = 0
        for (let k = 0; k < 4; k++) {
          const a = (k / 4) * Math.PI * 2
          const sx = base.x + Math.cos(a) * R, sz = base.z + Math.sin(a) * R
          const gx = base.x - Math.cos(a) * R, gz = base.z - Math.sin(a) * R
          if (!nav.passable(sx, sz, GROUND_PROFILE) || !nav.passable(gx, gz, GROUND_PROFILE)) continue
          const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
          const buggy = new MiraBuggy(game, terrain, new Vector3(sx, sampler.heightAt(sx, sz) + 1.2, sz), Math.atan2(-(gx - sx), -(gz - sz)))
          buggy.id = `x-${pid}-${k}`; buggy.isLocal = false; buggy.botDriven = true
          const mind = new Mind(buggy, terrain, createGroundPilot(buggy, terrain), { seed: `x-${pid}-${k}`, navigator: nav })
          mind.hold({ x: gx, y: sampler.heightAt(gx, gz), z: gz }, 10, 40)
          let prev = 0, pin = 0
          for (let step = 0; step < 1000; step++) {
            mind.step(DT, buggy.input); buggy.fixedUpdate(DT); world.step(); buggy.postPhysics(DT)
            const v = buggy.body.linvel(), spd = Math.hypot(v.x, v.z)
            if (hasBaseContact(buggy)) { if (prev - spd > 1.5) hardHits++; if (spd < 1.2) pin++ }
            prev = spd
          }
          if (pin > 25) pinnedBots++
          buggy.dispose()
        }
        expect(hardHits, `${pid} crossing bots hard impacts`).toBe(0)
        expect(pinnedBots, `${pid} crossing bots pinned`).toBe(0)
      }
    } finally {
      world.free()
    }
  }, 60000)

  it.each([
    { pid: 'ice', label: 'Glacial' },
    { pid: 'desert', label: 'Desert' },
  ])('jet bots taking off from a $label space base climb over structures with zero base collisions', ({ pid }) => {
    const { world, base, sampler, terrain, nav, hasBaseContact } = buildBaseWorld(pid)
    try {
      const sp3 = base.featured!.spots[2] ?? { x: base.featured!.x, z: base.featured!.z + 8 }
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const jet = new Jet(game, terrain, new Vector3(sp3.x, sampler.heightAt(sp3.x, sp3.z) + 1.4, sp3.z), base.featured!.heading)
      jet.id = `jet-${pid}`; jet.isLocal = false; jet.botDriven = true
      const mind = new Mind(jet, terrain, createPilot(jet, terrain, world)!, { seed: `bot:${pid}:jet`, navigator: nav })
      let contacts = 0, maxY = -Infinity
      for (let step = 0; step < 1500; step++) {
        mind.step(DT, jet.input); jet.fixedUpdate(DT); world.step(); jet.postPhysics(DT)
        const p = jet.body.translation()
        if (p.y > maxY) maxY = p.y
        if (hasBaseContact(jet)) contacts++
      }
      expect(contacts, `${pid} jet hit space base`).toBe(0)
      expect(maxY, `${pid} jet climbed out cleanly`).toBeGreaterThan(base.y + 20)
      jet.dispose()
    } finally {
      world.free()
    }
  }, 60000)
})
