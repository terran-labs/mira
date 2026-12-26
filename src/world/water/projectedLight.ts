import type { Node } from 'three/webgpu'
import { abs, add, mul, sin, smoothstep, sub } from 'three/tsl'

type Scalar = Node<'float'>

/** Adjacent reaches combine by maximum wet depth. Inactive slots have zero radius. */
export function wetShare(radiusSq: Scalar, distanceSq: Scalar) {
  return smoothstep(0, add(mul(radiusSq, 0.36), 0.001), sub(radiusSq, distanceSq))
}

/** Two crossing wave trains and a weaker oblique wave. The third breaks up the square
 * intersections. Flow bends the phase locally without multiplying elapsed time by speed. */
export function focusedLight(x: Scalar, z: Scalar, clock: Scalar, flow: Scalar) {
  const t = add(clock, mul(flow, sin(add(mul(clock, 1.3), mul(z, 0.4)))))
  const a = sin(add(mul(x, 3.1), t))
  const b = sin(sub(mul(z, 2.7), mul(t, 0.8)))
  const c = sin(add(add(mul(x, 1.7), mul(z, 2.2)), mul(clock, 0.57)))
  return sub(1, smoothstep(0, 0.38, abs(add(add(a, b), mul(c, 0.74)))))
}
