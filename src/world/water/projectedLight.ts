import type { Node } from 'three/webgpu'
import { abs, add, mul, sin, smoothstep, sub } from 'three/tsl'

type Scalar = Node<'float'>

/** Adjacent reaches combine by maximum wet depth. Inactive slots have zero radius. */
export function wetShare(radiusSq: Scalar, distanceSq: Scalar) {
  return smoothstep(0, add(mul(radiusSq, 0.36), 0.001), sub(radiusSq, distanceSq))
}

/** A single warped crossing of wave fronts. Closely aligned rays form bright knots at
 * intersections. The f16 path in underwater.ts keeps the phase in full precision too. */
export function focusedLight(x: Scalar, z: Scalar, t: Scalar) {
  const a = sin(add(mul(x, 1.93), t))
  const b = sin(sub(add(mul(z, 1.65), mul(x, 0.32)), mul(t, 0.87)))
  return sub(1, smoothstep(0, 0.34, abs(mul(a, b))))
}
