import type { Node } from 'three/webgpu'
import { cameraPosition, exp, float, If, renderGroup, sin, time, uniform, vec2 } from 'three/tsl'
import { waterShaftGain } from './params'

export const SHAFT_REACH = 28
const strength = uniform(1).setGroup(renderGroup).onRenderUpdate(() => waterShaftGain.value)

/** Integrate light scattered between the lens and either a solid, the surface or open water. */
export function underwaterShafts(view: Node<'vec3'>, distance: Node<'float'>, level: Node<'float'>,
  sun: Node<'vec3'>, direct: Node<'float'>) {
  const result = float(0).toVar()
  If(direct.mul(strength).greaterThan(0), () => {
    const reach = distance.min(SHAFT_REACH).toVar()
    // Refract the incident ray toward the normal as it enters water.
    const horizontal = sun.xz.mul(0.75)
    const slope = horizontal.div(float(1).sub(horizontal.dot(horizontal)).sqrt()).toVar()
    for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9]) {
      const at = cameraPosition.add(view.mul(reach.mul(fraction)))
      const depth = level.sub(at.y).max(0)
      const uv = at.xz.add(slope.mul(depth)).toVar()
      const phase = uv.dot(vec2(0.31, 0.21)).add(time.mul(0.13))
      const ripple = sin(uv.dot(vec2(-0.16, 0.39)).sub(time.mul(0.17)))
      const broad = sin(phase.add(ripple)).mul(0.5).add(0.5)
      const fine = sin(phase.mul(2.7).sub(ripple)).mul(0.22).add(0.78)
      result.addAssign(broad.mul(broad).mul(fine).mul(exp(depth.mul(-0.045))).mul(0.2))
    }
    const path = float(1).sub(exp(reach.mul(-0.09)))
    result.mulAssign(path.mul(direct).mul(strength).mul(view.dot(sun).mul(0.25).add(0.65)))
  })
  return result
}
