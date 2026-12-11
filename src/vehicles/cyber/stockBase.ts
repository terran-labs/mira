import { Group } from 'three/webgpu'
import { buildCyberHull } from './stockHull'
import { buildCyberHardware } from './stockHardware'

let base: Group | undefined

/** Immutable game-space geometry shared by the local truck, showroom, and remote vehicles. */
export function stockCyberBase(): Group {
  if (!base) {
    const hardware = buildCyberHardware()
    const scene = new Group()
    scene.add(...hardware, ...buildCyberHull(hardware))
    base = scene
  }
  return base
}
