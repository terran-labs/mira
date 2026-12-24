import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { MARS_OUTCROP_RECIPE as mars } from '../../src/world/terrain/marsButtes'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { rockFlatness } from '../lib/rockFlatness'
import { validateShaderMesh } from '../lib/shaderScope'

beforeAll(initPhysics)

it('keeps Mars rock closed and weathered at every distance', () => {
  for (const lod of [0, 1, 2, 3] as const) {
    const geo = mars.buildGeometry(lod, true)
    const p = geo.getAttribute('position'), idx = geo.index!.array
    const edges = new Set<number>()
    for (const attribute of Object.values(geo.attributes)) expect(attribute.array.every(Number.isFinite)).toBe(true)
    for (let i = 0; i < idx.length; i++) {
      const a = idx[i], b = idx[i % 3 === 2 ? i - 2 : i + 1]
      if (!edges.delete(b * p.count + a)) edges.add(a * p.count + b)
    }
    expect(edges.size).toBe(0)
    const flat = rockFlatness(p, idx)
    console.log('Mars detail', lod, flat.triangles, flat.seen)
    expect(flat.seen).toBeLessThanOrEqual([0.03, 0.05, 0.08, 0.08][lod])
    geo.dispose()
  }
})

it.each([true, false])('can shade the instanced Mars beds on mobile=%s', mobile => {
  const { material } = mars.createMaterial(mobile)
  const mesh = new THREE.InstancedMesh(mars.buildGeometry(0, mobile), material, 1)
  try {
    expect(validateShaderMesh(mesh)).toEqual([])
  } finally {
    mesh.dispose()
    mesh.geometry.dispose()
    material.dispose()
  }
})

it('adds no ground to a save and lets a rover touch the visible wall at the phone budget', () => {
  const previous = qualityProfile.value
  const world = createWorld(9.81)
  try {
    applyPlanet('ares', 4, { nameSeed: 1, fresh: true })
    params.set(qualityProfile.def.id, 1)
    const settings = currentTerrainSettings()
    const saved = generateTerrain(4, { ...settings, marsButtes: undefined })
    const data = generateTerrain(4, { ...settings, marsButtes: 1 })
    expect(mars.matches(saved)).toBe(false)
    expect(mars.matches({ ...data, settings: { ...data.settings, look: 2 } })).toBe(false)
    const sampler = new HeightSampler(data)
    const camera = new THREE.PerspectiveCamera(62, 390 / 844, 0.2, 2400)
    const system = new TerrainOutcroppings(new THREE.Scene(), world, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
    try {
      const sites = mars.plant(data, sampler)
      expect(sites.length).toBeGreaterThan(0)
      expect(system.stats.solid).toBe(sites.length)
      const near = system.group.children[0] as THREE.InstancedMesh
      const p = near.geometry.getAttribute('position'), bed = near.geometry.getAttribute('cliffCavity')
      const m = new THREE.Matrix4(), vertex = new THREE.Vector3()
      for (const site of sites) {
        const { x, y, z } = site
        camera.position.set(x, y + site.sy / 2, z + site.sz * 1.3)
        camera.lookAt(x, y, z)
        camera.updateMatrixWorld()
        updateCurve(camera.position, data.size)
        system.refreshVisibility()
        expect(system.stats.drawCalls).toBeLessThanOrEqual(4)
        expect(system.stats.visibleTriangles).toBeLessThanOrEqual(13_800)
        system.syncColliders(x, z)
        const colliders: RAPIER.Collider[] = []
        world.forEachCollider(c => {
          const t = c.translation()
          if (Math.hypot(t.x - x, t.z - z) < 0.001) colliders.push(c)
        })
        expect(colliders).toHaveLength(1)
        let slot = 0
        for (; slot < near.count; slot++) {
          near.getMatrixAt(slot, m)
          if (Math.hypot(m.elements[12] - x, m.elements[14] - z) < 0.001) break
        }
        expect(slot).toBeLessThan(near.count)
        const dip = near.geometry.getAttribute('cliffDip').getX(slot)
        for (let j = 0; j < p.count; j += 67) {
          vertex.fromBufferAttribute(p, j).applyMatrix4(m)
          vertex.y += dip * bed.getY(j)
          expect(vertex.distanceTo(colliders[0].projectPoint(vertex, false)!.point)).toBeLessThan(0.0002)
        }
      }
      expect(Buffer.from(data.heights.buffer).equals(Buffer.from(saved.heights.buffer))).toBe(true)
    } finally { system.dispose() }
  } finally {
    world.free()
    params.set(qualityProfile.def.id, previous)
  }
})
