import type { Node } from 'three/webgpu'
import { clamp, dot, max } from 'three/tsl'

/**
 * Distance vector from the closest point on a luminous strip. The bar is the
 * vector from its centre to one end, in the same space as delta. A zero vector
 * leaves a conventional point lamp unchanged. This works for either ray sign.
 */
export function fromLightBar(delta: Node<'vec3'>, bar: Node<'vec3'>) {
  const t = clamp(dot(delta, bar).div(max(dot(bar, bar), 1e-8)), -1, 1)
  return delta.sub(bar.mul(t))
}
