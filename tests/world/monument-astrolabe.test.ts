import { beforeAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import * as day from '../../src/world/sky/dayCycle'
import { Monument } from '../../src/world/terrain/MonumentSystem'
import { buildMonumentShape } from '../../src/world/terrain/monumentShapes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

it('keeps every moving band clear of its neighbours and the drive lane at any phase', () => {
  const counts = new Set<number>()
  for (const seed of [1, 2, 3, 77, 12345, 23956]) {
    const site = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind: 7, radius: 15, scale: 1, seed }
    const { aperture, gimbals, fitted } = buildMonumentShape(site, -1)
    counts.add(gimbals!.length)
    // One solid meridian, no phantom triangle meshes where a band used to be.
    expect(fitted.filter(c => c.kind === 'trimesh')).toHaveLength(1)
    const cy = aperture!.c[1]
    let opening = aperture!.r
    for (const { position: p, index, tilt } of gimbals!) {
      // Rotation preserves distance from the pivot. Bound whole triangles
      // from inside by projecting them onto one corner's radial direction.
      let inner = Infinity, outer = 0, drop = 0
      for (let j = 0; j < index.length; j += 3) {
        const a = index[j] * 3, r = Math.hypot(p[a], p[a + 2])
        for (let k = j; k < j + 3; k++) {
          const i = index[k] * 3, x = p[i], y = p[i + 1] - cy, z = p[i + 2]
          inner = Math.min(inner, (x * p[a] + z * p[a + 2]) / r)
          outer = Math.max(outer, Math.hypot(x, y, z))
          drop = Math.max(drop, Math.abs(y) + Math.hypot(x, z) * Math.sin(tilt))
        }
      }
      expect(outer).toBeLessThan(opening)
      expect(cy - drop).toBeGreaterThanOrEqual(4.8 - 1e-5)
      opening = inner
    }
  }
  expect(counts).toEqual(new Set([1, 2]))
})

it('turns both bands on the fixed axle, holds on pause and rebuilds at the same room phase', () => {
  applyPlanet('moon', 23956)
  const data = sharedTerrain(23956, currentTerrainSettings())
  const site = { ...data.monument!, seed: 1 }
  const sampler = new HeightSampler({ ...data, monument: site, architectures: [] })
  const scene = new THREE.Scene(), world = createWorld(1.62)
  const now = vi.spyOn(day, 'dayNow').mockReturnValue(1_800_000_000)
  const monument = new Monument(scene, world, sampler)
  const stone = () => scene.getObjectByName('monument-structure') as THREE.Mesh
  const rings = () => stone().children as THREE.Mesh[]
  const pose = () => rings().map(r => r.matrix.clone())
  const disposed = vi.fn()
  try {
    const base = stone().matrix.clone(), start = pose()
    expect(start).toHaveLength(2)
    // A phase wrap must not make either band jump for one frame.
    now.mockReturnValue(1_800_000_000 - 1 / 60)
    monument.update(1 / 60)
    pose().forEach((matrix, i) => {
      const step = new THREE.Quaternion().setFromRotationMatrix(matrix)
        .angleTo(new THREE.Quaternion().setFromRotationMatrix(start[i]))
      expect(step).toBeGreaterThan(0)
      expect(step).toBeLessThan(0.05)
    })
    now.mockReturnValue(1_800_000_000)
    monument.update(1 / 60)
    const centre = new THREE.Vector3(...buildMonumentShape(site, -1).aperture!.c)
    const colliders = world.colliders.len()
    now.mockReturnValue(1_800_000_001)
    monument.update(0)
    expect(pose()).toEqual(start)
    monument.update(1 / 60)
    const moved = pose()
    expect(stone().matrix).toEqual(base)
    expect(world.colliders.len()).toBe(colliders)
    rings().forEach((ring, i) => {
      expect(ring.material).toBe(stone().material)
      expect(centre.clone().applyMatrix4(moved[i]).distanceTo(centre)).toBeLessThan(1e-5)
      expect(moved[i]).not.toEqual(start[i])
      expect(moved[i].elements[6]).not.toBeCloseTo(start[i].elements[6], 6)
      ring.geometry.addEventListener('dispose', disposed)
    })
    expect(moved[0]).not.toEqual(moved[1])
    monument.rebuild()
    expect(disposed).toHaveBeenCalledTimes(2)
    expect(pose()).toEqual(moved)
    for (const ring of rings()) ring.geometry.addEventListener('dispose', disposed)
  } finally {
    monument.dispose()
    world.free()
    now.mockRestore()
    applyPlanet('volcanic', 1)
  }
  expect(disposed).toHaveBeenCalledTimes(4)
  expect(scene.children).toHaveLength(0)
})
