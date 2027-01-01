/**
 * AAA off-road dust overhaul invariants (#684).
 *
 * Verifies:
 *  - Asymmetric AAA opacity envelope (`dustAlphaEnvelope`): gentle organic birth ramp (no pop-in),
 *    smooth zero-slope crest at `DUST_RISE_END`, long silky dispersion tail, zero pop-out.
 *  - Progressive finite-slope expansion (`dustGrowthProgress`): strictly gentler at birth than
 *    `sqrt(u)` and monotonic throughout the plume's full lifetime.
 *  - Longer air hang-time across dry terrains and Mars low-gravity iron-oxide dust.
 *  - True per-terrain and regional-geology dust colours across Fire (obsidian and loose earth),
 *    Badlands (painted terracotta, pale alkali salt flats, dark basalt, golden hoodoos), Desert,
 *    Archipelago coral beaches, Alpine granite vs snow, Mire peat, Ice frost, Obsidian, Moon, and Mars.
 *  - Zero extra shader pipelines when `ParticleBatch` enables aerodynamic drag + wander on dust,
 *    and clean WGSL (f16/f32) + GLSL compilation with `#684` soft depth blending preserved.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import {
  DUST_RISE_END,
  ParticleBatch,
  dustAlphaEnvelope,
  dustGrowthProgress,
} from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite } from '../../src/vehicles/effects/sprites'
import { DUSTS, dustStyleFor } from '../../src/vehicles/effects/treads'
import { dustGroundColour, luminance, terrainDustColour, tone, type RGB } from '../../src/vehicles/effects/groundTone'
import {
  LOOK_BADLANDS,
  LOOK_KALRAITH,
  badlandsProvinces,
  kalraithObsidianZone,
} from '../../src/world/terrain/regionalGeology'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import { dustScale, flameSoftness } from '../../src/fx/softDepth'
import { buildStages, shaderScopeErrors, validateShaderMesh } from '../lib/shaderScope'

function findProvincePoint(
  size: number,
  score: (x: number, z: number) => number,
): { x: number; z: number; value: number } {
  let best = { x: 0, z: 0, value: -Infinity }
  const step = size / 36
  for (let ix = 0; ix < 36; ix++) {
    for (let iz = 0; iz < 36; iz++) {
      const x = -size * 0.5 + ix * step
      const z = -size * 0.5 + iz * step
      const value = score(x, z)
      if (value > best.value) best = { x, z, value }
    }
  }
  return best
}

describe('AAA off-road dust overhaul (#684)', () => {
  it('uses an asymmetric opacity envelope with gentle birth, smooth peak, and long silky dispersion', () => {
    expect(dustAlphaEnvelope(-0.1)).toBe(0)
    expect(dustAlphaEnvelope(0)).toBe(0)
    expect(dustAlphaEnvelope(1)).toBe(0)
    expect(dustAlphaEnvelope(1.2)).toBe(0)
    expect(dustAlphaEnvelope(Number.NaN)).toBe(0)

    // Gentle non-abrupt birth ramp: stays subtle right behind the tyre instead of popping to full opacity.
    expect(dustAlphaEnvelope(0.04)).toBeGreaterThan(0.02)
    expect(dustAlphaEnvelope(0.04)).toBeLessThan(0.15)
    expect(dustAlphaEnvelope(DUST_RISE_END)).toBeCloseTo(1, 5)

    // Strictly rising across [0, DUST_RISE_END] and strictly decreasing across [DUST_RISE_END, 1].
    let prev = 0
    for (let i = 1; i <= 16; i++) {
      const u = (i / 16) * DUST_RISE_END
      const v = dustAlphaEnvelope(u)
      expect(v, `rise u=${u}`).toBeGreaterThan(prev)
      prev = v
    }
    let maxStep = 0
    for (let i = 1; i <= 84; i++) {
      const u = DUST_RISE_END + (i / 84) * (1 - DUST_RISE_END)
      const v = dustAlphaEnvelope(u)
      expect(v, `fall u=${u}`).toBeLessThan(prev)
      maxStep = Math.max(maxStep, prev - v)
      prev = v
    }

    // Long silky dispersion: stays clearly visible past mid-life and tapers gently to zero.
    expect(dustAlphaEnvelope(0.5)).toBeGreaterThan(0.45)
    expect(dustAlphaEnvelope(0.75)).toBeGreaterThan(0.12)
    expect(dustAlphaEnvelope(0.92)).toBeLessThan(0.04)
    // No abrupt cliff anywhere along the dispersion tail (< 3.5% drop per 1% life step).
    expect(maxStep).toBeLessThan(0.035)
  })

  it('expands progressively with finite birth slope rather than popping via sqrt(u)', () => {
    expect(dustGrowthProgress(0)).toBe(0)
    expect(dustGrowthProgress(1)).toBe(1)
    // Strictly gentler than old sqrt(u) at birth (no instant visual pop).
    expect(dustGrowthProgress(0.05)).toBeLessThan(Math.sqrt(0.05) * 0.5)
    // Monotonically expanding across full lifetime.
    let prev = 0
    for (let i = 1; i <= 20; i++) {
      const u = i / 20
      const v = dustGrowthProgress(u)
      expect(v, `u=${u}`).toBeGreaterThan(prev)
      prev = v
    }
    expect(dustGrowthProgress(0.5)).toBeGreaterThan(0.55)
    expect(dustGrowthProgress(0.8)).toBeGreaterThan(0.85)
  })

  it('gives dry soil, sand, regolith, and Mars dust long AAA air hang-times while keeping #684 defaults intact', () => {
    expect(DUSTS.dust.life).toBeGreaterThanOrEqual(3.4)
    expect(DUSTS.sand.life).toBeGreaterThanOrEqual(4.0)
    expect(DUSTS.regolith.life).toBeGreaterThanOrEqual(3.8)
    expect(DUSTS.track.life).toBeGreaterThanOrEqual(3.4)
    const marsDust = dustStyleFor(LOOK_MARS, 'dust', true)
    expect(marsDust.life).toBeGreaterThan(DUSTS.dust.life)
    expect(marsDust.size).toBeGreaterThan(DUSTS.dust.size)
    expect(marsDust.rise).toBeGreaterThan(DUSTS.dust.rise)
    expect(marsDust.amount).toBeGreaterThan(DUSTS.dust.amount)
    expect(dustScale.def.default).toBe(1)
    expect(flameSoftness.def.default).toBe(1.35)
  })

  it('matches regional geology dust colours on Fire (obsidian and loose earth) and Badlands (all 4 provinces)', () => {
    const size = 2048

    // A glass slab and a pocket of earth can occur in either province.
    const kalObs = findProvincePoint(size, (x, z) => kalraithObsidianZone(x, z, size))
    const kalVol = findProvincePoint(size, (x, z) => 1 - kalraithObsidianZone(x, z, size))
    expect(kalObs.value).toBeGreaterThan(0.9)
    expect(kalVol.value).toBeGreaterThan(0.9)

    const obsDust: RGB = [0, 0, 0]
    const volDust: RGB = [0, 0, 0]
    terrainDustColour(LOOK_KALRAITH, 'glass', kalObs.x, kalObs.z, size, DUSTS.glass, false, obsDust)
    terrainDustColour(LOOK_KALRAITH, 'dust', kalVol.x, kalVol.z, size, DUSTS.dust, false, volDust)
    const slab = new T.Color(0x191816).lerp(new T.Color(0x2c2a29), .5)
    const earth = new T.Color(0x241f20)
    const glassTone = tone([slab.r, slab.g, slab.b], DUSTS.glass, [0, 0, 0])
    const soilTone = tone([earth.r, earth.g, earth.b], DUSTS.dust, [0, 0, 0])
    for (let i = 0; i < 3; i++) {
      expect(obsDust[i]).toBeCloseTo(glassTone[i], 6)
      expect(volDust[i]).toBeCloseTo(soilTone[i], 6)
    }
    terrainDustColour(LOOK_KALRAITH, 'dust', kalObs.x, kalObs.z, size, DUSTS.dust, false, obsDust)
    expect(obsDust).toEqual(volDust)

    // Badlands (look 6): painted terracotta, pale alkali salt flats, dark basalt, golden hoodoos.
    const prov = { painted: 0, alkali: 0, basalt: 0, hoodoo: 0 }
    const pAlkali = findProvincePoint(size, (x, z) => badlandsProvinces(x, z, size, prov).alkali)
    const pBasalt = findProvincePoint(size, (x, z) => badlandsProvinces(x, z, size, prov).basalt)
    const pHoodoo = findProvincePoint(size, (x, z) => badlandsProvinces(x, z, size, prov).hoodoo)
    const pPainted = findProvincePoint(size, (x, z) => badlandsProvinces(x, z, size, prov).painted)

    const cAlkali: RGB = [0, 0, 0]
    const cBasalt: RGB = [0, 0, 0]
    const cHoodoo: RGB = [0, 0, 0]
    const cPainted: RGB = [0, 0, 0]
    terrainDustColour(LOOK_BADLANDS, 'dust', pAlkali.x, pAlkali.z, size, DUSTS.dust, false, cAlkali)
    terrainDustColour(LOOK_BADLANDS, 'dust', pBasalt.x, pBasalt.z, size, DUSTS.dust, false, cBasalt)
    terrainDustColour(LOOK_BADLANDS, 'dust', pHoodoo.x, pHoodoo.z, size, DUSTS.dust, false, cHoodoo)
    terrainDustColour(LOOK_BADLANDS, 'dust', pPainted.x, pPainted.z, size, DUSTS.dust, false, cPainted)

    // Alkali salt flats produce the brightest pale cream dust; basalt produces the darkest volcanic dust.
    expect(luminance(cAlkali)).toBeGreaterThan(0.45)
    expect(luminance(cBasalt)).toBeLessThan(0.15)
    expect(luminance(cAlkali)).toBeGreaterThan(luminance(cPainted) * 1.6)
    expect(luminance(cBasalt)).toBeLessThan(luminance(cPainted) * 0.7)
    // Hoodoo sandstone is warmer/brighter ochre than terracotta red clay.
    expect(luminance(cHoodoo)).toBeGreaterThan(luminance(cPainted) * 1.2)
    expect(cPainted[0]).toBeGreaterThan(cPainted[2] * 2.5)
  })

  it('produces faithful dust colours across Desert, Archipelago beaches, Alpine snow/granite, Ice, Moon, Mire, and Mars', () => {
    const size = 2048
    const out: RGB = [0, 0, 0]

    // Desert sand (look 1): warm sunlit golden sand.
    terrainDustColour(1, 'sand', 0, 0, size, DUSTS.sand, false, out)
    expect(out[0]).toBeGreaterThan(out[1])
    expect(out[1]).toBeGreaterThan(out[2] * 1.4)

    // Archipelago coral beach sand (look 3): pale warm coral white-cream, never green-tinted grass.
    const beachGround: RGB = [0, 0, 0]
    dustGroundColour(3, 'sand', 0, 0, size, beachGround)
    expect(beachGround[0]).toBeGreaterThan(beachGround[1] * 0.95)
    expect(luminance(beachGround)).toBeGreaterThan(0.7)

    // Alpine snow vs granite rock (look 2).
    const snow: RGB = [0, 0, 0]
    const rock: RGB = [0, 0, 0]
    terrainDustColour(2, 'snow', 0, 0, size, DUSTS.snow, false, snow)
    terrainDustColour(2, 'rock', 0, 0, size, DUSTS.rock, false, rock)
    expect(luminance(snow)).toBeGreaterThan(0.75)
    expect(luminance(rock)).toBeLessThan(0.35)

    // Ice moon (look 4): pale cool glacial frost.
    terrainDustColour(4, 'ice', 0, 0, size, DUSTS.ice, false, out)
    expect(luminance(out)).toBeGreaterThan(0.75)
    expect(out[2]).toBeGreaterThanOrEqual(out[0])

    // Moon regolith (look 7): neutral grey powder.
    terrainDustColour(7, 'regolith', 0, 0, size, DUSTS.regolith, false, out)
    expect(Math.max(...out) - Math.min(...out)).toBeLessThan(0.05)

    // Mire mud (look 8): earthy olive-peat, distinctly warmer/darker than Ice/Moon.
    terrainDustColour(8, 'mud', 0, 0, size, DUSTS.mud, false, out)
    expect(luminance(out)).toBeGreaterThan(0.04)
    expect(luminance(out)).toBeLessThan(0.30)
    expect(out[1]).toBeGreaterThan(out[2] * 1.8)

    // Mars (look 9, marsRealism on): rich sunlit iron-oxide rust.
    const marsStyle = dustStyleFor(LOOK_MARS, 'dust', true)
    terrainDustColour(LOOK_MARS, 'dust', 0, 0, size, marsStyle, true, out)
    expect(out[0]).toBeGreaterThan(out[1] * 1.4)
    expect(out[0]).toBeGreaterThan(out[2] * 3.0)
  })

  it('adds zero extra pipelines when aerodynamic drag/wander is enabled on dust and compiles cleanly', () => {
    const wakeDust = new ParticleBatch(32, dustSprite, false, 2, { drag: 1.05, wander: 0.34 })
    const plainDust = new ParticleBatch(16, dustSprite, false, 2)
    try {
      // Aerodynamic motion rides per-object uniforms so wake dust and debris/smoke share one compiled material.
      expect(wakeDust.mesh.material).toBe(plainDust.mesh.material)
      expect(validateShaderMesh(wakeDust.mesh)).toEqual([])
      const wgsl = buildStages(wakeDust.mesh, T.WGSLNodeBuilder)
      expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
      const glsl = buildStages(wakeDust.mesh, T.GLSLNodeBuilder)
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      wakeDust.dispose()
      plainDust.dispose()
    }
  })
})
