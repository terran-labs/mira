import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { cameraPosition, float, max, positionWorld, vec3 } from 'three/tsl'
import { CRYSTAL, sastrugi } from '../../src/world/terrain/sastrugi'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('wind-carved snow (#1281)', () => {
  it('fades crystals while resolved and never cuts one off at a cell boundary', () => {
    // Crossing a cell edge must not make a lit dot jump to the next cell.
    expect(CRYSTAL.jitter + CRYSTAL.radius).toBeLessThan(0.5)
    expect(CRYSTAL.fadeStart).toBeGreaterThan(0)
    expect(CRYSTAL.fadeStart).toBeLessThan(CRYSTAL.fadeEnd)
    expect(CRYSTAL.fadeEnd).toBeLessThan(CRYSTAL.radius)
  })

  it('adds no texture bindings to the ground on either renderer', () => {
    const mat = new T.MeshBasicNodeMaterial()
    const mesh = new T.Mesh(new T.PlaneGeometry(), mat)
    const eye = cameraPosition.sub(positionWorld)
    const width = max(positionWorld.dFdx().length(), positionWorld.dFdy().length())
    const snow = sastrugi(positionWorld.xz, float(1), float(1), eye, eye.length(), width, positionWorld.x, positionWorld.z, float(1))
    mat.colorNode = vec3(snow.x, snow.y, snow.w).mul(snow.z)
    try {
      for (const [builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const { vertex, fragment } = buildStages(mesh, builder)
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
        // GLSL emits default sampler precision even when the shader binds nothing.
        const binding = lang === 'wgsl'
          ? /\bvar\s+\w+\s*:\s*(?:texture_|sampler)/
          : /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[iu]?sampler/
        expect(fragment).not.toMatch(binding)
      }
    } finally {
      mesh.geometry.dispose()
      mat.dispose()
    }
  })
})
