/** The Waft (#1098): a gardener of the Mire brushing the cap it looks after, by its own light. */
import * as THREE from 'three/webgpu'
import { solidGeometry } from '../../../world/terrain/BenthicReef'
import { buildGrottoShroom } from '../../../world/terrain/grottoShapes'
import { createWaftStudy } from '../../../world/creatures/waft'
import type { VignetteSet } from './set'

const ground = (x: number, z: number) => .05 * Math.sin(x * 1.3 + 2) * Math.cos(z * 1.1) + .03 * Math.sin(x * 3.1 + z * 2.3)
  + 14 * THREE.MathUtils.smoothstep(-z, 14, 90) * (.55 + .45 * Math.sin(x * .07 + 1))

/** Style, variant, size, and where: round the edges, so the one being tended stands clear. */
const grove: readonly (readonly [number, number, number, number, number])[] = [
  [0, 2, .72, -2.9, -2.2], [1, 0, .5, -1.75, -.6], [2, 1, .8, 2.9, -2.9], [0, 0, .46, 2.05, -.3], [1, 2, 1.05, -4.8, -5.2],
  [2, 0, .3, -1.15, 1.15], [0, 1, 1.2, 5.4, -6.2], [1, 1, .27, 1.5, 1.25], [2, 2, 1.3, .6, -7.6], [0, 2, .34, -2.6, .7],
]

export default {
  planet: 'swamp',
  sun: { bearing: 28, height: -4 },
  eye: [1.15, 1.95, 4.5], look: [.02, 1.62, .05], fov: 40,
  ground, fine: 9, exposure: 1.1, shadow: 8, at: 12.6,
  furnish({ mobile, night, add }) {
    const waft = createWaftStudy(1098, mobile ? 'phone' : 'near')
    add(waft.root, waft.dispose)
    const material = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: .66 })
    const group = new THREE.Group()
    const flesh = [0x8d6d55, 0xc99461, 0xd8b98a, 0xa05546].map(c => new THREE.Color(c)), tint = new THREE.Color()
    for (const [i, [style, variant, size, x, z]] of grove.entries()) {
      const shape = buildGrottoShroom(style, variant, 1098 + i, 2)
      for (let v = 0; v < shape.position.length / 3; v++) {
        const zone = shape.bio[v * 4], shade = shape.color[v * 3]
        tint.copy(flesh[zone < 1 ? 0 : zone < 2.5 ? 1 : zone < 3.5 ? 2 : 3]).multiplyScalar(shade).toArray(shape.color, v * 3)
      }
      const mesh = new THREE.Mesh(solidGeometry(shape), material)
      mesh.scale.setScalar(size)
      mesh.position.set(x, ground(x, z) - .03, z)
      mesh.rotation.y = i * 2.1
      mesh.castShadow = mesh.receiveShadow = true
      group.add(mesh)
    }
    add(group, () => { material.dispose(); for (const mesh of group.children) (mesh as THREE.Mesh).geometry.dispose() })
    return seconds => waft.update(seconds, undefined, Math.max(.6, night))
  },
} satisfies VignetteSet
