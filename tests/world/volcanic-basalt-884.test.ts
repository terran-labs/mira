import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { VOLCANIC_OUTCROP_RECIPE as basalt } from '../../src/world/terrain/volcanicBasalt'
import { rockFlatness } from '../lib/rockFlatness'
import { validateShaderMesh } from '../lib/shaderScope'

beforeAll(initPhysics)

it('keeps weathered columns closed at all four distance levels', () => {
  let last = Infinity
  for (const lod of [0, 1, 2, 3] as const) {
    const mesh = basalt.buildGeometry(lod, true)
    const p = mesh.getAttribute('position'), indices = mesh.index!.array
    expect(indices.length).toBeLessThan(last)
    last = indices.length
    const open = new Set<number>()
    for (let i = 0; i < indices.length; i++) {
      const a = indices[i], b = indices[i % 3 === 2 ? i - 2 : i + 1]
      if (!open.delete(b * p.count + a)) open.add(a * p.count + b)
    }
    expect(open.size).toBe(0)
    const flat = rockFlatness(p, indices)
    expect(flat.seen).toBeLessThanOrEqual([0.03, 0.05, 0.08, 0.08][lod])
    console.log('Basalt detail', lod, flat.triangles, flat.seen)
    mesh.dispose()
  }
})

it.each([true, false])('builds the instanced basalt shader on mobile=%s', mobile => {
  const { material } = basalt.createMaterial(mobile)
  const mesh = new THREE.InstancedMesh(basalt.buildGeometry(0, mobile), material, 2)
  try {
    expect(validateShaderMesh(mesh)).toEqual([])
  } finally {
    mesh.dispose()
    mesh.geometry.dispose()
    material.dispose()
  }
})

it('adds solid scenery only on opt-in Volcanic worlds and preserves every ground sample', () => {
  const previous = qualityProfile.value
  const world = createWorld(9.81)
  try {
    applyPlanet('volcanic', 4, { nameSeed: 1, fresh: true })
    params.set(qualityProfile.def.id, 1)
    const settings = currentTerrainSettings()
    const before = generateTerrain(4, settings)
    expect(basalt.matches(before)).toBe(false)
    const data = generateTerrain(4, { ...settings, volcanicBasalt: 1 })
    const sampler = new HeightSampler(data)
    const sites = basalt.plant(data, sampler)
    expect(sites.length).toBeGreaterThan(0)
    expect(basalt.plant(data, sampler)).toEqual(sites)
    expect(basalt.matches({ ...data, settings: { ...data.settings, look: 2 } })).toBe(false)
    const camera = new THREE.PerspectiveCamera(58, 390 / 844, 0.2, 2400)
    const cliffs = new TerrainOutcroppings(new THREE.Scene(), world, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
    try {
      expect(cliffs.stats.total).toBe(sites.length)
      for (const site of sites) {
        const { x, y, z } = site
        expect(site.skirtBottomY).toBeLessThan(site.footMinY)
        camera.position.set(x, site.topY + 3, z + site.radius)
        camera.lookAt(x, y, z)
        camera.updateMatrixWorld()
        updateCurve(camera.position, data.size)
        cliffs.refreshVisibility()
        expect(cliffs.stats.drawCalls).toBeLessThanOrEqual(4)
        expect(cliffs.stats.visibleTriangles).toBeLessThanOrEqual(13_800)
        cliffs.syncColliders(x, z)
        const matches: RAPIER.Collider[] = []
        world.forEachCollider(c => {
          const t = c.translation()
          if (Math.hypot(t.x - x, t.z - z) < 0.001) matches.push(c)
        })
        expect(matches).toHaveLength(1)
        const collider = matches[0]
        expect(collider.shapeType()).toBe(RAPIER.ShapeType.TriMesh)
        const near = cliffs.group.children[0] as THREE.InstancedMesh
        const matrix = new THREE.Matrix4()
        let found = false
        for (let i = 0; i < near.count; i++) {
          near.getMatrixAt(i, matrix)
          if (Math.hypot(matrix.elements[12] - x, matrix.elements[14] - z) > 0.001) continue
          found = true
          const p = near.geometry.getAttribute('position')
          expect(collider.indices()!.length).toBe(near.geometry.index!.count)
          for (let j = 0; j < p.count; j += 53) {
            const vertex = new THREE.Vector3().fromBufferAttribute(p, j).applyMatrix4(matrix)
            expect(vertex.distanceTo(collider.projectPoint(vertex, false)!.point)).toBeLessThan(0.00015)
          }
        }
        expect(found).toBe(true)
      }
      expect(Buffer.from(data.heights.buffer).equals(Buffer.from(before.heights.buffer))).toBe(true)
    } finally { cliffs.dispose() }
  } finally {
    world.free()
    params.set(qualityProfile.def.id, previous)
  }
})
