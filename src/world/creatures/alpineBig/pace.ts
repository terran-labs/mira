import { creaturePose, newCreaturePose, type CreatureGround } from '../pose'
import type { CreatureGroup, CreaturePlan } from '../plan'
import { visitPose, type CreatureVisit } from '../visit'

// The bank admits a grade of .38. Leave room for the rise of a stride
// as well. The two components together can spend one gait metre.
const rise = .5
export const along = 1 / Math.sqrt(1 + rise * rise)

/** A straightening leg can pull the belly down in a fraction of a step.
 * Lower it in anticipation and let it rise gently after the hoof lifts.
 * Take the lowest reachable height from either direction on the room
 * clock. This only lowers the body. The four hoof targets stay put.
 * Cache the short sliding window so each support pose is solved once. */
export function support(group: CreatureGroup, i: number, ground: CreatureGround, top: number) {
  const sample = newCreaturePose(4)
  // Include the preceding and following strides. Stopping the window
  // inside a long stride can drop its lowest print all at once.
  const hz = 60, half = hz * 2, count = 2*half + 2, up = top * along * rise / hz
  const heights = new Float64Array(count), stamps = new Float64Array(count)
  let track: object | undefined
  return (path: CreaturePlan, time: number, trip?: CreatureVisit) => {
    const source = trip ?? path.groups[0].members[i]
    if (track !== source) {
      track = source
      stamps.fill(NaN)
    }
    const tick = time * hz, a = Math.floor(tick)
    let left = Infinity, right = Infinity
    for (let k = a-half; k <= a+half+1; k++) {
      const slot = (k % count + count) % count
      if (stamps[slot] !== k) {
        const t = k / hz
        if (!trip) creaturePose(path, 0, i, t, ground, sample)
        else visitPose(group, trip, Math.max(trip.start, Math.min(t, trip.end-1e-6)), ground, sample)
        heights[slot] = sample.y
        stamps[slot] = k
      }
      if (k <= a) left = Math.min(left, heights[slot] + (a-k)*up)
      else right = Math.min(right, heights[slot] + (k-a-1)*up)
    }
    const y = Math.min(left, right + up)
    return y + (Math.min(right, left + up) - y) * (tick-a)
  }
}
