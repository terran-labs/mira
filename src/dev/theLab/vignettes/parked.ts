/** One of the game's own vehicles, at rest on a set's ground. */
import type { VehicleKind } from '../../../vehicles'
import { gameVehicles } from '../../vehicleLab/exhibits/gameVehicles'
import type { LabState } from '../../vehicleLab/types'
import type { VignetteStage } from './set'

export async function parkVehicle(stage: VignetteStage, kind: VehicleKind, x: number, z: number, heading: number, headlights: boolean) {
  const vehicle = gameVehicles.find(entry => entry.id === `game-${kind}`)!
  const [design] = await vehicle.designs()
  const model = await vehicle.build(design, { renderer: stage.renderer, camera: stage.camera, status() {} })
  const state: LabState = {
    time: 0, night: headlights, headlights, braking: false, throttle: 0, steer: 0, pitch: 0, yaw: 0, animate: false,
  }
  model.setLod?.(0)
  model.object.rotation.y = heading
  model.object.position.set(x, stage.ground(x, z) - model.groundY, z)
  stage.add(model.object, () => model.dispose?.())
  return (dt: number) => { model.update?.(dt, state) }
}
