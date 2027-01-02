/**
 * A brush stroke planted every blade of grass and flower round the camera again in one frame: 169 ms of a 217 ms frame on
 * Alpine (#542). The meadow stands on now while it is planted again a little each frame, and nobody may see that: no plant
 * hangs over a new hole or stays where the brush cleared, what the stroke changed is right first, and in the end the
 * meadow is the very one a fresh start would plant.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapCoord } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import type { TerrainData } from '../../src/world/terrain/generate'
import { changedGround } from '../../src/world/terrain/groundTiles'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCATTER } from '../../src/world/terrain/scatter'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { meadow } from '../world/meadow'
import { sharedTerrain } from '../world/sharedTerrain'

interface View { kind: string; reshaped: boolean; allBatches: { drawn: number; originArr: Float32Array; paramArr: Float32Array }[] }

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved); snapSeaLevel() })

/** Every plant drawn, by its layer's batch, its place and its size, in no order. The night's lights are no plants. */
function drawn(cover: GroundCover, where: (x: number, z: number) => boolean = () => true): string[] {
  const out: string[] = []
  ;(cover as unknown as { layers: View[] }).layers.filter(l => l.kind !== 'motes').flatMap(l => l.allBatches).forEach((b, i) => {
    for (let k = 0; k < b.drawn; k++) {
      const [x, y, z] = b.originArr.subarray(k * 3, k * 3 + 3)
      if (where(x, z)) out.push(`${i} ${x} ${y} ${z} ${b.paramArr[k * 4 + 1]}`)
    }
  })
  return out.sort()
}

it.each([['alpine', 373048], ['swamp', 562949]] as const)('keeps the meadow through a stroke and plants it again piece by piece: %s', (planet, seed) => {
  applyPlanet(planet, seed, { fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), start = meadow(new HeightSampler(data))
  // A hill of three metres to one side, and a clearing to the other.
  const hill = { x: start.x + 14, z: start.z, r: 10 }, clearing = { x: start.x - 14, z: start.z, r: 8 }
  const heights = data.heights.slice(), half = data.size / 2
  const apart = (x: number, z: number, p: { x: number; z: number }) => Math.hypot(wrapCoord(x - p.x, data.size), wrapCoord(z - p.z, data.size))
  for (let j = 0; j < data.resolution; j++) for (let i = 0; i < data.resolution; i++) {
    const d = apart(i * data.cell - half, j * data.cell - half, hill)
    if (d < hill.r) heights[j * data.resolution + i] += 3 * (1 - (d / hill.r) ** 2)
  }
  const next: TerrainData = { ...data, heights, scatter: [...data.scatter ?? [], { k: SCATTER.clear, ...clearing, d: 1, s: 1 }] }
  const camera = new THREE.PerspectiveCamera(), sampler = new HeightSampler(data)
  camera.position.set(start.x, sampler.heightAt(start.x, start.z) + 2, start.z)
  const make = (on: HeightSampler) => {
    const cover = new GroundCover(new THREE.Scene(), on, camera, () => 1, null, undefined, true)
    cover.setLevel(2)
    cover.sliceMs = Infinity
    cover.update()
    return cover
  }
  const cover = make(sampler), fresh = make(new HeightSampler(next))
  const layers = () => (cover as unknown as { layers: View[] }).layers
  try {
    const { mesh } = cover.mergedDraw!, before = drawn(cover), want = drawn(fresh)
    const cleared = drawn(cover, (x, z) => apart(x, z, clearing) < clearing.r)
    const raised = (x: number, z: number) => apart(x, z, hill) < hill.r - 1
    expect(cleared.length, 'plants the clearing takes').toBeGreaterThan(20)
    expect(drawn(cover, raised).length, 'plants on the ground that rises').toBeGreaterThan(20)
    expect(want).not.toEqual(before)

    sampler.data = next
    cover.sliceMs = 0.05
    cover.rebuild(true, changedGround(data, next))
    // In the frame of the stroke: all of it still there but the clearing, and on the ground.
    expect(cover.mergedDraw!.mesh).toBe(mesh)
    expect(drawn(cover)).toHaveLength(before.length - cleared.length)
    expect(drawn(cover, (x, z) => apart(x, z, clearing) < clearing.r)).toHaveLength(0)
    for (const plant of drawn(cover, raised)) {
      const [, x, y, z] = plant.split(' ').map(Number)
      expect(y).toBeCloseTo(sampler.heightAt(x, z), 3)
    }
    expect(cover.stats().settled, 'planted again in the frame of the stroke').toBe(false)

    // Then a little each frame, however slow the device, and what the stroke changed before the rest.
    let frames = 0
    const least = 0.9 * drawn(cover).length
    for (; layers().some(l => l.reshaped); frames++) {
      cover.update()
      expect(frames).toBeLessThan(50_000)
      if (frames % 200 === 0) expect(drawn(cover).length, `plants after ${frames} frames`).toBeGreaterThan(least)
    }
    expect(frames).toBeGreaterThan(10)
    const touched = (x: number, z: number) => raised(x, z) || apart(x, z, clearing) < clearing.r
    expect(drawn(cover, touched)).toEqual(drawn(fresh, touched))
    expect(cover.stats().settled).toBe(false)

    cover.sliceMs = Infinity
    cover.update()
    expect(cover.stats().settled).toBe(true)
    expect(drawn(cover)).toEqual(want)
  } finally { cover.dispose(); fresh.dispose() }
}, 60_000)

it('goes on where one stroke follows another before the first is planted', () => {
  applyPlanet('swamp', 562949, { fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(562949, currentTerrainSettings()), start = meadow(new HeightSampler(data))
  const clear = (x: number, z: number) => ({ k: SCATTER.clear, x, z, r: 6, d: 1, s: 1 }) as const
  const one: TerrainData = { ...data, scatter: [clear(start.x + 12, start.z)] }, two: TerrainData = { ...data, scatter: [...one.scatter!, clear(start.x - 12, start.z)] }
  const camera = new THREE.PerspectiveCamera(), sampler = new HeightSampler(data)
  camera.position.set(start.x, sampler.heightAt(start.x, start.z) + 2, start.z)
  const make = (on: HeightSampler) => {
    const cover = new GroundCover(new THREE.Scene(), on, camera, () => 1, null, undefined, true)
    cover.sliceMs = Infinity
    cover.update()
    return cover
  }
  const cover = make(sampler), fresh = make(new HeightSampler(data))
  try {
    const wild = drawn(cover)
    cover.sliceMs = 0
    // Two strokes, then both taken back, with a frame or two between.
    for (const [was, now] of [[data, one], [one, two], [two, data]]) {
      sampler.data = now
      cover.rebuild(true, changedGround(was, now))
      cover.update()
      cover.update()
    }
    expect(drawn(cover).length).toBeLessThan(wild.length)
    cover.sliceMs = Infinity
    cover.update()
    expect(drawn(cover)).toEqual(wild)
  } finally { cover.dispose(); fresh.dispose() }
}, 60_000)

it.each([0, 0.001])('gets round to every plant during repeated strokes and camera travel with a %s ms slice', slice => {
  applyPlanet('swamp', 562949, { fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(562949, currentTerrainSettings()), start = meadow(new HeightSampler(data))
  const camera = new THREE.PerspectiveCamera(), sampler = new HeightSampler(data)
  camera.position.set(start.x, sampler.heightAt(start.x, start.z) + 2, start.z)
  const cover = new GroundCover(new THREE.Scene(), sampler, camera, () => 1, null, undefined, true)
  const layers = () => (cover as unknown as { layers: { cellX: Int32Array }[] }).layers
  try {
    cover.sliceMs = Infinity
    cover.update()
    cover.sliceMs = slice
    const plots = layers().map(l => l.cellX.length), all = plots.reduce((a, b) => a + b), visited = plots.map(n => new Uint8Array(n))
    expect(plots.length).toBeGreaterThan(1)
    for (let stroke = 0; stroke < 4 * plots.length; stroke++) {
      const was = sampler.data
      sampler.data = { ...data, scatter: [{ k: SCATTER.clear, x: start.x, z: start.z + 400 + stroke, r: 6, d: 1, s: 1 }] }
      cover.rebuild(true, changedGround(was, sampler.data))
      const waiting = layers()[0].cellX[0]
      camera.position.x += 2
      // Time for a sixth of them all, sixteen to a frame.
      for (let planted = 0; planted < all / 6; planted += 16) cover.update()
      layers().forEach((l, i) => l.cellX.forEach((x, s) => { if (x !== waiting) visited[i][s] = 1 }))
    }
    expect(visited.map((v, i) => v.reduce((a, b) => a + b, 0) / plots[i])).toEqual(plots.map(() => 1))
  } finally { cover.dispose() }
}, 60_000)
