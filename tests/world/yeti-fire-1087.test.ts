import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { createCampFire } from '../../src/world/yetiCamp/fire'
import { lampsAsPainted } from '../../src/vehicles/effects/lampDarkGround'
import { waterSortOf } from '../../src/world/water/acrossSurface'

const options = { seed: 526290, mobile: false, ground: (x: number, z: number) => .16 * x - .2 * z, worldSize: 2048 }
function meshes(root: THREE.Group) {
  const result: THREE.Mesh<THREE.BufferGeometry, THREE.Material>[] = []
  root.traverse(o => { if (o instanceof THREE.Mesh) result.push(o) })
  return result
}

describe('Yeti hearth', () => {
  it.each([false, true])('keeps a grounded fire through every approach without rebuilding in sight (mobile %s)', mobile => {
    const ground = vi.fn(options.ground)
    const fire = createCampFire({ ...options, mobile, ground })
    const all = meshes(fire.root)
    const stages = all.map(m => [m.geometry, m.material, m.material.version] as const)
    ground.mockClear()
    for (const mesh of all) {
      if (mesh.material.transparent) {
        expect(waterSortOf(mesh)).toBe('tracked')
        expect(mesh.material.depthWrite).toBe(false)
      }
      for (const a of Object.values(mesh.geometry.attributes)) expect(a.array.every(Number.isFinite)).toBe(true)
    }
    for (const look of [1, 2, 3] as const) for (const detail of [0, 1, 2] as const) {
      fire.update(45230.25, .93, detail, look)
      const visible = meshes(fire.root).filter(m => m.visible)
      expect(visible.some(m => m.material.transparent)).toBe(true)
      const solids = visible.filter(m => !m.material.transparent)
      expect(solids).toHaveLength(1)
      const p = solids[0].geometry.getAttribute('position')
      let below = false, above = false
      for (let i = 0; i < p.count; i++) {
        const h = p.getY(i) - options.ground(p.getX(i), p.getZ(i))
        below ||= h < 0
        above ||= h > 0
      }
      expect(below && above).toBe(true)
      for (const m of visible) {
        const [geometry, material, version] = stages[all.indexOf(m)]
        expect(m.geometry).toBe(geometry)
        expect(m.material).toBe(material)
        expect(material.version).toBe(version)
      }
    }
    expect(ground).not.toHaveBeenCalled()
    fire.dispose()
    for (const m of all) if (m.material.transparent) expect(waterSortOf(m)).toBeNull()
  })

  it('lights the resident and its prewarm copy together without lighting another group or leaking across visits', () => {
    const group = new THREE.Group()
    const skin = lampsAsPainted(new THREE.MeshStandardNodeMaterial())
    const stone = new THREE.MeshStandardNodeMaterial()
    const geometry = new THREE.BoxGeometry()
    const rock = new THREE.Mesh(geometry, stone)
    const animal = new THREE.Mesh(geometry, skin), prewarm = animal.clone(), unrelated = animal.clone()
    prewarm.visible = false
    group.add(animal, prewarm, rock)
    const fire = createCampFire(options)
    fire.warm(group)
    const lit = animal.material
    expect(lit).not.toBe(skin)
    expect(lit.emissiveNode).toBeTruthy()
    expect(lit).toHaveProperty('lampsAsPainted', true)
    expect(rock.material).not.toBe(stone)
    expect(rock.material).not.toHaveProperty('lampsAsPainted')
    expect(prewarm.material).toBe(lit)
    expect(unrelated.material).toBe(skin)
    fire.warm(group)
    expect(animal.material).toBe(lit)
    const released = vi.fn()
    lit.addEventListener('dispose', released)
    fire.dispose()
    expect(released).toHaveBeenCalledOnce()
    expect(animal.material).toBe(skin)
    expect(prewarm.material).toBe(skin)

    // The original skin can be retired while the fire still has its copy.
    const next = createCampFire(options)
    next.warm(group)
    animal.dispose()
    skin.dispose()
    next.dispose()
    expect(animal.material).not.toBe(skin)
    expect(prewarm.material).not.toBe(skin)
    expect(rock.material).toBe(stone)
    stone.dispose()
    geometry.dispose()
  })
})
