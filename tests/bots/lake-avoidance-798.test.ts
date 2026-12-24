/**
 * #798: Wheeled bots must never drive, coast, reverse, or Zorb-roll into the Alpine lake,
 * while hovercrafts continue to ride on water.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { params, worldLavaAltitude } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, createWorld, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { BotBrain, isSafeGround, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import { createNavigator } from '../../src/bots/nav'
import { applyPlanet } from '../../src/world/planets'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)
const savedParams = params.snapshot('all')
afterEach(() => params.applySnapshot(savedParams, 'preset'))

const ALPINE_SEED = 290489
let cachedAlpine: { data: TerrainData; sea: number } | null = null

function alpineRev1(): { data: TerrainData; sea: number } {
  if (!cachedAlpine) {
    applyPlanet('alpine', ALPINE_SEED, { fresh: true })
    const settings = { ...currentTerrainSettings(), alpineRevision: 1 }
    const data = generateTerrain(ALPINE_SEED, settings)
    cachedAlpine = { data, sea: worldLavaAltitude.value }
    params.applySnapshot(savedParams, 'preset')
  }
  return cachedAlpine
}

function makeAlpineTerrain(data: TerrainData, sea: number): { terrain: BotTerrain; sampler: HeightSampler } {
  const sampler = new HeightSampler(data)
  const spawn = data.layout.spawns[0]
  const terrain: BotTerrain = {
    size: data.size,
    wrapSize: data.size,
    heightAt: (x, z) => sampler.heightAt(x, z),
    normalAt: (x, z, out) => sampler.normalAt(x, z, out),
    // Mirror ProceduralTerrain's contract: liquidHeightAt/liquidLevelAt return rest sea level (0)
    // everywhere outside inland bodies, while liquidKindAt returns null on dry ground (ground >= surface).
    liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, sea),
    liquidLevelAt: (x, z) => lavaSurfaceAt(data.lava, x, z, sea),
    liquidKindAt: (x, z) => (lavaSurfaceAt(data.lava, x, z, sea) > sampler.heightAt(x, z) ? 'water' : null),
    spawnPoint: () => ({ position: new Vector3(spawn.x, sampler.heightAt(spawn.x, spawn.z) + 1.2, spawn.z), heading: 0 }),
    dispose() {},
  }
  return { terrain, sampler }
}

describe('Bot lake avoidance on Alpine rev-1 (#798)', () => {
  it('enforces the 0.5 m dry shoreline buffer in isSafeGround even when liquidKindAt returns null on dry banks', () => {
    const { data, sea } = alpineRev1()
    const { terrain, sampler } = makeAlpineTerrain(data, sea)
    const spawn = data.layout.spawns[0]
    const frame = sierraBasinFrame(data)
    let testedWetBand = false
    let testedLake = false
    let testedDry = false
    for (let d = 0; d <= 60; d += 0.5) {
      const x = spawn.x + frame.heading.x * d
      const z = spawn.z + frame.heading.z * d
      const h = sampler.heightAt(x, z)
      if (h > sea && h <= sea + 0.45) {
        testedWetBand = true
        expect(terrain.liquidKindAt!(x, z)).toBeNull()
        expect(isSafeGround(terrain, x, z), `wet shoreline band h=${h.toFixed(2)} must not be safe`).toBe(false)
      } else if (h < sea - 0.1) {
        testedLake = true
        expect(isSafeGround(terrain, x, z)).toBe(false)
      } else if (h > sea + 0.6) {
        testedDry = true
        expect(isSafeGround(terrain, x, z)).toBe(true)
      }
    }
    expect(testedWetBand).toBe(true)
    expect(testedLake).toBe(true)
    expect(testedDry).toBe(true)
  })

  it('keeps wheeled bots dry on Alpine rev-1 seed 290489 when duckling-following a player who drives into the lake, while hovercraft still enters water', () => {
    const { data, sea } = alpineRev1()
    const { terrain, sampler } = makeAlpineTerrain(data, sea)
    const frame = sierraBasinFrame(data)
    const spawn = data.layout.spawns[0]
    const hx = frame.heading.x, hz = frame.heading.z
    const rx = -hz, rz = hx
    const heading = Math.atan2(-hx, -hz)

    const world = createWorld(9.81)
    createTerrainCollider(world, data)
    const navigator = createNavigator(terrain)
    const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game

    params.set('bots.followYou', 1)
    params.set('bots.freeSpirit', 0.25)
    params.set('bots.playfulness', 1)
    params.set('bots.playfulZorb', true)
    params.set('bots.aggression', 0.35)

    // Player starts ahead on the pad and drives straight down the ramp into the deep lake.
    const playerX = spawn.x + hx * 10, playerZ = spawn.z + hz * 10
    const player = new MiraBuggy(game, terrain, new Vector3(playerX, sampler.heightAt(playerX, playerZ) + 1.1, playerZ), heading)
    player.id = 'player'

    // Three wheeled buggies start right behind the player (duckling formation) plus one roaming trickster near the bank.
    const wheeledStarts = [
      { x: spawn.x + hx * 1 - rx * 4, z: spawn.z + hz * 1 - rz * 4, mood: 'chase' as const },
      { x: spawn.x - hx * 5 + rx * 4, z: spawn.z - hz * 5 + rz * 4, mood: 'chase' as const },
      { x: spawn.x + hx * 20 - rx * 3, z: spawn.z + hz * 20 - rz * 3, mood: 'roam' as const },
    ]
    const wheeled: { vehicle: MiraBuggy; brain: BotBrain; minGround: number; zorbedNearWater: boolean }[] = []
    const allVehicles: (MiraBuggy | Hovercraft)[] = [player]

    for (let i = 0; i < wheeledStarts.length; i++) {
      const s = wheeledStarts[i]
      const v = new MiraBuggy(game, terrain, new Vector3(s.x, sampler.heightAt(s.x, s.z) + 1.1, s.z), heading)
      v.id = `wheeled-${i}`
      const brain = new BotBrain(game, terrain, v, player, i)
      brain.navigator = navigator
      brain.mind = new Mind(v, terrain, createPilot(v, terrain)!, {
        seed: `alpine-798-buggy-${i}`,
        navigator,
        others: () => allVehicles,
        personality: { archetype: 'trickster', boldness: 0.75, curiosity: 0.7, patience: 0.3, sociability: 0.8, mischief: 0.95 },
      })
      brain.mood = s.mood
      brain.setTargets([player])
      allVehicles.push(v)
      wheeled.push({ vehicle: v, brain, minGround: Infinity, zorbedNearWater: false })
    }

    // Hovercraft starts on the pad and should still follow the player out onto the Alpine lake.
    const hoverX = spawn.x - rx * 8, hoverZ = spawn.z - rz * 8
    const hover = new Hovercraft(game, terrain, new Vector3(hoverX, sampler.heightAt(hoverX, hoverZ) + 1.5, hoverZ), heading)
    hover.id = 'hover-0'
    const hoverBrain = new BotBrain(game, terrain, hover, player, 10)
    hoverBrain.navigator = navigator
    hoverBrain.mind = new Mind(hover, terrain, createPilot(hover, terrain)!, {
      seed: 'alpine-798-hover',
      navigator,
      others: () => allVehicles,
    })
    hoverBrain.setTargets([player])
    allVehicles.push(hover)

    const peers = allVehicles.slice(1)
    for (const w of wheeled) w.brain.setPeers(peers)
    hoverBrain.setPeers(peers)

    let playerReachedDeepLake = false
    let hoverEnteredLake = false

    try {
      const totalSteps = Math.round(22 / FIXED_DT)
      for (let step = 0; step < totalSteps; step++) {
        const t = step * FIXED_DT
        const pp = player.body.translation()
        const pGround = sampler.heightAt(pp.x, pp.z)
        if (pGround < -10) playerReachedDeepLake = true
        // Drive player straight down the ramp into the lake for 6.5 s, then brake on the lakebed.
        // Local vehicles copy `game.input.state` each fixedUpdate.
        game.input.state.x = 0
        game.input.state.y = t < 6.5 ? 1 : 0
        game.input.state.brakes = t >= 6.5

        for (const w of wheeled) {
          w.brain.fixedUpdate(FIXED_DT)
          const pos = w.vehicle.body.translation()
          const g = sampler.heightAt(pos.x, pos.z)
          if (g < w.minGround) w.minGround = g
          if (w.vehicle.input.zorb && g < 3.0) w.zorbedNearWater = true
        }
        hoverBrain.fixedUpdate(FIXED_DT)

        player.fixedUpdate(FIXED_DT)
        for (const w of wheeled) w.vehicle.fixedUpdate(FIXED_DT)
        hover.fixedUpdate(FIXED_DT)
        world.step()
        player.postPhysics(FIXED_DT)
        for (const w of wheeled) w.vehicle.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)

        const hp = hover.body.translation()
        if (sampler.heightAt(hp.x, hp.z) < sea - 0.5) hoverEnteredLake = true
      }

      expect(playerReachedDeepLake, 'player reached deep Alpine lakebed').toBe(true)
      for (let i = 0; i < wheeled.length; i++) {
        const w = wheeled[i]
        expect(w.minGround, `wheeled bot ${i} stayed above lake surface (minGround=${w.minGround.toFixed(2)})`).toBeGreaterThan(sea)
        expect(w.zorbedNearWater, `wheeled bot ${i} never triggered Zorb near lake`).toBe(false)
        expect(w.brain.rescues, `wheeled bot ${i} did not drown/rescue`).toBe(0)
      }
      expect(hoverEnteredLake, 'hovercraft still follows player onto the lake').toBe(true)
    } finally {
      for (const w of wheeled) { w.brain.dispose(); w.vehicle.dispose() }
      hoverBrain.dispose(); hover.dispose()
      player.dispose()
      navigator.dispose()
      world.free()
    }
  }, 40_000)

  it('brakes firmly before a narrow water cove that a single far lookAhead probe would jump over', () => {
    // Narrow 12 m wide water cove at z in [-14, -2] with dry land on both sides (z > -2 and z < -14).
    const w = testWorld(
      (_x, z) => (z < -2 && z > -14 ? -4 : 1.2),
      600,
      2,
      () => 0,
    )
    const player = new MiraBuggy(w.game, w.terrain, new Vector3(0, 2.2, -32), 0)
    const buggy = new MiraBuggy(w.game, w.terrain, new Vector3(0, 2.2, 22), 0)
    const brain = new BotBrain(w.game, w.terrain, buggy, player, 0)
    // Pure direct chase (no Mind/navigator detour) to isolate BotBrain's corridor braking guard.
    params.set('bots.freeSpirit', 0)
    params.set('bots.followYou', 0)
    params.set('bots.aggression', 1)

    // Launch at 16 m/s straight toward the cove (-Z), where single-point lookAhead (~18-28 m) lands on dry ground across the cove!
    buggy.body.setLinvel({ x: 0, y: 0, z: -16 }, true)
    let sawBrake = false
    let minZ = Infinity
    try {
      for (let i = 0; i < Math.round(5 / FIXED_DT); i++) {
        brain.fixedUpdate(FIXED_DT)
        if (buggy.input.brakes) sawBrake = true
        buggy.fixedUpdate(FIXED_DT)
        w.world.step()
        buggy.postPhysics(FIXED_DT)
        const p = buggy.body.translation()
        if (p.z < minZ) minZ = p.z
      }
      expect(sawBrake, 'brakes engaged on cove approach').toBe(true)
      expect(minZ, `stopped dry before cove waterline at z=-2 (minZ=${minZ.toFixed(2)})`).toBeGreaterThan(-1.5)
    } finally {
      brain.dispose()
      buggy.dispose()
      player.dispose()
      w.free()
    }
  }, 20_000)

  it('never starts or continues playful Zorb down a lakeside slope into water', () => {
    // Hillside sloping down toward -Z from z=80 into a lake starting at z=10 (height <= 0 for z <= 10).
    const w = testWorld((_x, z) => (z - 10) * 0.35, 800, 4, () => 0)
    const player = new MiraBuggy(w.game, w.terrain, new Vector3(0, 20, 70), 0)
    // Start 24 m uphill of the waterline (within the 36 m downhill Zorb roll hazard envelope).
    const buggy = new MiraBuggy(w.game, w.terrain, new Vector3(0, (34 - 10) * 0.35 + 1.1, 34), 0)
    const brain = new BotBrain(w.game, w.terrain, buggy, player, 0)
    brain.mind = new Mind(buggy, w.terrain, createPilot(buggy, w.terrain)!, {
      seed: 'zorb-lakeside-slope',
      personality: { archetype: 'trickster', boldness: 0.8, curiosity: 0.7, patience: 0.3, sociability: 0.5, mischief: 0.95 },
    })
    params.set('bots.playfulZorb', true)
    params.set('bots.freeSpirit', 1)
    params.set('bots.playfulness', 1)

    let everZorbed = false
    let minGround = Infinity
    try {
      for (let i = 0; i < Math.round(12 / FIXED_DT); i++) {
        brain.fixedUpdate(FIXED_DT)
        if (buggy.input.zorb) everZorbed = true
        buggy.fixedUpdate(FIXED_DT)
        w.world.step()
        buggy.postPhysics(FIXED_DT)
        const p = buggy.body.translation()
        const g = w.terrain.heightAt(p.x, p.z)
        if (g < minGround) minGround = g
      }
      expect(everZorbed, 'wheeled bot must not Zorb down a slope aimed into a lake').toBe(false)
      expect(minGround, `stayed dry above waterline (minGround=${minGround.toFixed(2)})`).toBeGreaterThan(0)
    } finally {
      brain.dispose()
      buggy.dispose()
      player.dispose()
      w.free()
    }
  }, 20_000)

  it('never weaves laterally across a sloped beach shoreline into ocean water', () => {
    // Beach sloping gently toward the sea for x < 0 (water at y = 0 for x <= 0), dry sand for x > 0.
    const w = testWorld((x) => x * 0.12, 800, 4, () => 0)
    const player = new MiraBuggy(w.game, w.terrain, new Vector3(120, 15, 0), 0)
    // Start buggy parallel to the shoreline at x = 10 (ground y = 1.2 m) moving -Z at 10 m/s in active 'weave'.
    const buggy = new MiraBuggy(w.game, w.terrain, new Vector3(10, 2.2, 40), 0)
    const brain = new BotBrain(w.game, w.terrain, buggy, player, 0)
    const mind = new Mind(buggy, w.terrain, createPilot(buggy, w.terrain)!, {
      seed: 'beach-weave',
      personality: { archetype: 'trickster', boldness: 0.9, curiosity: 0.7, patience: 0.3, sociability: 0.5, mischief: 1.0 },
    })
    mind.activity = { kind: 'weave', destination: { x: 8, z: -200 }, leader: null, until: 30 }
    brain.mind = mind
    params.set('bots.freeSpirit', 1)
    params.set('bots.followYou', 0)

    buggy.body.setLinvel({ x: -3, y: 0, z: -10 }, true)
    let minGround = Infinity
    try {
      for (let i = 0; i < Math.round(10 / FIXED_DT); i++) {
        brain.fixedUpdate(FIXED_DT)
        buggy.fixedUpdate(FIXED_DT)
        w.world.step()
        buggy.postPhysics(FIXED_DT)
        const p = buggy.body.translation()
        const g = w.terrain.heightAt(p.x, p.z)
        if (g < minGround) minGround = g
      }
      expect(minGround, `weave buggy stayed dry along sloped beach (minGround=${minGround.toFixed(2)})`).toBeGreaterThan(-0.1)
    } finally {
      brain.dispose()
      buggy.dispose()
      player.dispose()
      w.free()
    }
  }, 20_000)
})
