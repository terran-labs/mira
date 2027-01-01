/**
 * Curious greeting, turnaround tow invitation, and exhilarating breaching tow ride (#1150).
 *
 * Owner feedback (24 December 2026):
 * - Whale sharks feel curious and welcoming toward approaching players and hovercrafts.
 * - Getting a grapple tow is gated on a readable welcoming gesture: the shark approaches,
 *   nods and gently nudges toward the player, then flips around smoothly and briskly with a
 *   tail flick to invite the player to hook on.
 * - Once hooked, the shark accelerates rapidly into a fast open-ocean tow ride and performs
 *   fluid arched breaching leaps that physically launch the towed craft airborne with water
 *   splashing everywhere.
 *
 * Non-violent exploration invariant: there are no fleeing, flinching, or distressed states.
 * All motion stays over safe open ocean (probed via `safeAt`) and keeps every transform finite.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { safeAt, type WhaleSharkPlan } from './plan'
import { clearLeap, type SharkTraffic } from './traffic'
import { archedBreachSample, newPose, whaleSharkPose, type WhaleSharkInterest, type WhaleSharkPose } from './pose'

export type WhaleSharkInteractionStage =
  | 'idle'
  | 'approach'
  | 'greet'
  | 'turnaround'
  | 'invite'
  | 'towing'
  | 'return'

export interface WhaleSharkFlex {
  /** Spine vertical arch (-1 takeoff pull-up .. +1 convex cresting whale arch). */
  arch: number
  /** Welcoming head nod (-1..+1). */
  nod: number
  /** Crisp lateral tail flick (-1..+1) during turnaround / tow invitation. */
  tailFlick: number
  /** Bioluminescent welcoming pulse (0..1) signaling tow readiness. */
  inviteGlow: number
}

export interface WhaleSharkInteractionEvent {
  kind: 'tailFlick' | 'wakeFoam' | 'towSplash'
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  radius: number
  mass: number
}

export interface WhaleSharkInteractionSnapshot {
  stage: WhaleSharkInteractionStage
  family: number
  member: number
  inviting: boolean
  towing: boolean
  breaching: boolean
  stageTime: number
  breachCount: number
  speed: number
  arch: number
  nod: number
  tailFlick: number
  inviteGlow: number
}

const TAU = Math.PI * 2
const DETECT_RANGE_M = 72
const ABORT_RANGE_M = 115
const GREET_DISTANCE_M = 13.5
const GREET_DURATION_S = 2.5
const TURNAROUND_DURATION_S = 1.65
const INVITE_DURATION_S = 16.0
const RETURN_DURATION_S = 2.6
const COOLDOWN_S = 4.5
const TOW_CRUISE_SPEED_MS = 18.0
const TOW_BREACH_DIP_SPEED_MS = 11.5
const TOW_BREACH_SPEED_MS = 23.0
const TOW_FIRST_BREACH_S = 2.8
const TOW_BREACH_INTERVAL_S = 7.6
const TOW_BREACH_DURATION_S = 4.8
const TOW_BREACH_TOP_SCALE = 0.72

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const smooth = (a: number, b: number, x: number): number => {
  const u = clamp((x - a) / (b - a), 0, 1)
  return u * u * (3 - 2 * u)
}
const bell = (u: number): number => {
  const v = clamp(u, 0, 1)
  const b = 4 * v * (1 - v)
  return b * b
}
function wrapAngle(a: number): number {
  let d = a % TAU
  if (d > Math.PI) d -= TAU
  if (d < -Math.PI) d += TAU
  return d
}

/**
 * Score candidate headings out to `reach` metres over `plan.grid` so a turnaround or fast tow
 * always points toward deep open ocean rather than an island or shallows.
 */
export function chooseOpenWaterHeading(
  plan: WhaleSharkPlan, x: number, z: number, preferredYaw: number, reach = 220,
): number {
  if (!plan.grid.n) return preferredYaw
  let bestYaw = preferredYaw
  let bestScore = -Infinity
  const probes = 16
  for (let i = 0; i < probes; i++) {
    const offset = (i / probes - 0.5) * TAU
    const yaw = wrapAngle(preferredYaw + offset)
    const fx = Math.sin(yaw), fz = Math.cos(yaw)
    let clearDist = 0
    for (let dist = 24; dist <= reach; dist += 24) {
      if (!safeAt(plan, x + fx * dist, z + fz * dist)) break
      clearDist = dist
    }
    // Strongly prefer deep open water while staying close to preferredYaw when equally clear.
    const alignBonus = 32 * Math.cos(offset)
    const score = clearDist + alignBonus
    if (score > bestScore) {
      bestScore = score
      bestYaw = yaw
    }
  }
  return bestYaw
}

/** True when a straight corridor ahead is safe ocean for an arched breach leap. */
function breachCorridorClear(plan: WhaleSharkPlan, x: number, z: number, yaw: number, dist = 120): boolean {
  if (!plan.grid.n) return true
  const fx = Math.sin(yaw), fz = Math.cos(yaw)
  for (let d = 20; d <= dist; d += 20) {
    if (!safeAt(plan, x + fx * d, z + fz * d)) return false
  }
  return true
}

export class WhaleSharkInteraction {
  constructor(private readonly traffic?: SharkTraffic) {}

  get towing(): boolean { return this.stage === 'towing' }
  get breaching(): boolean { return this.towing && this.breachElapsed >= 0 }

  private stage: WhaleSharkInteractionStage = 'idle'
  private fi = -1
  private mi = -1
  private length = 14
  private stageTime = 0
  private totalTime = 0
  private x = 0
  private y = 0
  private z = 0
  private vx = 0
  private vy = 0
  private vz = 0
  private yaw = 0
  private pitch = 0
  private bank = 0
  private speed = 0
  private turn = 0
  private tail = 0
  private arch = 0
  private nod = 0
  private tailFlick = 0
  private inviteGlow = 0

  // Greeting / turnaround kinematics
  private greetAnchorX = 0
  private greetAnchorZ = 0
  private greetFacingYaw = 0
  private turnStartYaw = 0
  private turnDeltaYaw = Math.PI
  private flickSplashSent = false
  private inviteFlickClock = 0

  // Tow & breaching kinematics
  private hooked = false
  private towElapsed = 0
  private nextBreachAt = TOW_FIRST_BREACH_S
  private breachElapsed = -1
  private breachRollSign = 1
  private breachCount = 0
  private wakeClock = 0

  // Return blend & cooldowns
  private returnStart = newPose()
  private returnDuration = RETURN_DURATION_S
  private readonly cooldownUntil = new Map<string, number>()
  private globalCooldownUntil = -Infinity
  private readonly basePose = newPose()
  private clockNow = 0

  readonly events: WhaleSharkInteractionEvent[] = []

  reset(): void {
    this.stage = 'idle'
    this.fi = -1
    this.mi = -1
    this.stageTime = 0
    this.hooked = false
    this.breachElapsed = -1
    this.breachCount = 0
    this.arch = 0
    this.nod = 0
    this.tailFlick = 0
    this.inviteGlow = 0
    this.cooldownUntil.clear()
    this.globalCooldownUntil = -Infinity
    this.events.length = 0
  }

  /** True when the given shark is currently managed by an active interaction. */
  owns(fi: number, mi: number): boolean {
    return this.stage !== 'idle' && this.fi === fi && this.mi === mi
  }

  /** True when a player's grapple is welcomed to hook onto `(fi, mi)` (#1150 tow gate). */
  mayPlayerHook(fi: number, mi: number): boolean {
    if (!this.owns(fi, mi)) return false
    if (this.stage === 'invite' || this.stage === 'towing') return true
    // Allow latching in the final tail-flick presentation of turnaround as well.
    return this.stage === 'turnaround' && this.stageTime >= TURNAROUND_DURATION_S * 0.55
  }

  /** True while a shark is actively inviting the local player to hook on. */
  get inviting(): boolean {
    return this.stage === 'invite' || (this.stage === 'turnaround' && this.stageTime >= TURNAROUND_DURATION_S * 0.55)
  }

  /** Notify when a player hooks or unhooks an adult shark. */
  setHooked(fi: number, mi: number, on: boolean): void {
    if (on) {
      if (this.owns(fi, mi)) {
        this.hooked = true
        if (this.stage !== 'towing') {
          this.stage = 'towing'
          this.stageTime = 0
          this.towElapsed = 0
          this.nextBreachAt = TOW_FIRST_BREACH_S
          this.breachElapsed = -1
          this.breachCount = 0
          this.wakeClock = 0
        }
      }
      return
    }
    if (this.owns(fi, mi) && this.hooked) {
      this.hooked = false
      if (this.stage === 'towing') this.beginReturn()
    }
  }

  /**
   * Captures and tests: immediately start a curious greeting for adult `(fi, mi)` toward `player`
   * from its current scheduled pose, skipping cooldowns.
   */
  triggerGreeting(
    plan: WhaleSharkPlan, fi: number, mi: number, t: number,
    player: { x: number; y: number; z: number },
    interest: WhaleSharkInterest | null = null,
  ): boolean {
    const fam = plan.families[fi]
    const m = fam?.members[mi]
    if (!fam || !m || !m.adult) return false
    const base = whaleSharkPose(plan, fi, mi, t, this.basePose, interest)
    this.startApproach(plan, fi, mi, m.length, base, player)
    return true
  }

  /** Read-only snapshot for HUD, captures, and tests. */
  snapshot(): WhaleSharkInteractionSnapshot {
    return {
      stage: this.stage,
      family: this.fi,
      member: this.mi,
      inviting: this.inviting,
      towing: this.stage === 'towing',
      breaching: this.breaching,
      stageTime: this.stageTime,
      breachCount: this.breachCount,
      speed: this.speed,
      arch: this.arch,
      nod: this.nod,
      tailFlick: this.tailFlick,
      inviteGlow: this.inviteGlow,
    }
  }

  /** Advance the interaction by `dt` seconds against the player's live vehicle position. */
  step(
    plan: WhaleSharkPlan, t: number, dt: number,
    player: { x: number; y: number; z: number } | null,
    interestOf?: (fi: number) => WhaleSharkInterest | null,
  ): void {
    this.events.length = 0
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0
    if (safeDt <= 0 || !plan.families.length) return
    this.clockNow += safeDt
    this.totalTime += safeDt

    if (this.stage === 'idle') {
      if (this.clockNow < this.globalCooldownUntil) return
      if (!player || !Number.isFinite(player.x + player.y + player.z)) return
      if (player.y > plan.sea + 16) return
      // Find the nearest eligible adult whale shark within DETECT_RANGE_M over safe ocean.
      let bestDist = DETECT_RANGE_M
      let pick: { fi: number; mi: number; length: number; pose: WhaleSharkPose } | null = null
      for (let fi = 0; fi < plan.families.length; fi++) {
        const fam = plan.families[fi]
        const interest = interestOf?.(fi) ?? null
        for (let mi = 0; mi < fam.members.length; mi++) {
          const m = fam.members[mi]
          if (!m.adult) continue
          const cool = this.cooldownUntil.get(`${fi}:${mi}`) ?? -Infinity
          if (this.clockNow < cool) continue
          const p = whaleSharkPose(plan, fi, mi, t, this.basePose, interest)
          if (p.mood === 'breach') continue
          const dx = wrapDelta(player.x, p.x, plan.size)
          const dz = wrapDelta(player.z, p.z, plan.size)
          const d = Math.hypot(dx, dz)
          if (d < bestDist && (!plan.grid.n || safeAt(plan, p.x, p.z))) {
            bestDist = d
            pick = { fi, mi, length: m.length, pose: { ...p } }
          }
        }
      }
      if (pick) this.startApproach(plan, pick.fi, pick.mi, pick.length, pick.pose, player)
      return
    }

    const fam = plan.families[this.fi]
    const m = fam?.members[this.mi]
    if (!fam || !m) {
      this.reset()
      return
    }
    this.stageTime += safeDt

    if (this.stage === 'return') {
      this.stepReturn(plan, fam, m, t, safeDt, interestOf?.(this.fi) ?? null)
      return
    }

    // If player vanished or left far away while not hooked, return smoothly to scheduled route.
    if (!this.hooked) {
      if (!player || !Number.isFinite(player.x + player.y + player.z) || player.y > plan.sea + 22) {
        this.beginReturn()
        return
      }
      const dxP = wrapDelta(this.x, player.x, plan.size)
      const dzP = wrapDelta(this.z, player.z, plan.size)
      if (Math.hypot(dxP, dzP) > ABORT_RANGE_M) {
        this.beginReturn()
        return
      }
    }

    if (this.stage === 'approach' && player) this.stepApproach(plan, m, safeDt, player)
    else if (this.stage === 'greet' && player) this.stepGreet(plan, m, safeDt, player)
    else if (this.stage === 'turnaround') this.stepTurnaround(plan, m, safeDt)
    else if (this.stage === 'invite' && player) this.stepInvite(plan, m, safeDt, player)
    else if (this.stage === 'towing') this.stepTowing(plan, m, safeDt)
  }

  /** Write the live pose of `(fi, mi)` if owned by this interaction, plus shader flex values. */
  applyPose(fi: number, mi: number, out: WhaleSharkPose, flex?: WhaleSharkFlex): boolean {
    if (!this.owns(fi, mi)) {
      if (flex) { flex.arch = out.arch; flex.nod = 0; flex.tailFlick = 0; flex.inviteGlow = 0 }
      return false
    }
    out.x = this.x
    out.y = this.y
    out.z = this.z
    out.vx = this.vx
    out.vy = this.vy
    out.vz = this.vz
    out.yaw = this.yaw
    out.pitch = this.pitch
    out.bank = this.bank
    out.arch = this.arch
    out.speed = this.speed
    out.turn = this.turn
    out.tail = this.tail
    out.mood = this.breaching ? 'breach' : 'curious'
    if (flex) {
      flex.arch = this.arch
      flex.nod = this.nod
      flex.tailFlick = this.tailFlick
      flex.inviteGlow = this.inviteGlow
    }
    return true
  }

  private startApproach(
    plan: WhaleSharkPlan, fi: number, mi: number, length: number,
    base: WhaleSharkPose, player: { x: number; y: number; z: number },
  ): void {
    this.stage = 'approach'
    this.fi = fi
    this.mi = mi
    this.length = length
    this.stageTime = 0
    this.hooked = false
    this.x = base.x
    this.y = base.y
    this.z = base.z
    this.vx = base.vx
    this.vy = base.vy
    this.vz = base.vz
    this.yaw = base.yaw
    this.pitch = base.pitch
    this.bank = base.bank
    this.speed = Math.max(3, base.speed)
    this.turn = base.turn
    this.tail = base.tail
    this.arch = 0
    this.nod = 0
    this.tailFlick = 0
    this.inviteGlow = 0.12
    this.flickSplashSent = false
    this.breachElapsed = -1
    this.breachCount = 0
    // If already very close to the player, transition quickly to greeting once facing them.
    const dx = wrapDelta(this.x, player.x, plan.size)
    const dz = wrapDelta(this.z, player.z, plan.size)
    this.greetFacingYaw = Math.atan2(dx, dz)
  }

  private stepApproach(plan: WhaleSharkPlan, m: { beat: number }, dt: number, player: { x: number; y: number; z: number }): void {
    const dx = wrapDelta(this.x, player.x, plan.size)
    const dz = wrapDelta(this.z, player.z, plan.size)
    const dist = Math.hypot(dx, dz)
    const wantYaw = dist > 0.5 ? Math.atan2(dx, dz) : this.yaw
    const dyaw = wrapAngle(wantYaw - this.yaw)
    const maxTurn = 1.15
    const turnRate = clamp(dyaw * 2.2, -maxTurn, maxTurn)
    this.yaw = wrapAngle(this.yaw + turnRate * dt)
    this.turn = turnRate
    this.bank += (clamp(turnRate * 0.42, -0.45, 0.45) - this.bank) * Math.min(1, dt * 4)

    // Swim curiously toward the player, slowing down smoothly as it closes within ~20 m.
    const wantSpeed = clamp(2.5 + (dist - GREET_DISTANCE_M) * 0.24, 3.0, 9.2)
    this.speed += (wantSpeed - this.speed) * Math.min(1, dt * 3.0)
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw)
    const nextX = this.x + fx * this.speed * dt
    const nextZ = this.z + fz * this.speed * dt
    const canAdvance = !plan.grid.n || safeAt(plan, nextX, nextZ)
    if (canAdvance) {
      this.x = wrapCoord(nextX, plan.size)
      this.z = wrapCoord(nextZ, plan.size)
      this.vx = fx * this.speed
      this.vz = fz * this.speed
    } else {
      // Hold at edge of deep water facing the player so it never enters land/shallows.
      this.speed *= Math.max(0, 1 - dt * 3)
      this.vx = fx * this.speed
      this.vz = fz * this.speed
    }

    // Rise smoothly near the surface so the player clearly sees the spotted back and broad head.
    const targetY = plan.sea - Math.max(1.55, 0.125 * this.length)
    const prevY = this.y
    this.y += (targetY - this.y) * Math.min(1, dt * 2.2)
    this.vy = (this.y - prevY) / dt
    this.pitch += (clamp(Math.atan2(this.vy, Math.max(3, this.speed)), -0.35, 0.35) - this.pitch) * Math.min(1, dt * 4)
    this.arch += (0 - this.arch) * Math.min(1, dt * 4)
    this.nod = 0
    this.tailFlick = 0
    this.inviteGlow = clamp(0.15 + 0.25 * (1 - dist / DETECT_RANGE_M), 0.15, 0.4)
    this.tail += TAU * m.beat * (0.85 + 0.12 * this.speed) * dt

    if ((dist <= GREET_DISTANCE_M + 1.5 && Math.abs(dyaw) < 0.45) || (dist <= 20 && !canAdvance) || this.stageTime > 6.0) {
      this.stage = 'greet'
      this.stageTime = 0
      this.greetAnchorX = this.x
      this.greetAnchorZ = this.z
      this.greetFacingYaw = wantYaw
    }
  }

  private stepGreet(plan: WhaleSharkPlan, m: { beat: number }, dt: number, player: { x: number; y: number; z: number }): void {
    const u = clamp(this.stageTime / GREET_DURATION_S, 0, 1)
    const dx = wrapDelta(this.x, player.x, plan.size)
    const dz = wrapDelta(this.z, player.z, plan.size)
    const dist = Math.hypot(dx, dz)
    const wantYaw = dist > 1 ? Math.atan2(dx, dz) : this.greetFacingYaw
    const dyaw = wrapAngle(wantYaw - this.yaw)
    this.turn = clamp(dyaw * 2.4, -0.9, 0.9)
    this.yaw = wrapAngle(this.yaw + this.turn * dt)

    // Gentle forward nudge toward the player during the middle of the greeting, keeping a safe non-violent margin (~8.5 m).
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw)
    const nudgeSpeed = dist > 9.2 ? 2.6 * bell((u - 0.15) / 0.7) : 0.45
    const nextX = this.x + fx * nudgeSpeed * dt
    const nextZ = this.z + fz * nudgeSpeed * dt
    if (!plan.grid.n || safeAt(plan, nextX, nextZ)) {
      this.x = wrapCoord(nextX, plan.size)
      this.z = wrapCoord(nextZ, plan.size)
      this.vx = fx * nudgeSpeed
      this.vz = fz * nudgeSpeed
    } else {
      this.vx = 0
      this.vz = 0
    }
    this.speed = Math.hypot(this.vx, this.vz)

    // Two unmistakable welcoming head nods + gentle nose breaking the sunlit waterline.
    const nodEnv = bell(u)
    const nodWave = Math.sin(u * 2.0 * TAU) * nodEnv
    this.nod = clamp(nodWave * 1.15, -1, 1)
    const targetY = plan.sea - Math.max(0.85, 0.072 * this.length) + 0.52 * nodWave
    const prevY = this.y
    this.y += (targetY - this.y) * Math.min(1, dt * 6)
    this.vy = (this.y - prevY) / dt
    this.pitch = clamp(0.18 * nodWave, -0.28, 0.28)
    this.bank += (0.08 * Math.sin(u * TAU) - this.bank) * Math.min(1, dt * 5)
    this.arch = -0.18 * nodWave
    this.tailFlick = 0
    this.inviteGlow = 0.35 + 0.45 * smooth(0.1, 0.9, u)
    this.tail += TAU * m.beat * 0.85 * dt

    if (this.stageTime >= GREET_DURATION_S) {
      // Flip smoothly and fairly rapidly (~165-180 deg) toward the clearest deep open-water course.
      const awayYaw = wrapAngle(wantYaw + Math.PI)
      const targetYaw = chooseOpenWaterHeading(plan, this.x, this.z, awayYaw, 240)
      let delta = wrapAngle(targetYaw - this.yaw)
      // Ensure a dramatic visible flip (at least 115 deg) even if player moved around behind.
      if (Math.abs(delta) < 1.9) delta = delta >= 0 ? Math.PI : -Math.PI
      this.turnStartYaw = this.yaw
      this.turnDeltaYaw = delta
      this.flickSplashSent = false
      this.stage = 'turnaround'
      this.stageTime = 0
    }
  }

  private stepTurnaround(plan: WhaleSharkPlan, m: { beat: number }, dt: number): void {
    const u = clamp(this.stageTime / TURNAROUND_DURATION_S, 0, 1)
    // Smooth, rapid S-curve flip: fast through the middle, snapping cleanly onto the open-water heading.
    const ease = smooth(0, 0.82, u)
    const prevYaw = this.yaw
    this.yaw = wrapAngle(this.turnStartYaw + this.turnDeltaYaw * ease)
    this.turn = wrapAngle(this.yaw - prevYaw) / dt

    // Brisk carving speed through the turnaround so the 14 m body arcs cleanly with visible bank.
    const wantSpeed = 5.2 + 3.6 * bell(u)
    this.speed += (wantSpeed - this.speed) * Math.min(1, dt * 5)
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw)
    const nextX = this.x + fx * this.speed * dt
    const nextZ = this.z + fz * this.speed * dt
    if (!plan.grid.n || safeAt(plan, nextX, nextZ)) {
      this.x = wrapCoord(nextX, plan.size)
      this.z = wrapCoord(nextZ, plan.size)
      this.vx = fx * this.speed
      this.vz = fz * this.speed
    } else {
      this.vx = 0
      this.vz = 0
    }

    const targetY = plan.sea - Math.max(1.5, 0.115 * this.length)
    const prevY = this.y
    this.y += (targetY - this.y) * Math.min(1, dt * 4)
    this.vy = (this.y - prevY) / dt
    this.pitch += (0 - this.pitch) * Math.min(1, dt * 5)
    // Expressive banking lean into the rapid flip.
    const bankWant = clamp(this.turn * 0.28, -0.58, 0.58)
    this.bank += (bankWant - this.bank) * Math.min(1, dt * 7)
    this.arch = 0.12 * bell(u)
    this.nod = 0
    this.inviteGlow = 0.75 + 0.25 * smooth(0.4, 0.85, u)

    // Crisp inviting tail flick right as the shark finishes turning around (u = 0.56..1.0).
    if (u >= 0.56) {
      const fu = clamp((u - 0.56) / 0.44, 0, 1)
      const flickDir = this.turnDeltaYaw >= 0 ? 1 : -1
      this.tailFlick = Math.sin(fu * Math.PI * 1.5) * (1 - fu * 0.35) * flickDir
      if (!this.flickSplashSent && fu >= 0.22) {
        this.flickSplashSent = true
        const tailX = wrapCoord(this.x - fx * this.length * 0.5, plan.size)
        const tailZ = wrapCoord(this.z - fz * this.length * 0.5, plan.size)
        this.events.push({
          kind: 'tailFlick',
          x: tailX,
          y: plan.sea,
          z: tailZ,
          vx: -fx * 4.5 + fz * 3.5 * flickDir,
          vy: 7.5,
          vz: -fz * 4.5 - fx * 3.5 * flickDir,
          radius: 0.14 * this.length,
          mass: 160 * (this.length / 14) ** 3,
        })
      }
    } else {
      this.tailFlick = 0
    }
    this.tail += TAU * m.beat * (1.2 + 0.2 * this.speed) * dt

    if (this.stageTime >= TURNAROUND_DURATION_S) {
      this.stage = 'invite'
      this.stageTime = 0
      this.inviteFlickClock = 0
      this.tailFlick = 0
    }
  }

  private stepInvite(plan: WhaleSharkPlan, m: { beat: number }, dt: number, player: { x: number; y: number; z: number }): void {
    // Steer gently along open water while keeping an inviting pace right ahead of the player.
    const wantYaw = chooseOpenWaterHeading(plan, this.x, this.z, this.yaw, 200)
    const dyaw = wrapAngle(wantYaw - this.yaw)
    this.turn = clamp(dyaw * 1.2, -0.5, 0.5)
    this.yaw = wrapAngle(this.yaw + this.turn * dt)

    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw)
    const dxP = wrapDelta(player.x, this.x, plan.size)
    const dzP = wrapDelta(player.z, this.z, plan.size)
    const dist = Math.hypot(dxP, dzP)
    // Pace generously: cruise slowly if getting ahead (> 24 m), pick up gently if player pulls close.
    const wantSpeed = dist > 26 ? 3.2 : dist < 13 ? 6.2 : 4.8
    this.speed += (wantSpeed - this.speed) * Math.min(1, dt * 3)
    const nextX = this.x + fx * this.speed * dt
    const nextZ = this.z + fz * this.speed * dt
    if (!plan.grid.n || safeAt(plan, nextX, nextZ)) {
      this.x = wrapCoord(nextX, plan.size)
      this.z = wrapCoord(nextZ, plan.size)
      this.vx = fx * this.speed
      this.vz = fz * this.speed
    } else {
      this.vx = 0
      this.vz = 0
    }

    const targetY = plan.sea - Math.max(1.55, 0.115 * this.length)
    const prevY = this.y
    this.y += (targetY - this.y) * Math.min(1, dt * 3)
    this.vy = (this.y - prevY) / dt
    this.pitch += (0 - this.pitch) * Math.min(1, dt * 4)
    this.bank += (clamp(this.turn * 0.25, -0.35, 0.35) - this.bank) * Math.min(1, dt * 4)
    this.arch = 0
    this.nod = 0
    this.inviteGlow = 0.8 + 0.2 * Math.sin(this.stageTime * 3.8)

    // Rhythmic beckoning tail flick every 2.6 s so the invite stays unmistakably alive.
    this.inviteFlickClock += dt
    const cyc = this.inviteFlickClock % 2.6
    if (cyc < 0.55) {
      const fu = cyc / 0.55
      this.tailFlick = Math.sin(fu * Math.PI * 2) * 0.72 * (1 - fu * 0.3)
    } else {
      this.tailFlick = 0
    }
    this.tail += TAU * m.beat * (1.0 + 0.14 * this.speed) * dt

    if (this.stageTime >= INVITE_DURATION_S) this.beginReturn()
  }

  private stepTowing(plan: WhaleSharkPlan, m: { beat: number }, dt: number): void {
    this.towElapsed += dt
    this.nod = 0
    this.tailFlick = 0
    this.inviteGlow = 0.55 + 0.25 * Math.sin(this.towElapsed * 4.5)

    // Trigger an exhilarating arched breach on cadence whenever open water ahead is clear!
    if (this.breachElapsed < 0 && this.towElapsed >= this.nextBreachAt) {
      const end = { x: this.x + 125 * Math.sin(this.yaw), y: plan.sea, z: this.z + 125 * Math.cos(this.yaw) }
      const open = !this.traffic || clearLeap(plan, this.traffic.vehicles(), this.length,
        { x: this.x, y: this.y, z: this.z }, end, 0, TOW_BREACH_DURATION_S, this.traffic.self?.())
      if (open && breachCorridorClear(plan, this.x, this.z, this.yaw, 125)) {
        this.breachElapsed = 0
        this.breachRollSign = (this.breachCount & 1) === 0 ? 1 : -1
        this.breachCount++
      } else {
        // Re-check shortly once steered clear of islands.
        this.nextBreachAt = this.towElapsed + 1.0
      }
    }

    const breaching = this.breachElapsed >= 0
    // Keep course straight during the airborne breach; steer gently around islands while swimming.
    let turnRate = 0
    if (!breaching || this.breachElapsed < TOW_BREACH_DURATION_S * 0.16) {
      const openYaw = chooseOpenWaterHeading(plan, this.x, this.z, this.yaw, 240)
      const dyaw = wrapAngle(openYaw - this.yaw)
      // Gentle playful ocean weave when deep water is wide open.
      const weave = Math.abs(dyaw) < 0.25 ? 0.14 * Math.sin(this.towElapsed * 0.42) : 0
      turnRate = clamp(dyaw * 1.4 + weave, -0.65, 0.65)
    }
    this.yaw = wrapAngle(this.yaw + turnRate * dt)
    this.turn = turnRate

    // Rapid, thrilling tow acceleration from ~5 m/s up to ~18 m/s (and ~23 m/s surging out of a breach!).
    const accelRamp = smooth(0, 2.5, this.towElapsed)
    let wantSpeed = 5.5 + (TOW_CRUISE_SPEED_MS - 5.5) * accelRamp
    if (breaching) {
      const bu = clamp(this.breachElapsed / TOW_BREACH_DURATION_S, 0, 1)
      // Brief coil during the gathering dive so the towed craft closes slightly, then an explosive
      // forward-upward burst that whips the tow cord taut at a steep launch angle.
      if (bu < 0.22) {
        wantSpeed = TOW_CRUISE_SPEED_MS - (TOW_CRUISE_SPEED_MS - TOW_BREACH_DIP_SPEED_MS) * bell(bu / 0.22)
      } else {
        wantSpeed = TOW_CRUISE_SPEED_MS + (TOW_BREACH_SPEED_MS - TOW_CRUISE_SPEED_MS) * bell((bu - 0.16) / 0.68)
      }
    }
    this.speed += (wantSpeed - this.speed) * Math.min(1, dt * 5.2)
    const fx = Math.sin(this.yaw), fz = Math.cos(this.yaw)
    const nextX = this.x + fx * this.speed * dt
    const nextZ = this.z + fz * this.speed * dt
    if (!plan.grid.n || safeAt(plan, nextX, nextZ) || breaching) {
      this.x = wrapCoord(nextX, plan.size)
      this.z = wrapCoord(nextZ, plan.size)
      this.vx = fx * this.speed
      this.vz = fz * this.speed
    } else {
      // If somehow boxed into a narrow inlet, turn swiftly toward open water.
      const escapeYaw = chooseOpenWaterHeading(plan, this.x, this.z, wrapAngle(this.yaw + Math.PI * 0.6), 240)
      this.yaw = wrapAngle(this.yaw + clamp(wrapAngle(escapeYaw - this.yaw), -1.4 * dt, 1.4 * dt))
      this.vx = Math.sin(this.yaw) * this.speed * 0.5
      this.vz = Math.cos(this.yaw) * this.speed * 0.5
    }

    const baseDepth = plan.sea - Math.max(1.85, 0.13 * this.length)
    const prevY = this.y
    if (breaching) {
      this.breachElapsed += dt
      const u = clamp(this.breachElapsed / TOW_BREACH_DURATION_S, 0, 1)
      const sample = archedBreachSample(u, this.length, plan.sea, baseDepth, this.breachRollSign, TOW_BREACH_TOP_SCALE)
      // Deep gathering dip right before takeoff for a springy upward whip on the tow cord.
      const extraDip = 1.6 * bell(Math.min(1, u / 0.24))
      this.y = sample.y - extraDip
      this.vy = (this.y - prevY) / dt
      const hv = Math.hypot(this.vx, this.vz)
      const targetPitch = clamp(Math.atan2(this.vy, Math.max(hv, 2.5)) + sample.pitchLead, -1.05, 1.05)
      this.pitch += (targetPitch - this.pitch) * Math.min(1, dt * 12)
      this.bank = sample.bank
      this.arch = sample.arch
      if (this.breachElapsed >= TOW_BREACH_DURATION_S) {
        this.breachElapsed = -1
        this.nextBreachAt = this.towElapsed + TOW_BREACH_INTERVAL_S
      }
    } else {
      const skimY = baseDepth + 0.35 * Math.sin(this.towElapsed * 1.3)
      this.y += (skimY - this.y) * Math.min(1, dt * 3.5)
      this.vy = (this.y - prevY) / dt
      const hv = Math.hypot(this.vx, this.vz)
      this.pitch += (clamp(Math.atan2(this.vy, Math.max(hv, 4)), -0.4, 0.4) - this.pitch) * Math.min(1, dt * 6)
      this.bank += (clamp(turnRate * 0.55, -0.5, 0.5) - this.bank) * Math.min(1, dt * 5)
      this.arch += (0 - this.arch) * Math.min(1, dt * 5)

      // Boiling wake foam and surface spray during the high-speed tow sprint.
      this.wakeClock += dt
      if (this.speed > 10 && this.wakeClock >= 0.18) {
        this.wakeClock = 0
        this.events.push({
          kind: 'wakeFoam',
          x: wrapCoord(this.x - fx * this.length * 0.25, plan.size),
          y: plan.sea,
          z: wrapCoord(this.z - fz * this.length * 0.25, plan.size),
          vx: this.vx,
          vy: 0,
          vz: this.vz,
          radius: 0.22 * this.length,
          mass: 0,
        })
      }
    }

    const strokeBoost = breaching ? 1.7 : 1.0 + 0.12 * this.speed
    this.tail += TAU * m.beat * strokeBoost * dt
  }

  private beginReturn(): void {
    this.stage = 'return'
    this.stageTime = 0
    this.returnDuration = RETURN_DURATION_S
    this.breachElapsed = -1
    this.hooked = false
    this.returnStart.x = this.x
    this.returnStart.y = this.y
    this.returnStart.z = this.z
    this.returnStart.yaw = this.yaw
    this.returnStart.pitch = this.pitch
    this.returnStart.bank = this.bank
    this.returnStart.speed = this.speed
    this.returnStart.arch = this.arch
    this.cooldownUntil.set(`${this.fi}:${this.mi}`, this.clockNow + COOLDOWN_S)
    this.globalCooldownUntil = this.clockNow + RETURN_DURATION_S + 2.5
  }

  private stepReturn(
    plan: WhaleSharkPlan, _fam: unknown, m: { beat: number }, t: number, dt: number,
    interest: WhaleSharkInterest | null,
  ): void {
    const target = whaleSharkPose(plan, this.fi, this.mi, t, this.basePose, interest)
    // Scale return blend time by distance so returning from a long tow ride swims smoothly (<= 14 m/s) instead of zipping.
    if (this.stageTime <= dt * 1.5) {
      const dist0 = Math.hypot(wrapDelta(this.x, target.x, plan.size), wrapDelta(this.z, target.z, plan.size))
      this.returnDuration = clamp(dist0 / 11, RETURN_DURATION_S, 24)
    }
    const u = clamp(this.stageTime / this.returnDuration, 0, 1)
    const w = smooth(0, 1, u)
    const prevX = this.x, prevY = this.y, prevZ = this.z
    const dx = wrapDelta(this.returnStart.x, target.x, plan.size)
    const dz = wrapDelta(this.returnStart.z, target.z, plan.size)
    const goalX = this.returnStart.x + dx * w
    const goalZ = this.returnStart.z + dz * w
    const stepX = wrapDelta(prevX, goalX, plan.size)
    const stepZ = wrapDelta(prevZ, goalZ, plan.size)
    const stepLen = Math.hypot(stepX, stepZ)
    const maxStep = 14.5 * dt
    const scale = stepLen > maxStep && stepLen > 1e-6 ? maxStep / stepLen : 1
    this.x = wrapCoord(prevX + stepX * scale, plan.size)
    this.z = wrapCoord(prevZ + stepZ * scale, plan.size)
    this.y = this.returnStart.y + (target.y - this.returnStart.y) * w
    this.vx = wrapDelta(prevX, this.x, plan.size) / dt
    this.vy = (this.y - prevY) / dt
    this.vz = wrapDelta(prevZ, this.z, plan.size) / dt
    this.speed = Math.hypot(this.vx, this.vy, this.vz)
    this.yaw = wrapAngle(this.returnStart.yaw + wrapAngle(target.yaw - this.returnStart.yaw) * w)
    this.pitch = this.returnStart.pitch + (target.pitch - this.returnStart.pitch) * w
    this.bank = this.returnStart.bank + (target.bank - this.returnStart.bank) * w
    this.arch = this.returnStart.arch * (1 - w) + target.arch * w
    this.nod *= Math.max(0, 1 - dt * 5)
    this.tailFlick *= Math.max(0, 1 - dt * 5)
    this.inviteGlow *= Math.max(0, 1 - dt * 4)
    this.turn = target.turn * w
    this.tail += TAU * m.beat * dt

    const rem = Math.hypot(wrapDelta(this.x, target.x, plan.size), wrapDelta(this.z, target.z, plan.size))
    if (u >= 1 && (rem < 4 || this.stageTime >= this.returnDuration + 4)) {
      this.stage = 'idle'
      this.fi = -1
      this.mi = -1
      this.arch = 0
      this.nod = 0
      this.tailFlick = 0
      this.inviteGlow = 0
    }
  }
}
