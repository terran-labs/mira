import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { mrt, nodeObject, output } from 'three/tsl'
import { LEVELS, presetCell, type QualityLevel } from '../../src/core/quality'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { tyreMarkStrength } from '../../src/vehicles/effects/markParams'
import { tyreMarkAlpha } from '../../src/vehicles/effects/sprites'

it.each([['WGSL', T.WGSLNodeBuilder], ['GLSL', T.GLSLNodeBuilder]] as const)(
  '%s discards faded marks before writing colour or velocity on either water pass', (_, Builder) => {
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
          const shader = builder.fragmentShader
          const kill = shader.indexOf('discard;')
          expect(kill).toBeGreaterThan(0)
          const writes = shader.slice(kill)
          expect(writes).toMatch(/DiffuseColor\s*=\s*vec4(?:<f32>)?\(\s*0\.0, 0\.0, 0\.0,/)
          expect(shader.slice(0, kill)).toContain('v_positionWorld.y') // unbent water depth
          if (velocity) {
            expect(builder.vertexShader).toContain('vVelCur')
            expect(writes).toMatch(/\bm1\s*=\s*vec4(?:<f32>)?\([^;]*, 1\.0 \)/)
          }
        }
      }
    } finally { target.dispose(); batch.dispose() }
  },
)

function factor(id: T.BlendingSrcFactor | T.BlendingDstFactor | null, alpha: number): number {
  switch (id) {
    case T.ZeroFactor: return 0
    case T.OneFactor: return 1
    case T.SrcAlphaFactor: return alpha
    case T.OneMinusSrcAlphaFactor: return 1 - alpha
    default: throw new Error('Unexpected tyre mark blend factor ' + id)
  }
}

it.each(LEVELS.map((tier, index) => [tier.name, index as QualityLevel] as const))(
  '%s cannot brighten a coloured target or change its composited alpha', (_, level) => {
    const batch = new RibbonBatch(1, tyreMarkAlpha)
    try {
      const strength = Number(presetCell(tyreMarkStrength.def.id, level) ?? tyreMarkStrength.def.default)
      for (const { material: m } of [batch.mesh, batch.beyond]) {
        expect(m.blending).toBe(T.CustomBlending)
        expect([m.blendEquation, m.blendSrc, m.blendDst]).toEqual([T.AddEquation, T.SrcAlphaFactor, T.OneMinusSrcAlphaFactor])
        expect([m.blendEquationAlpha, m.blendSrcAlpha, m.blendDstAlpha]).toEqual([T.AddEquation, T.ZeroFactor, T.OneFactor])
        expect([m.fog, m.toneMapped, m.depthWrite]).toEqual([false, false, false])
        // In MRT compatibility mode even velocity uses the material blend, with source alpha one.
        for (const motion of [-.4, .25]) {
          expect(motion * factor(m.blendSrc, 1) + .1 * factor(m.blendDst, 1)).toBe(motion)
        }
        // Evaluate the actual factors with the compiled black source on dark, bright and HDR pixels.
        for (const exposure of [.1, 1, 8]) for (const alpha of [0, .35, 1]) {
          const ground = [.04, .3, 1.5].map(channel => channel * exposure * alpha)
          for (const coverage of [0, .0009, .0011, .25, .85]) {
            const a = Math.min(1, strength * coverage)
            const outAlpha = a * factor(m.blendSrcAlpha, a) + alpha * factor(m.blendDstAlpha, a)
            expect(outAlpha).toBe(alpha)
            for (const dst of ground) {
              const rgb = a <= .001 ? dst : 0 * factor(m.blendSrc, a) + dst * factor(m.blendDst, a)
              // Premultiplied composite over a bright background.
              expect(rgb + 1 - outAlpha).toBeLessThanOrEqual(dst + 1 - alpha)
              if (a > .001 && dst > 0) expect(rgb).toBeLessThan(dst)
            }
          }
        }
      }
    } finally { batch.dispose() }
  },
)
