/**
 * A cave's driving surface, made in tiles (#1130). The bugs this would catch:
 *  - a triangle lost or doubled in the cut, or a gap at a joint for a wheel to drop through;
 *  - half a cave solid, or the coarse surface and the full one solid together, while the tiles are made;
 *  - a freeze at the cave's mouth, because the coarse surface was not made on the way there;
 *  - tiles left behind, solid and unseen, when the vehicle leaves or another world is entered halfway;
 *  - tiles on two sides of the world when it wraps halfway;
 *  - a freeze for a jet that is inside before the tiles are made, because they were begun in the ring or
 *    another cave's came first;
 *  - a player circling at the edge of a cave's range who pays for its tiles on every turn, or a phone
 *    that holds the tiles of every cave they passed;
 *  - with four caves finished, a fifth and one of them that throw each other out in turns, each built anew
 *    each time, or a fifth that is still not there when the vehicle drives in.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { Caverns, HELD_CAP, NEAR_LRU_CAP, NON_URGENT_SLICE_BUDGET_MS } from '../../src/world/terrain/caves/Caverns'
import type { CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import type { WorkerCaves } from '../../src/world/terrain/caves/caveWorkerClient'
import { COARSE_TILE, SURFACE_TILE, type SurfaceMesh, cutSurfaceSteps } from '../../src/world/terrain/caves/caveSurface'
import { type CavernVolume, buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import type { TerrainData } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { drain } from '../../src/core/sliced'

let data: TerrainData, mesh: SurfaceMesh, tiles: SurfaceMesh[]
/** Tiles of the coarse surface. */
let coarse: number
beforeAll(async () => {
  await initPhysics()
  applyPlanet('volcanic', 3, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const all = sharedTerrain(3, currentTerrainSettings(), { sealed: true })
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

  it('stops after a costly tile across physics substeps, but finishes the surface immediately on approach (#1413)', () => {
    const w = open(), away = w.c.centreX + w.c.clearRadius + 200
    const create = w.world.createCollider.bind(w.world)
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const made = vi.spyOn(w.world, 'createCollider').mockImplementation((...args) => {
      now += NON_URGENT_SLICE_BUDGET_MS
      return create(...args)
    })
    try {
      for (let frame = 0; frame < 2; frame++) {
        w.caverns.update()
        for (let tick = 0; tick < 4; tick++) w.caverns.syncColliders(away, w.z)
      }
      expect(made).toHaveBeenCalledTimes(1)
      expect(w.solid()).toBe(0)
      w.caverns.syncColliders(w.x, w.z)
      expect(w.solid()).toBe(coarse)
      expect(w.world.colliders.len()).toBe(coarse)
    } finally {
      clock.mockRestore()
      made.mockRestore()
      w.close()
    }
  })

  it('protects a moving bot on the very next step while the player is parked (#1413)', () => {
    const w = open(), away = w.c.centreX + data.size / 2
    try {
      const bot = w.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(away, 0, w.z))
      w.caverns.syncColliders(away, w.z, [bot])
      expect(w.solid()).toBe(0)
      bot.setTranslation({ x: w.x, y: 0, z: w.z }, true)
      w.caverns.syncColliders(away, w.z, [bot])
      expect(w.solid()).toBe(coarse)
    } finally { w.close() }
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

describe('with a worker that answers at once', () => {
  /** The cave, and others like it this far from it, of this radius if one is given. */
  function open(others: { x: number; z?: number; r?: number }[] = [], clipmap = false) {
    const c = data.caverns![0], caves: CavernPlacement[] = [c, ...others.map(({ x, z = 0, r = c.clearRadius }) => ({ ...c, x: c.x + x, z: c.z + z, centreX: c.centreX + x, centreZ: c.centreZ + z, clearRadius: r }))]
    const volumes = [1, 2].map(voxel => buildCavernVolume(data, c, voxel as 1 | 2)), here = new Set<CavernPlacement>()
    const worker = {
      take: (): CavernVolume => volumes[1], expects: () => false, close() {},
      wantFull(_: TerrainData, ...wanted: (CavernPlacement | null)[]) { here.clear(); for (const w of wanted) if (w) here.add(w) },
      hasFull: (_: TerrainData, w: CavernPlacement) => here.has(w), expectsFull: () => true,
      takeFull: (_: TerrainData, w: CavernPlacement) => here.delete(w) ? volumes[0] : undefined,
    }
    const scene = new THREE.Scene(), world = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
    const sampler = new HeightSampler({ ...data, caverns: caves })
    const caverns = new Caverns(scene, world, sampler, new THREE.PerspectiveCamera(), look, rock, true, false, () => clipmap ? look.material : null, true)
    caverns.fromWorker = worker as unknown as WorkerCaves
    caverns.rebuild()
    const colliders = (cave: number) => { let n = 0; world.colliders.forEach(k => { if (Math.hypot(k.translation().x - caves[cave].centreX, k.translation().z - caves[cave].centreZ) < 1) n++ }); return n }
    /** The vehicle `out` metres from the first cave's edge, coming along x. */
    const at = (out: number, turns = 1) => { for (let i = 0; i < turns; i++) caverns.syncColliders(c.centreX + c.clearRadius + out, c.centreZ) }
    const solid = () => { let n = 0; world.colliders.forEach(k => { if (k.isEnabled()) n++ }); return n }
    const whole = () => (caverns as unknown as { entries: { placement: CavernPlacement; near: unknown }[] }).entries.filter(e => e.near).map(e => caves.indexOf(e.placement)).sort()
    return { c, caverns, sampler, world, at, colliders, solid, whole, close() { caverns.dispose(); const left = world.colliders.len(); rock.dispose(); look.dispose(); world.free(); return left } }
  }

  it('spreads expensive terrain sampling across frames even when the worker returns the entire mesh (#1413)', () => {
    const w = open([], true)
    const height = w.sampler.heightAt.bind(w.sampler)
    let now = 0, samplingFrames = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const samples = vi.spyOn(w.sampler, 'heightAt').mockImplementation((...args) => {
      now += NON_URGENT_SLICE_BUDGET_MS
      return height(...args)
    })
    try {
      for (let frame = 0; frame < 400 && !w.caverns.nearBuiltCount; frame++) {
        w.caverns.update()
        samples.mockClear()
        w.at(100, 4)
        if (samples.mock.calls.length) samplingFrames++
      }
      expect(samplingFrames).toBeGreaterThan(1)
      expect(w.solid()).toBe(tiles.length)
    } finally {
      clock.mockRestore()
      samples.mockRestore()
      w.close()
    }
  })

  it('starts when the worker has answered, and is all there but off when the vehicle comes into the ring', () => {
    const w = open()
    w.at(510); w.at(490); w.at(480, 200)
    expect(w.colliders(0)).toBe(tiles.length)
    expect(w.solid()).toBe(0)
    w.at(400); w.at(320); w.at(270)
    const made = vi.spyOn(w.world, 'createCollider')
    w.at(270, 200)
    expect(made).toHaveBeenCalledTimes(coarse)
    expect(w.caverns.nearBuiltCount).toBe(1)
    expect(w.solid()).toBe(tiles.length)
    expect(w.world.colliders.len()).toBe(tiles.length)
    expect(w.close()).toBe(0)
  })

  it('makes no tile twice for a vehicle going to and fro over either edge, and leaves none once it is gone', () => {
    const w = open()
    w.at(510); w.at(490); w.at(480, 200)
    const made = vi.spyOn(w.world, 'createCollider'), gone = vi.spyOn(w.world, 'removeCollider')
    for (let i = 0; i < 20; i++) { w.at(530, 3); w.at(480, 3) }
    expect(made).not.toHaveBeenCalled()
    expect(gone).not.toHaveBeenCalled()
    // In and out of the ring, too briefly for the cave to be finished there.
    w.at(400); w.at(300)
    for (let i = 0; i < 20; i++) { w.at(275); w.at(330) }
    expect(made.mock.calls.length).toBeLessThanOrEqual(coarse)
    // Out of the ring for good, then of everything.
    w.at(350); w.at(440)
    expect(w.solid()).toBe(w.caverns.nearBuiltCount ? tiles.length : 0)
    if (!w.caverns.nearBuiltCount) {
      expect(w.colliders(0)).toBe(tiles.length)
      w.at(530); w.at(610)
      expect(w.world.colliders.len()).toBe(0)
    }
    expect(w.close()).toBe(0)
  })

  it('makes those of the cave reached first, and keeps no more than its share', () => {
    // Two more behind the first, and one in front of it: that one is reached first.
    const w = open([{ x: -40 }, { x: -80 }, { x: 60 }])
    w.at(490); w.at(420)
    for (let i = 0; w.colliders(3) < tiles.length; i++) {
      w.at(420)
      expect(w.colliders(0) + w.colliders(1) + w.colliders(2)).toBe(0)
      expect(i).toBeLessThan(200)
    }
    w.at(410, 400)
    expect(w.colliders(0)).toBe(tiles.length)
    expect([0, 1, 2, 3].filter(k => w.colliders(k) > 0).length).toBeLessThanOrEqual(HELD_CAP)
    expect(w.solid()).toBe(0)
    expect(w.close()).toBe(0)
  })

  it('does not let two caves take turns at the last place', () => {
    // Between the large cave and a small one, 260 to 320 m from the edge of either, with three more close by.
    const { clearRadius: R } = data.caverns![0], x = R + 290
    const w = open([{ x: R + 610, r: 30 }, { x, z: 130, r: 30 }, { x, z: -130, r: 30 }, { x, z: 160, r: 30 }])
    w.at(290, 600)
    for (const out of [260, 320, 260]) w.at(out, 400)
    const whole = w.whole()
    expect(whole).toHaveLength(NEAR_LRU_CAP)
    const made = vi.spyOn(w.world, 'createCollider'), gone = vi.spyOn(w.world, 'removeCollider')
    for (let i = 0; i < 6; i++) for (const out of [320, 260]) w.at(out, 200)
    expect(w.whole()).toEqual(whole)
    expect(made).not.toHaveBeenCalled()
    expect(gone).not.toHaveBeenCalled()
    expect(w.close()).toBe(0)
  })

  it('gives the cave about to be entered the place of the one farthest from its edge', () => {
    // Four small ones to the sides, and the large one ahead.
    const { clearRadius: R } = data.caverns![0], x = R + 270
    const w = open([130, -130, 180, -190].map(z => ({ x, z, r: 30 })))
    w.at(350, 1500)
    expect(w.whole()).toEqual([1, 2, 3, 4])
    for (let out = 340; out >= 60; out -= 10) {
      w.at(out, 20)
      expect(w.whole()).toEqual([1, 2, 3, 4])
    }
    // Everything it needs lies ready meanwhile.
    expect(w.colliders(0)).toBe(coarse + tiles.length)
    w.at(50, 20)
    expect(w.whole()).toEqual([0, 1, 2, 3])
    expect(w.caverns.solidCaves).toBe(NEAR_LRU_CAP)
    expect(w.close()).toBe(0)
  })
})
