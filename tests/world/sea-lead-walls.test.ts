/**
 * The ice walls at the leads' edges (#892).
 *
 * Bugs these catch: a wall standing off the drawn edge (a blue face in open water, or one cut into
 * solid ice); a wall tile drawn at the wrong image across the world's seam; the walls costing more
 * triangles than the budget the lead set (12,000 drawn at High on desktop, 6,000 on the phone).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { WALL_LIP_MAX, WALL_LIP_MIN, WALL_RANGE, leadEdgeAt, leadWallTiles, planLeads, wallTileImage, type LeadOptions } from '../../src/world/terrain/seaLeads'
import { seaFloeBasinSize, seaFloeBasins, seaLeadCount, seaLeadGreatCount, seaLeadGreatLength, seaLeadGreatWidth, seaLeadLength, seaLeadPools, seaLeadRagged, seaLeadShelf, seaLeadWidth } from '../../shared/seaLeadParams'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]
const BUDGET = { desktop: 12_000, mobile: 6_000 } as const
const options = (): LeadOptions => ({
  leads: seaLeadCount.value, pools: seaLeadPools.value, width: seaLeadWidth.value, length: seaLeadLength.value, shelf: seaLeadShelf.value,
  great: seaLeadGreatCount.value, greatLength: seaLeadGreatLength.value, greatWidth: seaLeadGreatWidth.value,
  basins: seaFloeBasins.value, basinSize: seaFloeBasinSize.value, ragged: seaLeadRagged.value,
})

afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

function planFor(seed: number) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sea = seaLevel()
  const plan = planLeads(data, sea, options())
  return { data, sea, plan, tiles: leadWallTiles(plan) }
}

describe('lead walls', () => {
  it.each(SEEDS)('seed %i: every face of the lip looks up, so none is lit as if from below', seed => {
    // The bug: a beige patch in the white lip wherever one length of it was wound the other way.
    for (const { positions: p, indices } of planFor(seed).tiles) for (let t = 0; t < indices.length; t += 12) {
      const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3]
      const up = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2])
      expect(up).toBeGreaterThanOrEqual(0)
    }
  })

  it.each(SEEDS)('seed %i: the lip stands on the drawn edge, under budget from anywhere by a lead', seed => {
    const { data, sea, plan, tiles } = planFor(seed)
    expect(tiles.length).toBeGreaterThan(0)
    // Every lip vertex (the middle of each end's three: A, B, C) is on the edge the ice is cut by, and
    // two segments that meet at an end point carry the same lip height and normal there, so the wall
    // shades and runs as one surface with no crease or step at the joints.
    let lips = 0, joints = 0
    const seen = new Map<string, number[]>()
    for (const t of tiles) for (let v = 0; v < t.positions.length; v += 9) {
      const x = t.positions[v + 3], y = t.positions[v + 4], z = t.positions[v + 5]
      expect(y).toBeGreaterThanOrEqual(sea + WALL_LIP_MIN - 1e-4)
      expect(y).toBeLessThanOrEqual(sea + WALL_LIP_MAX + 1e-4)
      expect(Math.abs(leadEdgeAt(plan, x, z)), `lip at ${x.toFixed(1)}, ${z.toFixed(1)}`).toBeLessThan(0.4)
      const mine = [y, ...t.normals.subarray(v, v + 9)]
      const key = `${x},${z}`
      const other = seen.get(key)
      if (other) { expect(mine).toEqual(other); joints++ } else seen.set(key, mine)
      lips++
    }
    expect(lips).toBeGreaterThan(100)
    expect(joints).toBeGreaterThan(lips / 4)
    // Drawn triangles from a camera at every capsule's ends and middle, and at every tile's centre.
    const img = { ox: 0, oz: 0 }
    const most = { desktop: 0, mobile: 0 }
    const stand = (x: number, z: number) => {
      for (const profile of ['desktop', 'mobile'] as const) {
        let tris = 0
        for (const t of tiles) if (wallTileImage(t, x, z, data.size, WALL_RANGE[profile], img)) tris += t.triangles
        most[profile] = Math.max(most[profile], tris)
      }
    }
    for (let c = 0; c < plan.count; c++) {
      const k = c * 5
      stand(plan.caps[k], plan.caps[k + 1]); stand(plan.caps[k + 2], plan.caps[k + 3])
      stand((plan.caps[k] + plan.caps[k + 2]) / 2, (plan.caps[k + 1] + plan.caps[k + 3]) / 2)
    }
    for (const t of tiles) stand(t.cx, t.cz)
    const total = tiles.reduce((n, t) => n + t.triangles, 0)
    console.info(`seed ${seed}: ${tiles.length} wall tiles, ${total} triangles in all; most drawn ${most.desktop} desktop, ${most.mobile} phone`)
    expect(most.desktop).toBeLessThanOrEqual(BUDGET.desktop)
    expect(most.mobile).toBeLessThanOrEqual(BUDGET.mobile)
  })

  it('draws each tile at its image nearest the camera across the seam', () => {
    const img = { ox: 0, oz: 0 }
    // A tile just inside the far edge of a 2048 m tile, seen from just past the near edge.
    expect(wallTileImage({ cx: 960, cz: 0 }, -1000, 0, 2048, 400, img)).toBe(true)
    expect(img.ox).toBe(-2048)
    expect(img.oz).toBe(0)
    expect(wallTileImage({ cx: 0, cz: 0 }, 900, 0, 2048, 400, img)).toBe(false)
  })
})
