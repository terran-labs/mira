import { color, mix, smoothstep, vec3 } from 'three/tsl'
import type { GroundNode } from './material'

/** Course weights come from the four metres of earth under each wheel.
 * Keep the existing pack's normal and grain. Neither follows a contour. */
export function mireEarth(base: GroundNode, course: GroundNode, p: GroundNode, mid: GroundNode, fine: GroundNode) {
  const soil = vec3(base).toVar()
  const grain = soil.dot(vec3(.25, .6, .15)).mul(2.2).clamp(0, .48).add(.78)
  const scatter = mid.mul(.44).add(fine.mul(.28)).toVar()
  const packed = course.y.toVar()
  // Two shallow dark wheel paths, softened by the interpolated edge of the line.
  const rut = smoothstep(.07, .27, packed.sub(.68).add(fine.mul(.05)).abs()).oneMinus()
  const flecks = smoothstep(.25, .45, scatter).mul(.20)
  const bank = mix(color(0x92532c), color(0xc58c58), scatter.add(.34).clamp())
  const line = color(0x734127).mul(rut.mul(-.26).add(1))
  const earth = mix(bank, line, packed).mul(grain.add(flecks))
  const cover = course.x.add(packed).add(course.z.mul(.46)).add(course.w)
  const edge = smoothstep(.16, .75, cover.add(scatter.mul(.25)))
  return mix(soil, earth, edge)
}
