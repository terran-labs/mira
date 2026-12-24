import * as THREE from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { createCampObjects } from '../../src/world/yetiCamp/objects'

const seed = 526290
// A rolling slope rising across the gathering. Using a single hearth height strands the downhill feet.
const ground = (x: number, z: number) => .14 * x - .08 * z + .09 * Math.sin(1.2 * z + x)
const glyph = (_meaning: 'visitor', _seed: number) => [
  Array.from({ length: 9 }, (_, i) => {
    const a = (i - 4) * .62
    return [.5 + .38 * Math.sin(a), .56 - .3 * Math.cos(a)] as const
  }),
  [[.5, .92], [.5, .52]],
  [[.35, .1], [.65, .1]],
] as const

// Check actual rendered geometry in each part of the layout, including both sleds and both stones.
const patches = {
  shelter: (x: number, z: number) => Math.abs(x) < 2.6 && z < -6,
  windbreak: (x: number, z: number) => x < -3 && z < -2.4,
  rack: (x: number, z: number) => x < -5 && z > -2.4,
  sled: (x: number, z: number) => x > 5.6 && x < 7.4 && z > -4 && z < 2,
  smallSled: (x: number, z: number) => x > 7.55 && z > -4 && z < 2,
  sign: (x: number, z: number) => x > 4 && z > 3,
  leftStone: (x: number, z: number) => x > 3 && x < 4.35 && z < -5,
  rightStone: (x: number, z: number) => x > 4.35 && z < -5,
}

describe('Yeti camp objects', () => {
  it.each([true, false])('keeps the approach and seats clear and rests on the slope at every detail (mobile %s)', mobile => {
    const visitor = vi.fn(glyph)
    const camp = createCampObjects({ seed, ground, mobile, glyph: visitor })
    expect(visitor).toHaveBeenCalledWith('visitor', seed)
    const materials = new Set<THREE.Material>()
    let previous = 0
    for (const level of [0, 1, 2] as const) {
      camp.update(14, .4, level, 1)
      const parts = Object.entries(patches).map(([name, contains]) => ({ name, contains, low: Infinity, high: -Infinity }))
      let vertices = 0, triangles = 0, draws = 0
      camp.root.traverseVisible(mesh => {
        if (!(mesh instanceof THREE.Mesh)) return
        const g: THREE.BufferGeometry = mesh.geometry
        const p = g.getAttribute('position')
        for (const a of Object.values(g.attributes)) expect(a.array.every(Number.isFinite)).toBe(true)
        expect(mesh.material.transparent).toBe(false)
        materials.add(mesh.material)
        draws++
        triangles += g.index!.count / 3
        vertices += p.count
        for (let i = 0; i < p.count; i++) {
          const x = p.getX(i), z = p.getZ(i), radius = Math.hypot(x, z)
          if (radius < 5.6 || radius > 9.5 || (z > 0 && Math.abs(x) < 4)) throw Error(`Obstruction at ${x}, ${z}`)
          const height = p.getY(i) - ground(x, z)
          for (const part of parts) if (part.contains(x, z)) {
            part.low = Math.min(part.low, height)
            part.high = Math.max(part.high, height)
          }
        }
      })
      for (const { name, low, high } of parts) {
        expect(low, name).toBeLessThanOrEqual(0)
        expect(high, name).toBeGreaterThan(0)
      }
      console.info('Yeti camp objects', { mobile, level, vertices, triangles, draws })
      expect(triangles).toBeGreaterThan(previous)
      previous = triangles
      expect(draws).toBe(2)
      expect(materials.size).toBe(2)
    }
    camp.dispose()
  })

  it('reuses the prepared meshes across switches and releases the hidden ones too', () => {
    const camp = createCampObjects({ seed, ground, mobile: false, glyph })
    const disposed = vi.fn()
    const meshes = camp.root.children.filter((m): m is THREE.Mesh => m instanceof THREE.Mesh)
    const materials = new Set(meshes.map(m => m.material as THREE.Material))
    for (const mesh of meshes) mesh.geometry.addEventListener('dispose', disposed)
    for (const material of materials) material.addEventListener('dispose', disposed)
    for (const level of [2, 1, 0, 2] as const) camp.update(0, 1, level, 3)
    expect(camp.root.children.every((child, i) => child === meshes[i])).toBe(true)
    expect(disposed).not.toHaveBeenCalled()
    camp.dispose()
    expect(disposed).toHaveBeenCalledTimes(meshes.length + materials.size)
    expect(camp.root.children).toHaveLength(0)
  })
})
