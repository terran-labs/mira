import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { cameraPosition, float, max, positionWorld, vec3 } from 'three/tsl'
import { presetFor } from '../../src/core/quality'
import { CRYSTAL, SUN_GLINT_RANGE, sastrugi, snowSunGlint } from '../../src/world/terrain/sastrugi'
import { SNOW_SHARE, SNOW_TINT, useSubsurfaceLighting } from '../../src/world/terrain/surfaceLook'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('wind-carved snow (#1281) and sunlit microfacet glints (#1473)', () => {
  it('fades crystals while resolved and never cuts one off at a cell boundary', () => {
    // Crossing a cell edge must not make a lit dot jump to the next cell.
    expect(CRYSTAL.jitter + CRYSTAL.radius).toBeLessThan(0.5)
    expect(CRYSTAL.fadeStart).toBeGreaterThan(0)
    expect(CRYSTAL.fadeStart).toBeLessThan(CRYSTAL.fadeEnd)
    expect(CRYSTAL.fadeEnd).toBeLessThan(CRYSTAL.radius)
    expect(SUN_GLINT_RANGE.fadeStart).toBeLessThan(SUN_GLINT_RANGE.fadeEnd)
    expect(SUN_GLINT_RANGE.prismStart).toBeLessThan(SUN_GLINT_RANGE.prismEnd)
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

  it('compiles sunlit microfacet snow glints inside SubsurfaceLighting with zero extra textures or samplers', () => {
    const baseMat = new T.MeshStandardNodeMaterial()
    const baseMesh = new T.Mesh(new T.PlaneGeometry(), baseMat)
    const mat = new T.MeshStandardNodeMaterial()
    const mesh = new T.Mesh(new T.PlaneGeometry(), mat)
    const eye = cameraPosition.sub(positionWorld)
    const width = max(positionWorld.dFdx().length(), positionWorld.dFdy().length())
    const sunDir = vec3(0.4, 0.7, 0.5).normalize()
    const snow = sastrugi(positionWorld.xz, float(1), float(1), eye, eye.length(), width, positionWorld.x, positionWorld.z, float(1), true)
    const glint = snowSunGlint(positionWorld.xz, float(1), vec3(0, 1, 0), eye, sunDir, eye.length(), width)
    mat.colorNode = vec3(snow.x, snow.y, snow.w).mul(snow.z)
    useSubsurfaceLighting(mat, float(SNOW_SHARE), SNOW_TINT, true, undefined, glint)
    const sun = new T.DirectionalLight(0xffffff, 1)
    try {
      for (const [builder, lang] of [[T.WGSLNodeBuilder, 'wgsl'], [T.GLSLNodeBuilder, 'glsl']] as const) {
        const base = buildStages(baseMesh, builder, [sun])
        const { vertex, fragment } = buildStages(mesh, builder, [sun])
        expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
        const binding = lang === 'wgsl'
          ? /\bvar\s+\w+\s*:\s*(?:texture_|sampler)/g
          : /\buniform\s+(?:(?:lowp|mediump|highp)\s+)?[iu]?sampler/g
        const baseCount = [...base.fragment.matchAll(binding)].length
        const glintCount = [...fragment.matchAll(binding)].length
        expect(glintCount, `${lang} adds zero texture or sampler bindings`).toBe(baseCount)
      }
    } finally {
      baseMesh.geometry.dispose()
      baseMat.dispose()
      mesh.geometry.dispose()
      mat.dispose()
    }
  })

  it('gates terrain.snowSunGlints to Desktop High+ and Mobile Cinematic/Ultra', () => {
    expect(presetFor(0, 'desktop')['terrain.snowSunGlints']).toBe(0)
    expect(presetFor(1, 'desktop')['terrain.snowSunGlints']).toBe(0)
    expect(presetFor(2, 'desktop')['terrain.snowSunGlints']).toBe(0)
    expect(presetFor(3, 'desktop')['terrain.snowSunGlints']).toBe(1)
    expect(presetFor(4, 'desktop')['terrain.snowSunGlints']).toBe(1)
    expect(presetFor(5, 'desktop')['terrain.snowSunGlints']).toBe(1)
    expect(presetFor(0, 'mobile')['terrain.snowSunGlints']).toBe(0)
    expect(presetFor(1, 'mobile')['terrain.snowSunGlints']).toBe(0)
    expect(presetFor(2, 'mobile')['terrain.snowSunGlints']).toBe(0)
    expect(presetFor(3, 'mobile')['terrain.snowSunGlints']).toBe(0)
    expect(presetFor(4, 'mobile')['terrain.snowSunGlints']).toBe(1)
    expect(presetFor(5, 'mobile')['terrain.snowSunGlints']).toBe(1)
  })
})
