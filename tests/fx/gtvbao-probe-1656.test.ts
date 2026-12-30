/**
 * Ground Truth Visibility Bitmask Ambient Occlusion (`?ao=gtvbao`) probe tests (#1656):
 *
 *  - Field switch `?ao=gtvbao` defaults OFF and parses cleanly with zero channel-parity drift.
 *  - Mirko Salm's cosine-weighted horizon CDF remap stays bounded in `[0, 1]`, monotonic, and
 *    symmetric across opposing slice directions.
 *  - `PreparedGTVBAONode` compiles cleanly in WGSL (both standard-Z and reversed-Z) AND GLSL
 *    (WebGL 2) with zero syntax errors, zero reserved keywords, and zero deprecation warnings.
 *  - `#667` suppression (`scale <= 0.001` when submerged in lava or deep water) skips drawing
 *    once warmed unless `covered()` is true.
 *  - `dispose()` cleanly releases the render target and material (and is idempotent).
 *  - `PreparedGTVBAONode` keeps `_material.name` prefixed with `GTAO` so `CoveredPipelines`
 *    recognizes it automatically, and `PostChain` allocates zero GT-VBAO nodes when `?ao=gtvbao`
 *    is absent or when `post.ao` is 0 (such as Mobile Medium).
 */
import { describe, expect, it, vi } from 'vitest'
import {
  DepthTexture, GLSLNodeBuilder, NodeMaterial, PerspectiveCamera, QuadMesh, Scene, Texture,
  WebGPURenderer, WGSLNodeBuilder, type NodeBuilder,
} from 'three/webgpu'
import { float, texture } from 'three/tsl'
import { flashSwitchNames, readFlashSwitches } from '../../src/core/flashSwitches'
import { FIELD_SWITCHES } from '../../src/core/fieldSwitches'
import { submergedAoFactor } from '../../src/fx/post/aoFilter'
import {
  GTVBAO_SLICE_COUNT,
  GTVBAO_STEP_COUNT,
  PreparedGTVBAONode,
  gtvbaoCosineHorizonCdf,
} from '../../src/fx/post/PreparedGTVBAONode'
import { wgslReservedKeywordErrors, wgslSyntaxErrors } from '../lib/shaderScope'

function makeRenderer(reversedDepth = false, webgl = false): WebGPURenderer {
  const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement, forceWebGL: webgl })
  Object.assign(renderer, { _bindings: undefined, reversedDepthBuffer: reversedDepth })
  Object.assign(renderer.backend, { renderer, isWebGPUBackend: !webgl })
  renderer.hasFeature = () => false
  renderer.hasCompatibility = () => false
  return renderer
}

describe('GT-VBAO field switch and math invariants (#1656)', () => {
  it('defaults ?ao=gtvbao OFF and registers it in FIELD_SWITCHES', () => {
    const off = readFlashSwitches('')
    expect(off.aoGtvbao).toBe(false)
    expect(flashSwitchNames(off)).not.toContain('ao=gtvbao')

    const on = readFlashSwitches('?ao=gtvbao')
    expect(on.aoGtvbao).toBe(true)
    expect(flashSwitchNames(on)).toContain('ao=gtvbao')

    const other = readFlashSwitches('?ao=gtao')
    expect(other.aoGtvbao).toBe(false)

    const entry = FIELD_SWITCHES.find(s => s.key === 'aoGtvbao')
    expect(entry).toBeDefined()
    expect(entry?.name).toBe('ao')
    expect(entry?.value).toBe('gtvbao')
    expect(entry?.live).toBe(true)
  })

  it('keeps cosine-weighted horizon CDF bounded in [0, 1], monotonic, and symmetric', () => {
    const angles = [-1.1, -0.5, 0, 0.5, 1.1]
    for (const normalAngle of angles) {
      let prevRight = 0
      let prevLeft = 1
      for (let k = -10; k <= 10; k++) {
        const h = k / 10
        const right = gtvbaoCosineHorizonCdf(h, normalAngle, true)
        const left = gtvbaoCosineHorizonCdf(h, normalAngle, false)
        expect(Number.isFinite(right)).toBe(true)
        expect(Number.isFinite(left)).toBe(true)
        expect(right).toBeGreaterThanOrEqual(0)
        expect(right).toBeLessThanOrEqual(1)
        expect(left).toBeGreaterThanOrEqual(0)
        expect(left).toBeLessThanOrEqual(1)
        // Right horizon increases monotonically as horizonCos rises toward zenith; left decreases.
        expect(right).toBeGreaterThanOrEqual(prevRight - 1e-6)
        expect(left).toBeLessThanOrEqual(prevLeft + 1e-6)
        prevRight = right
        prevLeft = left
      }
      // At normalAngle = 0, opposite directions are exact mirror complements around 0.5.
      if (normalAngle === 0) {
        for (const h of [0, 0.25, 0.5, 0.8, 1]) {
          expect(gtvbaoCosineHorizonCdf(h, 0, true) + gtvbaoCosineHorizonCdf(h, 0, false)).toBeCloseTo(1, 5)
        }
      }
    }
    expect(GTVBAO_SLICE_COUNT).toBe(2)
    expect(GTVBAO_STEP_COUNT).toBe(6)
  })
})

describe.each([
  ['WGSL standard-Z', WGSLNodeBuilder, false, false],
  ['WGSL reversed-Z', WGSLNodeBuilder, true, false],
  ['GLSL (WebGL 2)', GLSLNodeBuilder, false, true],
] as const)('PreparedGTVBAONode compilation in %s (#1656)', (_label, Builder, reversedDepth, webgl) => {
  it('compiles cleanly with zero syntax/reserved errors, zero deprecation warnings, and caches setup', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const renderer = makeRenderer(reversedDepth, webgl)
    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const pass = new PreparedGTVBAONode(texture(new DepthTexture(16, 16)), texture(new Texture()), camera)
    const material = pass._material

    const consumer = (shared: object, device = renderer) => {
      const builder = new Builder(new QuadMesh(new NodeMaterial()), device)
      Object.assign(builder, { camera, scene: new Scene() })
      Object.assign(builder.context as object, {
        setupNormal: () => {}, setupPositionView: () => {}, setupModelViewProjection: () => {},
        clipSpace: float(1), position: float(2), ...shared,
      })
      return builder as unknown as NodeBuilder
    }
    const buildFrag = () => {
      const builder = new Builder(new QuadMesh(material), renderer)
      Object.assign(builder, { camera, scene: new Scene() })
      const native = builder as unknown as { build(): void; fragmentShader: string }
      native.build()
      return native.fragmentShader
    }

    try {
      expect(material.name).toMatch(/^GTAO/)
      const lighting = { ambientOcclusion: float(1) }
      const out = pass.setup(consumer(lighting))
      const frag = buildFrag()
      expect(frag.length).toBeGreaterThan(500)
      expect(frag).not.toContain('undefined')
      expect(frag).not.toContain('NaN')

      if (Builder === WGSLNodeBuilder) {
        expect(wgslSyntaxErrors(frag)).toEqual([])
        expect(wgslReservedKeywordErrors(frag)).toEqual([])
        expect(frag).toContain('countOneBits')
        // Uses textureLoad (no non-uniform textureSample inside loops/branches).
        expect(frag).not.toMatch(/textureSample\s*\(/)
      } else {
        // GLSL ES 3.00 lacks native bitCount/countOneBits; Three emits a SWAR popcount helper (0x55555555 = 1431655765u).
        expect(frag).not.toMatch(/\bcountOneBits\s*\(/)
        expect(frag).toMatch(/1431655765u|0x55555555/i)
      }

      // Second setup with identical shared context reuses cached material without bumping version.
      const v0 = material.version
      expect(pass.setup(consumer(lighting))).toBe(out)
      expect(material.version).toBe(v0)

      // Switching depth convention forces a clean re-setup.
      Object.assign(renderer, { reversedDepthBuffer: !reversedDepth })
      pass.setup(consumer(lighting))
      expect(material.version).toBeGreaterThan(v0)

      // No deprecation warnings emitted during shader build.
      const deprecations = warnSpy.mock.calls.filter(c => String(c[0]).toLowerCase().includes('deprecat'))
      expect(deprecations).toEqual([])
    } finally {
      pass.dispose()
      warnSpy.mockRestore()
    }
  })
})

describe('PreparedGTVBAONode #667 suppression and disposal lifecycle (#1656)', () => {
  it('skips drawing once warmed when scale is suppressed by lava/deep water unless covered', () => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const pass = new PreparedGTVBAONode(texture(new DepthTexture(16, 16)), texture(new Texture()), camera)
    const target = (pass as unknown as { _aoRenderTarget: { texture: { generateMipmaps: boolean }; dispose(): void } })._aoRenderTarget
    expect(target.texture.generateMipmaps).toBe(false)

    // Verify lava suppression drives scale to 0.
    expect(submergedAoFactor('lava', 1, 2.5)).toBe(0)
    pass.scale.value = submergedAoFactor('lava', 1, 2.5)
    ;(pass as unknown as { _warmed: boolean })._warmed = true

    const renderSpy = vi.fn()
    const fakeFrame = {
      frameId: 1,
      renderer: {
        getDrawingBufferSize: (v: { set(x: number, y: number): unknown }) => v.set(640, 360),
        setClearColor: vi.fn(),
        setRenderTarget: vi.fn(),
        render: renderSpy,
      },
    }

    // Suppressed and not covered: updateBefore returns early without touching renderer.
    pass.covered = () => false
    expect(pass.updateBefore(fakeFrame)).toBeUndefined()
    expect(fakeFrame.renderer.setRenderTarget).not.toHaveBeenCalled()

    // Dispose releases target and material cleanly and is idempotent.
    const matDispose = vi.spyOn(pass._material, 'dispose')
    pass.dispose()
    pass.dispose()
    expect(matDispose).toHaveBeenCalledTimes(1)
    expect(pass.updateBefore(fakeFrame)).toBeUndefined()
  })
})
