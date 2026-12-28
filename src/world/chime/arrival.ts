import type { Game } from '../../core/Game'
import { wrapDistance } from '../../../shared/wrap'
import { worldPeople } from '../people'

/** Check after link placement and save restoration. The intro camera can
 * still be over the pad while the driver's vehicle is at the court. */
export function nearChime(game: Game, at: { x: number; z: number }, size: number, reach = 220): boolean {
  const eye = game.camera.position, driver = worldPeople()[0]
  return wrapDistance(eye.x, eye.z, at.x, at.z, size) <= reach ||
    !!driver && wrapDistance(driver.x, driver.z, at.x, at.z, size) <= reach
}
