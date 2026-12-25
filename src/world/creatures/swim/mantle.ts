import type { Node } from 'three/webgpu'
import { cos, float, sin, smoothstep } from 'three/tsl'

type Scalar = Node<'float'>

// Distort the same pair of waves on both skins. Scaling the coordinates
// stretches slate into streaks on a narwhal or shortens rust into dapples.
export function blotches(u: Scalar, v: Scalar, density: Scalar, pixel: Scalar) {
  const a = u.mul(13).add(v.mul(8)).add(sin(u.mul(5).add(v.mul(11))).mul(1.32)).toVar()
  const b = v.mul(31).add(sin(u.mul(8).sub(v.mul(7))).mul(1.24)).toVar()
  const field = sin(a).mul(cos(b)).add(sin(a.mul(1.92).add(b.mul(.73))).mul(.33))
    .add(cos(b.mul(1.61).sub(a.mul(.71))).mul(.25))
  const blur = pixel.mul(6).add(.13).toVar()
  return smoothstep(float(.7).sub(blur),blur.add(.7),field.add(density.mul(1.22)))
}
