import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planets'
import {
  ALPINE_VALLEY_SEED, ALPINE_VALLEY_START, alpineValleyActive, alpineValleyRoute,
} from '../../src/world/terrain/alpineValley'
import { generateTerrain } from '../../src/world/terrain/generate'

describe('Alpine valley pilot', () => {
  const alpine = PLANETS.find(({ id }) => id === 'alpine')!
  const settings = { ...settingsForRecipe(alpine), alpineGranite: 1, alpineValleyPilot: 1, treeCover: 1 }

  it('stays confined to the opted-in valley', () => {
    expect(alpineValleyActive({ seed: ALPINE_VALLEY_SEED + 1, settings })).toBe(false)
    expect(alpineValleyActive({ seed: ALPINE_VALLEY_SEED, settings: { ...settings, alpineValleyPilot: 0 } })).toBe(false)
  })

  // With the pilot alone no road is laid to the reported position (#1009: sixty metres of road
  // kept to reach a coordinate was a road into a pocket), so the route starts where the foot
  // ring passes nearest it, and it ends where the summit road does: on the rim road where one
  // is laid, at the climb's own end where the climb stops at a built place. The route from the
  // reported position itself is the Ascent's, held in alpine-ascent.test.ts.
  it('keeps a continuous treeless route from the foot ring to the end of the summit road', () => {
    const data = generateTerrain(ALPINE_VALLEY_SEED, settings)
    const route = alpineValleyRoute(data)
    const ring = data.roads.filter(road => road.kind === 'plain' && !road.arrives)
      .reduce((best, road) => road.points.length > best.points.length ? road : best)
    const last = data.roads.find(road => road.kind === 'rim') ?? data.roads.find(road => road.kind === 'volcano')!
    expect(data.trees).toHaveLength(0)
    expect(ring.points).toContain(route[0])
    for (const p of ring.points) {
      expect(Math.hypot(p.x - ALPINE_VALLEY_START.x, p.z - ALPINE_VALLEY_START.z))
        .toBeGreaterThanOrEqual(Math.hypot(route[0].x - ALPINE_VALLEY_START.x, route[0].z - ALPINE_VALLEY_START.z))
    }
    expect(route.at(-1)).toEqual(last.points.at(-1))
    const corridorWidth = Math.min(...data.roads.filter(({ kind }) => kind !== 'rim').map(({ width }) => width))
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1], b = route[i]
      // Road width bounds a hop between two roads. The road generator can legitimately
      // space the control points along an already graded road farther apart.
      const authored = data.roads.some(({ points }) => {
        const index = points.indexOf(a)
        return index >= 0 && (points[index - 1] === b || points[index + 1] === b)
      })
      if (!authored) expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThanOrEqual(corridorWidth)
      expect(Number.isFinite(b.y)).toBe(true)
    }
  })
})
