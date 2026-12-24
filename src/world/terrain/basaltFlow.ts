/**
 * Cooling joints in the massive member of a Fire flow. The caller supplies the
 * existing bedStateFn result and pixel footprint, even inside divergent branches.
 * The terrain owns rock cover, distance fade and the undisturbed ground height.
 */
import { Fn, float, floor, fract, mix, sin, smoothstep, vec3, vec4 } from 'three/tsl'
import type { GroundNode as N } from './material'

export interface BasaltFlowInput {
  bed: N
  packageIndex: N
  massive: N
  thickness: N
  position: N
  normal: N
  color: N
  roughness: N
  mobile: boolean
  /** Longer screen derivative of world position, in metres. */
  foot: N
}

// One joint per 1.5 m interval, with 35 cm of play either way. The nearest
// interval boundary is still 40 cm from the groove, well past its bevel.
const makeFlow = (mobile: boolean) => Fn(([p, n, state, foot]: [N, N, N, N]) => {
  const level: N = state.x, pack: N = state.y
  const steep: N = float(1).sub(smoothstep(0.46, 0.645, n.y)).mul(state.z).toVar()
  const phase: N = pack.mul(2.39).toVar()
  const slant: N = level.sub(0.5).mul(state.w).mul(1.8).toVar()
  const line: N = float(1).sub(smoothstep(0.05, 0.16, foot)).toVar()
  const bevel: N = float(1).sub(smoothstep(0.024, 0.062, foot)).toVar()
  const broad: N = float(1).sub(smoothstep(0.21, 0.55, foot)).toVar()
  // Project along both horizontal axes. The surface normal favours the
  // tangent one, so rounding a corner never switches texture coordinates.
  const weight: N = smoothstep(-0.27, 0.27, n.z.abs().sub(n.x.abs())).toVar()
  const cut = (axis: N, seed: N): N => {
    const lean: N = sin(axis.mul(0.17).add(seed)).mul(0.078).add(0.035)
    const u: N = axis.add(slant.mul(lean)).mul(1 / 1.5).toVar()
    const cell: N = floor(u).toVar()
    const jitter: N = sin(cell.mul(17.437).add(seed)).mul(0.35)
    const d: N = fract(u).sub(0.5).mul(1.5).sub(jitter).toVar()
    const dist: N = d.abs().toVar()
    const plate: N = cell.add(d.greaterThanEqual(0).toFloat()).toVar()
    const pick: N = fract(plate.mul(0.381966).add(seed)).toVar()
    const local: N = fract(pick.mul(pick.add(3.71)).mul(9.17)).toVar()
    const base: N = smoothstep(local.mul(0.14), local.mul(0.14).add(0.23), level)
    const rim: N = level.oneMinus().toVar()
    const mask: N = base.mul(smoothstep(0, pick.mul(0.12).add(0.09), rim)).toVar()
    const groove: N = smoothstep(0.026, 0.11, dist).oneMinus().mul(line).toVar()
    const facet: N = smoothstep(0.045, 0.27, dist).oneMinus().toVar()
    const tilt: N = d.sign().mul(facet).mul(bevel).mul(0.64)
      .add(local.sub(0.5).mul(0.24).mul(broad)).mul(mask)
    const body: N = local.mul(0.24).add(0.32).mul(broad)
    if (mobile) return vec3(body.add(groove.mul(0.46)).mul(mask), tilt, 0)
    // Each shaft has its own joint spacing and phase. Narrow splinters
    // cut across the grain only in the ragged upper part of the flow.
    const crown: N = smoothstep(local.mul(0.17).add(0.59), 0.94, level).toVar()
    const cross: N = fract(slant.mul(pick.mul(0.34).add(0.38))
      .add(local.mul(7.3)).add(u.sub(plate).mul(pick.sub(0.5)).mul(0.28))).sub(0.5).abs()
    const split: N = fract(u.mul(3.375).add(slant.mul(local.add(0.55)))).sub(0.5).abs()
    const chips: N = smoothstep(0.012, 0.056, cross).oneMinus().mul(0.32)
      .add(smoothstep(0.025, 0.17, split).oneMinus().mul(crown).mul(0.43))
      .mul(float(1).sub(smoothstep(0.024, 0.095, foot))).toVar()
    const dark: N = body.add(groove.mul(0.45)).add(chips).min(0.93).mul(mask)
    return vec3(dark, tilt, groove.mul(0.09).add(chips.mul(0.12)).sub(0.045).mul(mask))
  }
  const x: N = cut(p.x, phase).toVar(), z: N = cut(p.z, phase.add(1.53)).toVar()
  return vec4(mix(z.x, x.x, weight), weight.mul(x.y), weight.oneMinus().mul(z.y), mix(z.z, x.z, weight)).mul(steep)
}, { p: 'vec3', n: 'vec3', state: 'vec4', foot: 'float', return: 'vec4' })

const fullFlow = makeFlow(false)
const phoneFlow = makeFlow(true)

export function basaltFlow(input: BasaltFlowInput): { color: N; tilt: N; roughness: N; packed: N } {
  const { bed, packageIndex, massive, thickness, position, normal, color, roughness, mobile, foot } = input
  const state = vec4(fract(bed), packageIndex, massive, thickness)
  const flow: N = (mobile ? phoneFlow : fullFlow)(position, normal, state, foot)
  const slope: N = vec3(flow.y, 0, flow.z)
  const tilt = slope.sub(normal.mul(slope.dot(normal)))
  return {
    packed: flow,
    color: color.mul(float(1).sub(flow.x)),
    tilt,
    roughness: mobile ? roughness : roughness.add(flow.w).clamp(0, 1),
  }
}
