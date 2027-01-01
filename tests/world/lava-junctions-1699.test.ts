import { BufferGeometry, Float32BufferAttribute } from 'three/webgpu'
import { expect, it } from 'vitest'
import type { TerrainData } from '../../src/world/terrain/generate'
import type { LavaRiver } from '../../src/world/terrain/lava'
import { joinLava } from '../../src/world/terrain/lavaJunctions'

function river(x: number, z: number, dx: number, dz: number): LavaRiver {
  const points = [{ x, y: 10, z }, { x: x + dx, y: 10, z: z + dz }]
  return {
    points, width: 14, drops: [], pool: { x: x + dx, z: z + dz, surface: 10, radius: 0 },
    bounds: { minX: x, maxX: x + dx, minZ: z, maxZ: z + dz },
  }
}

// The side arm arrives from the next tile, just short of the main centreline.
const host = river(114, -50, 0, 100), arm = river(-140, 0, 70, 0)
const world = (look: number) => ({
  size: 256, settings: { look }, fireRegions: {}, lava: { rivers: [host, arm] },
} as TerrainData)

function surface(xyz: number[], flow: number[]) {
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(xyz, 3))
  g.setAttribute('confluence', new Float32BufferAttribute(flow, 2))
  return g
}

it('shares the pattern on both sides of a wrapped junction and releases it upstream', () => {
  const main = surface([114, 10, -5, 114, 10, 45], [0, 1, 0, 1])
  const side = surface([-139, 10, 0, -75, 10, 0], [0, 1, 0, 1])
  for (const [g, r] of [[main, host], [side, arm]] as const) {
    const positions = g.attributes.position.array.slice()
    joinLava(g, world(0), r, 0)
    expect([...g.attributes.confluence.array]).toEqual([1, 1, 0, 1])
    expect(g.attributes.position.array).toEqual(positions)
  }
})

it('reaches the sea across the width without overwriting fitted rows or changing Kalraith', () => {
  const flow = [0, 1, -1, .5, 0, -12, -.5, -3]
  const g = surface([114, 0, 47, 114, 10, 0, 115, 10, 0, 117, 10, 0], flow)
  joinLava(g, world(5), host, 0)
  expect([...g.attributes.confluence.array]).toEqual(flow)
  joinLava(g, world(0), host, 0)
  expect([...g.attributes.confluence.array]).toEqual([1, 1, ...flow.slice(2)])
})
