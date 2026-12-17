import { describe, expect, it, vi } from 'vitest'
import {
  BANNER_BAND, bannerBandFrame, bannerBandFront, bannerHologramBand, HOLOGRAM_CLEAR, HOLOGRAM_TOP, hologramFront, hologramMaskPosition,
  hologramSample, originalBandSample, originalWipeSample, prepareBannerHologram, smootherstep, valueNoise,
} from '../../src/ui/brand/hologramReveal'

describe('shared logo and biome banner reveal', () => {
  it('places the same top-first frontier on the logo surface and the scrolling banner mask', () => {
    for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
      const front = hologramFront(progress, 0, 1)
      // A three-pane-height mask at CSS position p is offset by two pane heights times p.
      const distanceAtTop = 1.5 - 2 * hologramMaskPosition(progress) / 100
      expect(distanceAtTop).toBeCloseTo(1 - front)
    }
    expect(1 - hologramFront(0, 0, 1)).toBeCloseTo(HOLOGRAM_CLEAR)
    expect(-hologramFront(1, 0, 1)).toBeCloseTo(HOLOGRAM_TOP)
  })

  it('has a feather and visible seam only between the clear and fully revealed regions', () => {
    expect(hologramSample(0.4, HOLOGRAM_CLEAR)).toEqual({ coverage: 0, glow: 0 })
    expect(hologramSample(0.4, HOLOGRAM_TOP)).toEqual({ coverage: 1, glow: 0 })
    const seam = hologramSample(0.4, -0.012)
    expect(seam.coverage).toBeGreaterThan(0)
    expect(seam.coverage).toBeLessThan(1)
    expect(seam.glow).toBeGreaterThan(0)
    expect(hologramSample(0.4, NaN)).toEqual({ coverage: 0, glow: 0 })
  })

  // Bug caught (#747): the shared reveal replaced the original hologram's drifting grain and rolling
  // scan with a still pattern. The banner's frames come from the original, which moves in time.
  it('plays the original moving hologram, hidden before and whole after', () => {
    for (const [x, y, z] of [[0, 0, 0], [3.2, 7.7, 1.1], [-4.5, 2.25, 9.9]]) {
      const n = valueNoise(x, y, z)
      expect(n).toBeGreaterThanOrEqual(0)
      expect(n).toBeLessThanOrEqual(1)
      expect(valueNoise(x, y, z)).toBe(n)
    }
    for (const x of [0.1, 0.5, 0.9]) for (const v of [0, 0.5, 1]) {
      expect(originalWipeSample(x, v, 3, 0).mask).toBe(0)
      expect(originalWipeSample(x, v, 3, 1)).toEqual({ mask: 1, light: [0, 0, 0, 0] })
    }
    // Mid-reveal the same point of the surface changes as the hologram clock runs.
    const at = (seconds: number) => Array.from({ length: 24 }, (_, i) => originalWipeSample(i / 24, 0.55, seconds, 0.5).mask)
    expect(at(2).some((mask, i) => Math.abs(mask - at(2.4)[i]) > 0.02)).toBe(true)
  })

  // Bug caught (#747): the card's reveal must start hidden, end whole and never run backwards, on the
  // logo's 0.8 s smootherstep clock, whatever the card's height and the logo's size on screen.
  it('runs the card frontier from above the card to below it, one way', () => {
    expect(smootherstep(0)).toBe(0)
    expect(smootherstep(1)).toBe(1)
    for (const [height, unit] of [[342, 98], [299, 55], [520, 40]]) {
      expect(bannerBandFront(0, height, unit)).toBeCloseTo(-0.3 * unit)
      expect(bannerBandFront(1, height, unit)).toBeCloseTo(height + 0.3 * unit)
      const fronts = Array.from({ length: BANNER_BAND.frames }, (_, k) => bannerBandFront(bannerBandFrame(k).wipe, height, unit))
      expect(fronts.every((front, k) => k === 0 || front > fronts[k - 1])).toBe(true)
    }
  })

  // Bug caught: a band cut off where the card shows it (a hard line above or below the frontier), or a
  // visible seam where the band tiles across the card.
  it('is whole above its band, empty below it, and tiles without a seam', () => {
    for (const wipe of [0.2, 0.5, 0.8]) for (const x of [0.1, 0.7, 1.6]) {
      const above = originalBandSample(x, 2, 0.5, 7.5, wipe, BANNER_BAND.tileUnits)
      expect(above.mask).toBeCloseTo(1, 2)
      expect(above.light[3]).toBeLessThan(0.01)
      expect(originalBandSample(x, 2, -0.5, 7.5, wipe, BANNER_BAND.tileUnits).mask).toBeLessThan(0.01)
      for (const ahead of [-0.2, 0, 0.1]) {
        const here = originalBandSample(x, 2 - ahead, ahead, 7.5, wipe, BANNER_BAND.tileUnits)
        const tiled = originalBandSample(x + BANNER_BAND.tileUnits, 2 - ahead, ahead, 7.5, wipe, BANNER_BAND.tileUnits)
        expect(tiled.mask).toBeCloseTo(here.mask, 6)
      }
    }
    // The frontier carries the logo's light: tint, seam and sparks somewhere along it.
    const lit = Array.from({ length: 40 }, (_, i) => originalBandSample(i / 20, 1.5, 0, 7.5, 0.5, BANNER_BAND.tileUnits).light[3])
    expect(Math.max(...lit)).toBeGreaterThan(0.4)
  })

  // A card whose shape differs from the one prepared at startup (a rotated phone) keeps the motion
  // from the nearest ready band instead of dropping to the still pattern on its first open.
  it('serves the nearest ready band while a card of another shape waits for its own', async () => {
    const canvas = () => ({
      width: 0, height: 0,
      getContext: () => ({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => {} }),
      toBlob: (done: (blob: Blob) => void) => done(new Blob(['png'])),
    })
    vi.stubGlobal('CSS', { supports: () => true, registerProperty: () => {} })
    vi.stubGlobal('document', { createElement: canvas })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:band' })
    vi.stubGlobal('Image', class { src = ''; decode() { return Promise.resolve() } })
    try {
      const queued: (() => void)[] = []
      prepareBannerHologram(3.5, work => queued.push(work))
      expect(bannerHologramBand(3.5)).toBeUndefined()   // pending: the still pattern stands in
      while (queued.length) queued.shift()!()
      await new Promise(done => setTimeout(done, 0))
      const desktop = bannerHologramBand(3.5)
      expect(desktop?.mask).toBe('url(blob:band)')
      expect(bannerHologramBand(5.4)).toBe(desktop)        // a portrait phone before its own band exists
    } finally {
      vi.unstubAllGlobals()
    }
  })

  // Bug caught: a band whose image failed to decode was saved and shown as a blank or broken card, and
  // its object URL leaked. A failed band is dropped, its URL revoked, and the cards keep what worked.
  it('drops a band that fails to decode and keeps serving the one that works', async () => {
    const working = bannerHologramBand(3.5)
    const revoke = vi.fn()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    vi.stubGlobal('CSS', { supports: () => true, registerProperty: () => {} })
    vi.stubGlobal('document', {
      createElement: () => ({ width: 0, height: 0, toBlob: (done: (blob: Blob) => void) => done(new Blob(['png'])),
        getContext: () => ({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => {} }) }),
      querySelector: () => null,
    })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:broken', revokeObjectURL: revoke })
    vi.stubGlobal('Image', class { src = ''; decode() { return Promise.reject(new Error('decode')) } })
    try {
      const queued: (() => void)[] = []
      prepareBannerHologram(7, work => queued.push(work))
      while (queued.length) queued.shift()!()
      for (let i = 0; i < 20; i++) await Promise.resolve()
      vi.advanceTimersByTime(1500)
      expect(revoke).toHaveBeenCalledWith('blob:broken')
      expect(bannerHologramBand(7)).toBe(working)
      prepareBannerHologram(7, work => queued.push(work))   // not retried on every open
      expect(queued).toHaveLength(0)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})
