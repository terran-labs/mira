import { beforeAll, expect, it } from 'vitest'
import { PerspectiveCamera, Quaternion, Vector3 } from 'three/webgpu'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import { flashSwitches } from '../../src/core/flashSwitches'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

// A low brow passes between the driver and the lens. The boom must find
// the same way round it, including while it eases back into open space.
function drive() {
  const { world, game, terrain } = harness(0, false)
  const camera = new PerspectiveCamera(80, 16 / 9, 0.5, 2000)
  Object.assign(game, { camera })
  terrain.isInsideEnclosureAt = (_x, _y, z) => z > -4
  terrain.viewHeightAt = (_x, z) => z > -4 ? 16 : 0
  terrain.liquidHeightAt = () => -Infinity
  const rock = (shape: RAPIER.ColliderDesc) =>
    world.createCollider(shape.setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  rock(RAPIER.ColliderDesc.cuboid(20, 1, 50).setTranslation(0, -1, 0))
  rock(RAPIER.ColliderDesc.cuboid(20, 1, 20).setTranslation(0, 5, 16))
  rock(RAPIER.ColliderDesc.cuboid(1, 3, 2).setTranslation(2.6, 2, -2))
  const at = new Vector3(0, 1, 6), rotation = new Quaternion()
  const v = createVehicle(game, terrain, 'cyber', at, 0, 3)
  const chase = new ChaseCamera(game, terrain)
  const frames: number[][] = []
  try {
    chase.setVehicle(v)
    for (let i = 0; i < 240; i++) {
      at.set(0, v.restHeight(), 6 - i / 10)
      v.object.position.copy(at)
      v.snapPose(at, rotation)
      v.body.setLinvel({ x: 0, y: 0, z: -6 }, true)
      world.step()
      chase.update(1 / 60)
      frames.push([...camera.position.toArray(), ...camera.quaternion.toArray(), camera.near, camera.fov])
    }
    return frames
  } finally {
    chase.dispose()
    v.dispose()
    world.free()
  }
}

it('keeps every camera pose when skipping losing angles at a cave mouth', () => {
  const saved = flashSwitches.cameraCaves0
  try {
    flashSwitches.cameraCaves0 = true
    const full = drive()
    flashSwitches.cameraCaves0 = false
    expect(drive()).toEqual(full)
  } finally {
    flashSwitches.cameraCaves0 = saved
  }
})
