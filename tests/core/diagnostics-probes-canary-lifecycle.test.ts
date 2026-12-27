import { gpuResourceLine } from '../../src/core/diagnosticReport'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { fieldSwitchLine, isOn, setFieldSwitch, setFieldSwitchHooks } from '../../src/core/fieldSwitches'
import { flashSwitches } from '../../src/core/flashSwitches'
import { FrameCanary } from '../../src/core/frameCanary'
import { FrameProbe } from '../../src/core/frameProbe'
import { BlankFrameRecorder } from '../../src/core/blankFrames'
import { FrameProfiler } from '../../src/core/frameProfiler'
import { HitchEvidence } from '../../src/core/hitchEvidence'
import { formatStartup, type StartupTiming } from '../../src/core/diagnostics'

afterEach(() => {
  setFieldSwitch('shadowOnce', false)
  setFieldSwitch('shadowEvery2', false)
  setFieldSwitch('postOff', false)
  setFieldSwitch('postBase', false)
  setFieldSwitch('uiFlat', false)
  setFieldSwitchHooks({})
})

describe('fieldSwitches live transitions', () => {
  it('shadowOnce and shadowEvery2 are mutually exclusive in state and report line', () => {
    setFieldSwitch('shadowOnce', true)
    expect(isOn('shadowOnce')).toBe(true)
    expect(isOn('shadowEvery2')).toBe(false)

    setFieldSwitch('shadowEvery2', true)
    expect(isOn('shadowOnce')).toBe(false)
    expect(isOn('shadowEvery2')).toBe(true)
    expect(fieldSwitchLine()).toContain('shadowUpdate=2')
    expect(fieldSwitchLine()).not.toContain('shadowUpdate=once')

    setFieldSwitch('shadowOnce', true)
    expect(isOn('shadowOnce')).toBe(true)
    expect(isOn('shadowEvery2')).toBe(false)
    expect(fieldSwitchLine()).toContain('shadowUpdate=once')
    expect(fieldSwitchLine()).not.toContain('shadowUpdate=2')
  })

  it('switching from postOff directly to postBase re-enables post chain and restores auto-flat glass', () => {
    const setPost = vi.fn()
    const setFlatGlass = vi.fn()
    setFieldSwitchHooks({ setPost, setFlatGlass })

    setFieldSwitch('postOff', true)
    expect(setPost).toHaveBeenLastCalledWith(false)
    expect(setFlatGlass).toHaveBeenLastCalledWith(true)
    expect(flashSwitches.uiFlat).toBe(true)

    setFieldSwitch('postBase', true)
    expect(flashSwitches.post).toBe('base')
    expect(setPost).toHaveBeenLastCalledWith(true)
    expect(setFlatGlass).toHaveBeenLastCalledWith(false)
    expect(flashSwitches.uiFlat).toBe(false)
  })
})

describe('FrameCanary pruning and disposal', () => {
  it('prunes unsubmitted encoders from frameOf and restores device/queue hooks on dispose', async () => {
    const destroyed: unknown[] = []
    const makeBuf = (size: number) => {
      const ab = new ArrayBuffer(size)
      new Uint32Array(ab).fill(1)
      return {
        getMappedRange: () => ab,
        mapAsync: () => Promise.resolve(),
        unmap: vi.fn(),
        destroy: vi.fn(function (this: unknown) { destroyed.push(this) }),
      }
    }
    const rawCreate = vi.fn(() => ({
      copyBufferToBuffer: vi.fn(),
      finish: vi.fn(() => ({})),
    }))
    const rawSubmit = vi.fn()
    const device = {
      createBuffer: vi.fn((d: { size: number }) => makeBuf(d.size)),
      createCommandEncoder: rawCreate,
      queue: {
        writeBuffer: vi.fn(),
        submit: rawSubmit,
      },
    }

    const canary = new FrameCanary(device as never, { frames: () => 1, pixelRatio: () => 1 })
    expect(device.createCommandEncoder).not.toBe(rawCreate)
    expect(device.queue.submit).not.toBe(rawSubmit)

    // Create 64 encoders: leave first 10 unsubmitted, submit the rest including #63 (readback trigger).
    const bufs: unknown[] = []
    for (let i = 0; i < 64; i++) {
      const enc = (device.createCommandEncoder as unknown as () => { finish(): unknown })()
      bufs.push(enc.finish())
    }
    device.queue.submit(bufs.slice(10) as never)
    await new Promise(r => setTimeout(r, 0))

    const frameOf = (canary as unknown as { frameOf: Map<number, number> }).frameOf
    expect(frameOf.size).toBe(0)
    expect(canary.checked).toBe(54)

    canary.dispose()
    expect(destroyed.length).toBe(5) // ring + ones + 3 staging buffers
    expect(device.createCommandEncoder).toBe(rawCreate)
    expect(device.queue.submit).toBe(rawSubmit)
  })
})

describe('FrameProbe guards and disposal', () => {
  it('skips zero-size output textures, unmaps on getMappedRange error, and destroys buffers on dispose', async () => {
    const buffers: { unmap: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; failRange: boolean }[] = []
    const device = {
      createBuffer: vi.fn(() => {
        const b = {
          failRange: false,
          mapAsync: () => Promise.resolve(),
          getMappedRange() {
            if (this.failRange) throw new Error('range boom')
            return new ArrayBuffer(2 * 16 * 256)
          },
          unmap: vi.fn(),
          destroy: vi.fn(),
        }
        buffers.push(b)
        return b
      }),
      createCommandEncoder: vi.fn(() => ({
        beginRenderPass: vi.fn(() => ({ end: vi.fn() })),
        copyTextureToBuffer: vi.fn(),
        finish: vi.fn(() => ({})),
      })),
      queue: { writeTexture: vi.fn(), submit: vi.fn() },
    }
    let outputTex = { width: 0, height: 0, format: 'bgra8unorm', createView: () => ({}) }
    const context = { getCurrentTexture: () => outputTex }
    const sun = new THREE.DirectionalLight()
    sun.intensity = 2
    const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 1000)

    const probe = new FrameProbe(device as never, context as never, {
      frames: () => 1,
      pixelRatio: () => 1,
      sceneTexture: () => ({ width: 16, height: 16, format: 'rgba8unorm', usage: 0x04 }) as never,
      sun: () => sun,
      exposure: () => 1,
      camera: () => cam,
    })

    // Zero-size output must not create a command encoder or copyTextureToBuffer with negative origins.
    probe.afterDraw()
    expect(device.createCommandEncoder).not.toHaveBeenCalled()

    // Non-rgba16float scene texture must not invoke queue.writeTexture with half-float bytesPerRow: 8.
    outputTex = { width: 64, height: 64, format: 'bgra8unorm', createView: () => ({}) }
    buffers[0].failRange = true
    probe.nanNext()
    probe.beforeDraw()
    expect(Number.isNaN(sun.intensity)).toBe(true)
    probe.afterDraw()
    expect(sun.intensity).toBe(2)
    expect(device.queue.writeTexture).not.toHaveBeenCalled()
    await new Promise(r => setTimeout(r, 0))
    expect(buffers[0].unmap).toHaveBeenCalledTimes(1)

    // Dispose during pending nanNext restores sun intensity and destroys all 4 readback buffers.
    probe.nanNext()
    probe.beforeDraw()
    expect(Number.isNaN(sun.intensity)).toBe(true)
    probe.dispose()
    expect(sun.intensity).toBe(2)
    expect(buffers.every(b => b.destroy.mock.calls.length === 1)).toBe(true)
  })
})

describe('BlankFrameRecorder, FrameProfiler, HitchEvidence, and formatStartup lifecycle', () => {
  it('BlankFrameRecorder.dispose restores wrapped renderer methods and removes listeners', () => {
    const rawCopy = vi.fn()
    const rawSetSize = vi.fn()
    const rawSetRatio = vi.fn()
    const removeDevice = vi.fn()
    const renderer = {
      domElement: { width: 100, height: 100 } as HTMLCanvasElement,
      backend: {
        isWebGPUBackend: true,
        device: {
          addEventListener: vi.fn(),
          removeEventListener: removeDevice,
        },
      },
      getPixelRatio: () => 1,
      copyFramebufferToTexture: rawCopy,
      setSize: rawSetSize,
      setPixelRatio: rawSetRatio,
    }
    const rec = new BlankFrameRecorder(renderer as never, {
      level: () => 4, rung: () => 0, reason: () => 'start', refraction: () => 'on', samples: () => 1,
    })
    rec.attach()
    expect(renderer.copyFramebufferToTexture).not.toBe(rawCopy)
    rec.dispose()
    expect(renderer.copyFramebufferToTexture).toBe(rawCopy)
    expect(renderer.setSize).toBe(rawSetSize)
    expect(renderer.setPixelRatio).toBe(rawSetRatio)
    expect(removeDevice).toHaveBeenCalledWith('uncapturederror', expect.any(Function))
  })

  it('reports live GPU bytes by type without copying resource names', () => {
    const resources = new Set([{ type: 'textures', size: 1048576, name: 'private' }, { type: 'textures', size: 524288, name: 'private' }])
    const line = gpuResourceLine({ resources, memory: { total: 1572864 } } as never)
    expect(line).toContain('2, 1.50 MiB, textures 1.50 MiB')
    expect(line).not.toContain('private')
  })

  it('caps the pass graph, sums all passes and restores hooks even if readback fails', async () => {
    const profiler = new FrameProfiler()
    const beginRender = vi.fn(), finishRender = vi.fn()
    const backend = {
      hasTimestamp: true, isWebGPUBackend: true, beginRender, finishRender,
      beginTimer: () => ({}), endTimer: () => Promise.resolve({ delta: 0.1 }),
    }
    const renderer = { backend } as unknown as THREE.WebGPURenderer
    expect(profiler.startGpu(renderer, 0)).toBe(true)
    // A pass may draw an RTT before it finishes. Neither pass may claim both queries.
    backend.beginRender({})
    for (let i = 0; i < 1199; i++) { backend.beginRender({}); backend.finishRender({}) }
    backend.finishRender({})
    profiler.finishGpu(renderer)
    await new Promise(r => setTimeout(r, 0))
    expect(profiler.passCount).toBe(profiler.gpuPasses.length)
    profiler.begin()
    expect(profiler.latest(profiler.history.length - 1)).toBeCloseTo(120)

    backend.endTimer = () => Promise.reject(new Error('readback fail'))
    expect(profiler.startGpu(renderer, 200)).toBe(true)
    backend.beginRender({})
    backend.finishRender({})
    profiler.finishGpu(renderer)
    await new Promise(r => setTimeout(r, 0))
    expect((profiler as unknown as { pending: boolean }).pending).toBe(false)
    expect(backend.beginRender).toBe(beginRender)
    expect(backend.finishRender).toBe(finishRender)
    expect(profiler.gpuAvailable).toBe(false)
  })

  it('HitchEvidence.dispose disconnects PerformanceObservers', () => {
    const disconnect = vi.fn()
    const prev = globalThis.PerformanceObserver
    class FakePO {
      static supportedEntryTypes = ['longtask']
      observe = vi.fn()
      takeRecords = vi.fn(() => [])
      disconnect = disconnect
    }
    ;(globalThis as unknown as { PerformanceObserver: unknown }).PerformanceObserver = FakePO
    try {
      const ev = new HitchEvidence(true)
      expect(ev.observedTypes).toEqual(['longtask'])
      ev.dispose()
      expect(disconnect).toHaveBeenCalledTimes(1)
    } finally {
      ;(globalThis as unknown as { PerformanceObserver: unknown }).PerformanceObserver = prev
    }
  })

  it('formatStartup detects in-place mutations of timing.pipelines fields', () => {
    const timing: StartupTiming = {
      phases: [],
      pipelines: { render: 10, compute: 1, vertexShaders: 5, fragmentShaders: 6 },
    }
    const first = formatStartup(timing)
    expect(first).toContain('pipelines 10 render, 1 compute, shaders 5 vertex / 6 fragment')

    timing.pipelines!.render = 24
    timing.pipelines!.fragmentShaders = 19
    const second = formatStartup(timing)
    expect(second).toContain('pipelines 24 render, 1 compute, shaders 5 vertex / 19 fragment')
  })
})
