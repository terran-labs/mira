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
  if (!Number.isFinite(speed) || !(speed >= 0)) return
  let vx = Number.isFinite(vel[0]) ? vel[0] : 0
  let vy = Number.isFinite(vel[1]) ? vel[1] : 0
  let vz = Number.isFinite(vel[2]) ? vel[2] : 0
  const tx = to[0], ty = to[1], tz = to[2]
  const dSq = tx * tx + ty * ty + tz * tz
  if (Number.isFinite(dSq) && dSq > 1e-12 && Number.isFinite(turn) && Number.isFinite(dt) && turn > 0 && dt > 0) {
    const td = turn * dt
    const k = td < 1 ? td : 1
    const invDSpeed = speed / Math.sqrt(dSq)
    vx += (tx * invDSpeed - vx) * k
    vy += (ty * invDSpeed - vy) * k
    vz += (tz * invDSpeed - vz) * k
  }
  const vSq = vx * vx + vy * vy + vz * vz
  if (Number.isFinite(vSq) && vSq > 1e-12) {
    const scale = speed / Math.sqrt(vSq)
    vx *= scale; vy *= scale; vz *= scale
  }
  vel[0] = vx; vel[1] = vy; vel[2] = vz
}
