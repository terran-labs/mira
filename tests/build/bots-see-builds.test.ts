/**
 * Bots drive round what players build (#542).
 *
 * The bug this catches: a bot knew the planet's own bases and nothing else, so it drove into a hangar somebody had put
 * in its way as if the ground there were open. Here a player builds on a bot's way while it is driving there, asked of
 * the terrain's own list of obstacles and the real colliders.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createNavigator } from '../../src/bots/nav/grid'
import { createPilot } from '../../src/bots/pilot'
import { PlacementCache, type BuildPiece } from '../../src/build/playerBase'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { testWorld } from '../bots/pilot/world'

beforeAll(initPhysics)

const piece = (k: string, x: number, z: number, more: Partial<BuildPiece> = {}): BuildPiece => ({ id: 1, k, x, y: 0, z, r: 0, s: 1, g: 1, ...more })

/** Flat ground 400 m across, the game's own list of what stands on it, and a player who can build. */
function plain() {
  const w = testWorld(() => 0, 400, 4)
  const off = { active: false, obstacles: () => [] }
  const listed = Object.assign(Object.create(ProceduralTerrain.prototype), {
    data: {}, version: 1, staticObstacleVer: -1, moonMarker: off, marsRocks: off, outcroppings: off, lakeFloor: off,
    spaceBases: { setPlayerBases() {} }, playerBases: [], builtListeners: new Set(), heightAt: w.terrain.heightAt,
  }) as ProceduralTerrain
  Object.assign(w.terrain, { staticObstacles: () => listed.staticObstacles(), onBuilt: (told: () => void) => listed.onBuilt?.(told) })
  const cache = new PlacementCache(), solid = new Set<number>()
  const build = (...pieces: BuildPiece[]) => {
    const placements = cache.placements({ v: 1, n: pieces.length + 1, pieces }, { look: 0, ground: () => 0 })
    const before = new Set<number>()
    w.world.forEachCollider(c => { before.add(c.handle) })
    for (const p of placements) attachSpaceBaseCollider(w.world, buildSpaceBaseGeometry(p.plan!, 1, true, () => -p.y), p, p.yaw)
    w.world.forEachCollider(c => { if (!before.has(c.handle)) solid.add(c.handle) })
    listed.setPlayerBases(placements)
  }
  return { w, build, solid }
}

/** A bot's buggy sent from 70 m on one side to 70 m on the other. `what` goes up in the middle when it has `left` metres to go. */
function drive(left: number, ...what: BuildPiece[]) {
  const { w, build, solid } = plain()
  const terrain = w.terrain as unknown as BotTerrain, navigator = createNavigator(w.terrain)
  const bot = new MiraBuggy(w.game, w.terrain, new Vector3(0, 1, 70), 0)
  bot.isLocal = false; bot.botDriven = true
  const mind = new Mind(bot, terrain, createPilot(bot, terrain)!, { seed: 'round', navigator, others: () => [bot] })
  mind.hold({ x: 0, y: 0, z: -70 }, 6, 90)
  let built = false, hit = '', arrived = -1
  try {
    for (let i = 0; i < 60 / FIXED_DT && arrived < 0; i++) {
      mind.step(FIXED_DT, bot.input); bot.fixedUpdate(FIXED_DT); w.world.step(); bot.postPhysics(FIXED_DT)
      const p = bot.body.translation(), v = bot.body.linvel(), t = i * FIXED_DT
      if (!built && p.z < left) { build(...what); built = true }
      for (let k = 0; k < bot.body.numColliders() && !hit; k++) w.world.contactPairsWith(bot.body.collider(k), other => {
        if (!solid.has(other.handle)) return
        w.world.contactPair(bot.body.collider(k), other, m => {
          if (m.numContacts() && !hit) hit = `into it at (${p.x.toFixed(0)}, ${p.z.toFixed(0)}), ${Math.hypot(v.x, v.z).toFixed(1)} m/s, ${t.toFixed(0)} s in`
        })
      })
      if (Math.hypot(p.x, p.z + 70) < 9) arrived = t
    }
    return { hit, arrived: arrived >= 0 }
  } finally { navigator.dispose(); w.free() }
}

describe('a bot and what somebody builds in its way', () => {
  it.each([
    // Side on: through its open doors a bot would pass without knowing it was there.
    ['a hangar', 45, [piece('hangar', 0, 0, { r: Math.PI / 2 })]],
    ['a spire', 45, [piece('spire', 0, 0)]],
    ['a hangar right in front of it', 28, [piece('hangar', 0, 0, { r: Math.PI / 2 })]],
  ] as const)('drives round %s', (_name, left, what) => {
    expect(drive(left, ...what)).toEqual({ hit: '', arrived: true })
  }, 30_000)

  it('goes under a high bridge, and not through a low one or through a hangar that is gone', () => {
    const { w, build } = plain(), navigator = createNavigator(w.terrain), { profile } = createPilot(new MiraBuggy(w.game, w.terrain, new Vector3(0, 1, 100), 0), w.terrain as unknown as BotTerrain)!
    const open = () => navigator.passable(0, 0, profile)
    const bridge = (y: number) => piece('span', -40, 0, { y, g: 0, x2: 40, y2: y, z2: 0, g2: 0 })
    try {
      expect(open(), 'nothing there').toBe(true)
      build(bridge(12)); expect(open(), 'under a bridge 12 m up').toBe(true)
      build(bridge(3)); expect(open(), 'through a bridge 3 m up').toBe(false)
      build(piece('hangar', 0, 0)); expect(open(), 'through a hangar').toBe(false)
      build(); expect(open(), 'after it was taken away').toBe(true)
    } finally { navigator.dispose(); w.free() }
  })
})
