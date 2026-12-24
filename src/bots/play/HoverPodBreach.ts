/**
 * Hovercraft bots breaching together (issue 455).
 *
 * Now and then, in Explore, two or three hovercraft bots that are near one another over deep
 * open water go under, form up side by side, sprint, and leave the sea together: up through the
 * surface in a line, over in an arc, and back in. Then each goes back to what it was doing.
 *
 * The coordinator only says where to go and what to do under water. Each bot is driven by the
 * same hovercraft pilot that drives it anywhere else (pilot/hovercraft.ts), through two hints
 * on its goal: `subMode` 'dive' or 'breach', and `subDepth`. The pilot alone toggles a craft's
 * submarine latch, so nothing here can leave a craft's controls out of step with its mode. In
 * the air the pilot lets go of the dive planes and the hull follows its arc (subPhysics.ts).
 *
 * It never moves a vehicle: it writes controls, as a person would. It gives up cleanly when
 * the water ahead turns shallow, when a bot cannot get under or falls behind, or when a bot is
 * wanted for something else (a race, a rescue, another directive).
 */
import { wrapDelta, wrapDistance } from '../../../shared/wrap'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { BrainDirective } from '../BotBrain'
import type { DriveGoal, Pilot } from '../pilot/types'

/** Water needed under the whole run, metres; the run's length; and how often the bed is read along it. */
export const POD_DEPTH = 8, POD_RUN = 140, POD_SAMPLE = 10
/** Bots in a pod: at least and at most. They must start within this of the leader, metres. */
export const POD_LEAST = 2, POD_MOST = 3, POD_GATHER = 120
/** Each bot's place in the line: metres to the leader's right, and metres ahead of it. Side by side, the wings a little back. */
export const POD_SLOTS: readonly { side: number; ahead: number }[] = [{ side: 0, ahead: 0 }, { side: 9, ahead: -4 }, { side: -9, ahead: -4 }]
/** The depth the pod holds under water, metres; the speed it forms up at, sprints at, and must reach to breach, m/s. */
export const POD_CRUISE_DEPTH = 4.5, POD_FORM_SPEED = 9, POD_SPRINT_SPEED = 24, POD_BREACH_SPEED = 18
/** The longest each part may take, seconds. */
export const POD_FORM_S = 16, POD_SPRINT_S = 7, POD_BREACH_S = 3.5, POD_ARC_S = 7
/** The run must have this much left when the pod breaches, metres: the arc comes down in it. */
export const POD_LANDING = 45
/** Seconds between looks for a pod, the chance one starts at each look, and the rest after one. */
const CHECK_S = 5, CHANCE = 0.18, REST_S = 75

export type PodPhase = 'form' | 'sprint' | 'breach' | 'arc'
export interface PodBot {
  id: number
  vehicle: Vehicle
  brain: { directive: BrainDirective | null; raceGoal?: unknown; clearTrouble(): void; mind?: { reset(): void } | null }
}
export interface PodHooks {
  now(): number
  /** Explore, with no race on. */
  explore(): boolean
  bots(): PodBot[]
  terrain: { wrapSize?: number; heightAt(x: number, z: number): number; liquidKindAt?(x: number, z: number): string | null; liquidHeightAt?(x: number, z: number): number; liquidLevelAt?(x: number, z: number): number }
  rescuing(botId: number): boolean
  /** The switch (bots.podBreach and the hovercraft's submarine mode). */
  enabled(): boolean
  pilot(vehicle: Vehicle): Pilot
  random?(): number
}

interface Member { bot: PodBot; pilot: Pilot; slot: number; goal: DriveGoal; directive: BrainDirective; airborne: boolean; wetAgain: boolean }
interface Pod { members: Member[]; x: number; z: number; dx: number; dz: number; phase: PodPhase; phaseAt: number; startedAt: number }

/** Metres of water over the bed at a place, or -Infinity where there is no water. */
export function podWaterDepth(terrain: PodHooks['terrain'], x: number, z: number): number {
  if (terrain.liquidKindAt?.(x, z) !== 'water') return -Infinity
  const surface = terrain.liquidLevelAt?.(x, z) ?? terrain.liquidHeightAt?.(x, z)
  return surface === undefined || !Number.isFinite(surface) ? -Infinity : surface - terrain.heightAt(x, z)
}

/**
 * Whether a run from (x, z) along the unit direction (dx, dz) has deep water the whole way: its
 * centre line and both wings, from `from` metres along it to `to`.
 */
export function podCorridorClear(terrain: PodHooks['terrain'], x: number, z: number, dx: number, dz: number, from = 0, to = POD_RUN): boolean {
  for (let s = from; s <= to; s += POD_SAMPLE) for (const side of [-12, 0, 12]) {
    if (!(podWaterDepth(terrain, x + dx * s - dz * side, z + dz * s + dx * side) >= POD_DEPTH)) return false
  }
  return true
}

/** A direction with a clear run from (x, z): the one asked for if it is clear, or the nearest of sixteen that is, or null. */
export function podHeading(terrain: PodHooks['terrain'], x: number, z: number, dx: number, dz: number): { dx: number; dz: number } | null {
  const base = Math.atan2(dz, dx)
  for (let k = 0; k < 16; k++) {
    // 0, +1, -1, +2, -2 ... sixteenths of a turn from the heading asked for.
    const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * Math.PI / 8
    const ux = Math.cos(a), uz = Math.sin(a)
    if (podCorridorClear(terrain, x, z, ux, uz)) return { dx: ux, dz: uz }
  }
  return null
}

export class HoverPodBreach {
  private pod: Pod | null = null
  private lastCheck = -Infinity
  private restUntil = -Infinity
  /** Pods started and finished whole this session, for tests and diagnostics. */
  started = 0
  completed = 0

  constructor(private readonly hooks: PodHooks) {}

  get phase(): PodPhase | null { return this.pod?.phase ?? null }
  get members(): readonly number[] { return this.pod?.members.map(m => m.bot.id) ?? [] }

  /** Once a frame, on the host. */
  update(): void {
    const now = this.hooks.now()
    if (!Number.isFinite(now)) return
    if (!this.hooks.enabled() || !this.hooks.explore()) { this.end(false); return }
    if (this.pod) { this.tend(now); return }
    if (now < this.restUntil || now - this.lastCheck < CHECK_S) return
    this.lastCheck = now
    if ((this.hooks.random ?? Math.random)() >= CHANCE) return
    this.tryStart(now)
  }

  /** Start a pod now if one can be made. True when it did. For the update above, and for tests and tools. */
  tryStart(now = this.hooks.now()): boolean {
    if (this.pod) return false
    const free = this.hooks.bots().filter(b => this.free(b))
    const w = this.hooks.terrain.wrapSize
    for (const leader of free) {
      const lp = leader.vehicle.body.translation()
      const near = free.filter(b => {
        if (b === leader) return false
        const bp = b.vehicle.body.translation()
        const d = w ? wrapDistance(lp.x, lp.z, bp.x, bp.z, w) : Math.hypot(bp.x - lp.x, bp.z - lp.z)
        return d <= POD_GATHER
      })
      if (near.length + 1 < POD_LEAST) continue
      const r = leader.vehicle.body.rotation()
      const fx = -2 * (r.x * r.z + r.w * r.y), fz = -(1 - 2 * (r.x * r.x + r.y * r.y)), len = Math.hypot(fx, fz) || 1
      const heading = podHeading(this.hooks.terrain, lp.x, lp.z, fx / len, fz / len)
      if (!heading) continue
      const pod: Pod = { members: [], x: lp.x, z: lp.z, dx: heading.dx, dz: heading.dz, phase: 'form', phaseAt: now, startedAt: now }
      for (const [slot, bot] of [leader, ...near.slice(0, POD_MOST - 1)].entries()) {
        const member: Member = { bot, pilot: this.hooks.pilot(bot.vehicle), slot, goal: { x: lp.x, z: lp.z, speed: 0 }, airborne: false, wetAgain: false, directive: null as unknown as BrainDirective }
        member.directive = { kind: 'control', step: (dt, input) => this.step(pod, member, dt, input) }
        bot.brain.clearTrouble()
        bot.brain.directive = member.directive
        pod.members.push(member)
      }
      this.pod = pod
      this.started++
      return true
    }
    return false
  }

  dispose(): void { this.end(false) }

  /** A hovercraft bot, in deep water, with nothing else asked of it. */
  private free(b: PodBot): boolean {
    if (b.vehicle.kind !== 'hovercraft' || !b.vehicle.body.isValid() || b.brain.directive || b.brain.raceGoal || this.hooks.rescuing(b.id)) return false
    const p = b.vehicle.body.translation()
    return podWaterDepth(this.hooks.terrain, p.x, p.z) >= POD_DEPTH
  }

  /** Metres a member is along the run, and to the right of its centre line. */
  private place(pod: Pod, v: Vehicle): { along: number; side: number; depth: number; speed: number } {
    const p = v.body.translation(), l = v.body.linvel()
    const w = this.hooks.terrain.wrapSize
    const rx = w ? wrapDelta(pod.x, p.x, w) : p.x - pod.x
    const rz = w ? wrapDelta(pod.z, p.z, w) : p.z - pod.z
    const surface = this.hooks.terrain.liquidLevelAt?.(p.x, p.z) ?? this.hooks.terrain.liquidHeightAt?.(p.x, p.z) ?? -Infinity
    return { along: rx * pod.dx + rz * pod.dz, side: -rx * pod.dz + rz * pod.dx, depth: surface - p.y, speed: Math.hypot(l.x, l.z) }
  }

  /** Move the pod through its parts, and give up when it cannot go on. */
  private tend(now: number): void {
    const pod = this.pod!
    for (const m of pod.members) {
      // Wanted elsewhere, or gone: the pod is over for everyone.
      if (!m.bot.vehicle.body.isValid() || m.bot.brain.directive !== m.directive || m.bot.brain.raceGoal || this.hooks.rescuing(m.bot.id)) { this.end(false); return }
    }
    const places = pod.members.map(m => this.place(pod, m.bot.vehicle))
    const lead = Math.max(...places.map(p => p.along)), since = now - pod.phaseAt
    const under = pod.members.every(m => m.bot.vehicle.wingsOpen)
    // The water ahead must stay deep for as long as the pod is going to be in or over it.
    if (pod.phase !== 'arc' && !podCorridorClear(this.hooks.terrain, pod.x, pod.z, pod.dx, pod.dz, Math.max(0, lead), Math.min(POD_RUN, Math.max(0, lead) + POD_LANDING))) { this.end(false); return }
    if (pod.phase === 'form') {
      const inLine = places.every((p, i) => Math.abs(p.side - POD_SLOTS[pod.members[i].slot].side) < 5 && p.depth > 1.5)
      if (under && inLine) this.enter(pod, 'sprint', now)
      else if (since > POD_FORM_S) this.end(false)
    } else if (pod.phase === 'sprint') {
      const slowest = Math.min(...places.map(p => p.speed))
      if (!under) this.end(false)
      else if (slowest >= POD_BREACH_SPEED && lead <= POD_RUN - POD_LANDING) this.enter(pod, 'breach', now)
      else if (since > POD_SPRINT_S || lead > POD_RUN - POD_LANDING) this.end(false)
    } else if (pod.phase === 'breach') {
      for (const [i, m] of pod.members.entries()) if (places[i].depth < -0.65) m.airborne = true
      if (pod.members.every(m => m.airborne)) this.enter(pod, 'arc', now)
      // A bot that never left the water was too slow or too deep: the rest have gone, let it be.
      else if (since > POD_BREACH_S) { if (pod.members.some(m => m.airborne)) this.enter(pod, 'arc', now); else this.end(false) }
    } else {
      for (const [i, m] of pod.members.entries()) if (m.airborne && places[i].depth > 0.5) m.wetAgain = true
      if (pod.members.every(m => m.wetAgain || !m.airborne) || since > POD_ARC_S) this.end(true)
    }
  }

  private enter(pod: Pod, phase: PodPhase, now: number): void { pod.phase = phase; pod.phaseAt = now }

  /** One bot's controls for this step. False once the pod is over, which hands the bot back to its own mind. */
  private step(pod: Pod, m: Member, dt: number, input: InputState): boolean {
    if (this.pod !== pod) return false
    const slot = POD_SLOTS[m.slot], here = this.place(pod, m.bot.vehicle)
    // Aim well ahead along the bot's own line, so it holds its place across the pod instead of converging.
    const ahead = pod.phase === 'form' ? Math.max(here.along, 0) + 30 + slot.ahead : POD_RUN + 60
    const rawX = pod.x + pod.dx * ahead - pod.dz * slot.side
    const rawZ = pod.z + pod.dz * ahead + pod.dx * slot.side
    const w = this.hooks.terrain.wrapSize
    if (w) {
      const p = m.bot.vehicle.body.translation()
      m.goal.x = p.x + wrapDelta(p.x, rawX, w)
      m.goal.z = p.z + wrapDelta(p.z, rawZ, w)
    } else {
      m.goal.x = rawX
      m.goal.z = rawZ
    }
    m.goal.speed = pod.phase === 'form' ? POD_FORM_SPEED : POD_SPRINT_SPEED
    m.goal.stopWithin = undefined
    m.goal.noReverse = true
    m.goal.subDepth = POD_CRUISE_DEPTH
    // In the arc the hint stays 'dive': the pilot lets go of the planes in the air, and takes the depth again once under.
    m.goal.subMode = pod.phase === 'breach' ? 'breach' : 'dive'
    m.pilot.drive(m.goal, input, dt)
    return true
  }

  private end(whole: boolean): void {
    const pod = this.pod
    if (!pod) return
    this.pod = null
    if (whole) this.completed++
    const now = this.hooks.now()
    if (Number.isFinite(now)) this.restUntil = now + (whole ? REST_S : REST_S * 0.3)
    for (const m of pod.members) if (m.bot.brain.directive === m.directive) { m.bot.brain.directive = null; m.bot.brain.mind?.reset() }
  }
}
