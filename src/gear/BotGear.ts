/** Host-owned gear controllers reuse the player physics without reading player input. */
import * as THREE from 'three/webgpu'
import { botWhaleSharkMovers } from '../world/water/whaleSharks/movers'
import { wildlifeClearanceRay } from '../world/wildlifeRegistry'
import type { CordWire, YoinkWire } from '../../shared/protocol'
import type { Game } from '../core/Game'
import type { Vehicle } from '../vehicles/Vehicle'
import type { BotGearAction, BotGearOption } from '../bots/gear'
import type { CreatureTarget, CreatureTow } from '../bots/play/CreatureEncounter'
import { Bungee, type BungeeHooks } from './bungee/Bungee'
import { noseWorld } from './nose'
import { Yoink, type YoinkHooks } from './yoink/Yoink'
import { BigRed } from './BigRed'
import { muzzleWorld } from './cockpit'
import type { GearControl } from './aim'
import { bungeeAllowed, bungeeLength, bungeeCooldown } from './bungee/params'
import { yoinkAllowed, yoinkRange, yoinkCooldown } from './yoink/params'
import { bigRedAllowed, bigRedCharge, bigRedCooldown } from './bigRedParams'
import { pesterAllowed, pesterRange, pesterCooldown } from './pester/params'

export function botGearOptions(): BotGearOption[] {
  const options: BotGearOption[] = []
  if (bungeeAllowed.value) options.push({ id: 'bungee', range: bungeeLength.value, cooldown: bungeeCooldown.value })
  if (yoinkAllowed.value) options.push({ id: 'yoink', range: yoinkRange.value, cooldown: yoinkCooldown.value })
  if (bigRedAllowed.value) options.push({ id: 'red', range: 250, cooldown: bigRedCooldown.value, chargeSeconds: bigRedCharge.value })
  if (pesterAllowed.value) options.push({ id: 'pester', range: pesterRange.value, cooldown: pesterCooldown.value })
  return options
}

export interface BotGearHooks extends Omit<BungeeHooks, 'self' | 'control' | 'inHand' | 'send'> {
  vehicleIds(): number[]
  heldElsewhere(id: number): boolean
  responding(id: number): boolean
  sendCord(id: number, cord: CordWire): void
  sendYoink(id: number, y: YoinkWire): void
  fireRed(id: number, direction: [number, number, number]): void
  launchPester(id: number, target: Vehicle, direction: [number, number, number]): boolean
}

function isBotGearAllowed(id: BotGearAction['gear']): boolean {
  if (id === 'bungee') return bungeeAllowed.value
  if (id === 'yoink') return yoinkAllowed.value
  if (id === 'red') return bigRedAllowed.value
  if (id === 'pester') return pesterAllowed.value
  return false
}

export class BotGear {
  readonly bungee: Bungee
  readonly yoink: Yoink
  readonly red: BigRed
  private selected: BotGearAction['gear'] | null = null
  private target: Vehicle | null = null
  private readonly control: GearControl = { fire: false, direction: [0, 0, -1] }
  private readonly aimFromScratch = new THREE.Vector3()
  private aimDist = 0
  private nextPester = 0
  /** Metres above the target's centre to aim at (see BotGearAction.aimUp). */
  private aimUp = 0
  private slack = false
  private creatureShot: { key: number; fired: boolean } | null = null

  constructor(private readonly game: Game, readonly id: number, readonly vehicle: Vehicle, private readonly hooks: BotGearHooks) {
    const common = {
      self: () => id, vehicleOf: hooks.vehicleOf, owns: hooks.owns,
      lagOf: hooks.lagOf, wrapSize: hooks.wrapSize, control: () => this.control,
    }
    const requiredMover = () => this.creatureShot?.key
    const movers = botWhaleSharkMovers(requiredMover)
    this.bungee = new Bungee(game, {
      ...common, idOfBody: hooks.idOfBody, now: hooks.now, surface: hooks.surface,
      movers: () => movers, requiredMover,
      reportInterval: 0.5,
      inHand: () => this.selected === 'bungee', send: cord => hooks.sendCord(id, cord), cue: hooks.cue,
      severedBy: hooks.severedBy,
    })
    this.yoink = new Yoink(game, {
      ...common, vehicleIds: hooks.vehicleIds, heldElsewhere: hooks.heldElsewhere,
      responding: hooks.responding, inHand: () => this.selected === 'yoink',
      send: y => hooks.sendYoink(id, y),
    } satisfies YoinkHooks)
    this.red = new BigRed(game, {
      control: () => this.control, body: () => vehicle.body, object: () => vehicle.object,
      inHand: () => this.selected === 'red', fire: d => hooks.fireRed(id, d),
    })
  }

  act(action: BotGearAction): void {
    if (action.phase === 'cancel') { this.cancel(); return }
    if (!this.valid(this.vehicle) || !this.valid(action.target)) { this.cancel(); return }
    if (this.creatureShot || this.selected !== action.gear) this.cancel()
    this.selected = action.gear
    this.target = action.target
    this.aimUp = action.aimUp ?? 0
    this.slack = action.gear === 'bungee' && action.phase !== 'release' && Boolean(action.slack)
    this.bungee.setSlack(this.slack)
    this.bungee.setRighting(action.gear === 'bungee' && Boolean(action.righting))
    this.aim()
    if (action.phase !== 'release' && !this.shotClearOfWildlife()) {
      this.cancel()
      return
    }
    this.control.fire = action.phase === 'press' || (action.phase === 'hold' && action.reel !== false)
    if (action.gear === 'bungee' && action.phase === 'release') this.bungee.letGo()
    if (action.gear === 'pester' && action.phase === 'press' && this.game.time >= this.nextPester) {
      if (this.hooks.launchPester(this.id, action.target, this.control.direction)) this.nextPester = this.game.time + pesterCooldown.value
    }
  }

  tryCreatureTow(tail: NonNullable<CreatureTarget['tail']>): CreatureTow | null {
    if (!bungeeAllowed.value || this.active || this.creatureShot || !this.valid(this.vehicle)) return null
    const from = noseWorld(this.vehicle, this.aimFromScratch)
    const wrap = this.hooks.wrapSize()
    const nearest = (value: number, ref: number) => wrap ? value - Math.round((value - ref) / wrap) * wrap : value
    const dx = nearest(tail.position.x, from.x) - from.x
    const dy = tail.position.y - from.y
    const dz = nearest(tail.position.z, from.z) - from.z
    const distance = Math.hypot(dx, dy, dz)
    if (!Number.isFinite(distance) || distance < 0.1 || distance > bungeeLength.value) return null

    const shot = this.creatureShot = { key: tail.key, fired: false }
    this.selected = 'bungee'
    this.target = null
    this.control.direction[0] = dx / distance
    this.control.direction[1] = dy / distance
    this.control.direction[2] = dz / distance
    this.control.fire = true
    return {
      state: () => {
        if (this.creatureShot !== shot || !bungeeAllowed.value) return 'off'
        const cord = this.bungee.mine
        if (cord?.mover?.key === shot.key && !cord.hook) return 'attached'
        return !shot.fired || cord?.hook ? 'pending' : 'off'
      },
      release: () => { if (this.creatureShot === shot) this.cancel() },
    }
  }

  get active(): boolean {
    return this.control.fire || Boolean(this.bungee.mine) || this.yoink.holding !== null || this.red.charge >= 0
  }

  private aim(): void {
    const target = this.target
    if (!target) return
    const to = target.body.translation()
    const bungee = this.selected === 'bungee'
    // The gear leaves the cockpit (gear/cockpit.ts); the old fixed muzzle only without one.
    // The Grapple leaves the nose tip (issue 452, gear/nose.ts): a bot aims from where its hook will start.
    const from = bungee ? noseWorld(this.vehicle, this.aimFromScratch) : muzzleWorld(this.vehicle.body, this.aimFromScratch, 0.4, 2.4)
    const size = this.hooks.wrapSize()
    let dx = to.x - from.x
    const dy = to.y + this.aimUp - from.y
    let dz = to.z - from.z
    if (size > 0) {
      const half = size * 0.5
      if (dx > half || dx < -half || dz > half || dz < -half) {
        const invSize = 1 / size
        if (dx > half || dx < -half) dx -= Math.round(dx * invSize) * size
        if (dz > half || dz < -half) dz -= Math.round(dz * invSize) * size
      }
    }
    const lenSq = dx * dx + dy * dy + dz * dz
    const len = lenSq > 0 ? Math.sqrt(lenSq) : 0
    const inv = len > 0 ? 1 / len : 0
    this.aimDist = len
    const dir = this.control.direction
    dir[0] = dx * inv
    dir[1] = dy * inv
    dir[2] = dz * inv
  }

  /** Never fire lasers, grapples, yoink, or pester beams near or through native wildlife (#795). */
  private shotClearOfWildlife(): boolean {
    if (!this.target || this.creatureShot || !(this.aimDist > 0.01)) return true
    const from = this.aimFromScratch
    const dir = this.control.direction
    const wrap = this.hooks.wrapSize()
    return wildlifeClearanceRay(from.x, from.y, from.z, dir[0], dir[1], dir[2], this.aimDist, undefined, wrap > 0 ? wrap : undefined)
  }

  private valid(vehicle: Vehicle): boolean {
    const body = vehicle.body
    return this.game.world.getRigidBody(body.handle) === body
      && this.hooks.idOfBody(body.handle) !== null
  }

  fixedUpdate(dt: number): void {
    if (!this.valid(this.vehicle) || (this.target && !this.valid(this.target))) this.cancel()
    const selected = this.selected
    if (selected && !isBotGearAllowed(selected)) this.cancel()
    if (this.target) {
      this.aim()
      if ((this.control.fire || this.red.charge >= 0 || this.selected === 'yoink') && !this.shotClearOfWildlife()) {
        this.cancel()
      }
    }
    this.bungee.fixedUpdate(dt)
    if (this.creatureShot) {
      this.creatureShot.fired = true
      this.control.fire = false
    }
    this.yoink.fixedUpdate(dt)
    this.red.fixedUpdate(dt)
  }

  update(dt: number): void { this.bungee.update(dt); this.yoink.update(dt); this.red.update() }

  cancel(): void {
    this.control.fire = false
    this.creatureShot = null
    this.selected = null
    this.target = null
    this.slack = false
    this.bungee.setSlack(false)
    this.bungee.cancel()
    this.yoink.cancel()
    this.red.cancel()
  }

  /**
   * Drop everything this bot has out (cord, carry, charge) and its intent, reporting the cord
   * and carry off as the bot, for a world change or leaving the room. The controller stays.
   */
  reset(): void {
    this.control.fire = false
    this.creatureShot = null
    this.selected = null
    this.target = null
    this.slack = false
    this.nextPester = 0
    this.bungee.setSlack(false)
    this.bungee.reset(); this.yoink.reset(); this.red.reset()
  }

  dispose(): void {
    // Authority or roster already changed: remove local state without sending as a stale bot.
    this.bungee.dispose(); this.yoink.dispose(); this.red.dispose()
  }
}
