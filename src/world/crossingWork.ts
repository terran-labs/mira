/**
 * What is mounted once and plans anew for every world (the whale sharks' routes, the whales' sky floor, the ice floes),
 * in a crossing of a world arch (#993).
 *
 * It finds the new world by itself, in the first frame after the ground changed, and would plan for it there and then, all
 * in that one frame. In a crossing it does without for a while instead, neither seen nor met, and its plan is made with the
 * ground: in pieces, behind the picture, which waits for it. Broken off, what it had before is untouched.
 */
import { runSliced, type SliceStep } from '../core/sliced'

/** What it asks of the terrain. Without it, or with no crossing under way, nothing waits. */
export interface CrossingGround {
  /** True from the start of a crossing until its world is whole. */
  readonly spreadsSlowWork?: boolean
  readonly ready?: boolean
  buildsWithGround?(name: string, steps: () => Iterator<unknown>, crossingsOnly?: boolean): () => void
}

export class CrossingWork {
  private run: object | null = null
  private readonly off?: () => void

  /** `make` plans for the world as it is when it is begun, and takes the plan up whole, at its end. */
  constructor(private readonly ground: CrossingGround | undefined, name: string, private readonly make: () => Generator<SliceStep, void>) {
    this.off = ground?.buildsWithGround?.(name, () => this.steps(), true)
  }

  /** Whether a crossing, or a plan begun in one, is under way. */
  get under(): boolean { return !!this.run || this.ground?.spreadsSlowWork === true }

  /** For whoever has just found that its plan is another world's: true while it must do without one. */
  waits(): boolean {
    if (this.run) return true
    if (!this.ground?.spreadsSlowWork) return false
    // The ground is done and something changed since, such as the sea of a room met late: a little a frame.
    if (this.ground.ready !== false) void runSliced(this.steps(this.run = {}), 3).catch(error => { console.warn('Work of a crossing failed', error) })
    return true
  }

  private *steps(mine: object = {}): Generator<SliceStep, void> {
    this.run = mine
    try { yield* this.make() } finally { if (this.run === mine) this.run = null }
  }

  dispose(): void { this.off?.() }
}
