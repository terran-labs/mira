import { gearWearing, pressedGear } from './lateGear'
import { lateVehiclePartOwners, vehicleAwaited, vehicleTurn } from './lateVehicleParts'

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
  /** False while what it is drawn into has no format yet, as between a resize and the next frame. Asked then, it would be refused. */
  askable?(): boolean
}
/**
 * Milliseconds a part may wait for its target. After that it is asked all the same, and its wearers start anew. Only one
 * stretch counts: nobody looks while another shader is built or the page is hidden, and the target may have been back since.
 */
const TARGET_WAIT_MS = 2000, TARGET_LOOK_MS = 500
export type LateKind = 'vehicles' | 'gear' | 'far'
/** Metres a driver still has before this far thing is needed, asked when a place comes free. Infinity: nobody can get to it. */
export type Reach = (() => number) & { afterLanding?: boolean }
interface Waiting {
  part: LatePart; kind: LateKind; asked(inPlay: boolean): void; reach?: Reach; done(): void
  sharedTurn?: boolean
  /** Since when its turn has come and what it is drawn into was missing, and when that was last seen. */
  stuck?: { since: number; seen: number }
}
/** What play builds itself, outside this list: things asked for since the landing (Game.nextDistantMesh). */
interface Elsewhere {
  building(): number
  /** A covered arrival may need a shared shader while no frames are presented. */
  held?(): boolean
  due(): boolean
  /** Metres from which a far thing may start now: Infinity once the landing is over, before that what the driver covers while it is built. */
  within(): number
}

/**
 * Whose turn it is, the lowest first. In play: a vehicle somebody waits for, then what stands in this world and can be driven to, the
 * soonest reached first, then gear, whose press jumps the line anyway. Last what nobody can meet: parts of vehicles that nobody drives,
 * and far things without a place. A driver who sets off at once is at an ice floe before all gear and vehicles are through.
 * Under the cover nobody drives yet, and what a player can call up at once goes first.
 */
const AWAITED = 0, REACHED = 1, GEAR = 2, NOBODY = 3, NOWHERE = 4, PLACE = 1e6
function turnOf({ kind, part, reach }: Waiting, covered: boolean): number {
  // What several pieces of gear wear goes first: then a press of any piece lacks only its own one or two.
  if (kind === 'gear') return (covered ? -1 : GEAR) * PLACE + PLACE / 2 - gearWearing(part.material).length
  if (kind === 'vehicles') return (vehicleAwaited(part.material) ? AWAITED : NOBODY) * PLACE + vehicleTurn(part.material)
  const metres = reach?.() ?? Infinity
  return metres < Infinity ? REACHED * PLACE + PLACE / 2 + Math.max(-PLACE / 4, Math.min(PLACE / 4, metres)) : NOWHERE * PLACE
}

/**
 * The shaders an entry does not wait for (#1477), kept back here rather than in the driver. Under the cover they only
 * take the places the needed ones leave free, and none starts any more once those are all there: it would still be building
 * when the picture comes. In play leave two draws between builds: ten or more at once made the
 * first second of play stutter on a phone. Only gear somebody has just pressed may start beside another. Even one at a time
 * was too much while the landing itself settles, so until then only what somebody waits for starts, or could be at in a moment.
 */
export class LateShaderList {
  private line: Waiting[] = []
  /** Those being built, and since when. */
  private readonly underWay = new Map<Promise<void>, number>()
  private needed: (() => number) | null = null
  private drawsLeft = 0

  constructor(private readonly elsewhere: Elsewhere = { building: () => 0, due: () => false, within: () => Infinity }) {}

  /** Whether one is being built now. */
  get building(): boolean { return this.underWay.size > 0 }
  /** Resolves once those being built now are there. */
  finished(): Promise<unknown> { return Promise.all(this.underWay.keys()) }
  /**
   * Milliseconds until each of those being built has been at it for `ms`: how long waiting for them makes sense. A short one is
   * there by then. One that is not is long, and the end of an entry would wait for it in vain.
   */
  worthWaiting(ms: number): number {
    const now = performance.now()
    return Math.max(0, ...[...this.underWay.values()].map(since => since + ms - now))
  }

  /** Whether anything is still to be built. */
  get busy(): boolean { return this.building || this.line.length > 0 }

  /** Hidden graphs and held requests use the same turn. */
  get canDiscover(): boolean { return !this.drawsLeft && !this.building && !this.elsewhere.building() }

  /** The first second of a new landing replaces the previous world's gap. */
  startLanding(): void { this.drawsLeft = 0 }

  /** The draw that discovers a graph starts the gap. Only subsequent draws after the last answer count. */
  presented(discovered: boolean): void {
    if (discovered) this.drawsLeft = 2
    else if (this.drawsLeft && !this.building && !this.elsewhere.building()) this.drawsLeft--
  }

  /** Whether one is being built, or something is next that goes before what play asks for itself. */
  get ahead(): boolean { return this.building || this.line.some(item => item.stuck === undefined && turnOf(item, false) < GEAR * PLACE) }

  /** Leave a shader for later. `asked` is told when its turn comes. Resolves once it is built, or nobody wears it any more. */
  add(kind: LateKind, part: LatePart, asked: (inPlay: boolean) => void = () => {}, reach?: Reach): Promise<void> {
    return new Promise(done => { this.line.push({ part, kind, asked, reach, done }) })
  }

  /** An entry begins. `needed` says how many shaders it is waiting for now. */
  cover(needed: () => number): void { this.needed = needed; this.pump() }
  /** The entry is over. */
  play(): void { this.needed = null; this.pump() }

  /** A second wearer just got its turn in play. Keep that turn if its target is temporarily missing. */
  prioritizeShared(pipelines: ReadonlyMap<object, Promise<void>>): void {
    for (const item of this.line) if (pipelines.has(item.part.pipeline)) item.sharedTurn = true
    this.pump()
  }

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
    const built: Promise<void> = Promise.allSettled(requests).then(() => {
      this.underWay.delete(built)
      if (!this.needed) this.drawsLeft = 2
      item.done()
      this.pump()
    })
    this.underWay.set(built, performance.now())
    return requests
  }

  /** Whether it can be asked for now. One that cannot keeps its place, lets the others pass, and is looked at again in the next frame. */
  private askable(item: Waiting): boolean {
    if (item.part.askable?.() ?? true) { item.stuck = undefined; return true }
    const now = performance.now(), { stuck } = item
    item.stuck = { since: stuck && now - stuck.seen <= TARGET_LOOK_MS ? stuck.since : now, seen: now }
    return now - item.stuck.since >= TARGET_WAIT_MS
  }

  private next(): number {
    if (!this.line.length) return -1
    const pressed = pressedGear()
    const press = ({ kind, part }: Waiting) => kind === 'gear' ? pressed.findIndex(piece => gearWearing(part.material).includes(piece)) : -1
    const covered = !!this.needed, others = (this.needed ?? this.elsewhere.building)(), going = this.underWay.size + others
    if (covered ? !others || going >= SHADER_LANES : going >= 2) return -1
    // A press can start beside a build or during its gap. A covered visit has no draws to count.
    const pressOnly = !covered && (going > 0 || (this.drawsLeft > 0 && !this.elsewhere.held?.()))
    if (pressOnly && !pressed.length) return -1
    // Somebody came near a thing since the landing: gear and the vehicles nobody drives let it pass.
    const last = !covered && this.elsewhere.due() ? GEAR * PLACE : Infinity
    const within = covered ? Infinity : this.elsewhere.within()
    let best = -1, turn = Infinity
    this.line.forEach((item, i) => {
      // Keep parked Rey off the entry's GPU lanes. Once in play a switch still takes priority (#1130).
      if (covered && item.kind === 'vehicles' && lateVehiclePartOwners(item.part.material).includes('rey')) return
      // Out-of-sight wildlife waits through the cover and the quiet first second,
      // even if a wider lens brings its distance to zero during the dive.
      if (item.reach?.afterLanding && (covered || within < Infinity)) return
      const finger = press(item)
      if (pressOnly && finger < 0) return
      const shared = !covered && item.sharedTurn
      if (!shared && within < Infinity && finger < 0 && !(item.kind === 'vehicles' ? vehicleAwaited(item.part.material) : (item.reach?.() ?? Infinity) <= within)) return
      const mine = finger >= 0 ? finger - 9 * PLACE : shared ? -PLACE : turnOf(item, covered)
      if (mine < turn && mine < last && this.askable(item)) { turn = mine; best = i }
    })
    return best
  }
}
