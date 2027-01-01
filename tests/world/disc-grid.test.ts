import { describe, expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { DiscGrid } from '../../src/world/terrain/discGrid'

/**
 * A ramp road is kept off space bases and caves by the discs this grid hands back (#840). A disc
 * missing from a list, above all at the world's seam, is a road built through a base.
 */
describe('disc grid', () => {
  const size = 2048, half = size / 2
  // Inside, over each edge, over a corner, centred outside the tile, and wider than the whole world.
  const discs = [
    { x: 100, z: -300, r: 45 }, { x: half - 3, z: 10, r: 60 }, { x: -half + 2, z: 500, r: 38 },
    { x: 40, z: half - 1, r: 71 }, { x: -700, z: -half, r: 33 }, { x: half - 5, z: -half + 5, r: 90 },
    { x: half + 25, z: 200, r: 50 }, { x: -640, z: 320, r: 32 }, { x: 0, z: 0, r: 1500 },
  ]
  const inside = (d: { x: number; z: number; r: number }, x: number, z: number) =>
    Math.hypot(wrapDelta(x, d.x, size), wrapDelta(z, d.z, size)) < d.r

  it('never leaves out a disc that reaches a point, across the seam too', () => {
    const grid = new DiscGrid<number>(size)
    discs.forEach((d, i) => grid.add(d.x, d.z, d.r, i))
    const missed: string[] = []
    let reached = 0
    const check = (x: number, z: number) => {
      const near = grid.near(x, z)
      discs.forEach((d, i) => {
        if (!inside(d, x, z)) return
        reached++
        if (!near.includes(i)) missed.push(`disc ${i} at ${x}, ${z}`)
      })
    }
    for (let x = -half; x <= half; x += 13) for (let z = -half; z <= half; z += 13) check(x, z)
    // Each disc's own rim, just inside, as a point of the tile and as the image beyond the edge.
    for (const d of discs) for (let k = 0; k < 64; k++) {
      const x = d.x + Math.cos(k * Math.PI / 32) * (d.r - 1e-6), z = d.z + Math.sin(k * Math.PI / 32) * (d.r - 1e-6)
      check(x, z)
      check(x - size * Math.round(x / size), z - size * Math.round(z / size))
    }
    expect(reached).toBeGreaterThan(discs.length * 64)
    expect(missed).toEqual([])
  })

  it('lists a disc once per square and leaves far squares empty', () => {
    const grid = new DiscGrid<string>(size)
    grid.add(half - 3, 10, 60, 'base')
    grid.add(0, 0, 5000, 'all')
    expect(grid.near(-half + 20, 10).filter(i => i === 'base')).toEqual(['base'])
    expect(grid.near(0, 10)).toEqual(['all'])
  })
})
