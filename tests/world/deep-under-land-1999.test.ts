/**
 * Making a world asks each piece of land over a great cave whether the cave comes through it. Most of it is passed over at once, because
 * ten metres of rock stand over every room nearby (#1999). Were that ever wrong, grass would hang over an open hole.
 */
import { expect, it } from 'vitest'
import { deepStaysUnder } from '../../src/world/terrain/caves/deep/deepPlan'
import { deepBed, deepCavity, deepTop } from '../../src/world/terrain/caves/deep/deepRock'
import { deepSystem } from '../../src/world/terrain/caves/deep/deepSystem'

it('passes over no land that a great cave opens', () => {
  const plan = deepSystem('whole'), wrong: string[] = []
  let passed = 0, asked = 0
  for (let s = -20; s <= 470; s += 7) for (let t = -115; t <= 125; t += 7) for (let y = -60; y <= 20; y += 5) {
    asked++
    if (!deepStaysUnder(plan, s, t, 14, y - 10)) continue
    passed++
    // The land's own edge is rounded into the cave's over 1.4 m: rock any nearer than that could still dent it.
    for (const seed of [77123, 982014]) if (deepCavity(plan, seed, s, t, y) < 1.4) wrong.push(`${s}, ${t} at ${y}`)
  }
  expect(wrong).toEqual([])
  expect(passed).toBeGreaterThan(asked / 4)
})

it('leaves out no room when it meshes only the middle of a column', () => {
  const plan = deepSystem('whole'), wrong: string[] = []
  for (const seed of [77123, 982014]) for (let s = -20; s <= 470; s += 4.5) for (let t = -115; t <= 125; t += 4.5) {
    const top = deepTop(plan, seed, s, t), bed = deepBed(plan, seed, s, t)
    // A wall's own roughness is under 7 m, so rock that far off can neither open nor bend the surface beside it.
    for (let y = Math.max(top, -95) + 0.1; y < 30; y += 4) if (deepCavity(plan, seed, s, t, y) < 7) wrong.push(`${s}, ${t}: room at ${y} over ${top}`)
    for (let y = bed - 0.1; y > -95; y -= 4) if (deepCavity(plan, seed, s, t, y) < 7) wrong.push(`${s}, ${t}: room at ${y} under ${bed}`)
  }
  expect(wrong).toEqual([])
})
