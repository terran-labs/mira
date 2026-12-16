/**
 * Snell's window: the sky seen from under water (#734). One function for every water underside,
 * desktop and phone.
 *
 * The owner, 15 December 2026, looking up from 14 m: "Shouldn't this circle where I can see out of
 * the water versus not be much, much less regular? ... It doesn't feel like we're hitting the
 * physical accuracy yet."
 *
 * Light leaves the water only where the sight line meets the surface within the critical angle of
 * the surface's own local normal (48.6 degrees for water, asin(1 / 1.333)). Each ripple and wave
 * tilts that normal, so the edge of the window is scalloped and ragged, opens islands of sky outside
 * the flat circle and patches of mirror inside it, and moves with the waves. How much light gets out
 * is the exact Fresnel transmission from water into air, which falls steeply to nothing at the
 * critical angle: the rim darkens as photographs show, sharper on calm water. Beyond it the surface
 * is a perfect mirror of the water below (total internal reflection).
 *
 * The edge is filtered, not blurred by a fixed angle: the transmission is averaged across the spread
 * of surface tilts a pixel covers (the slope variance the shader already sums for its roughness,
 * plus the screen derivative of the angle), so it stays crisp close by and never sparkles at the rim,
 * where the waves are seen most edge on.
 *
 * Plain functions on the CPU mirror the shader's, for tests.
 */
import { Fn, abs, dFdx, dFdy, float, max, mix, pow, select, sqrt, renderGroup, uniform, vec3, vec4 } from 'three/tsl'
import { waterUnderSunGlint, waterUnderTirAngle, waterUnderWindowSoftness } from './params'

type N = any // TSL node

/** Refractive index of water. */
export const WATER_IOR = 1.333

/** Exact Fresnel transmission from water into air at incidence cosine `cosI`, 0 beyond the critical angle. */
export function snellTransmitCpu(cosI: number, ior = WATER_IOR): number {
  const c = Math.min(1, Math.max(0, cosI))
  const sinT2 = ior * ior * (1 - c * c)
  if (sinT2 >= 1) return 0
  const cosT = Math.sqrt(1 - sinT2)
  const rs = (ior * c - cosT) / (ior * c + cosT)
  const rp = (ior * cosT - c) / (ior * cosT + c)
  return Math.max(0, 1 - 0.5 * (rs * rs + rp * rp))
}

/** Cosine of the critical angle for an index (cos asin(1 / ior)). */
export function criticalCosCpu(ior = WATER_IOR): number {
  return Math.sqrt(Math.max(0, 1 - 1 / (ior * ior)))
}

/**
 * The window seen through a surface of normal `normal` (unit, pointing up) along `lookUp` (unit,
 * camera to surface): the transmission, averaged over a tilt spread of `width` in cosine. CPU twin.
 */
export function snellWindowCpu(lookUp: readonly number[], normal: readonly number[], width = 0, ior = WATER_IOR): number {
  const cosI = lookUp[0] * normal[0] + lookUp[1] * normal[1] + lookUp[2] * normal[2]
  if (!(width > 0)) return snellTransmitCpu(cosI, ior)
  return (snellTransmitCpu(cosI - width, ior) + 2 * snellTransmitCpu(cosI, ior) + snellTransmitCpu(cosI + width, ior)) / 4
}

/** Exact transmission, emitted once per shader as its own function and called three times. */
const transmit = Fn(([cosI, ior]: N[]) => {
  const c = cosI.clamp(0, 1)
  const sinT2 = ior.mul(ior).mul(float(1).sub(c.mul(c)))
  const cosT = sqrt(float(1).sub(sinT2).max(0))
  const rs = ior.mul(c).sub(cosT).div(ior.mul(c).add(cosT).max(1e-5))
  const rp = ior.mul(cosT).sub(c).div(ior.mul(cosT).add(c).max(1e-5))
  const t = float(1).sub(rs.mul(rs).add(rp.mul(rp)).mul(0.5)).max(0)
  // Nothing gets out beyond the critical angle.
  return t.mul(select(sinT2.lessThan(1), float(1), float(0)))
}).setLayout({ name: 'snellTransmit', type: 'float', inputs: [{ name: 'cosI', type: 'float' }, { name: 'ior', type: 'float' }] })

/**
 * The underside's window and its colour, from the camera's upward ray `lookUp` (unit) and the
 * surface's local normal `normal` (unit, up). `slopeVariance` is the variance of surface slope the
 * pixel covers (the shader's `lost`), `minWidth` the least edge spread in cosine. Returns
 * vec4(colour, window): the window is how much of what lies beyond the surface shows.
 */
export const snellUnderside = Fn(([lookUp, normal, slopeVariance, ior, minWidth, shallowCol, deepCol, dayLight, sunDir, sunGlint]: N[]) => {
  const cosI = lookUp.dot(normal).toVar()
  // The spread of tilts under this pixel: the slope variance (one standard deviation of tilt is
  // about its square root, in cosine near the rim about the same), and how fast the angle runs
  // across the screen, so the rim neither aliases nor blurs more than the pixel does.
  const screen = abs(dFdx(cosI)).add(abs(dFdy(cosI)))
  const width = max(sqrt(slopeVariance.max(0)).mul(0.6).add(screen.mul(0.75)), minWidth).min(0.25).toVar()
  const win = transmit(cosI.sub(width), ior).add(transmit(cosI, ior).mul(2)).add(transmit(cosI.add(width), ior)).mul(0.25).toVar()
  // Beyond the window, total internal reflection: the water below, darker looking further down.
  const mirror = mix(shallowCol.mul(0.55), deepCol.mul(0.9), lookUp.y.negate().add(0.2).mul(1.25).clamp(0, 1))
  // Inside it, the sky along the refracted ray: pale toward the horizon (the rim), deeper overhead.
  const sinT2 = ior.mul(ior).mul(float(1).sub(cosI.mul(cosI)))
  const cosT = sqrt(float(1).sub(sinT2).max(0))
  const outY = cosT.mul(normal.y).add(lookUp.y.sub(cosI.mul(normal.y)).mul(ior)).clamp(-1, 1)
  const sky = mix(vec3(0.62, 0.86, 0.95), vec3(0.75, 0.9, 1), outY.clamp(0, 1)).mul(1.15)
  // The sun through each facet: a small bright glint along the refracted ray, bounded so it never
  // outshines what the exposure can carry under water (as every bright thing there is).
  const out = lookUp.sub(normal.mul(cosI)).mul(ior).add(normal.mul(cosT)).toVar()
  const glint = pow(out.dot(sunDir).max(0), 900).mul(win).mul(sunGlint).min(3)
  const colour = mix(mirror, sky, win).add(vec3(1, 0.96, 0.88).mul(glint)).mul(dayLight)
  return vec4(colour, win)
})

/** The window's live settings as uniforms, shared by every water underside (desktop and phone). */
export function snellUniforms(): { ior: N; minWidth: N; sunGlint: N } {
  const ior = uniform(1 / Math.sin((waterUnderTirAngle.value * Math.PI) / 180)).setGroup(renderGroup)
    .onRenderUpdate(() => 1 / Math.max(1e-3, Math.sin((waterUnderTirAngle.value * Math.PI) / 180)))
  // Least edge spread in cosine: the angle's sine times the softness in radians.
  const widthOf = () => Math.sin((waterUnderTirAngle.value * Math.PI) / 180) * (waterUnderWindowSoftness.value * Math.PI) / 180
  const minWidth = uniform(widthOf()).setGroup(renderGroup).onRenderUpdate(widthOf)
  const sunGlint = uniform(waterUnderSunGlint.value).setGroup(renderGroup).onRenderUpdate(() => waterUnderSunGlint.value)
  return { ior, minWidth, sunGlint }
}

/** `snellUnderside` with its arguments typed loosely: vectors and scalars as TSL nodes (#734). */
export const snellUndersideNode = (
  lookUp: N, normal: N, slopeVariance: N, ior: N, minWidth: N,
  shallowCol: N, deepCol: N, dayLight: N, sunDir: N, sunGlint: N,
): N => (snellUnderside as unknown as (...a: N[]) => N)(lookUp, normal, slopeVariance, ior, minWidth, shallowCol, deepCol, dayLight, sunDir, sunGlint)
