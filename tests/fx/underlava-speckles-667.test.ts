/**
 * Under-lava screen-space speckle and static screen-locked dither fixes (#667):
 *
 *  - AO fades cleanly to 0 when the camera is submerged in molten lava (and fades in deep turbid
 *    water), and `BilateralAONode` skips drawing while inactive.
 *  - Air `heatShimmer` is strictly disabled when the lens is submerged in lava or under liquid.
 *  - `openWaterLight` emits clean medium light without static `0.012` linear screen-locked IGN.
 *  - Temporal IGN dither offset advances cleanly across a 64-frame cycle with finite bounds and
 *    stays zero for world PCF shadow rotation when TAAU is inactive.
 *  - `BilateralAONode`, `bilateralAoSample`, and `openWaterLight` pass full WGSL & GLSL shader
 *    validation and disable mipmaps on the AO filter target.
 */
import { afterEach, describe, expect, it } from 'vitest'
import {
  DepthTexture, GLSLNodeBuilder, Mesh, MeshBasicNodeMaterial, NodeMaterial, PerspectiveCamera,
  PlaneGeometry, QuadMesh, Scene, Texture, Vector2, Vector3, WebGPURenderer, WGSLNodeBuilder,
  type NodeBuilder,
} from 'three/webgpu'
import { float, reference, texture, uniform, vec3 } from 'three/tsl'
import {
  BilateralAONode,
  TEMPORAL_DITHER_CYCLE,
  bilateralAoSample,
  currentTemporalDitherOffset,
  heatShimmerFactor,
  isTemporalDitherActive,
  setTemporalDitherActive,
  submergedAoFactor,
  temporalDitherOffset,
} from '../../src/fx/post/aoFilter'
import { openWaterLight } from '../../src/world/water/underwater'
import { buildStages, validateShaderMesh } from '../lib/shaderScope'

describe('under-lava AO suppression and heat-shimmer gating (#667)', () => {
  afterEach(() => {
    setTemporalDitherActive(false, 0)
  })

  it('fades AO smoothly to strictly zero when submerged in lava while preserving dry-air AO', () => {
    expect(submergedAoFactor(null, 0, 0)).toBe(1)
    expect(submergedAoFactor('lava', 0, 0)).toBe(1)
    expect(submergedAoFactor('lava', 0.15, 0.2)).toBeGreaterThan(0)
    expect(submergedAoFactor('lava', 0.15, 0.2)).toBeLessThan(1)
    expect(submergedAoFactor('lava', 0.35, 0.5)).toBe(0)
    expect(submergedAoFactor('lava', 1, 2.8)).toBe(0)

    // Shallow clear water keeps seabed AO; deep turbid water fades AO gently to 0.
    expect(submergedAoFactor('water', 1, 3)).toBe(1)
    expect(submergedAoFactor('water', 1, 19)).toBeGreaterThan(0.2)
    expect(submergedAoFactor('water', 1, 19)).toBeLessThan(0.8)
    expect(submergedAoFactor('water', 1, 30)).toBe(0)

    for (const bad of [Number.NaN, Infinity, -Infinity, -2]) {
      const v = submergedAoFactor('lava', bad, bad)
      expect(Number.isFinite(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
    }
  })

  it('strictly disables air heatShimmer when submerged in lava or under liquid', () => {
    expect(heatShimmerFactor(true, null, 0, 'above')).toBe(1)
    expect(heatShimmerFactor(true, null, 0, null)).toBe(1)
    expect(heatShimmerFactor(false, null, 0, 'above')).toBe(0)
    expect(heatShimmerFactor(true, 'lava', 0, 'split')).toBe(0)
    expect(heatShimmerFactor(true, 'lava', 1, 'under')).toBe(0)
    expect(heatShimmerFactor(true, 'water', 1, 'under')).toBe(0)
    expect(heatShimmerFactor(true, 'water', 0.5, 'split')).toBe(0)
    expect(heatShimmerFactor(true, 'water', 0.1, 'split')).toBeGreaterThan(0)
    expect(heatShimmerFactor(true, 'water', 0.1, 'split')).toBeLessThan(1)
  })

  it('advances temporal IGN dither offsets cleanly across frames with finite bounds', () => {
    const seen = new Set<string>()
    for (let f = 0; f < TEMPORAL_DITHER_CYCLE; f++) {
      const o = temporalDitherOffset(f)
      expect(Number.isFinite(o.x)).toBe(true)
      expect(Number.isFinite(o.y)).toBe(true)
      expect(o.x).toBeGreaterThanOrEqual(0)
      expect(o.x).toBeLessThan(TEMPORAL_DITHER_CYCLE)
      expect(o.y).toBeGreaterThanOrEqual(0)
      expect(o.y).toBeLessThan(TEMPORAL_DITHER_CYCLE)
      seen.add(`${o.x.toFixed(4)},${o.y.toFixed(4)}`)
    }
    expect(seen.size).toBe(TEMPORAL_DITHER_CYCLE)

    // Wraps cleanly and stays finite for bad inputs.
    expect(temporalDitherOffset(TEMPORAL_DITHER_CYCLE + 5)).toEqual(temporalDitherOffset(5))
    expect(temporalDitherOffset(Number.NaN)).toEqual({ x: 0, y: 0 })

    // Shared PCF shadow dither stays zero when TAAU is inactive and animates when TAAU is active.
    setTemporalDitherActive(false, 7)
    expect(isTemporalDitherActive()).toBe(false)
    expect(currentTemporalDitherOffset()).toEqual({ x: 0, y: 0 })

    setTemporalDitherActive(true, 7)
    expect(isTemporalDitherActive()).toBe(true)
    expect(currentTemporalDitherOffset()).toEqual(temporalDitherOffset(7))
  })
})

describe('bilateral AO filter and clean water shaders (#667)', () => {
  it('removes static screen-locked IGN from open water in WGSL and GLSL', () => {
    const geom = new PlaneGeometry(2, 2)
    const mat = new MeshBasicNodeMaterial()
    try {
      mat.colorNode = uniform(new Vector3(0.1, 0.3, 0.5)).mul(openWaterLight(uniform(0), uniform(1), uniform(0.25)))
      const mesh = new Mesh(geom, mat)
      expect(validateShaderMesh(mesh)).toEqual([])

      for (const Builder of [WGSLNodeBuilder, GLSLNodeBuilder] as const) {
        const { fragment } = buildStages(mesh, Builder)
        expect(fragment).not.toMatch(/52\.9829/)
        expect(fragment).not.toMatch(/0\.012/)
      }
    } finally {
      mat.dispose()
      geom.dispose()
    }
  })

  it('builds BilateralAONode cleanly in WGSL and GLSL, disables mipmaps, and skips when inactive', () => {
    const camera = new PerspectiveCamera(60, 16 / 9, 0.2, 2000)
    const active = { value: 0 }
    const filter = new BilateralAONode(
      texture(new Texture()),
      texture(new DepthTexture(16, 16)),
      texture(new Texture()),
      camera,
      uniform(new Vector2(1 / 1280, 1 / 720)),
      active,
    )
    try {
      const target = (filter as unknown as { target: { texture: { generateMipmaps: boolean } } }).target
      expect(target.texture.generateMipmaps).toBe(false)

      // Draws once to warm pipeline, then sleeps while active === 0 (e.g. submerged in lava).
      expect(filter.shouldDraw()).toBe(true)
      ;(filter as unknown as { warmed: boolean }).warmed = true
      expect(filter.shouldDraw()).toBe(false)
      active.value = 1
      expect(filter.shouldDraw()).toBe(true)

      const mat = (filter as unknown as { _material: NodeMaterial })._material
      for (const Builder of [WGSLNodeBuilder, GLSLNodeBuilder] as const) {
        const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
        Object.assign(renderer, { _bindings: undefined })
        Object.assign(renderer.backend, { renderer })
        renderer.hasFeature = () => false
        const setupBuilder = new Builder(new QuadMesh(new NodeMaterial()), renderer) as unknown as NodeBuilder & {
          camera: PerspectiveCamera; scene: Scene
        }
        setupBuilder.camera = camera
        setupBuilder.scene = new Scene()
        filter.setup(setupBuilder)

        const quadBuilder = new Builder(new QuadMesh(mat), renderer) as unknown as {
          camera: PerspectiveCamera; scene: Scene; build(): void; fragmentShader: string
        }
        quadBuilder.camera = camera
        quadBuilder.scene = new Scene()
        quadBuilder.build()
        expect(quadBuilder.fragmentShader.length).toBeGreaterThan(200)
        if (Builder === WGSLNodeBuilder) {
          // Dawn/Tint uniformity: every sample inside bilateralAoSample's non-uniform If blocks must use textureSampleLevel.
          expect(quadBuilder.fragmentShader).toMatch(/textureSampleLevel\s*\(/)
          expect(quadBuilder.fragmentShader).not.toMatch(/textureSample\s*\(/)
        }
      }

      // Inline bilateralAoSample (used inside Ultra's SSGI output pass) passes full validator gate + WGSL uniformity.
      const geom = new PlaneGeometry(2, 2)
      const inlineMat = new MeshBasicNodeMaterial()
      try {
        const ao = bilateralAoSample(
          texture(new Texture()),
          texture(new DepthTexture(16, 16)),
          texture(new Texture()),
          reference('near', 'float', camera),
          reference('far', 'float', camera),
          uniform(new Vector2(1 / 1280, 1 / 720)),
        )
        inlineMat.colorNode = vec3(ao, float(0), float(0))
        const inlineMesh = new Mesh(geom, inlineMat)
        expect(validateShaderMesh(inlineMesh)).toEqual([])
        const { fragment } = buildStages(inlineMesh, WGSLNodeBuilder)
        expect(fragment).toMatch(/textureSampleLevel\s*\(/)
        expect(fragment).not.toMatch(/textureSample\s*\(/)
      } finally {
        inlineMat.dispose()
        geom.dispose()
      }
    } finally {
      filter.dispose()
    }
  })
})
