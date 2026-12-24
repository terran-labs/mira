/**
 * The gear's plasma, one per game (issue 825): the volumes (PlasmaVolumes), the light they throw
 * (PlasmaLights), and the short lives of blooms, bursts and streaks. Lasers begins and ends each
 * frame's list and draws its bolts between; anything else (impacts, the Portal Gun) starts a burst
 * or a streak and forgets it.
 */
import * as THREE from 'three/webgpu'
import type { Game } from '../../core/Game'
import { sharedLook } from '../warm'
import { NO_FLOOR, PlasmaVolumes, type PlasmaVolume } from './PlasmaVolumes'
import { PlasmaLights } from './PlasmaLights'

const MAX_LIVES = 48

export interface Burst {
  at: THREE.Vector3
  /** Drift, m/s. */
  drift?: THREE.Vector3
  color: THREE.Color
  /** Radius at birth and once spread, m. */
  from: number
  to: number
  seconds: number
  strength: number
  floor?: number
  /** Radius it lights and how strongly; none by default. */
  light?: number
  lightStrength?: number
  /** Rides something that moves: writes where it is now, false once it has gone. */
  follow?: (out: THREE.Vector3) => boolean
}

interface Life {
  live: boolean
  streak: boolean
  age: number
  seconds: number
  at: THREE.Vector3
  end: THREE.Vector3
  drift: THREE.Vector3
  color: THREE.Color
  from: number
  to: number
  strength: number
  floor: number
  light: number
  lightStrength: number
  seed: number
  follow?: (out: THREE.Vector3) => boolean
}

export class PlasmaFx {
  readonly volumes: PlasmaVolumes
  readonly lights: PlasmaLights
  private readonly lives: Life[] = Array.from({ length: MAX_LIVES }, () => ({
    live: false, streak: false, age: 0, seconds: 1, at: new THREE.Vector3(), end: new THREE.Vector3(), drift: new THREE.Vector3(), color: new THREE.Color(),
    from: 0, to: 0, strength: 0, floor: NO_FLOOR, light: 0, lightStrength: 0, seed: 0,
  }))
  private readonly one: PlasmaVolume = { a: new THREE.Vector3(), b: new THREE.Vector3(), radius: 1, kind: 0, color: new THREE.Color(), strength: 1, seed: 0, time: 0, wear: 0, floor: NO_FLOOR }
  private cursor = 0
  private serial = 0
  private alive = 0
  private shown = false

  constructor(game: Game) {
    this.volumes = new PlasmaVolumes(game)
    this.lights = new PlasmaLights(game)
  }

  /** A well spread 0 to 1, without Math.random: the same on every run. */
  private next(): number { return this.serial = (this.serial + 0.6180339887498949) % 1 }

  private take(): Life {
    const life = this.lives[this.cursor]
    this.cursor = (this.cursor + 1) % MAX_LIVES
    if (!life.live) this.alive++
    life.live = true; life.age = 0; life.seed = this.next(); life.follow = undefined
    return life
  }

  burst(b: Burst): void {
    if (!(b.seconds > 0) || !(b.strength > 0)) return
    const l = this.take()
    l.streak = false; l.seconds = b.seconds; l.at.copy(b.at); l.color.copy(b.color)
    if (b.drift) l.drift.copy(b.drift); else l.drift.set(0, 0, 0)
    l.from = b.from; l.to = b.to; l.strength = b.strength; l.floor = b.floor ?? NO_FLOOR
    l.light = b.light ?? 0; l.lightStrength = b.lightStrength ?? 0; l.follow = b.follow
  }

  /** A thread of plasma thrown from `from` to `to` over `seconds`, that then comes apart. */
  streak(from: THREE.Vector3, to: THREE.Vector3, color: THREE.Color, radius: number, seconds: number, strength: number): void {
    if (!(seconds > 0) || !(strength > 0)) return
    const l = this.take()
    l.streak = true; l.seconds = seconds; l.at.copy(from); l.end.copy(to); l.color.copy(color)
    l.from = l.to = radius; l.strength = strength; l.floor = NO_FLOOR; l.light = 5; l.lightStrength = 0.5
  }

  /** Start the frame. False when there is nothing left to draw and `bolts` is 0. */
  begin(dt: number, bolts: number): boolean {
    if (this.alive === 0 && bolts === 0 && !this.shown) return false
    this.volumes.begin(); this.lights.begin()
    this.shown = this.alive > 0 || bolts > 0
    const v = this.one
    for (let i = 0; i < MAX_LIVES; i++) {
      const l = this.lives[i]
      if (!l.live) continue
      l.age += dt
      const t = l.age / l.seconds
      if (t >= 1 || (l.follow && !l.follow(l.at))) { l.live = false; l.follow = undefined; this.alive--; continue }
      v.color.copy(l.color); v.seed = l.seed; v.time = l.age; v.floor = l.floor
      if (l.streak) {
        // The head runs out in the first half; the tail follows and the whole thins away.
        const head = 1 - (1 - Math.min(1, t / 0.45)) ** 2, tail = Math.max(0, (t - 0.2) / 0.8) ** 1.5
        v.kind = 0; v.a.lerpVectors(l.at, l.end, tail); v.b.lerpVectors(l.at, l.end, head)
        v.radius = l.from; v.wear = 0; v.strength = l.strength * (1 - t * t)
        this.volumes.add(v)
        this.lights.add(v.b, v.b, l.light, l.color, l.lightStrength * (1 - t))
        continue
      }
      l.at.addScaledVector(l.drift, dt); l.drift.multiplyScalar(Math.exp(-3 * dt))
      // Gas thrown out fast into still air: most of its growth comes at once.
      const grow = 1 - Math.exp(-5 * t)
      v.kind = 1; v.a.copy(l.at); v.b.copy(l.at)
      v.radius = l.from + (l.to - l.from) * grow; v.wear = t ** 0.8; v.strength = l.strength
      this.volumes.add(v)
      this.lights.add(l.at, l.at, l.light, l.color, l.lightStrength * (1 - t) ** 2)
    }
    return true
  }

  bolt(tail: THREE.Vector3, head: THREE.Vector3, radius: number, color: THREE.Color, strength: number, seed: number, time: number, floor: number): void {
    const v = this.one
    v.kind = 0; v.a.copy(tail); v.b.copy(head); v.radius = radius; v.color.copy(color)
    v.strength = strength; v.seed = seed; v.time = time; v.wear = 0; v.floor = floor
    this.volumes.add(v)
  }

  end(): void { this.volumes.end(); this.lights.end() }

  /** Carry everything across a world seam. */
  shift(dx: number, dz: number): void {
    for (const l of this.lives) if (l.live) { l.at.x += dx; l.at.z += dz; l.end.x += dx; l.end.z += dz }
  }

  reset(): void {
    for (const l of this.lives) { l.live = false; l.follow = undefined }
    this.alive = 0
    this.volumes.begin(); this.lights.begin(); this.end()
  }

  /** Blooms, bursts and streaks alive now, for checks. */
  get lifeCount(): number { return this.alive }

  dispose(): void { this.volumes.dispose(); this.lights.dispose() }
}

export function plasmaFx(game: Game): { look: PlasmaFx; release(): void } {
  return sharedLook(game, 'gear plasma', () => new PlasmaFx(game))
}
