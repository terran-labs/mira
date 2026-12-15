/**
 * Issue 731: water's transparency comes from the water along the sight line, not the depth below.
 * The bug: near a beach, every pixel over less than water.shoreFade of water was partly see-through
 * whatever the angle, so a grazing view looked tens of metres down the shelf into the deep sea.
 *
 * What must stay true (on the CPU twins of the shader terms the sea, lakes and rivers share):
 *  - the water's share rises with the metres of water behind the pixel, never falls;
 *  - a grazing view over shallow water is more opaque than a vertical view at the same spot;
 *  - looking straight down into the shallows stays clear (the owner liked it, 11 December).
 */
import { describe, expect, it } from 'vitest'
import { shoreFadeCpu, sightPathCpu, waterOpacityCpu } from '../../src/world/water/surface'
import { waterClarity, waterShoreFade } from '../../src/world/water/params'

/** The water's own share of a pixel from above: clarity and Fresnel, times the shore fade, both on the sight path. */
function share(depth: number, grazing: number): number {
  const path = sightPathCpu(depth, grazing)
  return waterOpacityCpu(path, waterClarity.value, grazing) * shoreFadeCpu(path, waterShoreFade.value)
}

describe('water opacity follows the water along the sight line (#731)', () => {
  it('never falls as the path through the water grows', () => {
    for (const grazing of [0.02, 0.1, 0.3, 0.6, 1]) {
      let last = -1
      for (let path = 0; path <= 200; path += 0.25) {
        const s = waterOpacityCpu(path, waterClarity.value, grazing) * shoreFadeCpu(path, waterShoreFade.value)
        expect(s, `grazing ${grazing} path ${path}`).toBeGreaterThanOrEqual(last - 1e-12)
        last = s
      }
    }
  })
  it('a grazing view over shallow water is more opaque than a vertical view at the same spot', () => {
    for (const depth of [0.1, 0.3, 0.6, 1, 1.5, 1.9]) {
      const down = share(depth, 1)
      for (const grazing of [0.6, 0.3, 0.1, 0.03]) {
        expect(share(depth, grazing), `depth ${depth} grazing ${grazing}`).toBeGreaterThan(down)
      }
    }
  })
  it('the owner\'s frame: the deep seabed tens of metres along a grazing line is hidden', () => {
    // The camera 4 m up looking 0.21 rad down: the line meets the water about 0.2 rad from flat.
    // Over 1 m of water the shore fade no longer caps the water's share (it was 0.5 there).
    expect(shoreFadeCpu(sightPathCpu(1, 0.2), waterShoreFade.value)).toBe(1)
    // What he saw lay 30 m or more along the line, down the shelf: now almost none of it shows.
    expect(waterOpacityCpu(30, waterClarity.value, 0.2)).toBeGreaterThan(0.98)
  })
  it('looking straight down into the shallows stays clear', () => {
    expect(share(0.3, 1)).toBeLessThan(0.15)
    expect(share(0.6, 1)).toBeLessThan(0.4)
  })
  it('the sight path is the depth straight down and grows as the view flattens', () => {
    expect(sightPathCpu(1.5, 1)).toBeCloseTo(1.5)
    expect(sightPathCpu(1.5, 0.1)).toBeCloseTo(15)
    expect(sightPathCpu(-1, 0.5)).toBe(0)
    expect(Number.isFinite(sightPathCpu(1, 0))).toBe(true)
  })
})
