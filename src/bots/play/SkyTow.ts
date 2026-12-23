/**
 * Feisty bot jet sky-tow (issue #135): a feisty bot in a jet occasionally approaches
 * another bot, attaches an energy grapple, hoists it into the sky for a bounded window,
 * and drops the cord cleanly. Strictly targets fellow bots, never human players.
 *
 * Host only, ticked from HostBanter alongside PlayDirector and GrappleRideDirector.
 */
import { isBotId } from '../../../shared/protocol'
import { nearestImage, wrapDistance } from '../../../shared/wrap'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { BotBrain, BotTerrain } from '../BotBrain'
import { botsSkyTow } from '../params'
import { createPilot } from '../pilot'
import type { DriveGoal, Pilot } from '../pilot/types'
import { hashString, seededRandom } from '../random'
import type { TowGear } from '../rescue/TowRescue'

/** Bounded sky-carry hold window after hooking, seconds. */
export const SKY_TOW_MIN_HOLD_S = 4
export const SKY_TOW_MAX_HOLD_S = 6
/** Seconds to reach firing range before cancelling the attempt. */
export const SKY_TOW_REACH_S = 12
/** Seconds to wait for the cord to attach once fired. */
export const SKY_TOW_HOOK_WAIT_S = 2.5
/** Minimum room cooldown between sky-tow stunts, seconds. */
export const SKY_TOW_COOLDOWN_S = 45
/** Max distance between hoister jet and candidate target bot, metres. */
export const SKY_TOW_RANGE = 95
/** Horizontal clearance from the materialization pad within which bots are never hoisted/dropped. */
export const SKY_TOW_PAD_CLEAR = 28

const CHECK_INTERVAL_S = 3
const LINES = [
  'Going up, friend!',
  'Express airlift departing now!',
  'Enjoy the view for a few seconds!',
]

export interface SkyTowBot {
  readonly id: number
  readonly brain: BotBrain
  readonly vehicle: Vehicle
  readonly mischief: number
  readonly boldness: number
}

export interface SkyTowHooks {
  now(): number
  explore(): boolean
  bots(): readonly SkyTowBot[]
  terrain: BotTerrain
  gear(botId: number): TowGear | null
  rescuing(botId: number): boolean
  distance(a: Vehicle, b: Vehicle): number
  say?(botId: number, text: string): boolean
}

export interface SkyTowOptions {
  seed?: string
  cooldownS?: number
  probabilityPerCheck?: number
}

interface ActiveSkyTow {
  readonly hoisterId: number
  readonly targetId: number
  readonly target: Vehicle
  readonly hoisterTeleportSeq: number
  readonly targetTeleportSeq: number
  readonly gear: TowGear
  readonly pilot: Pilot
  readonly holdS: number
  phase: 'approach' | 'hook' | 'hoist' | 'done'
  startedAt: number
  phaseAt: number
  elapsed: number
  readonly directive: { kind: 'control'; step(dt: number, input: InputState): boolean }
}

export class SkyTowDirector {
  private activeTow: ActiveSkyTow | null = null
  private lastCheckAt = -Infinity
  private cooldownUntil = -Infinity
  private readonly random: () => number
  private readonly cooldownS: number
  private readonly probabilityPerCheck: number
  private readonly goal: DriveGoal = { x: 0, z: 0, speed: 0 }

  constructor(private readonly hooks: SkyTowHooks, options: SkyTowOptions = {}) {
    this.random = seededRandom(hashString(`skytow:${options.seed ?? 'room'}`))
    this.cooldownS = options.cooldownS ?? SKY_TOW_COOLDOWN_S
    this.probabilityPerCheck = options.probabilityPerCheck ?? 0.08
  }

  /** Current stunt summary for tests and inspection. */
  get current(): { hoisterId: number; targetId: number; phase: ActiveSkyTow['phase'] } | null {
    return this.activeTow
      ? { hoisterId: this.activeTow.hoisterId, targetId: this.activeTow.targetId, phase: this.activeTow.phase }
      : null
  }

  /** True while `botId` is currently the target of an active sky-tow. */
  isTarget(botId: number): boolean {
    return this.activeTow?.targetId === botId && this.activeTow.phase !== 'done'
  }

  /** Ticked every host sample (~0.5 s). */
  update(): void {
    const now = this.hooks.now()
    if (!Number.isFinite(now)) return
    if (!botsSkyTow.value || !this.hooks.explore()) {
      this.endActive(now)
      return
    }
    if (this.activeTow) {
      this.tend(now)
      return
    }
    if (now < this.cooldownUntil || now - this.lastCheckAt < CHECK_INTERVAL_S) return
    this.lastCheckAt = now
    if (this.random() >= this.probabilityPerCheck) return
    this.tryStart(now)
  }

  dispose(): void { this.endActive(this.hooks.now()) }

  private tryStart(now: number): void {
    const roster = this.hooks.bots()
    const hoisters: SkyTowBot[] = []
    for (let i = 0; i < roster.length; i++) {
      const b = roster[i]
      if (
        isBotId(b.id) &&
        b.vehicle.kind === 'jet' &&
        b.vehicle.body.isValid() &&
        !b.vehicle.zorbed &&
        !b.brain.directive &&
        !b.brain.raceGoal &&
        !this.hooks.rescuing(b.id) &&
        (b.mischief >= 0.55 || b.boldness >= 0.6)
      ) {
        hoisters.push(b)
      }
    }
    if (!hoisters.length) return

    const hoister = hoisters[Math.floor(this.random() * hoisters.length)]
    const gear = this.hooks.gear(hoister.id)
    if (!gear) return

    let best1: SkyTowBot | null = null, best1Dist = Infinity
    let best2: SkyTowBot | null = null, best2Dist = Infinity
    let targetCount = 0
    const padPos = this.hooks.terrain.materializationPoint?.()?.position
    const wrap = this.hooks.terrain.wrapSize ?? 0
    for (let i = 0; i < roster.length; i++) {
      const b = roster[i]
      if (
        b.id === hoister.id ||
        !isBotId(b.id) ||
        !b.vehicle.body.isValid() ||
        b.vehicle.zorbed ||
        b.vehicle.object?.userData?.materializing ||
        b.brain.raceGoal ||
        this.hooks.rescuing(b.id)
      ) continue
      if (padPos) {
        const bp = b.vehicle.body.translation()
        const padDist = wrap > 0
          ? wrapDistance(bp.x, bp.z, padPos.x, padPos.z, wrap)
          : Math.hypot(bp.x - padPos.x, bp.z - padPos.z)
        if (padDist < SKY_TOW_PAD_CLEAR) continue
      }
      const d = this.hooks.distance(hoister.vehicle, b.vehicle)
      if (d > SKY_TOW_RANGE) continue
      targetCount++
      if (d < best1Dist) {
        best2 = best1; best2Dist = best1Dist
        best1 = b; best1Dist = d
      } else if (d < best2Dist) {
        best2 = b; best2Dist = d
      }
    }

    if (!best1) return
    const pick = Math.floor(this.random() * Math.min(2, targetCount))
    const target = pick === 1 && best2 ? best2 : best1
    const pilot = createPilot(hoister.vehicle, this.hooks.terrain)
    if (!pilot) return

    const holdS = SKY_TOW_MIN_HOLD_S + this.random() * (SKY_TOW_MAX_HOLD_S - SKY_TOW_MIN_HOLD_S)
    const tow: ActiveSkyTow = {
      hoisterId: hoister.id,
      targetId: target.id,
      target: target.vehicle,
      hoisterTeleportSeq: hoister.vehicle.teleportSeq ?? 0,
      targetTeleportSeq: target.vehicle.teleportSeq ?? 0,
      gear,
      pilot,
      holdS,
      phase: 'approach',
      startedAt: now,
      phaseAt: now,
      elapsed: 0,
      directive: {
        kind: 'control',
        step: (dt, input) => this.stepTow(tow, hoister.vehicle, dt, input),
      },
    }
    hoister.brain.clearTrouble()
    hoister.brain.directive = tow.directive
    this.activeTow = tow
  }

  private tend(now: number): void {
    const tow = this.activeTow
    if (!tow) return
    const bots = this.hooks.bots()
    let hoister: SkyTowBot | undefined
    let target: SkyTowBot | undefined
    for (let i = 0; i < bots.length; i++) {
      const b = bots[i]
      if (b.id === tow.hoisterId) hoister = b
      else if (b.id === tow.targetId) target = b
      if (hoister && target) break
    }
    if (!hoister || !target) {
      this.endActive(now)
      return
    }
    const invalid =
      !hoister.vehicle.body.isValid() ||
      !target.vehicle.body.isValid() ||
      hoister.vehicle.zorbed ||
      target.vehicle.zorbed ||
      (hoister.vehicle.teleportSeq ?? 0) !== tow.hoisterTeleportSeq ||
      (target.vehicle.teleportSeq ?? 0) !== tow.targetTeleportSeq ||
      hoister.brain.directive !== tow.directive ||
      this.hooks.rescuing(tow.hoisterId) ||
      this.hooks.rescuing(tow.targetId)

    if (invalid || tow.phase === 'done') {
      this.endActive(now)
      return
    }
    const phaseElapsed = now - tow.phaseAt
    if (tow.phase === 'approach') {
      const dist = this.hooks.distance(hoister.vehicle, target.vehicle)
      if (dist < 28) {
        tow.gear.fire(target.vehicle)
        tow.phase = 'hook'
        tow.phaseAt = now
      } else if (now - tow.startedAt >= SKY_TOW_REACH_S) {
        this.endActive(now)
      }
      return
    }
    if (tow.phase === 'hook') {
      if (tow.gear.attachedTo(target.vehicle)) {
        tow.phase = 'hoist'
        tow.phaseAt = now
        const line = LINES[Math.floor(this.random() * LINES.length)]
        this.hooks.say?.(tow.hoisterId, line)
      } else if (!tow.gear.flying() && phaseElapsed >= SKY_TOW_HOOK_WAIT_S) {
        this.endActive(now)
      }
      return
    }
    if (tow.phase === 'hoist') {
      if (!tow.gear.attachedTo(target.vehicle) || phaseElapsed >= tow.holdS) {
        this.endActive(now)
      }
    }
  }

  private stepTow(tow: ActiveSkyTow, hoister: Vehicle, dt: number, input: InputState): boolean {
    if (
      this.activeTow !== tow ||
      !botsSkyTow.value ||
      !this.hooks.explore() ||
      !hoister.body.isValid() ||
      !tow.target.body.isValid() ||
      hoister.zorbed ||
      tow.target.zorbed ||
      (hoister.teleportSeq ?? 0) !== tow.hoisterTeleportSeq ||
      (tow.target.teleportSeq ?? 0) !== tow.targetTeleportSeq
    ) {
      tow.gear.release(tow.target)
      tow.phase = 'done'
      return false
    }
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    tow.elapsed += safeDt
    const hp = hoister.body.translation()
    const tp = tow.target.body.translation()
    const wrap = this.hooks.terrain.wrapSize
    const goal = this.goal
    goal.stopWithin = undefined
    goal.noReverse = false
    goal.special = false
    goal.keepWings = false
    // Only the hoist carries a load (issue 525).
    goal.tow = tow.phase === 'hoist'

    if (tow.phase === 'approach' || tow.phase === 'hook') {
      goal.x = wrap ? nearestImage(tp.x, hp.x, wrap) : tp.x
      goal.z = wrap ? nearestImage(tp.z, hp.z, wrap) : tp.z
      goal.speed = tow.phase === 'hook' ? 8 : 24
      goal.altitude = 16
    } else if (tow.phase === 'hoist') {
      if (this.hooks.now() - tow.phaseAt < 2.5) tow.gear.reel(tow.target)
      else tow.gear.hold(tow.target)
      const angle = tow.elapsed * 0.45
      goal.x = hp.x + Math.cos(angle) * 40
      goal.z = hp.z + Math.sin(angle) * 40
      goal.speed = 18
      goal.altitude = 45
    }
    tow.pilot.drive(goal, input, safeDt)
    return true
  }

  private endActive(now: number): void {
    const tow = this.activeTow
    if (!tow) return
    this.activeTow = null
    if (Number.isFinite(now)) this.cooldownUntil = now + this.cooldownS
    tow.phase = 'done'
    tow.gear.release(tow.target)
    const bots = this.hooks.bots()
    let hoister: SkyTowBot | undefined
    for (let i = 0; i < bots.length; i++) {
      if (bots[i].id === tow.hoisterId) { hoister = bots[i]; break }
    }
    if (hoister && hoister.brain.directive === tow.directive) {
      hoister.brain.directive = null
      hoister.brain.mind?.reset()
    }
  }
}
