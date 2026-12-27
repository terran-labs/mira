/**
 * A change of what an animal is doing, without a snap (#1148).
 *
 * The new pose plays from its first frame. How far the last drawn pose was from it is kept, laid on top and let go
 * of over `seconds`. Nothing lags, nothing is played twice, and with no change going on it costs two comparisons.
 *
 *   fade.begin(t, act, manner)   before the pose is written: the joints still hold what was drawn last. An act that
 *                                takes the whole body somewhere else may ask for longer, as a fourth argument
 *   ... write the pose, and where each foot has to go ...
 *   fade.carry()                 once each time the pose was written, before the legs are solved
 *
 * The family names what the animal does, and only that starts a fade. A joint that jumps while the name stays the
 * same is a fault in its pose and is not hidden here. How much is left follows the clock and not the frames, so a
 * paused redraw holds still. Somebody drawn for the first time, or again after `GAP`, takes the pose as it is.
 */
import * as THREE from 'three/webgpu'

/** Out of the picture for longer than this, seconds, and the last drawn pose no longer counts. A clock that is put
 * right by less than this, either way, is no reason to let go of a fade. */
const GAP = .25
/** How high a foot is lifted on its way to another place, against how far it has to go. */
const STEP = .3

const turn = new THREE.Quaternion()

export class PoseFade {
  private readonly turnsBy: THREE.Quaternion[]
  private readonly placesBy: THREE.Vector3[]
  private act: unknown
  private manner = 0
  private nextAct: unknown
  private nextManner = 0
  /** When it was last drawn, when it is being drawn, and when what fades began to. */
  private last = NaN
  private now = NaN
  private from = NaN
  private changed = false
  private lasts = 0

  /**
   * `turns`: joints whose turn fades. `places`: anything whose place does, such as the position of a joint that the
   * pose moves. `feet`: where each sole is to go, in the animal's own frame. A foot that stands where it stood stays
   * there; one that has to stand elsewhere takes a short step.
   */
  constructor(readonly turns: THREE.Object3D[], private readonly places: readonly THREE.Vector3[] = [],
    private readonly feet: readonly THREE.Vector3[] = [], private readonly seconds = .3) {
    this.turnsBy = turns.map(() => new THREE.Quaternion())
    this.placesBy = [...places, ...feet].map(() => new THREE.Vector3())
  }

  /**
   * Name what the animal does at `t`, in the clock it is posed by, and how, if one act has several manners. Coming
   * into this act takes `seconds`; a change of manner within it always takes the usual time.
   */
  begin(t: number, act: unknown, manner = 0, seconds = this.seconds): void {
    const since = t - this.last
    this.now = t; this.nextAct = act; this.nextManner = manner
    this.changed = false
    if (!(Math.abs(since) <= GAP)) { this.from = NaN; return }
    if (act === this.act && manner === this.manner) return
    this.changed = true
    this.from = this.last
    this.lasts = act === this.act ? this.seconds : seconds
    const { turns, places, feet, turnsBy, placesBy } = this
    for (let i = 0; i < turns.length; i++) (turnsBy[i] ??= new THREE.Quaternion()).copy(turns[i].quaternion)
    for (let i = 0; i < places.length; i++) placesBy[i].copy(places[i])
    for (let i = 0; i < feet.length; i++) placesBy[places.length + i].copy(feet[i])
  }

  /** Lay what is left of the last pose over the one just written. */
  carry(): void {
    this.act = this.nextAct; this.manner = this.nextManner; this.last = this.now
    const { turns, places, feet, turnsBy, placesBy, changed } = this
    const u = Math.max(0, (this.now - this.from) / this.lasts)
    if (!(u < 1)) return
    this.changed = false
    const left = 1 - u * u * (3 - 2 * u)
    for (let i = 0; i < turns.length; i++) {
      const by = turnsBy[i], to = turns[i].quaternion
      if (changed) by.premultiply(turn.copy(to).invert())
      to.multiply(turn.identity().slerp(by, left))
    }
    for (let i = 0; i < placesBy.length; i++) {
      const foot = i - places.length, to = foot < 0 ? places[i] : feet[foot], by = placesBy[i]
      if (changed) by.sub(to)
      to.addScaledVector(by, left)
      if (foot >= 0) to.y += STEP * Math.hypot(by.x, by.z) * 4 * left * (1 - left)
    }
  }
}
