/** The Waft (#1098): a gardener of the Mire brushing the cap it looks after, by its own light. */
import * as THREE from 'three/webgpu'
import { createWaftStudy } from '../../../world/creatures/waft'
import { plantGrove, type Shroom } from './grove'
import type { VignetteSet } from './set'

const ground = (x: number, z: number) => .05 * Math.sin(x * 1.3 + 2) * Math.cos(z * 1.1) + .03 * Math.sin(x * 3.1 + z * 2.3)
  + 14 * THREE.MathUtils.smoothstep(-z, 14, 90) * (.55 + .45 * Math.sin(x * .07 + 1))

/** Round the edges, so the one being tended stands clear. */
const grove: readonly Shroom[] = [
  [0, 2, .72, -2.9, -2.2], [1, 0, .5, -1.75, -.6], [2, 1, .8, 2.9, -2.9], [0, 0, .46, 2.05, -.3], [1, 2, 1.05, -4.8, -5.2],
  [2, 0, .3, -1.15, 1.15], [0, 1, 1.2, 5.4, -6.2], [1, 1, .27, 1.5, 1.25], [2, 2, 1.3, .6, -7.6], [0, 2, .34, -2.6, .7],
]

export default {
  planet: 'swamp',
  sun: { bearing: 140, height: 22 },
  eye: [1.5, 1.75, 6.1], look: [.05, 1.85, .05], fov: 40,
  ground, fine: 9, exposure: 1.15, shadow: 8, at: 12.6,
  furnish(stage) {
    const { mobile, night, add } = stage
    const waft = createWaftStudy(1098, mobile ? 'phone' : 'near')
    add(waft.root, waft.dispose)
    plantGrove(stage, grove)
    return seconds => waft.update(seconds, undefined, Math.max(.6, night))
  },
} satisfies VignetteSet
