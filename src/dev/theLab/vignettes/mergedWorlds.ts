/** Obsidian country (#1093): the black glass that used to be a world of its own, standing in the Fire world. */
import * as THREE from 'three/webgpu'
import { exhibits } from '../structures'
import type { VignetteSet } from './set'

const { smoothstep } = THREE.MathUtils
const ground = (x: number, z: number) => {
  const d = Math.hypot(x, z)
  return .8 * Math.sin(x * .09 + 1) * Math.cos(z * .08) + .2 * Math.sin(x * .47) * Math.sin(z * .41 + 1)
    - 7 * smoothstep(d + 5 * Math.sin(Math.atan2(z, x) * 5), 34, 52)
    + smoothstep(-z, 260, 700) * (150 + 60 * Math.sin(x * .008 + 1) + 28 * Math.sin(x * .027))
}

export default {
  planet: 'volcanic',
  sun: { bearing: 300, height: 9 },
  eye: [-19, 7, 47], look: [1, 13, 0], fov: 44,
  ground, fine: 46, sea: -2.2, shadow: 52,
  async furnish({ renderer, camera, add }) {
    const landmark = exhibits.find(exhibit => exhibit.id === 'landmark')!
    const model = await landmark.build(5, { renderer, camera })
    model.object.traverse(o => { if (o instanceof THREE.Mesh) o.castShadow = o.receiveShadow = true })
    add(model.object, () => model.dispose?.())
    return (_seconds, dt) => model.update?.(dt)
  },
} satisfies VignetteSet
