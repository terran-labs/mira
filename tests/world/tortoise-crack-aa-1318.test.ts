/**
 * Issue #1318: Lava tortoise emissive shell crack pre-filtering and temporal AA stability.
 *
 * Verifies:
 *  - `volcanicMaterials` compiles cleanly in both WGSL (WebGPU) and GLSL (WebGL 2) with zero scope errors,
 *    using screen-space `fwidth` pre-filtering and night exposure compensation without extra texture samplers.
 *  - Basalt tortoises keep ordinary Zero-MRT TAAU accumulation (`articulatedFauna === false`) so their
 *    emissive seams retain temporal AA on High, while fast-flapping cinder moths stay opted into #1307
 *    (`articulatedFauna === true`).
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { joint, randomStream, type Coat } from '../../src/world/creatures/worldFauna/sculpt'
import { basaltTortoise, cinderMoth, volcanicMaterials } from '../../src/world/creatures/volcanicFauna/models'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('lava tortoise shell crack AA and emissive pre-filtering (#1318)', () => {
  it('compiles volcanicMaterials cleanly in WGSL and GLSL with fwidth screen-space pre-filtering', () => {
    const palette = volcanicMaterials(false)
    const geom = new THREE.BoxGeometry(1, 1, 1)
    const count = geom.attributes.position.count
    const colors = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) { colors[i * 3] = 0.9; colors[i * 3 + 1] = 0.3; colors[i * 3 + 2] = 0.05 }
    geom.setAttribute('color', new THREE.BufferAttribute(colors, 3))
    const mesh = new THREE.Mesh(geom, palette.fur)
    try {
      const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      expect(wgsl.fragment).toMatch(/\bfwidth\s*\(/)

      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      expect(glsl.fragment).toMatch(/\bfwidth\s*\(/)
    } finally {
      geom.dispose()
      palette.dispose()
    }
  })

  it('keeps Zero-MRT TAAU temporal accumulation on basalt tortoises while preserving #1307 for cinder moths', () => {
    const top = new THREE.Group()
    const batch = new FaunaBatch()
    const palette = volcanicMaterials(false)
    const coat: Coat = { mobile: false, batch, palette, random: randomStream(1318) }
    const tortoiseRoot = joint(top, 'Basalt tortoise 1')
    const mothRoot = joint(top, 'Cinder moth 1')
    basaltTortoise(coat, tortoiseRoot, 0)
    cinderMoth(coat, mothRoot, 0)
    batch.build(top, palette.fur, palette.polished, false)
    try {
      const tortoiseMeshes = top.children.filter(
        (m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.name.startsWith('Basalt tortoise 1,'),
      )
      const mothMeshes = top.children.filter(
        (m): m is THREE.SkinnedMesh => m instanceof THREE.SkinnedMesh && m.name.startsWith('Cinder moth 1,'),
      )
      expect(tortoiseMeshes.length).toBeGreaterThan(0)
      expect(mothMeshes.length).toBeGreaterThan(0)
      expect(new Set(tortoiseMeshes.map(m => m.userData.articulatedFauna))).toEqual(new Set([false]))
      expect(new Set(mothMeshes.map(m => m.userData.articulatedFauna))).toEqual(new Set([true]))
    } finally {
      batch.dispose()
      palette.dispose()
    }
  })
})
