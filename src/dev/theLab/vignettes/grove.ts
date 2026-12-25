/** A few of the Mire's giant mushrooms, placed by hand: style, variant, size, x and z. */
import * as THREE from 'three/webgpu'
import { solidGeometry } from '../../../world/terrain/BenthicReef'
import { buildGrottoShroom } from '../../../world/terrain/grottoShapes'
import type { VignetteStage } from './set'

export type Shroom = readonly [style: number, variant: number, size: number, x: number, z: number]

export function plantGrove({ ground, add }: VignetteStage, grove: readonly Shroom[]) {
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
}
