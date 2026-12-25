import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { REST_HEIGHT } from '../../src/vehicles/Vehicle'
import { buggyEntry } from '../../src/vehicles/buggygen/entry'
import { BUGGY_ENTRY_SECONDS, BuggyClimb } from '../../src/vehicles/rey/buggyClimb'
import { BUGGY_EXIT_SECONDS, BuggyExit } from '../../src/vehicles/rey/buggyExit'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'

for (const [label, Pose, seconds] of [
  ['getting in', BuggyClimb, BUGGY_ENTRY_SECONDS],
  ['getting out', BuggyExit, BUGGY_EXIT_SECONDS],
] as const) {
  it('keeps the joints continuous ' + label + ' even as a heel passes its hip', () => {
    const rig = new ReyRig()
    const car = new T.Group()
    car.position.set(2, .4, -5)
    car.rotation.set(.05, .81, -.04)
    car.add(rig.object)
    const entry = buggyEntry(new T.Group())
    const last = rig.skeleton.bones.map(() => new T.Vector3())
    const local = new T.Matrix4(), point = new T.Vector3()
    let worst = 0, at = ''
    try {
      const floor = -REST_HEIGHT.buggy
      const pose = new Pose(rig, entry, [floor, floor])
      for (let i = 0; i <= Math.ceil(seconds * 60); i++) {
        pose.pose(Math.min(1, i / (60 * seconds)), i ? 1 / 60 : 0)
        rig.object.updateWorldMatrix(true, true)
        local.copy(rig.object.matrixWorld).invert()
        rig.skeleton.bones.forEach((bone, j) => {
          point.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(local)
          const distance = i ? last[j].distanceTo(point) : 0
          if (distance > worst) at = bone.name + ' at frame ' + i
          worst = Math.max(worst, distance)
          last[j].copy(point)
        })
      }
      // A visible pop in any limb counts, regardless of the speed of the car.
      expect(worst, at).toBeLessThanOrEqual(.10)
    } finally { rig.dispose() }
  })
}
