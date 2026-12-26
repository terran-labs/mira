/**
 * Light on the bed of clear shallow water (#762, the owner's reference frame).
 *
 * Caustics: the bright, moving web the ripples focus onto a sunlit bed. Two layers of warped
 * waves, focused at their crossing crests and drifting at their own speeds,
 * between 0.1 and 4 m of water and stronger with a higher sun and more ripple. Contact shade: the
 * last few centimetres of water at the bank darken the bed under them a little, so rocks and banks
 * sit in a shaded edge instead of a bright seam. Both act on the bed seen through the water
 * (refraction.ts bedLight), so they appear only where the bed is drawn under it.
 */
import { float, mix, smoothstep } from 'three/tsl'
import { focusedLight } from './projectedLight'
import { defineParam } from '../../../shared/params'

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

/** Project along the refracted sun ray, anchored to the receiver even when the eye moves. */
export function causticWeb(xz: N, depth: N, sun: N, time: N, flow: N, frequency: N): N {
  const q = xz.sub(sun.xz.mul(depth.mul(0.65).div(sun.y.max(0.32)))).toVar()
  const fine = q.mul(frequency).toVar()
  return focusedLight(q.x, q.y, time, flow).mul(0.65)
    .add(focusedLight(fine.y, fine.x, time.mul(1.3), flow).mul(0.35))
}

/**
 * The bed's light multiplier at world `point` under `depth` metres of water: the caustic web lit
 * by a sun `sunDir` at `daylight`, scaled by `ripple` (0 still, 1 rippled)
 * and `gain`, times the contact shade at the waterline.
 */
export function bedLight(point: N, depth: N, time: N, sunDir: N, daylight: N, ripple: N, gain: N,
  stream: N = float(0), frequency: N = float(1), flow: N = stream): N {
  const shallow = smoothstep(0.1, 0.5, depth).mul(float(1).sub(smoothstep(2, 4, depth)))
  const sun = smoothstep(0.05, 0.5, sunDir.y).mul(daylight)
  const caustic = causticWeb(point.xz, depth, sunDir, time, flow, frequency).mul(shallow).mul(sun).mul(mix(float(0.55), float(1), ripple)).mul(gain)
  const contact = mix(float(CONTACT_FLOOR), float(1), smoothstep(0.02, CONTACT_DEPTH, depth))
  // The riverbed already supplies a damp margin. A second contact shadow
  // on the water sheet would trace its polygon boundary in dark ink.
  return float(1).add(caustic.mul(0.68)).mul(mix(contact, float(1), stream))
}
