/**
 * Cooling joints in the massive member of a Fire flow. The caller supplies the
 * existing bedStateFn result and pixel footprint, even inside divergent branches.
 * The terrain owns rock cover, distance fade and the undisturbed ground height.
 */
import { Fn, float, floor, fract, mix, select, sin, smoothstep, vec2, vec3, vec4 } from 'three/tsl'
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
  // Blending two projections draws crossed joints on a diagonal face.
  // Snap the strike to the nearest eighth turn, hiding only the cuts
  // at the switch. The bed continues around the bend.
  const bearing: N = n.x.abs().sub(n.z.abs()).div(n.x.abs().add(n.z.abs()).max(0.001)).toVar()
  const boundary = Math.SQRT2 - 1
  const axis: N = select(bearing.lessThan(0), vec2(1, 0), vec2(0, 1))
  const diagonal: N = vec2(1, n.x.mul(n.z).sign().negate()).mul(Math.SQRT1_2)
  const strike: N = select(bearing.abs().lessThan(boundary), diagonal, axis).toVar()
  const cuts: N = smoothstep(0, 0.095, bearing.abs().sub(boundary).abs()).toVar()
  const across: N = p.xz.dot(strike).toVar()
  const lean: N = sin(across.mul(0.17).add(phase)).mul(0.078).add(0.035)
  const u: N = across.add(slant.mul(lean)).mul(1 / 1.5).toVar()
  const cell: N = floor(u).toVar()
  const jitter: N = sin(cell.mul(17.437).add(phase)).mul(0.35)
  const d: N = fract(u).sub(0.5).mul(1.5).sub(jitter).toVar()
  const dist: N = d.abs().toVar()
  const plate: N = cell.add(d.greaterThanEqual(0).toFloat()).toVar()
  const pick: N = fract(plate.mul(0.381966).add(phase)).toVar()
  const local: N = fract(pick.mul(pick.add(3.71)).mul(9.17)).toVar()
  const base: N = smoothstep(local.mul(0.14), local.mul(0.14).add(0.23), level)
  const rim: N = level.oneMinus().toVar()
  const mask: N = base.mul(smoothstep(0, pick.mul(0.12).add(0.09), rim)).toVar()
  const groove: N = smoothstep(0.026, 0.11, dist).oneMinus().mul(line).toVar()
  const facet: N = smoothstep(0.045, 0.27, dist).oneMinus().toVar()
  const tilt: N = d.sign().mul(facet).mul(bevel).mul(0.64)
    .add(local.sub(0.5).mul(0.24).mul(broad)).mul(mask)
  const body: N = local.mul(0.24).add(0.32).mul(broad)
  const shade: N = broad.mul(0.44).mul(smoothstep(0.04, 0.28, level)).mul(smoothstep(0, 0.15, rim))
  const slope: N = strike.mul(tilt).mul(cuts).toVar()
  const packResult = (tone: N, rough: N) => vec4(mix(shade, tone, cuts), slope.x, slope.y, rough.mul(cuts)).mul(steep)
  if (mobile) return packResult(body.add(groove.mul(0.46)).mul(mask), float(0))
  // Each shaft has its own joint spacing and phase. Narrow splinters
  // cut across the grain only in the ragged upper part of the flow.
  const crown: N = smoothstep(local.mul(0.17).add(0.59), 0.94, level).toVar()
  const cross: N = fract(slant.mul(pick.mul(0.34).add(0.38))
    .add(local.mul(7.3)).add(u.sub(plate).mul(pick.sub(0.5)).mul(0.28))).sub(0.5).abs()
  const split: N = fract(u.mul(2.4).add(slant.mul(local.sub(0.48)).mul(2.7)).add(pick)).sub(0.5).abs()
  const chips: N = smoothstep(0.012, 0.056, cross).oneMinus().mul(0.32)
    .add(smoothstep(0.025, 0.17, split).oneMinus().mul(crown).mul(0.43))
    .mul(float(1).sub(smoothstep(0.024, 0.095, foot))).toVar()
  const dark: N = body.add(groove.mul(0.45)).add(chips).min(0.93).mul(mask)
  return packResult(dark, groove.mul(0.09).add(chips.mul(0.12)).sub(0.045).mul(mask))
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
