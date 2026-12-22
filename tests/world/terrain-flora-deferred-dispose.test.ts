import { describe, expect, it, vi } from 'vitest'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { SwishField } from '../../src/world/terrain/swish'
import { SeaWake } from '../../src/world/terrain/seaWake'
import { PuddleField } from '../../src/world/terrain/vegBlend'
import { materials as faunaMaterials } from '../../src/world/creatures/worldFauna/sculpt'

function withFakeRaf(fn: (flushOne: () => void, pending: () => number) => void): void {
  const queue: Array<() => void> = []
  const origRaf = globalThis.requestAnimationFrame
  ;(globalThis as unknown as { requestAnimationFrame?: (cb: () => void) => number }).requestAnimationFrame = (cb) => {
    queue.push(cb)
    return queue.length
  }
  try {
    fn(
      () => {
        const batch = queue.splice(0, queue.length)
        for (const cb of batch) cb()
      },
      () => queue.length,
    )
  } finally {
    if (origRaf === undefined) delete (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame
    else globalThis.requestAnimationFrame = origRaf
  }
}

describe('terrain, flora, and fauna deferred GPU texture disposal', () => {
  it('defers GPU texture disposal across two animation frames in browser environments for ClipmapField, SwishField, SeaWake, PuddleField, and worldFauna', () => {
    withFakeRaf((flushOne, pending) => {
      const clipmap = new ClipmapField()
      const swish = new SwishField()
      const wake = new SeaWake()
      const puddle = new PuddleField()
      const fauna = faunaMaterials(false)

      const spies = [
        vi.spyOn(clipmap.atlas, 'dispose'),
        vi.spyOn(swish.texture, 'dispose'),
        vi.spyOn(wake.texture, 'dispose'),
        vi.spyOn(puddle.texture, 'dispose'),
        vi.spyOn(fauna.fur.map!, 'dispose'),
      ]

      clipmap.dispose()
      swish.dispose()
      wake.dispose()
      puddle.dispose()
      fauna.dispose()

      // Immediately after dispose(): 0 GPU textures destroyed synchronously, 5 queued on rAF 1.
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(0)
      expect(pending()).toBe(5)

      // After 1 rAF: still 0 destroyed, 5 queued on rAF 2.
      flushOne()
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(0)
      expect(pending()).toBe(5)

      // After 2 rAFs: every backing GPU texture is disposed cleanly once.
      flushOne()
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1)
      expect(pending()).toBe(0)
    })
  })
})
