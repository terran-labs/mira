/**
 * Remote bots appear one at a time; people at once.
 *
 * A guest joining a room full of bots used to meet every one of them in one frame: each a
 * vehicle whose shaders compiled the first time it was drawn, all in that frame. Here a new
 * remote bot's vehicle is parked (no body in the world, nothing drawn) and revealed one per
 * interval (`bots.arrivalInterval`, as on the host), so those first-sight compiles fall in
 * separate frames. Network state is still received and applied from the first message: only
 * the showing waits, so a vehicle appears where it is now, never where it was.
 *
 * People are never queued behind bots: a person is shown at once, unless their vehicle's body is
 * still on its way; then they wait, parked, until it has mounted. A remote that leaves while
 * waiting is simply dropped. Presentation only: nothing here touches the protocol.
 */
import type { Object3D } from 'three/webgpu'
import { arrivalInterval } from '../bots/pacing'
import { vehiclePartsWait } from '../core/lateVehicleParts'
import { settled } from '../vehicles/unseenBody'

export interface ParkableVehicle {
  readonly object: Object3D
  readonly isLocal?: boolean
  readonly kind?: string
  /** Its body arrives after it is built and must mount out of sight (Vehicle.mountsUnseen). */
  readonly mountsUnseen?: boolean
  readonly bodyReady?: boolean
  waitForCoveredBody?(): Promise<boolean>
  setParked(parked: boolean): void
  update?(dt: number, alpha: number): void
}

/**
 * A wait for the vehicle's body when it is still on its way (#1025), or null. Parked, the body
 * mounts out of sight, so a person is never shown a stand-in that then changes in front of the
 * player. Bounded: a request that never answers shows the stand-in after the limit.
 */
export function bodyWait(vehicle: ParkableVehicle): Promise<void> | null {
  if (!runningGame(vehicle)) return null
  // In the first second of a visit the shaders of its own parts may still be on their way (gfx.lateShaders, #1477).
  const parts = vehicle.kind ? vehiclePartsWait(vehicle.kind) : null
  const body = vehicle.mountsUnseen && vehicle.bodyReady === false && vehicle.waitForCoveredBody ? settled(vehicle.waitForCoveredBody()) : null
  return parts ? Promise.all([settled(parts.then(() => true)), body]).then(() => {}) : body
}

interface Waiting {
  id: number
  vehicle: ParkableVehicle
  person: boolean
  byArch: boolean
  /** The remote keeps its turn, including a crossing's cover, through a change of vehicle. */
  turn: Promise<void> | null
  ready: boolean
}

function waitFor(entry: Waiting, body: Promise<void> | null): void {
  const { turn } = entry
  const ahead = turn && body ? Promise.allSettled([turn, body]) : turn ?? body
  const ready = () => { entry.ready = true }
  if (ahead) void ahead.then(ready, ready)
  else ready()
}

/** True when the vehicle belongs to a running game (one that draws), not a test or headless one. */
function runningGame(vehicle: ParkableVehicle): boolean {
  return typeof (vehicle as { game?: { precompile?: unknown } }).game?.precompile === 'function'
}

/** When a new remote may be shown, as `RemoteArrivals` asks it unless told otherwise. */
export const arrivalTurn = (vehicle: ParkableVehicle, person: boolean): Promise<void> | null => !person && runningGame(vehicle) ? Promise.resolve() : null

export class RemoteArrivals {
  private readonly waiting: Waiting[] = []
  private last = -Infinity

  constructor(
    /** Shown: the arrival cloud's look, for a vehicle placed by the network. */
    private readonly reveal: (vehicle: ParkableVehicle) => void = () => {},
    private readonly interval: () => number = () => arrivalInterval.value,
    /**
     * When a new remote may be shown: null to show it at once, or a promise that settles when it
     * may take its turn. In a running game a person is shown at once and a bot waits its turn,
     * so bots' first-sight shader compiles fall in separate frames instead of all in one.
     * Without a running game (tests, headless simulations) everything is shown at once.
     */
    private readonly compile: (vehicle: ParkableVehicle, person: boolean) => Promise<void> | null = arrivalTurn,
    /** A vehicle hidden by the crossing may need collision protection even on a quiet arrival. */
    private readonly seen?: (vehicle: ParkableVehicle, turn: Promise<void> | null) => boolean | undefined,
  ) {}

  /** Remotes still waiting to be shown. */
  get pending(): number { return this.waiting.length }
  isWaiting(id: number): boolean {
    const list = this.waiting
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return true
    return false
  }

  /** A new remote: park its vehicle; it is shown by `update` when its turn comes. */
  admit(id: number, vehicle: ParkableVehicle, person: boolean, byArch = false): void {
    this.drop(id)
    let turn: Promise<void> | null = null
    try { turn = this.compile(vehicle, person) } catch { turn = null }
    const body = bodyWait(vehicle)
    // A person whose body is ready, or no running game: show it at once.
    if (!turn && !body) return
    vehicle.setParked(true)
    const entry: Waiting = { id, vehicle, person, byArch, turn, ready: false }
    this.waiting.push(entry)
    waitFor(entry, body)
  }

  /**
   * A waiting remote's vehicle was rebuilt (a change of kind): park the new one in the old
   * one's place in the queue. The old one has been disposed and must never be touched again.
   * The new one's own body is waited for: the old body being ready says nothing about it (#1092).
   * True when the remote was waiting (the caller then shows nothing itself).
   */
  replace(id: number, vehicle: ParkableVehicle): boolean {
    const list = this.waiting
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) {
        const body = bodyWait(vehicle)
        vehicle.setParked(true)
        if (!body) { list[i].vehicle = vehicle; return true }
        // A fresh entry, so the old body's wait can no longer mark this one ready.
        const entry: Waiting = { ...list[i], vehicle, ready: false }
        list[i] = entry
        waitFor(entry, body)
        return true
      }
    }
    return false
  }

  /** The remote left. If it was still waiting it is forgotten; the caller disposes its vehicle. */
  drop(id: number): void {
    const list = this.waiting
    for (let i = 0; i < list.length; i++) {
      if (list[i].id === id) { list.splice(i, 1); return }
    }
  }

  /** Each frame: show every ready person, and at most one ready bot per interval. */
  update(now?: number): void {
    const list = this.waiting
    if (list.length === 0) return
    for (let i = 0; i < list.length; i++) {
      const w = list[i]
      if (!w.person || !w.ready) continue
      list.splice(i--, 1); this.show(w)
    }
    if (list.length === 0) return
    const t = now ?? performance.now()
    if (!Number.isFinite(t)) return
    const waitMs = this.interval()
    const gapMs = Number.isFinite(waitMs) && waitMs > 0 ? waitMs * 1000 : 0
    if (t - this.last < gapMs) return
    for (let i = 0; i < list.length; i++) {
      const bot = list[i]
      if (!bot.ready) continue
      list.splice(i, 1); this.last = t; this.show(bot)
      return
    }
  }

  private show(w: Waiting): void {
    try { w.vehicle.setParked(false) } catch (error) { console.warn('Remote vehicle could not be shown', error); return }
    try {
      if (!this.seen?.(w.vehicle, w.turn) && !w.byArch) this.reveal(w.vehicle)
    } catch (error) { console.warn('Remote arrival effect failed', error) }
  }

  /** Everything still waiting is shown now (leaving the room, a world change). */
  flush(): void { for (const w of this.waiting.splice(0)) this.show(w) }
}
