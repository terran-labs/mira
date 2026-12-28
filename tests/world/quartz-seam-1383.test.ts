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
import { centreline, chamberCentreS, floorAt, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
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
  // Simulate the spring's wet fan over the first site. The ordinary
  // placement rule must reject it before the study can cut the rock.
  const wet = { ...original, rock: { ...original.rock, springWet: new Float32Array([0, 0.7, 0.5]) } }
  const pool = { ...c.mineralPool!, fallX: wx, fallZ: wz, radius: 2 }
  const moved = planCaveFinds(data, { ...c, mineralPool: pool }, wet)
  expect(moved.length).toBeGreaterThan(0)
  expect(moved.every(f => Math.hypot(f.x - wall.x, f.z - wall.z) >= pool.radius + 3)).toBe(true)
  const cs = chamberCentreS(c)
  const centre = toWorld(c, cs, centreline(c, cs), { x: 0, z: 0 })
  const material = new MeshBasicMaterial({ side: DoubleSide })
  function mesh(positions: Float32Array, indices: Uint32Array) {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(positions, 3))
    g.setIndex(new BufferAttribute(indices, 1))
    return new Mesh(g, material)
  }
  const { vertices, indices } = original.collider
  const solid = mesh(vertices, indices)
  let first: Vector3 | undefined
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
    // Read the root and the two ends from the seam cut at this detail.
    const base = original.rock.positions.length / 3
    const n = (v.rock.positions.length / 3 - base) / 2
    const at = (i: number) => new Vector3().fromArray(v.rock.positions, (base + i) * 3)
    const middle = at(n / 4).lerp(at(3 * n / 4), 0.5)
    if (first) expect(middle.distanceTo(first)).toBeLessThan(0.1)
    first = middle
    const front = new Vector3(centre.x - c.centreX - middle.x, 0, centre.z - c.centreZ - middle.z).normalize()
    for (const [y, inside] of [[0, true], [3, false]] as const) {
      const eye = middle.clone().addScaledVector(front, 5)
      eye.y += y
      const ray = new Raycaster(eye, front.clone().negate(), 0, 10)
      expect(ray.intersectObject(solid)[0]).toBeDefined()
      const visible = ray.intersectObjects([rock, gems])[0]
      expect(visible.object === gems).toBe(inside)
    }
    const heights = [at(0), at(n / 2)].map(p => {
      const loc = toLocal(c, p.x + c.centreX, p.z + c.centreZ, { s: 0, t: 0 })
      return p.y - floorAt(c, loc.s)
    })
    console.log({ fine, old: old.triangles, seam: pocket.triangles, change, heights, middle: middle.toArray() })
    expect(heights[0]).toBeGreaterThan(1)
    expect(heights[1]).toBeGreaterThanOrEqual(8)
    expect(heights[1]).toBeLessThanOrEqual(11)
    rock.geometry.dispose()
    gems.geometry.dispose()
  }
  solid.geometry.dispose()
  material.dispose()
}, 60_000)
