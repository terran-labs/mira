import type { Mesh } from 'three/webgpu'
import { recordEntryWarmIssue } from './diagnostics'
import { entryFarAway } from './quality'

interface Place { readonly x: number; readonly y: number; readonly z: number }
/** Game.warmHiddenMeshes: queue hidden meshes, call back when all their shaders are there, return how to withdraw. */
type Warm = (meshes: Mesh[], ready: () => void) => () => void

/**
 * Things that stand together, far from most landings, with shaders nothing near wears (#1477). At each landing the entry
 * asks whether anybody could see them. If not, it asks for their shaders last and does not wait, and their owner keeps
 * them out of the picture until `ready`.
 */
export class FarGroup {
  private waiting = false
  private cancel: (() => void) | undefined

  /**
   * `away` is the distance over the ground to the nearest of them, and `shown` whether they are drawn from there on this
   * level: both are asked with the landing, so they must not rely on the last frame.
   */
  constructor(readonly name: string, private readonly meshes: () => Iterable<Mesh>,
    private readonly away: (eye: Place) => number, private readonly shown: (eye: Place) => boolean) {}

  /** Whether they may be drawn. */
  get ready(): boolean { return !this.waiting }

  /** Nobody at these places can see them, or reach them before their shaders are there. */
  unseenFrom(eyes: readonly Place[]): boolean {
    return eyes.every(eye => this.away(eye) >= entryFarAway.value && !this.shown(eye))
  }

  /** Called by the entry: hand the shaders over to be asked for last. Returns whose. */
  leave(warm: Warm): Mesh[] {
    this.cancel?.()
    const meshes = [...this.meshes()]
    this.waiting = true
    this.cancel = warm(meshes, () => { this.waiting = false; this.cancel = undefined })
    return meshes
  }

  /** Somebody stands beside them now. They have to be there, whatever it costs: that is a fault, and logged as one. */
  need(): void {
    if (!this.waiting) return
    this.dispose()
    recordEntryWarmIssue('Far scenery not ready in time')
    console.error('[mira] bug: far scenery is drawn before its shaders are there:', this.name)
  }

  dispose(): void {
    this.cancel?.()
    this.cancel = undefined
    this.waiting = false
  }
}
