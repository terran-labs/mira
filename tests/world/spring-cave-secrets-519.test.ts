import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('cave rock shader (#519)', () => {
  it('compiles caveRock magma-only shader cleanly in WGSL and GLSL without cyan spring emissive (#660)', () => {
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const geom = new THREE.BoxGeometry(1, 1, 1)
    const count = geom.getAttribute('position').count
    geom.setAttribute('cavernData', new THREE.BufferAttribute(new Float32Array(count * 4), 4))
    const mesh = new THREE.Mesh(geom, rock.material)
    try {
      const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      expect(wgsl.fragment).not.toContain('0.16, 0.88')
      expect(wgsl.fragment).not.toContain('1.05')
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      expect(glsl.fragment).not.toContain('0.16, 0.88')
      expect(glsl.fragment).not.toContain('1.05')
    } finally {
      geom.dispose()
      rock.dispose()
      look.dispose()
    }
  })
})
