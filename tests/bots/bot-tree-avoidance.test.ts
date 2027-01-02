/**
 * #762: Bots and Daydream steer cleanly around solid tree trunks without ramming or pinning,
 * while keeping coarse 12 m nav-grid forest corridors open.
 *
 * Covers:
 *  1. Zero-allocation O(1) SolidObstacleGrid filtering (solid trunks in, soft bushes/sprigs out,
 *     world-wrap seam accuracy, fast query latency).
 *  2. Dense synthetic tree-slalom corridor for BOTH `Mind` (roam/Daydream) and `BotBrain` ('chase'),
 *     including nose-against-trunk escape recovery.
 *  3. Real Alpine rev-1 forested groves on seeds 373048, 1 and 90210 (real `data.trees` + Rapier trunk
 *     colliders), comparing trunk impacts before vs after local avoidance.
 */
import { writeFileSync } from 'node:fs'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { createHovercraftPilot } from '../../src/bots/pilot/hovercraft'
import { AstraFloraPhysics } from '../../src/world/terrain/astraFloraPhysics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createGroundPilot } from '../../src/bots/pilot/ground'
import { createNavigator } from '../../src/bots/nav'
import * as botParams from '../../src/bots/params'
import { sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { applyWorldLink } from '../../src/world/planets'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { forEachTreeSolidNear, treeCollider } from '../../src/world/terrain/trees'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SolidObstacleGrid, buildSolidObstacleGrid, solidTreeStemRadius } from '../../src/world/terrain/solidObstacleGrid'

beforeAll(async () => { await initPhysics() })
const savedParams = params.snapshot('all')
afterEach(() => params.applySnapshot(savedParams, 'preset'))

const DT = 0.02

interface TrunkSpec { x: number; z: number; r: number }

function flatTrunkTerrain(world: RAPIER.World, trunks: readonly TrunkSpec[], includeGrid: boolean, size = 1024): BotTerrain {
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(size * 0.5, 1, size * 0.5).setTranslation(0, -1, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
  const xs = new Float32Array(trunks.length)
  const zs = new Float32Array(trunks.length)
  const rs = new Float32Array(trunks.length)
  for (let i = 0; i < trunks.length; i++) {
    const t = trunks[i]
    xs[i] = t.x; zs[i] = t.z; rs[i] = t.r
    world.createCollider(
      RAPIER.ColliderDesc.capsule(2.2, t.r).setTranslation(t.x, 2.2, t.z).setFriction(0.25).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    )
  }
  const grid = new SolidObstacleGrid(size, xs, zs, rs, trunks.length)
  return {
    size,
    wrapSize: size,
    heightAt: () => 0,
    normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new Vector3(0, 1.2, 0), heading: 0 }),
    ...(includeGrid ? { forEachSolidObstacleNear: (x, z, q, v) => grid.forEachNear(x, z, q, v) } : {}),
    dispose() {},
  }
}

const alpineCache = new Map<number, TerrainData>()
function alpineData(seed: number): TerrainData {
  let d = alpineCache.get(seed)
  if (!d) {
    applyWorldLink(sierraPlaytestURL(new URL('https://example.test/lab.html'), seed).searchParams.get('world')!)
    d = generateTerrain(seed, { ...currentTerrainSettings(), alpineRevision: 1 })
    alpineCache.set(seed, d)
  }
  return d
}

/**
 * Find a drivable, dry, forested stretch of Alpine rev-1 terrain (slope gentle, >= 10 solid
 * tree trunks along the 110 m corridor, at least 1 trunk directly near the straight chord).
 */
function findForestedCorridor(data: TerrainData, sampler: HeightSampler, grid: SolidObstacleGrid) {
  const n = new Vector3()
  const half = data.size * 0.42
  let best: { startX: number; startZ: number; goalX: number; goalZ: number; trunks: number } | null = null
  for (let gx = -half; gx <= half; gx += 40) {
    for (let gz = -half; gz <= half; gz += 40) {
      const h0 = sampler.heightAt(gx, gz)
      if (h0 < 4 || h0 > 95) continue
      if (sampler.normalAt(gx, gz, n).y < 0.90) continue
      // Ensure the start position itself isn't spawned inside a tree trunk.
      let startClear = true
      grid.forEachNear(gx, gz, 5.5, () => { startClear = false })
      if (!startClear) continue
      // Try 4 cardinal headings for a 110 m forested corridor.
      for (const [dx, dz] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
        const len = 110
        let ok = true
        for (let t = 0; t <= len; t += 10) {
          const x = gx + dx * t, z = gz + dz * t
          const h = sampler.heightAt(x, z)
          if (h < 3.5 || h > 110 || sampler.normalAt(x, z, n).y < 0.88) { ok = false; break }
        }
        if (!ok) continue
        let corridorTrunks = 0
        let centerlineTrunks = 0
        const midX = gx + dx * (len * 0.5), midZ = gz + dz * (len * 0.5)
        grid.forEachNear(midX, midZ, len * 0.55, (ox, oz, r) => {
          const rx = ox - gx, rz = oz - gz
          const along = rx * dx + rz * dz
          const side = Math.abs(rx * dz - rz * dx)
          if (along > 10 && along < len - 10 && side < 14) {
            corridorTrunks++
            if (side < r + 2.2) centerlineTrunks++
          }
        })
        if (centerlineTrunks >= 2 && corridorTrunks >= 12) {
          if (!best || corridorTrunks > best.trunks) {
            best = { startX: gx, startZ: gz, goalX: gx + dx * len, goalZ: gz + dz * len, trunks: corridorTrunks }
          }
        }
      }
    }
  }
  if (!best) throw new Error(`No forested corridor found on Alpine seed ${data.seed}`)
  return best
}

/** Exact oriented 2D box-vs-circle overlap against MiraBuggy's 1.37 x 2.10 m chassis footprint. */
function hullContactsTrunk(
  pos: { x: number; z: number },
  rot: { x: number; y: number; z: number; w: number },
  tx: number,
  tz: number,
  r: number,
): boolean {
  const fx = -2 * (rot.x * rot.z + rot.w * rot.y)
  const fz = -(1 - 2 * (rot.x * rot.x + rot.y * rot.y))
  const fl = Math.hypot(fx, fz) || 1
  const ux = fx / fl, uz = fz / fl
  const rx = -uz, rz = ux
  const dx = tx - pos.x, dz = tz - pos.z
  const localFwd = dx * ux + dz * uz
  const localRight = dx * rx + dz * rz
  const clampedFwd = Math.max(-2.1, Math.min(2.1, localFwd))
  const clampedRight = Math.max(-1.37, Math.min(1.37, localRight))
  const ex = localRight - clampedRight
  const ez = localFwd - clampedFwd
  // Small 0.08 m contact envelope to catch physical capsule-to-chassis touches reliably.
  const cr = r + 0.08
  return ex * ex + ez * ez < cr * cr
}

function runAlpineGroveDrive(seed: number, enableAvoidance: boolean, hover = false) {
  const data = alpineData(seed)
  const sampler = new HeightSampler(data)
  const grid = buildSolidObstacleGrid(data, true)
  const corridor = findForestedCorridor(data, sampler, grid)

  const world = createWorld(9.81)
  try {
    createTerrainCollider(world, data)
    // Use the same colliders and probe masks as a drive. A capsule at the grid
    // centre used to put the wheels on a trunk the real suspension ignores.
    const localTrunks: TrunkSpec[] = []
    const stems = new Set<number>()
    const midX = (corridor.startX + corridor.goalX) * 0.5
    const midZ = (corridor.startZ + corridor.goalZ) * 0.5
    forEachTreeSolidNear(data, true, midX, midZ, 120, solid => {
      const collider = world.createCollider(treeCollider(solid, solid.shape === 'cylinder'))
      stems.add(collider.handle)
      localTrunks.push({ x: solid.x, z: solid.z, r: solid.radius })
    })

    const terrain: BotTerrain = {
      size: data.size,
      wrapSize: data.size,
      heightAt: (x, z) => sampler.heightAt(x, z),
      normalAt: (x, z, out) => sampler.normalAt(x, z, out),
      liquidHeightAt: () => 0,
      spawnPoint: () => ({ position: new Vector3(corridor.startX, sampler.heightAt(corridor.startX, corridor.startZ) + 1.2, corridor.startZ), heading: 0 }),
      ...(enableAvoidance ? { forEachSolidObstacleNear: (x, z, q, v) => grid.forEachNear(x, z, q, v) } : {}),
      dispose() {},
    }
    const navigator = createNavigator(terrain)
    const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
    const heading = Math.atan2(-(corridor.goalX - corridor.startX), -(corridor.goalZ - corridor.startZ))
    const startY = sampler.heightAt(corridor.startX, corridor.startZ) + 1.2
    const start = new Vector3(corridor.startX, startY, corridor.startZ)
    const buggy = hover ? new Hovercraft(game, terrain, start, heading) : new MiraBuggy(game, terrain, start, heading)
    buggy.id = `alpine-${seed}`
    buggy.isLocal = false
    buggy.botDriven = true
    const pilot = hover ? createHovercraftPilot(buggy, terrain, world) : createGroundPilot(buggy, terrain)
    const mind = new Mind(buggy, terrain, pilot, { seed: `alpine-trees:${seed}`, navigator })
    mind.hold({ x: corridor.goalX, y: sampler.heightAt(corridor.goalX, corridor.goalZ), z: corridor.goalZ }, 8, 45)

    // Count distinct trunk impacts using the actual chassis hull (nose/center/tail) and monitor progress.
    const hitTrunks = new Set<number>()
    const trace: number[][] = []
    let fastestContact = 0, boxFrames = 0
    let contactFrames = 0
    let minGoalDist = Infinity
    for (let step = 0; step < 1300; step++) {
      const v = buggy.body.linvel()
      const speed = Math.hypot(v.x, v.z)
      mind.step(DT, buggy.input)
      buggy.fixedUpdate(DT)
      world.step()
      buggy.postPhysics(DT)
      const p = buggy.body.translation()
      const q = buggy.body.rotation()
      const gd = Math.hypot(p.x - corridor.goalX, p.z - corridor.goalZ)
      if (gd < minGoalDist) minGoalDist = gd
      let touching = false
      for (let i = 0; i < buggy.body.numColliders(); i++) {
        const hull = buggy.body.collider(i)
        if (hull.isSensor()) continue
        world.contactPairsWith(hull, other => {
          if (!stems.has(other.handle)) return
          world.contactPair(hull, other, m => {
            if (m.numSolverContacts() === 0) return
            touching = true
            hitTrunks.add(other.handle)
          })
        })
      }
      if (touching) {
        contactFrames++
        fastestContact = Math.max(fastestContact, speed)
      }
      if (localTrunks.some(t => hullContactsTrunk(p, q, t.x, t.z, t.r))) boxFrames++
      if (process.env.GROVE_TRACE && enableAvoidance) trace.push([p.x, p.z, speed, touching ? 1 : 0])
      if (gd < 10) break
    }
    const end = buggy.body.translation()
    const travelled = Math.hypot(end.x - corridor.startX, end.z - corridor.startZ)
    if (trace.length) writeFileSync(process.env.GROVE_TRACE + '/grove-' + seed + (hover ? '-hover' : '') + '.json', JSON.stringify({ seed, corridor, localTrunks, trace }))
    return { hitCount: hitTrunks.size, contactFrames, fastestContact, boxFrames, minGoalDist, travelled, corridorTrunks: corridor.trunks }
  } finally {
    world.free()
  }
}

describe('bot and Daydream tree-trunk avoidance (#762)', () => {
  it('indexes only solid tree trunks, wraps cleanly across world seams, and queries in O(1)', () => {
    // Solid stems get positive radius; soft bushes, crystals, and springy small cacti return 0.
    expect(solidTreeStemRadius(SPECIES.alpineFir, 1.0, 12345, true)).toBeGreaterThan(0.4)
    expect(solidTreeStemRadius(SPECIES.broadleaf, 1.0, 12345, true)).toBeGreaterThan(0.35)
    expect(solidTreeStemRadius(SPECIES.bush, 1.2, 12345, true)).toBe(0)
    expect(solidTreeStemRadius(SPECIES.crystal, 1.2, 12345, true)).toBe(0)
    expect(solidTreeStemRadius(SPECIES.cactus, 0.8, 12345, true)).toBe(0)
    expect(solidTreeStemRadius(SPECIES.cactus, 1.2, 12345, true)).toBeGreaterThan(0.3)

    // Seam wrapping: a trunk at x = -510 in a 1024 m world is only 4 m from a bot at x = +510.
    const wrapGrid = new SolidObstacleGrid(1024, new Float32Array([-510]), new Float32Array([0]), new Float32Array([0.6]), 1)
    const found: [number, number, number][] = []
    wrapGrid.forEachNear(510, 0, 10, (ox, oz, r) => found.push([ox, oz, r]))
    expect(found).toHaveLength(1)
    expect(found[0][0]).toBeCloseTo(514, 3)
    expect(found[0][1]).toBeCloseTo(0, 3)

    // O(1) latency check on full Alpine rev-1 terrain (~2,600+ trees), plus extra solid outcroppings.
    const data = alpineData(373048)
    const extraOutcroppings = [
      { x: 42, z: -78, radius: 4.5, topY: 18 },
      { x: -115, z: 210, radius: 3.2, topY: 12 },
    ]
    const baseGrid = buildSolidObstacleGrid(data, true)
    const grid = buildSolidObstacleGrid(data, true, extraOutcroppings)
    expect(baseGrid.count).toBeGreaterThan(1500)
    expect(grid.count).toBe(baseGrid.count + extraOutcroppings.length)
    let sawOutcropping = false
    grid.forEachNear(42, -78, 6, (ox, oz, r) => {
      if (Math.hypot(ox - 42, oz + 78) < 0.01 && Math.abs(r - 4.5) < 0.01) sawOutcropping = true
    })
    expect(sawOutcropping).toBe(true)
    let visited = 0
    const counter = () => { visited++ }
    for (let i = 0; i < 10_000; i++) {
      grid.forEachNear((i * 37) % 800 - 400, (i * 53) % 800 - 400, 18, counter)
    }
    expect(visited).toBeGreaterThan(0)
    // Spatial hashing must visit only nearby cells, not scan the full obstacle list per query.
    expect(visited).toBeLessThan(10_000 * grid.count * 0.05)
  })

  it('keeps cruising on clear ground beside a roadside trunk', () => {
    const world = createWorld(9.81)
    const stand = new AstraFloraPhysics(world, 1024)
    try {
      const terrain = flatTrunkTerrain(world, [], false)
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const buggy = new MiraBuggy(game, terrain, new Vector3(0, 1, 0), 0)
      const pilot = createGroundPilot(buggy, terrain)
      let cruise = 0
      const drive = pilot.drive.bind(pilot)
      pilot.drive = (goal, input, dt) => {
        cruise = goal.speed
        return drive(goal, input, dt)
      }
      function speed() {
        const mind = new Mind(buggy, terrain, pilot, { seed: 'roadside' })
        mind.hold({ x: 0, y: 0, z: -92 }, 6, 40)
        mind.step(DT, buggy.input)
        return cruise
      }
      const open = speed()
      expect(open).toBeGreaterThan(0)
      for (const x of [3, 4, 6, 8.4]) {
        for (const z of [-15, 0]) {
          stand.setSites(1024, [{ x, z, y: 0, radius: 0.45, height: 8 }], [])
          expect(speed()).toBe(open)
        }
      }
      console.log('roadside cruise', open, cruise)
    } finally {
      stand.dispose()
      world.free()
    }
  })

  it('the Hovercraft can cross an Alpine grove with its own pilot', () => {
    const drive = runAlpineGroveDrive(373048, true, true)
    console.log('hovercraft grove', drive)
    expect(drive.minGoalDist).toBeLessThan(15)
  })

  it('swerves Mind (roam / Daydream) cleanly through a dense synthetic tree slalom with zero trunk collisions', () => {
    const trunks: TrunkSpec[] = [
      { x: 0, z: -18, r: 0.6 },
      { x: 3.0, z: -32, r: 0.6 },
      { x: -2.8, z: -46, r: 0.6 },
      { x: 1.5, z: -60, r: 0.6 },
      { x: -1.8, z: -74, r: 0.6 },
      { x: 7.5, z: -18, r: 0.6 },
      { x: -7.5, z: -32, r: 0.6 },
      { x: 7.5, z: -46, r: 0.6 },
      { x: -7.5, z: -60, r: 0.6 },
    ]
    const world = createWorld(9.81)
    try {
      const terrain = flatTrunkTerrain(world, trunks, true)
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const buggy = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      buggy.id = 'slalom-mind'
      buggy.isLocal = false
      buggy.botDriven = true
      const pilot = createGroundPilot(buggy, terrain)
      const mind = new Mind(buggy, terrain, pilot, { seed: 'slalom-mind' })
      mind.hold({ x: 0, y: 0, z: -92 }, 6, 40)

      let hits = 0
      let maxAbsX = 0
      for (let i = 0; i < 900; i++) {
        mind.step(DT, buggy.input)
        buggy.fixedUpdate(DT)
        world.step()
        buggy.postPhysics(DT)
        const p = buggy.body.translation()
        const q = buggy.body.rotation()
        if (Math.abs(p.x) > maxAbsX) maxAbsX = Math.abs(p.x)
        for (const t of trunks) {
          if (hullContactsTrunk(p, q, t.x, t.z, t.r)) hits++
        }
        if (Math.hypot(p.x, p.z + 92) < 8) break
      }
      const end = buggy.body.translation()
      expect(hits, 'Mind hit a slalom trunk').toBe(0)
      expect(maxAbsX, 'Mind actively swerved laterally around trunks').toBeGreaterThan(2.0)
      expect(Math.hypot(end.x, end.z + 92), 'Mind reached goal past slalom').toBeLessThan(12)
    } finally {
      world.free()
    }
  })

  it('steers BotBrain in chase mood around trunks and escapes when nosed up against a trunk', () => {
    params.set(botParams.freeSpirit.def.id, 0)
    params.set(botParams.followYou.def.id, 0)
    params.set(botParams.aggression.def.id, 1)

    // 1. Direct chase with a solid trunk dead on the chord + flanking trunks.
    const trunks: TrunkSpec[] = [
      { x: 0, z: -20, r: 0.65 },
      { x: 2.2, z: -36, r: 0.65 },
      { x: -2.2, z: -52, r: 0.65 },
    ]
    const world = createWorld(9.81)
    try {
      const terrain = flatTrunkTerrain(world, trunks, true)
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const player = new MiraBuggy(game, terrain, new Vector3(0, 1.0, -75), 0)
      player.id = 'player'
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      bot.id = 'chaser'
      const brain = new BotBrain(game, terrain, bot, player, 0)
      brain.mood = 'chase'
      brain.setTargets([player])

      let hits = 0
      for (let i = 0; i < 800; i++) {
        brain.fixedUpdate(DT)
        bot.fixedUpdate(DT)
        player.fixedUpdate(DT)
        world.step()
        bot.postPhysics(DT)
        player.postPhysics(DT)
        const p = bot.body.translation()
        const q = bot.body.rotation()
        for (const t of trunks) {
          if (hullContactsTrunk(p, q, t.x, t.z, t.r)) hits++
        }
        if (Math.hypot(p.x, p.z + 75) < 10) break
      }
      const end = bot.body.translation()
      expect(hits, 'Chasing BotBrain hit a tree trunk').toBe(0)
      expect(Math.hypot(end.x, end.z + 75), 'Chasing BotBrain reached player around trunks').toBeLessThan(12)
    } finally {
      world.free()
    }

    // 2. Nosed right up against a trunk (2.4 m ahead, dead center): backs and turns cleanly off it.
    const world2 = createWorld(9.81)
    try {
      const terrain = flatTrunkTerrain(world2, [{ x: 0, z: -2.6, r: 0.65 }], true)
      const game = { world: world2, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const player = new MiraBuggy(game, terrain, new Vector3(0, 1.0, -35), 0)
      player.id = 'player'
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      bot.id = 'nosed'
      const brain = new BotBrain(game, terrain, bot, player, 1)
      brain.mood = 'chase'
      brain.setTargets([player])

      for (let i = 0; i < 600; i++) {
        brain.fixedUpdate(DT)
        bot.fixedUpdate(DT)
        player.fixedUpdate(DT)
        world2.step()
        bot.postPhysics(DT)
        player.postPhysics(DT)
        const p = bot.body.translation()
        if (Math.hypot(p.x, p.z + 35) < 10) break
      }
      const end = bot.body.translation()
      expect(end.z, 'Bot escaped nose-against-trunk pin and drove past it').toBeLessThan(-20)
    } finally {
      world2.free()
    }
  })

  it.each([373048, 1, 90210] as const)('threads real forested Alpine rev-1 groves cleanly on seed %i without ramming trunks', (seed) => {
    const before = runAlpineGroveDrive(seed, false)
    const after = runAlpineGroveDrive(seed, true)
    console.log(`[bot-trees] seed=${seed} trunks=${after.corridorTrunks}: BEFORE hits=${before.hitCount} (frames=${before.contactFrames}, minDist=${before.minGoalDist.toFixed(1)} m) -> AFTER hits=${after.hitCount} (frames=${after.contactFrames}, minDist=${after.minGoalDist.toFixed(1)} m, travelled=${after.travelled.toFixed(1)} m, peak=${after.fastestContact.toFixed(2)} m/s, box=${after.boxFrames})`)
    // Before avoidance, bots slam into grove trunks and stall; after avoidance, they thread all
    // the way through the 110 m Alpine grove with dramatically fewer trunk contacts and zero pinning.
    expect(before.hitCount, `seed ${seed}: baseline should encounter grove trunks`).toBeGreaterThanOrEqual(1)
    expect(before.minGoalDist, `seed ${seed}: baseline should stall before reaching goal`).toBeGreaterThan(20)
    expect(after.fastestContact, 'no impact above walking pace').toBeLessThanOrEqual(1.5)
    expect(after.contactFrames, `seed ${seed}: trunk contact frames should drop sharply`).toBeLessThan(before.contactFrames * 0.4)
    expect(after.minGoalDist, `seed ${seed}: bot should reach the far side of the Alpine grove`).toBeLessThan(15)
    expect(after.travelled, `seed ${seed}: bot should traverse the full grove without pinning`).toBeGreaterThan(90)
  })
})
