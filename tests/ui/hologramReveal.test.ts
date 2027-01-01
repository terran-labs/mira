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
  // image decoding stubbed; `run` plays the queued idle slices and settles the encodes. The rig's band
  // is RIG_UNIT pixels per logo height instead of the real 96: the same frames, shape, scheduler, cancel,
  // encode and decode paths at a small fraction of the pixel work. Only this fresh module copy changes;
  // the real defaults (checked full size above) stand. Its clock steps per read, so the rows a slice
  // does depend on the code, not on this machine's speed.
  const RIG_UNIT = 4
  async function bandRig(decode: (src: string) => Promise<void> = () => Promise.resolve(), deadline?: () => IdleDeadline) {
    vi.resetModules()
    const canvases: { width: number; height: number }[] = []
    const revoke = vi.fn()
    let urls = 0, puts = 0, now = 0
    vi.stubGlobal('CSS', { supports: () => true, registerProperty: () => {} })
    vi.stubGlobal('document', {
      createElement: () => {
        const canvas = { width: 0, height: 0, toBlob: (done: (blob: Blob) => void) => done(new Blob(['png'])),
          getContext: () => ({ createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }), putImageData: () => { puts++ } }) }
        canvases.push(canvas)
        return canvas
      },
      querySelector: () => null,
    })
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:band-${++urls}`)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke)
    vi.stubGlobal('Image', class { src = ''; decode() { return decode(this.src) } })
    const m = await import('../../src/ui/brand/hologramReveal')
    Object.assign(m.BANNER_BAND, { pixelsPerUnit: RIG_UNIT })
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 0.25))
    const queue: (() => void)[] = []
    let peak = 0
    const live = () => canvases.filter(c => c.height > 0).length / 2
    const schedule = (work: (deadline?: IdleDeadline) => void) => { queue.push(() => work(deadline?.())) }
    const prepare = (ratio: number) => { m.prepareBannerHologram(ratio, schedule); peak = Math.max(peak, live()) }
    const step = () => { queue.shift()?.(); peak = Math.max(peak, live()) }
    const run = async () => {
      for (let guard = 0; guard < 10_000; guard++) {
        while (queue.length) step()
        for (let i = 0; i < 20; i++) await Promise.resolve()
        if (!queue.length) return
      }
    }
    // Frames written so far: each finished frame of rows is put once on the matte and once on the light.
    return { m, prepare, step, run, live, peak: () => peak, pairs: () => canvases.length / 2, revoke, framesDone: () => puts / 2, queued: () => queue.length }
  }

  // Bug caught (#747): with the lobby animating every frame no idle period comes, so each slice ran from
  // its timeout with timeRemaining() 0 and did one row: a band took minutes and every card kept the still
  // reveal. A slice run from its timeout now spends its time budget: whole frames of rows, yet not the
  // whole band. A real idle period that runs short still stops after a row.
  it('lets a timed-out idle slice make real progress while a short idle period still yields each row', async () => {
    try {
      const timedOut = await bandRig(undefined, () => ({ didTimeout: true, timeRemaining: () => 0 }))
      const { frames, pixelsPerUnit } = timedOut.m.BANNER_BAND
      timedOut.prepare(4)
      timedOut.step()
      expect(timedOut.framesDone()).toBeGreaterThanOrEqual(1)      // more than one row (it was one before)
      expect(timedOut.framesDone()).toBeLessThan(frames)            // bounded: it yielded
      expect(timedOut.m.bannerHologramBand(4)).toBeUndefined()
      await timedOut.run()
      expect(timedOut.m.bannerHologramBand(4)?.ratio).toBe(4)
      // A clean rig for the second case: fresh module, globals and spies (bandRig makes them again).
      vi.unstubAllGlobals()
      vi.restoreAllMocks()

      const shortIdle = await bandRig(undefined, () => ({ didTimeout: false, timeRemaining: () => 0.5 }))
      shortIdle.prepare(4)
      for (let i = 1; i < pixelsPerUnit; i++) shortIdle.step()
      expect(shortIdle.framesDone()).toBe(0)                         // a row per slice: no frame yet
      await shortIdle.run()
      expect(shortIdle.m.bannerHologramBand(4)?.ratio).toBe(4)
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

  // The worker and the idle fallback write the same pixels: one pure fill (fillBandRow), checked here
  // against the sampler it calls, so the background band is the same moving hologram.
  it('fills a band row with the original sampler, the same on either path', async () => {
    const m = await import('../../src/ui/brand/hologramReveal')
    const spec = { key: 4, frames: 6, pixelsPerUnit: 8, tileUnits: 3, clockStart: 7.3 }, width = 24
    const matte = new Uint8ClampedArray(width * 4), light = new Uint8ClampedArray(width * 4)
    m.fillBandRow(spec, 2, 3, matte, light, 0)
    const { tau, wipe } = m.bannerBandFrame(2, 6), seconds = 7.3 + tau * m.BANNER_HOLOGRAM_MS / 1000
    const front = m.bannerBandFront(wipe, 4, 1), ahead = 0.5 - 3.5 / 8
    for (const x of [0, 7, 23]) {
      const want = m.originalBandSample((x + 0.5) / 8, ahead - front, ahead, seconds, wipe, 3)
      expect(Math.abs(matte[x * 4 + 3] - want.mask * 255)).toBeLessThanOrEqual(1)
      expect(Math.abs(light[x * 4 + 3] - want.light[3] * 255)).toBeLessThanOrEqual(1)
    }
  })

  // Background preparation (#747): a worker makes the band from lobby start, so a skipped opening's
  // first tap already has motion. A fake worker answers with two images; the main thread only decodes.
  function fakeWorker(mode: 'ok' | 'error' | 'silent', made: { terminated: number; posted: unknown[] }) {
    return class {
      onmessage: ((e: { data: unknown }) => void) | null = null
      onerror: ((e: { preventDefault(): void }) => void) | null = null
      onmessageerror: (() => void) | null = null
      constructor() { if (mode === 'error' && made.posted.length > 9) throw new Error('blocked') }
      postMessage(data: unknown) {
        made.posted.push(data)
        queueMicrotask(() => {
          if (mode === 'ok') this.onmessage?.({ data: { mask: new Blob(['m']), light: new Blob(['l']) } })
          else if (mode === 'error') this.onerror?.({ preventDefault() {} })
        })
      }
      terminate() { made.terminated++ }
    }
  }
  it('prepares the band in a worker without an idle slice, then releases the worker', async () => {
    try {
      const made = { terminated: 0, posted: [] as unknown[] }
      vi.stubGlobal('Worker', fakeWorker('ok', made))
      vi.stubGlobal('OffscreenCanvas', class { convertToBlob() {} })
      const rig = await bandRig()
      rig.prepare(4)
      for (let i = 0; i < 20; i++) await Promise.resolve()
      expect(rig.m.bannerHologramBand(4)?.ratio).toBe(4)
      expect(rig.m.bannerHologramBand(4)?.mask).toMatch(/^url\(blob:band-/)
      expect(made.posted).toHaveLength(1)
      expect(made.terminated).toBe(1)
      expect(rig.pairs()).toBe(0)                      // no main-thread canvases, no slices
      // A newer shape gets its own worker; one band in flight, the superseded worker terminated.
      rig.prepare(6); rig.prepare(2)
      for (let i = 0; i < 40; i++) await Promise.resolve()
      expect(rig.m.bannerHologramBand(2)?.ratio).toBe(2)
      expect(made.terminated).toBe(made.posted.length)
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  it('falls back to idle slices when the worker fails or is slow, and stops trying it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      for (const mode of ['error', 'silent'] as const) {
        const made = { terminated: 0, posted: [] as unknown[] }
        vi.stubGlobal('Worker', fakeWorker(mode, made))
        vi.stubGlobal('OffscreenCanvas', class { convertToBlob() {} })
        const rig = await bandRig()
        rig.prepare(4)
        for (let i = 0; i < 20; i++) await Promise.resolve()
        if (mode === 'silent') vi.advanceTimersByTime(6001)
        expect(made.terminated).toBe(1)
        await rig.run()
        expect(rig.m.bannerHologramBand(4)?.ratio).toBe(4)  // made in idle slices instead
        expect(rig.pairs()).toBe(1)
        rig.prepare(7)
        await rig.run()
        expect(made.posted).toHaveLength(1)                  // the worker is not tried again
        expect(rig.m.bannerHologramBand(7)?.ratio).toBe(7)
        vi.unstubAllGlobals()
        vi.restoreAllMocks()
      }
    } finally {
      vi.useRealTimers()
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

  // Bug caught (#1553): lobby hologram baking continued firing requestIdleCallback slices or worker
  // decodes during post-reveal gameplay when entering gameplay or via direct-link entry.
  it('pauses idle baking while playing and resumes cleanly when returning to the lobby', async () => {
    try {
      const rig = await bandRig(undefined, () => ({ didTimeout: true, timeRemaining: () => 0 }))
      rig.prepare(4)
      rig.step()
      const framesBeforePause = rig.framesDone()
      expect(framesBeforePause).toBeGreaterThan(0)

      rig.m.setBannerHologramPaused(true)
      // Running the already-queued idle callback while paused must do no pixel work or reschedule.
      rig.step()
      expect(rig.framesDone()).toBe(framesBeforePause)
      expect(rig.queued()).toBe(0)

      // Requesting another shape while paused defers until unpaused.
      rig.prepare(6)
      expect(rig.queued()).toBe(0)

      rig.m.setBannerHologramPaused(false)
      await rig.run()
      expect(rig.m.bannerHologramBand(4)?.ratio).toBe(4)
      expect(rig.m.bannerHologramBand(6)?.ratio).toBe(6)
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  it('pauses an in-flight worker on gameplay entry without marking workers broken, and resumes on lobby return', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      let respond: ((data: unknown) => void) | undefined
      const made = { terminated: 0, posted: [] as unknown[] }
      vi.stubGlobal('Worker', class {
        onmessage: ((e: { data: unknown }) => void) | null = null
        onerror: ((e: { preventDefault(): void }) => void) | null = null
        onmessageerror: (() => void) | null = null
        postMessage(data: unknown) {
          made.posted.push(data)
          respond = payload => this.onmessage?.({ data: payload })
        }
        terminate() { made.terminated++ }
      })
      vi.stubGlobal('OffscreenCanvas', class { convertToBlob() {} })
      const rig = await bandRig()
      rig.prepare(4)
      expect(made.posted).toHaveLength(1)

      // Entering gameplay terminates the in-flight worker and queues the shape for lobby return.
      rig.m.setBannerHologramPaused(true)
      expect(made.terminated).toBe(1)
      vi.advanceTimersByTime(7000)
      expect(rig.pairs()).toBe(0)
      expect(rig.m.bannerHologramBand(4)).toBeUndefined()

      // Returning to the lobby restarts the worker cleanly and finishes the band.
      rig.m.setBannerHologramPaused(false)
      expect(made.posted).toHaveLength(2)
      respond?.({ mask: new Blob(['m']), light: new Blob(['l']) })
      for (let i = 0; i < 20; i++) await Promise.resolve()
      expect(rig.m.bannerHologramBand(4)?.ratio).toBe(4)
      expect(made.terminated).toBe(2)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })
})
