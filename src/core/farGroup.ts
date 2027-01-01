import type { Mesh } from 'three/webgpu'
import { recordEntryWarmIssue } from './diagnostics'
import { entryFarAway } from './quality'

interface Place { readonly x: number; readonly y: number; readonly z: number }
/** Game.warmHiddenMeshes: queue hidden meshes, call back when all their shaders are there, return how to withdraw. */
type Warm = (meshes: Mesh[], ready: () => void) => () => void
/**
 * What somebody finds who is near before the shaders have come. Whoever adds a group has to answer one question: can a
 * player hit it or stand on it?
 * `there` if so. It is drawn at once, and that frame waits for its shader.
 * `hidden` if not, such as tracks in the snow or fish under the ice. It comes a moment late, and nothing is built in view.
 * Either way it is a fault, and logged.
 */
type Early = 'there' | 'hidden'
/** Metres within which a driver has to see a solid thing. */
const SEEN_BY_A_DRIVER = 120

/**
 * Things that stand together, far from most landings, with shaders nothing near wears (#1477). At each landing the entry
 * asks whether anybody could see them. If not, it asks for their shaders last and does not wait, and their owner keeps
 * them out of the picture until `ready`. What somebody finds who gets there sooner is each group's own choice (`Early`).
 */
export class FarGroup {
  private waiting = false
  private cancel: (() => void) | undefined
  /** How to ask, while there is nothing of them on this world and so nothing was asked for. */
  private asleep: Warm | undefined
  /** Somebody came too early, and that is logged. */
  private told = false
  /** They were left for later, and their shaders have come. */
  built = false

  /**
   * `away` is the distance over the ground to the nearest of them, Infinity when this world has none, and `shown` whether they are drawn from there on this
   * level: both are asked with the landing, so they must not rely on the last frame. Nearer than `close` metres somebody
   * is too early: for solid things from where a driver has to see them, for small ones from where they are drawn at all.
   */
  constructor(readonly name: string, private readonly meshes: () => Iterable<Mesh>,
    private readonly away: (eye: Place) => number, private readonly shown: (eye: Place) => boolean, private readonly early: Early, private readonly close = SEEN_BY_A_DRIVER,
    readonly resident?: { inSight: () => boolean; sight: () => number }) {}

  /** Whether their shaders are there, or were never left for later. */
  get ready(): boolean { return !this.waiting }

  // Residents can first come into sight a metre after landing. Allow at
  // least half their sight range for the queue before forcing a draw.
  private get urgentDistance(): number {
    return this.resident ? Math.min(this.close, this.resident.sight() / 2) : this.close
  }

  /** Asked by their owner in every frame that could draw them. */
  mayDraw(eye: Place): boolean {
    if (this.asleep && this.away(eye) < Infinity) {
      // The world was changed in play and has them now. They come as soon as their shaders have, and that is no fault.
      const warm = this.asleep
      this.told = true
      this.ask(warm)
    }
    if (this.waiting && !this.told && this.away(eye) < this.urgentDistance) {
      this.told = true
      recordEntryWarmIssue('Far scenery not ready in time')
      console.error('[mira] bug: somebody is near far scenery before its shaders are there:', this.name)
      if (this.early === 'there') this.dispose()
    }
    return !this.waiting
  }

  /**
   * Nobody at these places can see them, or reach them before their shaders are there. `entryFarAway` leaves the time to
   * drive up to a solid thing. What is drawn from 20 m only, such as a frog, leaves as much time from 100 m nearer.
   */
  unseenFrom(eyes: readonly Place[]): boolean {
    if (this.resident) return !this.resident.inSight() && eyes.every(eye => !this.shown(eye))
    return eyes.every(eye => this.away(eye) >= entryFarAway.value - Math.max(0, SEEN_BY_A_DRIVER - this.close) && !this.shown(eye))
  }

  /** Metres from the nearest of these places. Never NaN, so that groups can be put in order by it. */
  from(eyes: readonly Place[]): number {
    return Math.min(Number.MAX_VALUE, ...eyes.map(this.away))
  }

  /** Metres somebody at one of these places can still go before they are too early. The least goes first. */
  reach(eyes: readonly Place[]): number {
    return Math.min(Infinity, ...eyes.map(this.away)) - this.urgentDistance
  }

  private ask(warm: Warm, meshes = [...this.meshes()]): void {
    this.asleep = undefined
    this.cancel = warm(meshes, () => { this.waiting = false; this.built = true; this.cancel = undefined })
  }

  /**
   * Called by the entry: hand the shaders over to be asked for last. Returns whose. With `none` there is nothing of them on
   * this world, such as crabs on a frozen sea: nothing is asked for, unless the world changes in play.
   */
  leave(warm: Warm, none = false): Mesh[] {
    this.cancel?.()
    this.cancel = this.asleep = undefined
    const meshes = [...this.meshes()]
    this.waiting = true
    this.told = false
    this.built = false
    if (none) this.asleep = warm
    else this.ask(warm, meshes)
    return meshes
  }

  dispose(): void {
    this.cancel?.()
    this.cancel = this.asleep = undefined
    this.waiting = false
  }
}
