/**
 * A bot with its nose at the water backs away from it, and used to do so without looking: a player
 * parked behind it was pushed (#1200). With nobody there it still has to back away.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

/** Dry land south of a lake. The bot's wheels stand in the wet band at its edge, nose to the water, and a player is parked `behind` metres back, `aside` metres to the side. */
function shore(behind: number, aside: number, side: number): { shoved: number; backed: number } {
  const w = testWorld((_x, z) => z > 0 ? 1 : Math.max(-6, 1 + z * 0.16), 400, 2, () => 0)
  ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
  const player = new MiraBuggy(w.game, w.terrain, new Vector3(aside, 2, -4 + behind), side)
  player.id = 'player'
  const bot = new MiraBuggy(w.game, w.terrain, new Vector3(0, 1.4, -4), 0)
  bot.id = 'bot'
  const terrain = w.terrain as unknown as BotTerrain, brain = new BotBrain(w.game, terrain, bot, player, 0)
  player.isLocal = true
  brain.mind = new Mind(bot, terrain, createPilot(bot, terrain)!, { seed: `shore-${behind}-${aside}-${side}`, others: () => [player, bot] })
  brain.setTargets([player]); brain.setPeers([bot])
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
    for (const behind of [4.5, 6, 8]) for (const aside of [0, 1.5]) for (const side of [0, Math.PI / 2]) {
      const r = shore(behind, aside, side)
      console.log(`SHORE behind ${behind} aside ${aside} turned ${side.toFixed(1)}: shoved ${r.shoved.toFixed(2)} backed ${r.backed.toFixed(2)}`)
      if (r.shoved > 0.05) bad.push(`${behind} m behind, ${aside} m aside, turned ${side.toFixed(1)}: shoved ${r.shoved.toFixed(2)} m`)
    }
    expect(bad, bad.join('\n')).toEqual([])
  }, 60000)

  it('still backs away from the water when nobody is there', () => {
    expect(shore(60, 0, 0).backed).toBeGreaterThan(2)
  }, 30000)
})
