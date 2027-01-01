import type { Node } from 'three/webgpu'
import { add, mul, smoothstep, sub } from 'three/tsl'

type Scalar = Node<'float'>

/** Shear strips fines from steep banks. In quiet water, depth and shelter let them settle.
 * The broad and mid fields already used by the bank continue across the waterline. */
export function bedZones(depth: Scalar, slope: Scalar, broad: Scalar, mid: Scalar) {
  const patch = add(mul(broad, 0.45), mul(mid, 0.75))
  const silt = smoothstep(0.35, 2.25, add(depth, mul(patch, 0.8)))
  const scour = add(mul(slope, 2.4), patch)
  const stone = smoothstep(-0.14, 0.54, sub(scour, mul(silt, 0.62)))
  return { silt, stone }
}

/** How far loose bed lies on a slope (1 minus the normal's y): on rock, all of it to about 49 degrees and none past
 * 66. Its stones are placed from above, so on an upright wall, as at the mouth of a cave under a lake, they
 * smeared into long stripes (#1383). There the wall's own rock shows, wet and as dark as its depth. `rock` is how
 * much rock shows: a steep bank without any keeps its bed, or the meadow's green would show under the water. */
export function bedLies(slope: Scalar, rock: Scalar) {
  return sub(1, mul(smoothstep(0.35, 0.6, slope), rock))
}
