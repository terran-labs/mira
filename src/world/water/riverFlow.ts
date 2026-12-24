import type { Node } from 'three/webgpu'
import { If, abs, float, inverseSqrt, max, mix, smoothstep, time, vec3 } from 'three/tsl'

type Scalar = Node<'float'>

/** Foam, coverage and the sheet itself (1 up to the ribbon's buried skirt) from the two existing noise
 * octaves. Both renderers use the same shoreline. Only the refraction path fills a settled mouth. */
export function riverFlow(
  noise: (v: Node<'vec3'>) => Scalar, uv: Node<'vec2'>,
  depth: Scalar, edge: Scalar, steep: Scalar, speed: Scalar, churn: Scalar,
  ripple: Scalar, settle: Scalar, fillMouth: Scalar | null,
): Node<'vec3'> {
  const fringe = float(0).toVar(), foam = float(0).toVar()
  If(settle.lessThan(0.998).and(depth.greaterThan(0)), () => {
    const rapid = smoothstep(0.12, 0.85, steep).toVar()
    const froude = speed.mul(inverseSqrt(depth.max(0.05).mul(9.81)))
    const breaking = max(max(churn, rapid.mul(0.16)), smoothstep(2, 4, froude).mul(0.2)).toVar()
    const rock = ripple.clamp(-1, 1)
    fringe.assign(rock.mul(0.32))
    If(breaking.greaterThan(0.002), () => {
      // Surface metres at two speeds. Multiplying clock time by a spatially
      // varying velocity would stretch these filaments without limit.
      const eddy = noise(vec3(uv.x.mul(0.92), uv.y.sub(time.mul(4.1)).mul(0.16), time.mul(0.29))).toVar()
      const across = uv.x.add(eddy.mul(0.19)).add(rock.mul(0.035))
      const threads = noise(vec3(across.mul(5.7), uv.y.sub(time.mul(7.8)).mul(0.32), time.mul(0.42).add(9))).toVar()
      // Broad veils split into long strands. At the foot, air fills the
      // space between the strands as the slope flattens, and the froth takes the
      // ripples' shape: strands would turn the corner with the river.
      const ropes = smoothstep(-0.34, 0.61, eddy.add(threads.mul(0.71)))
      const plunge = rapid.mul(3).oneMinus().max(0)
      const lace = mix(ropes.mul(0.84).add(0.1), eddy.add(rock).mul(0.4).add(breaking).max(0), plunge)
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
  const halfWidth = edge.add(abs(uv.x))
  const span = edge.sub(1.25).div(halfWidth.sub(1.25).max(0.4))
  const margin = smoothstep(0, 0.68, span.mul(fringe.mul(0.42).add(1).max(0.6)))
  const cover = mix(wet, float(1), settle).mul(fillMouth ? mix(margin, float(1), settle.mul(fillMouth)) : margin).toVar()
  If(churn.lessThan(-0.5), () => {
    cover.assign(smoothstep(0, 1.4, edge).mul(smoothstep(0, 0.46, depth)))
  })
  // `edge` falls to 0 where the sheet has gone under the bank. The ground itself cuts the waterline;
  // this only hides the last of the skirt, should coarse distant ground leave it showing.
  return vec3(foam, cover, smoothstep(0.05, 0.4, edge))
}

export function aerationLight(foam: Scalar, current: Scalar, daylight: Scalar): Node<'vec3'> {
  return mix(vec3(0.004, 0.075, 0.084), vec3(0.36, 0.49, 0.55), foam).mul(current).mul(daylight)
}
