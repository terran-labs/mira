/**
 * The launches of Fire's great cave on its plan (#1999). Who drives off the ledge of fire, however fast and a little askew, comes down
 * dry and rolls on dry; who takes the jump over the magma finds nothing in the way, from its run-up to where it comes down.
 */
import { describe, expect, it } from 'vitest'
import { deepFloorAt, deepPlace, makePlace, poolDepth, raisePlan, spurRun } from '../../src/world/terrain/caves/deep/deepPlan'
import { deepSystem } from '../../src/world/terrain/caves/deep/deepSystem'

const G = 9.81, plan = raisePlan(deepSystem('whole'), 52), at = makePlace(), lava = plan.pools.filter(p => p.liquid === 'lava'), hall = plan.halls.find(h => h.name === 'hall of fire')!
const wet = (s: number, t: number) => lava.some(p => poolDepth(p, s, t) > 0)
/** What a car meets that flies or rolls there: a wall, a column, or rock higher than a wheel climbs. */
const stands = (s: number, t: number, y: number) => {
  deepPlace(plan, s, t, at)
  return at.plan > -1 || hall.columns.some(c => Math.hypot(s - c.s, t - c.t) < c.radius * 1.6) || (at.rockEdge < 0 && at.rock > at.base + 0.5 && y < at.rock)
}

describe("the launches of Fire's great cave", () => {
  it('lets no one who leaves the ledge of fire end in the magma', () => {
    const ledge = plan.ledges.find(l => l.name === 'ledge of fire')!, way = plan.ways.find(w => w.name === 'glass passage')!.nodes, a = way[way.length - 3], b = way[way.length - 1], ahead = Math.atan2(b.t - a.t, b.s - a.s), bad: string[] = []
    for (const pace of [10, 15, 20, 25, 30]) for (const aside of [-4, 0, 4]) for (const askew of [-10, -5, 0, 5, 10]) {
      const c = Math.cos(ahead + askew * Math.PI / 180), n = Math.sin(ahead + askew * Math.PI / 180)
      let s = ledge.s + ledge.long, t = ledge.t + aside, y = ledge.y, fall = 0
      while (y > deepFloorAt(plan, s, t)) { s += pace * c * 0.01; t += pace * n * 0.01; fall += G * 0.01; y -= fall * 0.01; if (stands(s, t, y)) break }
      for (let roll = 0; roll < 60 && !stands(s, t, -Infinity); roll += 0.5) { if (wet(s, t)) { bad.push(`${pace} m/s, ${aside} m aside, ${askew} degrees`); break } s += 0.5 * c; t += 0.5 * n }
    }
    expect(bad).toEqual([])
  })

  it.each(plan.spurs!)('keeps the $name clear, and a buggy from rest gets over', k => {
    const put = (u: number, v: number) => [k.s + u * k.dirS - v * k.dirT, k.t + u * k.dirT + v * k.dirS] as const
    // The far shore, over the whole width of the lip.
    let gap = 0
    for (let v = -k.half; v <= k.half; v += 0.5) for (let u = 0; u < 30; u += 0.1) if (wet(...put(u, v))) gap = Math.max(gap, u)
    expect(gap).toBeGreaterThan(5)
    // The speed that carries a car 3 m past it, and the run a buggy takes to reach it from rest at the 5.6 m/s² it has at the least,
    // with a fifth to spare. The land's launches use the same numbers (launchCorridor.ts, #2008).
    const span = gap + 3, room = span * k.grade + k.lip - deepFloorAt(plan, ...put(gap + 0.5, 0)), speed2 = G * span * span * (1 + k.grade * k.grade) / (2 * room)
    const run = 1.2 * (speed2 / 2 + G * k.rise) / 5.6
    expect(run).toBeLessThan(k.clear)
    const found: string[] = []
    for (let u = -k.clear; u <= k.land; u += 0.5) {
      // All the rule asks for where the buggy needs it, and a broad lane over the rest of the 60 metres.
      const half = k.half + 6 + (u < -run ? 0 : Math.max(0, -u) * 0.0875)
      for (let v = -half; v <= half; v += 0.5) if (!(u > -spurRun(k) - 1 && u < 0.5 && Math.abs(v) < k.half + 0.5) && stands(...put(u, v), -Infinity)) found.push(`${u}, ${v}`)
    }
    expect(found).toEqual([])
  })
})
