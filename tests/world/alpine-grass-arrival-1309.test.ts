import { type InstancedBufferGeometry, type Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const saved = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(saved)
  snapSeaLevel()
})

it('keeps nearby plants on a drive even when several layers cross a block together', () => {
  applyPlanet('alpine', 894493, { fresh: true, nameSeed: 1 })
  const data = sharedTerrain(894493, { ...currentTerrainSettings(), alpineRevision: 2, alpineGeomorph: 1, alpineRelief: 4 })
  const camera = new PerspectiveCamera(), scene = new Scene()
  const cover = new GroundCover(scene, new HeightSampler(data), camera, () => 1, null, undefined, false)
  const start = data.layout.spawns[0]
  // Inspect the batches as drawn. stats() would refresh their positions.
  const nearby = () => {
    const roots = new Set<string>()
    for (const m of scene.getObjectByName('groundcover')!.children as Mesh<InstancedBufferGeometry>[]) {
      const o = m.geometry.getAttribute('aOrigin')
      for (let i = 0; i < m.geometry.instanceCount; i++) {
        const x = o.getX(i), z = o.getZ(i)
        if (Math.hypot(x - camera.position.x, z - camera.position.z) < 12) roots.add(x + ',' + z)
      }
    }
    return roots
  }
  try {
    cover.setLevel(3, 6)
    camera.position.set(start.x, 0, start.z + 24)
    cover.sliceMs = Infinity
    cover.update()
    // A fixed cost between clock reads makes this independent of machine speed.
    let clock = performance.now()
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => clock += 0.012)
    try {
      cover.sliceMs = 0.6
      for (let i = 1; i <= 300; i++) {
        camera.position.z = start.z + 24 + 20 * i / 30
        cover.update(1 / 30)
      }
    } finally { timer.mockRestore() }
    const moving = nearby()
    cover.sliceMs = Infinity
    cover.update()
    cover.stats()
    expect(moving.size).toBeGreaterThan(0)
    expect(moving).toEqual(nearby())
  } finally { cover.dispose() }
})

// A late room welcome can put the first visible lens beside the deer after the
// last covered draw planted the pad. Both locations come from Alpine 373048.
it.each([3, 2, 0])('draws the final Alpine meadow on the first frame at quality %i', level => {
  applyPlanet('alpine', 373048, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  const sampler = new HeightSampler(sharedTerrain(373048, currentTerrainSettings()))
  const camera = new PerspectiveCamera()
  camera.position.set(-828, 23, 401)
  const cover = new GroundCover(new Scene(), sampler, camera, () => 1, null, undefined, true)
  try {
    cover.setLevel(level, 6)
    cover.sliceMs = 0
    cover.prepareCoveredDraw()
    // Game updates the ground cover before ChaseCamera and renders after both.
    cover.update()
    camera.position.set(498, 14, -665)
    cover.renderUpdate()
    if (level === 0) {
      expect(cover.mergedDraw?.mesh.visible ?? false).toBe(false)
      return
    }
    // Read the actual batches before stats(), which can refresh their draw lists.
    const vertices = cover.mergedDraw!.heldVertices
    const first = cover.stats()
    expect(first.settled).toBe(true)
    expect(first.near[first.names.indexOf('grass')]).toBeGreaterThan(0)
    expect(first.near.some((n, i) => first.names[i] === 'plants' && n > 0)).toBe(true)
    cover.update()
    cover.renderUpdate()
    expect(cover.mergedDraw!.heldVertices).toBe(vertices)
    expect(cover.stats().settled).toBe(true)
    // Once driving, large moves must still spread the work over frames.
    camera.position.set(-828, 23, 401)
    cover.update()
    cover.renderUpdate()
    expect(cover.stats().settled).toBe(false)
  } finally { cover.dispose() }
})
