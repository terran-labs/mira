import type { TerrainData } from '../src/world/terrain/generate'

// Count candidate takeoffs on two survey axes, both ways. Each
// traverse is 20 m from its neighbour. Require 12 m of approach, a dry
// rising lip, falling ground beyond it and room to land within 32 m.
// This is a geometric comparison, not a simulated lap or a jump test.
export function launches(d: TerrainData) {
  let launches = 0
  const { cell, resolution: n, heights: h } = d, m = n - 1
  for (const step of [1, n, -1, -n]) {
    const across = Math.abs(step) === 1 ? n : 1
    for (let j = 2; j < m; j += 5) {
      for (let i = 9; i < m - 9; i++) {
        const k = j * across + i * Math.abs(step)
        if (h[k] < 3 || h[k] < h[k + step] || h[k] <= h[k - step]) continue
        const rise = (h[k] - h[k - 2 * step]) / (2 * cell)
        if (rise < .24 || rise > .78 || h[k - 3 * step] > h[k - step] || h[k - 3 * step] < 1) continue
        if (h[k + step * 2] > h[k] - .8 || h[k + step * 7] < 1) continue
        launches++
        i += 3
      }
    }
  }
  return launches
}
