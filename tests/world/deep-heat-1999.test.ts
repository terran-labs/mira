/**
 * The hall of water is water and blue glass. The first pictures had glowing cracks on every wall of it, and it lost its size (#1999).
 * They belong low on a few walls there, and all round the magma in the hall of fire.
 */
import { expect, it } from 'vitest'
import { deepHeat } from '../../src/world/terrain/caves/deep/deepHeat'
import { deepPlace, makePlace, raisePlan } from '../../src/world/terrain/caves/deep/deepPlan'
import { deepCavity } from '../../src/world/terrain/caves/deep/deepRock'
import { deepSystem } from '../../src/world/terrain/caves/deep/deepSystem'

it('keeps the glow low on a few walls of the hall of water, and off its fall and columns', () => {
  const plan = deepSystem('whole'), hall = plan.halls[0], fall = plan.falls.find(f => f.liquid === 'water')!, at = makePlace(), wrong: string[] = []
  let wall = 0, warm = 0
  for (let s = 100; s <= 242; s += 1.5) for (let t = -74; t <= 12; t += 1.5) for (let y = hall.floor; y < hall.floor + 46; y += 1.5) {
    if (Math.abs(deepCavity(plan, 77123, s, t, y)) > 0.9) continue
    wall++
    const heat = deepHeat(plan, s, t, y)
    if (heat < 0.05) continue
    warm++
    const column = hall.columns.some(k => Math.hypot(s - k.s, t - k.t) < k.radius + 3)
    if (y > deepPlace(plan, s, t, at).base + 20 || Math.hypot(s - fall.s, t - fall.t) < 30 || column) wrong.push(`${s}, ${t} at ${y}`)
  }
  expect(wrong).toEqual([])
  expect(warm).toBeGreaterThan(40)
  expect(warm / wall).toBeLessThan(0.06)
})

it('is hot round the magma, less with height and distance, wherever the plan is raised to', () => {
  const plan = deepSystem('whole'), up = raisePlan(plan, 52), p = plan.pools.find(p => p.liquid === 'lava')!, shore = p.s - (p.long + p.wide) / 2
  const heat = [deepHeat(plan, shore - 5, p.t, p.surface + 2), deepHeat(plan, shore - 30, p.t, p.surface + 2), deepHeat(plan, shore - 5, p.t, p.surface + 18)]
  expect(heat[0]).toBe(1)
  expect(heat[1]).toBeLessThan(0.8)
  expect(heat[2]).toBeLessThan(0.6)
  for (const [s, t, y] of [[150, 1, -56], [30, 6, -37.5], [231, 40, -70]]) expect(deepHeat(up, s, t, y + 52)).toBeCloseTo(deepHeat(plan, s, t, y), 9)
})
