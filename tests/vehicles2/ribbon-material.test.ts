import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { mrt, nodeObject, output } from 'three/tsl'
import { LEVELS, presetCell, type QualityLevel } from '../../src/core/quality'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { tyreMarkStrength } from '../../src/vehicles/effects/markParams'
import { tyreMarkAlpha } from '../../src/vehicles/effects/sprites'
import { shaderScopeErrors } from '../lib/shaderScope'

it.each([['WGSL', 'wgsl', T.WGSLNodeBuilder], ['GLSL', 'glsl', T.GLSLNodeBuilder]] as const)(
  '%s discards faded marks before writing colour or velocity on either water pass', (_, lang, Builder) => {
    const batch = new RibbonBatch(4, tyreMarkAlpha)
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    // Generate the actual shaders without a device or a cache of GPU bind groups.
    Object.assign(renderer, { _bindings: undefined })
    renderer.hasFeature = () => false
    const target = new T.RenderTarget(8, 8, { count: 2 })
    target.textures[0].name = 'output'
    target.textures[1].name = 'velocity'
    try {
      for (const mesh of [batch.mesh, batch.beyond]) {
        expect(mesh.material).toHaveProperty('curved', true)
        for (const velocity of [false, true]) {
          renderer.setRenderTarget(velocity ? target : null)
          renderer.setMRT(velocity ? mrt({ output, velocity: nodeObject(new CurvedVelocity()) }) : null)
          // r187's type declarations omit the generated shader strings and build method.
          const builder = new Builder(mesh, renderer) as unknown as {
            camera: T.Camera; scene: T.Scene; build(): void; fragmentShader: string; vertexShader: string
          }
          builder.camera = new T.PerspectiveCamera()
          builder.scene = new T.Scene()
          builder.build()
          expect(shaderScopeErrors(builder.vertexShader, builder.fragmentShader, lang)).toEqual([])
          const shader = builder.fragmentShader
          const kill = shader.indexOf('discard;')
          expect(kill).toBeGreaterThan(0)
          const writes = shader.slice(kill)
          // The share of light taken from each channel, alpha one (out = dst x (1 - src), RibbonBatch).
          expect(writes).toMatch(/DiffuseColor\s*=\s*vec4(?:<f32>)?\([^;]*,\s*1\.0\s*\)/)
          expect(shader.slice(0, kill)).toContain('v_positionWorld.y') // unbent water depth
          // Where the pass writes velocity, the mark writes zero, which the blend turns into the
          // ground's own velocity (dst x (1 - 0)).
          if (velocity) expect(writes).toMatch(/\bm1\s*=\s*vec4(?:<f32>)?\(\s*0\.0,\s*0\.0,\s*0\.0,\s*1\.0\s*\)/)
        }
      }
    } finally { target.dispose(); batch.dispose() }
  },
)

/** A blend factor for one channel: `src` the shader's output channel, `alpha` its alpha. */
function factor(id: T.BlendingSrcFactor | T.BlendingDstFactor | null, src: number, alpha: number): number {
  switch (id) {
    case T.ZeroFactor: return 0
    case T.OneFactor: return 1
    case T.SrcAlphaFactor: return alpha
    case T.OneMinusSrcAlphaFactor: return 1 - alpha
    case T.SrcColorFactor: return src
    case T.OneMinusSrcColorFactor: return 1 - src
    default: throw new Error('Unexpected tyre mark blend factor ' + id)
  }
}

it.each(LEVELS.map((tier, index) => [tier.name, index as QualityLevel] as const))(
  '%s cannot brighten a coloured target, change its composited alpha or disturb velocity', (_, level) => {
    const batch = new RibbonBatch(1, tyreMarkAlpha)
    try {
      const strength = Number(presetCell(tyreMarkStrength.def.id, level) ?? tyreMarkStrength.def.default)
      for (const { material: m } of [batch.mesh, batch.beyond]) {
        expect(m.blending).toBe(T.CustomBlending)
        expect([m.blendEquationAlpha, m.blendSrcAlpha, m.blendDstAlpha]).toEqual([T.AddEquation, T.ZeroFactor, T.OneFactor])
        expect([m.fog, m.toneMapped, m.depthWrite]).toEqual([false, false, false])
        const blend = (src: number, a: number, dst: number) => src * factor(m.blendSrc, src, a) + dst * factor(m.blendDst, src, a)
        // Where velocity shares the material blend, the mark's zero leaves the ground's velocity.
        for (const motion of [-.4, .1, .25]) expect(blend(0, 1, motion)).toBe(motion)
        // Every channel's share taken, on dark, bright and HDR pixels: never brighter, alpha kept.
        for (const exposure of [.1, 1, 8]) for (const alpha of [0, .35, 1]) {
          const ground = [.04, .3, 1.5].map(channel => channel * exposure * alpha)
          for (const coverage of [0, .0009, .0011, .25, .85]) for (const cast of [1, .9, .6]) {
            const take = Math.min(1, strength * coverage) * cast
            const outAlpha = 1 * factor(m.blendSrcAlpha, take, 1) + alpha * factor(m.blendDstAlpha, take, 1)
            expect(outAlpha).toBe(alpha)
            for (const dst of ground) {
              const rgb = take <= .001 ? dst : blend(take, 1, dst)
              expect(rgb + 1 - outAlpha).toBeLessThanOrEqual(dst + 1 - alpha)
              if (take > .001 && dst > 0) expect(rgb).toBeLessThan(dst)
              // As shipped, an even shade: the same as the old dst x (1 - coverage).
              if (cast === 1) expect(rgb).toBeCloseTo(take <= .001 ? dst : dst * (1 - take), 12)
            }
          }
        }
      }
    } finally { batch.dispose() }
  },
)
