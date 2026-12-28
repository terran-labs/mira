import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { WEATHERED_TINT } from '../../src/world/terrain/alpineCliffs/meadow'
import { ShoreBoulders } from '../../src/world/terrain/ShoreBoulders'
import { buildStages } from '../lib/shaderScope'

/** A stone with everything the granite reads. */
function stone(material: THREE.Material): THREE.Mesh {
  const geometry = new THREE.IcosahedronGeometry(1, 0), count = geometry.getAttribute('position').count
  for (const [name, size] of [['aStoneAo', 1], ['aStoneJoint', 4], ['aStoneSite', 4], ['lodFade', 1]] as const) {
    geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * size), size))
  }
  return new THREE.Mesh(geometry, material)
}

it('draws weathered scree and every other granite stone with one shader, whole and at its thinning edge (#1477)', () => {
  const plain = new ShoreBoulders(new THREE.Group(), true), scree = new ShoreBoulders(new THREE.Group(), true, { amount: () => .65, tint: WEATHERED_TINT })
  type Looks = { material: THREE.Material; edgeMaterial(): THREE.Material }
  for (const look of [(b: Looks) => b.material, (b: Looks) => b.edgeMaterial()]) {
    const [a, b] = [plain, scree].map(boulders => buildStages(stone(look(boulders as unknown as Looks)), THREE.WGSLNodeBuilder))
    expect(a.fragment.length, 'a whole shader').toBeGreaterThan(10000)
    expect(a.vertex === b.vertex, 'vertex stage').toBe(true)
    expect(a.fragment === b.fragment, 'fragment stage').toBe(true)
  }
})
