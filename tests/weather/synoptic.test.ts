/**
 * Synoptic weather (issue 438, stage 1), what must stay true:
 *
 *  - A world's cloud is laid out in systems: real clear basins and real storm cores, not an even
 *    scatter. The complaint it answers is a sky that reads from orbit as one texture.
 *  - Each planet's weather is its own: a desert is mostly clear, a mire mostly overcast.
 *  - A high's rim is soft. The cloud shadows on the ground are cut from this map, and a hard
 *    rim would show its cells as steps.
 *  - It wraps with the world, is the same for the same seed, and never gives a value out of range.
 *  - With the setting off the map is the shipped one, byte for byte.
 */
import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import { weatherSynoptic } from '../../shared/previewParams'
import { SYNOPTIC, archetypeFor, placeSystems, sampleSystems } from '../../src/world/weather/synoptic'
import { buildWeatherMap } from '../../src/world/weather/weatherMap'
import { HIGH_LAYER_FADE, HIGH_LAYER_NEAR, highLayerSeen } from '../../src/fx/post/cloudStrata'
import { FLAT_CLOUD_FILL, FLAT_CLOUD_MOON, nightAmbientShare } from '../../src/fx/post/cloudLook'

const look = (id: (typeof RECIPE_IDS)[number]) => RECIPE_IDS.indexOf(id)
const flat = { size: 4000, heightAt: () => 5 }
/** A world with one mountain, for the lift channel and a plume. */
const peaked = { size: 4000, heightAt: (x: number, z: number) => 5 + 420 * Math.exp(-((x - 600) ** 2 + (z + 300) ** 2) / (500 * 500)) }
const cells = 128
const cover = (ground: typeof flat, seed: number, id: (typeof RECIPE_IDS)[number], synoptic = true) => {
  const d = buildWeatherMap(ground, seed, look(id), 0, cells, undefined, synoptic).data
  const out = new Float32Array(cells * cells)
  for (let i = 0; i < out.length; i++) out[i] = d[i * 4] / 255
  return out
}
const share = (v: Float32Array, test: (x: number) => boolean) => { let n = 0; for (const x of v) if (test(x)) n++; return n / v.length }

describe('a world\'s weather in systems', () => {
  it('has real clear basins and real storm cores on every planet with air', () => {
    for (const id of ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'swamp'] as const) for (const seed of [1, 7, 4242]) {
      const c = cover(flat, seed, id)
      // Truly clear somewhere, over an area and not a pixel, and dense somewhere too.
      expect(share(c, x => x === 0), `${id} seed ${seed} clear`).toBeGreaterThan(0.02)
      let most = 0; for (const x of c) most = Math.max(most, x)
      expect(most, `${id} seed ${seed} densest`).toBeGreaterThan(0.6)
    }
  })

  it('gives each planet its own sky: a desert mostly clear, a mire mostly cloud', () => {
    const clear = (id: (typeof RECIPE_IDS)[number]) => { let s = 0; for (const seed of [1, 2, 3, 4, 5]) s += share(cover(flat, seed, id), x => x < 0.08); return s / 5 }
    const desert = clear('desert'), badlands = clear('badlands'), mire = clear('swamp'), archipelago = clear('archipelago')
    expect(desert).toBeGreaterThan(0.5)
    expect(badlands).toBeGreaterThan(0.5)
    expect(mire).toBeLessThan(0.4)
    expect(desert).toBeGreaterThan(archipelago + 0.2)
    expect(desert).toBeGreaterThan(mire + 0.2)
  })

  it('is more organised than the even scatter it replaces', () => {
    // The old map has almost no truly clear sky and little dense cloud: a middling grey everywhere.
    const old = cover(flat, 7, 'archipelago', false), now = cover(flat, 7, 'archipelago')
    expect(share(now, x => x === 0)).toBeGreaterThan(share(old, x => x === 0) + 0.02)
  })

  it('a high clears its middle to nothing and has a soft rim', () => {
    for (const id of ['desert', 'alpine', 'ice'] as const) {
      const sys = placeSystems(7, look(id))
      expect(sys.highs.length).toBeGreaterThan(0)
      const h = sys.highs[0]
      expect(sampleSystems(sys, h.x, h.z).clear).toBe(1)
      // Across the rim, a cell of the map at a time, the clearing never steps by more than a tenth.
      let previous = sampleSystems(sys, h.x, h.z).clear
      for (let d = 0; d <= h.r * 1.2; d += 1 / 256) {
        const now = sampleSystems(sys, h.x + d, h.z).clear
        expect(Math.abs(now - previous), `${id} at ${d}`).toBeLessThan(0.1)
        previous = now
      }
      expect(sampleSystems(sys, h.x + h.r * 1.05, h.z).clear).toBe(0)
    }
  })

  it('wraps with the world: no seam at the tile\'s edge', () => {
    for (const id of ['archipelago', 'desert', 'ice', 'volcanic'] as const) {
      const sys = placeSystems(11, look(id), { x: 0.02, z: 0.97 })
      for (let t = 0; t < 1; t += 0.037) {
        const a = sampleSystems(sys, 0, t, { cover: 0, clear: 0, tower: 0, background: 0 }), b = sampleSystems(sys, 1, t, { cover: 0, clear: 0, tower: 0, background: 0 })
        expect(a.cover).toBeCloseTo(b.cover, 9); expect(a.clear).toBeCloseTo(b.clear, 9); expect(a.tower).toBeCloseTo(b.tower, 9)
        const c = sampleSystems(sys, t, -0.25, { cover: 0, clear: 0, tower: 0, background: 0 }), e = sampleSystems(sys, t, 0.75, { cover: 0, clear: 0, tower: 0, background: 0 })
        expect(c.cover).toBeCloseTo(e.cover, 9); expect(c.clear).toBeCloseTo(e.clear, 9)
      }
      // And in the built map: the step across the seam is no larger than the largest step inside it.
      const c = cover(flat, 11, id)
      let inside = 0, seam = 0
      for (let z = 0; z < cells; z++) {
        for (let x = 1; x < cells; x++) inside = Math.max(inside, Math.abs(c[z * cells + x] - c[z * cells + x - 1]))
        seam = Math.max(seam, Math.abs(c[z * cells] - c[z * cells + cells - 1]))
      }
      expect(seam, id).toBeLessThanOrEqual(inside + 1e-6)
    }
  })

  it('a volcano trails a plume downwind of its summit, and a low has a towering core', () => {
    const sys = placeSystems(3, look('volcanic'), { x: 0.65, z: 0.42 })
    expect(sys.plume).not.toBeNull()
    expect(sampleSystems(sys, 0.7, 0.42).cover).toBeGreaterThan(0.5)
    // Upwind of the summit and far to the side there is none of it.
    const plumeOnly = { ...sys, fronts: [], highs: [] }
    expect(sampleSystems(plumeOnly, 0.55, 0.42).cover).toBe(0)
    expect(sampleSystems(plumeOnly, 0.7, 0.9).cover).toBeLessThan(0.01)
    const low = placeSystems(3, look('archipelago'))
    const l = low.lows[0]
    expect(sampleSystems(low, l.x + l.r * 0.15, l.z).tower).toBeGreaterThan(0.8)
  })

  it('is the same for the same world, different for another, and always in range', () => {
    const a = buildWeatherMap(peaked, 7, look('alpine'), 0, cells, undefined, true).data
    expect(buildWeatherMap(peaked, 7, look('alpine'), 0, cells, undefined, true).data).toEqual(a)
    expect(buildWeatherMap(peaked, 8, look('alpine'), 0, cells, undefined, true).data).not.toEqual(a)
    expect(buildWeatherMap(peaked, 7, look('desert'), 0, cells, undefined, true).data).not.toEqual(a)
    for (const id of RECIPE_IDS) for (const ground of [flat, peaked, { size: 4000, heightAt: () => Number.NaN }]) {
      const d = buildWeatherMap(ground, 5, look(id), 0, 64, undefined, true).data
      for (const v of d) expect(Number.isInteger(v) && v >= 0 && v <= 255).toBe(true)
    }
    // Every look has an archetype, including one nobody has defined yet.
    expect(SYNOPTIC.length).toBe(RECIPE_IDS.length)
    expect(archetypeFor(99).lows[1]).toBeGreaterThanOrEqual(0)
  })

  it('high ground keeps its cap under a high, thinner', () => {
    // The mountain's cell has cloud even where a high would clear flat ground.
    const d = buildWeatherMap(peaked, 7, look('desert'), 0, cells, undefined, true).data
    const at = (x: number, z: number) => d[(Math.floor((z / 4000 + 0.5) * cells) * cells + Math.floor((x / 4000 + 0.5) * cells)) * 4] / 255
    expect(at(600, -300)).toBeGreaterThan(0.1)
  })

  it('off, the map is the legacy one byte for byte, and ships on by default', () => {
    for (const id of ['alpine', 'desert', 'swamp'] as const) {
      expect(buildWeatherMap(peaked, 7, look(id), 0, cells, undefined, false).data).toEqual(buildWeatherMap(peaked, 7, look(id), 0, cells).data)
    }
    expect(weatherSynoptic.def.default).toBe(1)
    expect(weatherSynoptic.def.betaDefault).toBeUndefined()
    expect(weatherSynoptic.def.scope).toBe('world')
  })
})

describe('a thin cloud layer near the lens', () => {
  it('fades by its distance along the sight line, with no step and nothing at any one height', () => {
    expect(highLayerSeen(0)).toBe(0)
    expect(highLayerSeen(HIGH_LAYER_NEAR)).toBe(0)
    expect(highLayerSeen(HIGH_LAYER_NEAR + HIGH_LAYER_FADE)).toBe(1)
    expect(highLayerSeen(5000)).toBe(1)
    // No sheet along the line: nothing.
    expect(highLayerSeen(-1)).toBe(0)
    expect(highLayerSeen(Number.NaN)).toBe(0)
    let previous = 0
    for (let d = 0; d <= 200; d += 1) {
      const now = highLayerSeen(d)
      expect(now).toBeGreaterThanOrEqual(previous)
      expect(now - previous).toBeLessThan(0.03)
      previous = now
    }
  })
})

describe('the flat cloud layer at night', () => {
  it('takes more of the moon and a share of the night\'s fill, never more than the volume\'s own share', () => {
    expect(FLAT_CLOUD_MOON).toBeGreaterThan(1)
    expect(FLAT_CLOUD_MOON).toBeLessThanOrEqual(4)
    for (const glow of [0, 1, 2]) {
      const fill = FLAT_CLOUD_FILL * nightAmbientShare(glow)
      expect(fill).toBeGreaterThan(0.15)
      expect(fill).toBeLessThan(1)
    }
  })
})
