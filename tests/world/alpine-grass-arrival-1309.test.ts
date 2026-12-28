import { PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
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
