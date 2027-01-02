/**
 * Big Red's controls: with Big Red in hand, hold the tag control to charge a red glow at the
 * nose; once it is full, let go to send the beam. Letting go early fizzles. The beam itself is
 * a red kind of tag beam (Lasers.ts, shot.k = 'red'): it tags, and shoves what it touches.
 * Aims where the camera looks while the cursor is captured, straight ahead otherwise.
 */
import * as THREE from 'three/webgpu'
import type { Game, System } from '../core/Game'
import { retire } from '../core/retire'
import type { RAPIER } from '../core/physics'
import { hotExposureDim } from '../vehicles/skins/hotExposure'
import { aimFrom, type GearControl } from './aim'
import { muzzleLocal } from './cockpit'
import { setCurveOwner } from '../world/curve'
import { bigRedAllowed, bigRedCharge, bigRedCooldown } from './bigRedParams'
import { sharedLook, warmGear } from './warm'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'
import { ChargeMotes } from './chargeMotes'
import { type ChargeField, type ChargeSlot, chargeFieldOf } from './chargeField'
import { thunderPlasmaLook } from './thunderParams'
import { HeldFire } from './heldFire'

export interface BigRedHooks {
  control?(): GearControl

  body(): RAPIER.RigidBody | undefined
  object(): THREE.Object3D | undefined
  /** Optional world-space handheld nozzle origin (Rey's compact laser blaster, #2122). */
  muzzle?(out: THREE.Vector3): boolean
  inHand(): boolean
  /** Send a Big Red along unit `d` from the local vehicle. */
  fire(d: [number, number, number]): void
  cue?(name: 'bigRedCharge' | 'bigRedReady' | 'bigRedFizzle', at: THREE.Vector3): void
}

// Kept low in green and blue so tone mapping leaves it red, not peach.
const GLOW_RGB = [2.4, 0.12, 0.06] as const
/** Short pause after a fizzle, so a mashed button does not stutter. */
const FIZZLE_PAUSE = 0.2

/** The charge glow's geometry and materials: one set per game, for the player and every bot. */
class BigRedLook {
  readonly geo = new THREE.SphereGeometry(1, 20, 14)
  readonly mat = new THREE.MeshBasicMaterial({
    name: 'gear red glow', color: new THREE.Color(...GLOW_RGB), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  // The tag beam's recipe: additive light alone washes to salmon over an orange sky, so a
  // normally blended deep red core keeps it reading red at noon.
  readonly coreMat = new THREE.MeshBasicMaterial({ name: 'gear red glow core', color: new THREE.Color(0.55, 0.01, 0.01), transparent: true, opacity: 0.75, depthWrite: false })
  lastDim = Number.NaN
  private readonly unwarm: () => void

  constructor(game: Game) {
    this.unwarm = warmGear(game, [[this.geo, this.mat], [this.geo, this.coreMat]])
  }

  dispose(): void {
    this.unwarm()
    this.geo.dispose(); this.mat.dispose(); this.coreMat.dispose()
  }
}

export class BigRed implements System {
  /** 0 to 1 while charging; -1 when not. */
  charge = -1
  private fireWas = false
  /** A player's press, held: starts the charge the moment the cooldown ends (heldFire.ts). */
  private readonly trigger = new HeldFire()
  private readyAt = 0
  private readonly glow: THREE.Mesh
  private readonly core: THREE.Mesh
  private readonly motes: ChargeMotes
  private readonly shared: { look: BigRedLook; release(): void }
  private readonly offset = new THREE.Vector3()
  /** The plasma look's funnel (chargeField.ts): one field per game, a slot for this vehicle while it charges. */
  private readonly field: { look: ChargeField; release(): void }
  private slot: ChargeSlot | null = null
  private readonly unsubClear?: () => void
  /**
   * Where the charge is aimed, a unit vector, kept current every frame while charging: where
   * the camera looks for a player with the cursor captured, the bot's own aim for a bot, else
   * straight ahead. The funnel is drawn along it and the room is told it (net/index.ts).
   */
  readonly aim = new THREE.Vector3(0, 0, -1)
  stats = { sent: 0, fizzled: 0 }

  constructor(private readonly game: Game, private readonly hooks: BigRedHooks) {
    this.shared = sharedLook(game, 'red', () => new BigRedLook(game))
    const look = this.shared.look
    this.motes = new ChargeMotes(game, look.mat)
    this.glow = new THREE.Mesh(look.geo, look.mat)
    this.glow.visible = false
    this.motes.hide()
    this.core = new THREE.Mesh(look.geo, look.coreMat)
    this.core.scale.setScalar(0.6)
    this.core.renderOrder = -1
    this.glow.add(this.core)
    registerAcrossWater(this.glow, 'auto')
    game.scene.add(this.glow)
    this.field = chargeFieldOf(game)
    this.unsubClear = !hooks.control ? game.input?.onClear?.(() => this.cancel()) : undefined
  }

  /** Give the funnel's slot back between charges, so idle gear never keeps another vehicle's charge from drawing. */
  private dropSlot(): void {
    this.slot?.release()
    this.slot = null
  }

  /** Point `aim` where a shot let go now would be sent. */
  private takeAim(body: RAPIER.RigidBody | undefined, o: THREE.Object3D, origin?: THREE.Vector3): void {
    const control = this.hooks.control?.()
    if (control) { const d = control.direction; this.aim.set(d[0], d[1], d[2]) }
    else if (body && this.game.world) this.aim.copy(aimFrom(this.game, body, 400, 0.4, 2.4, 0, true, origin).d)
    else this.aim.set(0, 0, -1).applyQuaternion(o.quaternion)
    const lenSq = this.aim.lengthSq()
    if (!(lenSq > 1e-8) || !Number.isFinite(lenSq)) {
      this.aim.set(0, 0, -1).applyQuaternion(o.quaternion).normalize()
    } else if (Math.abs(lenSq - 1) > 1e-5) {
      this.aim.multiplyScalar(1 / Math.sqrt(lenSq))
    }
  }

  /** True when a full charge is waiting for release. */
  get ready(): boolean {
    return this.charge >= 1
  }

  fixedUpdate(dt: number): void {
    const control = this.hooks.control?.()
    let fire: boolean, start: boolean, released: boolean
    let allowFire = true
    if (control) {
      // A bot: a press starts a charge if it is ready, as always.
      const allowed = bigRedAllowed.value && this.hooks.inHand()
      fire = control.fire && allowed
      if (!fire && !this.fireWas && this.charge < 0) return
      start = fire && !this.fireWas
      released = !fire && this.fireWas
      allowFire = allowed
      this.fireWas = fire
    } else {
      // A player: a press held through the cooldown starts the charge as soon as it ends.
      const inHand = this.hooks.inHand()
      const allowed = bigRedAllowed.value
      const suspended = Boolean(this.game.input.suspended || this.game.input.typing)
      if (suspended && this.charge >= 0) {
        this.cancel()
        return
      }
      released = this.trigger.step(allowed && !suspended && this.game.input.state.fire, inHand).released
      fire = start = this.trigger.held
      allowFire = inHand && allowed && !suspended
    }
    if (start && this.charge < 0 && this.game.time >= this.readyAt) {
      this.charge = 0
      const o = this.hooks.object()
      if (o) this.hooks.cue?.('bigRedCharge', o.position)
    }
    if (fire && this.charge >= 0 && this.charge < 1) {
      const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.25) : 0
      const chargeTime = bigRedCharge.value
      this.charge = Math.min(1, this.charge + step / (chargeTime > 0.05 ? chargeTime : 0.05))
      if (this.charge >= 1) {
        const o = this.hooks.object()
        if (o) this.hooks.cue?.('bigRedReady', o.position)
      }
    }
    if (released && this.charge >= 0) this.letGo(allowFire)
  }

  /** Release: send it if charged and still allowed in hand, fizzle otherwise. Public for automated checks. */
  letGo(allowFire = true): boolean {
    const body = this.hooks.body()
    const full = allowFire && this.charge >= 1
    this.charge = -1
    if (!full || !body) {
      this.stats.fizzled++
      this.readyAt = this.game.time + FIZZLE_PAUSE
      const o = this.hooks.object()
      if (o) this.hooks.cue?.('bigRedFizzle', o.position)
      return false
    }
    const muzzleOrigin = this.hooks.muzzle?.(this.offset) ? this.offset : undefined
    const aim = aimFrom(this.game, body, 400, 0.4, 2.4, 0, !this.hooks.control, muzzleOrigin)
    if (this.hooks.control) {
      const d = this.hooks.control().direction
      const lenSq = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
      if (Number.isFinite(lenSq) && lenSq > 1e-8) {
        const inv = 1 / Math.sqrt(lenSq)
        aim.d.set(d[0] * inv, d[1] * inv, d[2] * inv)
      }
    }
    this.hooks.fire([aim.d.x, aim.d.y, aim.d.z])
    this.stats.sent++
    this.readyAt = this.game.time + bigRedCooldown.value
    return true
  }

  /** Cancel without firing when authority, target, input suspension, or selected gear changes. */
  cancel(): void {
    this.charge = -1
    this.fireWas = false
    // A cancelled charge does not start again under a button still held: a new press does.
    this.trigger.clear()
    this.wasCharging = false
    this.glow.visible = false
    this.motes.hide()
    this.dropSlot()
  }

  /** Drop a charge without firing or fizzling, for a world change or leaving the world. */
  reset(): void {
    this.cancel()
    this.readyAt = 0
  }

  private wasCharging = true
  private lastOwner: THREE.Object3D | null = null

  update(): void {
    if (this.charge < 0) {
      if (this.wasCharging) {
        this.wasCharging = false
        this.glow.visible = false
        this.motes.hide()
        this.dropSlot()
      }
      return
    }
    this.wasCharging = true
    const o = this.hooks.object(), body = this.hooks.body()
    const hasCustomMuzzle = Boolean(this.hooks.muzzle?.(this.offset))
    if (!hasCustomMuzzle) {
      if (o && body) muzzleLocal(body.handle, this.offset, 1.9, 1.2).applyQuaternion(o.quaternion).add(o.position)
      else if (o) this.offset.set(0, 1.9, -1.2).applyQuaternion(o.quaternion).add(o.position)
      else this.offset.set(0, 0, 0)
    }
    if (o) {
      if (o !== this.lastOwner) {
        this.lastOwner = o
        setCurveOwner(this.glow, o)
        setCurveOwner(this.motes.mesh, o)
      }
      this.takeAim(body, o, hasCustomMuzzle ? this.offset : undefined)
    }
    // The plasma look draws the funnel along the aim and nothing else; without it, the flecks
    // and the glow as before. Both are prepared at entry, so the switch builds nothing.
    const plasma = thunderPlasmaLook.value
    if (plasma && o) {
      this.slot ??= this.field.look.claim(!this.hooks.control)
      this.slot?.set(this.offset, this.aim, this.charge, this.game.time)
    } else this.dropSlot()
    this.motes.update(this.offset, o && !plasma ? this.charge : -1, this.game.time, o?.quaternion)
    if (!o || (plasma && this.slot) || (this.game.camera && this.offset.distanceToSquared(this.game.camera.position) < 0.2025)) {
      if (this.glow.visible) this.glow.visible = false
      return
    }
    const dim = hotExposureDim(this.game.renderer.toneMappingExposure)
    if (dim !== this.shared.look.lastDim) {
      this.shared.look.lastDim = dim
      this.shared.look.mat.color.setRGB(GLOW_RGB[0] * dim, GLOW_RGB[1] * dim, GLOW_RGB[2] * dim)
    }
    const t = this.game.time
    // Grows while charging, then throbs when ready.
    const pulse = this.charge >= 1 ? 1 + 0.18 * Math.sin(t * 22) : 1 + 0.05 * Math.sin(t * 40)
    this.glow.scale.setScalar((0.16 + 0.34 * this.charge) * pulse)
    this.glow.position.copy(this.offset)
    if (!this.glow.visible) this.glow.visible = true
  }

  dispose(): void {
    this.unsubClear?.()
    unregisterAcrossWater(this.glow)
    this.game.scene.remove(this.glow)
    retire(this.glow)
    this.motes.dispose()
    this.dropSlot()
    this.field.release()
    this.shared.release()
  }
}
