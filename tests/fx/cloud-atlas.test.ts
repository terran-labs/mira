/**
 * The cloud volume's baked noise and the weather map (issue #384). Each case names what a player
 * would see if it failed: a seam across the sky at every tile of the noise or the world, a sky
 * that is empty or solid because a channel came out flat, clouds that differ between two players
 * in one room, or cap cloud that ignores the mountains.
 */
import { describe, expect, it } from 'vitest'
import { DETAIL_SIZE, SHAPE_SIZE, bakeCloudDetail, bakeCloudShape, cloudAtlas } from '../../src/fx/post/cloudAtlas'
import { RECIPE_IDS } from '../../shared/recipes'
import { buildWeatherMap, sampleWeatherMap } from '../../src/world/weather/weatherMap'

/**
 * The largest step between neighbouring voxels across the wrap (last to first) and inside the
 * volume, per channel, along each axis.
 */
function steps(data: Uint8Array, n: number, channels: number) {
  const at = (x: number, y: number, z: number, c: number) => data[((z * n + y) * n + x) * 4 + c]
  const seam = new Array(channels).fill(0), inside = new Array(channels).fill(0)
  for (let c = 0; c < channels; c++) for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const d = Math.max(Math.abs(at(i, a, b, c) - at(j, a, b, c)), Math.abs(at(a, i, b, c) - at(a, j, b, c)), Math.abs(at(a, b, i, c) - at(a, b, j, c)))
      if (j === 0) seam[c] = Math.max(seam[c], d); else inside[c] = Math.max(inside[c], d)
    }
  }
  return { seam, inside }
}

describe('cloud noise atlas', () => {
  const shape = bakeCloudShape(), detail = bakeCloudDetail()

  it('wraps in every direction with no seam', () => {
    for (const [data, n, channels] of [[shape, SHAPE_SIZE, 4], [detail, DETAIL_SIZE, 3]] as const) {
      const { seam, inside } = steps(data, n, channels)
      // Across the wrap the noise changes no faster than it does anywhere else.
      for (let c = 0; c < channels; c++) expect(seam[c], `channel ${c}`).toBeLessThanOrEqual(inside[c])
    }
  })

  it('fills every channel it is read from, so no sky is empty or solid', () => {
    for (const [data, channels] of [[shape, 4], [detail, 3]] as const) {
      for (let c = 0; c < channels; c++) {
        let low = 255, high = 0
        for (let i = c; i < data.length; i += 4) { if (data[i] < low) low = data[i]; if (data[i] > high) high = data[i] }
        expect(high - low, `channel ${c}`).toBeGreaterThan(128)
      }
    }
  })

  it('is the same on every bake, so every player sees the same clouds', () => {
    expect(bakeCloudShape()).toEqual(shape)
    expect(bakeCloudDetail()).toEqual(detail)
  })

  it('is baked once and shared', () => {
    const atlas = cloudAtlas()
    expect(cloudAtlas()).toBe(atlas)
    expect(atlas.shape.image.width).toBe(SHAPE_SIZE)
    expect(atlas.detail.image.depth).toBe(DETAIL_SIZE)
    expect(atlas.bytes).toBe((SHAPE_SIZE ** 3 + DETAIL_SIZE ** 3) * 4)
  })
})

describe('weather map', () => {
  /** A 2 km wrapping world: one 400 m peak in the east, low plain elsewhere, sea at 0. */
  const world = {
    size: 2000,
    heightAt(x: number, z: number) {
      const wrap = (v: number) => v - Math.round(v / 2000) * 2000
      const r = Math.hypot(wrap(x - 500), wrap(z))
      return 8 + (r < 350 ? 400 * Math.cos((r / 350) * Math.PI / 2) ** 2 : 0)
    },
  }
  const alpine = RECIPE_IDS.indexOf('alpine'), badlands = RECIPE_IDS.indexOf('badlands'), mire = RECIPE_IDS.indexOf('swamp')
  const map = buildWeatherMap(world, 7, alpine)

  it('wraps with the world with no seam', () => {
    const n = map.cells
    let seam = 0, inside = 0
    for (let c = 0; c < 4; c++) for (let a = 0; a < n; a++) for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const d = Math.max(Math.abs(map.data[(a * n + i) * 4 + c] - map.data[(a * n + j) * 4 + c]), Math.abs(map.data[(i * n + a) * 4 + c] - map.data[(j * n + a) * 4 + c]))
      if (j === 0) seam = Math.max(seam, d); else inside = Math.max(inside, d)
    }
    expect(seam).toBeLessThanOrEqual(inside)
  })

  it('lifts cloud over the peak and not over the plain', () => {
    const peak = sampleWeatherMap(map, 500, 0), plain = sampleWeatherMap(map, -600, 600)
    expect(peak.lift).toBeGreaterThan(0.6)
    expect(plain.lift).toBeLessThan(0.05)
    // A flat world lifts nothing: low hills are not peaks.
    const flat = buildWeatherMap({ size: 2000, heightAt: () => 12 }, 7, alpine)
    for (let i = 3; i < flat.data.length; i += 4) expect(flat.data[i]).toBe(0)
  })

  it('leaves clearings and banks rather than one even cover', () => {
    let low = 255, high = 0
    for (let i = 0; i < map.data.length; i += 4) { low = Math.min(low, map.data[i]); high = Math.max(high, map.data[i]) }
    expect(low).toBeLessThan(40)
    expect(high).toBeGreaterThan(215)
  })

  it('is the world\'s own: the same for a seed, different for another', () => {
    expect(buildWeatherMap(world, 7, alpine).data).toEqual(map.data)
    expect(buildWeatherMap(world, 8, alpine).data).not.toEqual(map.data)
  })

  it('gives a planet of flat cloud sheets and a planet of towers their own kinds', () => {
    const mean = (look: number) => { const d = buildWeatherMap(world, 7, look).data; let s = 0; for (let i = 1; i < d.length; i += 4) s += d[i]; return s / (d.length / 4) / 255 }
    expect(mean(mire)).toBeLessThan(0.4)
    expect(mean(badlands)).toBeGreaterThan(0.7)
  })
})
