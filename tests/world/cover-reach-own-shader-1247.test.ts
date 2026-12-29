// Where the low plants are not merged into one draw (WebGL 2), each layer's reach is a constant in its shader. The
// shader's name did not say so, and three gave every layer the first one's: plants ended at another layer's distance (#1247).
import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings } from '../../src/world/terrain/settings'
import { standInRenderer } from '../helpers/standInGpu'

it('gives layers of low plants that end at different distances a shader each', async () => {
  const gpu = await standInRenderer()
  const data = generateTerrain(7, { ...defaultTerrainSettings(), look: 0 })
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const cover = new GroundCover(scene, new HeightSampler(data), camera, () => 1, null, undefined, false)
  try {
    cover.setLevel(2)
    const pad = data.layout.spawns[0]
    camera.position.set(pad.x - pad.dirZ * 45, 0, pad.z + pad.dirX * 45)
    camera.updateMatrixWorld()
    // As the covered draw does it: every layer has something to draw.
    cover.prepareCoveredDraw()
    const meshes = [...cover.precompileMeshes()].filter(mesh => (mesh.material as THREE.Material).userData.reach !== undefined)
    for (const mesh of meshes) mesh.visible = true
    gpu.renderer.render(scene, camera)
    const reaches = new Set<number>(), names = new Set<string>(), byShader = new Map<unknown, Set<number>>()
    for (const mesh of meshes) {
      const reach = (mesh.material as THREE.Material).userData.reach as number, graphs = gpu.graphsOf(mesh)
      expect(graphs.size).toBeGreaterThan(0)
      reaches.add(reach)
      names.add((mesh.material as THREE.Material).customProgramCacheKey())
      for (const graph of graphs) byShader.set(graph, (byShader.get(graph) ?? new Set()).add(reach))
    }
    expect(reaches.size).toBeGreaterThan(1)
    expect(names.size, 'one name for each distance').toBe(reaches.size)
    for (const ends of byShader.values()) expect([...ends], 'metres at which plants on one shader should end').toHaveLength(1)
  } finally { cover.dispose() }
})
