import { Vector3 } from 'three/webgpu'
import { nearestImage } from '../../../shared/wrap'
import { reyVehicleAimAssist } from '../../../shared/params'
import type { Aim } from '../aim'
import { towHitchWorld } from '../nose'
import type { BungeeHooks, BungeeVehicle } from './Bungee'
import { bungeeLength, bungeeVehicles } from './params'

const cone = Math.cos(16 * Math.PI / 180)

export function hitchNear(target: BungeeVehicle, origin: Vector3, size: number, out: Vector3) {
  towHitchWorld(target, out)
  if (size > 0) {
    out.x = nearestImage(out.x, origin.x, size)
    out.z = nearestImage(out.z, origin.z, size)
  }
  return out
}

/** Select by alignment first, with a small preference for nearby receivers
 * and the current lock. A blocked target never wins, even across a tile seam. */
export class VehicleAim {
  private readonly point = new Vector3()
  private readonly ray = new Vector3()
  readonly hitch = new Vector3()
  target?: BungeeVehicle

  pick(hooks: BungeeHooks, me: BungeeVehicle, aim: Aim,
    visible: (direction: Vector3, distance: number, handle: number) => boolean) {
    const last = this.target
    this.target = undefined
    if (me.kind !== 'rey' || me.zorbed || hooks.control || !hooks.vehicleIds ||
        !reyVehicleAimAssist.value || !bungeeVehicles.value) return
    const size = hooks.wrapSize(), range = bungeeLength.value
    let best = -Infinity
    for (const id of hooks.vehicleIds()) {
      if (id === hooks.self()) continue
      const v = hooks.vehicleOf(id)
      if (!v || v === me || v.kind === 'rey' || !v.body.isValid()) continue
      hitchNear(v, aim.o, size, this.point)
      const distance = this.ray.subVectors(this.point, aim.o).length()
      if (!(distance > .1 && distance <= range)) continue
      const alignment = this.ray.divideScalar(distance).dot(aim.d)
      if (alignment < cone && aim.handle !== v.body.handle) continue
      const score = alignment - .02 * distance / range + (v === last ? .004 : 0)
      if (score <= best || !visible(this.ray, distance, v.body.handle)) continue
      best = score
      this.target = v
      this.hitch.copy(this.point)
    }
    if (this.target) {
      aim.point = this.hitch
      aim.handle = this.target.body.handle
      aim.d.subVectors(this.hitch, aim.o).normalize()
    }
    return this.target
  }
}
