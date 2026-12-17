import * as THREE from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { RAPIER } from '../../src/core/physics'
import { ARCH_PALETTES, type SpaceBasePlan } from '../../src/world/architecture/grammar'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { heightfieldDesc } from '../../src/world/terrain/collider'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'

beforeAll(() => RAPIER.init())

it('keeps avenue paving above both facets of the rendered heightfield without changing wheel contact', () => {
  const cell = 4, resolution = 11, size = cell * (resolution - 1)
  const heights = Float32Array.from({ length: resolution ** 2 }, (_, i) => {
    const ix = i % resolution, iz = Math.floor(i / resolution)
    // A saddle in every cell exposes ribbon triangles that bridge the cell's diagonal.
    return ((ix + iz) % 2 ? 1.4 : -1.4) + ix * 0.13 + iz * 0.11
  })
  const data = { cell, resolution, size, heights } as TerrainData
  const sampler = new HeightSampler(data)
  const yaw = 0.72, baseX = 1.15, baseZ = -0.85, baseY = 2.4
  const cos = Math.cos(yaw), sin = Math.sin(yaw)
  const worldXZ = (x: number, z: number) =>
    [baseX + x * cos + z * sin, baseZ - x * sin + z * cos] as const
  const ground = (x: number, z: number) => sampler.heightAt(...worldXZ(x, z)) - baseY
  const plan: SpaceBasePlan = {
    archetype: 'geodesic-overpass',
    title: 'Avenue', subtitle: '', seed: 42, palette: ARCH_PALETTES.utopian,
    footprintRadius: 13, scaleVehiclePose: { x: 0, y: 0, z: 0, yaw: 0 },
    avenueTerrainGrid: { baseX: baseX + size / 2, baseZ: baseZ + size / 2, yaw, cell },
    primitives: [{ kind: 'avenue', halfWidth: 2.7, points: [[-8.4, 0, 0], [0.2, 0, 0], [9.7, 0, 0]] }],
  }
  const built = buildSpaceBaseGeometry(plan, 1, true, ground)
  expect(built.collider.indices).toHaveLength(0)

  // Use the same PlaneGeometry indices as the Lab.
  const groundGeometry = new THREE.PlaneGeometry(size, size, resolution - 1, resolution - 1).rotateX(-Math.PI / 2)
  const positions = groundGeometry.getAttribute('position')
  for (let i = 0; i < heights.length; i++) positions.setY(i, heights[i])
  expect(Array.from(groundGeometry.index!.array.slice(0, 6))).toEqual([0, resolution, 1, resolution, resolution + 1, 1])
  const material = new THREE.MeshBasicMaterial()
  const mesh = new THREE.Mesh(groundGeometry, material)
  const raycaster = new THREE.Raycaster()
  raycaster.ray.direction.set(0, -1, 0)
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  try {
    const collider = world.createCollider(heightfieldDesc(data, 0))
    // Rapier can miss a ray exactly on a shared facet edge. Verify wheel contact independently
    // inside both facets of every cell. The paving checks below still sample every triangle edge.
    for (let iz = 0; iz < resolution - 1; iz++) {
      for (let ix = 0; ix < resolution - 1; ix++) {
        for (const fraction of [0.25, 0.75]) {
          const x = (ix + fraction) * cell - size / 2
          const z = (iz + fraction) * cell - size / 2
          const hit = collider.castRay(new RAPIER.Ray({ x, y: 12, z }, { x: 0, y: -1, z: 0 }), 30, true)
          expect(hit).toBeGreaterThan(0)
          expect(12 - hit).toBeCloseTo(sampler.heightAt(x, z), 4)
        }
      }
    }
    let area = 0, samples = 0
    for (const meshData of Object.values(built.meshes)) {
      const { indices, positions: p } = meshData
      for (let i = 0; i < indices.length; i += 3) {
        const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
        const twiceArea = (p[b + 2] - p[a + 2]) * (p[c] - p[a]) - (p[b] - p[a]) * (p[c + 2] - p[a + 2])
        expect(twiceArea).toBeGreaterThanOrEqual(-1e-6)
        area += twiceArea / 2
        if (twiceArea <= 1e-6) continue
        // A clip vertex can be at the right height even when its triangle crosses a ridge.
        for (const [wa, wb, wc] of [[1, 1, 1], [1, 1, 0], [0, 1, 1], [1, 0, 1]]) {
          const blend = (axis: number) => (wa * p[a + axis] + wb * p[b + axis] + wc * p[c + axis]) / (wa + wb + wc)
          const [x, z] = worldXZ(blend(0), blend(2))
          const y = blend(1) + baseY
          raycaster.ray.origin.set(x, 12, z)
          const rendered = raycaster.intersectObject(mesh)[0]?.point.y
          expect(rendered).toBeDefined()
          expect(rendered!).toBeCloseTo(sampler.heightAt(x, z), 4)
          expect(y - rendered!).toBeGreaterThan(0.004)
          expect(y - rendered!).toBeLessThan(0.013)
          samples++
        }
      }
    }
    expect(samples).toBeGreaterThan(0)
    expect(area).toBeCloseTo((9.7 + 8.4) * 5.4, 3)
  } finally {
    world.free()
    material.dispose()
    groundGeometry.dispose()
  }
})
