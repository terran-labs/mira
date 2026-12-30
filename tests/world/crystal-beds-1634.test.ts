import { expect, it } from 'vitest'
import { type CaveFind, buildFindGeometry } from '../../src/world/terrain/caves/caveFinds'
import { raiseCrystalBeds } from '../../src/world/terrain/caves/crystalBeds'
import { caveRockGeometry } from '../../src/world/terrain/caves/rockMaterial'

const colour = { r: 0.7, g: 0.86, b: 1 }
const cluster: CaveFind = {
  family: 'cluster', x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 1,
  size: 0.55, twist: 1, seed: 214, variant: 1, colour, accent: colour,
}

it.each([6, 11])('welds a crystal bed to all %i wall faces without moving collision vertices', count => {
  const positions = new Float32Array((count + 1) * 3), normals = positions.slice()
  const indices = new Uint32Array(count * 3)
  const fill = new Float32Array(count + 1).fill(0.25), zero = new Float32Array(count + 1)
  normals[2] = 1
  for (let i = 0; i < count; i++) {
    const theta = 2 * Math.PI * i / count
    positions.set([Math.cos(theta), Math.sin(theta), 0], 3 * (i + 1))
    normals[3 * (i + 1) + 2] = 1
    indices.set([i + 1, (i + 1) % count + 1, 0], i * 3)
  }
  const rock = caveRockGeometry('wall', { positions, normals, indices, light: fill, fill, glow: zero, skin: zero, volcanic: zero })
  const original = indices.slice()
  raiseCrystalBeds(rock, [cluster])
  expect(positions[2]).toBe(0)
  expect(indices).toEqual(original)
  const p = rock.getAttribute('position'), tris = rock.index!.array
  expect(p.getZ(0)).toBeGreaterThan(0)
  expect(tris.length / 3 - count).toBeLessThanOrEqual(42)
  // Only the original outside border can have a free edge. A second layer
  // over the rock, or an open join in the bed, would leave more than this.
  const edges = new Map<number, number>()
  for (let i = 0; i < tris.length; i++) {
    const a = tris[i], b = tris[i % 3 === 2 ? i - 2 : i + 1]
    const edge = Math.min(a, b) * p.count + Math.max(a, b)
    edges.set(edge, (edges.get(edge) ?? 0) + 1)
  }
  expect([...edges.values()].filter(v => v === 1)).toHaveLength(count)
  expect(Math.max(...edges.values())).toBe(2)
  for (let i = 0; i < p.count; i++) {
    expect(rock.getAttribute('caveFill').getX(i)).toBe(fill[0])
    expect(rock.getAttribute('cavernData').getX(i)).toBeGreaterThanOrEqual(0)
  }
  for (const lod of [0, 1] as const) {
    const prism = buildFindGeometry([cluster], lod)
    // No opaque stone disc from the mineral draw competing with the wall.
    expect(prism.attrs.every((v, i) => i % 4 !== 0 || v === 1)).toBe(true)
  }
  rock.dispose()
})
