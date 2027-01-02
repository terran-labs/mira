/**
 * Reactive grapple wild rides (issue #128): when a person attaches an energy grapple to a
 * bot hovercraft or jet, the bot calls out a rate-limited line and launches into an energetic
 * carving skim or aerial climb until the player unhooks or a bounded burst ends.
 *
 * Rey can also hook a ground vehicle and ride until release, online or solo.
 */
import { Quaternion, Vector3 } from 'three/webgpu'
import { isBotId } from '../../../shared/protocol'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { BotBrain, BotTerrain } from '../BotBrain'
import { wrapDelta } from '../../../shared/wrap'
import { pointsOfInterest } from '../nav/explore'
import { TowRun } from './towRun'
import { botsGrappleRide } from '../params'
import { createPilot } from '../pilot'
import type { DriveGoal, Pilot } from '../pilot/types'

/** Minimum gap between wild-ride chat lines per bot, seconds. */
export const RIDE_BANTER_COOLDOWN_S = 15
/** Maximum continuous wild-ride maneuver duration before handing control back, seconds. */
export const RIDE_MAX_S = 25

export interface GrappleRidePerson {
  readonly id: number
  readonly name: string
  readonly rey?: boolean
}

export interface GrappleRideBot {
  readonly id: number
  readonly brain: BotBrain
  readonly vehicle: Vehicle
}

export interface GrappleRideHooks {
  now(): number
  racing(): boolean
  people(): readonly GrappleRidePerson[]
  playerCord(playerId: number): { flying: boolean; to: number | null } | null
  bot(botId: number): GrappleRideBot | null
  terrain: BotTerrain
  rescuing(botId: number): boolean
  sayEvent(botId: number, key: string, ctx: Record<string, string>): boolean
}

interface ActiveRide {
  readonly botId: number
  readonly playerId: number
  readonly startedAt: number
  readonly baseYaw: number
  readonly run?: TowRun
  landmarks: { x: number; z: number }[]
  waypoint: number
  elapsed: number
  readonly pilot: Pilot
  readonly directive: { kind: 'control'; step(dt: number, input: InputState): boolean }
}

const HOVER_LOOK_AHEAD = 80


export class GrappleRideDirector {
  private readonly rides = new Map<number, ActiveRide>()
  private readonly lastBanterAt = new Map<number, number>()
  private readonly hooksAttached = new Map<number, GrappleRidePerson>()
  private readonly q = new Quaternion()
  private readonly forward = new Vector3()
  private readonly normal = new Vector3()
  private readonly goal: DriveGoal = { x: 0, z: 0, speed: 0 }

  constructor(private readonly hooks: GrappleRideHooks) {}

  /** Currently active wild rides, for tests and diagnostics. */
  active(): readonly { botId: number; playerId: number }[] {
    const out: { botId: number; playerId: number }[] = []
    for (const r of this.rides.values()) out.push({ botId: r.botId, playerId: r.playerId })
    return out
  }

  /** Reconcile cords on attachment and on the regular host sample. */
  update(): void {
    const now = this.hooks.now()
    const racing = this.hooks.racing()
    if (!botsGrappleRide.value || racing) {
      if (this.rides.size) this.endAll()
      return
    }
    const hooksAttached = this.hooksAttached
    hooksAttached.clear()
    const people = this.hooks.people()
    for (let i = 0; i < people.length; i++) {
      const person = people[i]
      const cord = this.hooks.playerCord(person.id)
      if (!cord || cord.flying || cord.to === null || !isBotId(cord.to)) continue
      if (!hooksAttached.has(cord.to) || (person.rey && !hooksAttached.get(cord.to)?.rey)) hooksAttached.set(cord.to, person)
    }
    if (this.rides.size === 0 && hooksAttached.size === 0) return

    // Drop finished or detached rides cleanly before starting any newly hooked ones.
    for (const [botId, ride] of this.rides) {
      const attached = hooksAttached.get(botId)
      const info = this.hooks.bot(botId)
      const kind = info?.vehicle.kind
      const valid = info && info.vehicle.body.isValid() && (ride.run || kind === 'hovercraft' || kind === 'jet') && !this.hooks.rescuing(botId)
      if (!valid || !attached || attached.id !== ride.playerId || !!attached.rey !== !!ride.run || (!ride.run && kind !== 'jet' && now - ride.startedAt >= RIDE_MAX_S) || info.brain.directive !== ride.directive) {
        this.endRide(botId)
      }
    }

    for (const [botId, person] of hooksAttached) {
      if (this.rides.has(botId)) continue
      const info = this.hooks.bot(botId)
      if (!info || !info.vehicle.body.isValid()) continue
      const kind = info.vehicle.kind
      if (kind === 'rey' || (!person.rey && kind !== 'hovercraft' && kind !== 'jet')) continue
      if (info.brain.raceGoal || this.hooks.rescuing(botId)) continue
      this.startRide(info, person, now)
    }
  }

  dispose(): void {
    this.endAll()
    this.lastBanterAt.clear()
    this.hooksAttached.clear()
  }

  private startRide(info: GrappleRideBot, person: GrappleRidePerson, now: number): void {
    const pilot = createPilot(info.vehicle, this.hooks.terrain)
    if (!pilot) return
    const q = info.vehicle.body.rotation()
    this.q.set(q.x, q.y, q.z, q.w)
    this.forward.set(0, 0, -1).applyQuaternion(this.q)
    const baseYaw = Math.atan2(this.forward.z, this.forward.x)
    const ride: ActiveRide = {
      botId: info.id,
      playerId: person.id,
      startedAt: now,
      baseYaw,
      run: person.rey ? new TowRun(this.hooks.terrain, info.vehicle.kind) : undefined,
      landmarks: !person.rey && info.vehicle.kind === 'jet' ? pointsOfInterest(this.hooks.terrain).filter(p => p.kind !== 'spawn' && p.kind !== 'road-mid') : [],
      waypoint: 0,
      elapsed: 0,
      pilot,
      directive: {
        kind: 'control',
        step: (dt, input) => this.stepRide(ride, info.vehicle, dt, input),
      },
    }
    if (!ride.run && info.vehicle.kind === 'jet' && ride.landmarks.length < 2) {
      const radius = this.hooks.terrain.size * 0.32
      ride.landmarks.push({ x: 0, z: -radius }, { x: radius, z: 0 }, { x: 0, z: radius }, { x: -radius, z: 0 })
    }
    info.brain.clearTrouble()
    info.brain.directive = ride.directive
    this.rides.set(info.id, ride)

    const lastSaid = this.lastBanterAt.get(info.id) ?? -Infinity
    if ((info.vehicle.kind === 'jet' || info.vehicle.kind === 'hovercraft') && now - lastSaid >= RIDE_BANTER_COOLDOWN_S) {
      this.lastBanterAt.set(info.id, now)
      const key = info.vehicle.kind === 'jet' ? 'grapple.ride.jet' : 'grapple.ride.hovercraft'
      this.hooks.sayEvent(info.id, key, { player: person.name })
    }
  }

  private stepRide(ride: ActiveRide, vehicle: Vehicle, dt: number, input: InputState): boolean {
    if (!botsGrappleRide.value || !vehicle.body.isValid() || !this.rides.has(ride.botId)) return false
    ride.elapsed += dt
    const p = vehicle.body.translation()
    if (ride.run) {
      const q = vehicle.body.rotation()
      this.forward.set(0, 0, -1).applyQuaternion(this.q.set(q.x, q.y, q.z, q.w))
      ride.pilot.drive(ride.run.next(dt, p, Math.atan2(this.forward.z, this.forward.x)), input, dt)
      return true
    }
    const goal = this.goal
    goal.stopWithin = undefined
    goal.noReverse = false

    if (vehicle.kind === 'jet') {
      const wrap = this.hooks.terrain.wrapSize
      let target = ride.landmarks[ride.waypoint]
      let dx = wrap ? wrapDelta(p.x, target.x, wrap) : target.x - p.x
      let dz = wrap ? wrapDelta(p.z, target.z, wrap) : target.z - p.z
      if (dx * dx + dz * dz < 4900) {
        ride.waypoint = (ride.waypoint + 1) % ride.landmarks.length
        target = ride.landmarks[ride.waypoint]
        dx = wrap ? wrapDelta(p.x, target.x, wrap) : target.x - p.x
        dz = wrap ? wrapDelta(p.z, target.z, wrap) : target.z - p.z
      }
      goal.x = p.x + dx
      goal.z = p.z + dz
      goal.speed = 60
      goal.altitude = 38
      goal.special = true
      goal.keepWings = true
      // The rider hangs off this jet on their cord: keep the clearance and pace of a tow (issue 525).
      goal.tow = true
    } else {
      // High-speed carving skim, nudging inward from cliffs or finite-world edges.
      const wave = Math.sin(ride.elapsed * 1.1)
      let heading = ride.baseYaw + wave * 0.45
      const probeX = p.x + Math.cos(heading) * 35
      const probeZ = p.z + Math.sin(heading) * 35
      const wrap = this.hooks.terrain.wrapSize
      const half = this.hooks.terrain.size / 2 - 40
      const nearEdge = !wrap && (Math.abs(probeX) > half || Math.abs(probeZ) > half)
      const n = this.hooks.terrain.normalAt(probeX, probeZ, this.normal)
      if (nearEdge) {
        const inward = Math.atan2(-p.z, -p.x)
        heading = inward + wave * 0.35
      } else if (n.y < 0.85) {
        heading = Math.atan2(n.z, n.x)
      }
      goal.x = p.x + Math.cos(heading) * HOVER_LOOK_AHEAD
      goal.z = p.z + Math.sin(heading) * HOVER_LOOK_AHEAD
      goal.speed = 45
      goal.altitude = undefined
      goal.special = false
      goal.keepWings = false
      goal.tow = false
    }

    ride.pilot.drive(goal, input, dt)
    return true
  }

  private endRide(botId: number): void {
    const ride = this.rides.get(botId)
    if (!ride) return
    this.rides.delete(botId)
    const info = this.hooks.bot(botId)
    if (info && info.brain.directive === ride.directive) {
      info.brain.directive = null
      info.brain.mind?.reset()
    }
  }

  private endAll(): void {
    for (const botId of [...this.rides.keys()]) this.endRide(botId)
  }
}
