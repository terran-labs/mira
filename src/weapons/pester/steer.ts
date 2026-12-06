/**
 * Pester steering, free of Three.js so it can be tested alone. A Pester flies at a set speed
 * and turns its velocity toward its target at a limited rate, so it swings wide on a hard
 * turn and a driver who jinks at the last moment can make it overshoot. It never dives
 * under `floor`. Every client steers every Pester toward its own view of the target; only the
 * target's own client, where the target is exact, decides whether it was caught.
 */
export type V3 = [number, number, number]

/** One step: new velocity, in place, toward `to` (target minus Pester position). */
export function steer(vel: V3, to: V3, speed: number, turn: number, dt: number): void {
  const dSq = to[0] * to[0] + to[1] * to[1] + to[2] * to[2]
  if (dSq > 1e-12) {
    const k = Math.min(1, turn * dt)
    const invDSpeed = speed / Math.sqrt(dSq)
    vel[0] += (to[0] * invDSpeed - vel[0]) * k
    vel[1] += (to[1] * invDSpeed - vel[1]) * k
    vel[2] += (to[2] * invDSpeed - vel[2]) * k
  }
  const vSq = vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]
  if (vSq > 1e-12) {
    const scale = speed / Math.sqrt(vSq)
    vel[0] *= scale; vel[1] *= scale; vel[2] *= scale
  }
}
