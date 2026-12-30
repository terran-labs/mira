import { RESIDENT_APPROACH } from '../../core/lateShaderList'
import type { Game } from '../../core/Game'
import type { LateJob } from '../../core/sliced'
import { worldPeople } from '../people'

type Point = { x: number; z: number }
type Distance = (point: Point) => number
const approaching = new WeakSet<LateJob>()

/** The dive interpolates position and lens with the same fall fraction.
 * Check both ends and sample the path to within two metres. The extra
 * approach distance belongs only to play, for shaders as well as bodies. */
export function nearArrival(game: Game, away: Distance, sight: number | ((fov: number) => number), spawn?: Point): boolean {
  const at = (fov: number) => typeof sight === 'number' ? sight : sight(fov)
  const flight = game.arrivalView
  const limit = at(flight?.endFov ?? game.camera.fov)
  if (flight) {
    const { top, end, startFov, endFov } = flight
    const dx = end.x - top.x, dz = end.z - top.z
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 4))
    for (let i = 0; i <= steps; i++) {
      const t = i / steps
      if (away({ x: top.x + dx * t, z: top.z + dz * t }) <= at(startFov + (endFov - startFov) * t) + 2) return true
    }
  } else if (away(game.camera.position) <= limit) return true
  const driver = worldPeople()[0] ?? spawn
  if (driver && away(driver) <= limit) return true
  for (const { p } of game.pendingResumes?.() ?? []) {
    if (away({ x: p[0], z: p[2] }) <= limit) return true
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
  const close = approaching.has(job) || distance <= sight + RESIDENT_APPROACH || !!driver && away(driver) <= sight + RESIDENT_APPROACH
  if (close) approaching.add(job)
  // Don't take a place in the queue until eligible. If already there, refresh
  // its priority and gate even when the driver turns away.
  if (!close && game.landingSettled === false && !job.queuedForPlay) return
  void job.queued(2, () => !!game.worldInView && (close || game.landingSettled !== false) && (!allowed || allowed()), close)
}
