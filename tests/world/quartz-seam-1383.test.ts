import { expect, it } from 'vitest'
import { Raycaster, Vector3, Mesh, BufferGeometry, BufferAttribute, MeshBasicMaterial, DoubleSide } from 'three/webgpu'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { buildFindGeometry, planCaveFinds, reachesLane } from '../../src/world/terrain/caves/findGeometry'
import { floorAt, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { openQuartz } from '../../src/world/terrain/caves/formations/quartzPocket'

it('lets a driver see into the quartz seam without opening the tunnel to wheels', () => {
  const seed = 349433
  applyPlanet('alpine', seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('alpine') })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const c = data.caverns!.find(c => c.seed === -15848225)!
  const original = buildCavernVolume(data, c, nearVoxel(c))
  const finds = planCaveFinds(data, c, original)
  const wall = finds[0]
  const wx = wall.x + c.centreX, wz = wall.z + c.centreZ
  const { s } = toLocal(c, wx, wz, { s: 0, t: 0 })
  const y0 = floorAt(c, s) + 2.42
  // Simulate the spring's wet fan over the first site. The ordinary
  // placement rule must reject it before the study can cut the rock.
  const wet = { ...original, rock: { ...original.rock, springWet: new Float32Array([0, 0.7, 0.5]) } }
  const pool = { ...c.mineralPool!, fallX: wx, fallZ: wz, radius: 2 }
  const moved = planCaveFinds(data, { ...c, mineralPool: pool }, wet)
  expect(moved.length).toBeGreaterThan(0)
  expect(moved.every(f => Math.hypot(f.x - wall.x, f.z - wall.z) >= pool.radius + 3)).toBe(true)
  console.log('Old finds', finds.map(f => [f.family, f.size, f.colour, f.x, f.y, f.z]), 'seam height', y0)
  const front = new Vector3(wall.nx, 0, wall.nz).normalize()
  const material = new MeshBasicMaterial({ side: DoubleSide })
  function mesh(positions: Float32Array, indices: Uint32Array) {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(positions, 3))
    g.setIndex(new BufferAttribute(indices, 1))
    return new Mesh(g, material)
  }
  const { vertices, indices } = original.collider
  const nearby = []
  for (let i = 0; i < indices.length; i += 3) {
    const j = 3 * indices[i]
    if (Math.abs(vertices[j] - wall.x) < 6 && Math.abs(vertices[j + 1] - y0) < 4 && Math.abs(vertices[j + 2] - wall.z) < 6) {
      nearby.push(indices[i], indices[i + 1], indices[i + 2])
    }
  }
  const solid = mesh(vertices, new Uint32Array(nearby))
  for (const fine of [true, false]) {
    const v = { ...original }
    const pocket = openQuartz(data, c, v, fine)!
    expect(pocket).toBeDefined()
    expect(v.collider).toBe(original.collider)
    const old = buildFindGeometry(finds, fine ? 0 : 1)
    const change = (v.rock.indices.length - original.rock.indices.length) / 3
    expect(pocket.triangles + change).toBeLessThanOrEqual(fine ? 4000 : 1500)
    expect(pocket.positions.every(Number.isFinite)).toBe(true)
    expect(reachesLane(c, pocket)).toBe(false)
    const rock = mesh(v.rock.positions, v.rock.indices)
    const gems = mesh(pocket.positions, pocket.indices)
    const right = new Vector3(front.z, 0, -front.x)
    for (const [x, y, inside] of [[0.45, -0.08, true], [0.45, 1.05, false]] as const) {
      const eye = new Vector3(wall.x, y0 + y, wall.z).addScaledVector(right, x).addScaledVector(front, 4)
      const ray = new Raycaster(eye, front.clone().negate(), 0, 8)
      expect(ray.intersectObject(solid)[0]).toBeDefined()
      const visible = ray.intersectObjects([rock, gems])[0]
      expect(visible.object === gems).toBe(inside)
    }
    // Measure the tips against the original curved wall, not its tangent plane.
    const tips = new Map<string, Vector3>()
    for (let i = 0; i < pocket.positions.length; i += 3) {
      const p = new Vector3().fromArray(pocket.positions, i)
      const key = p.toArray().join(',')
      if (!tips.has(key)) tips.set(key, p)
    }
    const peaks = [...tips.values()].map(p => {
      const eye = p.clone().addScaledVector(front, 2)
      const hit = new Raycaster(eye, front.clone().negate(), 0, 4).intersectObject(solid)[0]
      return hit ? hit.distance - 2 : 0
    }).sort((a, b) => b - a)
    console.log({ fine, old: old.triangles, seam: pocket.triangles, change, peaks: peaks.slice(0, 5) })
    expect(peaks[1]).toBeGreaterThanOrEqual(0.3)
    expect(peaks[0]).toBeLessThanOrEqual(0.6)
    rock.geometry.dispose()
    gems.geometry.dispose()
  }
  solid.geometry.dispose()
  material.dispose()
}, 60_000)
