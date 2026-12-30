import { expect, it } from 'vitest'
import { packClipmap, SMOOTH_FLAG } from '../../src/world/terrain/clipmapField'
import { roundedRutPoints } from '../../src/world/terrain/material'
import type { TerrainData } from '../../src/world/terrain/generate'
import { ROAD_WIDTH } from '../../src/world/terrain/roadConstants'
import { RUT_HALF_TRACK } from '../../src/world/terrain/ruts'
import { rockBatches } from '../../src/world/terrain/MarsRocks'
import type { MarsRock } from '../../src/world/terrain/marsRockLayout'
import { packRockIce } from '../../src/world/terrain/marsRockSurface'
import { fallenRock } from '../../src/world/riftTraffic/talus'
import { circuit } from '../../src/world/riftTraffic/tracks'
import type { HeightSampler } from '../../src/world/terrain/sampler'
import type { TrafficPlan } from '../../src/world/riftTraffic/plan'

it('keeps the whole rock clear of both lanes and the turns when a cut crosses the seam', () => {
  const path = circuit(Array.from({ length: 81 }, (_, i) => ({ x: 640 + 10 * i, z: 0 })))
  const plan: TrafficPlan = {
    points: path.points, townStop: path.town, portStop: path.port, solar: path.solar, rocks: [],
    town: { x: 640, z: 0, y: 0, yaw: 0 }, townPad: { x: 768, z: 30, y: 0 }, port: { x: -608, z: 0, y: 0 },
    deepCuts: Uint32Array.from({ length: 513 * 7 }, (_, i) => 513 * 253 + i),
  }
  const ground = {
    data: { seed: 4, size: 2048, resolution: 513, cell: 4 },
    heightAt: (_x: number, z: number) => Math.max(0, Math.abs(z) - 11),
  } as HeightSampler
  const fan = () => fallenRock(ground, plan, () => false)
  const stones = fan()
  expect(stones).toEqual(fan())
  expect(stones.length).toBeGreaterThan(0)
  expect(stones.length).toBeLessThanOrEqual(300)
  for (const r of stones) {
    const x = r.x < 0 ? r.x + 2048 : r.x
    expect(x).toBeGreaterThan(800)
    expect(x).toBeLessThan(1350)
    expect(Math.abs(r.z) - Math.hypot(r.sx, r.sz) - 3.6).toBeGreaterThanOrEqual(4.5)
    const base = ground.heightAt(r.x, r.z)
    expect(r.y - 0.55 * r.sy).toBeLessThan(base)
    expect(r.y + 0.82 * r.sy).toBeGreaterThan(base)
  }
})

it('keeps the exposed bed across a tile seam without changing road distances or painting the valley below', () => {
  const n = 32, row = n + 1
  const roadDist = Float32Array.from({ length: row ** 2 }, (_, i) => Math.min(i % row, n - i % row) * 4)
  const heights = roadDist.map((d, i) => d === 0 ? 10 : i % row < n / 2 ? 6 : 15 + (i % 3) * 8)
  const data = { resolution: row, size: n * 4, cell: 4, heights, roadDist,
    volcanic: new Float32Array(row ** 2), riftTraffic: {} } as TerrainData
  const before = packClipmap(data)
  data.riftTraffic!.deepCuts = Uint32Array.of(0)
  const after = packClipmap(data)
  for (let k = 2; k < after.length; k += 4) expect(Math.floor(after[k])).toBe(before[k])
  for (const z of [n - 1, 0, 1]) {
    const bank = after[4 * (n * z + n - 4) + 2]
    expect(bank - Math.floor(bank)).toBeGreaterThan(0.99)
    const valley = 4 * (n * z + 4) + 2
    expect(after[valley]).toBe(before[valley])
  }
})

it('adds fallen rocks only inside an existing draw without changing its bounds or the original instances', () => {
  const r: MarsRock = { x: 32, z: 32, y: 0, footMinY: 0, radius: 1, sx: 1, sy: 1, sz: 1,
    yaw: 0, pitch: 0, roll: 0, variant: 0, solid: true }
  const nearby = Array.from({ length: 5 }, (_, i) => ({ ...r, fan: 0, x: 70, z: 25 + 3 * i }))
  const original = [r]
  const { rocks, blocks } = rockBatches(original, [
    ...nearby, { ...r, fan: 0, variant: 1 }, { ...r, fan: 0, y: 80 }, { ...r, fan: 1, x: 60 },
  ])
  expect(original).toEqual([r])
  expect(rocks).toEqual([r, ...nearby])
  expect(blocks.size).toBe(1)
  expect([...blocks.values()][0]).toEqual([expect.objectContaining({ low: 0, high: 1, indices: [0, 1, 2, 3, 4, 5] })])
  expect(packRockIce(0.25, false)).toBe(0.25)
  expect(packRockIce(0.25, true)).toBeLessThan(0)
})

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

it('filters light on raised shoulders without moving the lane or enabling extra relief', () => {
  const n = 32, row = n+1
  const roadDist = Float32Array.from({length:row*row}, (_,i)=>Math.abs(i%row-16)*4)
  const heights = roadDist.map((d,i)=>d<=8 ? 16 : Math.floor(i/row)%2 ? 1 : 0)
  const data = {resolution:row,size:n*4,cell:4,heights,roadDist,
    volcanic:new Float32Array(row*row),riftTraffic:{}} as TerrainData
  const before = packClipmap(data)
  data.riftTraffic!.deepCuts = new Uint32Array()
  const after = packClipmap(data)
  const lip = 4*(16*n+18)
  expect(after[lip+3]).not.toBe(before[lip+3])
  for (let k=0;k<after.length;k+=4) {
    expect(after[k]).toBe(before[k])
    expect((after[k+3]^before[k+3]) & SMOOTH_FLAG).toBe(0)
    if (roadDist[k/4+Math.floor(k/(4*n))]<=ROAD_WIDTH/2) expect(after[k+3]).toBe(before[k+3])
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
