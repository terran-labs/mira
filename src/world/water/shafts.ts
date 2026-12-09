import type { Node } from 'three/webgpu'
import { cameraPosition, exp, float, Fn, If, inverseSqrt, Loop, renderGroup, sin, time, uniform, vec2, wgslFn } from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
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
    const path = float(1).sub(exp(reach.mul(-0.09)))
    result.mulAssign(path.mul(gain).mul(0.2).mul(view.dot(sun).mul(0.25).add(0.65)))
  })
  return result
}, { view: 'vec3', distance: 'float', level: 'float', sun: 'vec3', gain: 'float', camPos: 'vec3', tNow: 'float', return: 'float' })

const underwaterShaftsF16 = wgslFn(`
fn underwaterShaftsF16(view : vec3<f32>, distance : f32, level : f32, sun : vec3<f32>, gain : f32, camPos : vec3<f32>, tNow : f32) -> f32 {
  if (gain <= 0.001 || distance <= 0.05) { return 0.0; }
  let reach = min(distance, ${ SHAFT_REACH.toFixed(1) });
  let horizontal = sun.xz * 0.75;
  let slope = horizontal * inverseSqrt(max(1e-6, 1.0 - dot(horizontal, horizontal)));
  let stepVec = view * (reach * 0.2);
  let atXZ = camPos.xz + stepVec.xz * 0.5;
  var sub = level - (camPos.y + stepVec.y * 0.5);
  let kPhase = vec2<f32>(0.31, 0.21);
  let kRip = vec2<f32>(-0.16, 0.39);
  let slopePhase = dot(slope, kPhase);
  let slopeRip = dot(slope, kRip);
  var basePhase = dot(atXZ, kPhase) + tNow * 0.13;
  let stepPhase = dot(stepVec.xz, kPhase);
  var baseRip = dot(atXZ, kRip) - tNow * 0.17;
  let stepRip = dot(stepVec.xz, kRip);
  var rawAtt = f16(exp(clamp(sub * -0.045, -14.0, 10.0)));
  let attStep = f16(exp(clamp(stepVec.y * 0.045, -10.0, 10.0)));
  var acc : f16 = 0.0h;
  for (var i : i32 = 0; i < 5; i = i + 1) {
    let depth = max(sub, 0.0);
    let phase = basePhase + slopePhase * depth;
    let ripple = sin(baseRip + slopeRip * depth);
    let broad = f16(sin(phase + ripple)) * 0.5h + 0.5h;
    let fine = f16(sin(phase * 2.7 - ripple)) * 0.22h + 0.78h;
    acc = acc + broad * broad * fine * min(rawAtt, 1.0h);
    basePhase = basePhase + stepPhase;
    baseRip = baseRip + stepRip;
    sub = sub - stepVec.y;
    rawAtt = rawAtt * attStep;
  }
  let path = 1.0h - exp(f16(reach) * -0.09h);
  let dirTerm = f16(dot(view, sun)) * 0.25h + 0.65h;
  return f32(acc * path * f16(gain) * 0.2h * dirTerm);
}
`)

/** Integrate light scattered between the lens and either a solid, the surface or open water. */
export function underwaterShafts(view: Node<'vec3'>, distance: Node<'float'>, level: Node<'float'>,
  sun: Node<'vec3'>, direct: Node<'float'>) {
  const g = direct.mul(strength)
  return Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return underwaterShaftsF16({ view, distance, level, sun, gain: g, camPos: cameraPosition, tNow: time })
    }
    return underwaterShaftsFn(view, distance, level, sun, g, cameraPosition, time)
  })()
}
