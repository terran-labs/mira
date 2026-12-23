import type { Node } from 'three/webgpu'
import { If, abs, float, inverseSqrt, max, mix, smoothstep, time, vec2, vec3 } from 'three/tsl'

type Scalar = Node<'float'>

/** Foam and coverage from the two existing noise octaves. Both renderers
 * use the same shoreline. Only the refraction path fills a settled mouth. */
export function riverFlow(
  noise: (v: Node<'vec3'>) => Scalar, uv: Node<'vec2'>,
  depth: Scalar, edge: Scalar, steep: Scalar, speed: Scalar, churn: Scalar,
  ripple: Scalar, settle: Scalar, fillMouth: Scalar,
): Node<'vec2'> {
  const fringe = float(0).toVar(), foam = float(0).toVar()
  If(settle.lessThan(0.998).and(depth.greaterThan(0)), () => {
    const rapid = smoothstep(0.12, 0.85, steep).toVar()
    const froude = speed.mul(inverseSqrt(depth.max(0.05).mul(9.81)))
    const breaking = max(max(churn, rapid), smoothstep(2, 4, froude).mul(0.3)).toVar()
    const rock = ripple.clamp(-1, 1)
    fringe.assign(rock.mul(0.32))
    If(breaking.greaterThan(0.002), () => {
      // Surface metres at two speeds. Multiplying clock time by a spatially
      // varying velocity would stretch these filaments without limit.
      const eddy = noise(vec3(uv.x.mul(1.2), uv.y.sub(time.mul(4.1)).mul(0.38), time.mul(0.36))).toVar()
      const across = uv.x.add(eddy.mul(0.14)).add(rock.mul(0.08))
      const threads = noise(vec3(across.mul(7.5), uv.y.sub(time.mul(6.8)).mul(1.18), time.mul(0.6).add(9))).toVar()
      const body = smoothstep(-0.65, 0.74, eddy.add(threads.mul(0.62)))
      const fleck = float(1).sub(smoothstep(0.03, 0.48, abs(threads)))
      const lace = body.mul(0.51).add(fleck.mul(0.29)).add(rapid.mul(0.21))
      const contact = float(1).sub(smoothstep(0.18, 0.82, depth))
      fringe.addAssign(eddy.mul(0.45).add(threads.mul(0.15)))
      foam.assign(lace.add(contact.mul(0.14)).min(1).mul(breaking).mul(float(1).sub(settle)))
    })
  })
  // A grazing sight ray through a millimetre of water can be metres long.
  // Use vertical bed clearance and lateral support independent of view angle.
  const wet = smoothstep(0.04, 0.85, depth.mul(fringe.mul(0.4).add(1)))
  // End visible water before the buried skirt, even on coarse distant
  // ground. Narrow reaches retain a full core rather than disappearing.
  const halfWidth = edge.add(abs(uv.x)).max(0.01)
  const span = edge.sub(1.25).div(halfWidth.sub(1.25).max(0.4))
  const margin = smoothstep(0, 0.68, span.mul(fringe.mul(0.42).add(1).max(0.6)))
  return vec2(foam, mix(wet, float(1), settle).mul(mix(margin, float(1), settle.mul(fillMouth))))
}

export function aerationLight(foam: Scalar, current: Scalar, daylight: Scalar): Node<'vec3'> {
  return mix(vec3(0.004, 0.075, 0.084), vec3(0.36, 0.49, 0.55), foam).mul(current).mul(daylight)
}
