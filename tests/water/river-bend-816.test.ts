/**
 * Water is transparent, so a river drawn over itself is drawn twice. On the inside of a bend tighter
 * than the river is wide the ribbon folded back, and the owner's stream had a pale triangle with
 * straight edges lying on it (#816, seen on a phone).
 */
import { describe, expect, it } from 'vitest'
import { buildRiverSurface } from '../../src/world/water/surface'

type Point = { x: number; y: number; z: number }
/** A river of `turns` (degrees), one at the end of each stretch of `run` metres. */
function course(run: number, turns: readonly number[]): Point[] {
  const points = [{ x: 0, y: 20, z: 0 }]
  let heading = 0
  for (const turn of [0, 0, 0, ...turns, 0, 0, 0]) {
    heading += turn * Math.PI / 180
    const p = points[points.length - 1]
    points.push({ x: p.x + Math.cos(heading) * run, y: p.y - 0.1, z: p.z + Math.sin(heading) * run })
  }
  return points
}

/** The most layers of ribbon over any one spot, looking straight down on a 0.2 m grid. */
function layers(points: Point[], width: number, step: number, bankTucked: boolean): number {
  const g = buildRiverSurface({ heightAt: () => 5 }, points, width, () => 1, step, {
    bankTucked, waterBanks: { cell: 4, carvedHead: false }, alongSurface: true,
  })
  const p = g.getAttribute('position'), index = g.getIndex()!, seen = new Map<string, number>(), grid = 0.2
  let most = 0
  for (let t = 0; t < index.count; t += 3) {
    const [a, b, c] = [0, 1, 2].map(k => index.getX(t + k)).map(i => [p.getX(i), p.getZ(i)])
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
    if (Math.abs(area) < 1e-3) continue
    for (let i = Math.ceil(Math.min(a[0], b[0], c[0]) / grid); i * grid <= Math.max(a[0], b[0], c[0]); i++) {
      for (let j = Math.ceil(Math.min(a[1], b[1], c[1]) / grid); j * grid <= Math.max(a[1], b[1], c[1]); j++) {
        // Off the grid's own lines, so no sample sits on an edge two triangles share.
        const x = i * grid + 0.0137, z = j * grid + 0.0071
        const u = ((x - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (z - a[1])) / area
        const v = ((b[0] - a[0]) * (z - a[1]) - (x - a[0]) * (b[1] - a[1])) / area
        if (u < 1e-3 || v < 1e-3 || u + v > 1 - 1e-3) continue
        const n = (seen.get(`${i},${j}`) ?? 0) + 1
        seen.set(`${i},${j}`, n)
        most = Math.max(most, n)
      }
    }
  }
  g.dispose()
  return most
}

describe('a river bend is covered once', () => {
  it.each([
    ['one sharp corner', course(12, [70])],
    ['a corner the other way', course(12, [-70])],
    ['a tight curve over several joints', course(3, [25, 30, 30, 25])],
    ['two bends back to back', course(9, [55, 0, 0, -55])],
  ] as const)('%s', (_, points) => {
    for (const step of [1, 2.5, 4]) for (const tucked of [false, true]) expect(layers([...points], 9, step, tucked)).toBe(1)
  })
})
