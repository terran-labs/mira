// Bugs this catches: the setting at 0 changing the haze (every world would shift), the light snapping as a
// gap in the cloud passes overhead, and a non-finite share reaching the fog or the sky light.
import { expect, it } from 'vitest'
import { CELL_EASE_SECONDS, cellHaze, cellShare, cellShareAt, easeCell } from '../../src/world/weather/localWeather'
import { COVER_MOST } from '../../src/fx/post/cloudLook'

it('leaves the haze exactly as it was when off or under open sky', () => {
  expect(cellHaze(1, 0)).toBe(1)
  expect(cellHaze(0, 1)).toBe(1)
  expect(cellHaze(Number.NaN, 1)).toBe(1)
  expect(cellHaze(1, 1)).toBeGreaterThan(1)
})

it('rises smoothly with the cover overhead and stays between 0 and 1', () => {
  let last = 0
  for (let local = 0; local <= COVER_MOST + 0.2; local += 0.005) {
    const share = cellShare(local)
    expect(share).toBeGreaterThanOrEqual(last)
    expect(share - last).toBeLessThan(0.05)
    expect(share).toBeLessThanOrEqual(1)
    last = share
  }
  expect(cellShare(0)).toBe(0)
  expect(cellShare(COVER_MOST)).toBe(1)
  expect(cellShare(Number.NaN)).toBe(0)
})

it('eases toward what is overhead without overshooting, however long the frame', () => {
  let now = 0
  for (let i = 0; i < 6; i++) { const next = easeCell(now, 1, 1 / 60); expect(next).toBeGreaterThan(now); expect(next - now).toBeLessThan(0.03); now = next }
  expect(easeCell(0, 1, 1000)).toBeLessThanOrEqual(1)
  expect(easeCell(0, 1, CELL_EASE_SECONDS)).toBeGreaterThan(0.85)
  expect(easeCell(0.4, Number.NaN, 0.1)).toBe(0.4)
  expect(easeCell(0.4, 1, 0)).toBe(0.4)
})

it('reads a cell where the weather map is thick and open sky where it is thin', () => {
  const cells = 4, data = new Uint8Array(cells * cells * 4)
  // Thick cloud in the +x half of the tile, none in the other.
  for (let z = 0; z < cells; z++) for (let x = 0; x < cells; x++) data[(z * cells + x) * 4] = x >= 2 ? 255 : 0
  const map = { data, cells, size: 400 }
  expect(cellShareAt(map, 100, 0, 0.6, 0.6)).toBeGreaterThan(0.9)
  expect(cellShareAt(map, -100, 0, 0.6, 0.6)).toBe(0)
  expect(cellShareAt(map, Number.NaN, 0, 0.6, 0.6)).toBe(0)
})
