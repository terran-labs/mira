/** Alpine at dusk (#1156): pines, aspens, grass and granite all lit by the same sinking sun. */
import * as THREE from 'three/webgpu'
import '../../../world/terrain/conifers/rawGeometry'
import { coniferAtlas } from '../../../world/terrain/conifers/coniferAtlas'
import { coniferMaterial } from '../../../world/terrain/conifers/coniferMaterial'
import { coniferGeometry, coniferSpec, growConifer, type ConiferForm } from '../../../world/terrain/conifers/coniferTree'
import { riparianTree } from '../../../world/terrain/conifers/riparianTree'
import { parkVehicle } from './parked'
import type { VignetteSet } from './set'

const { smoothstep } = THREE.MathUtils
const ground = (x: number, z: number) => .5 * Math.sin(x * .07 + 1) * Math.cos(z * .06) + .07 * Math.sin(x * .5) * Math.sin(z * .43)
  + 9 * smoothstep(-z, 24, 120) * (.5 + .5 * Math.sin(x * .03 + 1.2))
  + smoothstep(-z, 170, 620) * (190 + 78 * Math.sin(x * .0095 + 2.1) + 38 * Math.sin(x * .027 + .4) + 15 * Math.sin(x * .071 + z * .03))

const STEM = { radius: .52, tip: .37, height: 4.2, lean: .08 }
const trees: readonly (readonly [ConiferForm | 'aspen', number, number, number, number])[] = [
  ['fir', 1, -8.6, -9, 1], ['aspen', 2, 7.6, -8.5, .8], ['sierraPine', 3, 12.8, -15, 1.1], ['fir', 4, -14.5, -16, 1.15], ['aspen', 5, -11.6, -6.6, .66],
  ['young', 6, 4.9, -14, 1], ['fir', 7, 17.4, -24, 1.1], ['fir', 8, -21, -27, 1.2], ['aspen', 9, 11, -11, .7], ['sierraPine', 10, -26, -21, 1.1],
  ['fir', 11, 24, -34, 1.2], ['fir', 12, -8, -44, 1.1], ['sierraPine', 13, 33, -29, 1.2], ['fir', 14, -36, -46, 1.2], ['fir', 15, 13, -52, 1.1],
]

export default {
  planet: 'alpine',
  sun: { bearing: 312, height: 4.5 },
  eye: [-4.9, 1.75, 9.6], look: [.5, 2.75, -4], fov: 46,
  ground, fine: 24, exposure: 1.35, shadow: 30, at: .1,
  async furnish(stage) {
    const atlas = coniferAtlas(), needles = coniferMaterial(atlas)
    for (const [form, seed, x, z, size] of trees) {
      const geometry = form === 'aspen' ? riparianTree('aspen', seed, 6 / 1.15)
        : coniferGeometry(growConifer(coniferSpec(form, STEM, 6 / 1.15), seed), z > -20 && !stage.mobile ? 'hero' : 'mid')
      const mesh = new THREE.Mesh(geometry, needles)
      mesh.position.set(x, ground(x, z) - .4 * size, z)
      mesh.rotation.y = seed * 1.7
      mesh.scale.setScalar(size)
      mesh.castShadow = mesh.receiveShadow = true
      stage.add(mesh, () => geometry.dispose())
    }
    stage.free(() => { needles.dispose(); atlas.dispose() })
    const buggy = await parkVehicle(stage, 'buggy', .5, .4, -2.45, true)
    return (_seconds, dt) => buggy(dt)
  },
} satisfies VignetteSet
