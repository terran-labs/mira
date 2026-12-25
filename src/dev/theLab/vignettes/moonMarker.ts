/** The Moon's one marker (#1100): a plain stone with a visitor's sign cut in it, Alpine still in the sky above. */
import * as THREE from 'three/webgpu'
import { sharedArchitecturalSolidMaterial } from '../../../world/terrain/MonumentSystem'
import { buildMoonMarkerShape } from '../../../world/terrain/moonMarkerShape'
import { paletteFor } from '../../../world/terrain/palettes'
import type { VignetteSet } from './set'

const craters: readonly (readonly [number, number, number, number])[] = [
  [-7.5, 3.4, 2.3, .5], [8.4, -7, 5, 1], [-15, -16, 8, 1.6], [3.2, 6.4, .9, .2], [21, -28, 10, 2], [-3.6, 8, .6, .13], [6.4, 4.6, .55, .12], [-32, -44, 16, 3], [-5.4, -5.2, 1.1, .24],
]
const ground = (x: number, z: number) => {
  let y = .12 * Math.sin(x * .19 + .5) * Math.cos(z * .16) + .03 * Math.sin(x * .9 + 1) * Math.sin(z * .8)
  for (const [cx, cz, r, deep] of craters) {
    const d = Math.hypot(x - cx, z - cz) / r
    if (d < 2) y += deep * (d < 1 ? d * d * 1.3 - 1 : .3 * (2 - d) ** 3)
  }
  return y + THREE.MathUtils.smoothstep(-z, 110, 620) * (44 + 30 * Math.sin(x * .0085 + 1) + 14 * Math.sin(x * .023 + 2))
}

export default {
  planet: 'moon',
  sun: { bearing: 236, height: 17 },
  eye: [-7.6, 1.8, 15.2], look: [1.5, 4.9, 0], fov: 42,
  ground, fine: 16, exposure: 1.45, shadow: 16,
  furnish({ scene, sky, add }) {
    const shape = buildMoonMarkerShape(7), geometry = new THREE.BufferGeometry()
    for (const name of ['position', 'normal', 'color', 'surf'] as const) geometry.setAttribute(name, new THREE.BufferAttribute(shape[name], 3))
    geometry.setIndex(new THREE.BufferAttribute(shape.index, 1))
    const shared = sharedArchitecturalSolidMaterial(scene)
    const stone = new THREE.Mesh(geometry, shared.material)
    stone.name = 'moon-stone'
    stone.userData.archSolid = { mode: 0 }
    stone.castShadow = stone.receiveShadow = true
    stone.position.y = ground(0, 0)
    stone.rotation.y = -.16
    add(stone, () => { geometry.dispose(); shared.release() })

    // Alpine, where the Moon's own sky draws it: the marker looks to it.
    const [neighbour] = sky.bodies, to = new THREE.Vector3(.64, .36, -.73).normalize()
    const [r, g, b] = new THREE.Color(paletteFor(2).groundLight).toArray()
    sky.celestialEnabled.value = 1
    neighbour.disk.value.set(to.x, to.y, to.z, Math.sin(.085))
    neighbour.light.value.copy(sky.sunDirection.value)
    neighbour.phase.value = .7
    neighbour.color.value.set(r, g, b, 2)
    sky.syncCelestialMeta(0, 'alpine', .6, { remaining: 1 })
    for (const other of sky.bodies.slice(1)) other.disk.value.w = 0
  },
} satisfies VignetteSet
