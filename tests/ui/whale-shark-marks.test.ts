import { expect, it } from 'vitest'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import { WhaleSharkMarks } from '../../src/ui/whaleSharkMarks'
import { planWhaleSharks, type WhaleSharkPlan } from '../../src/world/water/whaleSharks/plan'
import { familyPositions, newPose, whaleSharkPose } from '../../src/world/water/whaleSharks/pose'
import { planWorldWhaleSharks } from '../../src/world/water/whaleSharks/world'
import type { TerrainData } from '../../src/world/terrain/generate'

const ocean = {
  seed: 7, sea: 0, size: 1024, oceanDepthAt: () => 80,
  sites: [-350, 0, 350].map(x => ({ x, z: 0, y: -80, kind: 'reef' as const })),
}

function source(plan: WhaleSharkPlan, t: number) {
  return { clock: { t }, currentPlan: () => plan, mapPositions: (fi: number) => familyPositions(plan, fi, t) }
}

it('centres one mark on each family at the same room time as the drawn sharks', () => {
  const plan = planWhaleSharks(ocean)
  expect(plan.families.length).toBeGreaterThan(0)
  for (const family of plan.families) family.events = []
  const marks = new WhaleSharkMarks()
  for (const time of [0, plan.cycle / 3, plan.cycle / 2]) {
    marks.update(source(plan, time), true)
    expect(marks.count).toBe(plan.families.length)
    plan.families.forEach((family, fi) => {
      const poses = family.members.map((_, mi) => whaleSharkPose(plan, fi, mi, time, newPose()))
      for (const axis of ['x', 'z'] as const) {
        const origin = poses[0][axis]
        const offset = poses.reduce((sum, p) => sum + wrapDelta(origin, p[axis], plan.size), 0) / poses.length
        expect(marks.points[fi][axis]).toBeCloseTo(wrapCoord(origin + offset, plan.size))
      }
    })
  }
})

it('keeps the centre on the seam, splits only a roaming adult and holds the split until it returns', () => {
  const plan = planWhaleSharks(ocean)
  plan.families = plan.families.slice(0, 1)
  const family = plan.families[0]
  const young = family.members.find(m => !m.adult)!
  family.members = [family.members[0], family.members[1], young]
  const positions = [
    { x: 511, z: 0, mood: 'solo' as 'solo' | 'pod' },
    { x: -511, z: 0, mood: 'pod' as const },
    { x: 511, z: 0, mood: 'pod' as const },
  ]
  const live = { ...source(plan, 0), mapPositions: () => positions }
  const marks = new WhaleSharkMarks()
  const sample = (z: number) => {
    positions[0].z = z
    marks.update(live, true)
    return marks.count
  }
  expect(sample(0)).toBe(1)
  expect(Math.abs(marks.points[0].x)).toBeGreaterThan(510)
  // Find the split from behavior so retuning its distance does not break this check.
  let distance = 1
  while (distance < plan.size / 2 && sample(distance) === 1) distance++
  expect(marks.count).toBe(2)
  expect(marks.points.slice(0, marks.count)).toContainEqual({ x: 511, z: distance })
  expect(sample(distance - 1)).toBe(2)
  expect(sample(0)).toBe(1)
  positions[2].z = distance * 2
  positions[0].mood = 'pod'
  expect(sample(0)).toBe(1)
})

it('clears previous markers when disabled or when ice, dry land or a missing world leaves no sharks', () => {
  const marks = new WhaleSharkMarks()
  const live = source(planWhaleSharks(ocean), 0)
  const data = { size: ocean.size, seed: ocean.seed, settings: { dry: 0 } } as TerrainData
  for (const unavailable of [
    null,
    source(planWorldWhaleSharks(data, { sea: 0, seaKind: 1, frozen: true }), 0),
    source(planWorldWhaleSharks(data, { sea: 0, seaKind: 0, frozen: false }), 0),
    source(planWorldWhaleSharks({ ...data, settings: { ...data.settings, dry: 1 } }, { sea: 0, seaKind: 1, frozen: false }), 0),
  ]) {
    marks.update(live, true)
    expect(marks.count).toBeGreaterThan(0)
    marks.update(unavailable, true)
    expect(marks.count).toBe(0)
  }
  marks.update(live, false)
  expect(marks.count).toBe(0)
})
