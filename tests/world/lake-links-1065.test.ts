/**
 * A link to the loon or the otters of an Alpine lake (#1065). The bugs this would catch: a visitor who looks at empty water for longer
 * than one dive, a lens that loses the bird as it swims on or goes under with it, and a vehicle parked in the lake.
 */
import { expect, it } from 'vitest'
import { MEET_LATER, meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { evaluateDivingLoonPose, evaluateRiverOtterPose, newAquaticPose, type ResolvedFreshwaterHabitat } from '../../src/world/creatures/worldFauna/lakeHabitat'
import { LOON_PHASE, OTTERS, lakeWhereabouts } from '../../src/world/creatures/worldFauna/lakeWhereabouts'

const T = 1_800_000_000, SEA = 2, SHORE = 24
// A round lake, its loon and its otters where the water is deep, and a bank that rises gently from the water's edge.
const land = (x: number, z: number) => SEA + (Math.hypot(x, z) - SHORE) * (Math.hypot(x, z) < SHORE ? .4 : .06)
const ground: MeetGround = { heightAt: land, liquidHeightAt: (x, z) => land(x, z) < SEA ? SEA : -Infinity, lavaAt: () => false, upAt: () => 1, clear: () => true }
const lake = { waterY: SEA, beaverLodges: [], sunkenLogs: [], loonHome: { x: 4, z: 3, radius: 9 }, otterHome: { x: -5, z: -4, radius: 7.5 } } as unknown as ResolvedFreshwaterHabitat
const ask = (name: string) => (t: number, other = name) => lakeWhereabouts(lake, land, SEA, other, t)
const pose = newAquaticPose()
/** The drawn animal, by the code that draws it. */
const live = (name: string, t: number) => name === 'loon' ? evaluateDivingLoonPose(lake.loonHome!, land, () => SEA, t, LOON_PHASE, 0, pose)
  : evaluateRiverOtterPose(lake.otterHome!, undefined, land, () => SEA, t, OTTERS[name === 'otter' ? 0 : 1].phase, OTTERS[name === 'otter' ? 0 : 1].scale, undefined, pose)

it.each(['loon', 'otter'])('shows its visitor the %s within one dive, with a lens that goes along over the water', animal => {
  for (const aspect of [1.6, 390 / 844]) for (let c = 0; c < 132; c += 3) {
    const now = T + c, start = meetReply(animal, ask(animal), now, ground, aspect), say = `${animal} ${aspect.toFixed(1)} at ${c} s`
    expect(start?.position && start.pose, `${say}: no lens`).toBeDefined()
    if (!start?.position || !start.pose) continue
    expect(Math.hypot(start.position.x, start.position.z), `${say}: parked in the lake`).toBeGreaterThan(SHORE)
    const who = start.follow!, met = lakeWhereabouts(lake, land, SEA, who, now + MEET_LATER)!
    let first = NaN
    for (let s = MEET_LATER; s <= MEET_LATER + 30; s += .5) {
      const at = lakeWhereabouts(lake, land, SEA, who, now + s)!, now3 = { ...live(who, now + s) }
      // As the camera's hold moves it: by as much as the animal has gone since it was planned.
      const lens = { ...start.pose, x: start.pose.x + at.x - met.x, y: start.pose.y + at.y - met.y, z: start.pose.z + at.z - met.z }
      expect(lens.y, `${say}: the lens goes under`).toBeGreaterThan(SEA + .4)
      expect(Math.hypot(now3.x - at.x, now3.z - at.z), `${say}: the drawn one is somewhere else`).toBeLessThan(1e-6)
      if (now3.y < SEA - .15) continue
      if (Number.isNaN(first)) first = s
      const shown = meetThrough(lens, now3.x, now3.y + .15, now3.z, aspect)
      expect(shown.ahead > 3 && shown.ahead < 8 && shown.at > .2 && shown.at < .8 && shown.up > .335 && shown.up < .72, `${say}, ${s} s: out of the picture ${JSON.stringify(shown)}`).toBe(true)
    }
    expect(first - MEET_LATER, `${say}: a long wait at an empty lake`).toBeLessThan(21)
  }
})

it('has both otters up together in every round, near each other and never in one another', () => {
  let both = 0, nearest = Infinity
  for (let s = 0; s < 1200; s += .25) {
    const a = { ...live('otter', T + s) }, b = { ...live('otter:1', T + s) }, off = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
    nearest = Math.min(nearest, off)
    if (a.y > SEA - .15 && b.y > SEA - .15) { both++; expect(off, `${s} s`).toBeLessThan(3) }
  }
  expect(both / 4800).toBeGreaterThan(.1)
  expect(nearest).toBeGreaterThan(1.2)
})

it('meets whichever otter is up first', () => {
  const met = new Set(Array.from({ length: 22 }, (_, i) => { const start = meetReply('otter', ask('otter'), T + i * 2, ground, 1.6); return start?.position && start.follow }))
  expect(met).toEqual(new Set(['otter', 'otter:1']))
})
