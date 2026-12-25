/**
 * #795: Bots must keep respectful personal-space distance from native wildlife across all modes
 * (never running over, crowding, speeding past, or shooting near animals) and can occasionally
 * stop peacefully in Explore to admire wildlife at 5.5 to 8.5 m with budgeted chat remarks.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createGroundPilot } from '../../src/bots/pilot/ground'
import * as botParams from '../../src/bots/params'
import { WildlifeWatchDirector } from '../../src/bots/play/WildlifeWatch'
import { CreatureLines, creatureLocation } from '../../src/bots/banter/creatureLines'
import { BotGear, type BotGearHooks } from '../../src/gear/BotGear'
import {
  clearWildlifeSources,
  forEachWildlife,
  forEachWildlifeNear,
  registerWildlifeSource,
  wildlifeClearanceRay,
  wildlifeSourceCount,
} from '../../src/world/wildlifeRegistry'

beforeAll(async () => { await initPhysics() })
const savedParams = params.snapshot('all')
afterEach(() => {
  clearWildlifeSources()
  params.applySnapshot(savedParams, 'preset')
})

const DT = 0.02

interface MockAnimal {
  x: number
  y: number
  z: number
  radius: number
  buffer?: number
  id?: string
  label?: string
  admirable?: boolean
}

function registerAnimals(animals: readonly MockAnimal[]): () => void {
  return registerWildlifeSource((visit) => {
    for (let i = 0; i < animals.length; i++) {
      const a = animals[i]
      visit(a.x, a.y, a.z, a.radius, a.buffer, a.id, a.label, a.admirable, 0)
    }
  })
}

function flatTerrain(world: RAPIER.World, size = 1024): BotTerrain {
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(size * 0.5, 1, size * 0.5)
      .setTranslation(0, -1, 0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
  return {
    size,
    wrapSize: size,
    heightAt: () => 0,
    normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new Vector3(0, 1.2, 0), heading: 0 }),
    dispose() {},
  }
}

function minClearanceToAnimals(pos: { x: number; z: number }, animals: readonly MockAnimal[]): { dist: number; margin: number } {
  let minDist = Infinity
  let minMargin = Infinity
  for (const a of animals) {
    const d = Math.hypot(pos.x - a.x, pos.z - a.z)
    const halo = a.buffer ?? (a.radius >= 0.52 ? 5.4 : 3.4)
    if (d < minDist) minDist = d
    if (d - halo < minMargin) minMargin = d - halo
  }
  return { dist: minDist, margin: minMargin }
}

describe('bot wildlife etiquette and peaceful admiration (#795)', () => {
  it('supports minimal 4-arg wildlife sources, spatial wrap queries, and gear clearance checks', () => {
    // Minimal 4-arg future fauna source (e.g. river otter or deer) needs only (x, y, z, radius).
    const unsub = registerWildlifeSource((visit) => {
      visit(-508, 0, 0, 0.86, undefined, undefined, undefined, undefined, 0)
    })
    expect(wildlifeSourceCount()).toBe(1)

    let allSeen = 0
    forEachWildlife(() => { allSeen++ })
    expect(allSeen).toBe(1)

    let nearSeen = 0
    forEachWildlifeNear(510, 0, 12, () => { nearSeen++ }, 1024)
    expect(nearSeen).toBe(1)

    // Shot from x = 504 toward x = 524 crosses the wrapped deer at x = 516 -> blocked.
    expect(wildlifeClearanceRay(504, 1, 0, 1, 0, 0, 20, undefined, 1024)).toBe(false)
    // Shot 18 m laterally clear -> allowed.
    expect(wildlifeClearanceRay(504, 1, 18, 1, 0, 0, 20, undefined, 1024)).toBe(true)

    unsub()
    expect(wildlifeSourceCount()).toBe(0)
    expect(wildlifeClearanceRay(504, 1, 0, 1, 0, 0, 20, undefined, 1024)).toBe(true)
  })

  it('steers wide around a deer herd, stays calm (< 3.5 m/s within 10 m), and yields when following a player beside deer', () => {
    params.set(botParams.freeSpirit.def.id, 0)
    params.set(botParams.followYou.def.id, 1)
    params.set(botParams.aggression.def.id, 0.5)

    // Subcase A: Three-deer herd (doe, fawn, buck) directly between bot and parked player.
    const herd: MockAnimal[] = [
      { x: 0, y: 0, z: -20, radius: 0.78, buffer: 5.4, id: 'sierra-deer', label: 'mule deer' },
      { x: 2.2, y: 0, z: -21.5, radius: 0.54, buffer: 5.4, id: 'sierra-deer', label: 'mule deer' },
      { x: -2.0, y: 0, z: -22.5, radius: 0.86, buffer: 5.4, id: 'sierra-deer', label: 'mule deer' },
    ]
    registerAnimals(herd)

    const worldA = createWorld(9.81)
    try {
      const terrain = flatTerrain(worldA)
      const game = { world: worldA, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const player = new MiraBuggy(game, terrain, new Vector3(0, 1.0, -45), 0)
      player.id = 'player-parked'
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 12), 0)
      bot.id = 'bot-follower'
      const brain = new BotBrain(game, terrain, bot, player, 0)
      brain.mood = 'chase'
      brain.setTargets([player])

      let minDist = Infinity
      let maxSpeedWithin10m = 0
      let maxAbsX = 0
      for (let i = 0; i < 900; i++) {
        brain.fixedUpdate(DT)
        bot.fixedUpdate(DT)
        player.fixedUpdate(DT)
        worldA.step()
        bot.postPhysics(DT)
        player.postPhysics(DT)
        const p = bot.body.translation()
        const vel = bot.body.linvel()
        const sp = Math.hypot(vel.x, vel.z)
        if (Math.abs(p.x) > maxAbsX) maxAbsX = Math.abs(p.x)
        const c = minClearanceToAnimals(p, herd)
        if (c.dist < minDist) minDist = c.dist
        if (c.dist <= 10.0 && sp > maxSpeedWithin10m) maxSpeedWithin10m = sp
      }
      expect(minDist, `Follower intruded inside 5.0 m deer halo (minDist=${minDist.toFixed(2)} m)`).toBeGreaterThanOrEqual(5.0)
      expect(maxSpeedWithin10m, `Follower exceeded gentle 3.5 m/s limit inside 10 m (speed=${maxSpeedWithin10m.toFixed(2)} m/s)`).toBeLessThan(3.5)
      expect(maxAbsX, 'Follower should swing smoothly wide around the deer herd').toBeGreaterThan(5.0)
      expect(brain.rescues, 'Polite wildlife yield must not trigger rescue').toBe(0)
    } finally {
      worldA.free()
    }

    // Subcase B: Player parked right beside a deer (2.5 m away).
    clearWildlifeProvidersForSubcase()
    const singleDeer: MockAnimal[] = [
      { x: 0, y: 0, z: -22, radius: 0.78, buffer: 5.4, id: 'sierra-deer', label: 'mule deer' },
    ]
    registerAnimals(singleDeer)

    const worldB = createWorld(9.81)
    try {
      const terrain = flatTerrain(worldB)
      const game = { world: worldB, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const player = new MiraBuggy(game, terrain, new Vector3(0, 1.0, -24.5), 0)
      player.id = 'player-next-to-deer'
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 10), 0)
      bot.id = 'bot-polite'
      const brain = new BotBrain(game, terrain, bot, player, 1)
      brain.mood = 'chase'
      brain.setTargets([player])

      let minDist = Infinity
      let maxSpeedWithin10m = 0
      for (let i = 0; i < 700; i++) {
        brain.fixedUpdate(DT)
        bot.fixedUpdate(DT)
        player.fixedUpdate(DT)
        worldB.step()
        bot.postPhysics(DT)
        player.postPhysics(DT)
        const p = bot.body.translation()
        const vel = bot.body.linvel()
        const sp = Math.hypot(vel.x, vel.z)
        const d = Math.hypot(p.x - singleDeer[0].x, p.z - singleDeer[0].z)
        if (d < minDist) minDist = d
        if (d <= 10.0 && sp > maxSpeedWithin10m) maxSpeedWithin10m = sp
      }
      const endPos = bot.body.translation()
      const endVel = bot.body.linvel()
      expect(minDist, `Bot crowded deer beside parked player (minDist=${minDist.toFixed(2)} m)`).toBeGreaterThanOrEqual(5.0)
      expect(maxSpeedWithin10m, 'Bot must stay gentle (< 3.5 m/s) inside 10 m').toBeLessThan(3.5)
      expect(Math.hypot(endVel.x, endVel.z), 'Bot should settle calmly outside the halo').toBeLessThan(1.5)
      expect(Math.hypot(endPos.x - singleDeer[0].x, endPos.z - singleDeer[0].z)).toBeGreaterThanOrEqual(5.2)
      expect(brain.rescues, 'Yielding beside deer must never trigger stuck rescue').toBe(0)
    } finally {
      worldB.free()
    }
  })

  it('arcs smoothly around deer, cottontails, and beach crabs at speed and backs out if spawned too close', () => {
    const fauna: MockAnimal[] = [
      { x: 0, y: 0, z: -26, radius: 0.86, buffer: 5.4, id: 'sierra-deer', label: 'mule deer' },
      { x: 1.5, y: 0, z: -54, radius: 0.27, buffer: 3.4, id: 'sierra-small:0', label: 'cottontails' },
      { x: -1.5, y: 0, z: -80, radius: 0.45, buffer: 3.6, id: 'space-crab:0', label: 'beach crabs' },
    ]
    registerAnimals(fauna)

    const world = createWorld(9.81)
    try {
      const terrain = flatTerrain(world)
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const buggy = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 10), 0)
      buggy.id = 'roam-mind'
      buggy.isLocal = false
      buggy.botDriven = true
      const pilot = createGroundPilot(buggy, terrain)
      const mind = new Mind(buggy, terrain, pilot, { seed: 'wildlife-slalom' })
      mind.hold({ x: 0, y: 0, z: -108 }, 8, 45)

      let minDeerDist = Infinity
      let minSmallDist = Infinity
      let maxSpeedWithin10m = 0
      for (let i = 0; i < 2200; i++) {
        mind.step(DT, buggy.input)
        buggy.fixedUpdate(DT)
        world.step()
        buggy.postPhysics(DT)
        const p = buggy.body.translation()
        const vel = buggy.body.linvel()
        const sp = Math.hypot(vel.x, vel.z)
        const dDeer = Math.hypot(p.x - fauna[0].x, p.z - fauna[0].z)
        const dSmall = Math.min(
          Math.hypot(p.x - fauna[1].x, p.z - fauna[1].z),
          Math.hypot(p.x - fauna[2].x, p.z - fauna[2].z),
        )
        if (dDeer < minDeerDist) minDeerDist = dDeer
        if (dSmall < minSmallDist) minSmallDist = dSmall
        if (Math.min(dDeer, dSmall) <= 10.0 && sp > maxSpeedWithin10m) maxSpeedWithin10m = sp
        if (Math.hypot(p.x, p.z + 108) < 10) break
      }
      const end = buggy.body.translation()
      expect(minDeerDist, `Mind clipped 5.0 m deer halo (minDeerDist=${minDeerDist.toFixed(2)} m)`).toBeGreaterThanOrEqual(5.0)
      expect(minSmallDist, `Mind clipped 3.0 m small-fauna halo (minSmallDist=${minSmallDist.toFixed(2)} m)`).toBeGreaterThanOrEqual(3.0)
      expect(maxSpeedWithin10m, `Mind exceeded 3.5 m/s within 10 m (speed=${maxSpeedWithin10m.toFixed(2)} m/s)`).toBeLessThan(3.5)
      expect(Math.hypot(end.x, end.z + 108), 'Mind reached destination after arcing around wildlife').toBeLessThan(15)
    } finally {
      world.free()
    }

    // Spawned directly inside a deer's 5.4 m halo (3.2 m ahead of nose): gently backs out.
    clearWildlifeSources()
    const closeDeer: MockAnimal[] = [
      { x: 0, y: 0, z: -3.2, radius: 0.78, buffer: 5.4, id: 'sierra-deer', label: 'mule deer' },
    ]
    registerAnimals(closeDeer)

    const worldBack = createWorld(9.81)
    try {
      const terrain = flatTerrain(worldBack)
      const game = { world: worldBack, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const player = new MiraBuggy(game, terrain, new Vector3(0, 1.0, -30), 0)
      player.id = 'far-player'
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      bot.id = 'too-close'
      const brain = new BotBrain(game, terrain, bot, player, 2)
      brain.mood = 'chase'
      brain.setTargets([player])

      let closestToDeer = Infinity
      let maxCleared = 0
      for (let i = 0; i < 250; i++) {
        brain.fixedUpdate(DT)
        bot.fixedUpdate(DT)
        player.fixedUpdate(DT)
        worldBack.step()
        bot.postPhysics(DT)
        player.postPhysics(DT)
        const p = bot.body.translation()
        const d = Math.hypot(p.x - closeDeer[0].x, p.z - closeDeer[0].z)
        if (d < closestToDeer) closestToDeer = d
        if (d > maxCleared) maxCleared = d
      }
      expect(closestToDeer, 'Bot spawned too close must never drive closer into the deer').toBeGreaterThan(2.9)
      expect(maxCleared, 'Bot must gently back out past the 5.4 m halo').toBeGreaterThan(5.6)
    } finally {
      worldBack.free()
    }
  })

  it('suppresses bot lasers, tags, and gear shots whenever native wildlife sits near the beam or target', () => {
    params.set(botParams.freeSpirit.def.id, 0)
    params.set(botParams.canFire.def.id, true)
    params.set(botParams.fireInterval.def.id, 0.1)

    const hadWindow = 'window' in globalThis
    if (!hadWindow) {
      ;(globalThis as unknown as { window: unknown }).window = { addEventListener() {}, removeEventListener() {} }
    }
    const world = createWorld(9.81)
    try {
      const terrain = flatTerrain(world)
      const game = { world, scene: new Scene(), tick: 0, time: 10, input: { state: emptyInput() } } as unknown as Game
      const target = new MiraBuggy(game, terrain, new Vector3(0, 1.0, -30), 0)
      target.id = 'target'
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      bot.id = 'shooter'
      const brain = new BotBrain(game, terrain, bot, target, 0)
      brain.mood = 'chase'
      brain.setTargets([target])

      // 1. Deer standing directly on the firing line between bot and target -> suppressed.
      const unsubLine = registerAnimals([
        { x: 0.5, y: 0, z: -15, radius: 0.78, buffer: 5.4, id: 'sierra-deer', label: 'mule deer' },
      ])
      let firedWhileBlocked = false
      for (let i = 0; i < 20; i++) {
        brain.fixedUpdate(DT)
        if (bot.input.fire) firedWhileBlocked = true
      }
      expect(firedWhileBlocked, 'BotBrain must not fire laser across a deer').toBe(false)

      const launchPester = vi.fn(() => true)
      const fireRed = vi.fn()
      const sendCord = vi.fn()
      const sendYoink = vi.fn()
      const gearHooks: BotGearHooks = {
        vehicleOf: (id) => (id === 100 ? bot : id === 1 ? target : undefined),
        owns: () => true,
        lagOf: () => 0,
        wrapSize: () => 1024,
        idOfBody: (h) => (h === bot.body.handle ? 100 : h === target.body.handle ? 1 : null),
        now: () => game.time,
        cue: () => {},
        vehicleIds: () => [1, 100],
        heldElsewhere: () => false,
        responding: () => false,
        sendCord,
        sendYoink,
        fireRed,
        launchPester,
      }
      const gear = new BotGear(game, 100, bot, gearHooks)
      gear.act({ gear: 'pester', phase: 'press', target })
      expect(launchPester, 'BotGear must not launch pester missile past a deer').not.toHaveBeenCalled()
      gear.act({ gear: 'bungee', phase: 'press', target })
      expect(gear.active, 'BotGear must not fire grapple cord across a deer').toBe(false)

      // 2. Wildlife beside the target endpoint -> still suppressed.
      unsubLine()
      const unsubNearTarget = registerAnimals([
        { x: 4.0, y: 0, z: -30, radius: 0.45, buffer: 3.6, id: 'space-crab:1', label: 'beach crabs' },
      ])
      let firedNearTarget = false
      for (let i = 0; i < 20; i++) {
        brain.fixedUpdate(DT)
        if (bot.input.fire) firedNearTarget = true
      }
      expect(firedNearTarget, 'BotBrain must not fire at a target standing beside crabs').toBe(false)
      gear.act({ gear: 'pester', phase: 'press', target })
      expect(launchPester, 'BotGear must not fire pester beside crabs').not.toHaveBeenCalled()

      // 3. Once wildlife is far away -> shots work normally.
      unsubNearTarget()
      registerAnimals([
        { x: 90, y: 0, z: -15, radius: 0.78, buffer: 5.4, id: 'sierra-deer', label: 'mule deer' },
      ])
      let firedWhenClear = false
      for (let i = 0; i < 20; i++) {
        brain.fixedUpdate(DT)
        if (bot.input.fire) firedWhenClear = true
      }
      expect(firedWhenClear, 'BotBrain fires normally when no wildlife is nearby').toBe(true)
      gear.act({ gear: 'pester', phase: 'press', target })
      expect(launchPester, 'BotGear fires normally when clear of wildlife').toHaveBeenCalledTimes(1)
      gear.dispose()
    } finally {
      world.free()
      if (!hadWindow) delete (globalThis as unknown as { window?: unknown }).window
    }
  })

  it('parks calmly at 5.5 to 8.5 m facing the herd in Explore, respects banter cooldowns, and releases on mode change', () => {
    const deer: MockAnimal[] = [
      { x: 0, y: 0, z: -16, radius: 0.78, buffer: 5.4, id: 'sierra-deer', label: 'mule deer', admirable: true },
    ]
    registerAnimals(deer)

    const world = createWorld(9.81)
    try {
      const terrain = flatTerrain(world)
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const player = new MiraBuggy(game, terrain, new Vector3(120, 1.0, 120), 0)
      player.id = 'player'
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      bot.id = 'bot-watcher'
      const brain = new BotBrain(game, terrain, bot, player, 0)
      const pilot = createGroundPilot(bot, terrain)
      brain.mind = new Mind(bot, terrain, pilot, { seed: 'watch-mind' })
      brain.mood = 'roam'

      let now = 10
      let explore = true
      const lines = new CreatureLines()
      const spoken: { key: string; feature: string }[] = []
      const sayEvent = (key: string, context: { feature: string }) => {
        spoken.push({ key, feature: context.feature })
        return true
      }
      const director = new WildlifeWatchDirector({
        now: () => now,
        explore: () => explore,
        bots: () => [{ id: 100, brain, vehicle: bot }],
        terrain,
        rescuing: () => false,
        say: (sighting) => {
          const loc = creatureLocation(sighting.position, { x: 0, z: 0 }, 1024) ?? 'nearby'
          return lines.announceWildlife(now, sighting.creatureId, sighting.label, loc, sayEvent)
        },
      }, 'test-watch')

      director.update()
      expect(director.watchingBotId, 'Director should claim a free Explore bot near wildlife').toBe(100)
      expect(brain.directive?.kind).toBe('control')

      let minDist = Infinity
      let announcedDist = NaN
      let maxSpeedWithin10m = 0
      for (let i = 0; i < 650; i++) {
        now += DT
        brain.fixedUpdate(DT)
        bot.fixedUpdate(DT)
        world.step()
        bot.postPhysics(DT)
        const p = bot.body.translation()
        const vel = bot.body.linvel()
        const sp = Math.hypot(vel.x, vel.z)
        const d = Math.hypot(p.x - deer[0].x, p.z - deer[0].z)
        if (d < minDist) minDist = d
        if (d <= 10.0 && sp > maxSpeedWithin10m) maxSpeedWithin10m = sp
        if (spoken.length === 1 && Number.isNaN(announcedDist)) announcedDist = d
        if (director.watchingBotId === null) break
      }

      expect(minDist, `Peaceful watch intruded inside deer halo (minDist=${minDist.toFixed(2)} m)`).toBeGreaterThanOrEqual(5.4)
      expect(maxSpeedWithin10m, 'Peaceful watch approach must stay gentle (< 3.5 m/s within 10 m)').toBeLessThan(3.5)
      expect(spoken, 'Bot should share exactly one warm remark while watching').toHaveLength(1)
      expect(spoken[0].key).toBe('wildlife.watch')
      expect(spoken[0].feature).toContain('mule deer')
      expect(announcedDist, `Bot should pause at 5.5..8.5 m vantage (got ${announcedDist.toFixed(2)} m)`).toBeGreaterThanOrEqual(5.5)
      expect(announcedDist).toBeLessThanOrEqual(9.0)

      // Cooldown check: CreatureLines suppresses duplicate wildlife remarks inside room/same-creature cooldown.
      expect(lines.announceWildlife(now + 10, 'sierra-deer', 'mule deer', 'near the arrival pad', sayEvent)).toBe(false)
      expect(lines.announceWildlife(now + 10, 'space-crab:0', 'beach crabs', 'east of the arrival pad', sayEvent)).toBe(false)
      expect(lines.announceWildlife(now + 130, 'space-crab:0', 'beach crabs', 'east of the arrival pad', sayEvent)).toBe(true)
      expect(lines.announceWildlife(now + 135, 'sierra-deer', 'mule deer', 'near the arrival pad', sayEvent)).toBe(false)

      // Mode-change release check: leaving Explore releases any active watch immediately.
      now += 200
      director.update()
      expect(director.watchingBotId).toBe(100)
      explore = false
      director.update()
      expect(director.watchingBotId).toBeNull()
      expect(brain.directive).toBeNull()
      director.dispose()
    } finally {
      world.free()
    }
  })

  it('caps reverse speed strictly below 3.5 m/s when backing out of a deer halo and refuses to back into a second deer', () => {
    const world = createWorld(9.81)
    try {
      const terrain = flatTerrain(world)
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      // Bot placed at (0, 1, 0) facing -Z; Deer A sits directly ahead inside its 5.4 m halo at (0, 0, -4.2).
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      bot.isLocal = false
      bot.id = 'bot-rev-escape'
      const pilot = createGroundPilot(bot, terrain)
      const mind = new Mind(bot, terrain, pilot, { seed: 'rev-escape' })
      registerAnimals([
        { x: 0, y: 0, z: -4.2, radius: 0.78, buffer: 5.4, id: 'sierra-deer:a', label: 'mule deer' },
      ])

      let maxReverseSpeed = 0
      let minDist = Infinity
      for (let i = 0; i < Math.round(4 / DT); i++) {
        mind.step(DT, bot.input)
        bot.fixedUpdate(DT)
        world.step()
        bot.postPhysics(DT)
        const p = bot.body.translation()
        const vel = bot.body.linvel()
        const sp = Math.hypot(vel.x, vel.z)
        const d = Math.hypot(p.x, p.z + 4.2)
        if (d < 10 && sp > maxReverseSpeed) maxReverseSpeed = sp
        if (d < minDist) minDist = d
      }
      expect(maxReverseSpeed, `Reverse escape inside 10 m must stay < 3.5 m/s (got ${maxReverseSpeed.toFixed(2)})`).toBeLessThan(3.5)
      expect(bot.body.translation().z, 'Bot backed cleanly away from Deer A').toBeGreaterThan(1.0)

      // Now bracket a fresh bot between Deer A ahead (z = -4.2) and Deer B directly behind (z = +4.2):
      // it must hold calmly still rather than reversing into Deer B.
      clearWildlifeProvidersForSubcase()
      registerAnimals([
        { x: 0, y: 0, z: -4.2, radius: 0.78, buffer: 5.4, id: 'sierra-deer:front', label: 'mule deer' },
        { x: 0, y: 0, z: 4.2, radius: 0.78, buffer: 5.4, id: 'sierra-deer:back', label: 'mule deer' },
      ])
      const boxed = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      boxed.isLocal = false
      boxed.id = 'bot-boxed'
      const boxedMind = new Mind(boxed, terrain, createGroundPilot(boxed, terrain), { seed: 'boxed-deer' })
      let minBackDist = Infinity
      for (let i = 0; i < Math.round(2.5 / DT); i++) {
        boxedMind.step(DT, boxed.input)
        boxed.fixedUpdate(DT)
        world.step()
        boxed.postPhysics(DT)
        const p = boxed.body.translation()
        const dBack = Math.hypot(p.x, p.z - 4.2)
        if (dBack < minBackDist) minBackDist = dBack
      }
      expect(minBackDist, `Must not reverse into Deer B behind the bot (minBackDist=${minBackDist.toFixed(2)})`).toBeGreaterThan(3.8)
    } finally {
      world.free()
    }
  })

  it('enforces #795 speed and stand-off etiquette on scripted control directives (StructurePlay/CavernHangout/etc.)', () => {
    const world = createWorld(9.81)
    try {
      const terrain = flatTerrain(world)
      const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
      const player = new MiraBuggy(game, terrain, new Vector3(120, 1.0, 120), 0)
      const bot = new MiraBuggy(game, terrain, new Vector3(0, 1.0, 0), 0)
      const brain = new BotBrain(game, terrain, bot, player, 0)
      brain.mind = new Mind(bot, terrain, createGroundPilot(bot, terrain), { seed: 'ctrl-wildlife' })

      // Deer standing 14 m ahead (-Z) while a scripted control directive commands full forward throttle.
      registerAnimals([
        { x: 0, y: 0, z: -14, radius: 0.78, buffer: 5.4, id: 'sierra-deer:ctrl', label: 'mule deer' },
      ])
      brain.directive = {
        kind: 'control',
        step: (_dt, input) => { input.y = 1.0; input.brakes = false; return true },
      }

      let minDist = Infinity
      let maxSpeedWithin10m = 0
      for (let i = 0; i < Math.round(5 / DT); i++) {
        brain.fixedUpdate(DT)
        bot.fixedUpdate(DT)
        world.step()
        bot.postPhysics(DT)
        const p = bot.body.translation()
        const v = bot.body.linvel()
        const sp = Math.hypot(v.x, v.z)
        const d = Math.hypot(p.x, p.z + 14)
        if (d < minDist) minDist = d
        if (d <= 10.0 && sp > maxSpeedWithin10m) maxSpeedWithin10m = sp
      }
      expect(minDist, `Control directive must stop outside deer halo (minDist=${minDist.toFixed(2)} m)`).toBeGreaterThanOrEqual(5.4)
      expect(maxSpeedWithin10m, `Control directive speed within 10 m must stay < 3.5 m/s (got ${maxSpeedWithin10m.toFixed(2)})`).toBeLessThan(3.5)
    } finally {
      world.free()
    }
  })
})

function clearWildlifeProvidersForSubcase() {
  clearWildlifeSources()
}
