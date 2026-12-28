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
  const none: never[] = [], off = { active: false, obstacles: () => none }
  const listed = Object.assign(Object.create(ProceduralTerrain.prototype), {
    // No planet's look: Kalraith would search it for level glass to lay its words on.
    data: { settings: { look: -1 }, trees: new Float32Array(0), size: 400, seed: 1 }, version: 1, staticObstacleVer: -1, moonMarker: off, marsRocks: off, outcroppings: off, lakeFloor: off,
    spaceBases: { built: [], setPlayerBases(next: never[]) { this.built = next } }, playerBases: [], builtListeners: new Set(), heightAt: w.terrain.heightAt,
  }) as ProceduralTerrain
  Object.assign(w.terrain, {
    staticObstacles: () => listed.staticObstacles(), onBuilt: (told: () => void) => listed.onBuilt?.(told),
    forEachSolidObstacleNear: (...ask: Parameters<ProceduralTerrain['forEachSolidObstacleNear']>) => listed.forEachSolidObstacleNear(...ask),
  })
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

/**
 * A bot's buggy sent from 70 m on one side to 70 m on the other. `what` goes up in the middle when it has `left` metres to go.
 * With `parked` it stands on `what` from the start, so many metres short of its middle, and only has to get to the other side.
 */
function drive(left: number, what: readonly BuildPiece[], parked?: number) {
  const { w, build, solid } = plain()
  const terrain = w.terrain as unknown as BotTerrain, navigator = createNavigator(w.terrain)
  if (parked !== undefined) build(...what)
  const bot = new MiraBuggy(w.game, w.terrain, parked === undefined ? new Vector3(0, 1, 70) : new Vector3(0, 4, parked), 0)
  bot.isLocal = false; bot.botDriven = true
  const mind = new Mind(bot, terrain, createPilot(bot, terrain)!, { seed: 'round', navigator, others: () => [bot] })
  mind.hold({ x: 0, y: 0, z: -70 }, 6, 90)
  let built = parked !== undefined, hit = '', arrived = -1, across = Infinity
  try {
    for (let i = 0; i < 60 / FIXED_DT && arrived < 0; i++) {
      mind.step(FIXED_DT, bot.input); bot.fixedUpdate(FIXED_DT); w.world.step(); bot.postPhysics(FIXED_DT)
      const p = bot.body.translation(), v = bot.body.linvel(), t = i * FIXED_DT
      if (Math.abs(p.z) < 1) across = Math.min(across, Math.abs(p.x))
      if (!built && p.z < left) { build(...what); built = true }
      if (parked === undefined) for (let k = 0; k < bot.body.numColliders() && !hit; k++) w.world.contactPairsWith(bot.body.collider(k), other => {
        if (!solid.has(other.handle)) return
        w.world.contactPair(bot.body.collider(k), other, m => {
          if (m.numContacts() && !hit) hit = `into it at (${p.x.toFixed(0)}, ${p.z.toFixed(0)}), ${Math.hypot(v.x, v.z).toFixed(1)} m/s, ${t.toFixed(0)} s in`
        })
      })
      if (Math.hypot(p.x, p.z + 70) < 9) arrived = t
    }
    return { hit, arrived: arrived >= 0, across }
  } finally { navigator.dispose(); w.free() }
}

describe('a bot and what somebody builds in its way', () => {
  it.each([
    // Side on: through its open doors a bot would pass without knowing it was there.
    ['a hangar', 45, [piece('hangar', 0, 0, { r: Math.PI / 2 })]],
    ['a spire', 45, [piece('spire', 0, 0)]],
    ['a hangar right in front of it', 28, [piece('hangar', 0, 0, { r: Math.PI / 2 })]],
    // One of its columns stands on the straight way across.
    ['a column under a high bridge', 45, [piece('span', -40, 0, { y: 12, g: 0, x2: 40, y2: 12, z2: 0, g2: 0 })]],
  ] as const)('drives round %s', (_name, left, what) => {
    expect(drive(left, what)).toMatchObject({ hit: '', arrived: true })
  }, 30_000)

  it('goes through a race gate, not round it', () => {
    const { hit, arrived, across } = drive(45, [piece('gate', 0, 0)])
    expect({ hit, arrived }).toEqual({ hit: '', arrived: true })
    expect(across, 'metres from the middle of the gate').toBeLessThan(6)
  }, 30_000)

  // The bug this catches: a deck is a solid circle to wheels, so whoever stood on one found no way open and turned on the spot.
  it.each([['landing pad', 'pad', 0], ['grand plaza', 'plaza', 0], ['grand plaza', 'plaza', 15]])('drives off a %s (%s) it is parked on, %i m short of its middle', (_name, k, at) => {
    expect(drive(0, [piece(k, 0, 0)], at).arrived).toBe(true)
  }, 30_000)

  it('goes under a high bridge, and not through a low one or through a hangar that is gone', () => {
    const { w, build } = plain(), navigator = createNavigator(w.terrain), { profile } = createPilot(new MiraBuggy(w.game, w.terrain, new Vector3(0, 1, 100), 0), w.terrain as unknown as BotTerrain)!
    // Ten metres along, clear of the column in the middle.
    const open = (x = 10) => navigator.passable(x, 0, profile)
    const bridge = (y: number) => piece('span', -40, 0, { y, g: 0, x2: 40, y2: y, z2: 0, g2: 0 })
    try {
      expect(open(), 'nothing there').toBe(true)
      build(bridge(12)); expect(open(), 'under a bridge 12 m up').toBe(true); expect(open(0), 'through its column').toBe(false)
      build(bridge(3)); expect(open(), 'through a bridge 3 m up').toBe(false)
      build(piece('hangar', 0, 0)); expect(open(), 'through a hangar').toBe(false)
      build(); expect(open(), 'after it was taken away').toBe(true)
    } finally { navigator.dispose(); w.free() }
  })
})
