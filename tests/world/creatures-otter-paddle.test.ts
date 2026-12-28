import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { riverOtter } from '../../src/world/creatures/worldFauna/freshwater'
import { evaluateRiverOtterPose, newAquaticPose } from '../../src/world/creatures/worldFauna/lakeHabitat'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'

it('keeps the stroke continuous as an otter rolls over to float on a long running room clock', () => {
  const water = () => 0, bed = () => -4
  const home = { x: 0, z: 0, radius: 7 }
  // Multiplying the room time by the current pace can skip thousands of
  // strokes in a single frame when the animal rolls over to float.
  const root = new THREE.Group(), batch = new FaunaBatch(), palette = materials(false)
  const drive = riverOtter({ batch, mobile: false, random: randomStream(4242), palette }, root)
  const joints: THREE.Object3D[] = []
  root.traverse(bone => joints.push(bone))
  const previous = joints.map(bone => bone.quaternion.clone())
  const start = Math.floor(1798154000 / 132) * 132 + 24
  let largest = 0
  for (let tick = 0; tick <= 14 * 60; tick++) {
    const time = start + tick / 60
    const pose = evaluateRiverOtterPose(home, undefined, bed, water, time, 0, 1, undefined, newAquaticPose())
    drive(time, { ...pose, curiosity: 0, turn: 0 })
    joints.forEach((bone, i) => {
      if (tick) largest = Math.max(largest, previous[i].angleTo(bone.quaternion))
      previous[i].copy(bone.quaternion)
    })
  }
  batch.dispose()
  palette.dispose()
  expect(largest).toBeLessThan(THREE.MathUtils.degToRad(5))
})
