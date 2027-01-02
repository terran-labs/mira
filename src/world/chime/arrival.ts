import type { Game } from '../../core/Game'
import { wrapDistance } from '../../../shared/wrap'
import { localPerson, worldPeople } from '../people'

/** Check after link placement and save restoration. The intro camera can
 * still be over the pad while the driver's vehicle or saved resume is at the court. */
export function nearChime(game: Game, at: { x: number; z: number }, size: number, reach = 220): boolean {
  const eye = game.camera.position, driver = localPerson(worldPeople())
  if (wrapDistance(eye.x, eye.z, at.x, at.z, size) <= reach) return true
  if (driver && wrapDistance(driver.x, driver.z, at.x, at.z, size) <= reach) return true
  for (const { p } of game.pendingResumes?.() ?? []) {
    if (wrapDistance(p[0], p[2], at.x, at.z, size) <= reach) return true
  }
  return false
}
