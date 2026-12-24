import * as THREE from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { createCampObjects } from '../../src/world/yetiCamp/objects'
import { sightStones } from '../../src/world/yetiCamp/objects/stones'
import { Camp } from '../../src/world/yetiCamp/objects/surface'

const seed = 526290
const glacialSunset = { x: 2 / Math.sqrt(5), z: 1 / Math.sqrt(5) }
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

// From the fire the equinox ray passes between the sleds and the visitor sign.
const glacialPatches = {
  ...patches,
  sign: (x: number, z: number) => patches.sign(x, z) && x < 6.4,
  leftStone: (x: number, z: number) => x > 6.4 && z > 1.1 && 2 * z > x,
  rightStone: (x: number, z: number) => x > 6.4 && z > 1.1 && 2 * z < x,
}

describe('Yeti camp objects', () => {
  it.each([
    { mobile: true, sunset: glacialSunset },
    { mobile: false, sunset: glacialSunset },
    { mobile: true, sunset: undefined },
    { mobile: false, sunset: undefined },
  ])('keeps the approach and seats clear and rests on the slope at every detail (%o)', ({ mobile, sunset }) => {
    const visitor = vi.fn(glyph)
    const camp = createCampObjects({ seed, ground, mobile, glyph: visitor, sunset })
    expect(visitor).toHaveBeenCalledWith('visitor', seed)
    const materials = new Set<THREE.Material>()
    let previous = 0
    for (const level of [0, 1, 2] as const) {
      camp.update(14, .4, level, 1)
      const parts = Object.entries(sunset ? glacialPatches : patches)
        .map(([name, contains]) => ({ name, contains, low: Infinity, high: -Infinity }))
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
      console.info('Yeti camp objects', { mobile, sunset, level, vertices, triangles, draws })
      expect(triangles).toBeGreaterThan(previous)
      previous = triangles
      expect(draws).toBe(2)
      expect(materials.size).toBe(2)
    }
    camp.dispose()
  })

  it('keeps both grooves level and facing sunset even when the direct bearing is blocked', () => {
    const bearings = Array.from({ length: 48 }, (_, i) => i * Math.PI / 24)
    const glacial = Math.atan2(glacialSunset.z, glacialSunset.x)
    bearings.push(glacial, Math.PI - glacial)
    const details = [[0, false], [1, false], [2, true], [2, false]] as const
    for (const angle of bearings) for (const [level, mobile] of details) {
      const dx = Math.cos(angle), dz = Math.sin(angle)
      const c = new Camp(ground, level, mobile, 7 * angle)
      sightStones(c, { x: dx, z: dz })
      const g = c.frame.geometry()
      const p = g.getAttribute('position'), color = g.getAttribute('color')
      // The first quad connects two successive rings. Read the cut from the
      // two lowest points of each rim, independent of the detail level.
      const stride = g.index!.getX(2), count = p.count / 2
      let left = -Infinity, right = Infinity
      for (const start of [0, count]) {
        let low = Infinity
        for (let i = start; i < start + count; i++) {
          const x = p.getX(i), z = p.getZ(i), r = Math.hypot(x, z)
          const clear = (x > 3 && z < -3.9) || (x > 6.4 && z > 1.1) || (x < -4 && z > 2.2)
          if (!clear || r < 5.6 || r > 9.5 || z > 4.9) throw Error(`Stone in furniture or path at ${x}, ${z}`)
          low = Math.min(low, p.getY(i) - ground(x, z))
          const across = x * dz - z * dx
          if (start === 0) left = Math.max(left, across)
          else right = Math.min(right, across)
        }
        expect(low).toBeLessThanOrEqual(0)
        const rim = Array.from({ length: stride }, (_, i) => start + count - stride + i)
        const ends = rim.sort((a, b) => p.getY(a) - p.getY(b)).slice(0, 2)
        const warmth = (i: number) => color.getX(i) - color.getZ(i)
        const [front, back] = ends.sort((a, b) => warmth(b) - warmth(a))
        expect(warmth(front)).toBeGreaterThan(warmth(back))
        const groove = new THREE.Vector3().fromBufferAttribute(p, front)
          .sub(new THREE.Vector3().fromBufferAttribute(p, back)).normalize()
        expect(groove.y).toBeCloseTo(0)
        expect(groove.x * dx + groove.z * dz).toBeCloseTo(1, 5)
      }
      expect(left).toBeLessThan(right)
      if (angle === glacial) {
        expect(left).toBeLessThan(0)
        expect(right).toBeGreaterThan(0)
      }
      g.dispose()
    }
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
