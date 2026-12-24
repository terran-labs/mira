/**
 * Mars Phase 2 (issue 486), the sky behind sky.marsRealism (src/world/sky/marsSky.ts). Each test
 * names the fault a player would see. Colours are read from the CPU march the shader mirrors.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { skyMarsBlueLow, skyMarsBlueNoon, skyMarsBlueTightness, skyMarsCirrus, skyMarsDustSpread, skyMarsDustWarmth, skyMarsGlowClear, skyMarsRealism, skyMarsSunsetDepth } from '../../shared/previewParams'
import { BIOME_LOOKS, blueHaloPreserveStrength, gradeFor, preserveBlueHaloCpu } from '../../src/fx/post/looks'
import { presetFor } from '../../src/core/quality'
import { curveRadius } from '../../src/world/curve'
import { PLANETS, applyPlanet } from '../../src/world/planets'
import { MARS_DISC_DEPTH_MOST, SUN_DISC_COS, createDustOptics, marsDayStars, marsInsideAir, marsDustOwnsAureole, marsWispAlpha, marsDustOptics, marsGlowClear, marsSunsetDisc, marsWispPatch, skyNoise2, marsSkyActive, marsSunScale, sunDiscShape } from '../../src/world/sky/marsSky'
import { atmoDiscE, atmoMarch, createAtmoState, duskTint, planetarySkyRadiance, updateAtmoState } from '../../src/world/sky/planetaryAtmo'
import { glowTint, type RGB, type Vec3 } from '../../src/world/sky/skyMath'
import { sunOptics } from '../../src/world/sky/sunOptics'
import { sunLookEnvelope } from '../../src/world/sky/sunLookReach'
import { currentSkyParams, skyAtmoDensity, skyAtmoHeight } from '../../src/world/sky/skyParams'
import { terrainLook } from '../../src/world/terrain/settings'
import { MARS_WIND } from '../../src/world/terrain/marsRegolith'

const R = curveRadius(2048, 0.75), D = Math.PI / 180
const dir = (el: number, az: number): Vec3 => [Math.cos(el * D) * Math.cos(az * D), Math.sin(el * D), Math.cos(el * D) * Math.sin(az * D)]

/** The sky as Environment sets it up each frame for the planet now applied, sun at `sunEl` degrees, azimuth 0. */
function skyFor(sunEl: number) {
  const sky = { ...currentSkyParams(), rayleighColor: [...currentSkyParams().rayleighColor] as RGB }
  const a = updateAtmoState(createAtmoState(), sky, R, skyAtmoHeight.value, skyAtmoDensity.value, 12)
  const sun = dir(sunEl, 0)
  const active = marsSkyActive(terrainLook.value as number, skyMarsRealism.value)
  marsDustOptics(active, sun[1], { warmth: skyMarsDustWarmth.value, blueNoon: skyMarsBlueNoon.value, blueLow: skyMarsBlueLow.value, tightness: skyMarsBlueTightness.value, spread: skyMarsDustSpread.value }, a.dust)
  return { sky, a, sun, active, at: (d: Vec3) => planetarySkyRadiance(d, sun, 2, a, sky, [0, 0, 0]) }
}
/** Chromaticity: the colour with its brightness taken out. */
const chroma = (c: RGB): RGB => { const s = c[0] + c[1] + c[2] || 1; return [c[0] / s, c[1] / s, c[2] / s] }
const lum = (c: RGB) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]

afterEach(() => { params.set('sky.marsRealism', 0); applyPlanet('volcanic', 1) })

describe('only Mars changes', () => {
  it('every other world, with the setting on, keeps its shipped sky, tints and sun exactly', () => {
    // The bug: Mars's dust, dusk or small sun leaking onto another planet.
    params.set('sky.marsRealism', 1)
    for (const planet of PLANETS) {
      if (planet.id === 'ares') continue
      applyPlanet(planet.id, 1)
      params.set('sky.marsRealism', 1)
      const s = skyFor(5)
      expect(s.active).toBe(false)
      expect(s.a.dust.on).toBe(0)
      expect(marsSunScale(s.active, 0.66)).toBe(1)
      const shipped = createAtmoState()
      updateAtmoState(shipped, s.sky, R, skyAtmoHeight.value, skyAtmoDensity.value, 12)
      for (const d of [dir(4, 4), dir(10, 90), dir(5, 180), dir(60, 30), dir(-3, 0)]) {
        expect(planetarySkyRadiance(d, s.sun, 2, s.a, s.sky)).toEqual(planetarySkyRadiance(d, s.sun, 2, shipped, s.sky))
      }
      expect(duskTint(s.sky)).toEqual(glowTint(s.sky))
    }
  })
  it('Mars with the setting off keeps its shipped sky', () => {
    applyPlanet('ares', 1)
    params.set('sky.marsRealism', 0)
    const s = skyFor(5)
    expect(s.active).toBe(false)
    expect(s.a.dust.on).toBe(0)
    expect(duskTint(s.sky)).toEqual(glowTint(s.sky))
  })
})

describe('the Martian sky', () => {
  const mars = () => { applyPlanet('ares', 1); params.set('sky.marsRealism', 1) }
  it('is butterscotch by day, warmest and brightest low down, darker overhead, and not blue round a high sun', () => {
    // The bugs: a blue or grey day sky, a bright zenith, a blue sun at noon.
    mars()
    const s = skyFor(60)
    expect(s.active).toBe(true)
    for (const d of [dir(5, 90), dir(5, 180), dir(1, 120)]) {
      const c = s.at(d)
      expect(c[0]).toBeGreaterThan(c[1]); expect(c[1]).toBeGreaterThan(c[2])
    }
    expect(lum(s.at(dir(3, 90)))).toBeGreaterThan(lum(s.at(dir(89, 0))))
    const nearSun = s.at(dir(64, 4))
    expect(nearSun[0]).toBeGreaterThan(nearSun[2])
  })
  it('turns blue round a low sun while the sky away from it stays warm: the reverse of an Earth sunset', () => {
    mars()
    for (const el of [8, 2]) {
      const s = skyFor(el)
      const toward = s.at(dir(el + 4, 4)), away = s.at(dir(5, 90)), behind = s.at(dir(5, 180))
      expect(toward[2]).toBeGreaterThan(toward[0])
      expect(away[0]).toBeGreaterThan(away[2]); expect(behind[0]).toBeGreaterThan(behind[2])
      // Brightest toward the sun.
      expect(lum(toward)).toBeGreaterThan(lum(away))
    }
  })
  it('changes colour continuously as the sun goes down: no hue pop at any sun height', () => {
    // The bug: a jump in the glow's colour between one moment of the sunset and the next.
    mars()
    const views: [number, number][] = [[4, 4], [3, 15], [5, 90], [5, 180], [60, 0]]
    let worst = 0
    let last: RGB[] | null = null
    for (let el = 70; el >= -6; el -= 0.25) {
      const s = skyFor(el)
      const now = views.map(([e, az]) => chroma(s.at(dir(Math.max(el, 0) + e, az))))
      if (last) for (let i = 0; i < now.length; i++) worst = Math.max(worst, ...now[i].map((v, k) => Math.abs(v - last![i][k])))
      last = now
    }
    // A quarter of a degree of sun moves no view's colour by more than a few hundredths of its chromaticity
    // (about 0.03 measured on 10 December 2026; a pop moves it by a tenth or more).
    expect(worst).toBeLessThan(0.06)
  })
  it('draws the sun two thirds the size, its soft edge shrunk with it, and exactly as shipped at full size', () => {
    // The bug: a sun of the wrong size on Mars, or a changed sun anywhere else.
    expect(sunDiscShape(1)).toEqual([SUN_DISC_COS, 1])
    const [cos, edge] = sunDiscShape(0.66)
    expect(Math.acos(cos) / Math.acos(SUN_DISC_COS)).toBeCloseTo(0.66, 6)
    // The edge's width in angle stays the same share of the radius: in cosine it scales by the square.
    expect(edge).toBeCloseTo(1 / (0.66 * 0.66), 9)
    expect(marsSunScale(true, 0.66)).toBe(0.66)
    expect(marsSunScale(false, 0.66)).toBe(1)
  })
  it('leaves the planet the same size from orbit: the dust does not move its limb', () => {
    // The bug: the planet's disc growing or shrinking against the stars when the setting changes.
    mars()
    for (const y of [3000, 20_000]) {
      const on = skyFor(20), off = createAtmoState()
      updateAtmoState(off, on.sky, R, skyAtmoHeight.value, skyAtmoDensity.value, 12)
      for (let e = -90; e <= 0; e += 0.25) {
        expect(atmoMarch(dir(e, 30), on.sun, y, on.a).ground).toBe(atmoMarch(dir(e, 30), on.sun, y, off).ground)
      }
    }
  })
  it('never produces a non-finite or negative sky at any sun height or tuning extreme', () => {
    mars()
    for (const [w, n, l, t] of [[0, 0, 0, 0.5], [1.5, 2, 4, 0.99], [1, 0.12, 1, 0.93]]) {
      params.set('sky.marsDustWarmth', w); params.set('sky.marsBlueNoon', n); params.set('sky.marsBlueLow', l); params.set('sky.marsBlueTightness', t)
      for (const el of [80, 20, 2, -2, -10]) {
        const s = skyFor(el)
        for (const d of [dir(el + 1, 0.5), dir(10, 90), dir(-5, 180), dir(89, 0)]) for (const v of s.at(d)) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
      }
    }
    for (const id of ['sky.marsDustWarmth', 'sky.marsBlueNoon', 'sky.marsBlueLow', 'sky.marsBlueTightness']) params.set(id, params.get(id)!.def.default as never)
  })
})

it('marsDustOptics is off and neutral when inactive', () => {
  const d = marsDustOptics(false, 0.1, { warmth: 1, blueNoon: 1, blueLow: 1, tightness: 0.9, spread: 0.5 })
  expect(d.on).toBe(0); expect(d.broad).toEqual([1, 1, 1]); expect(d.forward).toEqual([0, 0, 0]); expect(d.ext).toEqual([1, 1, 1])
})

describe('the low sun\'s glow on screen', () => {
  it('the horizon haze steps aside inside a low sun\'s glow on Mars only, never with the sun high, and smoothly', () => {
    // The bug: the haze band's warm wash replaced half the sky's colour round a low sun and hid the blue glow.
    expect(marsGlowClear(false, 0.05, 0.85)).toBe(0)
    expect(marsGlowClear(true, 0.87, 0.85)).toBeLessThan(0.01)
    expect(marsGlowClear(true, 0.035, 0.85)).toBeGreaterThan(0.75)
    let last = marsGlowClear(true, 1, 0.85)
    for (let y = 1; y > -0.2; y -= 0.005) { const c = marsGlowClear(true, y, 0.85); expect(Math.abs(c - last)).toBeLessThan(0.02); last = c }
  })
  it('round a low sun the sky stays blue under the haze band where the band steps aside', () => {
    applyPlanet('ares', 1); params.set('sky.marsRealism', 1)
    for (const el of [8, 2]) {
      const s = skyFor(el), ring = s.at(dir(el + 4, 4))
      // The band's share 2 to 14 degrees up on Mars (skyHazeDepthCpu, about half), as a warm wash of the
      // haze tint at the sky's own brightness: the worst case for the blue.
      const share = 0.5 * (1 - marsGlowClear(true, s.sun[1], skyMarsGlowClear.value))
      const L = lum(ring), tint: RGB = [1, 0.68, 0.42], tl = lum(tint)
      const shown = ring.map((v, i) => v + (tint[i] * L / tl - v) * share)
      expect(shown[2]).toBeGreaterThan(shown[0])
    }
  })
})

it('the ice wisps are a graphics level setting, off at Minimal and Low', () => {
  // The bug: the wisps' cost on the slowest devices, or a level that cannot turn them off.
  for (const profile of ['desktop', 'mobile'] as const) {
    for (const level of [0, 1] as const) expect(presetFor(level, profile)['sky.marsWispsDrawn']).toBe(0)
    for (const level of [2, 3, 4, 5] as const) expect(presetFor(level, profile)['sky.marsWispsDrawn']).toBe(1)
  }
})

describe('round 3: the disc no longer buries the glow, and the wisps can be found', () => {
  it('dims the sun\'s disc through the dust as it sets, never at noon, never to nothing, never off Mars', () => {
    // The bug: the white disc's bloom covered the blue glow round a low sun.
    expect(marsSunsetDisc(false, 0.1, 0.6)).toBe(1)
    expect(marsSunsetDisc(true, Math.sin(60 * D), 0.6)).toBeGreaterThan(0.85)
    expect(marsSunsetDisc(true, Math.sin(8 * D), 0.6)).toBeLessThan(0.1)
    for (const y of [0.02, 0, -0.05]) expect(marsSunsetDisc(true, y, 0.6)).toBeGreaterThanOrEqual(Math.exp(-MARS_DISC_DEPTH_MOST) - 1e-12)
    let last = marsSunsetDisc(true, 1, 0.6)
    for (let y = 1; y > -0.1; y -= 0.002) { const v = marsSunsetDisc(true, y, 0.6); expect(v).toBeLessThanOrEqual(last + 1e-12); expect(last - v).toBeLessThan(0.02); last = v }
  })
  it('at a low sun the sky\'s own light round the sun outweighs the disc\'s, so its bloom cannot turn the glow white', () => {
    applyPlanet('ares', 1); params.set('sky.marsRealism', 1)
    for (const el of [8, 2]) {
      const s = skyFor(el)
      const E = atmoDiscE(s.sun[1], s.a.shape, 2), th = atmoMarch(s.sun, s.sun, 2, s.a).through
      const disc = Math.min(E * lum(th), 80) * 760 * marsSunsetDisc(true, s.sun[1], skyMarsSunsetDepth.value)
      const r = Math.acos(SUN_DISC_COS) * marsSunScale(true, 0.66)
      const discPower = disc * Math.PI * r * r
      let skyPower = 0
      for (let t = 0.5; t < 10; t += 0.5) {
        let sum = 0
        for (let k = 0; k < 12; k++) { const ph = k / 12 * 2 * Math.PI; sum += lum(s.at(dir(Math.max(el + t * Math.sin(ph), 0.2), t * Math.cos(ph) / Math.cos(el * D)))) }
        skyPower += sum / 12 * 2 * Math.PI * Math.sin(t * D) * 0.5 * D
      }
      // Shipped, the disc carried 15 to 30 times the sky's light here.
      expect(discPower).toBeLessThan(skyPower)
    }
  })
  it('the wisps\' patches exist but are rare, and there are none with the amount at 0', () => {
    const sky = { on: 1, radius: R, altitude: 2, cloudHeight: 380 }
    let seen = 0, n = 0
    for (let el = 8; el <= 80; el += 4) for (let az = 0; az < 360; az += 4) { n++; if (marsWispPatch(dir(el, az), sky, 0.5, 1, [0.8412, 0.5407]) > 0.05) seen++ }
    expect(seen).toBeGreaterThan(0)
    expect(seen / n).toBeLessThan(0.35)
    expect(marsWispPatch(dir(40, 10), sky, 0, 1, [0.8412, 0.5407])).toBe(0)
  })
  it('the CPU twin of the sky\'s noise stays in its range and is continuous', () => {
    let last = skyNoise2(0, 0.37)
    for (let x = 0.01; x < 20; x += 0.01) { const v = skyNoise2(x, 0.37); expect(Math.abs(v)).toBeLessThanOrEqual(1.6); expect(Math.abs(v - last)).toBeLessThan(0.1); last = v }
  })
})

describe('issue 493: the wisps, measured on their CPU mirror', () => {
  /** Coverage, peak, largest connected patch (share of a 60 by 96 degree frame) and nearest angle to the sun, on a 1 degree grid. */
  function wispMetrics(sunEl: number, amount: number, drift: number) {
    const sky = { on: 1, radius: R, altitude: 2, cloudHeight: 380 }, sun = dir(sunEl, 0)
    const els: number[] = [], azs: number[] = []
    for (let e = 5; e <= 85; e += 1) els.push(e)
    for (let a = 0; a < 360; a += 1) azs.push(a)
    const on = new Uint8Array(els.length * azs.length)
    let total = 0, lit = 0, peak = 0, nearest = 180
    for (let i = 0; i < els.length; i++) for (let j = 0; j < azs.length; j++) {
      const d = dir(els[i], azs[j]), w = Math.cos(els[i] * D)
      const a = marsWispAlpha(d, sky, sun as [number, number, number], { amount, streak: 7, scale: 1, wind: [MARS_WIND[0], MARS_WIND[1]], drift })
      total += w
      if (a > 0.01) { lit += w; on[i * azs.length + j] = 1; nearest = Math.min(nearest, Math.acos(Math.min(1, d[0] * sun[0] + d[1] * sun[1] + d[2] * sun[2])) / D) }
      peak = Math.max(peak, a)
    }
    const seen = new Uint8Array(on.length); let biggest = 0
    for (let k = 0; k < on.length; k++) {
      if (!on[k] || seen[k]) continue
      let size = 0; const stack = [k]; seen[k] = 1
      while (stack.length) {
        const c = stack.pop()!, i = Math.floor(c / azs.length), j = c % azs.length
        size += D * D * Math.cos(els[i] * D)
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const ni = i + di, nj = (j + dj + azs.length) % azs.length
          if (ni < 0 || ni >= els.length) continue
          const n = ni * azs.length + nj
          if (on[n] && !seen[n]) { seen[n] = 1; stack.push(n) }
        }
      }
      biggest = Math.max(biggest, size)
    }
    return { coverage: lit / total, peak, patch: biggest / 1.52, nearest }
  }
  it('at the default amount they are sparse, faint, small and well away from the sun', () => {
    // The bugs: bright scratches across the sky, a band across the sun, or nothing to find at all.
    const amount = skyMarsCirrus.def.default
    expect(amount).toBeGreaterThan(0)
    for (const sunEl of [60, 20, 8]) for (const drift of [0, 13.7]) {
      const m = wispMetrics(sunEl, amount, drift)
      expect(m.coverage).toBeGreaterThan(0.005)
      expect(m.coverage).toBeLessThan(0.06)
      expect(m.peak).toBeLessThan(0.1)
      expect(m.patch).toBeLessThan(0.03)
      expect(m.nearest).toBeGreaterThanOrEqual(20)
    }
  }, 60_000)
})

describe('issue 493: the halo and the day stars', () => {
  it('on Mars the sky\'s own march owns the aureole: the sun\'s look leaves the sky beyond 15 degrees its own colour', () => {
    // The bug: the look's corona, lobe and fans flooded the low-sun sky pale blue grey and crossed the noon sun.
    expect(marsDustOwnsAureole(false)).toBe(1)
    expect(marsDustOwnsAureole(true)).toBe(0)
    applyPlanet('ares', 1); params.set('sky.marsRealism', 1)
    for (const el of [8, 60]) {
      const s = skyFor(el), sp = s.sky
      const so = sunOptics({ air: 0.32, rayleigh: sp.rayleigh, turbidity: sp.turbidity, mieCoefficient: sp.mieCoefficient, mieG: sp.mieDirectionalG, blueSunset: sp.blueSunset ?? 0, fogDensity: 0.00018, cloudCoverage: 0, sunY: s.sun[1], ice: 0, tint: glowTint(sp) })
      const gain = (0.45 + 0.55 * 0.68) / 0.3, k = marsDustOwnsAureole(true)
      const t = { lookW: 1 / 0.66, physX: 0.66 / so.coronaWidth, corona: so.corona * k, lobe: so.lobe * k, glow: gain, rays: gain }
      const shipped = { ...t, corona: so.corona, lobe: so.lobe }
      for (const ang of [15, 30, 60, 90]) {
        const sky = lum(s.at(dir(el + ang * 0.7, ang * 0.7)))
        expect(sunLookEnvelope(Math.cos(ang * D), t) / sky).toBeLessThan(0.1)
      }
      // Shipped, the look was more than the sky's own light out there at a low sun.
      if (el === 8) expect(sunLookEnvelope(Math.cos(30 * D), shipped) / lum(s.at(dir(el + 21, 21)))).toBeGreaterThan(1)
    }
  })
  it('the day sky hides them from anywhere inside the shell of air, and only from orbit do they show by day', () => {
    // The bug: 65 m up, where the air is already half as dense, the day stars and the galaxy came back at 40 percent.
    for (const alt of [2, 65, 200, 350]) expect(marsInsideAir(alt, 720)).toBe(1)
    expect(marsInsideAir(720, 720)).toBe(0)
    expect(marsInsideAir(5000, 720)).toBe(0)
  })
  it('stars and the Milky Way are hidden by the Martian day sky, and back at night', () => {
    // The bug: the galaxy's band drawn across the noon sun on Mars.
    expect(marsDayStars(false, 0.9)).toBe(1)
    expect(marsDayStars(true, 0.9)).toBe(0)
    expect(marsDayStars(true, 0.1)).toBe(0)
    expect(marsDayStars(true, -0.2)).toBe(1)
    let last = marsDayStars(true, 1)
    for (let y = 1; y > -0.3; y -= 0.005) { const v = marsDayStars(true, y); expect(v).toBeGreaterThanOrEqual(last); expect(v - last).toBeLessThan(0.08); last = v }
  })
})

describe('issue 493: blue low-sun halo survives ACES tone mapping and Mars display grade', () => {
  const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
  /** Exact Three.js ACESFilmicToneMapping + sRGB OETF (matching acesToSrgbF16 in shaderF16.ts). */
  function acesToSrgb(raw: RGB, exposure: number): RGB {
    const c = raw.map(v => Math.max(0, Math.min(200, v * exposure / 0.6)))
    const m = [
      0.59719 * c[0] + 0.35458 * c[1] + 0.04823 * c[2],
      0.07600 * c[0] + 0.90834 * c[1] + 0.01566 * c[2],
      0.02840 * c[0] + 0.13383 * c[1] + 0.83777 * c[2],
    ]
    const r = m.map(x => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.4329510) + 0.238081))
    const lin = [
      1.60475 * r[0] - 0.53108 * r[1] - 0.07367 * r[2],
      -0.10208 * r[0] + 1.10813 * r[1] - 0.00605 * r[2],
      -0.00327 * r[0] - 0.07276 * r[1] + 1.07602 * r[2],
    ].map(clamp01)
    return lin.map(v => (v <= 0.0031308 ? v * 12.92 : Math.pow(v, 1 / 2.4) * 1.055 - 0.055)) as RGB
  }
  function gradeDisplay(col: RGB, look: typeof BIOME_LOOKS.ares): RGB {
    const g = gradeFor(look, 1, { contrast: 0, saturation: 1, warmth: 0 })
    const c0 = col.map((v, i) => clamp01(v) * g.gain[i])
    const c1 = c0.map((v, i) => v + g.lift[i] * (1 - v) * (1 - v))
    const c2 = c1.map(v => v + (v * v * (3 - 2 * v) - v) * g.contrast)
    const l = 0.2126 * c2[0] + 0.7152 * c2[1] + 0.0722 * c2[2]
    return c2.map(v => clamp01(l + (v - l) * g.saturation)) as RGB
  }

  it('keeps B/R > 1 near a low Martian sun through ACES + Mars grade across exposures while outer sky stays warm', () => {
    applyPlanet('ares', 4)
    params.set('sky.marsRealism', 1)
    for (const el of [8, 3]) {
      const s = skyFor(el)
      const strength = blueHaloPreserveStrength(terrainLook.value, skyMarsRealism.value, s.sun[1])
      expect(strength).toBeGreaterThan(0.5)
      const ringHdr = s.at(dir(el + 4, 3))
      const outerHdr = s.at(dir(5, 90))
      for (const exp of [1, 2, 3.5]) {
        const ringAces = acesToSrgb(ringHdr, exp)
        const ringShown = gradeDisplay(preserveBlueHaloCpu(ringAces, ringHdr, strength), BIOME_LOOKS.ares)
        expect(ringShown[2] / ringShown[0], `el=${el} exp=${exp} ring B/R`).toBeGreaterThan(1.08)
        expect(ringShown[2] / ringShown[0], `el=${el} exp=${exp} preserves chroma over raw ACES`).toBeGreaterThan(ringAces[2] / ringAces[0])
        const outerShown = gradeDisplay(preserveBlueHaloCpu(acesToSrgb(outerHdr, exp), outerHdr, strength), BIOME_LOOKS.ares)
        expect(outerShown[0], `el=${el} exp=${exp} outer sky warm`).toBeGreaterThan(outerShown[2])
      }
    }
    // Pure white solar disc stays neutral white, negative HDR overshoot stays finite, midday Mars stays neutral.
    const discAces = acesToSrgb([50, 50, 50], 2)
    expect(preserveBlueHaloCpu(discAces, [50, 50, 50], 1)).toEqual(discAces)
    for (const c of preserveBlueHaloCpu([0.6, 0.65, 0.7], [-0.1, -0.05, 0.5], 1)) {
      expect(Number.isFinite(c)).toBe(true)
    }
    expect(blueHaloPreserveStrength(9, 1, Math.sin(60 * D))).toBe(0)
  })

  it('never alters non-Mars sunsets (Alpine, Desert, Tropic, Fire, Mire) or Mars with marsRealism off', () => {
    const warmSunsets = new Set(['alpine', 'desert', 'archipelago', 'volcanic', 'swamp'])
    for (const id of ['alpine', 'desert', 'archipelago', 'volcanic', 'swamp', 'ice', 'moon'] as const) {
      applyPlanet(id, 4)
      params.set('sky.marsRealism', 1)
      const s = skyFor(4)
      expect(blueHaloPreserveStrength(terrainLook.value, skyMarsRealism.value, s.sun[1]), id).toBe(0)
      const near = s.at(dir(8, 3))
      const ac = acesToSrgb(near, 0.5)
      expect(preserveBlueHaloCpu(ac, near, 0)).toEqual(ac)
      if (warmSunsets.has(id)) {
        const glow = glowTint(s.sky)
        expect(glow[0], `${id} warm sunset glow`).toBeGreaterThan(glow[2])
      }
    }
    expect(blueHaloPreserveStrength(9, 0, Math.sin(8 * D))).toBe(0)
  })
})
