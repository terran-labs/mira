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
 *
 * `LightTurn` is the same for what lights the ring and the vehicle over the picture.
 */
import type { Matrix4, Vector3 } from 'three/webgpu'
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
/** A colour or a vector, as its numbers. */
export interface Numbers { toArray(): number[]; fromArray(from: number[]): unknown }

/** The stone's look on its way from the world it shows now to `look`'s. */
export class StoneTurn {
  private readonly parts: readonly Numbers[]
  private readonly from: readonly number[][]
  private to: readonly number[][]
  private shown = 0
  private gain = 1

  /** `exposure`: what the near world is exposed at as this begins. */
  constructor(stone: Pick<ArchMaterial, 'uniforms' | 'setWorldLook'>, look: number, private readonly exposure = 1) {
    this.parts = LOOK.map(name => stone.uniforms[name].value as Numbers)
    this.from = this.read()
    stone.setWorldLook(look)
    this.to = this.read()
    this.show(0)
  }

  /** The far arch has been built and has put its own look on the stone: that is where this leads, and the stone goes back to how far it had come. */
  aim(): void {
    this.to = this.read()
    this.put()
  }

  /** `share` 0: as at the plane. 1: the far world's, to the last digit. `exposure`: the one in force, which the glow, being light, is seen through. */
  show(share: number, exposure = this.exposure): void {
    this.shown = share
    this.gain = this.exposure / exposure
    this.put()
  }

  private put(): void {
    const share = this.shown
    this.parts.forEach((part, i) => {
      const to = this.to[i], gain = LOOK[i] === 'accent' ? this.gain : 1
      part.fromArray(share >= 1 ? to : this.from[i].map((v, k) => v * gain * (1 - share) + to[k] * share))
    })
  }

  private read(): number[][] { return this.parts.map(part => part.toArray()) }
}

/**
 * The light on the vehicle and the ring over the picture, on its way from the near world's to the far one's.
 *
 * Until the vehicle has been moved to the far ring the game's own light is neither. The far world's settings
 * are in force, but its sun is the one over the place the camera stands, and that is still the near ring's: a
 * planet's tile is a whole day round, so it can be noon there and night at the far ring. So the light stays as it
 * was last drawn until the vehicle is carried over, is turned with it, which leaves it on the same side of the
 * hull, and goes from there to the game's own.
 *
 * Colours are kept as they are on the screen, times the exposure. Day and night are exposed several times
 * apart, and a light and its exposure each going its own way would meet in a glare between them.
 *
 * A hill's shade at the near ring is kept in them too, for the far ground's lies elsewhere.
 */
export class LightTurn {
  /** The vehicle has not been carried over yet, and nothing changes. */
  held = true
  /** How much of the light is the game's own, 0 to 1. */
  shown = 0
  private landed = false
  private share = 0

  /** As last drawn: the exposure, the `colours` under it and the share the land's shade left of each, the `levels` that no exposure changes (how far the lamps are on), and the unit vector `toLight`. */
  constructor(readonly exposure: number, private readonly colours: readonly (readonly number[])[], private readonly left: readonly number[], private readonly levels: readonly number[], readonly toLight: Vector3) {}

  /** The vehicle has been moved by `turn`, or will not be: the change can begin. */
  land(turn?: Matrix4): void {
    if (turn) this.toLight.transformDirection(turn)
    this.landed = true
  }

  /** A frame of `step` seconds. True in the one the hold ends in, which still shows the light that was held. */
  next(step: number): boolean {
    if (this.held) {
      this.held = !this.landed
      return this.landed
    }
    this.share = turnOn(this.share, step)
    this.shown = turnShown(this.share)
    return false
  }

  /** The `i`th colour, where the game's own is `own` under `exposure`. */
  colour(i: number, own: readonly number[], exposure: number): number[] {
    const gain = (1 - this.shown) * this.left[i] * this.exposure / exposure
    return this.colours[i].map((v, k) => v * gain + own[k] * this.shown)
  }

  /** The `i`th level, where the game's own is `own`. */
  level(i: number, own: number): number { return this.levels[i] * (1 - this.shown) + own * this.shown }

  /** The way to the light, where the game's own is `own`: round the compass and up or down, since straight across between two low suns that face each other there is a point with no way at all. */
  toward(own: Vector3, out: Vector3): Vector3 {
    const from = this.toLight, s = this.shown
    const a = Math.atan2(from.x, from.z), across = Math.atan2(own.x, own.z) - a
    const round = a + Math.atan2(Math.sin(across), Math.cos(across)) * s
    const y = from.y + (own.y - from.y) * s, flat = Math.sqrt(Math.max(0, 1 - y * y))
    return out.set(Math.sin(round) * flat, y, Math.cos(round) * flat)
  }
}
