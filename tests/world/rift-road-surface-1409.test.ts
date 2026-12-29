import { expect, it } from 'vitest'
import { packClipmap, SMOOTH_FLAG } from '../../src/world/terrain/clipmapField'
import { roundedRutPoints } from '../../src/world/terrain/material'
import type { TerrainData } from '../../src/world/terrain/generate'
import { ROAD_WIDTH } from '../../src/world/terrain/roadConstants'
import { RUT_HALF_TRACK } from '../../src/world/terrain/ruts'

it('keeps both painted wheel tracks inside the bend without moving the travel line or the seam ends', () => {
  const points = [{ x: 1016, y: 0, z: 0 }, { x: 1024, y: 0, z: 0 }, { x: 1032, y: 0, z: 4 }]
  const travel = structuredClone(points)
  const paint = roundedRutPoints(points)
  expect(points).toEqual(travel)
  expect(paint[0]).toEqual(points[0])
  expect(paint.at(-1)).toEqual(points.at(-1))
  expect(paint.some(p => p.x === points[1].x && p.z === points[1].z)).toBe(false)
  const headings = paint.slice(1).map((p, i) => Math.atan2(p.z - paint[i].z, p.x - paint[i].x))
  for (let i = 1; i < headings.length; i++) {
    expect(Math.abs(headings[i] - headings[i - 1])).toBeLessThan(Math.atan2(4, 8))
  }
  for (const p of paint) {
    const distance = Math.min(Math.abs(p.z), Math.abs(2 * p.z - (p.x - 1024)) / Math.sqrt(5))
    expect(distance + RUT_HALF_TRACK).toBeLessThan(ROAD_WIDTH / 2)
  }
  const loop = roundedRutPoints([...points, points[0]])
  expect(loop[0]).toEqual(loop.at(-1))
})

it('smooths the exposed bank without shifting the road, its shoulder or the collision grid', () => {
  const n = 16, count = (n + 1) ** 2
  const roadDist = Float32Array.from({ length: count }, (_, i) => Math.abs(i % (n + 1) - n / 2) * 4)
  const heights = roadDist.map(d => Math.max(0, d - 6) * 2)
  const data = { resolution: n + 1, size: n * 4, cell: 4, heights, roadDist, volcanic: new Float32Array(count) } as TerrainData
  const original = heights.slice()
  const before = packClipmap(data)
  const after = packClipmap({ ...data, riftTraffic: {} as TerrainData['riftTraffic'] })
  let banks = 0
  for (let k = 0; k < n * n; k++) {
    const d = roadDist[k + Math.floor(k / n)]
    const flags = after[k * 4 + 3] ^ before[k * 4 + 3]
    if (flags) {
      expect(flags).toBe(SMOOTH_FLAG)
      expect(d).toBeGreaterThan(ROAD_WIDTH / 2)
      banks++
    }
    expect(after[k * 4]).toBe(before[k * 4])
  }
  expect(banks).toBeGreaterThan(0)
  expect(heights).toEqual(original)

  // The second arrival straddles the seam. The last one already had smoothing.
  const riftStart = { x: 12, y: 0, z: 0, heading: 0, axis: 0, beside: [{ x: -12, z: 31 }, { x: 24, z: 0 }] }
  const seated = packClipmap({ ...data, riftStart, riftTraffic: {} as TerrainData['riftTraffic'] })
  for (const [x, z] of [[12, 0], [-12, -32], [24, 0]]) {
    const k = 4 * ((x + 32) / 4 + n * ((z + 32) / 4)) + 3
    expect(seated[k]).toBe(before[k])
    if (Math.abs(x) <= 20) expect(after[k]).not.toBe(before[k])
  }
})

it('filters the light across an excavated bank at the seam without moving the floor', () => {
  const n = 16, row = n + 1
  const heights = Float32Array.from({ length: row ** 2 }, (_, i) =>
    8 * (i % row) + [0, 3, 0, -3][Math.floor(i / row) % 4])
  const roadDist = heights.map((_, i) => Math.abs(i % row - 5) * 4)
  const data = { resolution: row, size: n * 4, cell: 4, heights, roadDist,
    volcanic: new Float32Array(row ** 2), riftTraffic: {} } as TerrainData
  const before = packClipmap(data)
  data.riftTraffic!.deepCuts = Uint32Array.of(7 + row * (n - 1))
  const after = packClipmap(data)
  const zTilt = (packed: number) => Math.abs(((packed % SMOOTH_FLAG) >> 10) - 511.5)
  expect(zTilt(after[7 * 4 + 3])).toBeLessThan(zTilt(before[7 * 4 + 3]))
  for (let k = 0; k < after.length; k++) {
    if (after[k] === before[k]) continue
    expect(k % 4).toBe(3)
    expect(after[k] & SMOOTH_FLAG).toBe(SMOOTH_FLAG)
    expect(roadDist[Math.floor(k / 4) + Math.floor(k / (4 * n))]).toBeGreaterThan(ROAD_WIDTH / 2)
  }
})
