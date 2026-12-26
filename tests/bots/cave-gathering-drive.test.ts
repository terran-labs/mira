/**
 * Bots invited to a gathering in a cave drive there the way they drive anywhere, round what stands between.
 *
 * The bug this catches: they were steered straight at the cave's mouth from wherever they stood, blind to everything
 * on the way. On Glacial a buggy ran at 13 m/s into the corridor between two halls of the base beside the landing pad.
 */
import { beforeAll, describe, expect, it } from 'vitest'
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
import { testWorld, type HeightFn } from './pilot/world'

beforeAll(initPhysics)

/** Its mouth looks at +z, where the bots of most rows start. */
const cavern: CavernPlacement = {
  x: 0, z: -70, y: 1, dirX: 0, dirZ: -1, length: 58, bend: 9, tunnelHalf: 6.5, tunnelHeight: 6.2, chamberLong: 19, chamberWide: 16, chamberHeight: 12,
  apron: 12, portal: 14, centreX: 0, centreZ: -110, clearRadius: 60, seed: 1234,
  ground: { ix0: 0, iz0: 0, nx: 1, nz: 1, heights: new Float32Array([1]), volcanic: new Float32Array([0]) },
}
const part = (x: number, z: number) => ({ x, z, radius: 6.6, topY: 9, groundOnly: true })
/** The clock of the first gathering of a world. */
const DUE = 40

/** Two bots 10 m apart round (0, z), and the caves they may be asked to. */
function company(z: number, parts: ReturnType<typeof part>[] = [], height: HeightFn = () => 1, caverns = [cavern], wrapSize?: number) {
  const w = testWorld(height, 400, 2)
  ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
  Object.assign(w.terrain, { staticObstacles: () => parts, data: { caverns }, wrapSize })
  const terrain = w.terrain as unknown as BotTerrain, navigator = createNavigator(w.terrain)
  const player = new MiraBuggy(w.game, w.terrain, new Vector3(150, 2, 150), 0)
  const all = () => bots.map(b => b.bot)
  const bots = [-5, 5].map((x, i) => {
    const bot = new MiraBuggy(w.game, w.terrain, new Vector3(x, 2, z), 0), brain = new BotBrain(w.game, terrain, bot, player, i)
    bot.id = `bot-${i}`
    brain.navigator = navigator
    brain.mind = new Mind(bot, terrain, createPilot(bot, terrain)!, { seed: bot.id, navigator, others: () => [player, ...all()] })
    brain.setTargets([player])
    return { bot, brain }
  })
  player.isLocal = true
  for (const { brain, bot } of bots) brain.setPeers(all().filter(other => other !== bot))
  const hangout = new CavernHangout('drive'), brains = bots.map(b => b.brain), said: string[] = []
  const meet = (now: number, of = hangout) => of.update(now, terrain, brains, [], true, (_bot, words) => said.push(words))
  let step = 0
  return {
    bots, hangout, meet, navigator, said,
    /** The bots stand still for the ten seconds in which they think about an outing. */
    think(of = hangout) { for (let t = 0; t < 10; t += .25) meet(DUE + t, of) },
    /** Drive for so many seconds, or until `each` says it has seen enough. */
    run(seconds: number, each: (time: number) => boolean = () => false): void {
      for (let i = 0; i < seconds / FIXED_DT; i++) {
        for (const { brain, bot } of bots) { brain.fixedUpdate(FIXED_DT); bot.fixedUpdate(FIXED_DT) }
        player.fixedUpdate(FIXED_DT); w.world.step()
        for (const vehicle of [player, ...all()]) vehicle.postPhysics(FIXED_DT)
        if (++step % 10 === 0) meet(DUE + step * FIXED_DT)
        if (each(step * FIXED_DT)) return
      }
    },
    atMouth: (bot: MiraBuggy) => { const p = bot.body.translation(); return p.z < cavern.z + cavern.apron + 6 && p.z > cavern.z - 2 && Math.abs(p.x) < 20 },
    /** What each bot is told to do, and whether its mind still holds the way to the cave. */
    told: () => bots.map(({ brain }) => ({ trip: brain.directive !== null, holds: brain.mind!.activity.kind === 'hold' })),
    free() { navigator.dispose(); w.free() },
  }
}
/** The same, invited to the cave. */
function invited(...of: Parameters<typeof company>) {
  const c = company(...of)
  c.meet(DUE)
  expect(c.hangout.current, 'asked along before each has looked for a road').toBeNull()
  c.meet(DUE + .25)
  expect(c.hangout.current?.bots.length, 'bots invited').toBe(2)
  return c
}
const FREE = { trip: false, holds: false }
/** Parts all round the cave, shoulder to shoulder, and clear of the seam 200 m out: a search that began in one would step off it to either side. */
const RING = Array.from({ length: 64 }, (_, i) => part(70 * Math.sin(i * Math.PI / 32), -110 + 70 * Math.cos(i * Math.PI / 32)))

describe('a gathering in a cave', () => {
  it('is reached round a base that stands between', () => {
    // A row of parts right across the straight line, open at both ends.
    const parts = Array.from({ length: 9 }, (_, i) => part((i - 4) * 9, 0)), c = invited(60, parts), hits: string[] = [], there = new Set<string>()
    try {
      c.run(45, time => {
        for (const { bot } of c.bots) {
          const p = bot.body.translation(), hit = parts.find(o => Math.hypot(p.x - o.x, p.z - o.z) < o.radius)
          if (hit && hits.length < 3) hits.push(`${bot.id} inside the part at ${hit.x}, ${time.toFixed(1)} s in`)
          if (c.atMouth(bot)) there.add(bot.id)
        }
        return there.size === 2
      })
      expect(hits).toEqual([])
      expect([...there].sort(), 'bots that reached the cave').toEqual(['bot-0', 'bot-1'])
    } finally { c.free() }
  }, 60_000)

  // The bug this catches: a bot behind the hill, in line with the tunnel, counted as in the chamber, and drove at it through the rock.
  it('is reached from behind the hill by going round it', () => {
    const c = invited(-178, [], (x, z) => 1 + 24 * Math.exp(-((x * x + (z + 118) ** 2) / 24 ** 2))), there = new Set<string>()
    let early = ''
    try {
      c.run(60, time => {
        for (const { bot } of c.bots) if (c.atMouth(bot)) there.add(bot.id)
        if (!there.size && c.hangout.current?.phase === 'hanging-out') early ||= `${time.toFixed(1)} s in`
        return there.size > 0 || early !== ''
      })
      expect(early, 'in the chamber before anybody came to the mouth').toBe('')
      expect(there.size, 'bots at the mouth').toBeGreaterThan(0)
    } finally { c.free() }
  }, 60_000)

  it('is given up when the way there closes', () => {
    const parts: typeof RING = [], c = invited(60, parts)
    try {
      parts.push(...RING)
      c.navigator.invalidate()
      c.run(20, () => c.told().every(t => !t.trip))
      expect(c.told()).toEqual([FREE, FREE])
    } finally { c.free() }
  }, 60_000)

  // The bug this catches: "come to the cave", said by a bot that turned round again the moment after, because nobody can drive there.
  it('is not called where no road leads', () => {
    const c = company(60, [...RING])
    try {
      c.think()
      expect(c.said).toEqual([])
      expect(c.told()).toEqual([FREE, FREE])
    } finally { c.free() }
  }, 60_000)

  // The bug this catches: the world's seam is the edge of the planner's map, so a road that far passed for a road all the way.
  it.each([['is called', 'nothing stands in the way', [], true], ['is not called', 'the cave is shut off', RING, false]] as const)('%s over the seam when %s on the far side', (_name, _why, parts, called) => {
    const c = company(180, [...parts], undefined, undefined, 400)
    try {
      c.think()
      expect(c.said.length > 0).toBe(called)
      expect(c.told().map(t => t.trip)).toEqual([called, called])
    } finally { c.free() }
  }, 60_000)

  it('is called at the cave they can drive to', () => {
    const open = { ...cavern, x: 120, centreX: 120, seed: 99 }, c = company(60, [...RING], undefined, [cavern, open])
    try {
      // Whichever of the two comes to mind first.
      for (const seed of ['a', 'b', 'c', 'd', 'e']) {
        const outing = new CavernHangout(seed)
        c.think(outing)
        expect(outing.current?.cavern, seed).toBe(open)
        outing.clear()
      }
    } finally { c.free() }
  }, 60_000)

  // The bug this catches: a bot that had stopped in water was sent to the shore, waited there and forgot the party.
  it('is still on after a stop at the shore', () => {
    const c = invited(60)
    try {
      c.run(2)
      const { brain, bot } = c.bots[0], at = bot.body.translation()
      brain.mind!.hold({ x: at.x + 8, y: at.y, z: at.z }, 3, 3)
      let there = false
      c.run(45, () => there ||= c.atMouth(bot))
      expect(there, 'at the mouth in the end').toBe(true)
    } finally { c.free() }
  }, 60_000)

  // The bugs these catch: a bot still far off was steered blind at the cave to leave it, or drove on there with nobody waiting.
  it.each([
    ['the gathering ends', c => c.meet(DUE + 200)],
    ['the players turn to something else', c => c.hangout.clear()],
  ] as [string, (c: ReturnType<typeof invited>) => void][])('lets a bot on its way go its own way when %s', (_name, over) => {
    const c = invited(60)
    try {
      c.run(3)
      expect(c.told().map(t => t.holds), 'on their way').toEqual([true, true])
      over(c)
      expect(c.told()).toEqual([FREE, FREE])
    } finally { c.free() }
  }, 60_000)
})
