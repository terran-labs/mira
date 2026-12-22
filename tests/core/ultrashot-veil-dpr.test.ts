import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import '../../src/fx/post/params'
import { QualityController, qualityLevel, qualityProfile } from '../../src/core/quality'

const savedParams = params.snapshot('all')

afterEach(() => {
  params.applySnapshot(savedParams)
})

describe('QualityController.withUltraCapture veil suppression and capture DPR preservation', () => {
  it('preserves full capture pixelRatio, suppresses veil hooks through restore microtasks, and restores prior state cleanly', async () => {
    // Phone profile (1) at Medium level (2): Ultra preset uses pixelRatio 1.35 while device DPR is 2.0.
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 2)

    const ratios: number[] = []
    let currentRatio = 0.9
    const fakeRenderer = {
      backend: { isWebGPUBackend: true },
      setPixelRatio: (r: number) => { currentRatio = r; ratios.push(r) },
      getPixelRatio: () => currentRatio,
    }

    const q = new QualityController()
    q.attachRenderer(fakeRenderer as never)
    q.setLevel(2)
    const ratioBefore = currentRatio

    const manualSpy = vi.fn((_level: number, apply: () => void) => apply())
    const postSpy = vi.fn((_label: string, apply: () => void) => apply())
    q.manualChange = manualSpy
    q.preparePostChange = postSpy

    // Mirror main.ts's post.* microtask listener: inspect isUltraCapturing when the microtask fires.
    const microtaskSawUltraCapturing: boolean[] = []
    let queued = false
    const unsub = params.onChange((id) => {
      if (id.startsWith('post.') && !queued) {
        queued = true
        queueMicrotask(() => {
          queued = false
          microtaskSawUltraCapturing.push(q.isUltraCapturing)
        })
      }
    })

    try {
      ratios.length = 0
      const capturedRatio = await q.withUltraCapture(async () => {
        expect(q.isUltraCapturing).toBe(true)
        expect(q.governor.level).toBe(5)
        // Re-applying during Ultra capture must keep 2.0x DPR, never dropping to mobile Ultra's 1.35x.
        ;(q as unknown as { apply(by?: 'player' | 'governor' | 'start'): void }).apply('governor')
        return currentRatio
      }, 2.0)

      expect(capturedRatio).toBe(2.0)
      expect(ratios).not.toContain(1.35)
      expect(q.isUltraCapturing).toBe(false)
      expect(q.governor.level).toBe(2)
      expect(currentRatio).toBe(ratioBefore)
      expect(q.manualChange).toBe(manualSpy)
      expect(q.preparePostChange).toBe(postSpy)
      expect(manualSpy).not.toHaveBeenCalled()
      expect(postSpy).not.toHaveBeenCalled()
      // Every microtask queued by temporary Ultra preset enter/restore ran while isUltraCapturing was still true.
      expect(microtaskSawUltraCapturing.length).toBeGreaterThan(0)
      expect(microtaskSawUltraCapturing.every(Boolean)).toBe(true)
    } finally {
      unsub()
      q.dispose()
    }
  })

  it('restores isUltraCapturing, veil hooks, level, and DPR even if capture throws', async () => {
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 2)

    let currentRatio = 0.9
    const fakeRenderer = {
      backend: { isWebGPUBackend: true },
      setPixelRatio: (r: number) => { currentRatio = r },
      getPixelRatio: () => currentRatio,
    }
    const q = new QualityController()
    q.attachRenderer(fakeRenderer as never)
    q.setLevel(2)
    const ratioBefore = currentRatio

    const manualSpy = vi.fn((_level: number, apply: () => void) => apply())
    const postSpy = vi.fn((_label: string, apply: () => void) => apply())
    q.manualChange = manualSpy
    q.preparePostChange = postSpy

    try {
      await expect(q.withUltraCapture(async () => {
        expect(q.isUltraCapturing).toBe(true)
        expect(currentRatio).toBe(2.0)
        throw new Error('simulated capture failure')
      }, 2.0)).rejects.toThrow('simulated capture failure')

      expect(q.isUltraCapturing).toBe(false)
      expect(q.governor.level).toBe(2)
      expect(currentRatio).toBe(ratioBefore)
      expect(q.manualChange).toBe(manualSpy)
      expect(q.preparePostChange).toBe(postSpy)
    } finally {
      q.dispose()
    }
  })
})
