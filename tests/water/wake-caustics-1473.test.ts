import { afterEach, describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { Fn, float, vec2, vec3, vec4 } from 'three/tsl'
import { waterWakeCaustics } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Underwater } from '../../src/world/water/underwater'
import { pinnedParams, readFlashSwitches } from '../../src/core/flashSwitches'
import { fieldSwitchNames } from '../../src/core/fieldSwitches'
import { presetCell, qualityLevel, qualityProfile } from '../../src/core/quality'
import { rippleField } from '../../src/world/water/ripples'
import { WakeCaustics, wakeTier } from '../../src/world/water/wakeCaustics'

const initial = [qualityLevel.value, qualityProfile.value, waterWakeCaustics.value, rippleField.stats.passes]
afterEach(() => {
  vi.restoreAllMocks()
  ;[qualityLevel.value, qualityProfile.value, waterWakeCaustics.value, rippleField.stats.passes] = initial
})

function desktop() {
  qualityProfile.value = 2
  qualityLevel.value = 4
  waterWakeCaustics.value = 1
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  return renderer
}

describe('wake and splash lighting', () => {
  it('reports both link choices without letting a pin buy a higher tier', () => {
    const renderer = desktop()
    for (const n of [0, 1]) {
      const s = readFlashSwitches('?wakeCaustics=' + n)
      expect(fieldSwitchNames(s)).toEqual(['wakeCaustics=' + n])
      expect(pinnedParams(s)).toEqual({ 'water.wakeCaustics': n })
    }
    expect(pinnedParams(readFlashSwitches(''))).not.toHaveProperty('water.wakeCaustics')
    for (const profile of [1, 2]) for (const level of [0, 1, 2, 3, 4, 5]) {
      qualityLevel.value = level
      qualityProfile.value = profile
      expect(wakeTier(renderer)).toBe(profile === 2 && level >= 4)
      expect(wakeTier({ backend: { isWebGPUBackend: false } } as unknown as T.WebGPURenderer)).toBe(false)
    }
  })

  it('keeps the scene fog and materials warm when Auto drops from Cinematic to High (#1932)', () => {
    const renderer = desktop(), scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const mesh = new T.Mesh(new T.BufferGeometry(), new T.MeshBasicMaterial())
    scene.add(mesh)
    const terrain = { liquidKindAt: () => 'water', liquidHeightAt: () => 0, heightAt: () => -20 } as unknown as Terrain
    const effect = new Underwater({ renderer, scene, camera } as Game, terrain)
    const wake = effect['wake']!
    expect(wake).toBeDefined()
    const dispose = vi.spyOn(wake, 'dispose')
    try {
      const fog = scene.fogNode, version = mesh.material.version
      qualityLevel.value = 3
      effect['ensureMediaInGraph'](true, false, false)
      expect(scene.fogNode).toBe(fog)
      expect(mesh.material.version).toBe(version)
      expect(dispose).not.toHaveBeenCalled()
    } finally {
      effect.dispose()
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
    expect(dispose).toHaveBeenCalledOnce()
  })

  it('compiles under cover, dispatches only on fresh lit ripples and sleeps again', async () => {
    const renderer = desktop()
    const compile = vi.spyOn(renderer, 'compileComputeAsync').mockResolvedValue(undefined)
    const dispatch = vi.spyOn(renderer, 'compute').mockReturnValue(undefined)
    const target = new T.RenderTarget(rippleField.cells, rippleField.cells)
    const source = { ...rippleField.causticSource, texture: target.texture, active: false }
    vi.spyOn(rippleField, 'causticSource', 'get').mockReturnValue(source)
    const wake = new WakeCaustics()
    try {
      wake.prepare(renderer)
      wake.prepare(renderer)
      await Promise.resolve()
      expect(compile).toHaveBeenCalledTimes(1)
      const passes = compile.mock.calls[0][0] as T.ComputeNode[]
      expect(passes).toHaveLength(2)
      for (const node of passes) {
        const builder = new T.WGSLNodeBuilder(null as never, renderer) as unknown as {
          compute: T.ComputeNode; build(): void; computeShader: string
        }
        builder.compute = node
        builder.build()
        expect(builder.computeShader).toContain('textureLoad(')
        expect(builder.computeShader).not.toMatch(/:\s*sampler\b/)
        expect(builder.computeShader).toContain('pack2x16float(')
      }
      wake.update(renderer, true)
      source.active = true
      wake.update(renderer, false)
      waterWakeCaustics.value = 0
      wake.update(renderer, true)
      expect(dispatch).not.toHaveBeenCalled()
      waterWakeCaustics.value = 1
      wake.update(renderer, true)
      wake.update(renderer, true)
      expect(dispatch).toHaveBeenCalledTimes(1)
      expect(dispatch).toHaveBeenCalledWith(passes)
      source.active = false
      rippleField.stats.passes++
      wake.update(renderer, true)
      expect(dispatch).toHaveBeenCalledTimes(1)
      source.active = true
      wake.update(renderer, true)
      expect(dispatch).toHaveBeenCalledTimes(2)
      expect(wake['patch'].value.z).toBeGreaterThan(0)
      qualityLevel.value = 3
      rippleField.stats.passes++
      wake.update(renderer, true)
      expect(wake['patch'].value.z).toBe(0)
      expect(dispatch).toHaveBeenCalledTimes(2)
    } finally { wake.dispose(); target.dispose() }
  })

  it('keeps the patch centered across preset changes and live source resizes', async () => {
    const renderer = desktop()
    const compile = vi.spyOn(renderer, 'compileComputeAsync').mockResolvedValue(undefined)
    vi.spyOn(renderer, 'compute').mockReturnValue(undefined)
    const target = new T.RenderTarget(256, 256)
    const source = { ...rippleField.causticSource, active: true, texture: target.texture,
      center: new T.Vector2(31, -47) }
    vi.spyOn(rippleField, 'causticSource', 'get').mockReturnValue(source)
    const wake = new WakeCaustics()
    try {
      wake.prepare(renderer)
      await Promise.resolve()
      const job = wake['job']!
      const width = Math.sqrt(wake['buffer'].array.byteLength / 2)
      const update = (level: 4 | 5, cells: number) => {
        qualityLevel.value = level
        source.extent = Number(presetCell('water.rippleSize', level, 'desktop'))
        target.setSize(cells, cells)
        rippleField.stats.passes++
        wake.update(renderer, true)
        const patch = wake['patch'].value
        expect([patch.x, patch.y]).toEqual([source.center.x, source.center.y])
        expect(job.offset.value + width / 2).toBe(cells / 2)
        expect(patch.z * source.extent).toBe(cells)
        return job.bend.value
      }
      const cinematic = update(4, 256)
      const reach = job.reach.value / wake['patch'].value.z
      expect(update(5, 256)).toBeGreaterThanOrEqual(cinematic)
      expect(job.reach.value / wake['patch'].value.z).toBeCloseTo(reach)
      expect(update(4, 256)).toBe(cinematic)
      update(4, 128)
      update(5, 256)
      update(4, 128)
      expect(compile).toHaveBeenCalledTimes(1)
    } finally {
      wake.dispose()
      target.dispose()
    }
  })

  it('reads only one packed 32 KiB storage buffer on a receiver', () => {
    const renderer = desktop()
    const wake = new WakeCaustics()
    const mesh = new T.Mesh(new T.PlaneGeometry(), new T.MeshBasicNodeMaterial())
    mesh.material.fragmentNode = Fn(() => {
      const light = vec3(1).toVar()
      wake.apply(renderer, vec2(0), float(3), float(0), light)
      return vec4(light, 1)
    })()
    try {
      const builder = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
        scene: T.Scene; camera: T.Camera; build(): void; fragmentShader: string
      }
      builder.scene = new T.Scene()
      builder.camera = new T.PerspectiveCamera()
      builder.build()
      const shader = builder.fragmentShader!
      expect(shader.match(/var<storage,\s*read>/g)).toHaveLength(1)
      expect(shader).toMatch(/array<\s*u32\s*>/)
      expect(wake['buffer'].array.byteLength).toBe(32 * 1024)
      expect(shader).toContain('unpack2x16float(')
      expect(shader).not.toMatch(/:\s*(sampler|texture_)/)
    } finally {
      mesh.material.dispose()
      mesh.geometry.dispose()
      wake.dispose()
    }
  })
})
