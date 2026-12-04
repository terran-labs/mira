import { Sphere } from 'three/webgpu'
import { params } from '../../../shared/params'
import { gameVehicles } from '../vehicleLab/exhibits/gameVehicles'
import { visibleBounds } from '../vehicleLab/logic'
import type { LabState } from '../vehicleLab/types'
import type { Exhibit } from './types'

const parked: LabState = {
  time: 0,
  night: false,
  headlights: false,
  braking: false,
  throttle: 0,
  steer: 0,
  pitch: 0,
  yaw: 0,
  animate: false,
}

const paintParameters = params.all()
  .filter(({ def }) => def.group === 'Vehicle paint' && !def.hidden)
  .map(({ def }) => def.id)

export const exhibits: Exhibit[] = gameVehicles.map(vehicle => ({
  id: vehicle.id,
  label: vehicle.title,
  category: 'Vehicles',
  parameters: paintParameters,
  async build(_look, ctx) {
    const [design] = await vehicle.designs()
    const model = await vehicle.build(design, { ...ctx, status() {} })

    try {
      // Keep the full showroom detail visible as the viewer orbits or zooms.
      model.setLod?.(0)
      model.update?.(0, parked)
      const { radius } = visibleBounds(model.object).getBoundingSphere(new Sphere())
      return {
        object: model.object,
        radius,
        update(dt) { model.update?.(dt, parked) },
        dispose() { model.dispose?.() },
      }
    } catch (error) {
      model.dispose?.()
      throw error
    }
  },
}))
