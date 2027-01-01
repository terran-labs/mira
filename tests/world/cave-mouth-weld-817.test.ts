import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { FLOOR_LIFT, floorAt, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, realHoleOwnSurface, realHoleSkinFor, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

describe('Alpine crossings viewed from inside (#817)', () => {
  const seed = 894493
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  const data = generateTerrain(seed, {
    ...currentTerrainSettings(), alpineRevision: 2, alpineAscent: 1, alpineRelief: 4, alpineGeomorph: 1,
  })
  applyRealHoleOpenings(data)
  const crossings = data.caverns!.filter(c => c.through && c.loops?.length)
  // The mouth and how finely it is drawn.
  const views = crossings.flatMap((_, k) => [1, 2].map(voxel => [k, voxel] as const))

  it('has a crossing to look at', () => expect(crossings.length).toBeGreaterThan(0))

  it('keeps the hillside round a mouth that was kept through a stroke far away', () => {
    // The cave holds the placement it was built from, while the new ground lists the same cave as a new object.
    for (const c of crossings) {
      const kept = structuredClone(c)
      expect(realHoleSkinFor(data, c)).not.toBeNull()
      expect(realHoleSkinFor(data, kept)).toBe(realHoleSkinFor(data, c))
      expect(realHoleOwnSurface(data, kept)).toBe(realHoleOwnSurface(data, c))
      expect(realHoleSkinFor(data, { ...kept, centreX: kept.centreX + 1 })).toBeNull()
    }
  })

  it.each(views)('closes the grass edge over the driven floor of crossing %i at %i m detail', (k, voxel) => {
    const c = crossings[k]
    expect(c.realHole).toBe(true)
    const { ground, rock, collider } = buildCavernVolume(data, c, voxel)
    expect(collider.vertices).toEqual(rock.positions)
    expect(collider.indices).toEqual(rock.indices)

    // Only edges with a single incident triangle can leak light. Check the
    // bottom loop from each jamb across the lane, including edge midpoints.
    const boundary = realHoleSkinFor(data, c)!.boundaryVertices
    const open = new Map<number, [number, number]>()
    const n = ground.positions.length / 3
    for (let i = 0; i < ground.indices.length; i += 3) {
      for (let j = 0; j < 3; j++) {
        const a = ground.indices[i + j], b = ground.indices[i + (j + 1) % 3]
        const key = Math.min(a, b) * n + Math.max(a, b)
        if (!open.delete(key)) open.set(key, [a, b])
      }
    }
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.BufferAttribute(rock.positions, 3))
    geometry.setIndex(new THREE.BufferAttribute(rock.indices, 1))
    const floor = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial())
    const ray = new THREE.Raycaster()
    ray.ray.direction.set(0, -1, 0)
    const v = new THREE.Vector3(), b = new THREE.Vector3()
    let worst = 0, samples = 0
    for (const [i, j] of open.values()) {
      if (boundary[i] || boundary[j]) continue
      b.fromArray(ground.positions, 3 * j)
      for (const t of [0, 0.5, 1]) {
        v.fromArray(ground.positions, 3 * i).lerp(b, t)
        const p = toLocal(c, c.centreX + v.x, c.centreZ + v.z, { s: 0, t: 0 })
        if (Math.abs(p.t) > c.tunnelHalf || Math.abs(p.s) > c.portal) continue
        const y = floorAt(c, p.s) + FLOOR_LIFT
        if (Math.abs(y - terrainSurfaceAt(data, c.centreX + v.x, c.centreZ + v.z)) > 0.25) continue
        ray.ray.origin.set(v.x, y + 1, v.z)
        const hit = ray.intersectObject(floor, false)[0]
        worst = Math.max(worst, hit ? v.y - hit.point.y : Infinity)
        samples++
      }
    }
    // The cure must not leave a second floating edge in the meadow.
    for (const t of [-2, 0, 2]) {
      for (let s = -12; s <= -3; s++) {
        const x = c.x + s * c.dirX - t * c.dirZ
        const z = c.z + s * c.dirZ + t * c.dirX
        ray.ray.origin.set(x - c.centreX, c.y + 1, z - c.centreZ)
        const hit = ray.intersectObject(floor, false)[0]
        if (hit) expect(hit.point.y - terrainSurfaceAt(data, x, z)).toBeLessThan(0.1)
      }
    }
    geometry.dispose()
    floor.material.dispose()
    expect(samples).toBeGreaterThan(0)
    expect(worst, 'daylight under the cut grass edge in metres').toBeLessThan(0.001)
  })
})
