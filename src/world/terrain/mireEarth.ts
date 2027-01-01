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
  // A single row of exit samples peaks at three quarters after filtering.
  // Two tyre paths disappear into grass towards the end of the cut.
  const prints = smoothstep(.045, .21, course.z.sub(.47).abs()).oneMinus()
  const cover = course.x.add(prints.mul(.78)).toVar()

  // Run water down the face. Across a north-facing bank a streak stays
  // near the same x, and along the return it stays near the same z.
  const ground = vec2(point.x, point.z)
  // Two oblique scales of erosion, about 2.5 m and 70 cm. Bend them
  // with the meadow grain so the lip wanders by up to half a cell.
  const waves = sin(vec2(ground.dot(vec2(2.1, 1.38)), ground.dot(vec2(-4.6, 7.72)))
    .add(vec2(mid, fine).mul(4)).add(fine.mul(1.7))).toVar()
  const erosion = waves.dot(vec2(.14, .063)).add(fine.mul(.17)).add(mid.mul(.1)).clamp(-.4, .4).toVar()
  const packed = course.y.add(prints.mul(.8)).add(erosion.mul(.42)).toVar()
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
  const torn = cover.add(erosion.mul(cover.mul(4).mul(cover.oneMinus()).clamp())).toVar()
  const exposed = smoothstep(.012, .16, normal.y.oneMinus()).mul(mid.mul(.35).add(.85)).clamp()
  const root = smoothstep(.46, .54, torn)
    .mul(smoothstep(.53, exposed.mul(.14).add(.55), torn).oneMinus()).mul(exposed)
  return mix(soil, earth.mul(root.mul(-.51).add(1)), smoothstep(.44, .52, torn))
}
