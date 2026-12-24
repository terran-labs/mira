/**
 * Other vehicles' Plasma Thunder charges, drawn from what the room relays (shared/chargeAim.ts):
 * the same funnel along the same aim that the charging player sees, so anyone watching can read
 * where the bolt will go (the owner, 4 December 2026, #294).
 *
 * A message gives the charge and the aim at that moment. Between messages the charge runs on at
 * the room's own charge time and the drawn aim turns smoothly toward the last one heard, so a
 * few messages a second draw as a steady funnel. A charger not heard from for CHARGE_SILENCE
 * seconds, or whose vehicle is gone, stops being drawn: a lost "ended" never leaves a charge
 * hanging in the air.
 */
import * as THREE from 'three/webgpu'
import { CHARGE_OFF, CHARGE_SILENCE, unpackChargeAim } from '../../shared/chargeAim'
import type { Game } from '../core/Game'
import { bigRedCharge } from './bigRedParams'
import { type ChargeField, type ChargeSlot, chargeFieldOf } from './chargeField'
import { muzzleLocal } from './cockpit'
import { thunderPlasmaLook } from './thunderParams'

export interface RemoteChargeHooks {
  /** The vehicle drawn for player or bot `id`, if it is in the world. */
  vehicleOf(id: number): { body: { handle: number }; object: THREE.Object3D } | undefined
}

interface Charge {
  slot: ChargeSlot | null
  charge: number
  /** The aim last heard, and the aim drawn, turning toward it. */
  heard: THREE.Vector3
  shown: THREE.Vector3
  heardAt: number
}

const MAX_REMOTE_CHARGES = 64

export class RemoteCharges {
  private readonly live = new Map<number, Charge>()
  private readonly field: { look: ChargeField; release(): void }
  private readonly at = new THREE.Vector3()
  private lastAimDt = -1
  private lastAimAlpha = 0

  constructor(private readonly game: Game, private readonly hooks: RemoteChargeHooks) {
    this.field = chargeFieldOf(game)
  }

  /** Vehicle `from` reports its charge: a packed aim, or CHARGE_OFF. Anything else is ignored. */
  apply(from: number, packed: number): void {
    if (!Number.isFinite(from) || !Number.isFinite(packed)) return
    if (packed === CHARGE_OFF) { this.end(from); return }
    const said = unpackChargeAim(packed)
    if (!said) return
    const d = said.d
    let c = this.live.get(from)
    if (!c) {
      if (this.live.size >= MAX_REMOTE_CHARGES) {
        const oldest = this.live.keys().next().value
        if (oldest !== undefined) this.end(oldest)
      }
      c = { slot: null, charge: said.charge, heard: new THREE.Vector3(), shown: new THREE.Vector3(d[0], d[1], d[2]), heardAt: 0 }
      this.live.set(from, c)
    }
    // Its own count is ahead of ours by the trip here; never step a running charge backwards.
    if (said.charge > c.charge) c.charge = said.charge
    c.heard.set(d[0], d[1], d[2])
    c.heardAt = this.game.time
  }

  /** Vehicle `from` let go, fired or left. */
  end(from: number): void {
    const c = this.live.get(from)
    if (!c) return
    c.slot?.release()
    this.live.delete(from)
  }

  /** How charged vehicle `id` is drawn now, 0 to 1, or -1 when it is not charging. */
  chargeOf(id: number): number { return this.live.get(id)?.charge ?? -1 }
  /** Where vehicle `id`'s charge is drawn aiming, or null. */
  aimOf(id: number): THREE.Vector3 | null { return this.live.get(id)?.shown ?? null }

  update(dt: number): void {
    if (this.live.size === 0) return
    const time = this.game.time, plasma = thunderPlasmaLook.value
    const posDt = dt > 0 ? dt : 0
    const chargeSec = bigRedCharge.value
    const chargeStep = posDt / (chargeSec > 0.05 ? chargeSec : 0.05)
    if (posDt !== this.lastAimDt) {
      this.lastAimDt = posDt
      this.lastAimAlpha = 1 - Math.exp(-posDt * 14)
    }
    const aimAlpha = this.lastAimAlpha
    for (const [id, c] of this.live) {
      const vehicle = this.hooks.vehicleOf(id)
      if (!vehicle || time - c.heardAt > CHARGE_SILENCE) { this.end(id); continue }
      const nextCharge = c.charge + chargeStep
      c.charge = nextCharge < 1 ? nextCharge : 1
      // Toward the aim last heard, most of the way in a tenth of a second.
      c.shown.lerp(c.heard, aimAlpha)
      const lenSq = c.shown.lengthSq()
      if (lenSq < 1e-6) {
        c.shown.copy(c.heard).normalize()
      } else if (Math.abs(lenSq - 1) > 1e-5) {
        c.shown.multiplyScalar(1 / Math.sqrt(lenSq))
      }
      if (!plasma) { c.slot?.release(); c.slot = null; continue }
      c.slot ??= this.field.look.claim()
      const o = vehicle.object
      muzzleLocal(vehicle.body.handle, this.at, 1.9, 1.2).applyQuaternion(o.quaternion).add(o.position)
      c.slot?.set(this.at, c.shown, c.charge, time)
    }
  }

  /** Drop every charge: a new world, or leaving this one. */
  reset(): void {
    for (const c of this.live.values()) c.slot?.release()
    this.live.clear()
  }

  dispose(): void {
    this.reset()
    this.field.release()
  }
}
