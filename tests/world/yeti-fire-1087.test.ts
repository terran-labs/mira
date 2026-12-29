import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { adaptiveTerrainDetail, params } from '../../shared/params'
import { clipmapSpacing } from '../../shared/previewParams'
import { createClipmap } from '../../src/world/terrain/clipmap'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { updateGroundPatch } from '../../src/world/terrain/groundPatch'
import type { TerrainData } from '../../src/world/terrain/generate'
import { rtinDrawn } from '../../src/world/terrain/rtin/rtinParams'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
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
  it('tracks the moving snow on approach, then reuses the pool until the eye or the terrain moves', () => {
    const n = 257, cell = 2
    const data = { size: 512, resolution: n, cell,
      heights: Float32Array.from({ length: n*n }, (_, i) => 18 + .04 * Math.sin(i % n) * Math.cos(Math.floor(i/n))),
      roadDist: new Float32Array(n*n).fill(100), volcanic: new Float32Array(n*n) } as TerrainData
    const previous = { spacing: clipmapSpacing.value, adaptive: adaptiveTerrainDetail.value, ready: rtinDrawn.ready }
    const field = new ClipmapField(), material = new THREE.MeshBasicMaterial()
    const clip = createClipmap(data, material, field)
    let samples = 0
    const fire = createCampFire({ ...options, surface: {
      hearth: { x: 0, y: 18, z: 0 }, approach: { x: 0, z: 1 }, cell,
      heightAt(x, z) { samples++; return clip.heightAt(x, z) },
      patchAt: (x, z, radius, out) => updateGroundPatch(field, cell, x, z, radius, out),
    } })
    try {
      params.set(adaptiveTerrainDetail.def.id, false)
      params.set(clipmapSpacing.def.id, cell)
      rtinDrawn.ready = false
      const p = meshes(fire.root).find(m => m.geometry.hasAttribute('spill'))!.geometry.getAttribute('position')
      const eye = new THREE.Vector3(0, 20, 0)
      for (const d of [130, 90, 70, 54, 53, 35, 18, 3]) {
        clip.updateLod(eye.setX(d))
        fire.followSnow(0, 0)
        const before = samples
        fire.followSnow(0, 0)
        expect(samples).toBe(before)
        if (d === 54) {
          field.morphBand.value.x -= .5
          fire.followSnow(0, 0)
          expect(samples).toBeGreaterThan(before)
        }
        let min = Infinity, max = -Infinity
        for (let i = 0; i < p.count; i++) {
          const gap = 18 + p.getY(i) - clip.heightAt(p.getX(i), p.getZ(i))
          min = Math.min(min, gap)
          max = Math.max(max, gap)
        }
        expect(min).toBeGreaterThan(0)
        expect(max - min).toBeLessThan(.0001)
        if (d <= 18) expect(max).toBeLessThan(.01)
      }
    } finally {
      rtinDrawn.ready = previous.ready
      params.set(clipmapSpacing.def.id, previous.spacing)
      params.set(adaptiveTerrainDetail.def.id, previous.adaptive)
      fire.dispose()
      clip.dispose()
      material.dispose()
    }
  })

  it('burns the hearth in the cave apart from the one outside, and each as it was once the family is made again', () => {
    // The bug this catches: one kept lamp for both, so the sheltered hearth, bright at noon, lit the camp outside as well.
    const keep = new Keepsakes(), paint = (fire: { root: THREE.Group }) => new Set(meshes(fire.root).map(m => m.material))
    const both = () => keep.make('camp', () => [createCampFire({ ...options, place: 'cave' }), createCampFire(options)])
    const fires = both(), was = fires.map(paint)
    expect([...was[0]].filter(m => was[1].has(m))).toEqual([])
    fires[0].update(0, 1, 2, 2)
    fires[1].update(0, 0, 2, 2)
    expect(fires[0].tint.value.x).toBeGreaterThan(2 * fires[1].tint.value.x)
    for (const fire of fires) fire.dispose()
    const again = both()
    for (const [i, fire] of again.entries()) for (const m of paint(fire)) expect(was[i].has(m), m.name).toBe(true)
    for (const fire of again) fire.dispose()
    keep.dispose()
  })

  it('keeps the light just above a folded snow surface as the terrain changes detail', () => {
    const hearth = { x: 674.13, y: 18, z: 715.29 }, approach = { x: .6, z: .8 }
    let spacing = 1, lift = 0
    const heightAt = vi.fn((x: number, z: number) =>
      hearth.y + lift - .08 * Math.abs(x + z - 1392) - .04 * Math.abs(x - 672))
    const fire = createCampFire({ ...options, surface: {
      hearth, approach, cell: 2, heightAt,
      patchAt(_x, _z, _radius, out) {
        const changed = !spacing || out.spacing !== spacing
        out.spacing = spacing
        return changed
      },
    } })
    const pool = meshes(fire.root).find(m => m.geometry.hasAttribute('spill'))!
    const p = pool.geometry.getAttribute('position'), index = pool.geometry.index!
    // Check triangle interiors. A light mesh can clear every corner and
    // still disappear into the snow where a ridge crosses a face.
    for (spacing of [1, 0, 0, 2]) {
      lift += .025
      fire.followSnow(hearth.x, hearth.z)
      expect(pool.geometry.getAttribute('position')).toBe(p)
      let min = Infinity, max = -Infinity
      for (let i = 0; i < index.count; i += 3) {
        const centre = new THREE.Vector3()
        for (let j = 0; j < 3; j++) centre.add(new THREE.Vector3().fromBufferAttribute(p, index.getX(i + j)))
        const { x, y, z } = centre.divideScalar(3)
        const snow = heightAt(hearth.x + .8 * x + .6 * z, hearth.z - .6 * x + .8 * z)
        const gap = hearth.y + y - snow
        min = Math.min(min, gap)
        max = Math.max(max, gap)
      }
      expect(min).toBeGreaterThan(0)
      expect(max).toBeLessThan(.01)
    }
    heightAt.mockClear()
    fire.followSnow(hearth.x, hearth.z)
    expect(heightAt).not.toHaveBeenCalled()
    fire.dispose()
  })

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
