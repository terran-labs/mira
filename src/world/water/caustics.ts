/**
 * Light on the bed of clear shallow water (#762, the owner's reference frame).
 *
 * Caustics: the bright, moving web the ripples focus onto a sunlit bed. Two layers of warped
 * sine cells, each bright where its product of sines crosses zero, drifting at their own speeds,
 * between 0.1 and 4 m of water and stronger with a higher sun and more ripple. Contact shade: the
 * last few centimetres of water at the bank darken the bed under them a little, so rocks and banks
 * sit in a shaded edge instead of a bright seam. Both act on the bed seen through the water
 * (refraction.ts bedLight), so they appear only where the bed is drawn under it.
 */
import { abs, float, mix, pow, sin, smoothstep, vec2 } from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { shadeAt } from '../terrain/seamShift'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const waterCaustics = defineParam<number>({
  id: 'water.caustics', label: 'Caustics on shallow beds', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
export const riverCaustics = defineParam<number>({
  id: 'water.riverCaustics', label: 'River caustic strength', group: 'Water', scope: 'client',
  default: 0.45, min: 0, max: 1, step: 0.01,
})
export const riverCausticScale = defineParam<number>({
  id: 'water.riverCausticScale', label: 'River caustic frequency', group: 'Water', scope: 'client',
  default: 2.6, min: 0.5, max: 6, step: 0.1,
})

/** Metres of water over which the bank's contact shade fades out. */
export const CONTACT_DEPTH = 0.35
/** How dark the bed is right at the waterline, as a share of its light. */
export const CONTACT_FLOOR = 0.58

function causticLayer(uv: N, t: N): N {
  const warped = uv.add(vec2(sin(uv.y.mul(1.7).add(t.mul(0.6))), sin(uv.x.mul(1.3).sub(t.mul(0.5)))).mul(0.42))
  const cells = sin(warped.x.mul(3.1).add(t)).mul(sin(warped.y.mul(2.7).sub(t.mul(0.8))))
  return pow(float(1).sub(abs(cells)), 7)
}

/** The caustic web's brightness, 0 to about 1, at world `xz` and `time` seconds. */
export function causticWeb(xz: N, time: N): N {
  const t = float(time)
  return causticLayer(xz.mul(1.35), t).mul(0.6).add(causticLayer(xz.mul(2.2).add(vec2(17.3, -5.1)), t.mul(1.3)).mul(0.45))
}

/**
 * The bed's light multiplier at world `point` under `depth` metres of water: the caustic web lit
 * by a sun `sunHeight` (its direction's y) at `daylight`, scaled by `ripple` (0 still, 1 rippled)
 * and `gain`, times the contact shade at the waterline.
 */
export function bedLight(point: N, depth: N, time: N, sunHeight: N, daylight: N, ripple: N, gain: N,
  stream: N = float(0), frequency: N = float(1)): N {
  const shallow = smoothstep(0.1, 0.5, depth).mul(float(1).sub(smoothstep(2, 4, depth)))
  const sun = smoothstep(0.05, 0.5, sunHeight).mul(daylight)
  const caustic = causticWeb(shadeAt(point).xz.mul(frequency), time).mul(shallow).mul(sun).mul(mix(float(0.55), float(1), ripple)).mul(gain)
  const contact = mix(float(CONTACT_FLOOR), float(1), smoothstep(0.02, CONTACT_DEPTH, depth))
  // The riverbed already supplies a damp margin. A second contact shadow
  // on the water sheet would trace its polygon boundary in dark ink.
  return float(1).add(caustic.mul(1.4)).mul(mix(contact, float(1), stream))
}
