/**
 * A cave's driving surface, made in tiles (#1130). The bugs this would catch:
 *  - a triangle lost or doubled in the cut, or a gap at a joint for a wheel to drop through;
 *  - half a cave solid, or the coarse surface and the full one solid together, while the tiles are made;
 *  - a freeze at the cave's mouth, because the coarse surface was not made on the way there;
 *  - tiles left behind, solid and unseen, when the vehicle leaves or another world is entered halfway;
 *  - tiles on two sides of the world when it wraps halfway.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { COARSE_TILE, SURFACE_TILE, type SurfaceMesh, cutSurfaceSteps } from '../../src/world/terrain/caves/caveSurface'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { drain } from '../../src/core/sliced'

let data: TerrainData, mesh: SurfaceMesh, tiles: SurfaceMesh[]
/** Tiles of the coarse surface. */
let coarse: number
beforeAll(async () => {
  await initPhysics()
  applyPlanet('volcanic', 3, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const all = generateTerrain(3, currentTerrainSettings())
  sealSeam(all)
  data = { ...all, caverns: [all.caverns![0]] }
  mesh = buildCavernVolume(data, data.caverns![0], 1).collider
  tiles = drain(cutSurfaceSteps(mesh))
  coarse = drain(cutSurfaceSteps(buildCavernVolume(data, data.caverns![0], 2).collider, COARSE_TILE)).length
})

const triangles = (m: SurfaceMesh): string[] => {
  const out: string[] = []
  for (let t = 0; t < m.indices.length; t += 3) out.push([0, 1, 2].map(k => { const i = m.indices[t + k] * 3; return `${m.vertices[i]},${m.vertices[i + 1]},${m.vertices[i + 2]}` }).join(' '))
  return out
}

describe('the cut', () => {
  it('has every triangle once, with its corners where they were', () => {
    expect(tiles.length).toBeGreaterThan(4)
    expect(tiles.flatMap(triangles).sort()).toEqual(triangles(mesh).sort())
  })

  it('gives a wheel and a ray the same ground at the joints as the whole surface', () => {
    const worlds = [[mesh], tiles].map(parts => {
      const w = createWorld(9.81)
      for (const p of parts) w.createCollider(RAPIER.ColliderDesc.trimesh(p.vertices, p.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
      w.step()
      return w
    })
    const wheel = new RAPIER.RoundCylinder(0.12, 0.42, 0.08), across = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 }, down = { x: 0, y: -1, z: 0 }
    let casts = 0
    for (let i = 0; i < mesh.vertices.length; i += 3) {
      const [x, y, z] = [mesh.vertices[i], mesh.vertices[i + 1], mesh.vertices[i + 2]]
      if (Math.min(...[x, z].map(v => Math.abs(v / SURFACE_TILE - Math.round(v / SURFACE_TILE)) * SURFACE_TILE)) > 0.6) continue
      const from = { x: x + 0.13, y: y + 1.3, z: z - 0.17 }
      const [a, b] = worlds.map(w => w.castShape(from, across, down, wheel, 0, 2.5, true)?.time_of_impact ?? -1)
      const [c, d] = worlds.map(w => w.castRay(new RAPIER.Ray(from, down), 3, true)?.timeOfImpact ?? -1)
      if (Math.abs(a - b) > 1e-3 || Math.abs(c - d) > 1e-3) throw new Error(`the ground differs at ${x}, ${y}, ${z}: wheel ${a} and ${b}, ray ${c} and ${d}`)
      if (a >= 0) casts++
    }
    expect(casts).toBeGreaterThan(200)
    for (const w of worlds) w.free()
  })
})

describe('making it', () => {
  function open() {
    const scene = new THREE.Scene(), world = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
    const caverns = new Caverns(scene, world, new HeightSampler(data), new THREE.PerspectiveCamera(), look, rock)
    const c = data.caverns![0], x = c.centreX + c.clearRadius + 20, z = c.centreZ
    const solid = () => { let n = 0; world.colliders.forEach(k => { if (k.isEnabled()) n++ }); return n }
    /** Up to the cave until a few tiles of its full detail are made and none of those is on. */
    const half = () => {
      for (let n = 0; world.colliders.len() < coarse + 3; n++) { caverns.syncColliders(x, z); expect(n).toBeLessThan(2000) }
      expect(caverns.hasPendingNearBuild).toBe(true)
      expect(solid()).toBe(coarse)
    }
    return { caverns, world, x, z, c, solid, half, close() { caverns.dispose(); const left = world.colliders.len(); rock.dispose(); look.dispose(); world.free(); return left } }
  }

  it('is never half solid, nor twice', () => {
    const w = open()
    let turns = 0
    do {
      w.caverns.syncColliders(w.x, w.z)
      w.world.step()
      if (w.caverns.nearBuiltCount === 0) expect(w.solid()).toBe(coarse)
    } while (w.caverns.hasPendingNearBuild && ++turns < 2000)
    expect(w.caverns.nearBuiltCount).toBe(1)
    expect(w.solid()).toBe(tiles.length)
    expect(w.world.colliders.len()).toBe(tiles.length)
    expect(w.close()).toBe(0)
  })

  it('makes the coarse surface on the way and only switches it on at the mouth', () => {
    const w = open(), away = w.c.centreX + w.c.clearRadius + 200
    let turns = 0
    while (w.world.colliders.len() < coarse && ++turns < 2000) {
      w.caverns.syncColliders(away, w.z)
      expect(w.solid()).toBe(0)
    }
    expect(w.world.colliders.len()).toBe(coarse)
    // Turning back leaves nothing, and it comes again.
    w.caverns.syncColliders(w.c.centreX + data.size / 2, w.c.centreZ + data.size / 2)
    expect(w.world.colliders.len()).toBe(0)
    while (w.world.colliders.len() < coarse && ++turns < 4000) w.caverns.syncColliders(away, w.z)
    const made = vi.spyOn(w.world, 'createCollider')
    w.caverns.syncColliders(w.x, w.z)
    expect(made).not.toHaveBeenCalled()
    expect(w.solid()).toBe(coarse)
    expect(w.caverns.solidCaves).toBe(1)
    expect(w.close()).toBe(0)
  })

  it('leaves no tile when the vehicle turns back halfway', () => {
    const w = open()
    w.half()
    w.caverns.syncColliders(w.c.centreX + data.size / 2, w.c.centreZ + data.size / 2)
    expect(w.world.colliders.len()).toBe(0)
    // And comes again.
    w.half()
    expect(w.close()).toBe(0)
  })

  it('leaves no tile when the world is replaced halfway', () => {
    const w = open()
    w.half()
    w.caverns.rebuild()
    expect(w.world.colliders.len()).toBe(0)
    expect(w.close()).toBe(0)
  })

  it('stands in one place when the world wraps halfway, and again when it is whole', () => {
    const w = open(), places = () => { const at = new Set<number>(); w.world.colliders.forEach(k => at.add(Math.round(k.translation().x - w.c.centreX))); return [...at] }
    w.half()
    w.caverns.syncColliders(w.x + data.size, w.z)
    expect(w.solid()).toBe(coarse)
    for (let n = 0; w.caverns.hasPendingNearBuild && n < 2000; n++) w.caverns.syncColliders(w.x + data.size, w.z)
    expect(w.solid()).toBe(tiles.length)
    expect(places()).toEqual([data.size])
    w.caverns.syncColliders(w.x, w.z)
    expect(places()).toEqual([0])
    expect(w.solid()).toBe(tiles.length)
    expect(w.close()).toBe(0)
  })

  it('is whole at once for a vehicle set down inside, also when half made', () => {
    for (const first of [false, true]) {
      const w = open()
      if (first) w.half()
      w.caverns.syncColliders(w.c.centreX, w.c.centreZ)
      expect(w.solid()).toBe(tiles.length)
      expect(w.world.colliders.len()).toBe(tiles.length)
      expect(w.close()).toBe(0)
    }
  })
})
