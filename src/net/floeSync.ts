/**
 * Keeping an ice floe's lean the same for everyone in a room (issue #1019).
 *
 * A floe's drift is the room clock and needs nothing here. Its ride and lean under load are six
 * numbers (src/world/terrain/floes/tilt.ts), and one client simulates them: the one whose own
 * vehicle (or a bot it drives) is standing on the floe and whose record the room took first. It
 * sends the six numbers about ten times a second; the room relays them (server/room.ts, "Ice
 * floes"); every other client follows them instead of working the lean out itself.
 *
 * Why not let each client work it out: other players' vehicles are seen about a tenth of a second
 * late, which at the rim of a 60 m slab is up to 0.3 m of a vehicle sunk into the ice.
 *
 * A follower shows a floe as it was `delay` seconds ago, the same delay it shows that sender's
 * vehicle with, so the vehicle and the slab agree on every screen. Between two records it blends;
 * a little past the newest it carries on along the rates the record holds.
 *
 * Handing over. When records stop (the simulator drove off, left or dropped), each follower simply
 * carries on integrating from the state it holds, so nothing jumps; whichever of them has a vehicle
 * on the floe starts sending, and the room takes the first once the old claim has lapsed. A floe
 * nobody is on is integrated by everyone alike from the same last state until it is level.
 *
 * Without a room, or with one that does not relay floes, `mine` is always true and nothing is sent.
 */
import { FLOE_BYTES, decodeFloe, encodeFloe, type WireFloe } from '../../shared/protocol'
import type { FloeAuthority } from '../world/terrain/floes/Floes'

/** Seconds between records for one floe. */
const SEND_EVERY = 0.1
/** A follower carries a record forward along its rates no further than this, seconds. */
const CARRY = 0.15
/** With no record for this long the floe's simulator has let go, seconds: integrate it here again. */
export const FLOE_FOLLOW_FOR = 0.3
/** Share of the gap to a followed state closed each step: a late correction eases in, it never snaps. */
const EASE = 0.35
/** All six below this: level and still. */
const REST = 1e-3

export interface FloeSyncHooks {
  /** Room clock, seconds. */
  now(): number
  /** This client's id in the room (0 with none). */
  me(): number
  /** True while connected to a room that relays floe records. */
  relayed(): boolean
  send(bytes: Uint8Array): void
  /** The delay this client shows player `id`'s vehicle with, seconds. */
  delayOf(id: number): number
}

interface Followed {
  by: number
  /** Room time the newest record was heard. */
  heard: number
  /** The two newest records, older first; `n` of them are filled. */
  t0: number; s0: number[]
  t1: number; s1: number[]
  n: number
}

export class FloeSync {
  private readonly followed = new Map<number, Followed>()
  /** Floes this client is sending, with the room time of its last record. */
  private readonly sending = new Map<number, number>()
  private readonly out = new Uint8Array(FLOE_BYTES)
  private readonly record: WireFloe = { id: 0, floe: 0, t: 0, s: [0, 0, 0, 0, 0, 0] }

  constructor(private readonly hooks: FloeSyncHooks) {}

  /** A floe record arrived from the room. */
  receive(data: ArrayBuffer | Uint8Array): void {
    const r = decodeFloe(data)
    if (!r || r.id === this.hooks.me()) return
    // The room relays only a floe's one simulator, so hearing another's record means it is theirs.
    this.sending.delete(r.floe)
    if (r.s.every(v => Math.abs(v) < REST)) {
      // Level and still: let go. Everyone's floe settles from where it is.
      this.followed.delete(r.floe)
      return
    }
    let f = this.followed.get(r.floe)
    if (!f || f.by !== r.id) this.followed.set(r.floe, f = { by: r.id, heard: 0, t0: 0, s0: [0, 0, 0, 0, 0, 0], t1: 0, s1: [0, 0, 0, 0, 0, 0], n: 0 })
    // Out of order or repeated: keep the newest.
    if (f.n > 0 && r.t <= f.t1) { f.heard = this.hooks.now(); return }
    const older = f.s0
    f.t0 = f.t1; f.s0 = f.s1
    f.t1 = r.t; f.s1 = older
    for (let k = 0; k < 6; k++) f.s1[k] = r.s[k]
    f.n = Math.min(2, f.n + 1)
    f.heard = this.hooks.now()
  }

  /** Forget everything: a new room, a new world, a dropped connection. */
  reset(): void { this.followed.clear(); this.sending.clear() }

  /** True while another client's records for floe `i` are fresh. */
  following(i: number): boolean {
    const f = this.followed.get(i)
    if (!f) return false
    if (this.hooks.now() - f.heard > FLOE_FOLLOW_FOR || !this.hooks.relayed()) { this.followed.delete(i); return false }
    return true
  }

  // FloeAuthority ---------------------------------------------------------------------------

  /** May this client integrate floe `i` this step? Not while it follows another client's records. */
  mine(i: number): boolean { return !this.following(i) }

  /**
   * Floe `i` is followed: move `state`'s six numbers for it toward where its simulator had it
   * `delay` seconds ago, or, `outright`, all the way there. Returns false when there is nothing to follow.
   */
  follow(i: number, state: Float64Array, at: number, outright = false): boolean {
    const f = this.followed.get(i)
    if (!f || f.n === 0) return false
    const T = this.hooks.now() - this.hooks.delayOf(f.by)
    for (let k = 0; k < 6; k++) {
      let target: number
      if (f.n === 2 && T <= f.t1 && f.t1 > f.t0) {
        const u = Math.max(0, (T - f.t0) / (f.t1 - f.t0))
        target = f.s0[k] + (f.s1[k] - f.s0[k]) * u
      } else if (k < 3) {
        // Past the newest record: along its rate, a short way.
        target = f.s1[k] + f.s1[k + 3] * Math.min(CARRY, Math.max(0, T - f.t1))
      } else target = f.s1[k]
      const cur = state[at + k]
      state[at + k] = Number.isFinite(cur) && !outright ? cur + (target - cur) * EASE : target
    }
    return true
  }

  /**
   * This client integrated floe `i` this step. `own`: a vehicle this client simulates stands on it.
   * `rest`: it is level and still. Sends its record when this client is, or was, its simulator.
   */
  stepped(i: number, own: boolean, rest: boolean, state: Float64Array, at: number): void {
    if (!this.hooks.relayed()) { this.sending.clear(); return }
    const last = this.sending.get(i)
    if (!own) {
      if (last === undefined) return
      // Was ours, and we are off it. Level: say so once, so everyone lets it go. Still rocking with
      // somebody else on it: stop, and their client takes it over from the state it already holds.
      this.sending.delete(i)
      if (rest) this.write(i, null, 0)
      return
    }
    const now = this.hooks.now()
    if (last !== undefined && now - last < SEND_EVERY) return
    this.sending.set(i, now)
    this.write(i, state, at)
  }

  private write(i: number, state: Float64Array | null, at: number): void {
    const r = this.record
    r.floe = i; r.t = this.hooks.now()
    for (let k = 0; k < 6; k++) r.s[k] = state ? state[at + k] : 0
    this.hooks.send(encodeFloe(r, this.out))
  }
}

/**
 * What the floes ask of whoever works them out (Floes.authority), answered by the room's client once there
 * is one: alone, every floe is ours. Every argument goes on as it came.
 */
export const floeAuthority = (sync: () => FloeSync | undefined): FloeAuthority => ({
  mine: i => sync()?.mine(i) ?? true,
  follow: (...asked) => sync()?.follow(...asked) ?? false,
  stepped: (...said) => { sync()?.stepped(...said) },
})
