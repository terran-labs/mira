/**
 * A bot with its nose at the water backs away from it, and used to do so without looking: a player
 * parked behind it was pushed (#1200). With nobody there it still has to back away.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

/** Dry land south of a lake, falling to the water at `fall`. The bot stands in the wet band at its edge, nose to the water, and a player is parked `behind` metres back, `aside` metres to the side. */
function shore(fall: number, behind: number, aside: number, side: number, overhead = false): { shoved: number; backed: number } {
  const edge = -0.7 / fall
  const w = testWorld((_x, z) => z > 0 ? 1 : Math.max(-6, 1 + z * fall), 400, 2, () => 0)
  ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
  const player = new MiraBuggy(w.game, w.terrain, new Vector3(aside, 2, edge + behind), side)
  player.id = 'player'
  const bot = new MiraBuggy(w.game, w.terrain, new Vector3(0, 1.4, edge), 0)
  bot.id = 'bot'
  const terrain = w.terrain as unknown as BotTerrain, brain = new BotBrain(w.game, terrain, bot, player, 0)
  player.isLocal = true
  brain.mind = new Mind(bot, terrain, createPilot(bot, terrain)!, { seed: `shore-${fall}-${behind}-${aside}-${side}`, others: () => [player, bot] })
  brain.setTargets([player]); brain.setPeers([bot])
  if (overhead) { player.body.setTranslation({ x: aside, y: 9, z: edge + behind }, true); player.body.setBodyType(RAPIER.RigidBodyType.Fixed, true) }
  const step = () => {
    player.fixedUpdate(FIXED_DT); bot.fixedUpdate(FIXED_DT); w.world.step()
    player.postPhysics(FIXED_DT); bot.postPhysics(FIXED_DT)
  }
  try {
    for (let i = 0; i < 60; i++) step()
    const from = { ...player.body.translation() }, stood = { ...bot.body.translation() }
    let backed = 0
    for (let i = 0; i < 8 / FIXED_DT; i++) { brain.fixedUpdate(FIXED_DT); step(); backed = Math.max(backed, bot.body.translation().z - stood.z) }
    const at = player.body.translation()
    return { shoved: Math.hypot(at.x - from.x, at.z - from.z), backed }
  } finally { w.free() }
}

describe('a bot at the water’s edge', () => {
  it('does not back into a player parked behind it', () => {
    const bad: string[] = []
    for (const fall of [0.16, 0.08]) for (const behind of [4.5, 6]) for (const aside of [0, 1.5]) for (const side of [0, Math.PI / 2]) {
      const r = shore(fall, behind, aside, side)
      if (r.shoved > 0.05) bad.push(`a bank of ${fall}, ${behind} m behind, ${aside} m aside, turned ${side.toFixed(1)}: shoved ${r.shoved.toFixed(2)} m`)
    }
    expect(bad, bad.join('\n')).toEqual([])
  }, 60000)

  it('still backs away from the water when nobody is in the way', () => {
    for (const fall of [0.16, 0.08]) for (const behind of [9, 60]) expect(shore(fall, behind, 0, 0).backed, `a bank of ${fall}, ${behind} m behind`).toBeGreaterThan(0.5)
  }, 30000)

  it('backs away under somebody on a deck overhead', () => {
    expect(shore(0.16, 5, 0, 0, true).backed).toBeGreaterThan(0.5)
  }, 30000)
})
