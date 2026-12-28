/** Voice (#977): two drivers parked nose to nose on a Tropic beach, with the talk between them drawn in light. */
import * as THREE from 'three/webgpu'
import { parkVehicle } from './parked'
import type { VignetteSet } from './set'

const { smoothstep } = THREE.MathUtils
const ground = (x: number, z: number) => .06 * Math.sin(x * .6 + 1) * Math.cos(z * .5) + .02 * Math.sin(x * 2.3 + z)
  - 5 * smoothstep(-z + 1.4 * Math.sin(x * .21), 5, 30) + smoothstep(-z, 330, 800) * (58 + 40 * Math.sin(x * .007 + 2) + 15 * Math.sin(x * .021))

/** Arcs in the air in front of a cab. They stand for the sound and are not something the game draws. */
function voice(colour: number, from: THREE.Vector3, to: THREE.Vector3) {
  const group = new THREE.Group(), toward = to.clone().sub(from).normalize()
  for (let i = 0; i < 4; i++) {
    const radius = .36 + i * .33
    const arc = new THREE.Mesh(new THREE.TorusGeometry(radius, .021 - i * .0025, 8, 48, 1.5), new THREE.MeshBasicNodeMaterial({
      color: colour, transparent: true, opacity: .95 - i * .2, depthWrite: false, blending: THREE.AdditiveBlending, fog: false,
    }))
    arc.rotation.z = -.75
    group.add(arc)
  }
  group.position.copy(from)
  group.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), toward)
  return group
}

export default {
  planet: 'archipelago',
  sun: { bearing: 130, height: 26 },
  eye: [-.35, 1.9, 10.6], look: [.05, 1.15, 0], fov: 39,
  ground, exposure: .92, fine: 16, sea: -1.1, shadow: 12, at: .1,
  async furnish(stage) {
    const left = await parkVehicle(stage, 'buggy', -3.5, .2, -Math.PI / 2 - .3, false)
    const right = await parkVehicle(stage, 'hovercraft', 3.9, -.3, Math.PI / 2 + .3, false)
    const a = new THREE.Vector3(-1.75, 1.95, .7), b = new THREE.Vector3(1.75, 2.1, .7)
    for (const arcs of [voice(0xffb257, a, b), voice(0x62dcff, b, a)]) {
      stage.add(arcs, () => { for (const arc of arcs.children as THREE.Mesh[]) { arc.geometry.dispose(); (arc.material as THREE.Material).dispose() } })
    }
    return (_seconds, dt) => { left(dt); right(dt) }
  },
} satisfies VignetteSet
