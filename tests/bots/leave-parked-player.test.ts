/**
 * A bot that has been keeping a parked player company leaves without touching the player's vehicle
 * (#542: one drove off nose first and rolled a player's empty buggy 11 m while they were building).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

/** One bot `gap` metres from a player parked at `side`, turned `off` radians from facing it, sent `bearing` radians round or left to itself. `ahead`: what stands 2.9 m past the bot. */
function leave(gap: number, off: number, bearing: number | null, side = 0.6, ahead?: 'trunk' | 'drop'): { shoved: number; closest: number; clear: number; went: number } {
  const w = testWorld(ahead === 'drop' ? (_x, z) => z > gap + 3 ? -2.8 : 0 : () => 0, 400, ahead === 'drop' ? 1 : 4)
  if (ahead === 'trunk') w.terrain.forEachSolidObstacleNear = (x, z, r, visit) => { if (Math.hypot(x, z - gap - 2.9) < r + 0.4) visit(0, gap + 2.9, 0.4) }
  ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
  const player = new MiraBuggy(w.game, w.terrain, new Vector3(0, 1, 0), side)
  player.isLocal = true
  const bot = new MiraBuggy(w.game, w.terrain, new Vector3(0, 1, gap), off)
  bot.isLocal = false; bot.botDriven = true
  const terrain = w.terrain as unknown as BotTerrain
  const mind = new Mind(bot, terrain, createPilot(bot, terrain)!, { seed: `leave-${gap}-${off}-${bearing}`, others: () => [player, bot] })
  const step = () => {
    player.fixedUpdate(FIXED_DT); bot.fixedUpdate(FIXED_DT); w.world.step()
    player.postPhysics(FIXED_DT); bot.postPhysics(FIXED_DT)
  }
  try {
    for (let i = 0; i < 60; i++) step()
    const from = { ...player.body.translation() }, stood = { ...bot.body.translation() }
    if (bearing !== null) mind.hold({ x: Math.sin(bearing) * 60, y: 0, z: Math.cos(bearing) * 60 }, 4, 60)
    let closest = Infinity, clear = -1
    for (let i = 0; i < 10 / FIXED_DT; i++) {
      mind.step(FIXED_DT, bot.input); step()
      const b = bot.body.translation(), p = player.body.translation(), d = Math.hypot(b.x - p.x, b.z - p.z)
      closest = Math.min(closest, d)
      if (clear < 0 && d > 10) clear = i * FIXED_DT
    }
    const at = player.body.translation(), end = bot.body.translation()
    return { shoved: Math.hypot(at.x - from.x, at.z - from.z), closest, clear, went: Math.hypot(end.x - stood.x, end.z - stood.z) }
  } finally { w.free() }
}

describe('leaving a parked player', () => {
  it('a bot parked beside a player drives away without moving them, however it was standing', () => {
    const bad: string[] = []
    let longest = 0
    for (const gap of [4.5, 6.5, 8]) for (const off of [0, 0.5, -1.2]) for (const bearing of [0, 1.6, 3.1]) {
      const r = leave(gap, off, bearing)
      longest = Math.max(longest, r.clear)
      if (r.shoved > 0.05 || r.clear < 0) bad.push(`from ${gap} m, turned ${off}, sent ${bearing}: shoved ${r.shoved.toFixed(2)} m, closest ${r.closest.toFixed(2)} m, 10 m clear after ${r.clear.toFixed(1)} s`)
    }
    expect(bad, `${bad.length} of 27, longest ${longest.toFixed(1)} s\n${bad.join('\n')}`).toEqual([])
  }, 60000)

  it('a bot whose tail is almost against the side of a parked player drives off forwards', () => {
    const bad: string[] = []
    for (const gap of [3.4, 3.8]) for (const off of [Math.PI, 2.7]) for (const bearing of [null, 0, 3.1]) {
      const r = leave(gap, off, bearing, Math.PI / 2)
      if (r.shoved > 0.05 || r.clear < 0) bad.push(`from ${gap} m, turned ${off.toFixed(1)}, ${bearing === null ? 'left to itself' : `sent ${bearing}`}: shoved ${r.shoved.toFixed(2)} m, closest ${r.closest.toFixed(2)} m, 10 m clear after ${r.clear.toFixed(1)} s`)
    }
    expect(bad, bad.join('\n')).toEqual([])
  }, 60000)

  it.each(['trunk', 'drop'] as const)('a bot between a parked player and a %s waits, and neither rams it nor backs up', ahead => {
    const r = leave(3.4, Math.PI, null, Math.PI / 2, ahead)
    expect(r.shoved, 'the player was moved').toBeLessThan(0.05)
    expect(r.went, 'the bot drove').toBeLessThan(0.6)
  }, 30000)
})
