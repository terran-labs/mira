/**
 * Regression invariants for #1495 Stage A:
 *  1. Single-pass MRT conifer impostor baking (albedo + normal in one geometry pass) with clean
 *     resource disposal and two-pass fallback when a renderer does not expose MRT hooks.
 *  2. Multi-radius `[1, 2, 4, 8]` MRT edge dilation compiling cleanly to valid WGSL with two
 *     MRT outputs (`@location(0)` and `@location(1)`) and zero extra samplers/textures.
 *  3. Smooth phone 2-to-3-view transition across the equal-weight barycentric center (~20 deg
 *     elevation orbit), eliminating single-frame height/silhouette snapping while keeping 2-tap
 *     cost away from the 3-way tie and preserving #1067 per-instance ground-foot tinting.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import {
  IMPOSTOR_DILATION_RADII,
  PHONE_THREE_VIEW_HI,
  PHONE_THREE_VIEW_LO,
  bakeImpostors,
  buildMrtDilateMaterial,
  canBakeImpostorMrt,
  impostorGeometry,
  impostorMaterial,
  phoneImpostorWeights,
  type ImpostorAtlas,
} from '../../src/world/terrain/conifers/coniferImpostor'
import { buildStages, shaderScopeErrors, wgslReservedKeywordErrors, wgslSyntaxErrors } from '../lib/shaderScope'

function dummyTex(srgb = false): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array([90, 120, 80, 255]), 1, 1)
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.generateMipmaps = true
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

function sampleConiferGeometry(): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(2, 6)
  const n = geo.getAttribute('position').count
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3))
  geo.setAttribute('leaf', new THREE.BufferAttribute(new Float32Array(n).fill(1), 1))
  return geo
}

function buildMrtWgsl(mesh: THREE.Object3D, renderTarget: THREE.RenderTarget, rendererMrt: unknown = null, f16 = false) {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  renderer.setRenderTarget(renderTarget)
  if (rendererMrt !== null) renderer.setMRT(rendererMrt as never)
  const scene = new THREE.Scene()
  const camera = new THREE.OrthographicCamera(0, 64, 64, 0, -100, 100)
  scene.add(mesh)
  const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
    scene: THREE.Scene
    camera: THREE.Camera
    build(): void
    vertexShader: string
    fragmentShader: string
  }
  b.scene = scene
  b.camera = camera
  b.build()
  return { vs: b.vertexShader, fs: b.fragmentShader }
}

describe('Conifer impostor MRT baking, [1, 2, 4, 8] edge dilation, and phone 3-way blend (#1495)', () => {
  it('uses multi-radius [1, 2, 4, 8] dilation radii and compiles MRT dilation shader cleanly in f32 and f16', () => {
    expect([...IMPOSTOR_DILATION_RADII]).toEqual([1, 2, 4, 8])

    const fromTarget = new THREE.RenderTarget(64, 64, { count: 2, depthBuffer: true, generateMipmaps: false })
    fromTarget.textures[0].name = 'output'
    fromTarget.textures[0].colorSpace = THREE.SRGBColorSpace
    fromTarget.textures[1].name = 'normal'
    const toTarget = new THREE.RenderTarget(64, 64, { count: 2, depthBuffer: false, generateMipmaps: true })
    toTarget.textures[0].name = 'output'
    toTarget.textures[0].colorSpace = THREE.SRGBColorSpace
    toTarget.textures[1].name = 'normal'

    const mat = buildMrtDilateMaterial(fromTarget.textures[0], fromTarget.textures[1], 64)
    const quad = new THREE.QuadMesh(mat)
    try {
      for (const f16 of [false, true]) {
        const { vs, fs } = buildMrtWgsl(quad, toTarget, null, f16)
        expect(wgslSyntaxErrors(vs, 'vertex')).toEqual([])
        expect(wgslSyntaxErrors(fs, 'fragment')).toEqual([])
        expect(wgslReservedKeywordErrors(vs, 'vertex')).toEqual([])
        expect(wgslReservedKeywordErrors(fs, 'fragment')).toEqual([])
        // Writes both MRT attachments: location(0) output and location(1) normal.
        expect(fs).toContain('@location( 0 )')
        expect(fs).toContain('@location( 1 )')
        // Uses integer texel loads (zero samplers needed in dilation).
        expect(fs).toContain('textureLoad(')
      }
    } finally {
      mat.dispose()
      fromTarget.dispose()
      toTarget.dispose()
    }
  })

  it('bakes colour and normal in a single MRT render pass, dilates in one MRT pass, restores state, and disposes cleanly', () => {
    const renders: { rt: THREE.RenderTarget | null; mrt: unknown; autoClear: boolean }[] = []
    let curRt: THREE.RenderTarget | null = null
    let curMrt: unknown = 'sentinel-mrt'
    let curClear = new THREE.Color(0x112233)
    let curAlpha = 0.75
    const mockRenderer = {
      autoClear: false,
      getRenderTarget: () => curRt,
      setRenderTarget: (rt: THREE.RenderTarget | null) => { curRt = rt },
      getMRT: () => curMrt,
      setMRT: (m: unknown) => { curMrt = m },
      getClearColor: (out: THREE.Color) => out.copy(curClear),
      getClearAlpha: () => curAlpha,
      setClearColor: (c: number | THREE.Color, a = 1) => { curClear = new THREE.Color(c); curAlpha = a },
      render: (_scene: THREE.Scene, _cam: THREE.Camera) => {
        renders.push({ rt: curRt, mrt: curMrt, autoClear: mockRenderer.autoClear })
      },
    } as unknown as THREE.WebGPURenderer

    expect(canBakeImpostorMrt(mockRenderer)).toBe(true)
    const geo = sampleConiferGeometry()
    const sprays = dummyTex(true)
    const atlas = bakeImpostors(mockRenderer, [geo], sprays, 64, [false], undefined, [true])
    try {
      // Exactly 2 GPU render calls total: 1 MRT geometry bake + 1 MRT [1,2,4,8] edge dilation.
      expect(renders.length).toBe(2)
      // Pass 1: MRT geometry bake into 2-attachment scratch target with depth buffer and MRT clear node.
      expect(renders[0].rt?.textures.length).toBe(2)
      expect(renders[0].rt?.depthBuffer).toBe(true)
      expect(renders[0].mrt).not.toBeNull()
      expect(renders[0].autoClear).toBe(true)
      // Pass 2: MRT edge dilation into persistent 2-attachment atlas target (no persistent depth buffer).
      expect(renders[1].rt?.textures.length).toBe(2)
      expect(renders[1].rt?.depthBuffer).toBe(false)
      expect(renders[1].rt).not.toBe(renders[0].rt)
      expect(renders[1].autoClear).toBe(false)
      expect(renders[1].rt?.textures[0].mipmapsAutoUpdate).toBe(true)
      expect(renders[1].rt?.textures[1].mipmapsAutoUpdate).toBe(true)
      // Returned atlas textures keep expected colorSpace and diagnostic names.
      expect(atlas.color.colorSpace).toBe(THREE.SRGBColorSpace)
      expect(atlas.normal.colorSpace).toBe(THREE.NoColorSpace)
      expect(atlas.color.name).toBe('Conifer impostor colour')
      expect(atlas.normal.name).toBe('Conifer impostor normal')
      // Renderer state is fully restored.
      expect(curRt).toBeNull()
      expect(curMrt).toBe('sentinel-mrt')
      expect(mockRenderer.autoClear).toBe(false)
      expect(curAlpha).toBeCloseTo(0.75, 5)
      // Track disposal of the persistent MRT atlas target.
      let atlasDisposed = false
      const origDispose = renders[1].rt!.dispose.bind(renders[1].rt!)
      renders[1].rt!.dispose = () => { atlasDisposed = true; origDispose() }
      atlas.dispose()
      expect(atlasDisposed).toBe(true)
    } finally {
      atlas.dispose()
      geo.dispose()
      sprays.dispose()
    }
  })

  it('writes opaque coverage 1.0 into MRT normal.a when lights are absent so twig-edge normalTex.a matches colorTex.a', () => {
    let compiled: { vs: string; fs: string } | null = null
    let curRt: THREE.RenderTarget | null = null
    let curMrt: unknown = null
    let curClear = new THREE.Color(0)
    let curAlpha = 1
    const mockRenderer = {
      autoClear: true,
      getRenderTarget: () => curRt,
      setRenderTarget: (rt: THREE.RenderTarget | null) => { curRt = rt },
      getMRT: () => curMrt,
      setMRT: (m: unknown) => { curMrt = m },
      getClearColor: (out: THREE.Color) => out.copy(curClear),
      getClearAlpha: () => curAlpha,
      setClearColor: (c: number | THREE.Color, a = 1) => { curClear = new THREE.Color(c); curAlpha = a },
      render: (scene: THREE.Scene) => {
        if (!compiled && scene.children.length > 0 && curRt) {
          compiled = buildMrtWgsl(scene.children[0], curRt, curMrt, false)
        }
      },
    } as unknown as THREE.WebGPURenderer

    const geo = sampleConiferGeometry()
    const sprays = dummyTex(true)
    const atlas = bakeImpostors(mockRenderer, [geo], sprays, 64, [true], undefined, [true])
    try {
      expect(compiled).not.toBeNull()
      expect(wgslSyntaxErrors(compiled!.vs, 'vertex')).toEqual([])
      expect(wgslSyntaxErrors(compiled!.fs, 'fragment')).toEqual([])
      // Must write both MRT locations and assign opaque 1.0 alpha to normal output (not raw texture .w).
      expect(compiled!.fs).toContain('@location( 0 )')
      expect(compiled!.fs).toContain('@location( 1 )')
      expect(compiled!.fs).toMatch(/vec4<f32>\([^;]+,\s*1\.0\s*\);[\s\S]{0,80}output\.(?:m1|normal)\s*=/)
    } finally {
      atlas.dispose()
      geo.dispose()
      sprays.dispose()
    }
  })

  it('falls back cleanly to two-pass baking when a renderer lacks MRT hooks', () => {
    const renders: (THREE.RenderTarget | null)[] = []
    let curRt: THREE.RenderTarget | null = null
    let curClear = new THREE.Color(0)
    let curAlpha = 1
    const legacyRenderer = {
      autoClear: true,
      getRenderTarget: () => curRt,
      setRenderTarget: (rt: THREE.RenderTarget | null) => { curRt = rt },
      getClearColor: (out: THREE.Color) => out.copy(curClear),
      getClearAlpha: () => curAlpha,
      setClearColor: (c: number | THREE.Color, a = 1) => { curClear = new THREE.Color(c); curAlpha = a },
      render: () => { renders.push(curRt) },
    } as unknown as THREE.WebGPURenderer

    expect(canBakeImpostorMrt(legacyRenderer)).toBe(false)
    const geo = sampleConiferGeometry()
    const sprays = dummyTex(true)
    const atlas = bakeImpostors(legacyRenderer, [geo], sprays, 64, [false], undefined, [false])
    try {
      expect(renders.length).toBe(2)
      expect(atlas.color).not.toBe(atlas.normal)
    } finally {
      atlas.dispose()
      geo.dispose()
      sprays.dispose()
    }
  })

  it('keeps phone view-blend weights continuous across the 3-way tie without snapping and skips the 3rd view away from center', () => {
    // Away from center (dropped <= 0.22): 3rd weight is strictly 0 (2 texture reads only).
    const edge = phoneImpostorWeights(0.65, 0.25, 0.10)
    expect(edge.weights[2]).toBe(0)
    expect(edge.weights[0] + edge.weights[1]).toBeCloseTo(1, 6)
    expect(PHONE_THREE_VIEW_LO).toBe(0.22)
    expect(PHONE_THREE_VIEW_HI).toBeCloseTo(1 / 3, 6)

    // At the exact 3-way tie: weights recover (1/3, 1/3, 1/3).
    const center = phoneImpostorWeights(1 / 3, 1 / 3, 1 / 3)
    expect(center.weights[0]).toBeCloseTo(1 / 3, 5)
    expect(center.weights[1]).toBeCloseTo(1 / 3, 5)
    expect(center.weights[2]).toBeCloseTo(1 / 3, 5)

    // Sweep across the 3-way tie in tiny steps: per-view effective weights must change smoothly (< 0.02/step).
    const effective = (wA: number, wB: number, wC: number): [number, number, number] => {
      const { order, weights } = phoneImpostorWeights(wA, wB, wC)
      const out: [number, number, number] = [0, 0, 0]
      out[order[0]] = weights[0]
      out[order[1]] = weights[1]
      out[order[2]] = weights[2]
      return out
    }
    let prev = effective(1 / 3 - 0.12, 1 / 3 + 0.06, 1 / 3 + 0.06)
    let maxStep = 0
    for (let i = 1; i <= 240; i++) {
      const t = -0.12 + (i / 240) * 0.24
      const cur = effective(1 / 3 + t, 1 / 3 - t * 0.5 + 0.002, 1 / 3 - t * 0.5 - 0.002)
      expect(cur[0] + cur[1] + cur[2]).toBeCloseTo(1, 5)
      for (let k = 0; k < 3; k++) {
        maxStep = Math.max(maxStep, Math.abs(cur[k] - prev[k]))
      }
      prev = cur
    }
    expect(maxStep).toBeLessThan(0.02)
  })

  it('compiles phone (views=2) and desktop (views=3) impostorMaterial cleanly while preserving #1067 tinting and mobile lean invariants', () => {
    const tex = dummyTex(true)
    const norm = dummyTex(false)
    const atlas: ImpostorAtlas = {
      color: tex, normal: norm, cols: 4, rows: 4, frame: 64, bakeMs: 0, dispose() {},
      variants: Array.from({ length: 16 }, (_, i) => ({ radius: 3, halfWidth: 3, centerY: 8, col: i % 4, row: Math.floor(i / 4) })),
    }
    const reach = { near: { value: 42 }, band: { value: 6 }, worldSize: { value: 2048 }, far: { value: 1200 } }
    for (const views of [2, 3] as const) {
      const mat = impostorMaterial(atlas, reach, views)
      const mesh = new THREE.Mesh(impostorGeometry(4), mat)
      const stages = buildStages(mesh, THREE.WGSLNodeBuilder, [], ['shader-f16'])
      expect(shaderScopeErrors(stages.vertex, stages.fragment, 'wgsl')).toEqual([])
      expect(wgslSyntaxErrors(stages.vertex, 'vertex')).toEqual([])
      expect(wgslSyntaxErrors(stages.fragment, 'fragment')).toEqual([])
      expect(wgslReservedKeywordErrors(stages.vertex, 'vertex')).toEqual([])
      expect(wgslReservedKeywordErrors(stages.fragment, 'fragment')).toEqual([])
      // Preserves #1067 per-instance ground-foot tinting (form.w -> vImpostorWhole.w).
      expect(stages.vertex).toContain('vImpostorWhole')
      expect(stages.fragment).toContain('vImpostorWhole')
      if (views === 2) {
        // Phone uses flat-interpolated 3-weight varying so 3rd tap is uniform per tree and skipped away from center.
        expect(stages.vertex).toContain('flat')
        expect(stages.fragment).not.toMatch(/\b(?:cos|sin)\(/)
        expect(stages.fragment).not.toMatch(/\bfwidth\(/)
      }
      mat.dispose()
      mesh.geometry.dispose()
    }
    tex.dispose()
    norm.dispose()
  })
})
