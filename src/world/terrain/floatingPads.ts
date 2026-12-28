/**
 * Lily pads and lotuses slide out of a vehicle's way (issue 1011).
 *
 * The owner, 24 December 2026: "The lily pads should smoothly move around when vehicles get close
 * to them, rather than just being run directly over."
 *
 * A pad looks `padNotice` seconds down each hull's path and leaves it sideways, so the water is open
 * before the bow arrives. It then drifts home. It never leaves the water it was measured to have
 * round it (shore, trunks, rocks), and never crosses another pad.
 *
 * A vehicle is only a box, a pose, a speed and how far its air presses (issue 498), never a kind.
 * Every client steps the same rule from the vehicles it already has, so no message is sent.
 *
 * Resting pads cost nothing: a step looks up the grid cells round each vehicle and the pads already
 * moving, and no other. `looked` counts them. Plain numbers here: no three.js and no Rapier.
 */
import { PAD_REACH_MOST, padHullGap, padNotice, padReturn, padStemReach } from '../../../shared/padParams'
import { wrapDelta } from '../../../shared/wrap'

/** A vehicle as a pad feels it. */
export interface PadMover {
  x: number; z: number
  /** The lowest and highest its hull reaches, world metres. */
  bottom: number; top: number
  vx: number; vz: number
  /** Heading on the level, a unit vector. */
  fx: number; fz: number
  halfLength: number; halfWidth: number
  /** Metres its cushion or downwash presses the water past its hull's edge; 0 for none. */
  air: number
}

export interface Pad {
  /** Where its stem is rooted, world metres. */
  readonly x: number; readonly z: number; readonly radius: number
  /** Offset from the root, metres, and its rate. */
  ox: number; oz: number; vx: number; vz: number
  /** Turn from its planted yaw, radians, and its rate. */
  turn: number; spin: number
  /** 0..1: how far a hull it could not get clear of presses it under. */
  sink: number
  /** Open water round it in `WAYS` directions, metres; measured when a hull first comes near. */
  room?: Float32Array
  /** The water's height when that was measured. */
  level: number
  /** Pads it could ever meet, and how near their middles may come. */
  near?: { pad: Pad; apart: number }[]
  /** Which way it is leaving a hull's path: -1 left, 1 right, 0 not leaving. */
  side: number
  /** Where it was before this step. */
  px: number; pz: number
  moving: boolean
}

export const newPad = (x: number, z: number, radius: number): Pad => ({
  x, z, radius, ox: 0, oz: 0, vx: 0, vz: 0, turn: 0, spin: 0, sink: 0, level: NaN, side: 0, px: 0, pz: 0, moving: false,
})

export interface PadWater {
  /** The settled surface at a place; not finite where there is none. */
  level(x: number, z: number): number
  /** Whether a pad's rim floats clear of the bed at a point of the water at height `level`. */
  afloat(x: number, z: number, level: number): boolean
  /** Whether a trunk, rock or building stands within a pad of this radius. */
  taken(x: number, z: number, radius: number): boolean
}

const CELL = 32
const WAYS = 16
const REST = 0.004
/** The farthest down a hull's path a pad looks, metres. */
const LOOK_MOST = 40
/** The fastest a pad is pushed, metres a second, and how quickly it takes up a push, 1 / s. */
const PUSH_MOST = 6, PRESS = 7
/** The fastest it may move with its neighbours' nudges added. Anything more would be seen as a jump. */
const MOVE_MOST = 8
/** Metres past clear at which a pad still waits for a hull beside it, so it does not tremble there. */
const WAIT = 0.4
/** A hull this far above the water presses nothing; one on air presses up to `AIR_REACH`, fading. */
const DRAFT = 0.6, AIR_REACH = 6
const TURN_MOST = 1.1

export class FloatingPads {
  private readonly cells = new Map<number, Pad[]>()
  private side = 1
  private moving: Pad[] = []
  private widest = 0
  /** One pad's water is measured a step, for all vehicles together. */
  private surveyed = false
  /** Pads looked at in the last step: 0 with no vehicle near water that has pads. */
  looked = 0

  /** Every pad, resting or not. */
  all: readonly Pad[] = []

  constructor(private size: number, private readonly water: PadWater) { this.setPads(size, []) }

  setPads(size: number, pads: readonly Pad[]): void {
    // A size of 0 would put every place in cell Infinity, and a walk over cells would never end.
    this.size = size > 0 ? size : CELL
    this.side = Math.max(1, Math.round(this.size / CELL))
    this.all = pads
    this.moving = []
    this.widest = 0
    this.cells.clear()
    for (const pad of pads) {
      this.widest = Math.max(this.widest, pad.radius)
      const key = this.key(this.cell(pad.x), this.cell(pad.z)), list = this.cells.get(key)
      if (list) list.push(pad)
      else this.cells.set(key, [pad])
    }
  }

  get movingCount(): number { return this.moving.length }

  private cell(v: number) { return Math.floor((v + this.size / 2) / (this.size / this.side)) }
  private key(cx: number, cz: number) {
    const n = this.side
    return ((cz % n + n) % n) * n + (cx % n + n) % n
  }

  private forEachNear(x: number, z: number, reach: number, visit: (pad: Pad) => void): void {
    const n = this.side
    let x0 = this.cell(x - reach), x1 = this.cell(x + reach), z0 = this.cell(z - reach), z1 = this.cell(z + reach)
    if (x1 - x0 >= n) { x0 = 0; x1 = n - 1 }
    if (z1 - z0 >= n) { z0 = 0; z1 = n - 1 }
    for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) {
      const list = this.cells.get(this.key(cx, cz))
      if (list) for (const pad of list) visit(pad)
    }
  }

  /** Measure the open water round a pad and find the pads it could meet. */
  private survey(pad: Pad): void {
    const most = PAD_REACH_MOST, room = new Float32Array(WAYS), raw = new Float32Array(WAYS)
    const level = pad.level = this.water.level(pad.x, pad.z), rim = pad.radius * 1.06 + 0.05
    this.surveyed = true
    for (let k = 0; k < WAYS; k++) {
      const way = k * 2 * Math.PI / WAYS, c = Math.cos(way), s = Math.sin(way)
      // Only the leading half of the rim is new water; what lies behind it was tried a step before.
      const clear = (r: number) => {
        const x = pad.x + c * r, z = pad.z + s * r
        for (let j = -3; j <= 3; j++) {
          const a = way + j * Math.PI / 6
          if (!this.water.afloat(x + Math.cos(a) * rim, z + Math.sin(a) * rim, level)) return false
        }
        return !this.water.taken(x, z, pad.radius)
      }
      let r = 0
      while (r < most && clear(r + 0.5)) r += 0.5
      raw[k] = r
    }
    // The least of three neighbours, so the line drawn between two directions never passes a blocked one.
    for (let k = 0; k < WAYS; k++) room[k] = Math.min(raw[(k + WAYS - 1) % WAYS], raw[k], raw[(k + 1) % WAYS])
    pad.room = room
    if (pad.near) return
    const near: NonNullable<Pad['near']> = pad.near = []
    this.forEachNear(pad.x, pad.z, most * 2 + pad.radius + this.widest, other => {
      if (other === pad) return
      const home = Math.hypot(wrapDelta(pad.x, other.x, this.size), wrapDelta(pad.z, other.z, this.size))
      if (home < most * 2 + pad.radius + other.radius) near.push({ pad: other, apart: Math.min(home, pad.radius + other.radius) })
    })
  }

  /** How far a pad may slide towards (dx, dz), metres. */
  private roomTowards(pad: Pad, dx: number, dz: number): number {
    if (!pad.room) return 0
    const at = (Math.atan2(dz, dx) / (2 * Math.PI) + 1) % 1 * WAYS, k = Math.floor(at) % WAYS, t = at - Math.floor(at)
    return Math.min(padStemReach.value, pad.room[k] * (1 - t) + pad.room[(k + 1) % WAYS] * t)
  }

  private hold(pad: Pad): void {
    const d = Math.hypot(pad.ox, pad.oz)
    if (d < 1e-6) return
    const room = this.roomTowards(pad, pad.ox, pad.oz)
    if (d <= room) return
    const ux = pad.ox / d, uz = pad.oz / d, out = pad.vx * ux + pad.vz * uz
    pad.ox = ux * room; pad.oz = uz * room
    if (out > 0) { pad.vx -= ux * out; pad.vz -= uz * out }
  }

  private wake(pad: Pad): void {
    if (pad.moving) return
    pad.moving = true
    this.moving.push(pad)
  }

  private wantX = 0
  private wantZ = 0
  private twist = 0
  private under = 0

  /** Add what one hull asks of a pad. Returns whether it holds the pad off its root. */
  private press(pad: Pad, m: PadMover, first: boolean): boolean {
    const dx = wrapDelta(m.x, pad.x, this.size) + pad.ox, dz = wrapDelta(m.z, pad.z, this.size) + pad.oz
    const over = m.bottom - pad.level
    // Too high, or gone under: a submarine passes beneath without parting the surface.
    if (!(over <= (m.air > 0 ? AIR_REACH : DRAFT)) || m.top < pad.level - 0.3) return false
    const air = m.air * Math.min(1, Math.max(0, 1 - over / AIR_REACH))
    const speed = Math.hypot(m.vx, m.vz)
    // Along its path when it moves, so a drift or a reverse parts the water it will cross; else its heading.
    const way = m.vx * m.fx + m.vz * m.fz < 0 ? -1 : 1
    const ux = speed > 1 ? m.vx / speed : m.fx * way, uz = speed > 1 ? m.vz / speed : m.fz * way
    const c = Math.abs(ux * m.fx + uz * m.fz), s = Math.abs(ux * m.fz - uz * m.fx)
    const long = c * m.halfLength + s * m.halfWidth + air, wide = c * m.halfWidth + s * m.halfLength + air
    const along = dx * ux + dz * uz, across = dx * uz - dz * ux
    if (along < -long - pad.radius) return false
    const lead = along - long - pad.radius
    const eta = lead <= padHullGap.value ? 0 : speed > 0.3 ? lead / speed : Infinity
    const clear = wide + padHullGap.value + pad.radius
    if (eta > padNotice.value || lead > LOOK_MOST || Math.abs(across) > clear + WAIT) return false
    const natural = Math.sign(across) || (Math.floor(pad.x * 7 + pad.z * 13) % 2 ? 1 : -1)
    let side = natural
    if (first && eta > 0) {
      if (!pad.side) {
        pad.side = natural
        // Penned in by the shore on that side: go round by the other while there is time.
        const root = across - (pad.ox * uz - pad.oz * ux)
        const got = (way: number) => way * root + this.roomTowards(pad, uz * way, -ux * way)
        if (got(natural) < clear && got(-natural) > got(natural) + 0.2 && Math.abs(across) < clear * 0.5) pad.side = -natural
      }
      side = pad.side
    }
    const short = clear - side * across
    if (short < -WAIT) return false
    if (short > 0) {
      const push = Math.min(PUSH_MOST, short / Math.max(0.25, eta * 0.55))
      this.wantX += uz * side * push; this.wantZ -= ux * side * push
      this.twist += side * Math.min(speed, 8) * 0.3 / Math.max(0.5, pad.radius)
      const covered = wide + pad.radius - Math.abs(across)
      if (Math.abs(along) < long + pad.radius * 0.5 && covered > 0) this.under = Math.max(this.under, Math.min(1, covered / pad.radius))
    }
    return true
  }

  /** Advance every pad a vehicle asks to move, or not yet home, by `dt` seconds. Returns whether any is moving. */
  step(dt: number, movers: readonly PadMover[]): boolean {
    this.looked = 0
    // Every world steps its plants, and most have no lily pads.
    if (!this.all.length) return false
    if (!(dt > 0) || !Number.isFinite(dt)) return this.moving.length > 0
    const step = Math.min(dt, 1 / 20)
    this.surveyed = false
    if (padHullGap.value > 0) for (const m of movers) {
      const speed = Math.hypot(m.vx, m.vz)
      if (!Number.isFinite(m.x + m.z + speed + m.bottom + m.top)) continue
      const reach = Math.min(LOOK_MOST, speed * padNotice.value) + m.halfLength + m.halfWidth + m.air + 2 * this.widest + 2
      this.forEachNear(m.x, m.z, reach + 8, pad => {
        this.looked++
        if (pad.moving) return
        const dx = wrapDelta(m.x, pad.x, this.size), dz = wrapDelta(m.z, pad.z, this.size)
        if (dx * dx + dz * dz > (reach + 8) ** 2) return
        const level = this.water.level(pad.x, pad.z)
        if (!pad.room || Number.isFinite(level) && !(Math.abs(level - pad.level) <= 0.05)) {
          // One a step, the player's own vehicle first; the 8 m beyond what it can press is the time to get through a cove.
          if (this.surveyed) return
          this.survey(pad)
        }
        if (this.press(pad, m, true)) this.wake(pad)
        else pad.side = 0
      })
    }
    this.wantX = this.wantZ = this.twist = this.under = 0
    // Home on a critically damped spring: it eases back and does not swing past.
    const omega = 4 / padReturn.value, damp = 2 * omega
    // The list grows while it is walked: a pad pushed into a resting neighbour wakes it.
    const moving = this.moving
    this.looked += moving.length
    for (const pad of moving) {
      pad.px = pad.ox; pad.pz = pad.oz
      this.wantX = this.wantZ = this.twist = this.under = 0
      let held = false
      if (padHullGap.value > 0) for (const m of movers) {
        if (Number.isFinite(m.x + m.z + m.vx + m.vz + m.bottom + m.top) && this.press(pad, m, !held)) held = true
      }
      if (held) {
        const take = Math.min(1, PRESS * step), pace = Math.hypot(this.wantX, this.wantZ), cut = pace > PUSH_MOST ? PUSH_MOST / pace : 1
        pad.vx += (this.wantX * cut - pad.vx) * take; pad.vz += (this.wantZ * cut - pad.vz) * take
      } else {
        pad.side = 0
        pad.vx -= (omega * omega * pad.ox + damp * pad.vx) * step
        pad.vz -= (omega * omega * pad.oz + damp * pad.vz) * step
      }
      pad.ox += pad.vx * step; pad.oz += pad.vz * step
      pad.spin += (this.twist - omega * omega * pad.turn - damp * pad.spin) * step
      pad.turn = Math.max(-TURN_MOST, Math.min(TURN_MOST, pad.turn + pad.spin * step))
      pad.sink += (this.under - pad.sink) * Math.min(1, 6 * step)
      this.hold(pad)
    }
    this.part(MOVE_MOST * step)
    // Asleep once home and still, and then exactly home.
    let kept = 0
    for (const pad of moving) {
      const still = !pad.side && Math.abs(pad.ox) + Math.abs(pad.oz) + Math.abs(pad.turn) + pad.sink < REST
        && Math.abs(pad.vx) + Math.abs(pad.vz) + Math.abs(pad.spin) < REST
      if (still || !Number.isFinite(pad.ox + pad.oz + pad.vx + pad.vz + pad.turn + pad.spin + pad.sink)) {
        pad.ox = pad.oz = pad.px = pad.pz = pad.vx = pad.vz = pad.turn = pad.spin = pad.sink = pad.side = 0
        pad.moving = false
      } else moving[kept++] = pad
    }
    moving.length = kept
    return kept > 0
  }

  /** Metres two pads overlap, with the line between them left in `ux`, `uz`. */
  private ux = 1
  private uz = 0
  private overlap(a: Pad, b: Pad, apart: number): number {
    const dx = wrapDelta(a.x, b.x, this.size) + b.ox - a.ox, dz = wrapDelta(a.z, b.z, this.size) + b.oz - a.oz
    if (Math.abs(dx) >= apart || Math.abs(dz) >= apart) return 0
    const d = Math.hypot(dx, dz)
    this.ux = d > 1e-4 ? dx / d : 1; this.uz = d > 1e-4 ? dz / d : 0
    return Math.max(0, apart - d)
  }

  /** Pads nudge one another aside. Any pair still crossing after that stays where it was, which was clear. */
  private part(most: number): void {
    const moving = this.moving
    for (let pass = 0; pass < 4; pass++) for (const a of moving) {
      for (const { pad: b, apart } of a.near!) {
        const deep = this.overlap(a, b, apart)
        if (deep <= 0) continue
        if (!b.room) {
          // Not measured yet, and one was this step: it stays, and the other gives all the way.
          if (this.surveyed) {
            a.ox -= this.ux * deep; a.oz -= this.uz * deep
            this.hold(a)
            continue
          }
          const { ux, uz } = this
          this.survey(b)
          this.ux = ux; this.uz = uz
        }
        if (!b.moving) {
          b.px = b.ox; b.pz = b.oz
          this.wake(b)
        }
        const { ux, uz } = this, half = deep / 2, closing = ((a.vx - b.vx) * ux + (a.vz - b.vz) * uz) / 2
        a.ox -= ux * half; a.oz -= uz * half; b.ox += ux * half; b.oz += uz * half
        if (closing > 0) { a.vx -= ux * closing; a.vz -= uz * closing; b.vx += ux * closing; b.vz += uz * closing }
        this.hold(a); this.hold(b)
      }
    }
    const back = (pad: Pad) => {
      if (pad.ox === pad.px && pad.oz === pad.pz) return false
      pad.ox = pad.px; pad.oz = pad.pz; pad.vx *= 0.5; pad.vz *= 0.5
      return true
    }
    // Pushed along a shore, a pad can turn from where it has room to where it has none, and be pulled in at once.
    for (const pad of moving) {
      if (Math.hypot(pad.ox - pad.px, pad.oz - pad.pz) <= most) continue
      // Unless it was already out too far, as when the reach is turned down: then it must come in.
      if (Math.hypot(pad.px, pad.pz) <= this.roomTowards(pad, pad.px, pad.pz) + 1e-3) back(pad)
    }
    for (let again = true; again;) {
      again = false
      for (const a of moving) for (const { pad: b, apart } of a.near!) {
        if (this.overlap(a, b, apart) <= 1e-3) continue
        const one = back(a), two = back(b)
        again ||= one || two
      }
    }
  }
}
