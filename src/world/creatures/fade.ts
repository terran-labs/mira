/**
 * A change of what an animal is doing, without a snap (#1148).
 *
 * The new pose plays from its first frame. How far the last drawn pose was from it is kept, laid on top and let go
 * of over `seconds`. Nothing lags, nothing is played twice, and with no change going on it costs two comparisons and
 * a note of where the feet are.
 *
 *   fade.begin(t, act, manner)   before the joints are written: they still hold what was drawn last. The feet may be
 *                                written already. An act that takes the whole body somewhere else may ask for longer,
 *                                as a fourth argument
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
/** How long a change takes unless its animal asks otherwise, seconds, and how much of the last pose is left a share `u` of the way through. */
export const CHANGE = .3
export const leftAt = (u: number) => u < 1 ? 1 - u * u * (3 - 2 * u) : 0
/** How high a foot is lifted on its way to another place, against how far it has to go. */
const STEP = .3

/**
 * Where a sole is to go. With `swing`, how far it is through its step, 0 to 1, as the leg solver folds it. With `hx`
 * and `hz`, the way its toes point, of length 1.
 */
export interface FootAt { x: number; y: number; z: number; swing?: number; hx?: number; hz?: number }

const turn = new THREE.Quaternion()
/** How far off the ground a step has a foot: the solver folds a leg as much before the middle as after it. */
const folded = ({ swing = 0 }: FootAt) => Math.min(swing, 1 - swing)

export class PoseFade {
  private readonly turnsBy: THREE.Quaternion[]
  private readonly placesBy: THREE.Vector3[]
  /** Place and fold of each foot as last drawn, and how far that is from where it has to go. */
  private readonly stood: THREE.Vector4[]
  private readonly feetBy: THREE.Vector4[]
  /** The way its toes pointed, and how far round that is from where they have to point, radians. */
  private readonly toes: THREE.Vector2[]
  private readonly toesBy: number[]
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
   * pose moves. `feet`: where each sole is to go, in the frame its leg is solved from. A foot that stands where it
   * stood stays there; one that has to stand elsewhere takes a short step.
   */
  constructor(readonly turns: THREE.Object3D[], private readonly places: readonly THREE.Vector3[] = [],
    private readonly feet: readonly FootAt[] = [], private readonly seconds = CHANGE) {
    this.turnsBy = turns.map(() => new THREE.Quaternion())
    this.placesBy = places.map(() => new THREE.Vector3())
    this.stood = feet.map(() => new THREE.Vector4())
    this.feetBy = feet.map(() => new THREE.Vector4())
    this.toes = feet.map(() => new THREE.Vector2(1, 0))
    this.toesBy = feet.map(() => 0)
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
    const { turns, places, turnsBy, placesBy, stood, feetBy } = this
    for (let i = 0; i < turns.length; i++) (turnsBy[i] ??= new THREE.Quaternion()).copy(turns[i].quaternion)
    for (let i = 0; i < places.length; i++) placesBy[i].copy(places[i])
    for (let i = 0; i < stood.length; i++) feetBy[i].copy(stood[i])
  }

  /** Lay what is left of the last pose over the one just written. */
  carry(): void {
    this.act = this.nextAct; this.manner = this.nextManner; this.last = this.now
    const u = Math.max(0, (this.now - this.from) / this.lasts)
    if (u < 1) this.lay(u)
    const { feet, stood, toes } = this
    for (let i = 0; i < feet.length; i++) {
      const foot = feet[i]
      stood[i].set(foot.x, foot.y, foot.z, folded(foot))
      if (foot.hx !== undefined && foot.hz !== undefined) toes[i].set(foot.hx, foot.hz)
    }
  }

  private lay(u: number): void {
    const { turns, places, feet, turnsBy, placesBy, feetBy, toes, toesBy, changed } = this
    this.changed = false
    const left = leftAt(u)
    for (let i = 0; i < turns.length; i++) {
      const by = turnsBy[i], to = turns[i].quaternion
      if (changed) by.premultiply(turn.copy(to).invert())
      to.multiply(turn.identity().slerp(by, left))
    }
    for (let i = 0; i < placesBy.length; i++) {
      const to = places[i], by = placesBy[i]
      if (changed) by.sub(to)
      to.addScaledVector(by, left)
    }
    for (let i = 0; i < feet.length; i++) {
      const to = feet[i], by = feetBy[i], fold = folded(to)
      if (changed) by.set(by.x - to.x, by.y - to.y, by.z - to.z, by.w - fold)
      to.x += by.x * left; to.z += by.z * left
      to.y += by.y * left + STEP * Math.hypot(by.x, by.z) * 4 * left * (1 - left)
      if (to.swing !== undefined) to.swing = Math.min(.5, Math.max(0, fold + by.w * left))
      if (to.hx === undefined || to.hz === undefined) continue
      const { x, y } = toes[i]
      if (changed) toesBy[i] = Math.atan2(to.hx * y - to.hz * x, to.hx * x + to.hz * y)
      if (!toesBy[i]) continue
      const way = Math.atan2(to.hz, to.hx) + toesBy[i] * left
      to.hx = Math.cos(way); to.hz = Math.sin(way)
    }
  }
}
