import { describe, expect, it } from 'vitest'
import { SLAB_STEP, columnExtremes, columnSpan, deckSlab, widenSlab } from '../../src/fx/post/cloudColumns'
import { MOIST_TOP } from '../../src/fx/post/cloudLook'
import type { ColumnTable } from '../../src/world/weather/movingWeather'

/** What movingWeather.ts hands over for a layout, from its bytes. */
const tableOf = (data: Uint8Array): ColumnTable => {
  const least = new Uint8Array(65536).fill(255), most = new Uint8Array(65536)
  for (let i = 0; i < data.length; i += 4) {
    const key = (data[i + 1] << 8) | data[i + 2]
    least[key] = Math.min(least[key], data[i + 3]); most[key] = Math.max(most[key], data[i + 3])
  }
  return { least, most }
}
/** A layout of slow waves of weather over 48 by 48 cells, `on` cells further along its way. */
const N = 48
const layout = (on: number, storm = 0): Uint8Array => {
  const data = new Uint8Array(N * N * 4), wave = (v: number) => 0.5 + 0.5 * Math.sin(v * Math.PI * 2 / N)
  for (let z = 0, o = 0; z < N; z++) for (let x = 0; x < N; x++, o += 4) {
    data[o] = 255 * wave(x - on)
    data[o + 1] = Math.min(255, 150 * wave(x - on + 9) + storm * wave(z * 2))
    data[o + 2] = 255 * wave(z + x - on)
    data[o + 3] = 200 * wave(z - 7)
  }
  return data
}
const START = (): [number, number] => [Infinity, -Infinity]
const SETTINGS = [[1, 0.5, 1], [0.65, 0.3, 0.6], [0, 0.5, 1], [0.65, 0.5, 0]] as const

describe('the slab the march covers while weather travels (#954)', () => {
  it('misses no column of any moment between two layouts', () => {
    for (const [spread, usual, share] of SETTINGS) for (const [a, b] of [[layout(0), layout(1)], [layout(5, 60), layout(6, 90)]]) {
      const slab = START()
      widenSlab(slab, tableOf(a), spread, usual, share); widenSlab(slab, tableOf(b), spread, usual, share)
      let under = 0, over = 0
      for (const t of [0, 0.25, 0.5, 0.75, 1]) for (let i = 0; i < a.length; i += 4) {
        const at = (c: number) => Math.round(a[i + c] + (b[i + c] - a[i + c]) * t) / 255
        const span = columnSpan(usual + (at(1) - usual) * share, at(2), spread, MOIST_TOP * share, undefined, at(3) * share)
        under = Math.max(under, slab[0] - span.base); over = Math.max(over, span.top - slab[1])
      }
      expect(under).toBeLessThanOrEqual(0); expect(over).toBeLessThanOrEqual(0)
    }
  })

  it('never narrows on the way, moves in whole steps and stays inside the widest slab', () => {
    for (const [spread, usual, share] of SETTINGS) {
      const slab = START(), widest = deckSlab(spread)
      let before: [number, number] = [Infinity, -Infinity]
      // A storm grows and dies again.
      for (const storm of [0, 40, 80, 105, 60, 20, 0]) {
        widenSlab(slab, tableOf(layout(storm / 10, storm)), spread, usual, share)
        expect(slab[0]).toBeLessThanOrEqual(before[0]); expect(slab[1]).toBeGreaterThanOrEqual(before[1])
        for (const side of [0, 1]) if (slab[side] !== widest[side]) expect(slab[side] / SLAB_STEP).toBeCloseTo(Math.round(slab[side] / SLAB_STEP), 9)
        expect(slab[0]).toBeGreaterThanOrEqual(widest[0]); expect(slab[1]).toBeLessThanOrEqual(widest[1])
        before = [slab[0], slab[1]]
      }
    }
  })

  it('holds everything the slab of still weather holds, less than one step wider', () => {
    for (const [spread, usual, share] of SETTINGS) {
      const data = layout(3, 50), slab = widenSlab(START(), tableOf(data), spread, usual, share), still = columnExtremes(data, spread, usual, share)
      expect(slab[0]).toBeLessThanOrEqual(still[0]); expect(slab[1]).toBeGreaterThanOrEqual(still[1])
      expect(still[0] - slab[0]).toBeLessThan(SLAB_STEP); expect(slab[1] - still[1]).toBeLessThan(SLAB_STEP)
    }
  })
})
