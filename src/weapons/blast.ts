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
  if (!(radius > 0) || !(distance < radius)) return 0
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
  if (!(spec.radius > 0)) return null
  const dSq = offset[0] * offset[0] + offset[1] * offset[1] + offset[2] * offset[2]
  if (!Number.isFinite(dSq) || dSq >= spec.radius * spec.radius) return null
  const d = Math.sqrt(dSq)
  const k = blastFalloff(d, spec.radius)
  const speed = Math.min(BLAST_MAX, spec.push * k)
  if (!(speed > 0)) return null
  let x = 0, y = 1, z = 0
  if (d > 1e-3) {
    const invD = 1 / d
    x = offset[0] * invD; y = offset[1] * invD + spec.lift; z = offset[2] * invD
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
    if (!blastAllowed.value || !(share > 0)) return
    const full = blastSpec(kind)
    const radius = share === 1 ? full.radius : full.radius * share
    const pushMax = share === 1 ? full.push : full.push * share
    const lift = full.lift
    if (!(radius > 0) || !(pushMax > 0)) return
    const radiusSq = radius * radius
    const invRadius = 1 / radius
    this.stats.blasts++
    const size = this.hooks.wrapSize()
    for (const id of this.hooks.vehicleIds()) {
      if (!this.hooks.owns(id)) continue
      const body = this.hooks.bodyOf(id)
      if (!body) continue
      const p = body.translation()
      const ox = size > 0 ? wrapDelta(at.x, p.x, size) : p.x - at.x
      const oy = p.y - at.y
      const oz = size > 0 ? wrapDelta(at.z, p.z, size) : p.z - at.z
      const dSq = ox * ox + oy * oy + oz * oz
      if (!Number.isFinite(dSq) || dSq >= radiusSq) continue
      const d = Math.sqrt(dSq)
      const u = d * invRadius
      const f = 1 - u * u
      const pushMag = Math.min(BLAST_MAX, pushMax * f * f)
      if (!(pushMag > 0)) continue
      const k = this.allow(id, pushMag)
      if (!(k > 0)) continue
      let nx = 0, ny = 1, nz = 0
      if (d > 1e-3) {
        const invD = 1 / d
        nx = ox * invD; ny = oy * invD + lift; nz = oz * invD
        const nSq = nx * nx + ny * ny + nz * nz
        if (nSq > 1e-12) { const invN = 1 / Math.sqrt(nSq); nx *= invN; ny *= invN; nz *= invN } else { nx = 0; ny = 1; nz = 0 }
      }
      const m = body.mass() * k * pushMag
      // Applied a little toward the blast from the centre of mass, so the lift turns the body.
      const arm = d > 1e-3 ? Math.min(ARM, d) / d : 0
      _impulse.x = nx * m; _impulse.y = ny * m; _impulse.z = nz * m
      _point.x = p.x - ox * arm; _point.y = p.y - oy * arm; _point.z = p.z - oz * arm
      body.applyImpulseAtPoint(_impulse, _point, true)
      // And a turn of its own, top away from the blast, so even a vehicle that holds itself
      // level (the hovercraft) tumbles, whatever the lift is set to.
      const flat = Math.sqrt(ox * ox + oz * oz)
      const ax = flat > 1e-3 ? oz / flat : 1, az = flat > 1e-3 ? -ox / flat : 0
      const turn = pushMag * k * SPIN
      const w = body.angvel()
      _angvel.x = w.x + ax * turn; _angvel.y = w.y; _angvel.z = w.z + az * turn
      body.setAngvel(_angvel, true)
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
    if (!s || now - s.since > BLAST_WINDOW || now < s.since) this.spent.set(id, s = { since: now, sum: 0 })
    const room = Math.max(0, BLAST_BUDGET - s.sum)
    const take = Math.min(speed, room)
    s.sum += take
    return speed > 0 ? take / speed : 0
  }
}
