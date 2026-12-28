import { gearWearing, pressedGear } from './lateGear'
import { vehicleTurn } from './lateVehicleParts'

/**
 * How many shaders a phone builds at a time (measured on a Pixel, #1477). What is asked for beyond that only stands in the
 * driver's line, where nothing can be put before it any more, and is built in the first second of play.
 */
export const SHADER_LANES = 3

/** One shader whose graph is there and whose pipeline nobody has asked for yet. */
export interface LatePart {
  readonly material: string
  readonly pipeline: object
  /** Ask for it. False when nobody wears it any more. */
  ask(requests: Promise<unknown>[]): boolean
}
export type LateKind = 'vehicles' | 'gear' | 'far'
interface Waiting { part: LatePart; kind: LateKind; asked(inPlay: boolean): void; done(): void }

/** Under the cover what a player can call up at once goes first. In play vehicles do: they are waiting to be shown. */
const COVERED: Record<LateKind, number> = { gear: 0, vehicles: 1, far: 2 }
const PLAY: Record<LateKind, number> = { vehicles: 0, gear: 1, far: 2 }

/** The turn within a kind. What several pieces of gear wear goes first: then a press of any piece lacks only its own one or two. */
const within = ({ kind, part }: Waiting): number =>
  kind === 'vehicles' ? vehicleTurn(part.material) : kind === 'gear' ? -gearWearing(part.material).length : 0

/**
 * The shaders an entry does not wait for (#1477), kept back here rather than in the driver. Under the cover they only
 * take the places the needed ones leave free. In play one is built at a time, the next as soon as it is there: ten or more
 * at once made the first second of play stutter on a phone. Only gear somebody has just pressed may start beside another.
 */
export class LateShaderList {
  private line: Waiting[] = []
  private going = 0
  private needed: (() => number) | null = null

  /** Whether anything is still to be built. */
  get busy(): boolean { return this.going > 0 || this.line.length > 0 }

  /** Leave a shader for later. `asked` is told when its turn comes. Resolves once it is built, or nobody wears it any more. */
  add(kind: LateKind, part: LatePart, asked: (inPlay: boolean) => void = () => {}): Promise<void> {
    return new Promise(done => { this.line.push({ part, kind, asked, done }) })
  }

  /** An entry begins. `needed` says how many shaders it is waiting for now. */
  cover(needed: () => number): void { this.needed = needed; this.pump() }
  /** The entry is over. */
  play(): void { this.needed = null; this.pump() }

  /** Ask for whatever has its turn now. Called when a shader is there, and in every frame for what somebody pressed. */
  pump(): void {
    for (let at = this.next(); at >= 0; at = this.next()) this.ask(this.line.splice(at, 1)[0])
  }

  /** Another entry begins: ask for all that is left, and return the requests. Its world may show any of it. */
  flush(): Promise<unknown>[] {
    return this.line.splice(0).flatMap(item => this.ask(item))
  }

  /** The game is over: nobody waits any longer. */
  clear(): void { for (const item of this.line.splice(0)) item.done() }

  private ask(item: Waiting): Promise<unknown>[] {
    const requests: Promise<unknown>[] = []
    item.asked(!this.needed)
    if (!item.part.ask(requests)) { item.done(); return requests }
    this.going++
    void Promise.allSettled(requests).then(() => {
      this.going--
      item.done()
      this.pump()
    })
    return requests
  }

  private next(): number {
    if (!this.line.length) return -1
    const pressed = pressedGear()
    const press = ({ kind, part }: Waiting) => kind === 'gear' ? pressed.findIndex(piece => gearWearing(part.material).includes(piece)) : -1
    if (this.needed ? this.going + this.needed() >= SHADER_LANES : this.going > 1) return -1
    // One is being built. Beside it only what somebody waits for with a finger on the button.
    const beside = !this.needed && this.going === 1
    let best = -1, turn = Infinity
    this.line.forEach((item, i) => {
      const finger = press(item)
      if (beside && finger < 0) return
      const mine = finger >= 0 ? finger - 1000 : (this.needed ? COVERED : PLAY)[item.kind] * 1000 + within(item)
      if (mine < turn) { turn = mine; best = i }
    })
    return best
  }
}
