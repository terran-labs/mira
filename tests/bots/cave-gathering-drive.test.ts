/**
 * Bots invited to a gathering in a cave drive there the way they drive anywhere, round what stands between.
 *
 * The bug this catches: they were steered straight at the cave's mouth from wherever they stood, blind to everything
 * on the way. On Glacial a buggy ran at 13 m/s into the corridor between two halls of the base beside the landing pad.
 */
import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createNavigator } from '../../src/bots/nav/grid'
import { createPilot } from '../../src/bots/pilot'
import { CavernHangout } from '../../src/bots/play/CavernHangout'
import { type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { testWorld } from './pilot/world'

beforeAll(initPhysics)

it('drives round a base that stands between a bot and the cave', () => {
  const w = testWorld(() => 1, 400, 2)
  ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
  // A row of parts right across the straight line, open at both ends.
  const parts = Array.from({ length: 9 }, (_, i) => ({ x: (i - 4) * 9, z: 0, radius: 6.6, topY: 9, groundOnly: true }))
  const cavern: CavernPlacement = {
    x: 0, z: -70, y: 1, dirX: 0, dirZ: -1, length: 58, bend: 9, tunnelHalf: 6.5, tunnelHeight: 6.2, chamberLong: 19, chamberWide: 16, chamberHeight: 12,
    apron: 12, portal: 14, centreX: 0, centreZ: -110, clearRadius: 60, seed: 1234,
    ground: { ix0: 0, iz0: 0, nx: 1, nz: 1, heights: new Float32Array([1]), volcanic: new Float32Array([0]) },
  }
  Object.assign(w.terrain, { staticObstacles: () => parts, data: { caverns: [cavern] } })
  const terrain = w.terrain as unknown as BotTerrain, navigator = createNavigator(w.terrain)
  const player = new MiraBuggy(w.game, w.terrain, new Vector3(150, 2, 150), 0)
  const bots = [-5, 5].map((x, i) => {
    const bot = new MiraBuggy(w.game, w.terrain, new Vector3(x, 2, 60), 0), brain = new BotBrain(w.game, terrain, bot, player, i)
    bot.id = `bot-${i}`
    brain.navigator = navigator
    brain.mind = new Mind(bot, terrain, createPilot(bot, terrain)!, { seed: bot.id, navigator, others: () => [player, ...all()] })
    brain.setTargets([player])
    return { bot, brain }
  })
  function all() { return bots.map(b => b.bot) }
  player.isLocal = true
  for (const { brain, bot } of bots) brain.setPeers(all().filter(other => other !== bot))
  const hangout = new CavernHangout('drive'), brains = bots.map(b => b.brain), hits: string[] = []
  const there = new Set<string>()
  try {
    for (let i = 0; i < 45 / FIXED_DT && there.size < 2; i++) {
      // Its clock starts where the first gathering of a world is due.
      if (i % 10 === 0) hangout.update(40 + i * FIXED_DT, terrain, brains, [], true, () => {})
      if (!i) expect(hangout.current?.bots.length, 'bots invited').toBe(2)
      for (const { brain, bot } of bots) {
        brain.fixedUpdate(FIXED_DT); bot.fixedUpdate(FIXED_DT)
      }
      player.fixedUpdate(FIXED_DT); w.world.step()
      for (const vehicle of [player, ...all()]) vehicle.postPhysics(FIXED_DT)
      for (const { bot } of bots) {
        const p = bot.body.translation(), part = parts.find(o => Math.hypot(p.x - o.x, p.z - o.z) < o.radius)
        if (part && hits.length < 3) hits.push(`${bot.id} inside the part at ${part.x}, ${(i * FIXED_DT).toFixed(1)} s in`)
        if (p.z < cavern.z + cavern.apron + 6 && Math.abs(p.x) < 20) there.add(bot.id)
      }
    }
    expect(hits).toEqual([])
    expect([...there].sort(), 'bots that reached the cave').toEqual(['bot-0', 'bot-1'])
  } finally { navigator.dispose(); w.free() }
}, 60_000)
