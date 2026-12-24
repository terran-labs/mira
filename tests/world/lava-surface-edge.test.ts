/**
 * Water across the world tile's edge (#542). Bugs these catch:
 *  - a pond whose water reaches past the edge is a carved hole with no water on the far side,
 *    because the water was found by straight-line distance to a centre on the other side;
 *  - and the fix must not move any water that was right before: inside the tile and within half
 *    a tile of its water, every reading is exactly what it was.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt, type LavaFeatures } from '../../src/world/terrain/lava'

describe('liquid surface across the tile edge', () => {
  it('reads every generated lava point on a volcanic world exactly as before', () => {
    const volcanic = PLANETS.find(p => p.id === 'volcanic')!
    const data = generateTerrain(4, settingsForRecipe(volcanic), { resolution: 257 })
    const lava = data.lava
    expect(lava.size).toBe(data.size)
    const plain: LavaFeatures = { lake: lava.lake, rivers: lava.rivers, pools: lava.pools }
    const half = data.size / 2
    const points: [number, number][] = []
    for (const r of lava.rivers) for (const p of r.points) points.push([p.x, p.z], [p.x + r.width * 0.3, p.z - r.width * 0.3])
    for (const p of lava.pools) points.push([p.x, p.z], [p.x + p.radius * 0.7, p.z])
    if (lava.lake) points.push([lava.lake.x, lava.lake.z])
    const inside = points.filter(([x, z]) => Math.abs(x) < half && Math.abs(z) < half)
    expect(inside.length).toBeGreaterThan(200)
    for (const [x, z] of inside) expect(lavaSurfaceAt(lava, x, z, -1e9)).toBe(lavaSurfaceAt(plain, x, z, -1e9))
  })

  it('is wet on both sides of the edge under a pond whose water crosses it', () => {
    const size = 2048, half = size / 2
    const lava: LavaFeatures = { lake: null, rivers: [], pools: [{ x: half - 10, z: 0, radius: 30, surface: 5 }], size }
    expect(lavaSurfaceAt(lava, half - 20, 0, -1e9)).toBe(5)
    // 15 m past the edge, seen from inside the tile on the other side.
    expect(lavaSurfaceAt(lava, -half + 5, 0, -1e9)).toBe(5)
    // Well outside the pond on either side: dry.
    expect(lavaSurfaceAt(lava, -half + 40, 0, -1e9)).toBe(-1e9)
  })
})
