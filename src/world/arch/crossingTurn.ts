/**
 * World arch (#993): one world's look giving way to the next at a crossing.
 *
 * The far world's settings are in force from the step the vehicle passes the plane, and its arch
 * takes the near one's place in the step its ground comes in. The ring stands over the picture all
 * that while (ringOver.ts), and its glow is the world's own colour: Alpine's pale blue was Fire's
 * ember one frame later. `StoneTurn` takes the stone's look from one to the other instead.
 *
 * It is begun at the plane and not before, for until then the near world is what is on the screen.
 * It goes by time, for a held vehicle covers no metres. But a crossing is a few long frames with
 * hardly one drawn among them, and on the clock's time most of the change would pass in those: so a
 * frame takes only so much of it, and what is left goes on as the driver leaves the ring.
 */
import type { ArchMaterial } from './archMaterial'

/** Seconds the change takes, in frames no longer than `TURN_FRAME`. */
export const TURN_SECONDS = 0.5
/** The most of it one frame may take, seconds. */
export const TURN_FRAME = 1 / 30

/** How far the change has gone, 0 to 1, a frame of `step` seconds on from `share`. */
export function turnOn(share: number, step: number): number {
  return Math.min(1, share + Math.min(Math.max(step, 0), TURN_FRAME) / TURN_SECONDS)
}

/** `share` of the change as it is shown: it starts and ends without a jolt. */
export function turnShown(share: number): number { return share * share * (3 - 2 * share) }

/** What `setWorldLook` writes on the stone. A setting left out would change in one step. */
const LOOK = ['settleColor', 'streakColor', 'patchColor', 'groundColor', 'settle', 'amounts', 'accent', 'inlayColor'] as const
interface Numbers { toArray(): number[]; fromArray(from: number[]): unknown }

/** The stone's look on its way from the world it shows now to `look`'s. */
export class StoneTurn {
  private readonly parts: readonly Numbers[]
  private readonly from: readonly number[][]
  private to: readonly number[][]
  private shown = 0

  constructor(stone: Pick<ArchMaterial, 'uniforms' | 'setWorldLook'>, look: number) {
    this.parts = LOOK.map(name => stone.uniforms[name].value as Numbers)
    this.from = this.read()
    stone.setWorldLook(look)
    this.to = this.read()
    this.show(0)
  }

  /** The far arch has been built and has put its own look on the stone: that is where this leads, and the stone goes back to how far it had come. */
  aim(): void {
    this.to = this.read()
    this.show(this.shown)
  }

  /** `share` 0: as at the plane. 1: the far world's, to the last digit. */
  show(share: number): void {
    this.shown = share
    this.parts.forEach((part, i) => {
      const from = this.from[i], to = this.to[i]
      part.fromArray(share >= 1 ? to : from.map((v, k) => v + (to[k] - v) * share))
    })
  }

  private read(): number[][] { return this.parts.map(part => part.toArray()) }
}
