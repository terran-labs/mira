// A brush stroke reads only the ground it moved where it used to read the whole world (#542): the answers are the same.
import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { GroundTiles, movedShore } from '../../src/world/terrain/groundTiles'
import type { TerrainData } from '../../src/world/terrain/generate'
import { bound } from '../../src/world/terrain/rtin/RtinTerrain'
import { buildRtinChunks, levelsDownTo, skirtDepth } from '../../src/world/terrain/rtin/rtinMesh'
import { buildBedTexture } from '../../src/world/water/bed'

const SIZE = 2048, N = 513, CELL = 4
const heightsWhere = (height: (x: number, z: number) => number): Float32Array => Float32Array.from({ length: N * N }, (_, k) => height((k % N % (N - 1)) * CELL - SIZE / 2, (Math.floor(k / N) % (N - 1)) * CELL - SIZE / 2))

it('finds a shore beside a stroke, and only there', () => {
  // One pool, somewhere, on dry land; strokes all round it and at the seam of the world.
  let near = 0, far = 0
  for (const [px, pz] of [[0, 0], [-1022, 500], [1010, -1020], [333, -777]]) {
    const inPool = (x: number, z: number) => { const dx = x - px, dz = z - pz; return Math.hypot(dx - SIZE * Math.round(dx / SIZE), dz - SIZE * Math.round(dz / SIZE)) < 6 }
    const heights = heightsWhere((x, z) => inPool(x, z) ? -1 : 20), data = { heights, resolution: N, size: SIZE, cell: CELL } as unknown as TerrainData
    for (let i = 0; i < 80; i++) {
      const changed = new GroundTiles(SIZE), a = i * 0.7, away = i * 2
      changed.lowest = 15
      changed.mark(px + away * Math.cos(a), pz + away * Math.sin(a))
      // What it asked before: is changed ground within a tile of any sample at or under the level?
      let asked = false
      for (let j = 0, k = 0; j < N; j++) for (let c = 0; c < N; c++, k++) asked ||= heights[k] <= 1 && changed.touches(c * CELL - SIZE / 2, j * CELL - SIZE / 2, SIZE / 64)
      expect(movedShore(changed, data, 1), `pool ${px}, ${pz}, stroke ${i}`).toBe(asked)
      if (asked) near++; else far++
    }
  }
  expect(near).toBeGreaterThan(20)
  expect(far).toBeGreaterThan(20)
})

it('lays the bed over ground a stroke moved as if from nothing', () => {
  const before = heightsWhere((x, z) => 12 * Math.sin(x / 90) * Math.cos(z / 70)), after = before.slice()
  for (let k = 40_000; k < 40_400; k++) after[k] += 3.3
  after[7] = before[7] - 90_000
  const world = (heights: Float32Array) => ({ heights, resolution: N, size: SIZE })
  const stood = buildBedTexture(world(before), 1.5), kept = (stood.texture.image.data as Uint16Array).slice()
  // Counted: a list of every texel that differs takes minutes to print.
  const texels = (bed: { texture: THREE.DataTexture }) => bed.texture.image.data as Uint16Array
  const differ = (a: Uint16Array, b: Uint16Array) => a.length === b.length ? a.reduce((n, v, i) => n + (v === b[i] ? 0 : 1), 0) : -1
  expect(differ(texels(buildBedTexture(world(after), 1.5, { bed: stood, heights: before })), texels(buildBedTexture(world(after), 1.5)))).toBe(0)
  // Another sea level is another bed, and so is ground changed where it lay.
  expect(differ(texels(buildBedTexture(world(after), 2, { bed: stood, heights: before })), texels(buildBedTexture(world(after), 2)))).toBe(0)
  expect(differ(texels(buildBedTexture(world(after), 1.5, { bed: stood, heights: after })), texels(buildBedTexture(world(after), 1.5)))).toBe(0)
  // The one that stands is still drawn.
  expect(differ(texels(stood), kept)).toBe(0)
})

it('knows the box round every piece of the far ground without walking its corners', () => {
  const heights = heightsWhere((x, z) => 60 * Math.sin(x / 130) * Math.cos(z / 90)), data = { heights, resolution: N, size: SIZE, cell: CELL }
  const { chunks } = buildRtinChunks(data, levelsDownTo(4)), span = SIZE / Math.sqrt(chunks.length)
  for (const chunk of chunks) for (const level of chunk.levels) {
    const quick = new THREE.BufferGeometry(), corners = new THREE.Box3().setFromArray(level.positions)
    bound(quick, chunk, span, level.bound)
    const box = quick.boundingBox!, all = `${chunk.ci}, ${chunk.cj} at ${level.bound} m`
    expect(box.clone().expandByScalar(1e-3).containsBox(corners), all).toBe(true)
    // As wide as the ground itself, and no taller than the ground and its skirt.
    expect([box.min.x, box.min.z, box.max.x, box.max.z], all).toEqual([corners.min.x, corners.min.z, corners.max.x, corners.max.z])
    expect(corners.min.y - box.min.y, all).toBeLessThan(skirtDepth(level.bound) + 1e-3)
  }
  expect(chunks.length).toBeGreaterThan(1)
})
