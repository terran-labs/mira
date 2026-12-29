/**
 * The ice harp answers whoever comes by while nobody plays it (#1437). A vehicle that rolls past rings each blade
 * as it passes in front of it, softly at a crawl and fuller at speed, and a horn near by runs up all five.
 *
 * Every client works it out from the vehicles and the horns it already knows of, its own and everybody else's, so
 * friends hear the same notes in the same order and the room is told nothing. The notes are the ones a Yeti's piece
 * is made of: the blades' light, the frost and the sound read them the same way.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { BLADE_RINGS } from '../../../audio/song/harpStage'
import type { HarpSite } from '../../creatures/glacialFauna/yetiHarpWalk'
import type { WorldPerson } from '../../people'
import { HARP_TOPS } from '../iceHarpShape'
import { HARP_BLADES, type HarpNote } from './harpTune'

/** How near the blades a vehicle passes to ring them, on either side, and how near a horn is heard, metres. */
export const HARP_PAST = 6, HARP_HORN = 25
/** Slower than this is standing still, and a vehicle settling on its springs rings nothing, metres a second. */
const ROLLS = .4
/** At this speed a blade rings as full as it does for a passer-by. */
const FULL = 11
/** Higher over the ice than this it flies over the harp, not past it, metres. */
const LOW = 3.5
/** Seconds between two blades of the horn's run, and the grid on the room's clock it begins on. */
const RUN = .45, GRID = .25
/** Notes are kept until they have long died away. */
const KEEP = 12

type Vehicle = Pick<WorldPerson, 'id' | 'x' | 'y' | 'z'>

export class HarpAnswer {
  /** In the order they sound. Always the same list, so whoever reads it knows a new note from an old one by its time. */
  readonly notes: HarpNote[] = []
  /** When each blade last rang. */
  private readonly rang: number[] = Array(HARP_BLADES).fill(-Infinity)
  /** Where each vehicle near by was a frame ago, in the harp's frame. */
  private readonly passing = new Map<number, { x: number; z: number; t: number }>()
  private pressed = false
  /** When the last blade of a horn's run is struck. */
  private runs = -Infinity
  private last = NaN

  constructor(private readonly harp: Pick<HarpSite, 'x' | 'y' | 'z' | 'hx' | 'hz'>, private readonly size = 0) {}

  private off(from: number, to: number) { return this.size ? wrapCoord(to - from, this.size) : to - from }

  /** Somebody sounded a horn there. */
  horn(at: { x: number; y: number; z: number }): void {
    const { harp } = this
    if (Math.hypot(this.off(harp.x, at.x), at.y - harp.y, this.off(harp.z, at.z)) <= HARP_HORN) this.pressed = true
  }

  /** Once per frame at room time `t`. While a Yeti has the harp it is `taken`, and answers nobody. */
  update(t: number, vehicles: readonly Vehicle[], taken: boolean): void {
    const { notes, rang, passing, harp } = this, dt = t - this.last
    if (dt === 0) return
    this.last = t
    const steady = dt > 0 && dt < 1
    if (!steady || taken) {
      // Come back after a while, or handed over: whatever was still to sound does not.
      while (notes.length && (!steady || notes[notes.length - 1].time > t)) notes.pop()
      if (!steady) rang.fill(-Infinity)
      this.runs = -Infinity
      this.pressed = false
      passing.clear()
      return
    }
    while (notes.length && notes[0].time < t - KEEP) notes.shift()

    if (this.pressed && t >= this.runs) {
      const from = Math.ceil((t + .08) / GRID) * GRID
      for (let blade = HARP_BLADES - 1; blade >= 0; blade--) this.ring(blade, from + (HARP_BLADES - 1 - blade) * RUN, .62)
      this.runs = from + (HARP_BLADES - 1) * RUN
    }
    this.pressed = false

    for (const car of vehicles) {
      const dx = this.off(harp.x, car.x), dz = this.off(harp.z, car.z)
      if (!(Math.abs(dx) + Math.abs(dz) < 40) || !(Math.abs(car.y - harp.y) < LOW)) { passing.delete(car.id); continue }
      // Into the harp's own frame: across the blades, and away from them.
      const x = dz * harp.hx - dx * harp.hz, z = -dx * harp.hx - dz * harp.hz
      const was = passing.get(car.id)
      if (!was) { passing.set(car.id, { x, z, t }); continue }
      const speed = Math.hypot(x - was.x, z - was.z) / dt
      // Faster than anything drives is a vehicle put somewhere else, which passed nothing on the way.
      if (speed > ROLLS && speed < 120 && t > this.runs) for (let i = 0; i < HARP_BLADES; i++) {
        const blade = x > was.x ? i : HARP_BLADES - 1 - i, at = HARP_TOPS[blade].x
        if (was.x < at === x < at) continue
        const k = (at - was.x) / (x - was.x), time = t - dt * (1 - k)
        if (Math.abs(was.z + (z - was.z) * k) > HARP_PAST || time - rang[blade] < BLADE_RINGS) continue
        this.ring(blade, time, .26 + .5 * Math.min(1, (speed - ROLLS) / (FULL - ROLLS)))
      }
      was.x = x; was.z = z; was.t = t
    }
    for (const [id, was] of passing) if (was.t !== t) passing.delete(id)
  }

  private ring(blade: number, time: number, force: number): void {
    const before = this.notes[this.notes.length - 1]
    // Two vehicles may pass in one frame. The list stays in order all the same.
    if (before) { time = Math.max(time, before.time + .002); before.until = Math.min(before.until, time) }
    this.notes.push({ time, blade, force, until: time + BLADE_RINGS })
    this.rang[blade] = time
  }
}
