import { FIXED_DT, type RAPIER } from '../../core/physics'
import type { Vehicle } from '../../vehicles/Vehicle'

export function stepSpaceBaseVehicle(world: RAPIER.World, vehicle: Vehicle): void {
  vehicle.fixedUpdate(FIXED_DT)
  world.step()
  // Match the game's fixed-step lifecycle so the render pose follows the stepped body.
  vehicle.postPhysics(FIXED_DT)
}
