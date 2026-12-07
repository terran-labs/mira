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
  let vx = vel[0], vy = vel[1], vz = vel[2]
  const tx = to[0], ty = to[1], tz = to[2]
  const dSq = tx * tx + ty * ty + tz * tz
  if (dSq > 1e-12) {
    const td = turn * dt
    const k = td < 1 ? td : 1
    const invDSpeed = speed / Math.sqrt(dSq)
    vx += (tx * invDSpeed - vx) * k
    vy += (ty * invDSpeed - vy) * k
    vz += (tz * invDSpeed - vz) * k
  }
  const vSq = vx * vx + vy * vy + vz * vz
  if (vSq > 1e-12) {
    const scale = speed / Math.sqrt(vSq)
    vx *= scale; vy *= scale; vz *= scale
  }
  vel[0] = vx; vel[1] = vy; vel[2] = vz
}
