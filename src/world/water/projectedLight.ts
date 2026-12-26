import type { Node } from 'three/webgpu'
import { abs, add, mul, sin, smoothstep, sub } from 'three/tsl'

type Scalar = Node<'float'>

/** Adjacent reaches combine by maximum wet depth. Inactive slots have zero radius. */
export function wetShare(radiusSq: Scalar, distanceSq: Scalar) {
  return smoothstep(0, add(mul(radiusSq, 0.36), 0.001), sub(radiusSq, distanceSq))
}

/** Three waves cross at 120 degrees. Keep the phase in full precision even on phones.
 * The f16 fast path in underwater.ts uses the same focus function. */
export function focusedLight(x: Scalar, z: Scalar, t: Scalar) {
  const a = mul(x, -0.95), b = mul(z, 1.65)
  const s = add(add(sin(add(mul(x, 1.9), t)), sin(add(add(a, b), mul(t, 1.13)))),
    sin(sub(sub(a, b), mul(t, 0.87))))
  return sub(1, smoothstep(0, 0.4, abs(s)))
}
