/**
 * Wet shores (issue 429) and light through thin things (issue 430), src/world/terrain/surfaceLook.ts,
 * what must stay true: the band is at the water's edge and nowhere else, never on a lava shore or
 * a frozen sea; wet ground is darker, glossier and never grey or black; trunks stay opaque while
 * canopies glow; snow and ice glow only where light skims them; nothing is non-finite; and with
 * either preview off nothing is added.
 */
import { describe, expect, it } from 'vitest'
import { terrainSubsurfaceLook, terrainWetShores } from '../../shared/previewParams'
import {
  CANOPY_SHARE, GRAZE_REACH, ICE_SHARE, LEAF_TINT, SNOW_SHARE, SNOW_TINT, WET_REACH, WET_REACH_LEAST, WET_ROUGHNESS, WET_UNDER_GONE,
  canopyWeight, shoreWetness, subsurfaceLight, wetColour, wetRoughness, wetShoresActive,
} from '../../src/world/terrain/surfaceLook'

/** sRGB hex to linear (red, green), as the trees' vertex colours are stored. */
const linear = (hex: number): [number, number] => {
  const lin = (v: number) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
  return [lin((hex >> 16) & 255), lin((hex >> 8) & 255)]
}
const WILD = [NaN, Infinity, -Infinity, 1e9, -1e9]

describe('wet shores', () => {
  it('is a preview: off as shipped, on for the beta, each player\'s own', () => {
    for (const p of [terrainWetShores, terrainSubsurfaceLook]) {
      expect(p.def.default).toBe(0)
      expect((p.def as { betaDefault?: number }).betaDefault).toBe(1)
      expect(p.def.scope).toBe('client')
    }
  })

  it('is drawn only beside a water sea', () => {
    expect(wetShoresActive(1, false, false)).toBe(true)
    // Off, a lava sea, a frozen sea: never.
    expect(wetShoresActive(0, false, false)).toBe(false)
    expect(wetShoresActive(1, true, false)).toBe(false)
    expect(wetShoresActive(1, false, true)).toBe(false)
    expect(wetShoresActive(1, true, true)).toBe(false)
  })

  it('wets the ground at the water\'s edge and leaves dry land dry', () => {
    for (const noise of [-1, -0.3, 0, 0.6, 1]) {
      // Wet at the waterline, whatever the noise.
      expect(shoreWetness(0, noise)).toBe(1)
      expect(shoreWetness(0.1, noise)).toBe(1)
      // Dry from the band's top up: a metre above the sea and everywhere inland.
      for (const h of [WET_REACH, 1, 2, 30, 400]) expect(shoreWetness(h, noise)).toBe(0)
      // The bed under the water is the water's to draw.
      for (const h of [WET_UNDER_GONE, -1, -20]) expect(shoreWetness(h, noise)).toBe(0)
      // Drier with every step up the beach.
      let last = 1
      for (let h = 0; h <= 1; h += 0.02) { const w = shoreWetness(h, noise); expect(w).toBeLessThanOrEqual(last + 1e-12); expect(w).toBeGreaterThanOrEqual(0); last = w }
    }
    // The top edge is ragged: where the noise is low the band is shorter.
    expect(shoreWetness(WET_REACH_LEAST, -1)).toBe(0)
    expect(shoreWetness(WET_REACH_LEAST, 1)).toBeGreaterThan(0.3)
    for (const v of WILD) { expect(shoreWetness(v, 0)).toBe(0); expect(Number.isFinite(shoreWetness(0.2, v))).toBe(true) }
  })

  it('makes wet ground darker, richer and glossy, and never grey or black', () => {
    // Sand, rust rock, pale rock, dark basalt: (r, g, b) linear.
    for (const dry of [[0.55, 0.45, 0.3], [0.4, 0.18, 0.1], [0.7, 0.7, 0.66], [0.06, 0.05, 0.05]]) {
      const wet = dry.map(c => wetColour(c, 1))
      for (let i = 0; i < 3; i++) { expect(wet[i]).toBeLessThan(dry[i]); expect(wet[i]).toBeGreaterThan(0) }
      // More saturated, not less: the dimmest channel falls furthest.
      const spread = (c: number[]) => (Math.max(...c) - Math.min(...c)) / Math.max(...c)
      expect(spread(wet)).toBeGreaterThanOrEqual(spread(dry) - 1e-9)
      // Dry ground and a dry setting are untouched, exactly.
      for (let i = 0; i < 3; i++) expect(wetColour(dry[i], 0)).toBe(dry[i])
    }
    for (const noise of [-1, 0, 1]) {
      const r = wetRoughness(0.9, 1, noise)
      expect(r).toBeGreaterThanOrEqual(WET_ROUGHNESS[0] - 1e-12)
      expect(r).toBeLessThanOrEqual(WET_ROUGHNESS[1] + 1e-12)
      expect(wetRoughness(0.9, 0, noise)).toBe(0.9)
      // Half wet is between the two.
      expect(wetRoughness(0.9, 0.5, noise)).toBeGreaterThan(r)
      expect(wetRoughness(0.9, 0.5, noise)).toBeLessThan(0.9)
    }
    for (const v of WILD) for (const out of [wetColour(v, 0.5), wetColour(0.4, v), wetRoughness(0.9, v, 0)]) expect(Number.isNaN(out) && Number.isFinite(v)).toBe(false)
  })
})

describe('light through thin things', () => {
  it('keeps trunks opaque and lets every canopy glow', () => {
    // The trees' own colours (trees.ts): bark, soil and charred wood, then every leaf.
    for (const bark of [0x4a3524, 0x5a4030, 0x7a5a3a, 0x9a7a52, 0x493b2b, 0x1c1714, 0x4a423c]) expect(canopyWeight(...linear(bark)), bark.toString(16)).toBe(0)
    for (const leaf of [0x1f4a2a, 0x3f7a3c, 0x3d6b28, 0x5e8f34, 0x7aa844, 0x35552a, 0x5f7f3a, 0x3f6a33, 0x6a9a48, 0x3f7a2a, 0x8fae3e]) expect(canopyWeight(...linear(leaf)), leaf.toString(16)).toBeGreaterThan(0.9)
    // A trunk takes nothing from any light, anywhere.
    for (const nl of [-1, -0.2, 0, 0.5, 1]) for (const behind of [0, 0.5, 1]) expect(subsurfaceLight(canopyWeight(...linear(0x4a3524)) * CANOPY_SHARE, nl, behind, LEAF_TINT, false)).toEqual([0, 0, 0])
  })

  it('glows a canopy with the sun behind it, warm, and adds nothing to a face the sun lights square on', () => {
    const backlit = subsurfaceLight(CANOPY_SHARE, -0.6, 1, LEAF_TINT, false)
    expect(backlit[0]).toBeGreaterThan(0.5)
    // Gold-green: red and green over blue.
    expect(backlit[0]).toBeGreaterThan(backlit[2])
    expect(backlit[1]).toBeGreaterThan(backlit[2])
    // Lit square on with the sun behind the camera: the standard light is all of it.
    expect(subsurfaceLight(CANOPY_SHARE, 1, 0, LEAF_TINT, false)).toEqual([0, 0, 0])
    // More the further behind the sun is.
    expect(subsurfaceLight(CANOPY_SHARE, -0.6, 0.5, LEAF_TINT, false)[0]).toBeLessThan(backlit[0])
  })

  it('glows snow and ice only where the light skims them, cool, and less than a leaf', () => {
    for (const share of [SNOW_SHARE, ICE_SHARE]) {
      const skim = subsurfaceLight(share, 0, 1, SNOW_TINT, true)
      expect(skim[2]).toBeGreaterThan(0)
      // Pale cyan: blue over red.
      expect(skim[2]).toBeGreaterThan(skim[0])
      expect(skim[2]).toBeLessThan(subsurfaceLight(CANOPY_SHARE, 0, 1, LEAF_TINT, false)[0])
      // A snowfield facing away from the sun does not glow from within: no light comes through a hill.
      const away = subsurfaceLight(share, -GRAZE_REACH - 0.01, 1, SNOW_TINT, true)
      expect(away[2]).toBeLessThan(skim[2] * 0.5)
      expect(subsurfaceLight(share, -1, 1, SNOW_TINT, true)).toEqual([0, 0, 0])
    }
    // Bare ground (no snow) takes nothing.
    expect(subsurfaceLight(0, 0, 1, SNOW_TINT, true)).toEqual([0, 0, 0])
  })

  it('adds nothing with the preview off, never takes light away, and holds nothing non-finite', () => {
    for (const grazing of [false, true]) for (const tint of [LEAF_TINT, SNOW_TINT]) {
      for (const nl of [-1, -0.5, -0.1, 0, 0.3, 1]) for (const behind of [0, 0.3, 1]) {
        expect(subsurfaceLight(1, nl, behind, tint, grazing, 0)).toEqual([0, 0, 0])
        for (const v of subsurfaceLight(1, nl, behind, tint, grazing)) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(2) }
      }
      for (const v of WILD) for (const out of [subsurfaceLight(v, 0, 1, tint, grazing), subsurfaceLight(1, v, 1, tint, grazing), subsurfaceLight(1, 0, v, tint, grazing)]) {
        for (const c of out) { expect(Number.isFinite(c)).toBe(true); expect(c).toBeGreaterThanOrEqual(0) }
      }
    }
  })
})
