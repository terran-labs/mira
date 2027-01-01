import { color, float, mix, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import type { GroundNode } from './material'

/** The lane follows the bank survey. The grass cut uses that same edge
 * at every distance, including where the course runs across a tile seam. */
export function mireEarth(
  base: GroundNode, course: GroundNode, sunward: GroundNode,
  mid: GroundNode, fine: GroundNode, point: GroundNode, normal: GroundNode,
) {
  const soil = vec3(base).toVar()
  const grain = fine.mul(.08).add(1)
  // The exit centre falls from one to zero across a single grid cell.
  // Two tyre paths disappear into grass towards the end of the cut.
  const prints = smoothstep(.045, .2, course.z.sub(.67).abs()).oneMinus()
  const cover = course.x.add(course.y).add(prints.mul(.58)).add(course.w).toVar()
  const packed = course.y.add(prints.mul(.8)).add(fine.mul(.036)).toVar()

  // Run water down the face. Across a north-facing bank a streak stays
  // near the same x, and along the return it stays near the same z.
  const ground = vec2(point.x, point.z)
  const wash = sin(ground.mul(1.8).add(float(mid).mul(1.4)).add(float(fine).mul(.8)))
    .add(sin(ground.mul(4.7).sub(float(mid))).mul(.38))
  const down = vec2(normal.z, normal.x)
  const slope = down.mul(down)
  const trickle = smoothstep(.08, .42, wash.dot(slope)).mul(.17)
  const damp = smoothstep(.22, .54, mid.add(fine.mul(.22))).mul(course.w).mul(.22)
  const bank = mix(color(0xb47345), color(0xc98a56), normal.y.oneMinus().mul(4).clamp())
    .mul(grain.sub(trickle).sub(damp))

  // The shoulders of the packed band carry two long ruts. Do not use
  // the grass albedo here. It contains broad clumps of different colours.
  const rut = smoothstep(.03, .16, packed.sub(.78).abs()).oneMinus()
  const track = color(0x88492b).mul(grain.sub(rut.mul(.22)))
  const clay = mix(vec3(1.85, .79, .68), vec3(1), smoothstep(.04, .63, sunward))
  const earth = mix(bank, track, smoothstep(.12, .84, packed)).mul(clay)

  // About 30 cm of dark roots just inside the ragged grass lip.
  const torn = cover.add(fine.mul(.065)).add(mid.mul(.055)).toVar()
  const exposed = smoothstep(.012, .16, normal.y.oneMinus()).mul(mid.mul(.35).add(.85)).clamp()
  const root = smoothstep(.46, .54, torn)
    .mul(smoothstep(.53, exposed.mul(.14).add(.55), torn).oneMinus()).mul(exposed)
  return mix(soil, earth.mul(root.mul(-.51).add(1)), smoothstep(.44, .52, torn))
}
