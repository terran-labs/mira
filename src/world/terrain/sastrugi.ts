import { Fn, If, cos, dot, float, fract, max, mix, renderGroup, sin, smoothstep, sqrt, uniform, vec2, vec3, vec4 } from 'three/tsl'
import { snowGlaze, snowGlints, snowRidges, snowSunGlints } from '../../../shared/params'
import { fastNoise3 } from '../../core/shaderF16'
import { ZONE_WIND } from './elevationZones'
import type { GroundNode } from './material'

const relief = uniform(snowRidges.value).setGroup(renderGroup).onRenderUpdate(() => snowRidges.value)
const glaze = uniform(snowGlaze.value).setGroup(renderGroup).onRenderUpdate(() => snowGlaze.value)
const glints = uniform(snowGlints.value).setGroup(renderGroup).onRenderUpdate(() => snowGlints.value)
const sunGlintMode = uniform(snowSunGlints.value).setGroup(renderGroup).onRenderUpdate(() => (snowSunGlints.value > 0.5 ? 1 : 0))
const [wx, wz] = ZONE_WIND
export const acrossWind = vec3(-wz, 0, wx)

// The spot is entirely inside its cell, even at maximum jitter. Fade it before a pixel
// can span the core. Both the cell and its tilt stay fixed on the snow as the eye moves.
export const CRYSTAL = { cellsPerMetre: 16, radius: 0.13, jitter: 0.31, fadeStart: 0.032, fadeEnd: 0.095 }

/** Reach (m) for sunlit microfacet snow glints: starts fading at 6 m and gone by 14 m. */
export const SUN_GLINT_RANGE = { fadeStart: 6, fadeEnd: 14, prismStart: 3.5, prismEnd: 7.5 }

function crystal(at: GroundNode, span: GroundNode, view: GroundNode) {
  const grid = at.mul(CRYSTAL.cellsPerMetre).toVar()
  const id = grid.floor().dot(vec2(127.1, 311.7)).sin().mul(4093.73).fract().toVar()
  const jitter = vec2(id.mul(71.2), id.mul(93.7)).fract().sub(0.5).mul(2 * CRYSTAL.jitter)
  const d = grid.fract().sub(0.5).sub(jitter).toVar()
  const spot = float(1).sub(smoothstep(0, CRYSTAL.radius ** 2, d.dot(d)))
  const tilt = id.mul(23.7).fract().mul(2).sub(1)
  const facing = float(1).sub(smoothstep(0.03, 0.34, view.dot(acrossWind).sub(tilt).abs()))
  return spot.mul(facing).mul(smoothstep(0.72, 0.94, id))
    .mul(float(1).sub(smoothstep(CRYSTAL.fadeStart, CRYSTAL.fadeEnd, span))).mul(glints)
}

/**
 * Pure sunlit microfacet crystal glint reflectance (linear RGB, 0 textures, 0 samplers; #1473).
 *
 * Evaluates two seeded tilted crystal faces per ground-anchored 16 cells/m square against the sun
 * half-vector `normalize(sunDir + viewDir)`, keeping cell coordinates and hashes strictly in f32
 * so crystals never crawl on shader-f16 GPUs. The disc test skips ~94% of nearby snow pixels before
 * evaluating microfacet alignment. Routed into `directSpecular` inside `SubsurfaceLighting.direct`
 * and `IceLighting.direct` where real directional shadow visibility (`sun.g / key.g`) extinguishes
 * glints in shade and keeps lamp response separate.
 */
export function snowSunGlint(
  at: GroundNode,
  cover: GroundNode,
  upNormal: GroundNode,
  toEye: GroundNode,
  sunDir: GroundNode,
  distance: GroundNode,
  pixel: GroundNode,
): GroundNode {
  return Fn(() => {
    const out = vec3(0).toVar()
    const span = pixel.mul(CRYSTAL.cellsPerMetre).toVar()
    If(
      sunGlintMode.greaterThan(0.5)
        .and(glints.greaterThan(0.001))
        .and(span.lessThan(CRYSTAL.fadeEnd))
        .and(distance.lessThan(SUN_GLINT_RANGE.fadeEnd))
        .and(sunDir.y.greaterThan(0.01)),
      () => {
        const weight = cover.mul(smoothstep(0.70, 0.92, upNormal.y)).toVar()
        If(weight.greaterThan(0.002), () => {
          // Keep grid coordinates and hash in f32; sine-free hash avoids large-coord precision loss.
          const grid = at.mul(CRYSTAL.cellsPerMetre).toVar()
          const cell = grid.floor().toVar()
          const q0 = fract(vec3(cell.x, cell.y, cell.x).mul(vec3(0.1031, 0.11369, 0.13787))).toVar()
          const d0 = q0.dot(q0.yzx.add(33.33)).toVar()
          const r0 = fract(q0.x.add(q0.y).mul(q0.z.add(d0))).toVar()
          const r1 = fract(q0.y.add(q0.z).mul(q0.x.add(d0))).toVar()
          const jitter = vec2(r0, r1).sub(0.5).mul(2 * CRYSTAL.jitter)
          const off = grid.fract().sub(0.5).sub(jitter).toVar()
          const d2 = off.dot(off).toVar()
          const rad2 = CRYSTAL.radius * CRYSTAL.radius
          If(d2.lessThan(rad2), () => {
            const spot = float(1).sub(smoothstep(0, rad2, d2)).toVar()
            const view = toEye.normalize().toVar()
            const halfVec = sunDir.add(view).toVar()
            const aim = halfVec.div(halfVec.length().max(1e-4)).toVar()
            const nBase = upNormal.normalize().toVar()

            // Two independent seeded microfacet normals biased toward the snow surface normal.
            const r2 = fract(r0.mul(73.13).add(r1.mul(19.47))).toVar()
            const r3 = fract(r1.mul(61.71).add(r0.mul(37.83))).toVar()
            const a1 = r2.mul(6.2831853).toVar()
            const u1 = r3.mul(2).sub(1).toVar()
            const s1 = sqrt(max(float(0), float(1).sub(u1.mul(u1)))).toVar()
            const f1 = nBase.mul(1.35).add(vec3(s1.mul(cos(a1)), u1, s1.mul(sin(a1)))).normalize()

            const r4 = fract(r2.mul(43.17).add(r0.mul(29.73))).toVar()
            const r5 = fract(r3.mul(53.41).add(r1.mul(41.19))).toVar()
            const a2 = r4.mul(6.2831853).toVar()
            const u2 = r5.mul(2).sub(1).toVar()
            const s2 = sqrt(max(float(0), float(1).sub(u2.mul(u2)))).toVar()
            const f2 = nBase.mul(1.35).add(vec3(s2.mul(cos(a2)), u2, s2.mul(sin(a2)))).normalize()

            const lined = max(dot(f1, aim), dot(f2, aim)).toVar()
            const flash = smoothstep(0.974, 0.999, lined).toVar()
            If(flash.greaterThan(0.001), () => {
              // Heavy-tailed crystal brilliance: most shimmer softly, a few aligned facets blaze.
              const luck = fract(r0.mul(17.3).add(r2.mul(31.7))).toVar()
              const luck2 = luck.mul(luck).toVar()
              const luck6 = luck2.mul(luck2).mul(luck2)
              const power = float(0.22).add(luck.mul(0.55)).add(luck6.mul(3.1)).toVar()

              // Subtle spectral ice-crystal dispersion on ~28% of close crystals (< 7.5 m).
              const prismChance = smoothstep(0.70, 0.76, fract(r1.mul(23.1).add(r3.mul(13.7))))
              const prismNear = float(1).sub(smoothstep(SUN_GLINT_RANGE.prismStart, SUN_GLINT_RANGE.prismEnd, distance))
              const prism = prismChance.mul(prismNear).toVar()
              const hue = fract(r3.add(float(1).sub(lined).mul(40)))
              const rainbow = float(1.5).sub(hue.mul(4).sub(vec3(1, 2, 3)).abs()).clamp(0, 1)
              const tint = mix(vec3(0.92, 0.97, 1.05), rainbow.mul(1.35).add(0.25), prism.mul(0.55))

              const aa = float(1).sub(smoothstep(CRYSTAL.fadeStart, CRYSTAL.fadeEnd, span))
              const distFade = float(1).sub(smoothstep(SUN_GLINT_RANGE.fadeStart, SUN_GLINT_RANGE.fadeEnd, distance))
              out.assign(tint.mul(spot).mul(flash).mul(power).mul(aa).mul(distFade).mul(weight).mul(glints).mul(2.6))
            })
          })
        })
      },
    )
    return out
  })().toVar()
}

/** Shared by normal, colour and roughness. Keep coordinates and the cell hash in f32.
 * Pixel width comes from the unbranched world derivatives, in metres.
 * When `compileSunGlints` is true (non-lean tiers), suppresses the view-only albedo flash while
 * `terrain.snowSunGlints` is active so direct sunlit glints own daytime sparkle and lamps keep a
 * soft specular roughness response. */
export function sastrugi(
  at: GroundNode, cover: GroundNode, up: GroundNode, toEye: GroundNode,
  distance: GroundNode, pixel: GroundNode, mid: GroundNode, fine: GroundNode, daylight: GroundNode,
  compileSunGlints = false,
) {
  return Fn(() => {
    const result = vec4(0).toVar()
    const weight = cover.mul(smoothstep(0.74, 0.94, up))
      .mul(float(1).sub(smoothstep(14, 36, distance)))
      .mul(float(1).sub(smoothstep(0.024, 0.076, pixel))).toVar()
    If(weight.greaterThan(0), () => {
      // Fold a stretched noise field along its zero contours. A periodic wave here
      // made evenly spaced bars across the headlight beam, even with stable normals.
      const a = at.dot(vec2(wx, wz)).toVar()
      const b = at.dot(vec2(-wz, wx)).toVar()
      const field = fastNoise3(vec3(a.mul(0.62).add(mid), b.mul(1.94).add(fine.mul(0.95)), 7.7)).toVar()
      const crest = float(1).sub(smoothstep(0, 0.38, field.abs())).toVar()
      const ripple = float(b.mul(17).add(a.mul(2.2)).add(fine.mul(6)).add(field.mul(3))).toVar()
      const patch = smoothstep(-0.36, 0.36, float(fine.add(mid.mul(0.6)))).toVar()
      const resolved = patch.mul(float(1).sub(smoothstep(0.009, 0.034, float(pixel)))).toVar()
      // Opposing tilts on the two flanks. Keep the raking light at night gentle
      // without dimming the lamp, the glaze or the individual crystals.
      const strength = relief.mul(float(daylight).mul(0.75).add(0.25)).toVar()
      const slope = field.mul(crest).mul(0.93).add(ripple.cos().mul(resolved).mul(0.044))
      const hollow = float(1).sub(smoothstep(0.12, 0.72, crest)).mul(patch).mul(glaze)
      const flash = float(0).toVar()
      const span = pixel.mul(CRYSTAL.cellsPerMetre).toVar()
      If(span.lessThan(CRYSTAL.fadeEnd).and(distance.lessThan(12)), () => {
        flash.assign(crystal(at, span, toEye.normalize()).mul(float(1).sub(smoothstep(5, 12, distance))))
      })
      // The real lamps light the crystals. Keep the specular lobe wide enough for motion.
      const legacyShare = compileSunGlints ? float(1).sub(sunGlintMode) : float(1)
      const tone = crest.sub(0.5).mul(0.092).add(ripple.sin().mul(resolved).mul(0.019))
      const crystalRough = compileSunGlints ? mix(float(0.38), float(0.26), legacyShare) : float(0.26)
      const roughness = mix(mix(float(0.85), float(0.31), hollow), crystalRough, flash)
      result.assign(vec4(slope.mul(strength), tone.mul(strength).add(flash.mul(0.48).mul(legacyShare)), weight, roughness))
    })
    return result
  })().toVar()
}
