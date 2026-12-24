import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, normalWorld, positionWorld, vec3 } from 'three/tsl'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { basaltFlow } from '../../src/world/terrain/basaltFlow'
import { bedStateFn } from '../../src/world/terrain/bedBreakup'

// A missing input, divergent derivative or extra binding here can stop the
// entire terrain pipeline from compiling on a phone.
for (const mobile of [true, false]) {
  it('draws basalt with the shared bed state and no additional reads on ' + (mobile ? 'phone' : 'desktop'), () => {
    const geometry = new THREE.PlaneGeometry()
    const material = new THREE.MeshStandardNodeMaterial()
    const mesh = new THREE.Mesh(geometry, material)
    try {
      const bed = positionWorld.y.mul(0.5)
      const state = bedStateFn(bed, positionWorld, float(2), float(1), float(0))
      const color = vec3(state.x, state.y, state.z)
      const roughness = float(0.78)
      const result = basaltFlow({
        bed, packageIndex: state.x, massive: state.y, thickness: state.z,
        position: positionWorld, normal: normalWorld, color, roughness, mobile, foot: float(0.01),
      })
      for (const [lang, builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
        material.colorNode = color
        material.roughnessNode = roughness
        material.normalNode = normalWorld
        const baseline = buildStages(mesh, builder).fragment
        material.colorNode = result.color
        material.roughnessNode = result.roughness
        material.normalNode = normalWorld.add(result.tilt).normalize()
        const { vertex, fragment } = buildStages(mesh, builder)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
        const reads = (s: string) => s.match(/\b(?:texture\w*|dFdx|dFdy|dpdx|dpdy|fwidth)\s*\(/g) ?? []
        expect(reads(fragment)).toEqual(reads(baseline))
        console.log(mobile ? 'phone' : 'desktop', lang, 'isolated fragment bytes', baseline.length, fragment.length, 'delta', fragment.length - baseline.length)
      }
    } finally {
      geometry.dispose()
      material.dispose()
    }
  })
}
