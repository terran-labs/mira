import { describe, expect, it, vi } from 'vitest'
import {
  BANNER_BAND, bannerBandFrame, bannerBandFront, HOLOGRAM_CLEAR, HOLOGRAM_TOP, hologramFront, hologramMaskPosition,
  hologramSample, originalBandSample, originalWipeSample, smootherstep, valueNoise,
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

  // A fresh copy of the module per test (its band cache is module state), with canvases, blob URLs and
  // image decoding stubbed; `run` plays the queued idle slices and settles the encodes.
  async function bandRig(decode: (src: string) => Promise<void> = () => Promise.resolve(), deadline?: () => IdleDeadline) {
    vi.resetModules()
    const canvases: { width: number; height: number }[] = []
    const revoke = vi.fn()
    let urls = 0
    vi.stubGlobal('CSS', { supports: () => true, registerProperty: () => {} })
    vi.stubGlobal('document', {
      createElement: () => {
        const canvas = { width: 0, height: 0, toBlob: (done: (blob: Blob) => void) => done(new Blob(['png'])),
          getContext: () => ({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => {} }) }
        canvases.push(canvas)
        return canvas
      },
      querySelector: () => null,
    })
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:band-${++urls}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke)
    vi.stubGlobal('Image', class { src = ''; decode() { return decode(this.src) } })
    const m = await import('../../src/ui/brand/hologramReveal')
    const queue: (() => void)[] = []
    let peak = 0, slices = 0
    const live = () => canvases.filter(c => c.height > 0).length / 2
    const schedule = (work: (deadline?: IdleDeadline) => void) => { slices++; queue.push(() => work(deadline?.())) }
    const prepare = (ratio: number) => { m.prepareBannerHologram(ratio, schedule); peak = Math.max(peak, live()) }
    const step = () => { queue.shift()?.(); peak = Math.max(peak, live()) }
    const run = async () => {
      for (let guard = 0; guard < 10_000; guard++) {
        while (queue.length) step()
        for (let i = 0; i < 20; i++) await Promise.resolve()
        if (!queue.length) return
      }
    }
    return { m, prepare, step, run, live, peak: () => peak, pairs: () => canvases.length / 2, revoke, slices: () => slices }
  }

  // Bug caught (#747): with the lobby animating every frame no idle period comes, so each slice ran from
  // its timeout with timeRemaining() 0 and did one row: a band took minutes and every card kept the still
  // reveal. A timed-out slice spends the same wall-clock budget as one with no deadline; a real idle
  // period that runs short still stops early. The clock steps per read, so nothing waits.
  it('lets a timed-out idle slice spend its time budget while a short idle period still stops early', async () => {
    const slicesFor = async (deadline?: () => IdleDeadline) => {
      let now = 0
      vi.spyOn(performance, 'now').mockImplementation(() => (now += 0.25))
      const rig = await bandRig(undefined, deadline)
      rig.prepare(4)
      await rig.run()
      expect(rig.m.bannerHologramBand(4)?.ratio).toBe(4)
      vi.restoreAllMocks()
      return rig.slices()
    }
    try {
      const rows = BANNER_BAND.frames * BANNER_BAND.pixelsPerUnit
      const free = await slicesFor()
      const timedOut = await slicesFor(() => ({ didTimeout: true, timeRemaining: () => 0 }))
      const shortIdle = await slicesFor(() => ({ didTimeout: false, timeRemaining: () => 0.5 }))
      // Bounded and yielding: the same slices as the wall-clock budget alone, many of them, not one.
      expect(timedOut).toBe(free)
      expect(timedOut).toBeGreaterThan(1)
      // Useful progress: far fewer slices than rows (it did one row per slice before).
      expect(timedOut).toBeLessThan(rows / 2)
      // A real idle period that runs short still yields after a row.
      expect(shortIdle).toBeGreaterThanOrEqual(rows)
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  // Bug caught (#747 review): resizing or rotating while a band generated ran two generations at once,
  // each with its own 7.6 MiB canvas pair. One pair at a time; a burst ends in the last shape's band.
  it('generates one band at a time and coalesces a burst of shapes to the last one', async () => {
    try {
      const rig = await bandRig()
      // Before any band is ready the first is never cancelled, so a card gets motion soon.
      for (const ratio of [3, 5, 6, 7]) rig.prepare(ratio)
      await rig.run()
      expect(rig.peak()).toBe(1)
      expect(rig.pairs()).toBe(2)                     // 3, then only the last of 5, 6, 7
      expect(rig.m.bannerHologramBand(3)?.ratio).toBe(3)
      expect(rig.m.bannerHologramBand(7)?.ratio).toBe(7)
      expect(rig.m.bannerHologramBand(5)?.ratio).not.toBe(5)   // superseded, served by the nearest
      // Once a band is ready, a newer shape cancels the one in progress; its stale slice does nothing.
      rig.prepare(5); rig.step()
      rig.prepare(6); rig.step()
      rig.prepare(2)
      expect(rig.live()).toBe(1)
      await rig.run()
      expect(rig.peak()).toBe(1)
      expect(rig.live()).toBe(0)
      expect(rig.m.bannerHologramBand(2)?.ratio).toBe(2)
      // Nothing is left stuck: a skipped shape still generates when it is asked for again.
      rig.prepare(5)
      await rig.run()
      expect(rig.m.bannerHologramBand(5)?.ratio).toBe(5)
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  // Bug caught: rotating back to a shape that already has its band kept generating the abandoned one.
  it('stops superseded work when the screen returns to a shape that is ready', async () => {
    try {
      const rig = await bandRig()
      rig.prepare(4)
      await rig.run()
      rig.prepare(6); rig.step()
      expect(rig.live()).toBe(1)
      const made = rig.pairs()
      rig.prepare(4)                                   // back to the ready shape
      expect(rig.live()).toBe(0)
      await rig.run()
      expect(rig.pairs()).toBe(made)                   // nothing new started
      expect(rig.m.bannerHologramBand(6)?.ratio).toBe(4)
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  // A card whose shape differs from the one prepared at startup (a rotated phone) keeps the motion
  // from the nearest ready band instead of dropping to the still pattern on its first open.
  it('serves the nearest ready band while a card of another shape waits for its own', async () => {
    try {
      const rig = await bandRig()
      rig.prepare(3.5)
      expect(rig.m.bannerHologramBand(3.5)).toBeUndefined()   // pending: the still pattern stands in
      await rig.run()
      const desktop = rig.m.bannerHologramBand(3.5)
      expect(desktop?.mask).toMatch(/^url\(blob:band-/)
      expect(rig.m.bannerHologramBand(5.4)).toBe(desktop)       // a portrait phone before its own band exists
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  // Bug caught: a band whose image failed to decode was saved and shown as a blank or broken card, and
  // its object URL leaked. A failed band is dropped, its URLs revoked, its canvases released, it is not
  // retried, and the next shape still generates.
  it('drops a band that fails to decode and recovers with another shape', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    try {
      let fail = true
      const rig = await bandRig(() => fail ? Promise.reject(new Error('decode')) : Promise.resolve())
      rig.prepare(7)
      await rig.run()
      vi.advanceTimersByTime(1500)
      expect(rig.revoke).toHaveBeenCalledWith('blob:band-1')
      expect(rig.m.bannerHologramBand(7)).toBeUndefined()
      expect(rig.live()).toBe(0)
      const made = rig.pairs()
      rig.prepare(7)                                   // not retried on every open
      expect(rig.pairs()).toBe(made)
      fail = false
      rig.prepare(3)
      await rig.run()
      expect(rig.m.bannerHologramBand(3)?.ratio).toBe(3)
      expect(rig.m.bannerHologramBand(7)?.ratio).toBe(3)   // the failed shape is served by the nearest
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })
})
