import { color, mix, smoothstep, vec3 } from 'three/tsl'
import type { GroundNode } from './material'

/** Course weights come from the four metres of earth under each wheel.
 * Keep the existing pack's normal and grain. Neither follows a contour. */
export function mireEarth(base: GroundNode, course: GroundNode, sunward: GroundNode, mid: GroundNode, fine: GroundNode) {
  const soil = vec3(base).toVar()
  const grain = soil.dot(vec3(.25, .6, .15)).mul(2.2).clamp(0, .48).add(.78)
  const scatter = mid.mul(.55).add(fine.mul(.4)).toVar()
  const packed = course.y.toVar()
  // Two shallow dark wheel paths, softened by the interpolated edge of the line.
  const rut = smoothstep(.07, .27, packed.sub(.68).add(fine.mul(.05)).abs()).oneMinus()
  const flecks = smoothstep(.24, .43, fine).mul(.32)
  const bank = mix(color(0x9b522f), color(0xcc8852), scatter.add(.34).clamp())
  const line = color(0x854628).mul(rut.mul(-.26).add(1))
  // Sky light on the far wall is blue green. Warm the shaded soil
  // without lifting the light level of the grass outside the cut.
  const clay = mix(vec3(1.85, .79, .68), vec3(1), smoothstep(.04, .63, sunward))
  const earth = mix(bank, line, packed).mul(grain.add(flecks)).mul(clay)
  const cover = course.x.add(packed).add(course.z.mul(.46)).add(course.w)
  const edge = smoothstep(.07, .88, cover.add(scatter.mul(.41)))
  return mix(soil, earth, edge)
}
