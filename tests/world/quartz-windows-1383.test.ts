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
import { buildFindGeometry, planCaveFinds } from '../../src/world/terrain/caves/findGeometry'
import { openQuartz } from '../../src/world/terrain/caves/formations/quartzPocket'

it('lets a driver see into both quartz windows without opening the tunnel to wheels', () => {
  const seed = 349433
  applyPlanet('alpine', seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('alpine') })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const c = data.caverns!.find(c => c.kind === 'through-tunnel' && c.bend > 10)!
  const original = buildCavernVolume(data, c, nearVoxel(c))
  const finds = planCaveFinds(data, c, original)
  const wall = finds[0]
  const front = new Vector3(wall.nx, 0, wall.nz).normalize()
  const material = new MeshBasicMaterial({ side: DoubleSide })
  function mesh(positions: Float32Array, indices: Uint32Array) {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(positions, 3))
    g.setIndex(new BufferAttribute(indices, 1))
    return new Mesh(g, material)
  }
  const solid = mesh(original.collider.vertices, original.collider.indices)
  for (const fine of [true, false]) {
    const v = { ...original }
    const pocket = openQuartz(data, c, v, fine)!
    expect(pocket).toBeDefined()
    expect(v.collider).toBe(original.collider)
    const other = buildFindGeometry(finds.slice(1), fine ? 0 : 1)
    const added = pocket.triangles - other.triangles + (v.rock.indices.length - original.rock.indices.length) / 3
    expect(added).toBeLessThanOrEqual(fine ? 3000 : 1200)
    expect(pocket.positions.every(Number.isFinite)).toBe(true)
    const rock = mesh(v.rock.positions, v.rock.indices)
    const gems = mesh(pocket.positions, pocket.indices)
    // Shoot through the middle of each break, then at the uncut bridge.
    for (const [x, y, window] of [[-0.45, -0.18, true], [1, 0.24, true], [-0.05, 0, false]] as const) {
      const eye = new Vector3(wall.x, wall.y + 1.08 + y, wall.z)
        .addScaledVector(new Vector3(front.z, 0, -front.x), x).addScaledVector(front, 4)
      const ray = new Raycaster(eye, front.clone().negate(), 0, 8)
      const hit = ray.intersectObject(solid)[0]
      expect(hit).toBeDefined()
      const visible = ray.intersectObjects([rock, gems])[0]
      expect(visible.object === gems).toBe(window)
      if (window) expect(visible.distance).toBeGreaterThan(hit.distance)
    }
    rock.geometry.dispose()
    gems.geometry.dispose()
  }
  solid.geometry.dispose()
  material.dispose()
}, 60_000)
