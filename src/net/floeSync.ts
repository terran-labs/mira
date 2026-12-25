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
 * Handing over. A simulator that drives off a floe others are on sees its swing out (SEE_OUT), or goes on
 * until somebody new drives onto it: were it to fall silent mid swing, nobody would have the floe until its
 * claim had lapsed, everyone would work it out alone, and they would part by a metre at the rim. Then it lets
 * go out loud, with the record that says "level": the room gives the floe to the next who asks, and everyone
 * carries on from where they have it. When records just stop (paused, left, dropped), each follower simply
 * goes on integrating from the state it holds, so nothing jumps; whichever of them has a vehicle on the floe
 * starts sending, and the room takes the first once the old claim has lapsed. A floe nobody is on is
 * integrated by everyone alike from the same last state until it is level.
 *
 * What another player saw. Their vehicle stands on the floe as their screen had it, which is neither
 * how it lies here now nor how it lay here then. The records of the last second say how that was
 * (`followedBy`), whoever sent them, and nothing more need be said.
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
/** Records kept of each floe: a second and more, longer than anybody is shown late. */
const KEPT = 14
/** Seconds a simulator that has driven off goes on for while others are on the floe: its swing is over by then. */
const SEE_OUT = 4
/** Seconds a floe may have nobody on it before its last simulator, off it too, stops: one that springs back tosses vehicles. */
const TOSSED = 1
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
  /** How old player `id`'s word is when it gets here, seconds. */
  ageOf(id: number): number
}

/** One record of a floe, ours or heard. `fresh`: nothing before it leads up to it (a new simulator, or one back after a gap). */
interface Said { by: number; t: number; s: number[]; fresh: boolean }
interface Followed {
  by: number
  /** Room time the newest record was heard. */
  heard: number
}

/** The newest record no later than `t`, or the oldest. */
const inForce = (said: readonly Said[], t: number): number => { let k = said.length - 1; while (k > 0 && said[k].t > t) k--; return k }
/**
 * The record a follower goes on from at time `T`, when `k` is the newest it has heard: never back past the
 * first of that simulator's, since what came before was somebody else's, or before a gap.
 */
const followedFrom = (said: readonly Said[], k: number, T: number): number => { while (k > 0 && said[k].t > T && !said[k].fresh) k--; return k }
/**
 * Number `n` of the six a follower makes of the records at time `T`, from record `k` on: between two it
 * blends, past the last it carries on. `heard`: the last moment it had any word of.
 */
function read(said: readonly Said[], k: number, T: number, n: number, heard = Infinity): number {
  const a = said[k], b = k + 1 < said.length && said[k + 1].t <= heard ? said[k + 1] : undefined
  if (T <= a.t) return a.s[n]
  if (b && !b.fresh) return a.s[n] + (b.s[n] - a.s[n]) * Math.min(1, (T - a.t) / (b.t - a.t))
  // Past the newest record: along its rate, a short way.
  return n < 3 ? a.s[n] + a.s[n + 3] * Math.min(CARRY, T - a.t) : a.s[n]
}

export class FloeSync {
  private readonly followed = new Map<number, Followed>()
  /** Floes this client is sending: the room time of its last record, of its own vehicle's last step on it and of anybody else's, and how many others there were at most since. */
  private readonly sending = new Map<number, { last: number; on: number; company: number; others: number }>()
  /** The last records of each floe, oldest first. */
  private readonly said = new Map<number, Said[]>()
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
      // Level and still, or its simulator is off it and done: let go. Everyone's floe goes on from where it is.
      this.followed.delete(r.floe)
      return
    }
    let f = this.followed.get(r.floe)
    const fresh = !f || f.by !== r.id
    if (!f || fresh) this.followed.set(r.floe, f = { by: r.id, heard: 0 })
    f.heard = this.hooks.now()
    const said = this.said.get(r.floe)
    // Ours, begun as they began theirs: the room took theirs, and nobody ever saw ours.
    let begun = said?.length ?? 0
    while (begun > 0 && said![begun - 1].by === this.hooks.me() && said![begun - 1].t > r.t - FLOE_FOLLOW_FOR) begun--
    if (said?.[begun]?.fresh) said.length = begun
    // Out of order or repeated: keep the newest.
    if (!fresh && said?.length && r.t <= said[said.length - 1].t) return
    this.keep(r.floe, r.id, r.t, r.s, 0, fresh)
  }

  private keep(i: number, by: number, t: number, s: ArrayLike<number>, at: number, fresh: boolean): void {
    let said = this.said.get(i)
    if (!said) this.said.set(i, said = [])
    const row = said.length < KEPT ? { by, t, s: [0, 0, 0, 0, 0, 0], fresh } : said.shift()!
    row.by = by; row.t = t; row.fresh = fresh
    for (let k = 0; k < 6; k++) row.s[k] = s[at + k]
    said.push(row)
  }

  /** Forget everything: a new room, a new world, a dropped connection. */
  reset(): void { this.followed.clear(); this.sending.clear(); this.said.clear() }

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
    const f = this.followed.get(i), said = this.said.get(i)
    if (!f || !said?.length) return false
    const T = this.hooks.now() - this.hooks.delayOf(f.by)
    const from = followedFrom(said, said.length - 1, T)
    for (let k = 0; k < 6; k++) this.ease(state, at + k, read(said, from, T, k), outright)
    return true
  }

  private ease(state: Float64Array, at: number, to: number, outright: boolean): void {
    const cur = state[at]
    state[at] = Number.isFinite(cur) && !outright ? cur + (to - cur) * EASE : to
  }

  /**
   * One step at room time `t` of how floe `i` lay on player `who`'s own screen, from `state`, how it lay there
   * a step before (`outright`: nobody knows). `theirs`: they were the one sending its records, and it lay as
   * those say. `followed`: they followed it as `follow` does, late, whether another's records or ours, with only
   * those that had reached them. `none`: nobody was sending, so it lay everywhere alike, and `state` stays as
   * it is. Their word of us is taken to come as late as ours of them.
   */
  followedBy(i: number, who: number, t: number, state: Float64Array, at: number, outright: boolean): 'theirs' | 'followed' | 'none' {
    const said = this.said.get(i)
    if (!said?.length || !this.hooks.relayed()) return 'none'
    const { by } = said[inForce(said, t)]
    const from = by === this.hooks.me() ? who : by, theirs = by === who
    const T = theirs ? t : t - this.hooks.delayOf(from), heard = theirs ? Infinity : t - this.hooks.ageOf(from)
    let k = theirs ? inForce(said, T) : followedFrom(said, inForce(said, heard), T)
    // Nothing for longer than anybody follows: nobody sent, or whoever takes it over has just begun.
    if (T - said[k].t > FLOE_FOLLOW_FOR && !said[++k]) return 'none'
    for (let n = 0; n < 6; n++) this.ease(state, at + n, read(said, k, T, n, heard), outright || theirs)
    return theirs ? 'theirs' : 'followed'
  }

  /**
   * This client integrated floe `i` this step. `own`: a vehicle this client simulates stands on it.
   * `rest`: it is level and still. `others`: how many vehicles other clients simulate press on it. Sends
   * its record when this client is, or was, its simulator.
   */
  stepped(i: number, own: boolean, rest: boolean, state: Float64Array, at: number, others = 0): void {
    if (!this.hooks.relayed()) { this.sending.clear(); return }
    const now = this.hooks.now()
    let ours = this.sending.get(i)
    if (!own) {
      if (!ours) return
      // Was ours, and we are off it. Nobody on it: stop, it settles alike for everyone. Level, or its swing
      // seen out under somebody else, or somebody new on it: say once that we let go.
      if (rest || others > ours.others || now - ours.on > SEE_OUT || (!others && now - ours.company > TOSSED)) {
        this.sending.delete(i)
        if (rest || others) this.write(i, null, 0)
        return
      }
    }
    const fresh = !ours
    if (!ours) this.sending.set(i, ours = { last: -Infinity, on: now, company: -Infinity, others })
    if (own) { ours.on = now; ours.others = others }
    if (others) ours.company = now
    if (now - ours.last < SEND_EVERY) return
    ours.last = now
    this.write(i, state, at)
    this.keep(i, this.hooks.me(), now, state, at, fresh)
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
  followedBy: (...asked) => sync()?.followedBy(...asked) ?? 'none',
})
