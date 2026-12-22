/**
 * A let-go cord, drawn for a moment after it stops pulling: a loose rope of point masses,
 * stepped as position-based dynamics and held to its segment lengths, so it whips and falls
 * like a cord. Looks only: it touches no body, pulls nothing and catches nothing.
 *
 *   released, unhooked, timedOut  the owner's end stays on the roof and reels the cord in, the
 *                                 far end flies loose back toward the owner, and it fades.
 *   snapped                       the same, with a flash at the far end where it gave.
 *   severed                       it parts in the middle with a white-gold flash, and each half
 *                                 reels back to its own end.
 *   sail                          a hook that missed: the whole cord flies on along the hook's
 *                                 path, loose and falling, and fades.
 *
 * Bungee.ts makes one from the last points it drew for a cord and draws it in a free cord
 * slot of the shared tether look; with no slot free there is no effect, and the cord has
 * already been let go regardless.
 */
import * as THREE from 'three/webgpu'
import type { CordRelease } from './Bungee'

export type LooseKind = CordRelease | 'sail'

const GRAVITY = 9.8
/** Speed the far end leaves with toward the owner when a cord is let go, m/s. */
const WHIP = 26
/** Share of its speed a point keeps each second (air drag on a light cord). */
const DRAG = 0.25
/** Constraint passes per step. */
const PASSES = 4
/** The cord reels fully in over this share of its life (released and severed). */
const REEL_SHARE = 0.75
/** Seconds a flash (severed, snapped) lasts. */
export const FLASH_TIME = 0.35

export class LooseCord {
  readonly pos: THREE.Vector3[]
  private readonly vel: THREE.Vector3[]
  private readonly next: THREE.Vector3[]
  private readonly rest: number[]
  /** Where a severed cord parts (the segment after this point is cut), or -1. */
  readonly cut: number
  /** Where the flash is, for severed and snapped; null for none. */
  readonly flash: THREE.Vector3 | null
  age = 0

  /**
   * `points` are the cord as last drawn, owner's end first. `hookVel` is the hook's velocity
   * for a sailing cord.
   */
  constructor(points: readonly THREE.Vector3[], readonly kind: LooseKind, readonly life: number, readonly rgb: readonly number[], readonly phase: number, hookVel?: THREE.Vector3) {
    const count = points.length
    const n = count - 1
    const pos = new Array<THREE.Vector3>(count)
    const next = new Array<THREE.Vector3>(count)
    const vel = new Array<THREE.Vector3>(count)
    const rest = new Array<number>(n > 0 ? n : 0)
    for (let i = 0; i < count; i++) {
      const p = points[i]
      pos[i] = new THREE.Vector3(p.x, p.y, p.z)
      next[i] = new THREE.Vector3(p.x, p.y, p.z)
      if (i < n) rest[i] = p.distanceTo(points[i + 1])
    }
    this.pos = pos
    this.next = next
    this.rest = rest
    this.cut = kind === 'severed' ? Math.floor(n / 2) : -1
    this.flash = kind === 'severed' ? points[this.cut].clone().lerp(points[this.cut + 1], 0.5) : kind === 'snapped' ? points[n].clone() : null
    const a = points[0], b = points[n]
    let backX = a.x - b.x, backY = a.y - b.y, backZ = a.z - b.z
    const backLenSq = backX * backX + backY * backY + backZ * backZ
    if (backLenSq > 1e-8) {
      const invBack = 1 / Math.sqrt(backLenSq)
      backX *= invBack; backY *= invBack; backZ *= invBack
    }
    const invN = n > 0 ? 1 / n : 0
    const cutDiv = kind === 'severed' ? Math.max(1e-3, this.cut * invN) : 1
    const tailDiv = kind === 'severed' ? Math.max(1e-3, 1 - (this.cut + 1) * invN) : 1
    for (let i = 0; i < count; i++) {
      const u = i * invN
      if (kind === 'sail') {
        if (hookVel) {
          const s = 0.55 + 0.45 * u
          vel[i] = new THREE.Vector3(hookVel.x * s, hookVel.y * s, hookVel.z * s)
        } else {
          vel[i] = new THREE.Vector3()
        }
      } else if (kind === 'severed') {
        // Severed: each half springs back toward its own end, fastest at the cut.
        const s = i <= this.cut ? WHIP * 0.6 * u / cutDiv : -WHIP * 0.6 * (1 - u) / tailDiv
        vel[i] = new THREE.Vector3(backX * s, backY * s, backZ * s)
      } else {
        // Let go: the far end whips back toward the owner, the near end barely moves.
        const s = WHIP * u * u
        vel[i] = new THREE.Vector3(backX * s, backY * s, backZ * s)
      }
    }
    this.vel = vel
  }

  get done(): boolean { return this.age >= this.life }

  /** 1 when made, falling to 0 at the end of its life. */
  get fade(): number {
    if (!Number.isFinite(this.life) || !(this.life > 0)) return 0
    const x = this.age / this.life
    if (!Number.isFinite(x) || x >= 1) return 0
    if (x <= 0) return 1
    const rem = 1 - x
    return rem * Math.sqrt(rem)
  }

  /** Brightness of the flash now, 0 once it is over. */
  get flashLevel(): number {
    if (!this.flash) return 0
    const v = 1 - this.age / FLASH_TIME
    return v > 0 ? v : 0
  }

  /**
   * Step `dt` seconds. `ownerEnd` pins the first point (the owner's roof) and `farEnd` the last
   * (a severed cord's far vehicle or anchor); null leaves that end loose. `ground`, when given,
   * keeps every point above the surface.
   */
  step(dt: number, ownerEnd: THREE.Vector3 | null, farEnd: THREE.Vector3 | null, ground?: (x: number, z: number) => number): void {
    if (!Number.isFinite(dt) || !(dt > 0)) return
    const safeDt = Math.min(dt, 0.25)
    this.age += safeDt
    const pos = this.pos
    const next = this.next
    const vel = this.vel
    const rest = this.rest
    const n = pos.length - 1
    const pinA = this.kind !== 'sail' && ownerEnd !== null && Number.isFinite(ownerEnd.x + ownerEnd.y + ownerEnd.z)
    const pinB = this.kind === 'severed' && farEnd !== null && Number.isFinite(farEnd.x + farEnd.y + farEnd.z)
    const keep = Math.pow(DRAG, safeDt)
    const gravDt = GRAVITY * safeDt
    for (let i = 0; i <= n; i++) {
      const v = vel[i]
      const vx = v.x * keep
      const vy = (v.y - gravDt) * keep
      const vz = v.z * keep
      v.x = vx; v.y = vy; v.z = vz
      const p = pos[i]
      const nx = next[i]
      nx.x = p.x + vx * safeDt
      nx.y = p.y + vy * safeDt
      nx.z = p.z + vz * safeDt
    }
    if (pinA) next[0].copy(ownerEnd!)
    if (pinB) next[n].copy(farEnd!)
    // Reeling in: segment lengths shrink toward nothing, so each piece draws back to its pin.
    const rawReel = this.life > 0 ? 1 - this.age / (this.life * REEL_SHARE) : 0
    const reel = this.kind === 'sail' ? 1 : rawReel > 0.02 ? rawReel : 0.02
    const cut = this.cut
    for (let pass = 0; pass < PASSES; pass++) {
      for (let i = 0; i < n; i++) {
        if (i === cut) continue
        const p = next[i], q = next[i + 1]
        const wp = i === 0 && pinA ? 0 : 1
        const wq = i + 1 === n && pinB ? 0 : 1
        const wSum = wp + wq
        if (wSum === 0) continue
        const dx = q.x - p.x, dy = q.y - p.y, dz = q.z - p.z
        const lenSq = dx * dx + dy * dy + dz * dz
        if (lenSq < 1e-12) continue
        const len = Math.sqrt(lenSq)
        const s = (len - rest[i] * reel) / (len * wSum)
        const cx = dx * s, cy = dy * s, cz = dz * s
        if (wp) { p.x += cx; p.y += cy; p.z += cz }
        if (wq) { q.x -= cx; q.y -= cy; q.z -= cz }
      }
    }
    const invDt = 1 / safeDt
    for (let i = 0; i <= n; i++) {
      const p = next[i]
      if (ground) {
        const g = ground(p.x, p.z)
        if (Number.isFinite(g)) {
          const floorY = g + 0.05
          if (p.y < floorY) p.y = floorY
        }
      }
      const prev = pos[i]
      const v = vel[i]
      v.x = (p.x - prev.x) * invDt
      v.y = (p.y - prev.y) * invDt
      v.z = (p.z - prev.z) * invDt
      prev.x = p.x; prev.y = p.y; prev.z = p.z
    }
  }
}
