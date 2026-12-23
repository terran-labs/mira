/**
 * Impacts push: where a bolt of energy ends, vehicles nearby are shoved away from it, with
 * some lift and spin. Nobody is harmed; firing Plasma Thunder into the ground under your
 * own vehicle throws it tumbling into the air.
 *
 * Who applies it. Every client already flies every shot from the same relayed launch, so
 * every client finds the same impact on its own; each then pushes only the vehicles it
 * simulates (its own, and the bots when it hosts). Nothing is pushed twice and no message is
 * needed. As with the Chaser's bump, a sender cannot make a push bigger: the pushed
 * vehicle's own client applies it, from this room's sliders, under the limits below.
 *
 * Cost: one pass over the vehicles in the room per impact, nothing per frame.
 */
import type { Game } from '../core/Game'
import type { RAPIER } from '../core/physics'
import { wrapDelta } from '../../shared/wrap'
import { BLAST_BUDGET, BLAST_MAX, BLAST_WINDOW, blastAllowed, blastSpec, type BlastKind, type BlastSpec } from './blastParams'

export type V3 = [number, number, number]

/** How much of the push reaches a body `distance` metres away: 1 at the centre, 0 at the radius, smooth between. */
export function blastFalloff(distance: number, radius: number): number {
  if (!Number.isFinite(distance) || !Number.isFinite(radius) || !(radius > 0) || !(distance < radius)) return 0
  const u = Math.max(0, distance) / radius
  const k = 1 - u * u
  return k * k
}

/**
 * The speed change for a body whose centre is `offset` from the blast, or null if it is out
 * of reach. It points away from the blast, tipped upward by `lift`; a body right on top of
 * the blast goes straight up.
 */
export function blastPush(offset: Readonly<V3>, spec: BlastSpec): V3 | null {
  const radius = spec.radius
  if (!Number.isFinite(radius) || !(radius > 0) || !Number.isFinite(spec.push) || !Number.isFinite(spec.lift)) return null
  const ox = offset[0], oy = offset[1], oz = offset[2]
  if (ox >= radius || ox <= -radius || oy >= radius || oy <= -radius || oz >= radius || oz <= -radius) return null
  const dSq = ox * ox + oy * oy + oz * oz
  const radiusSq = radius * radius
  if (!Number.isFinite(dSq) || dSq >= radiusSq) return null
  const k1 = 1 - dSq / radiusSq
  const speed = Math.min(BLAST_MAX, spec.push * k1 * k1)
  if (!(speed > 0)) return null
  let x = 0, y = 1, z = 0
  if (dSq > 1e-6) {
    const invD = 1 / Math.sqrt(dSq)
    x = ox * invD; y = oy * invD + spec.lift; z = oz * invD
    const nSq = x * x + y * y + z * z
    if (nSq > 1e-12) { const invN = 1 / Math.sqrt(nSq); x *= invN; y *= invN; z *= invN } else { x = 0; y = 1; z = 0 }
  }
  return [x * speed, y * speed, z * speed]
}

export interface BlastHooks {
  vehicleIds(): number[]
  bodyOf(id: number): RAPIER.RigidBody | undefined
  /** True if this client simulates the vehicle, so it may push it. */
  owns(id: number): boolean
  wrapSize(): number
  /** Push nearby springy flora and ripple ground cover when a blast goes off. */
  onFloraBlast?(at: { x: number; y: number; z: number }, radius: number, strength: number): void
}

/** How far from its centre, toward the blast, a vehicle is pushed: off centre, so it spins. */
const ARM = 0.6
/** Turn given with the push, radians a second for each metre a second of push. */
const SPIN = 0.2
const _impulse = { x: 0, y: 0, z: 0 }
const _point = { x: 0, y: 0, z: 0 }
const _angvel = { x: 0, y: 0, z: 0 }

export class Blast {
  /** Push already given to each vehicle inside the current window, m/s. */
  private readonly spent = new Map<number, { since: number; sum: number }>()
  /** Counts for automated checks. */
  stats = { blasts: 0, pushed: 0 }

  constructor(private readonly game: Game, private readonly hooks: BlastHooks) {}

  /** An impact of `kind` at `at`: push every vehicle in reach that this client simulates. */
  /**
   * A blast of `kind` at `at`. `share` scales its push and its reach: a Plasma Thunder skip is a
   * third of a detonation (about 5 m and a third of the shove).
   */
  at(kind: BlastKind, at: { x: number; y: number; z: number }, share = 1): void {
    if (!blastAllowed.value || !Number.isFinite(share) || !(share > 0)) return
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y) || !Number.isFinite(at.z)) return
    const full = blastSpec(kind)
    const radius = share === 1 ? full.radius : full.radius * share
    const pushMax = share === 1 ? full.push : full.push * share
    const lift = full.lift
    if (!(radius > 0) || !(pushMax > 0)) return
    const radiusSq = radius * radius
    const invRadiusSq = 1 / radiusSq
    this.stats.blasts++
    this.hooks.onFloraBlast?.(at, radius, pushMax)
    const size = this.hooks.wrapSize()
    const half = size * 0.5
    const ids = this.hooks.vehicleIds()
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]
      if (!this.hooks.owns(id)) continue
      const body = this.hooks.bodyOf(id)
      if (!body || (typeof body.isValid === 'function' && !body.isValid())) continue
      const p = body.translation()
      if (!Number.isFinite(p.x + p.y + p.z)) continue
      const oy = p.y - at.y
      if (oy >= radius || oy <= -radius) continue
      let ox = p.x - at.x
      if (size > 0 && (ox > half || ox < -half)) ox = wrapDelta(at.x, p.x, size)
      if (ox >= radius || ox <= -radius) continue
      let oz = p.z - at.z
      if (size > 0 && (oz > half || oz < -half)) oz = wrapDelta(at.z, p.z, size)
      if (oz >= radius || oz <= -radius) continue
      const dSq = ox * ox + oy * oy + oz * oz
      if (!Number.isFinite(dSq) || dSq >= radiusSq) continue
      const f = 1 - dSq * invRadiusSq
      const pushMag = Math.min(BLAST_MAX, pushMax * f * f)
      if (!(pushMag > 0)) continue
      const rawMass = body.mass()
      if (!Number.isFinite(rawMass) || !(rawMass > 0)) continue
      const k = this.allow(id, pushMag)
      if (!(k > 0)) continue
      let nx = 0, ny = 1, nz = 0
      let arm = 0
      if (dSq > 1e-6) {
        const d = Math.sqrt(dSq)
        const invD = 1 / d
        nx = ox * invD; ny = oy * invD + lift; nz = oz * invD
        const nSq = nx * nx + ny * ny + nz * nz
        if (nSq > 1e-12) { const invN = 1 / Math.sqrt(nSq); nx *= invN; ny *= invN; nz *= invN } else { nx = 0; ny = 1; nz = 0 }
        arm = d > ARM ? ARM * invD : 1
      }
      const m = rawMass * k * pushMag
      if (!Number.isFinite(m)) continue
      // Applied a little toward the blast from the centre of mass, so the lift turns the body.
      _impulse.x = nx * m; _impulse.y = ny * m; _impulse.z = nz * m
      _point.x = p.x - ox * arm; _point.y = p.y - oy * arm; _point.z = p.z - oz * arm
      if (!Number.isFinite(_impulse.x + _impulse.y + _impulse.z + _point.x + _point.y + _point.z)) continue
      body.applyImpulseAtPoint(_impulse, _point, true)
      // And a turn of its own, top away from the blast, so even a vehicle that holds itself
      // level (the hovercraft) tumbles, whatever the lift is set to.
      const flatSq = ox * ox + oz * oz
      let ax = 1, az = 0
      if (flatSq > 1e-6) {
        const invFlat = 1 / Math.sqrt(flatSq)
        ax = oz * invFlat; az = -ox * invFlat
      }
      const turn = pushMag * k * SPIN
      const w = body.angvel()
      const wx = Number.isFinite(w.x) ? w.x : 0
      const wy = Number.isFinite(w.y) ? w.y : 0
      const wz = Number.isFinite(w.z) ? w.z : 0
      _angvel.x = wx + ax * turn; _angvel.y = wy; _angvel.z = wz + az * turn
      if (Number.isFinite(_angvel.x + _angvel.y + _angvel.z)) {
        body.setAngvel(_angvel, true)
      }
      this.stats.pushed++
    }
  }

  /** Forget what has been spent: for a world change. */
  reset(): void {
    this.spent.clear()
  }

  /** The share of a push of `speed` this vehicle may still take in the current window, 0 to 1. */
  private allow(id: number, speed: number): number {
    const now = this.game.time
    let s = this.spent.get(id)
    if (!s) {
      s = { since: now, sum: 0 }
      this.spent.set(id, s)
    } else if (now - s.since > BLAST_WINDOW || now < s.since) {
      s.since = now
      s.sum = 0
    }
    const room = Math.max(0, BLAST_BUDGET - s.sum)
    const take = Math.min(speed, room)
    s.sum += take
    return speed > 0 ? take / speed : 0
  }
}
