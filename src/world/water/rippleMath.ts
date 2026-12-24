/** Pure window and bounded disturbance bookkeeping, shared with tests. */
export function snappedOrigin(x: number, z: number, cells = 256, metres = 128) {
  const cell = metres / cells
  return { x: Math.floor(x / cell) * cell - metres / 2, z: Math.floor(z / cell) * cell - metres / 2 }
}
export function windowShift(old: {x:number;z:number}, next: {x:number;z:number}, cell: number) {
  return { x: Math.round((next.x-old.x)/cell), z: Math.round((next.z-old.z)/cell) }
}
/** Largest strength one disturbance may carry, either way. */
export const RIPPLE_STRENGTH_MAX = 4
export interface Disturbance { x:number; z:number; radius:number; strength:number; hullWake:boolean }
export class DisturbanceQueue {
  readonly events: Disturbance[] = []
  push(x:number,z:number,radius:number,strength:number,hullWake=false) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || !Number.isFinite(strength) || radius <= 0) return
    if (this.events.length >= 32) this.events.shift()
    const clamped = strength > RIPPLE_STRENGTH_MAX ? RIPPLE_STRENGTH_MAX : strength < -RIPPLE_STRENGTH_MAX ? -RIPPLE_STRENGTH_MAX : strength
    this.events.push({x,z,radius,hullWake,strength:clamped})
  }
  drain() { return this.events.splice(0) }
}
/**
 * When the ripple field needs simulating. Nothing moves it but disturbances (hulls, splashes),
 * and each step damps it (water.ripplePersistence), so `settle` seconds after the last one it
 * is flat to well under a millimetre: the field sets `settle` to seven persistences, at least 10 s. Until the next disturbance there is nothing to compute: a dry
 * world, lava, the lobby and a parked vehicle all cost no passes at all.
 */
export class RippleSleep {
  private quiet = Infinity
  constructor(public settle = 10) {}
  /** Call once a frame with the disturbances waiting. True while the field must run. */
  step(pending: number, dt: number): boolean {
    if (pending > 0) this.quiet = 0
    else if (Number.isFinite(dt) && dt > 0) this.quiet += dt
    return this.quiet < this.settle
  }
  reset(): void { this.quiet = Infinity }
}

/**
 * Splashes that keep working the water for a moment after they land: each a small patch at the
 * point of impact pushed up and down (`period` seconds a cycle, dying away over `life`), so a
 * hit sends out a train of tight concentric rings rather than one broad swell. Pure bookkeeping:
 * `step` hands each frame's push to `emit` (the field's disturb), scaled by the frame's length
 * so the rings are the same at any frame rate. At most `capacity` at once; a new one replaces
 * the oldest.
 */
export class RipplePulses {
  private readonly live: { x: number; z: number; radius: number; strength: number; age: number }[] = []
  private readonly invLife: number
  private readonly omega: number
  constructor(readonly capacity = 12, readonly period = .26, readonly life = 1.2) {
    this.invLife = 1 / life
    this.omega = (Math.PI * 2) / period
  }
  get count() { return this.live.length }
  add(x: number, z: number, radius: number, strength: number) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(radius) || !Number.isFinite(strength) || radius <= 0 || strength === 0) return
    if (this.live.length >= this.capacity) this.live.shift()
    this.live.push({ x, z, radius, strength, age: 0 })
  }
  step(dt: number, emit: (x: number, z: number, radius: number, strength: number) => void) {
    if (this.live.length === 0) return
    dt = Number.isFinite(dt) ? (dt <= 0 ? 0 : dt > .1 ? .1 : dt) : 0
    if (dt === 0) return
    const invLife = this.invLife, omega = this.omega, dt60 = dt * 60
    for (let i = this.live.length - 1; i >= 0; i--) {
      const p = this.live[i]
      p.age += dt
      if (p.age >= this.life) {
        if (i === this.live.length - 1) this.live.pop()
        else this.live.splice(i, 1)
        continue
      }
      const rem = 1 - p.age * invLife
      emit(p.x, p.z, p.radius, p.strength * rem * rem * Math.sin(p.age * omega) * dt60)
    }
  }
  clear() { this.live.length = 0 }
}
