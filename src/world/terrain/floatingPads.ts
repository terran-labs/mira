/**
 * Floating plants move out of a vehicle's way (issue 1011).
 *
 * The owner, 24 December 2026: "The lily pads should smoothly move around when vehicles get close
 * to them, rather than just being run directly over."
 *
 * A pad was a fixed instance with a sensor under it: a hull drove through and the pad tipped about
 * its middle. Here each pad near a vehicle carries a level offset from where its stem is rooted, a
 * turn, and their rates. It is pushed off the hull's footprint and ahead of its bow, turned by a
 * glancing pass, held within its stem's reach, kept from overlapping its neighbours, and eased home
 * once the water is left alone.
 *
 * On the processor, a pad at a time, and not in a vertex stage: pads must not overlap one another,
 * which needs each pad's neighbours, and their instance matrices are already written here.
 *
 * It reads a vehicle only by generic measures (the house rule on liquid effects, issue 498): the
 * box its colliders fill, where it is, how fast it goes, and whether it rides on a cushion or a
 * downwash. Never its kind. The same pads and the same rule on every client, driven by the
 * vehicles that client already has, so two players see the same parting without a message sent.
 *
 * Plain numbers: no three.js and no Rapier here.
 */
import { defineParam } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'

/** How far a pad may slide from its stem's root, as a share of its own radius. */
export const padStemReach = defineParam({
  id: 'world.padStemReach', label: 'Floating pads: slide allowed, in pad radii', group: 'World', scope: 'world',
  default: 1.3, min: 0, max: 3, step: 0.05,
})
/** Metres of water kept between a pad's rim and a hull at rest. 0 turns the parting off. */
export const padHullGap = defineParam({
  id: 'world.padHullGap', label: 'Floating pads: room kept round a hull (metres)', group: 'World', scope: 'world',
  default: 0.3, min: 0, max: 1.5, step: 0.05,
})
/** Seconds a pad takes to drift most of the way home once nothing pushes it. */
export const padReturn = defineParam({
  id: 'world.padReturn', label: 'Floating pads: time to drift home (seconds)', group: 'World', scope: 'world',
  default: 1.6, min: 0.3, max: 6, step: 0.1,
})

/** A vehicle as a pad feels it. */
export interface PadMover {
  x: number; z: number
  /** The lowest its hull reaches, world metres. */
  bottom: number
  vx: number; vz: number
  /** Heading on the level, a unit vector. */
  fx: number; fz: number
  halfLength: number; halfWidth: number
  /** Metres its cushion or downwash presses the water past its hull's edge; 0 for none. */
  air: number
}

export interface Pad {
  /** Where its stem is rooted, world metres. */
  x: number; z: number
  radius: number
  /** Offset from the root, metres, and its rate. */
  ox: number; oz: number; vx: number; vz: number
  /** Turn from its planted yaw, radians, and its rate. */
  turn: number; spin: number
  /** 0..1: how far it is pressed under by a hull it could not get clear of. */
  sink: number
}

export const newPad = (x: number, z: number, radius: number): Pad =>
  ({ x, z, radius, ox: 0, oz: 0, vx: 0, vz: 0, turn: 0, spin: 0, sink: 0 })

/** A pad is at rest below these: metres, metres a second, radians. */
const REST = 0.002
/** Metres from a hull's edge inside which a pad is simulated. */
const WAKE = 14
/** How fast a pad takes up a hull's push, 1 / s. */
const PRESS = 9
/** A hull higher than this above the water presses nothing, unless it rides on air. */
const DRAFT = 0.6
/** Metres above the water up to which a cushion or downwash still presses it. */
const AIR_REACH = 6
/** The most a pad turns from its planted yaw, radians. */
const TURN_MOST = 1.1

export class FloatingPads {
  private pads: readonly Pad[] = []
  private readonly active: Pad[] = []

  constructor(private size: number) {}

  setPads(size: number, pads: readonly Pad[]): void {
    this.size = size
    this.pads = pads
    this.active.length = 0
  }

  get activeCount(): number { return this.active.length }

  /**
   * Advance every pad near a mover, or not yet home, by `dt` seconds. `water` is the surface's
   * height. Returns whether any pad is away from rest.
   */
  step(dt: number, movers: readonly PadMover[], water: (x: number, z: number) => number): boolean {
    const active = this.active
    active.length = 0
    if (!(dt > 0) || !Number.isFinite(dt)) return false
    const size = this.size, gap = padHullGap.value
    const step = Math.min(dt, 1 / 20)
    // The spring home is critically damped: it eases back and does not swing past.
    const omega = 3 / Math.max(0.3, padReturn.value), damp = 2 * omega
    for (const pad of this.pads) {
      let near = Math.abs(pad.ox) + Math.abs(pad.oz) + Math.abs(pad.turn) > REST
        || Math.abs(pad.vx) + Math.abs(pad.vz) + Math.abs(pad.spin) > REST || pad.sink > REST
      let ax = 0, az = 0, torque = 0, under = 0
      if (gap > 0) for (const m of movers) {
        if (!Number.isFinite(m.x + m.z + m.vx + m.vz + m.fx + m.fz)) continue
        const px = pad.x + pad.ox, pz = pad.z + pad.oz
        const dx = size > 0 ? wrapDelta(m.x, px, size) : px - m.x
        const dz = size > 0 ? wrapDelta(m.z, pz, size) : pz - m.z
        const range = WAKE + m.halfLength + pad.radius
        if (dx * dx + dz * dz > range * range) continue
        near = true
        // A hull well above the water presses nothing, unless it rides on air, and that fades with height.
        const over = m.bottom - water(px, pz)
        if (over > DRAFT && (!(m.air > 0) || over > AIR_REACH)) continue
        const air = m.air > 0 ? m.air * Math.max(0, 1 - Math.max(0, over) / AIR_REACH) : 0
        const speed = Math.hypot(m.vx, m.vz)
        // The pad's middle in the hull's frame: `along` its heading, `across` to its right.
        const along = dx * m.fx + dz * m.fz, across = dx * m.fz - dz * m.fx
        // A moving hull pushes a bow wave ahead of it; one on air presses a wider ring.
        const bow = Math.min(2.5, speed * 0.12)
        const halfL = m.halfLength + air, halfW = m.halfWidth + air
        const ahead = along * (m.vx * m.fx + m.vz * m.fz) > 0 ? bow : 0
        const ex = Math.abs(across) - halfW, ez = Math.abs(along) - halfL - ahead
        const keep = pad.radius + gap
        // Outside the footprint: the nearest point of its edge. Inside: out through the nearer side,
        // sideways when it is a toss-up, so a pad under the bow slides off to one side.
        let nx: number, nz: number, clear: number
        if (ex > 0 || ez > 0) {
          const cx = Math.max(ex, 0) * Math.sign(across || 1), cz = Math.max(ez, 0) * Math.sign(along || 1)
          clear = Math.hypot(cx, cz)
          nx = cx / clear; nz = cz / clear
        } else if (ex >= ez - 0.5) {
          clear = ex; nx = Math.sign(across || (pad.x * 7.3 + pad.z * 3.1) % 2 - 1 || 1); nz = 0
        } else {
          clear = ez; nx = 0; nz = Math.sign(along || 1)
        }
        const press = keep - clear
        if (press <= 0) continue
        // Back to the world's axes: across is (fz, -fx), along is (fx, fz).
        const wx = nx * m.fz + nz * m.fx, wz = -nx * m.fx + nz * m.fz
        // Fast enough to open the gap, and no slower than the hull closes on it.
        const closing = Math.max(0, m.vx * wx + m.vz * wz)
        const want = Math.min(12, press * 4 + closing)
        const have = pad.vx * wx + pad.vz * wz
        if (want > have) { ax += wx * (want - have) * PRESS; az += wz * (want - have) * PRESS }
        // A glancing pass turns it: the hull's slide along its rim, as a share of its radius.
        const slide = m.vx * -wz + m.vz * wx
        torque += slide * Math.min(1, press / keep) * 0.9 / Math.max(0.5, pad.radius)
        // Still under the hull at its stem's reach: it is pressed under instead.
        if (clear < -pad.radius * 0.5) under = 1
      }
      if (!near) continue
      active.push(pad)
      ax += -omega * omega * pad.ox - damp * pad.vx
      az += -omega * omega * pad.oz - damp * pad.vz
      pad.vx += ax * step; pad.vz += az * step
      pad.ox += pad.vx * step; pad.oz += pad.vz * step
      pad.spin += (torque - omega * omega * pad.turn - damp * pad.spin) * step
      pad.turn = Math.max(-TURN_MOST, Math.min(TURN_MOST, pad.turn + pad.spin * step))
      pad.sink += (under - pad.sink) * Math.min(1, 6 * step)
      this.tether(pad)
      if (!Number.isFinite(pad.ox + pad.oz + pad.vx + pad.vz + pad.turn + pad.spin + pad.sink)) {
        pad.ox = pad.oz = pad.vx = pad.vz = pad.turn = pad.spin = pad.sink = 0
      }
    }
    // Pads nudge one another and never overlap: two passes of pushing each overlapping pair apart.
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) {
        const a = active[i], b = active[j]
        let dx = (b.x + b.ox) - (a.x + a.ox), dz = (b.z + b.oz) - (a.z + a.oz)
        if (size > 0) { dx = wrapDelta(a.x + a.ox, b.x + b.ox, size); dz = wrapDelta(a.z + a.oz, b.z + b.oz, size) }
        const room = a.radius + b.radius
        if (Math.abs(dx) >= room || Math.abs(dz) >= room) continue
        const d = Math.hypot(dx, dz)
        if (d >= room) continue
        // Exactly one on the other: part them along a line fixed by their order.
        const ux = d > 1e-4 ? dx / d : 1, uz = d > 1e-4 ? dz / d : 0
        const half = (room - d) * 0.5
        a.ox -= ux * half; a.oz -= uz * half; b.ox += ux * half; b.oz += uz * half
        // They leave together: neither keeps a speed into the other.
        const closing = (a.vx - b.vx) * ux + (a.vz - b.vz) * uz
        if (closing > 0) { a.vx -= ux * closing * 0.5; a.vz -= uz * closing * 0.5; b.vx += ux * closing * 0.5; b.vz += uz * closing * 0.5 }
        this.tether(a); this.tether(b)
      }
    }
    return active.length > 0
  }

  /** Hold a pad within its stem's reach, and stop it straining outward once it is there. */
  private tether(pad: Pad): void {
    const reach = pad.radius * padStemReach.value
    const d = Math.hypot(pad.ox, pad.oz)
    if (d <= reach || d < 1e-6) return
    const ux = pad.ox / d, uz = pad.oz / d
    pad.ox = ux * reach; pad.oz = uz * reach
    const out = pad.vx * ux + pad.vz * uz
    if (out > 0) { pad.vx -= ux * out; pad.vz -= uz * out }
  }
}
