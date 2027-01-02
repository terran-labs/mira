import type { Object3D } from 'three/webgpu'
import type { Vehicle } from '../vehicles/Vehicle'
import { wrapDelta } from '../../shared/wrap'

/** A live scene object owns its action and unregisters on disposal. Positions
 * are in the same world frame as the driven vehicle. */
export interface Interaction {
  root: Object3D
  range: number
  prompt(driver: Vehicle): string | undefined
  use(driver: Vehicle): void
}

const targets = new WeakMap<Object3D, Set<Interaction>>()

export function registerInteraction(scene: Object3D, target: Interaction) {
  let list = targets.get(scene)
  if (!list) targets.set(scene, list = new Set())
  list.add(target)
  return () => list.delete(target)
}

/** Resolve again on press. No stale HUD prompt can operate a departed target. */
export function interactionAt(scene: Object3D, driver: Vehicle, wrap = 0) {
  const list = targets.get(scene)
  if (!list || driver.zorbed || driver.object.userData.materializing) return
  const p = driver.object.position
  let best: Interaction | undefined, nearest = Infinity
  for (const target of list) {
    const { root, range } = target
    if (!root.visible || !root.parent?.visible) continue
    const { x, y, z } = root.position
    const dx = wrap ? wrapDelta(p.x, x, wrap) : x - p.x
    const dz = wrap ? wrapDelta(p.z, z, wrap) : z - p.z
    const d = dx * dx + dz * dz + (p.y - y) ** 2
    if (d <= range * range && d < nearest && target.prompt(driver)) {
      nearest = d
      best = target
    }
  }
  return best
}

/** Only an ordinary vehicle horn needs a matching release. */
export function interact(driver: Vehicle, target: Interaction | undefined, wave: () => void): boolean {
  if (target) target.use(driver)
  else if (driver.kind === 'rey') wave()
  else return false
  return true
}
