import * as THREE from 'three/webgpu'
import type { CoveredWarm, Game } from '../core/Game'
import { Jet } from './Jet'
import { Hovercraft } from './Hovercraft'
import { MiraBuggy } from './MiraBuggy'
import { Cyber } from './cyber/Cyber'
import { Omega } from './omega/Omega'
import { Rey } from './rey/Rey'
import { drawCoveredShowroom } from './skins/showroom'
import type { Vehicle } from './Vehicle'

const _eye = new THREE.Vector3()
const _forward = new THREE.Vector3()

/** Draw the actual cached local model at full size in the covered camera's view. */
export function drawPlayerVehicleWarm(game: Game, player: Vehicle, vehicle: Vehicle, warm: Pick<CoveredWarm, 'draw'>): void {
  const parked = vehicle !== player
  const draw = () => warm.draw(vehicle.kind, vehicle.object)
  const bodyDraw = () => {
    if (vehicle instanceof Jet) vehicle.drawCoveredLandingGear(parked, draw)
    else if (vehicle instanceof Hovercraft) {
      vehicle.drawCoveredSub(() => drawCoveredShowroom(vehicle.object, game.scene, game.camera, draw))
    }
    else if (vehicle instanceof MiraBuggy) vehicle.drawCoveredMotorSparks(() => vehicle.drawCoveredWings(parked, () => vehicle.drawCoveredParts(draw)))
    else if (vehicle instanceof Cyber) vehicle.drawCoveredParts(() => drawCoveredShowroom(vehicle.object, game.scene, game.camera, draw))
    else if (vehicle instanceof Omega) vehicle.drawCoveredRunningGear(() => drawCoveredShowroom(vehicle.object, game.scene, game.camera, draw))
    else if (vehicle instanceof Rey) vehicle.drawCoveredParts(() => drawCoveredShowroom(vehicle.object, game.scene, game.camera, draw))
    else draw()
  }
  if (!parked) {
    // Keep the live interpolation, physics and pose. Only the model's hidden
    // renderable mechanisms are temporarily exposed by the body draw.
    bodyDraw()
    return
  }

  const root = vehicle.object
  // A parked car can still be visible beside the player after a dismount.
  const parent = root.parent
  // Multiple parked vehicles can be attached around the same covered draw.
  const savedPos = root.position.clone(), savedQuat = root.quaternion.clone()
  const visible = root.visible
  game.camera.getWorldPosition(_eye)
  game.camera.getWorldDirection(_forward)

  try {
    // Only the drawable is attached. Its Rapier body and systems stay parked.
    game.scene.add(root)
    vehicle.update(0, 1)
    const dist = game.camera.near * 2
    root.position.copy(_eye).addScaledVector(_forward, dist > 22 ? dist : 22)
    root.quaternion.copy(player.object.quaternion)
    root.visible = true
    bodyDraw()
  } finally {
    if (parent) parent.add(root)
    else root.removeFromParent()
    root.position.copy(savedPos)
    root.quaternion.copy(savedQuat)
    root.visible = visible
    root.updateMatrixWorld(true)
  }
}
