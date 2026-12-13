/**
 * Per-frame commands from a closed-loop pilot to linear axis keys a scene can replay: a command is
 * dropped only when every dropped command between two kept keys lies within `tol` of the straight
 * line joining them. (Testing each command only against its next neighbour lets a slow curve
 * collapse into one long ramp; that replayed a 0.036 pitch command as 0 and the jet climbed.)
 */
import type { AxisKey } from './sim'

export function bake(rec: { t: number; x: number; y: number; z: number; w: number }[], tol = 0.004): AxisKey[] {
  const keys = rec.map(r => ({ at: +r.t.toFixed(4), x: +r.x.toFixed(3), y: +r.y.toFixed(3), z: +r.z.toFixed(3), w: +r.w.toFixed(3), ease: 'linear' as const }))
  const M = ['x', 'y', 'z', 'w'] as const
  // Every skipped command must lie within tol of the straight line between the kept keys around it.
  const fits = (i: number, j: number) => {
    for (let k = i + 1; k < j; k++) {
      const f = (keys[k].at - keys[i].at) / (keys[j].at - keys[i].at)
      if (M.some(m => Math.abs(keys[i][m] + (keys[j][m] - keys[i][m]) * f - keys[k][m]) > tol)) return false
    }
    return true
  }
  const out: AxisKey[] = [keys[0]]
  let i = 0
  while (i < keys.length - 1) {
    let j = i + 1
    while (j + 1 < keys.length && fits(i, j + 1)) j++
    out.push(keys[j]); i = j
  }
  return out
}
