import { expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { pass, vec4 } from 'three/tsl'
import { WATER_RENDER_ORDER, RIVER_OVER_STILL, FALL_OVER_RIVER } from '../../src/world/terrain/volcanics'
import { orderFor } from '../../src/world/water/acrossSurface'
import { autoQuality, type QualityLevel } from '../../src/core/quality'
import { postCloudBeforeTaau, postClouds, postTemporal } from '../../src/fx/post/params'
import { CloudBackdrop } from '../../src/fx/post/CloudBackdrop'
import { taau } from '../../src/fx/post/TAAUNode'
import { PostChain } from '../../src/fx/post/PostChain'
import type { PostGraphPreset } from '../../src/fx/post/PostChain'

it.each([true, false])('preserves the foreground color copy, water ordering and temporal history on consecutive frames (WebGPU copy origin %s)', webgpu => {
  const renderer = new T.WebGPURenderer({ canvas: { width: 81, height: 55 } as HTMLCanvasElement })
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const beauty = pass(scene, camera, { samples: 0 }).setResolutionScale(0.75)
  const temporal = taau(beauty.getTextureNode('output'), beauty.getTextureNode('depth'), null, camera, 0.75)
  const filtered = new T.Texture()
  const backdrop = new CloudBackdrop(beauty, { value: filtered }, webgpu, vec4(0))
  temporal.cloudBackdrop = backdrop
  const frame = new T.NodeFrame()
  frame.renderer = renderer

  // Run the real scene pass, copy scheduling and temporal buffer swaps.
  // Only GPU submission is replaced with a single pixel of premultiplied light.
  const sky = 0.1, cloud = 0.8, glow = 0.35, cover = 0.6
  const pane = new T.Mesh(new T.BoxGeometry(), new T.MeshBasicMaterial({ transparent: true }))
  pane.material.userData.cloudedTransparency = true
  const baseContext = renderer.contextNode
  const stages: string[] = []
  const draw = vi.fn((part: T.Object3D) => {
    stages.push(part.name)
    if (part.name === 'glass') {
      expect(renderer.contextNode).not.toBe(baseContext)
      pixel = glow + (1 - cover) * pixel
    } else {
      expect(renderer.contextNode).toBe(baseContext)
    }
  })
  renderer.setRenderObjectFunction(draw)
  const layers = [
    ['far', orderFor(pane.renderOrder, true)], ['sea', WATER_RENDER_ORDER],
    ['river', WATER_RENDER_ORDER + RIVER_OVER_STILL], ['fall', WATER_RENDER_ORDER + FALL_OVER_RIVER],
    ['glass', orderFor(pane.renderOrder, false)],
  ] as const
  let pixel = 0, resolved = 0
  let scratch: T.RenderTarget | null = null
  let previous: T.RenderTarget | null = null
  vi.spyOn(renderer, 'render').mockImplementation(object => {
    const target = renderer.getRenderTarget()
    if (object === scene) {
      if (renderer.opaque) pixel = sky
      if (!renderer.opaque) expect(renderer.autoClear).toBe(false)
      if (renderer.transparent) for (const [name, order] of layers) {
        pane.name = name
        pane.renderOrder = order
        renderer.getRenderObjectFunction()!(pane, scene, camera, pane.geometry, pane.material, null, null!, null!)
      }
    } else if (object === backdrop['quad']) {
      scratch = target
      expect(scratch).not.toBe(previous)
      expect(scratch).not.toBe(beauty.renderTarget)
      expect(scratch!.viewport.toArray()).toEqual([0, 0, beauty.renderTarget.width, beauty.renderTarget.height])
    } else {
      expect(target).toBe(scratch)
      expect(target!.viewport.toArray()).toEqual([0, 0, target!.width, target!.height])
      previous = target
      resolved = pixel
    }
  })
  vi.spyOn(renderer, 'copyTextureToTexture').mockImplementation((src, dst, rect) => {
    expect(src).toBe(scratch!.texture)
    expect(dst).toBe(beauty.renderTarget.texture)
    const { width, height } = beauty.renderTarget
    expect(rect!.max.x - rect!.min.x).toBe(width)
    expect(rect!.max.y - rect!.min.y).toBe(height)
    expect(rect!.min.y).toBe(webgpu ? 0 : scratch!.height - height)
    stages.push('cloud')
    pixel = cloud
  })
  try {
    for (const scale of [0.75, 1, 0.5]) {
      stages.length = 0
      beauty.setResolutionScale(scale)
      beauty.updateBefore(frame)
      expect(pixel).toBe(sky)
      temporal.updateBefore(frame)
      expect(resolved).toBeCloseTo(glow + (1 - cover) * cloud)
      expect(beauty.opaque).toBe(true)
      expect(stages).toEqual(['far', 'sea', 'river', 'fall', 'cloud', 'glass'])
      expect(renderer.getRenderObjectFunction()).toBe(draw)
      expect(renderer.contextNode).toBe(baseContext)
    }
  } finally {
    temporal.dispose()
    beauty.dispose()
    filtered.dispose()
    pane.geometry.dispose()
    pane.material.dispose()
  }
})

it('parks clouds on an Auto drop without requiring a new graph in play', () => {
  const renderer = {
    toneMapping: T.ACESFilmicToneMapping, outputColorSpace: T.SRGBColorSpace, toneMappingExposure: 1,
    getDrawingBufferSize: (size: T.Vector2) => size.set(640, 360),
    getOutputBufferType: () => T.HalfFloatType,
  } as T.WebGPURenderer
  const quality = { level: 4 as QualityLevel, pinned: false }
  const chain = new PostChain({ quality: { postTier: 'full', getQualityState: () => quality } }, {
    sunDirection: new T.Vector3(0, 1, 0),
    clouds: { coverage: 0.5, density: 1, scale: 1, elevation: 0, speed: 0, offset: { x: 0, y: 0 }, atmosphere: 1, worldSize: 2048 },
  })
  const draw = vi.spyOn(T.RenderPipeline.prototype, 'render').mockImplementation(() => {})
  const saved = [autoQuality.value, postCloudBeforeTaau.value, postClouds.value, postTemporal.value] as const
  try {
    autoQuality.value = postCloudBeforeTaau.value = postTemporal.value = true
    postClouds.value = 1
    chain.render(renderer, new T.Scene(), new T.PerspectiveCamera())
    expect(chain['built']?.temporalNode?.cloudBackdrop).toBeDefined()
    quality.level--
    postClouds.value = 0
    expect(chain.needsLiveBuild()).toBe(false)
  } finally {
    autoQuality.value = saved[0]
    postCloudBeforeTaau.value = saved[1]
    postClouds.value = saved[2]
    postTemporal.value = saved[3]
    draw.mockRestore()
    chain.dispose()
  }
})

it('preserves the requested AA selection when enabling depth-aware cloud compositing', () => {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  const scene = new T.Scene()
  const chain = new PostChain({ quality: { postTier: 'full' } }, {
    sunDirection: new T.Vector3(0, 1, 0),
    clouds: { coverage: 0.5, density: 1, scale: 1, elevation: 0, speed: 0, offset: { x: 0, y: 0 }, atmosphere: 1, worldSize: 2048 },
  })
  try {
    for (const shed of [false, true]) {
      for (const aaMode of [0, 1, 2, 3]) for (const temporal of [true, false]) {
        const values: Record<string, number | boolean> = {
          'post.on': true, 'post.clouds': 1, 'post.cloudBeforeTaau': true, 'post.debug': 0,
          'post.aaMode': aaMode, 'post.temporal': temporal, 'post.taauPreset': false,
        }
        const preset: PostGraphPreset = { level: 4, tier: 'full', shed, value: id => values[id] }
        const describe = () => chain['describeGraph'](renderer, scene, shed ? 'base' : 'full', preset)
        const on = describe()
        expect(on.cloudBeforeTaau).toBe(true)
        values['post.cloudBeforeTaau'] = false
        const off = describe()
        expect(off.cloudBeforeTaau).toBe(false)
        expect(off.aaMode).toBe(on.aaMode)
        expect(off.temporalOn).toBe(on.temporalOn)
        expect(off.taauScale).toBe(on.taauScale)
      }
    }
  } finally { chain.dispose() }
})

it.each([false, true])('draws a non-temporal cloud backdrop with native MSAA %s', msaa => {
  const renderer = new T.WebGPURenderer({ canvas: { width: 81, height: 55 } as HTMLCanvasElement })
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const beauty = pass(scene, camera, { samples: msaa ? 4 : 0 })
  const filtered = new T.Texture()
  const backdrop = new CloudBackdrop(beauty, { value: filtered }, true, null, false, msaa)
  const frame = new T.NodeFrame()
  frame.renderer = renderer
  const stages: string[] = []
  vi.spyOn(renderer, 'render').mockImplementation(object => {
    const target = renderer.getRenderTarget()
    if (object === scene) {
      expect(target).toBe(beauty.renderTarget)
      stages.push(renderer.opaque ? 'scene through water' : 'late transparency')
    } else if (object === backdrop['quad']) {
      expect(target).toBe(backdrop['scratch'])
      expect(target!.width).toBe(beauty.renderTarget.width)
      stages.push('compose clouds')
    } else {
      expect(target).toBe(beauty.renderTarget)
      expect(renderer.autoClear).toBe(false)
      stages.push('blend into multisample scene')
    }
  })
  vi.spyOn(renderer, 'copyTextureToTexture').mockImplementation(() => {
    stages.push('copy color only')
  })
  try {
    beauty.updateBefore(frame)
    backdrop.updateBefore(frame)
    expect(stages).toEqual([
      'scene through water', 'compose clouds',
      msaa ? 'blend into multisample scene' : 'copy color only',
      'late transparency',
    ])
  } finally {
    backdrop.dispose()
    beauty.dispose()
    filtered.dispose()
  }
})

it.each([false, true])('keeps depth-aware compositing with clouds disabled and froxels %s', froxels => {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  const scene = new T.Scene()
  const chain = new PostChain({ quality: { postTier: 'full' } }, { sunDirection: new T.Vector3(0, 1, 0) })
  const values: Record<string, number | boolean> = {
    'post.on': true, 'post.clouds': 0, 'post.cloudBeforeTaau': true, 'post.debug': 0,
    'post.aaMode': 2, 'post.temporal': false, 'post.taauPreset': false,
    'post.volumetricFog': froxels ? 0 : 1, 'post.volumetricFogSteps': 12, 'post.volumetricFogScale': 0.3,
    'post.froxelFog': froxels ? 1 : 0, 'post.froxelSlices': 48,
  }
  const preset: PostGraphPreset = { level: 4, tier: 'full', value: id => values[id] }
  const describe = () => chain['describeGraph'](renderer, scene, 'full', preset)
  try {
    expect(describe()).toMatchObject({ cloudBeforeTaau: true, cloudsOn: false, temporalOn: false, aaMode: 2 })
    values['post.volumetricFog'] = values['post.froxelFog'] = 0
    expect(describe().cloudBeforeTaau).toBe(false)
  } finally {
    chain.dispose()
  }
})
