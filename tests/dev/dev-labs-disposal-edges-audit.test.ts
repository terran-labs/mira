import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { UfoViews } from '../../src/dev/theLab/ufoStudiesViews'
import { slider } from '../../src/dev/vehicleLab/ui'
import { WaterSplashController } from '../../src/dev/theLab/waterSplashesController'
import { Ripples } from '../../src/world/water/ripples'

const ROOT = resolve(__dirname, '../..')
const readSrc = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8')

describe('SolarForge and Vehicle Lab disposal, resize, and non-finite edge guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('defers opaqueDepth RenderTarget disposal across two rAF ticks when removing a live UFO study view', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })

    const disposeSpy = vi.fn()
    const unobserve = vi.fn()
    const target = { dispose: disposeSpy } as unknown as THREE.RenderTarget
    const view = { canvas: {} as HTMLCanvasElement } as never
    const views = Object.create(UfoViews.prototype) as UfoViews
    const internal = views as unknown as {
      views: Set<unknown>
      observer: { unobserve: typeof unobserve }
      opaqueDepth: Map<unknown, THREE.RenderTarget>
    }
    internal.views = new Set([view])
    internal.observer = { unobserve }
    internal.opaqueDepth = new Map([[view, target]])

    views.remove(view)

    expect(unobserve).toHaveBeenCalledTimes(1)
    expect(internal.opaqueDepth.size).toBe(0)
    // Must not dispose synchronously while an in-flight WebGPU submit may still reference the depth texture.
    expect(disposeSpy).not.toHaveBeenCalled()
    expect(rafQueue).toHaveLength(1)

    rafQueue.shift()!(16)
    expect(disposeSpy).not.toHaveBeenCalled()
    expect(rafQueue).toHaveLength(1)

    rafQueue.shift()!(32)
    expect(disposeSpy).toHaveBeenCalledTimes(1)
  })

  it('ignores non-finite values in vehicleLab slider oninput handler', () => {
    const created: Record<string, unknown>[] = []
    vi.stubGlobal('document', {
      createElement(tag: string) {
        const el: Record<string, unknown> = {
          tagName: tag.toUpperCase(),
          className: '',
          textContent: '',
          value: '',
          htmlFor: { add() {} },
          append() {},
        }
        created.push(el)
        return el
      },
    })

    const onChange = vi.fn()
    slider('Exposure', { min: 0, max: 2, step: 0.1, value: 1 }, onChange)
    const input = created.find(e => e.tagName === 'INPUT') as { value: string; oninput?: () => void }
    const output = created.find(e => e.tagName === 'OUTPUT') as { textContent: string }
    expect(output.textContent).toBe('1.0')

    input.value = 'not-a-number'
    input.oninput?.()
    expect(onChange).not.toHaveBeenCalled()
    expect(output.textContent).toBe('1.0')

    input.value = '1.5'
    input.oninput?.()
    expect(onChange).toHaveBeenCalledWith(1.5)
    expect(output.textContent).toBe('1.5')
  })

  it('clamps non-finite and negative dt safely in WaterSplashController.step', () => {
    const scene = new THREE.Scene()
    const ripples = new Ripples()
    const controller = new WaterSplashController(scene, ripples, { autoPulse: false })
    try {
      expect(controller.step(Number.NaN)).toBe(0)
      expect(controller.step(Number.POSITIVE_INFINITY)).toBe(0)
      expect(controller.step(Number.NEGATIVE_INFINITY)).toBe(0)
      expect(controller.step(-1)).toBe(0)
      expect(controller.step(10)).toBeCloseTo(0.05)
    } finally {
      controller.dispose()
      ripples.dispose()
    }
  })

  it('guards 0x0 viewport sizing, live opticalBloom teardown, and abort cleanup across dev workbenches', () => {
    const lab = readSrc('src/dev/vehicleLab/lab.ts')
    expect(lab).toContain('deferTextureDispose(opticalBloom)')
    expect(lab).toContain('const viewSize = () => [')
    expect(lab).not.toContain('renderer.setSize(innerWidth, innerHeight)')

    const planetScene = readSrc('src/dev/theLab/planetScene.ts')
    expect(planetScene).toContain('!(canvas.clientWidth > 0 && canvas.clientHeight > 0)')
    expect(planetScene).toContain('Math.max(1, canvas.clientWidth) / Math.max(1, canvas.clientHeight)')

    const atmoScene = readSrc('src/dev/theLab/atmosphereScene.ts')
    expect(atmoScene).toContain('!(canvas.clientWidth > 0 && canvas.clientHeight > 0)')

    const splashes = readSrc('src/dev/theLab/waterSplashesWorkbench.ts')
    expect(splashes).toContain('rippleField.dispose()')

    const audio = readSrc('src/dev/theLab/audioWorkbench.ts')
    expect(audio).toContain('for (const id of pendingTimers) clearTimeout(id)')
    expect(audio).toContain('isPlaying = false')

    const atmoWb = readSrc('src/dev/theLab/atmosphereWorkbench.ts')
    expect(atmoWb).toContain("signal.addEventListener('abort', () => clearTimeout(statusTimer), { once: true })")
  })
})
