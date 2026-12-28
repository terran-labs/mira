/**
 * Issue 1451, owner 27 December 2026, on the Mire: "Why do you have all the Meyer plants growing larger as
 * I drive towards them?"
 *
 * Bugs this catches: a tall kind of ground plant planted on the Mire that grows out of the ground as the
 * player drives up (it must stand at its full height and only narrow); one whose blade or stalk does not
 * name its foot, so it slides sideways over the ground while it opens; and a shader for them that no
 * device would build.
 */
import * as THREE from 'three/webgpu'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { FLORA } from '../../src/world/terrain/flora'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { GroundCover, coverHeights } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { unpackTrackFoot } from '../../src/world/terrain/swish'
import { validateShaderMesh } from '../lib/shaderScope'

const MIRE = 8

describe('tall ground plants stand at their full height while they come into reach', () => {
  it('plants nothing over half a metre on the Mire that shrinks with distance', () => {
    const heights = coverHeights(MIRE), layers = FLORA[MIRE].layers(100)
    expect(layers.some((l) => l.stands)).toBe(true)
    layers.forEach((spec, i) => {
      if (!spec.motes && heights[i].capped > 0.5) expect(spec.stands, `layer ${i}, ${heights[i].capped.toFixed(2)} m tall`).toBeDefined()
    })
  })

  it('opens every blade and stalk about its own middle', () => {
    for (const look of Object.keys(FLORA).map(Number)) for (const spec of FLORA[look].layers(100)) {
      if (!spec.stands) continue
      const g = spec.geometry, pos = g.getAttribute('position'), col = g.getAttribute('color'), shape = g.getAttribute('aShape')
      expect(col.itemSize, `look ${look}: blades with feet`).toBe(4)
      for (let i = 0; i < pos.count; i++) {
        // The axis the shader narrows to (coverMaterialFrom), at this vertex's height.
        const foot = unpackTrackFoot(col.getW(i)), away = Math.hypot(foot.x, foot.z)
        expect(away, `look ${look} vertex ${i}: a foot off the plant's middle`).toBeGreaterThan(0.01)
        const leaf = spec.stands === 'leaves' ? shape.getY(i) : 0
        const out = away + (pos.getX(i) * foot.x / away + pos.getZ(i) * foot.z / away - away) * leaf
        const off = Math.hypot(pos.getX(i) - foot.x / away * out, pos.getZ(i) - foot.z / away * out)
        // Half the widest thing that opens is a cap's 6 cm; a blade opened about the wrong line is off by its lean.
        expect(off, `look ${look} vertex ${i}`).toBeLessThan(0.07)
      }
    }
  })
})

describe('the shader for plants that stand', () => {
  let data: TerrainData
  beforeAll(() => {
    applyPlanet('swamp', 562949, { fresh: true, nameSeed: 1 })
    data = generateTerrain(562949, currentTerrainSettings())
  })
  afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))
  it.each([['merged', true], ['one draw a shape', false]] as const)('builds, %s', (_name, merge) => {
    const camera = new THREE.PerspectiveCamera(), start = data.layout.spawns[0]
    camera.position.set(start.x, 0, start.z)
    const cover = new GroundCover(new THREE.Scene(), new HeightSampler(data), camera, () => 1, null, undefined, merge)
    try {
      cover.setLevel(2)
      cover.update(1 / 60)
      const layers = (cover as unknown as { layers: { kind: string; allBatches: { mesh: THREE.Mesh }[] }[] }).layers.filter((l) => l.kind !== 'motes')
      const meshes = merge ? [cover.mergedDraw!.mesh] : layers.map((l) => l.allBatches[0].mesh)
      for (const mesh of meshes) expect(validateShaderMesh(mesh, { backends: merge ? ['wgsl'] : ['wgsl', 'glsl'] })).toEqual([])
    } finally { cover.dispose() }
  })
})
