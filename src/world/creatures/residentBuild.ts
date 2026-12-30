import type { Game } from '../../core/Game'
import type { LateJob } from '../../core/sliced'
import { worldPeople } from '../people'

type Point = { x: number; z: number }
type Distance = (point: Point) => number
const APPROACH = 60

/** Allow the same approach room under cover as in play. The dive travels in a
 * straight line in plan. Sample long flights to a link's lens along the way. */
export function nearArrival(game: Game, away: Distance, sight: number, spawn?: Point): boolean {
  const limit = sight + APPROACH
  const flight = game.arrivalView
  if (flight) {
    const { top, end } = flight
    const dx = end.x - top.x, dz = end.z - top.z
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / APPROACH))
    for (let i = 0; i <= steps; i++) {
      if (away({ x: top.x + dx * i / steps, z: top.z + dz * i / steps }) < limit) return true
    }
  } else if (away(game.camera.position) < limit) return true
  const driver = worldPeople()[0] ?? spawn
  if (driver && away(driver) < limit) return true
  for (const { p } of game.pendingResumes?.() ?? []) {
    if (away({ x: p[0], z: p[2] }) < limit) return true
  }
  return false
}

/** Only the eye can require a whole build. A driver ahead of the camera
 * moves the work to the front of the queue, still in short pieces. */
export function buildResident(job: LateJob, game: Partial<Game>, away: Distance, eye: Point | undefined,
  sight: number, allowed?: () => boolean, vertical = 0) {
  const distance = eye ? away(eye) : Infinity
  if (distance < sight && (!vertical || Math.hypot(distance, vertical) < sight)) { job.now(); return }
  const driver = worldPeople()[0]
  const close = distance < sight + APPROACH || !!driver && away(driver) < sight + APPROACH
  // Don't take a place in the queue until eligible. If already there, refresh
  // its priority and gate even when the driver turns away.
  if (!close && game.landingSettled === false && !job.queuedForPlay) return
  void job.queued(2, () => !!game.worldInView && (close || game.landingSettled !== false) && (!allowed || allowed()), close)
}
