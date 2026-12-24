import { Quaternion, Vector3 } from 'three/webgpu'
import type { InputState } from '../core/Input'
import type { Vehicle } from '../vehicles/Vehicle'
import { nearestImage } from '../../shared/wrap'
import { hashString } from './random'

export interface BotGearOption {
  /** 'beam' is Plasma Tag, fired by networking's own fire path (no held gear). */
  id: 'bungee' | 'yoink' | 'red' | 'pester' | 'beam'
  range: number
  cooldown: number
  chargeSeconds?: number
  /** Bungee: seconds to keep the cord on after it catches, before letting go (a drag off the hill). */
  hold?: number
}
export interface BotGearAction {
  gear: BotGearOption['id']
  target: Vehicle
  phase: 'press' | 'hold' | 'release' | 'cancel'
  /** Aim this many metres above the target's centre: its roof, when the centre is out of sight. */
  aimUp?: number
  /** Bungee 'hold' only: false keeps the cord attached without reeling in (a towed vehicle). */
  reel?: boolean
  /** Bungee 'hold' only: true keeps enough slack so the tether exerts zero pull (solar campfire charging). */
  slack?: boolean
  /** Bungee only: a rescue of an overturned vehicle, whose pull also turns it onto its wheels (Bungee.setRighting). */
  righting?: boolean
}
export interface BotGearHooks {
  available(vehicle: Vehicle): readonly BotGearOption[]
  threats(vehicle: Vehicle): readonly { id: string; position: { x: number; y: number; z: number }; velocity: { x: number; y: number; z: number } }[]
  act(vehicle: Vehicle, action: BotGearAction): void
  /**
   * Which usable option to use now (the games weigh Plasma Thunder against Plasma Tag).
   * Without it, or when it returns null, the options take turns.
   */
  pick?(vehicle: Vehicle, usable: readonly BotGearOption[]): BotGearOption | null
}

/** A target this many metres above a bot counts as flying, for its choice of gear. */
const AIR_TARGET = 8

/** Decisions only. The gear owner validates and executes actions, including their effects. */
export class BotGearController {
  private hooks: BotGearHooks | null = null
  private active: { option: BotGearOption; target: Vehicle; held: number } | null = null
  private wait = 0
  private candidate: Vehicle | null = null
  private seenFor = 0
  private sequence = 0
  private threatId: string | null = null
  private threatTime = 0
  private dodge = 0
  private readonly seed: number
  private readonly forward = new Vector3()
  private readonly rotation = new Quaternion()
  private readonly usableScratch: BotGearOption[] = []
  constructor(
    private readonly vehicle: Vehicle,
    private readonly wrapSize: () => number | undefined,
    private readonly clearShot: (target: Vehicle) => boolean,
    private readonly safe: (x: number, z: number) => boolean,
  ) { this.seed = hashString(`gear:${vehicle.id}`) >>> 0 }

  setHooks(hooks: BotGearHooks | null) {
    if (hooks === this.hooks) return
    this.cancel()
    this.hooks = hooks
    this.wait = 0.6 + this.seed % 9 * 0.1
    this.candidate = null; this.seenFor = 0; this.dodge = 0
    this.threatId = null; this.threatTime = 0
  }
  cancel() {
    if (this.active) {
      this.hooks?.act(this.vehicle, { gear: this.active.option.id, target: this.active.target, phase: 'cancel' })
      this.wait = Math.max(this.wait, 1.5)
    }
    this.active = null
  }
  step(dt: number, target: Vehicle | null, input: InputState, mayFire: boolean, mayDrive: boolean) {
    if (!this.hooks) return
    dt = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 0.1)) : 0
    this.wait = Math.max(0, this.wait - dt)
    if (!this.vehicle.body.isValid()) { this.cancel(); return }
    this.rotation.copy(this.vehicle.state.rotation())
    this.forward.set(0, 0, -1).applyQuaternion(this.rotation)
    if (mayDrive) this.avoid(dt, input)
    else { this.dodge = 0; this.threatId = null; this.threatTime = 0 }
    if (!mayFire || !target?.body.isValid() || target === this.vehicle) { this.cancel(); this.candidate = null; this.seenFor = 0; return }
    const here = this.vehicle.body.translation(), raw = target.body.translation(), wrap = this.wrapSize()
    const x = wrap ? nearestImage(raw.x, here.x, wrap) : raw.x, z = wrap ? nearestImage(raw.z, here.z, wrap) : raw.z
    const dx = x - here.x, dy = raw.y - here.y, dz = z - here.z
    const distSq = dx * dx + dy * dy + dz * dz
    if (distSq <= 1) { this.cancel(); this.seenFor = 0; return }
    const distance = Math.sqrt(distSq)
    const aimed = (dx * this.forward.x + dy * this.forward.y + dz * this.forward.z) > 0.85 * distance
    if (!aimed) { this.cancel(); this.seenFor = 0; return }
    const rawOptions = this.hooks.available(this.vehicle)
    const usable = this.usableScratch
    usable.length = 0
    for (let i = 0; i < rawOptions.length; i++) {
      const o = rawOptions[i]
      if (Number.isFinite(o.range) && o.range > 0 && distance <= o.range && Number.isFinite(o.cooldown) && o.cooldown >= 0 && (o.chargeSeconds === undefined || (Number.isFinite(o.chargeSeconds) && o.chargeSeconds >= 0))) {
        usable.push(o)
      }
    }
    if (!usable.length || !this.clearShot(target)) { this.cancel(); this.seenFor = 0; return }
    if (this.active) {
      const a = this.active
      let stillUsable = false
      if (a.target === target) {
        for (let i = 0; i < usable.length; i++) if (usable[i].id === a.option.id) { stillUsable = true; break }
      }
      if (!stillUsable) { this.cancel(); return }
      input.fire = false
      a.held += dt
      // Three physics steps cover executor ordering and floating point charge accumulation.
      const duration = a.option.id === 'red' ? Math.max(0.05, a.option.chargeSeconds ?? 1.5) + 0.06 : a.option.id === 'yoink' ? 0.8 : a.option.id === 'bungee' ? 1.2 + (a.option.hold ?? 0) : 0
      if (a.held >= duration) {
        this.hooks.act(this.vehicle, { gear: a.option.id, target, phase: a.option.id === 'bungee' ? 'cancel' : 'release' })
        this.wait = Math.max(1.5, a.option.cooldown) + this.seed % 5 * 0.1
        this.active = null; this.seenFor = 0
      } else this.hooks.act(this.vehicle, { gear: a.option.id, target, phase: 'hold' })
      return
    }
    if (this.candidate !== target) { this.candidate = target; this.seenFor = 0 }
    this.seenFor += dt
    if (this.wait > 0 || this.seenFor < 0.4 + this.seed % 4 * 0.1) return
    // Against something flying, Plasma Thunder when it can: its proximity fuse is made for
    // aircraft (thunderRules.ts). Otherwise the games' choice, else each piece of gear in turn.
    let redOpt: BotGearOption | undefined
    if (dy > AIR_TARGET) {
      for (let i = 0; i < usable.length; i++) if (usable[i].id === 'red') { redOpt = usable[i]; break }
    }
    const option = redOpt || this.hooks.pick?.(this.vehicle, usable) || usable[(this.seed + this.sequence++) % usable.length]
    this.active = { option: { ...option }, target, held: 0 }
    input.fire = false
    this.hooks.act(this.vehicle, { gear: option.id, target, phase: 'press' })
  }

  private isDodgeSafe(hx: number, hz: number, look: number, side: number): boolean {
    const fx = this.forward.x, fz = this.forward.z
    const stepX = fx * look - fz * side * 4
    const stepZ = fz * look + fx * side * 4
    return this.safe(hx + stepX * 0.33, hz + stepZ * 0.33)
      && this.safe(hx + stepX * 0.66, hz + stepZ * 0.66)
      && this.safe(hx + stepX, hz + stepZ)
  }

  private avoid(dt: number, input: InputState) {
    // Wheel steering only. Aircraft use pitch/throttle on these axes and need their pilot.
    if (this.vehicle.kind === 'jet' || this.vehicle.kind === 'hovercraft') return
    // Snapshot reads (bodyState.ts): used here, before anything can move this vehicle.
    const here = this.vehicle.state.translation(), velocity = this.vehicle.state.linvel(), wrap = this.wrapSize()
    let closestSq = 900, threat: ReturnType<BotGearHooks['threats']>[number] | null = null
    const threats = this.hooks!.threats(this.vehicle)
    for (let i = 0; i < threats.length; i++) {
      const t = threats[i]
      if (Math.abs(t.position.y - here.y) >= 8) continue
      const dx = (wrap ? nearestImage(t.position.x, here.x, wrap) : t.position.x) - here.x
      const dz = (wrap ? nearestImage(t.position.z, here.z, wrap) : t.position.z) - here.z
      const dSq = dx * dx + dz * dz
      if (dSq >= closestSq) continue
      if (dx * (t.velocity.x - velocity.x) + dz * (t.velocity.z - velocity.z) < 0) { closestSq = dSq; threat = t }
    }
    const nextThreatId = threat?.id ?? null
    if (this.threatId !== nextThreatId) { this.threatId = nextThreatId; this.threatTime = 0 }
    this.threatTime += dt
    let desired = 0, look = -1
    if (threat && this.threatTime > 0.35 + this.seed % 4 * 0.1 && input.y > 0) {
      const speed = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z)
      look = Math.max(8, Math.min(24, speed * 1.2))
      const first = this.seed % 2 ? 1 : -1
      if (this.isDodgeSafe(here.x, here.z, look, first)) desired = first * 0.3
      else if (this.isDodgeSafe(here.x, here.z, look, -first)) desired = -first * 0.3
    }
    this.dodge += Math.max(-dt, Math.min(dt, desired - this.dodge))
    // Recheck the residual turn while easing out: a safe route last step may now be a cliff.
    if (Math.abs(this.dodge) > 0.001) {
      const side = Math.sign(this.dodge)
      if (look < 0) look = Math.max(8, Math.min(24, Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z) * 1.2))
      if (!this.isDodgeSafe(here.x, here.z, look, side)) this.dodge = 0
    }
    input.x = Math.max(-1, Math.min(1, input.x + this.dodge))
  }
}
