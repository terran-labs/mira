import { describe, expect, it } from 'vitest'
import { coverWheelPatch, wheelFootprints, wheelTrail } from '../../src/world/flora/wheelPrints'
import { sierraMeadowClump, sierraRush, sierraSward } from '../../src/world/terrain/elevationUndergrowth'
import {
  bellflower, farTuft, flowerTuft, reeds, seedGrass, sierraBankSeedHeads, sierraTurf, tuft,
} from '../../src/world/terrain/flora'
import {
  coverSwishHold, coverSwishRise, type Footprint, SWISH_CELL, SWISH_N, SwishField, unpackTrackFoot,
} from '../../src/world/terrain/swish'

// A stalk at the edge of a tyre track can belong to a clump centred outside it.
// Find its actual base from the two bottom corners of its first triangle.
function roots(g: ReturnType<typeof tuft>) {
  const pos = g.getAttribute('position'), col = g.getAttribute('color')
  const feet = []
  for (let i = 0; i < pos.count; i += 3) {
    if (pos.getY(i) > 0 || pos.getY(i + 1) > 0 || pos.getY(i + 2) <= 0) continue
    const foot = unpackTrackFoot(col.itemSize === 4 ? col.getW(i + 2) : 0)
    const x = (pos.getX(i) + pos.getX(i + 1)) / 2, z = (pos.getZ(i) + pos.getZ(i + 1)) / 2
    // Allow for the millimetre packing and slightly asymmetric blade bases.
    expect(Math.hypot(foot.x - x, foot.z - z)).toBeLessThan(0.002)
    feet.push(foot)
  }
  expect(feet.length).toBeGreaterThan(1)
  return feet
}

// Read the same four texels as the linear sampler. Reading just the cell
// containing the root misses the loss of pressure halfway between rows.
function sampled(field: SwishField, x: number, z: number) {
  const u = x / SWISH_CELL - 0.5, v = z / SWISH_CELL - 0.5
  const i = Math.floor(u), j = Math.floor(v)
  const wrap = (n: number) => (n + SWISH_N) % SWISH_N
  const cell = (a: number, b: number) => field.data[4 * (wrap(b) * SWISH_N + wrap(a)) + 2]
  const row = (b: number) => cell(i, b) + (cell(i + 1, b) - cell(i, b)) * (u - i)
  return Math.min(1, (row(j) + (row(j + 1) - row(j)) * (v - j)) * field.top / 255)
}

describe('tall plants in wheel tracks', () => {
  it.each([false, true])('each blade or flowering stalk bends at its own root (far %s)', far => {
    for (const g of [
      (far ? farTuft : tuft)(8, 0.5, 0, 0), seedGrass(5, 0.6, 0, 0, 0.16, far), reeds(),
      flowerTuft(0.4, 4, 5, 0.05, 0, 0, far), bellflower(0.4, 0, far), sierraBankSeedHeads(far),
      sierraTurf(far), sierraMeadowClump(far), sierraRush(far), sierraSward(far),
    ]) roots(g)
  })

  it('keeps tall blades under the tyre laid down across cell boundaries, then lets them rise', () => {
    const feet = [...roots(sierraMeadowClump()), ...roots(sierraRush())]
    const width = coverWheelPatch.value / 2
    const wheels = [{ x: 0, y: 0, z: 0, radius: 0.4, width }]
    const rise = coverSwishRise.value, hold = coverSwishHold.value
    for (const x of [0, SWISH_CELL / 4, SWISH_CELL / 2]) {
      const field = new SwishField(), trail = wheelTrail(1), prints: Footprint[] = []
      for (let i = 12; i >= -12; i--) {
        const n = wheelFootprints({ x, y: 0.4, z: i * SWISH_CELL / 2 }, { x: 0, y: 0, z: 0, w: 1 },
          wheels, () => 0, 0, -1, trail, prints, 0, 0)
        field.update(1 / 60, 0, 0, prints, n, rise, hold)
      }
      const track = () => feet.filter(p => Math.abs(p.x) < width / 2).map(p => sampled(field, x + p.x, p.z))
      field.update(hold / 2, 0, 0, [], 0, rise, hold)
      expect(Math.min(...track())).toBe(1)
      expect(sampled(field, x + coverWheelPatch.value / 2 + 1.5 * SWISH_CELL, 0)).toBe(0)
      field.update(hold / 2 + rise / 2, 0, 0, [], 0, rise, hold)
      expect(Math.max(...track())).toBeLessThan(1)
      expect(Math.min(...track())).toBeGreaterThan(0)
      field.update(rise, 0, 0, [], 0, rise, hold)
      expect(Math.max(...track())).toBe(0)
      field.dispose()
    }
  })
})
