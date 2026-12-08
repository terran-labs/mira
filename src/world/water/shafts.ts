import type { Node } from 'three/webgpu'
import { cameraPosition, exp, float, Fn, If, inverseSqrt, Loop, renderGroup, sin, time, uniform, vec2 } from 'three/tsl'
import { waterShaftGain } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

export const SHAFT_REACH = 28
const strength = uniform(1).setGroup(renderGroup).onRenderUpdate(() => waterShaftGain.value)

const underwaterShaftsFn = Fn(([view, distance, level, sun, gain, camPos, tNow]: [N, N, N, N, N, N, N]) => {
  const result = float(0).toVar()
  If(gain.greaterThan(0.001).and(distance.greaterThan(0.05)), () => {
    const reach = distance.min(SHAFT_REACH).toVar()
    // Refract the incident ray toward the normal as it enters water.
    const horizontal = sun.xz.mul(0.75).toVar()
    const slope = horizontal.mul(inverseSqrt(float(1).sub(horizontal.dot(horizontal)))).toVar()
    const t1 = tNow.mul(0.13)
    const t2 = tNow.mul(0.17)
    const stepVec = view.mul(reach.mul(0.2)).toVar()
    const atXZ = camPos.xz.add(stepVec.xz.mul(0.5)).toVar()
    const sub = level.sub(camPos.y.add(stepVec.y.mul(0.5))).toVar()
    // Hoist the two 2D wave-projection dot products into scalar linear steps across the 5-sample march.
    const kPhase = vec2(0.31, 0.21)
    const kRip = vec2(-0.16, 0.39)
    const slopePhase = slope.dot(kPhase).toVar()
    const slopeRip = slope.dot(kRip).toVar()
    const basePhase = atXZ.dot(kPhase).add(t1).toVar()
    const stepPhase = stepVec.xz.dot(kPhase).toVar()
    const baseRip = atXZ.dot(kRip).sub(t2).toVar()
    const stepRip = stepVec.xz.dot(kRip).toVar()
    // Exact identity: exp(-0.045 * max(d, 0)) === min(1, exp(-0.045 * d)); stepping rawAtt
    // geometrically replaces 5 exp() calls per underwater pixel with 2 exp() + 4 multiplies.
    const rawAtt = exp(sub.mul(-0.045)).toVar()
    const attStep = exp(stepVec.y.mul(0.045)).toVar()
    const endSub = sub.sub(stepVec.y.mul(4))
    // When all 5 samples remain submerged (depth == sub >= 0), phase and ripple advance linearly
    // with constant step deltas and rawAtt <= 1, skipping per-step max/min/mul ops (~99% of pixels).
    If(sub.greaterThanEqual(0).and(endSub.greaterThanEqual(0)), () => {
      const ph = basePhase.add(slopePhase.mul(sub)).toVar()
      const dPh = stepPhase.sub(slopePhase.mul(stepVec.y)).toVar()
      const rp = baseRip.add(slopeRip.mul(sub)).toVar()
      const dRp = stepRip.sub(slopeRip.mul(stepVec.y)).toVar()
      Loop(5, () => {
        const ripple = sin(rp).toVar()
        const broad = sin(ph.add(ripple)).mul(0.5).add(0.5).toVar()
        const fine = sin(ph.mul(2.7).sub(ripple)).mul(0.22).add(0.78)
        result.addAssign(broad.mul(broad).mul(fine).mul(rawAtt))
        ph.addAssign(dPh)
        rp.addAssign(dRp)
        rawAtt.mulAssign(attStep)
      })
    }).Else(() => {
      Loop(5, () => {
        const depth = sub.max(0).toVar()
        const phase = basePhase.add(slopePhase.mul(depth)).toVar()
        const ripple = sin(baseRip.add(slopeRip.mul(depth))).toVar()
        const broad = sin(phase.add(ripple)).mul(0.5).add(0.5).toVar()
        const fine = sin(phase.mul(2.7).sub(ripple)).mul(0.22).add(0.78)
        result.addAssign(broad.mul(broad).mul(fine).mul(rawAtt.min(1)))
        basePhase.addAssign(stepPhase)
        baseRip.addAssign(stepRip)
        sub.subAssign(stepVec.y)
        rawAtt.mulAssign(attStep)
      })
    })
    const path = float(1).sub(exp(reach.mul(-0.09)))
    result.mulAssign(path.mul(gain).mul(0.2).mul(view.dot(sun).mul(0.25).add(0.65)))
  })
  return result
}, { view: 'vec3', distance: 'float', level: 'float', sun: 'vec3', gain: 'float', camPos: 'vec3', tNow: 'float', return: 'float' })

/** Integrate light scattered between the lens and either a solid, the surface or open water. */
export function underwaterShafts(view: Node<'vec3'>, distance: Node<'float'>, level: Node<'float'>,
  sun: Node<'vec3'>, direct: Node<'float'>) {
  return underwaterShaftsFn(view, distance, level, sun, direct.mul(strength), cameraPosition, time)
}
