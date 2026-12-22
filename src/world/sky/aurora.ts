import { auroraNoise as unit } from './auroraNoise'
/**
 * The aurora's three quiet treatments for cold-world nights, and when one is out.
 *
 * `sky.auroraStyle` 0 is the curtains the sky has always drawn (AlienSkyMesh), untouched and
 * the default. 1 to 3 are drawn here, in the same sky shader behind a uniform branch: no
 * extra draw, no texture, and nothing is built when one appears, because the sky is on
 * screen from the first frame. They begin on the Ice moon and Alpine only; every other world
 * keeps style 0 whatever the slider says.
 *
 *  1  A low arc: one soft band over the pole-side horizon, crisp along its lower hem and
 *     dissolving upward, with faint rays that barely move.
 *  2  Tall curtains: two sheets folding slowly through one another, lit from a low hem to
 *     high overhead, their fine rays leaning toward the zenith as real ones do.
 *  3  A diffuse glow: no edges at all, slow gas turning over on itself low in the sky.
 *  4  Alternate the low arc and tall curtains on successive nights.
 *
 * Unlike style 0 (a hash of four-minute windows on the wall clock), these are an event of
 * the night: each world night either has one or does not, decided by the world's seed and
 * the night's number, at the chance `weather.auroraFrequency` gives. It is strongest toward
 * the pole, fades under the moon, under cloud and with the dawn, and is not drawn at the two
 * lowest graphics levels.
 */
import { Vector2 } from 'three/webgpu'
import { Fn, If, abs, clamp, dot, exp, float, mix, normalize, sin, smoothstep, uniform, vec2, vec3 } from 'three/tsl'
import { defineParam } from '../../../shared/params'

const S = { group: 'Sky', scope: 'world' } as const
export { skyAuroraStyle } from '../../../shared/previewParams'
/** How high in the sky it stands: 1 as designed, 2 twice as high. */
export const skyAuroraHeight = defineParam({ ...S, id: 'sky.auroraHeight', label: 'Aurora height', default: 1, min: 0.5, max: 2, step: 0.05 })
/** How fast it drifts and folds: 1 turns over in minutes. */
export const skyAuroraSpeed = defineParam({ ...S, id: 'sky.auroraSpeed', label: 'Aurora speed', default: 1, min: 0, max: 4, step: 0.05 })

/**
 * How much of `sky.aurora` each treatment takes, by style. The planets' strengths were set
 * for the old curtains (style 0, which this does not touch): the Ice moon's 1.45 on the
 * diffuse glow filled the sky, so the glow takes about half, and the arc a little less than all.
 */
export const AURORA_STYLE_STRENGTH: readonly number[] = [1, 0.85, 1, 0.5]

/** `terrain.look` of the worlds the new treatments begin on: Alpine and the Ice moon. */
export const AURORA_LOOKS: readonly number[] = [2, 4]
/** Graphics levels below this draw none of the new treatments. */
export const AURORA_MIN_LEVEL = 2

/**
 * What the sky shader reads, written each frame by Environment.
 *  - style: 0 the old curtains, 1 to 3 a treatment here.
 *  - gate: its light now, 0 for none: strength, the night, the weather and whether tonight has one.
 *  - clock: seconds of its own clock, advanced at `sky.auroraSpeed`.
 *  - height: `sky.auroraHeight`.
 *  - pole: unit heading (x, z) on the ground toward the pole.
 *  - seed: 0..1 from the world's seed: where in the pattern this world's sky sits.
 */
export function createAuroraUniforms() {
  return {
    style: uniform(0), gate: uniform(0), clock: uniform(0),
    height: uniform(1), invHeight: uniform(1), breathe: uniform(0.88),
    pole: uniform(new Vector2(0, -1)), seed: uniform(0),
  }
}
export type AuroraUniforms = ReturnType<typeof createAuroraUniforms>

/**
 * The treatment in force: the slider's on the worlds that have them, 0 elsewhere. `drawn` is
 * false where the device's level is too low for a new treatment (the old curtains are not
 * drawn in its place: the room asked for something this device does not draw).
 */
export function auroraStyleFor(look: number, style: number, level: number, seed: number, night: number, out?: { style: number; drawn: boolean }): { style: number; drawn: boolean } {
  const wanted = Number.isFinite(style) ? Math.max(0, Math.min(4, Math.round(style))) : 0
  const rounded = Number.isFinite(look) ? Math.round(look) : 0
  const safeSeed = Number.isFinite(seed) ? Math.round(seed) : 0
  const safeNight = Number.isFinite(night) ? Math.round(night) : 0
  let resolved: number
  let drawn: boolean
  if (wanted === 0 || (rounded !== 2 && rounded !== 4)) {
    resolved = 0
    drawn = true
  } else {
    // Each world starts on its own parity. Both renderers receive the same concrete style.
    resolved = wanted === 4 ? 1 + ((safeSeed ^ safeNight) & 1) : wanted
    drawn = level >= AURORA_MIN_LEVEL
  }
  if (out) {
    out.style = resolved
    out.drawn = drawn
    return out
  }
  return { style: resolved, drawn }
}

/** The number of the night at `days` (days on the world's clock, noon to noon is one night). */
export function nightNumber(days: number): number {
  return Number.isFinite(days) ? Math.floor(days - 0.5) : 0
}

/** Whether this night on this world has an aurora, at `chance` (0 never, 1 every night). */
export function auroraTonight(seed: number, night: number, chance: number): boolean {
  if (!(chance > 0)) return false
  return chance >= 1 || unit(Math.round(seed), night) < chance
}

/** Where in the pattern a world's sky sits, 0..1. */
export function auroraSeed(seed: number): number {
  return unit(Math.round(seed), 7919)
}

/**
 * How much of its light is left under this moon and this much cloud, 0..1. The moon here is
 * always opposite the sun, so a full moonlit midnight takes about a third of it; an overcast
 * sky takes most of what is left before the clouds themselves cover it.
 */
export function auroraWeatherFade(moon: number, cloudCoverage: number): number {
  const safeMoon = Number.isFinite(moon) ? moon : 0
  const safeCloud = Number.isFinite(cloudCoverage) ? cloudCoverage : 0
  const m = Math.min(1, Math.max(0, safeMoon)), c = Math.min(1, Math.max(0, (safeCloud - 0.35) / 0.55))
  return (1 - 0.35 * m) * (1 - 0.75 * c * c * (3 - 2 * c))
}

/** The heading (radians, atan2(z, x)) of a ground direction, or `fallback` where it has none. */
export function auroraPoleHeading(x: number, z: number, fallback: number): number {
  return x * x + z * z > 1e-6 ? Math.atan2(z, x) : Number.isFinite(fallback) ? fallback : -Math.PI / 2
}

/** `from` turned the short way toward `to` by `share` (0..1) of the angle between them. */
export function turnToward(from: number, to: number, share: number): number {
  let d = (to - from) % (2 * Math.PI)
  if (d > Math.PI) d -= 2 * Math.PI
  else if (d < -Math.PI) d += 2 * Math.PI
  return from + d * Math.min(1, Math.max(0, share))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * The light of treatments 1 to 3 toward a unit view direction, already scaled by the gate.
 * `noise` is the sky's own gradient noise (about -1..1); `moonDir` is the unit direction of
 * the moon; `low` and `high` are the world's two aurora colours.
 */
export function auroraLight(direction: N, u: AuroraUniforms, low: N, high: N, noise: (p: N) => N, moonDir: N, styleMask = 7): N {
  return Fn(() => {
    const hermite = (x: N, lo: number, invSpan: number): N => smoothstep(lo, lo + 1 / invSpan, x)
    const t = u.clock as N
    // Elevation in the display's own terms. Defer plane projection, normalize, and pole dot inside active branches.
    const y = direction.y.mul(u.invHeight as N).toVar() as N
    const pole = u.pole as N
    const offset = vec2((u.seed as N).mul(37.0), (u.seed as N).mul(-23.0)).toVar() as N
    const light = vec3(0.0).toVar() as N

    const emitStyle1 = () => {
      // 1. A low arc. Band falls below 0.001 outside y in (-0.5, 1.28) and across the anti-pole hemisphere.
      If(y.greaterThan(-0.5).and(y.lessThan(1.28)), () => {
      const flat = normalize(direction.xz.add(vec2(1e-5, 0))).toVar() as N
      const toward = dot(flat, pole).toVar() as N
      If(toward.greaterThan(0.05), () => {
        const round = flat.x.mul(pole.y).sub(flat.y.mul(pole.x)).toVar() as N
        const baseCentre = float(0.3).sub(round.mul(round).mul(0.34)).toVar() as N
        const dRough = y.sub(baseCentre).toVar() as N
        // swell + sag stay within +-0.07; outside dRough in (-0.42, 1.00) band < 0.001, so skip both noises.
        If(dRough.greaterThan(-0.42).and(dRough.lessThan(1.0)), () => {
          const swell = noise(vec2(round.mul(3.4).add(offset.x), t.mul(0.03))).mul(0.05)
          const sag = noise(vec2(round.mul(7.3).add(offset.y), t.mul(0.05))).mul(0.02)
          const d = dRough.sub(swell.add(sag)).toVar() as N
          // Evaluate only the active side of the hem: skip Hermite outside the 0.02 transition seam
          // and skip below-hem noise/div/exp where exp(-(d / 0.115)^2) < 1e-4.
          const band = float(0.0).toVar() as N
          If(d.lessThanEqual(-0.01), () => {
            If(d.greaterThan(-0.36), () => {
              const feather = noise(vec2(round.mul(4.6).sub(offset.x), t.mul(0.04))).mul(0.035).add(0.08)
              const df = d.div(feather).toVar() as N
              band.assign(exp(df.mul(df).negate()))
            })
          }).ElseIf(d.greaterThanEqual(0.01), () => {
            band.assign(exp(d.mul(-1 / 0.13)))
          }).Else(() => {
            const feather = noise(vec2(round.mul(4.6).sub(offset.x), t.mul(0.04))).mul(0.035).add(0.08)
            const df = d.div(feather).toVar() as N
            const below = exp(df.mul(df).negate())
            const above = exp(d.max(0.0).mul(-1 / 0.13))
            band.assign(mix(below, above, hermite(d, -0.01, 50.0)))
          })
          // Skip 2 gradient noises and breathe sin() across sky pixels outside the low aurora arc.
          If(band.greaterThan(0.001), () => {
            const rays = noise(vec2(round.mul(16.0).add(offset.y), t.mul(0.11))).mul(0.2).add(0.8)
            const stretch = noise(vec2(round.mul(2.9).add(offset.y.mul(0.5)), t.mul(0.025))).mul(0.3).add(0.75)
            const reach = float(1.0).toVar()
            If(toward.lessThan(0.6), () => { reach.assign(hermite(toward, 0.05, 1 / 0.55)) })
            const breathe = u.breathe as N
            const dMix = float(0.0).toVar()
            If(d.greaterThan(0.02), () => {
              If(d.lessThan(0.22), () => { dMix.assign(hermite(d, 0.02, 5.0).mul(0.45)) }).Else(() => { dMix.assign(0.45) })
            })
            light.assign(mix(low, high, dMix).mul(band.mul(rays).mul(stretch).mul(reach).mul(breathe).mul(0.8)))
          })
        })
      })
      })
    }

    const emitStyle2 = () => {
      // 2. Tall curtains. hem = 0.12 + w1 * 0.04 >= 0.08, so rise == 0 below y = 0.08.
      If(y.greaterThan(0.08), () => {
        const p = direction.xz.mul(float(1.0).div(y.add(0.2))).add(offset)
        const q = p.mul(0.9).toVar() as N
        const w1 = noise(q.mul(0.7).add(vec2(t.mul(0.021), t.mul(-0.013)))).toVar() as N
        const hem = float(0.12).add(w1.mul(0.04)).toVar() as N
        const dy = y.sub(hem).toVar() as N
        // hermite(dy, 0, 1 / 0.07) > 0.001 iff dy > 0.0013: skip rise Hermite below the curtain hem.
        If(dy.greaterThan(0.0013), () => {
          const rise = float(1.0).toVar() as N
          If(dy.lessThan(0.07), () => { rise.assign(hermite(dy, 0, 1 / 0.07)) })
          const w2 = noise(q.mul(1.9).add(vec2(t.mul(-0.017), t.mul(0.024)))).toVar() as N
          const fold = q.x.mul(1.1).add(q.y.mul(0.75)).add(w1.mul(2.1)).add(w2.mul(0.5)).toVar() as N
          const fold2 = q.x.mul(-0.7).add(q.y.mul(1.2)).add(w2.mul(1.7)).sub(t.mul(0.03))
          const s1 = float(1.0).sub(abs(sin(fold))).max(1e-5).toVar() as N
          const s2 = float(1.0).sub(abs(sin(fold2))).max(1e-5).toVar() as N
          const sheet = s1.mul(s1).mul(s1)
          const sheet2 = s2.mul(s2).mul(s2).mul(s2.sqrt()).mul(0.55)
          const sheets = sheet.add(sheet2).toVar() as N
          // Skip normalize/poleSide, fine ray gradient noise, and vertical exp() in dark gaps between curtains.
          If(sheets.greaterThan(0.001), () => {
            const flat = normalize(direction.xz.add(vec2(1e-5, 0))) as N
            const toward = dot(flat, pole).toVar() as N
            const poleSide = float(0.12).toVar() as N
            If(toward.greaterThan(-0.55), () => {
              If(toward.lessThan(0.75), () => { poleSide.assign(hermite(toward, -0.55, 1 / 1.3).mul(0.88).add(0.12)) })
                .Else(() => { poleSide.assign(1.0) })
            })
            const fall = exp(dy.max(0.0).mul(-2.2))
            // Fine rays along the sheet. They ride the sky plane, so they lean toward the zenith.
            const fine = noise(vec2(fold.mul(5.5), t.mul(0.16))).mul(0.5).add(0.5)
            const rays = mix(float(0.55), float(1.0), fine)
            const dyMix = float(0.0).toVar() as N
            If(dy.greaterThan(0.1), () => {
              If(dy.lessThan(0.6), () => { dyMix.assign(hermite(dy, 0.1, 2.0)) }).Else(() => { dyMix.assign(1.0) })
            })
            light.assign(mix(low, high, dyMix).mul(sheets.mul(rays).mul(rise).mul(fall).mul(poleSide).mul(0.7)))
          })
        })
      })
    }

    const emitStyle3 = () => {
      // 3. A diffuse glow: gas turning over on itself, with no edge anywhere.
      If(y.greaterThan(0.03).and(y.lessThan(0.95)), () => {
        // Rise [0.03, 0.22] and fall [0.35, 0.95] are disjoint; middle [0.22, 0.35] skips both Hermites.
        const veil = float(1.0).toVar() as N
        If(y.lessThan(0.22), () => { veil.assign(hermite(y, 0.03, 1 / 0.19)) })
          .ElseIf(y.greaterThan(0.35), () => { veil.assign(float(1.0).sub(hermite(y, 0.35, 1 / 0.6))) })
        If(veil.greaterThan(0.001), () => {
          const p = direction.xz.mul(float(1.0).div(y.add(0.2))).add(offset)
          const q = p.mul(0.45).toVar() as N
          const warp = vec2(noise(q.add(vec2(t.mul(0.012), 0.0))), noise(q.add(vec2(5.2, t.mul(-0.01))))).toVar() as N
          const g1 = noise(q.mul(1.3).add(warp.mul(1.6)).add(vec2(0.0, t.mul(0.015))))
          const g2 = noise(q.mul(2.7).sub(warp).add(vec2(t.mul(-0.02), 3.1)))
          const gIn = g1.mul(0.7).add(g2.mul(0.3)).toVar() as N
          // Skip Hermite, normalize/poleSide, and colour mix when gas == 0 (gIn <= -0.25).
          If(gIn.greaterThan(-0.25), () => {
            const gas = float(1.0).toVar() as N
            If(gIn.lessThan(0.75), () => { gas.assign(hermite(gIn, -0.25, 1.0)) })
            If(gas.greaterThan(0.01), () => {
              const flat = normalize(direction.xz.add(vec2(1e-5, 0))) as N
              const toward = dot(flat, pole).toVar() as N
              const poleSide = float(0.12).toVar() as N
              If(toward.greaterThan(-0.55), () => {
                If(toward.lessThan(0.75), () => { poleSide.assign(hermite(toward, -0.55, 1 / 1.3).mul(0.88).add(0.12)) })
                  .Else(() => { poleSide.assign(1.0) })
              })
              const yMix = float(0.0).toVar() as N
              If(y.greaterThan(0.3), () => {
                If(y.lessThan(0.8), () => { yMix.assign(hermite(y, 0.3, 2.0).mul(0.3)) }).Else(() => { yMix.assign(0.3) })
              })
              light.assign(mix(low, high, gas.mul(0.35).add(yMix)).mul(gas.mul(gas).mul(veil).mul(poleSide).mul(0.8)))
            })
          })
        })
      })
    }

    const has1 = (styleMask & 1) !== 0
    const has2 = (styleMask & 2) !== 0
    const has3 = (styleMask & 4) !== 0
    if (has1 && !has2 && !has3) {
      emitStyle1()
    } else if (!has1 && has2 && !has3) {
      emitStyle2()
    } else if (!has1 && !has2 && has3) {
      emitStyle3()
    } else if (has1 && has2 && !has3) {
      If((u.style as N).lessThan(1.5), emitStyle1).Else(emitStyle2)
    } else {
      If((u.style as N).lessThan(1.5), emitStyle1)
        .ElseIf((u.style as N).lessThan(2.5), emitStyle2)
        .Else(emitStyle3)
    }
    // Washed out close to the moon. Skip moon Hermite on ~98% of sky pixels outside the moon cone (dot <= 0.9).
    const out = vec3(0.0).toVar() as N
    If(light.x.add(light.y).add(light.z).greaterThan(1e-4), () => {
      const mDot = dot(direction, moonDir).toVar() as N
      const nearMoon = float(0.0).toVar() as N
      If(mDot.greaterThan(0.9), () => {
        If(mDot.lessThan(1.0), () => { nearMoon.assign(hermite(mDot, 0.9, 10.0)) }).Else(() => { nearMoon.assign(1.0) })
      })
      out.assign(light.mul(u.gate as N).mul(float(1.0).sub(nearMoon.mul(0.6))))
    })
    return out
  })().toVar()
}
