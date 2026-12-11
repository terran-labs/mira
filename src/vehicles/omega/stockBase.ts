import { Group } from 'three/webgpu'
import { buildStockBody } from './stockBody'
import { buildStockHardware } from './stockHardware'
import { buildStockMovingParts } from './stockMovingParts'

let base: Group | undefined

/** Shared game-space source for the showroom, local truck and remote fleet. */
export function stockOmegaBase(): Group {
  if (!base) {
    const scene = new Group()
    scene.add(buildStockBody(), ...buildStockHardware(), ...buildStockMovingParts())
    base = scene
  }
  return base
}
