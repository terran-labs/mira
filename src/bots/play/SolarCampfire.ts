/**
 * Cyber Leviathan solar campfire Easter egg: when a Cyber Leviathan deploys its 3 x 3
 * photovoltaics array, nearby free bots drive or fly over, park in a campfire circle around
 * the canopy, attach zero-pull slack energy grapples so plasma beads stream from the Leviathan
 * into each bot, and trade snarky, grateful banter about clean unlimited solar energy.
 *
 * Host only, ticked every sample (~0.5 s) from HostBanter alongside SkyTow and HoverPodBreach.
 */
import { isBotId } from '../../../shared/protocol'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import { CYBER_CONFIG } from '../../vehicles/cyber/params'
import { isSafeGround, type BotBrain, type BotTerrain, type BrainDirective } from '../BotBrain'
import { botsSolarCampfire } from '../params'
import { createPilot } from '../pilot'
import type { DriveGoal, Pilot } from '../pilot/types'
import { hashString, seededRandom } from '../random'
import type { TowGear } from '../rescue/TowRescue'
import {
  CAMPFIRE_GHOST_STORIES,
  isCampfireNight,
  isGhostStoryRequest,
  type CampfireGhostStory,
} from './campfireStories'

/** Nominal campfire circle radius around the Leviathan centre, metres (clears deployed 3x3 wings + Hovercraft half-length + drift, #695). */
export const CAMPFIRE_RADIUS = 13.5
/** Keep-out radius around the Leviathan during approach and station-keeping so bots stay clear of the canopy. */
export const CAMPFIRE_KEEP_OUT = 11.0
/** Maximum distance from a deployed Leviathan within which free bots join the campfire, metres. */
export const CAMPFIRE_RANGE = 160
/** Maximum bots gathered in one campfire circle. */
export const CAMPFIRE_MAX_BOTS = 5
/** Seconds between unprompted campfire chat lines. */
export const CAMPFIRE_CHAT_MIN_S = 10
export const CAMPFIRE_CHAT_MAX_S = 15
/** Seconds between multi-beat space ghost story lines and listener reactions. */
export const CAMPFIRE_STORY_BEAT_MIN_S = 4.8
export const CAMPFIRE_STORY_BEAT_MAX_S = 6.5
/** Maximum spontaneous space ghost stories per campfire session (and cap when requested via chat). */
export const CAMPFIRE_MAX_STORIES = 2
export const CAMPFIRE_MAX_REQUESTED_STORIES = 5
/** Minimum gap between any two campfire banter lines, seconds. */
export const CAMPFIRE_MIN_LINE_GAP_S = 4.5
/** Cap on ongoing campfire chat lines per deployment session. */
export const CAMPFIRE_MAX_CHAT_LINES = 6

const APPROACH_TIMEOUT_S = 40
const PARK_TIMEOUT_S = 18
const HOOK_WAIT_S = 2.5
const RETRY_AT_S = 4.0
const HOST_DRIFT_LIMIT_M = 1.5
const RECHECK_INTERVAL_S = 1.0
const SLOT_HEIGHT_TOLERANCE_M = 6
/** Angular offset (radians) from Leviathan forward/aft axes so ring slots sit clear of the aft overhang. */
const SLOT_HEADING_OFFSET = Math.PI / 6

export interface CampfireSlot {
  x: number
  z: number
  angle: number
  radius: number
  stageX: number
  stageZ: number
}

export interface SolarCampfireHost {
  readonly id: number
  readonly name: string
  readonly vehicle: Vehicle
}

export interface SolarCampfireBot {
  readonly id: number
  readonly brain: BotBrain
  readonly vehicle: Vehicle
}

export interface SolarCampfireHooks {
  now(): number
  explore(): boolean
  hosts(): readonly SolarCampfireHost[]
  bots(): readonly SolarCampfireBot[]
  terrain: BotTerrain
  gear(botId: number): TowGear | null
  rescuing(botId: number): boolean
  distance(a: Vehicle, b: Vehicle): number
  sayEvent(botId: number, key: string, ctx: Record<string, string>, exempt?: boolean): boolean
  hour?(): number
  botName?(botId: number): string
  sayTemplate?(botId: number, template: string, ctx: Record<string, string>, exempt?: boolean): boolean
}

export interface SolarCampfireOptions {
  seed?: string
}

type MemberPhase = 'approach' | 'park' | 'hook' | 'charge'
type Control = Extract<BrainDirective, { kind: 'control' }>

interface CampfireMember {
  readonly botId: number
  readonly brain: BotBrain
  readonly vehicle: Vehicle
  readonly pilot: Pilot
  readonly gear: TowGear | null
  readonly slotIndex: number
  readonly slot: CampfireSlot
  control: Control
  phase: MemberPhase
  hooked: boolean
  fired: boolean
  releasedMiss: boolean
  attempts: number
  fireAt: number
}

interface ActiveCampfireStory {
  readonly story: CampfireGhostStory
  readonly tellerId: number
  beatIndex: number
  nextBeatAt: number
}

interface CampfireSession {
  readonly hostId: number
  readonly hostName: string
  readonly hostVehicle: Vehicle
  readonly anchorX: number
  readonly anchorZ: number
  readonly slots: CampfireSlot[]
  readonly usedSlots: Set<number>
  readonly dismissed: Set<number>
  readonly members: CampfireMember[]
  readonly startedAt: number
  lastLineAt: number
  joinSpoken: boolean
  hookSpokenCount: number
  chatCount: number
  nextChatAt: number
  lastSpeakerId: number | null
  hadHooked: boolean
  pendingHookAnnouncement: number | null
  readonly hookAnnounced: Set<number>
  story: ActiveCampfireStory | null
  storiesTold: number
  storyCap: number
  storyRequested: boolean
}

/** True when `v` is an upright, dry, non-Zorbed Cyber Leviathan with its solar canopy deployed. */
export function isSolarLeviathan(v: Vehicle): boolean {
  if (v.kind !== 'cyber' || !v.body.isValid() || v.zorbed) return false
  const solar = v as Vehicle & { solarActive?: boolean; config?: number; inLiquid?: boolean }
  if (solar.config !== undefined && solar.config !== CYBER_CONFIG.leviathan) return false
  if (solar.inLiquid) return false
  const r = v.body.rotation()
  const upY = 1 - 2 * (r.x * r.x + r.z * r.z)
  if (upY < 0.6) return false
  return Boolean(solar.solarActive)
}

function wrapNear(value: number, ref: number, wrapSize?: number): number {
  return wrapSize ? nearestImage(value, ref, wrapSize) : value
}

function deltaCoord(from: number, to: number, wrapSize?: number): number {
  return wrapSize ? wrapDelta(from, to, wrapSize) : to - from
}

/**
 * Compute evenly spaced campfire circle points around `(cx, cz)` outside the deployed solar canopy.
 * Avoids unsafe/liquid terrain and large elevation drops by nudging radius or angle slightly.
 */
export function campfireSlotPoints(
  cx: number,
  cz: number,
  cy: number,
  heading: number,
  count: number,
  terrain: BotTerrain,
  random: () => number = () => 0.5,
): CampfireSlot[] {
  const n = Math.max(1, count)
  const slots: CampfireSlot[] = []
  const radiiOffsets = [0, 1.5, -1.0, 3.0]
  const angleOffsets = [0, 0.22, -0.22, 0.45, -0.45]

  for (let i = 0; i < n; i++) {
    const baseAngle = heading + SLOT_HEADING_OFFSET + (i * Math.PI * 2) / n + (random() - 0.5) * 0.16
    const baseRadius = CAMPFIRE_RADIUS + (random() - 0.5) * 1.2
    let chosenAngle = baseAngle
    let chosenRadius = baseRadius
    let chosenX = cx + Math.cos(baseAngle) * baseRadius
    let chosenZ = cz + Math.sin(baseAngle) * baseRadius

    outer: for (let ai = 0; ai < angleOffsets.length; ai++) {
      const a = baseAngle + angleOffsets[ai]
      for (let ri = 0; ri < radiiOffsets.length; ri++) {
        const r = Math.max(CAMPFIRE_RADIUS - 1.5, baseRadius + radiiOffsets[ri])
        const sx = cx + Math.cos(a) * r
        const sz = cz + Math.sin(a) * r
        if (!isSafeGround(terrain, sx, sz)) continue
        const h = terrain.heightAt(sx, sz)
        if (Math.abs(h - cy) > SLOT_HEIGHT_TOLERANCE_M) continue
        chosenAngle = a
        chosenRadius = r
        chosenX = sx
        chosenZ = sz
        break outer
      }
    }

    // Tangential lead-in stage point ~5 m counter-clockwise upstream along the campfire ring.
    const stageAngle = chosenAngle - 0.42
    const stageRadius = chosenRadius + 0.8
    slots.push({
      x: chosenX,
      z: chosenZ,
      angle: chosenAngle,
      radius: chosenRadius,
      stageX: cx + Math.cos(stageAngle) * stageRadius,
      stageZ: cz + Math.sin(stageAngle) * stageRadius,
    })
  }
  return slots
}

/**
 * Intermediate waypoint keeping an approaching bot outside `keepOut` of `(lx, lz)` when its
 * straight segment to `(sx, sz)` would clip the deployed solar canopy or bump the Leviathan.
 */
export function campfirePerimeterWaypoint(
  bx: number,
  bz: number,
  lx: number,
  lz: number,
  sx: number,
  sz: number,
  keepOut = CAMPFIRE_KEEP_OUT,
  orbitRadius = CAMPFIRE_RADIUS + 1.5,
  wrapSize?: number,
): { x: number; z: number } {
  const bdx = deltaCoord(lx, bx, wrapSize)
  const bdz = deltaCoord(lz, bz, wrapSize)
  const sdx = deltaCoord(lx, sx, wrapSize)
  const sdz = deltaCoord(lz, sz, wrapSize)
  const segX = sdx - bdx
  const segZ = sdz - bdz
  const segLenSq = segX * segX + segZ * segZ
  if (segLenSq < 1e-6) return { x: sx, z: sz }

  const t = Math.max(0, Math.min(1, -(bdx * segX + bdz * segZ) / segLenSq))
  const closestX = bdx + t * segX
  const closestZ = bdz + t * segZ
  const closestSq = closestX * closestX + closestZ * closestZ
  if (closestSq >= keepOut * keepOut) return { x: sx, z: sz }

  // Arc around the side of the circle matching the segment's closest approach direction (or midpoint angle).
  const refX = closestSq > 1e-4 ? closestX : (bdx + sdx) * 0.5
  const refZ = closestSq > 1e-4 ? closestZ : (bdz + sdz) * 0.5
  const refLen = Math.hypot(refX, refZ)
  let ux: number, uz: number
  if (refLen > 1e-4) {
    ux = refX / refLen
    uz = refZ / refLen
  } else {
    const segLen = Math.sqrt(segLenSq)
    ux = -segZ / segLen
    uz = segX / segLen
  }
  return { x: lx + ux * orbitRadius, z: lz + uz * orbitRadius }
}

function vehicleHeading(v: Vehicle): number {
  const r = v.body.rotation()
  const fx = -2 * (r.x * r.z + r.w * r.y)
  const fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
  return Math.atan2(fz, fx)
}

function angleDiff(a: number, b: number): number {
  let d = a - b
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return Math.abs(d)
}

function nearestFreeSlot(
  pos: { x: number; z: number },
  cx: number,
  cz: number,
  slots: readonly CampfireSlot[],
  used: ReadonlySet<number>,
  wrapSize?: number,
): number {
  const botAngle = Math.atan2(deltaCoord(cz, pos.z, wrapSize), deltaCoord(cx, pos.x, wrapSize))
  let best = -1
  let bestDiff = Infinity
  for (let i = 0; i < slots.length; i++) {
    if (used.has(i)) continue
    const d = angleDiff(botAngle, slots[i].angle)
    if (d < bestDiff) {
      bestDiff = d
      best = i
    }
  }
  return best
}

export class SolarCampfireDirector {
  private session: CampfireSession | null = null
  private nextCheckAt = -Infinity
  private readonly random: () => number
  private readonly suppressedHosts = new Set<Vehicle>()
  private storyOrder: number[] = []
  private lastStoryId: string | null = null

  constructor(private readonly hooks: SolarCampfireHooks, options: SolarCampfireOptions = {}) {
    this.random = seededRandom(hashString(`solar-campfire:${options.seed ?? 'room'}`))
  }

  /** Summary for tests and diagnostics, or null when no campfire is active. */
  get current(): {
    hostId: number
    hostName: string
    members: readonly { botId: number; phase: MemberPhase; hooked: boolean }[]
    story: { id: string; tellerId: number; beatIndex: number } | null
    storiesTold: number
  } | null {
    const s = this.session
    if (!s) return null
    return {
      hostId: s.hostId,
      hostName: s.hostName,
      members: s.members.map((m) => ({ botId: m.botId, phase: m.phase, hooked: m.hooked })),
      story: s.story ? { id: s.story.story.id, tellerId: s.story.tellerId, beatIndex: s.story.beatIndex } : null,
      storiesTold: s.storiesTold,
    }
  }

  /** Handle a player chat request asking the campfire circle for a space ghost story. */
  hear(_from: number, text: string): boolean {
    const s = this.session
    if (!s || !this.hooks.sayTemplate || !isGhostStoryRequest(text)) return false
    const hasHooked = s.members.some((m) => m.hooked)
    if (!hasHooked) return false
    if (s.story) return true
    s.storyRequested = true
    s.storyCap = Math.min(CAMPFIRE_MAX_REQUESTED_STORIES, Math.max(s.storyCap, s.storiesTold + 1))
    s.nextChatAt = Math.min(s.nextChatAt, this.hooks.now() + 1)
    return true
  }

  /** True while `botId` is taking part in an active solar campfire. */
  hasBot(botId: number): boolean {
    return Boolean(this.session?.members.some((m) => m.botId === botId))
  }

  /** Called when a host unhooks a bot tether themselves (`unhook` message or gear hit). */
  unhooked(_by: number, botId: number): void {
    const s = this.session
    if (!s) return
    const idx = s.members.findIndex((m) => m.botId === botId)
    if (idx < 0) return
    const member = s.members[idx]
    s.dismissed.add(botId)
    s.usedSlots.delete(member.slotIndex)
    this.releaseMember(member, s.hostVehicle)
    s.members.splice(idx, 1)
    if (s.members.length === 0) {
      this.suppressedHosts.add(s.hostVehicle)
      this.endSession(false)
    }
  }

  /** Ticked every host sample (~0.5 s) from HostBanter. */
  update(): void {
    const now = this.hooks.now()
    if (!botsSolarCampfire.value || !this.hooks.explore()) {
      this.endSession(false)
      return
    }
    this.pruneSuppressed()
    if (this.session) {
      this.tend(now)
      return
    }
    if (now < this.nextCheckAt) return
    this.nextCheckAt = now + RECHECK_INTERVAL_S
    this.tryStart(now)
  }

  dispose(): void {
    this.endSession(false)
    this.suppressedHosts.clear()
  }

  private pruneSuppressed(): void {
    for (const v of this.suppressedHosts) {
      if (!isSolarLeviathan(v)) this.suppressedHosts.delete(v)
    }
  }

  private findDeployedHost(): SolarCampfireHost | null {
    const hosts = this.hooks.hosts()
    let best: SolarCampfireHost | null = null
    let bestHuman = false
    for (let i = 0; i < hosts.length; i++) {
      const h = hosts[i]
      if (this.suppressedHosts.has(h.vehicle)) continue
      if (!isSolarLeviathan(h.vehicle)) continue
      const human = !isBotId(h.id)
      if (!best || (human && !bestHuman)) {
        best = h
        bestHuman = human
      }
    }
    return best
  }

  private tryStart(now: number): void {
    const host = this.findDeployedHost()
    if (!host) return

    const eligible = this.eligibleBots(host)
    if (eligible.length === 0) return

    const pos = host.vehicle.body.translation()
    const slotCount = Math.min(CAMPFIRE_MAX_BOTS, Math.max(eligible.length, 3))
    const slots = campfireSlotPoints(
      pos.x,
      pos.z,
      pos.y,
      vehicleHeading(host.vehicle),
      slotCount,
      this.hooks.terrain,
      this.random,
    )

    const isNight = isCampfireNight(this.hooks.hour?.() ?? 12)
    const session: CampfireSession = {
      hostId: host.id,
      hostName: host.name,
      hostVehicle: host.vehicle,
      anchorX: pos.x,
      anchorZ: pos.z,
      slots,
      usedSlots: new Set<number>(),
      dismissed: new Set<number>(),
      members: [],
      startedAt: now,
      lastLineAt: -Infinity,
      joinSpoken: false,
      hookSpokenCount: 0,
      chatCount: 0,
      nextChatAt: now + this.nextChatDelay(isNight, false),
      lastSpeakerId: null,
      hadHooked: false,
      pendingHookAnnouncement: null,
      hookAnnounced: new Set<number>(),
      story: null,
      storiesTold: 0,
      storyCap: CAMPFIRE_MAX_STORIES,
      storyRequested: false,
    }

    const toRecruit = eligible.slice(0, CAMPFIRE_MAX_BOTS)
    for (let i = 0; i < toRecruit.length; i++) {
      this.recruitBot(session, toRecruit[i])
    }
    if (session.members.length === 0) return

    this.session = session
    // Nearest/first bot announces spotting the unfolded solar wings.
    const first = session.members[0]
    if (this.speak(session, now, first.botId, 'solar.campfire.join')) {
      session.joinSpoken = true
    }
  }

  private eligibleBots(host: SolarCampfireHost, exclude?: ReadonlySet<number>): SolarCampfireBot[] {
    const roster = this.hooks.bots()
    const out: { bot: SolarCampfireBot; d: number }[] = []
    for (let i = 0; i < roster.length; i++) {
      const b = roster[i]
      if (b.id === host.id || b.vehicle === host.vehicle) continue
      if (exclude?.has(b.id)) continue
      if (
        b.brain.remote ||
        b.vehicle.isLocal ||
        b.brain.directive ||
        b.brain.holdRecovery ||
        b.brain.raceGoal ||
        b.vehicle.zorbed ||
        !b.vehicle.body.isValid() ||
        this.hooks.rescuing(b.id)
      ) {
        continue
      }
      const d = this.hooks.distance(b.vehicle, host.vehicle)
      if (d > CAMPFIRE_RANGE) continue
      out.push({ bot: b, d })
    }
    out.sort((a, b) => a.d - b.d)
    return out.map((e) => e.bot)
  }

  private recruitBot(session: CampfireSession, b: SolarCampfireBot): void {
    const pilot = createPilot(b.vehicle, this.hooks.terrain)
    if (!pilot) return
    const pos = b.vehicle.body.translation()
    const wrapSize = this.hooks.terrain.wrapSize
    const slotIndex = nearestFreeSlot(pos, session.anchorX, session.anchorZ, session.slots, session.usedSlots, wrapSize)
    if (slotIndex < 0) return

    const slot = session.slots[slotIndex]
    const gear = this.hooks.gear(b.id)
    const goal: DriveGoal = { x: slot.x, z: slot.z, speed: 12 }
    let approachElapsed = 0
    let parkElapsed = 0
    let hookElapsed = 0
    let settledElapsed = 0

    const member: CampfireMember = {
      botId: b.id,
      brain: b.brain,
      vehicle: b.vehicle,
      pilot,
      gear,
      slotIndex,
      slot,
      control: null as unknown as Control,
      phase: 'approach',
      hooked: false,
      fired: false,
      releasedMiss: false,
      attempts: 0,
      fireAt: -Infinity,
    }

    const control: Control = {
      kind: 'control',
      playful: () => member.phase === 'charge',
      step: (dt, input) => {
        if (
          this.session !== session ||
          !botsSolarCampfire.value ||
          !this.hooks.explore() ||
          !session.hostVehicle.body.isValid() ||
          !isSolarLeviathan(session.hostVehicle) ||
          b.brain.remote ||
          b.vehicle.isLocal ||
          b.vehicle.zorbed ||
          Boolean(b.brain.raceGoal)
        ) {
          this.releaseMemberGear(member, session.hostVehicle)
          return false
        }

        const bPos = b.vehicle.body.translation()
        const wrap = this.hooks.terrain.wrapSize
        const lx = wrapNear(session.anchorX, bPos.x, wrap)
        const lz = wrapNear(session.anchorZ, bPos.z, wrap)
        const sx = lx + (slot.x - session.anchorX)
        const sz = lz + (slot.z - session.anchorZ)
        const stx = lx + (slot.stageX - session.anchorX)
        const stz = lz + (slot.stageZ - session.anchorZ)
        const isJet = b.vehicle.kind === 'jet'
        const isHover = b.vehicle.kind === 'hovercraft'

        if (member.phase === 'approach') {
          approachElapsed += dt
          if (approachElapsed > APPROACH_TIMEOUT_S) return false
          const wp = campfirePerimeterWaypoint(bPos.x, bPos.z, lx, lz, stx, stz, CAMPFIRE_KEEP_OUT, slot.radius + 1.5, wrap)
          goal.x = wp.x
          goal.z = wp.z
          goal.speed = isJet ? 18 : 14
          goal.stopWithin = undefined
          goal.noReverse = false
          goal.special = false
          goal.keepWings = false
          goal.tow = false
          goal.altitude = isJet ? 5.5 : undefined
          const status = pilot.drive(goal, input, dt)
          if (status.flipped || status.stuckFor > 12) return false

          const dStageSq = (bPos.x - stx) * (bPos.x - stx) + (bPos.z - stz) * (bPos.z - stz)
          const dSlotSq = (bPos.x - sx) * (bPos.x - sx) + (bPos.z - sz) * (bPos.z - sz)
          if (dStageSq < 7 * 7 || dSlotSq < 6.5 * 6.5) {
            member.phase = 'park'
            parkElapsed = 0
          }
          return true
        }

        if (member.phase === 'park') {
          parkElapsed += dt
          if (parkElapsed > PARK_TIMEOUT_S) return false
          const stopWithin = isJet ? 3.0 : isHover ? 2.5 : 2.2
          goal.x = sx
          goal.z = sz
          goal.speed = isJet ? 10 : 8
          goal.stopWithin = stopWithin
          goal.noReverse = true
          goal.special = false
          goal.keepWings = false
          goal.tow = false
          goal.altitude = isJet ? 5.0 : undefined
          const status = pilot.drive(goal, input, dt)
          if (status.flipped || status.stuckFor > 12) return false

          const v = b.vehicle.body.linvel()
          const horizSpeed = Math.hypot(v.x, v.z)
          const dSlot = Math.hypot(bPos.x - sx, bPos.z - sz)
          if (dSlot <= (isJet ? 4.2 : 3.5) && horizSpeed < 1.4) settledElapsed += dt
          else settledElapsed = 0

          if (settledElapsed >= 0.35 || (dSlot <= 5 && parkElapsed >= 6)) {
            member.phase = 'hook'
            hookElapsed = 0
          }
          return true
        }

        // Hold calmly at the campfire circle slot during both 'hook' and 'charge'.
        this.holdAtSlot(member, sx, sz, lx, lz, isJet, isHover, goal, input, dt)

        if (member.phase === 'hook') {
          hookElapsed += dt
          if (!member.gear) {
            member.phase = 'charge'
            return true
          }
          if (member.gear.attachedTo(session.hostVehicle)) {
            member.gear.slack?.(session.hostVehicle) ?? member.gear.hold(session.hostVehicle)
            member.hooked = true
            member.phase = 'charge'
            session.hadHooked = true
            if (session.pendingHookAnnouncement === null && !session.hookAnnounced.has(member.botId)) {
              session.pendingHookAnnouncement = member.botId
            }
            return true
          }
          if (!member.fired) {
            member.fired = true
            member.releasedMiss = false
            member.fireAt = hookElapsed
            member.attempts++
            member.gear.fire(session.hostVehicle)
            return true
          }
          // Disarm active reel as soon as the hook leaves the launcher so zero pull applies on attach.
          member.gear.slack?.(session.hostVehicle) ?? member.gear.hold(session.hostVehicle)
          const sinceFire = hookElapsed - member.fireAt
          if (!member.gear.flying()) {
            // If the hook missed the host vehicle and anchored onto terrain or a prop, sever the
            // stray cord immediately so it never hangs across the sky and `Bungee.mine` is free
            // for the retry (#693). Wait 0.08 s after `fire()` so `Bungee.fixedUpdate` has launched.
            if (sinceFire >= 0.08 && !member.releasedMiss) {
              member.releasedMiss = true
              member.gear.release(session.hostVehicle)
            }
            if (member.attempts < 2 && sinceFire >= RETRY_AT_S) {
              member.fired = false
              member.releasedMiss = false
            } else if (sinceFire >= HOOK_WAIT_S && member.attempts >= 2) {
              // Give up firing additional hooks, ensure no stray cord remains, and stay in the circle.
              member.gear.release(session.hostVehicle)
              member.phase = 'charge'
            }
          }
          return true
        }

        // 'charge': keep tether slack & gently hold station.
        if (member.hooked && member.gear) {
          if (member.gear.attachedTo(session.hostVehicle)) {
            member.gear.slack?.(session.hostVehicle) ?? member.gear.hold(session.hostVehicle)
          } else {
            member.hooked = false
            member.gear.release(session.hostVehicle)
            return false
          }
        }
        return true
      },
    }

    member.control = control
    session.usedSlots.add(slotIndex)
    session.members.push(member)
    b.brain.clearTrouble()
    b.brain.directive = control
  }

  private holdAtSlot(
    member: CampfireMember,
    sx: number,
    sz: number,
    lx: number,
    lz: number,
    isJet: boolean,
    isHover: boolean,
    goal: DriveGoal,
    input: InputState,
    dt: number,
  ): void {
    if (isJet || isHover) {
      const p = member.vehicle.body.translation()
      const dHost = Math.hypot(p.x - lx, p.z - lz)
      const tooClose = isHover && dHost < CAMPFIRE_KEEP_OUT
      goal.x = sx
      goal.z = sz
      goal.speed = tooClose ? 8 : 6
      goal.stopWithin = tooClose ? 1.5 : isJet ? 3.0 : 2.2
      goal.noReverse = !tooClose
      goal.special = false
      goal.keepWings = false
      goal.tow = false
      goal.altitude = isJet ? 5.0 : undefined
      member.pilot.drive(goal, input, dt)
    } else {
      input.x = 0
      input.y = 0
      input.z = 0
      input.w = 0
      input.brakes = true
      input.fire = false
      input.special = false
      input.zorb = false
    }
  }

  private tend(now: number): void {
    const s = this.session!
    const bots = this.hooks.bots()
    const botById = new Map<number, SolarCampfireBot>()
    for (let i = 0; i < bots.length; i++) botById.set(bots[i].id, bots[i])

    const hostAlive = this.hooks.hosts().some((h) => h.id === s.hostId && h.vehicle === s.hostVehicle)
    let hostStillParked = false
    if (hostAlive && isSolarLeviathan(s.hostVehicle)) {
      const p = s.hostVehicle.body.translation()
      const wrap = this.hooks.terrain.wrapSize
      const dx = deltaCoord(s.anchorX, p.x, wrap)
      const dz = deltaCoord(s.anchorZ, p.z, wrap)
      hostStillParked = dx * dx + dz * dz <= HOST_DRIFT_LIMIT_M * HOST_DRIFT_LIMIT_M
    }

    if (!hostAlive || !hostStillParked) {
      this.endSession(true)
      return
    }

    // Reconcile dropped members (finished, rescued, disconnected, or superseded).
    for (let i = s.members.length - 1; i >= 0; i--) {
      const m = s.members[i]
      const currentBot = botById.get(m.botId)
      const keep =
        Boolean(currentBot) &&
        currentBot!.brain.directive === m.control &&
        !this.hooks.rescuing(m.botId) &&
        m.vehicle.body.isValid() &&
        !m.vehicle.zorbed
      if (!keep) {
        s.usedSlots.delete(m.slotIndex)
        this.releaseMember(m, s.hostVehicle)
        s.members.splice(i, 1)
      }
    }

    // Recruit late-arriving free bots if slots remain open.
    if (s.members.length < s.slots.length && s.members.length < CAMPFIRE_MAX_BOTS) {
      const activeIds = new Set<number>(s.dismissed)
      for (const m of s.members) activeIds.add(m.botId)
      const extras = this.eligibleBots({ id: s.hostId, name: s.hostName, vehicle: s.hostVehicle }, activeIds)
      for (let i = 0; i < extras.length && s.members.length < s.slots.length && s.members.length < CAMPFIRE_MAX_BOTS; i++) {
        this.recruitBot(s, extras[i])
      }
    }

    if (s.members.length === 0) {
      this.endSession(false)
      return
    }

    // Announce newly hooked bots in staggered turns, followed by periodic solar chat and space ghost stories.
    const hookedMembers = s.members.filter((m) => m.hooked)
    const isNight = isCampfireNight(this.hooks.hour?.() ?? 12)
    if (s.pendingHookAnnouncement !== null && s.hookSpokenCount < 3) {
      const speakerId = s.pendingHookAnnouncement
      if (s.hookAnnounced.has(speakerId)) {
        s.pendingHookAnnouncement = null
      } else if (this.speak(s, now, speakerId, 'solar.campfire.hook')) {
        s.hookAnnounced.add(speakerId)
        s.hookSpokenCount++
        s.pendingHookAnnouncement = null
        return
      } else if (now - s.lastLineAt >= CAMPFIRE_MIN_LINE_GAP_S) {
        s.hookAnnounced.add(speakerId)
        s.pendingHookAnnouncement = null
      } else {
        return
      }
    }
    if (hookedMembers.length > 0 && s.hookSpokenCount < Math.min(3, hookedMembers.length)) {
      const unannounced = hookedMembers.filter((m) => !s.hookAnnounced.has(m.botId))
      const candidate = unannounced.find((m) => m.botId !== s.lastSpeakerId) ?? unannounced[0]
      if (candidate) {
        if (this.speak(s, now, candidate.botId, 'solar.campfire.hook')) {
          s.hookAnnounced.add(candidate.botId)
          s.hookSpokenCount++
          return
        }
        if (now - s.lastLineAt >= CAMPFIRE_MIN_LINE_GAP_S) {
          s.hookAnnounced.add(candidate.botId)
        } else {
          return
        }
      }
    }

    if (s.story) {
      const active = s.story
      const tellerHooked = hookedMembers.some((m) => m.botId === active.tellerId)
      if (active.beatIndex < active.story.beats.length && !tellerHooked) {
        s.story = null
        s.nextChatAt = now + this.nextChatDelay(isNight, s.storiesTold === 0 && s.chatCount >= 1)
        return
      }
      if (now < active.nextBeatAt) return
      if (active.beatIndex < active.story.beats.length) {
        if (this.speakTemplate(s, now, active.tellerId, active.story.beats[active.beatIndex])) {
          active.beatIndex++
          active.nextBeatAt = now + this.nextStoryBeatDelay()
        } else if (now - s.lastLineAt >= CAMPFIRE_MIN_LINE_GAP_S) {
          active.nextBeatAt = now + 2
        }
        return
      }
      // Reaction beat from another hooked bot in the circle, or solo kicker if alone.
      const listeners = hookedMembers.filter((m) => m.botId !== active.tellerId)
      if (listeners.length > 0) {
        const listener = listeners[Math.floor(this.random() * listeners.length)]
        const otherName = this.hooks.botName?.(active.tellerId) ?? 'friend'
        if (this.speak(s, now, listener.botId, 'solar.campfire.ghost.react', false, { other: otherName })) {
          s.storiesTold++
          s.story = null
          s.nextChatAt = now + this.nextChatDelay(isNight, false)
        } else if (now - s.lastLineAt >= CAMPFIRE_MIN_LINE_GAP_S) {
          active.nextBeatAt = now + 2
        }
      } else if (tellerHooked) {
        if (this.speak(s, now, active.tellerId, 'solar.campfire.ghost.solo')) {
          s.storiesTold++
          s.story = null
          s.nextChatAt = now + this.nextChatDelay(isNight, false)
        } else if (now - s.lastLineAt >= CAMPFIRE_MIN_LINE_GAP_S) {
          active.nextBeatAt = now + 2
        }
      } else {
        s.story = null
        s.nextChatAt = now + this.nextChatDelay(isNight, false)
      }
      return
    }

    if (hookedMembers.length > 0 && now >= s.nextChatAt) {
      const canStory = Boolean(this.hooks.sayTemplate)
      const storyDue = s.storyRequested || (s.storiesTold < s.storyCap && s.chatCount >= (s.storiesTold === 0 ? 1 : 3))
      if (canStory && storyDue) {
        if (now - s.lastLineAt < CAMPFIRE_MIN_LINE_GAP_S) {
          s.nextChatAt = Math.max(now + 0.5, s.lastLineAt + CAMPFIRE_MIN_LINE_GAP_S)
          return
        }
        const choices = hookedMembers.filter((m) => m.botId !== s.lastSpeakerId)
        const list = choices.length > 0 ? choices : hookedMembers
        const teller = list[Math.floor(this.random() * list.length)]
        const story = this.nextStory()
        s.storyRequested = false
        if (teller && this.speakTemplate(s, now, teller.botId, story.beats[0])) {
          s.story = { story, tellerId: teller.botId, beatIndex: 1, nextBeatAt: now + this.nextStoryBeatDelay() }
        } else {
          s.nextChatAt = now + 3
        }
        return
      }
      if (s.chatCount < CAMPFIRE_MAX_CHAT_LINES) {
        const choices = hookedMembers.filter((m) => m.botId !== s.lastSpeakerId)
        const list = choices.length > 0 ? choices : hookedMembers
        const speaker = list[Math.floor(this.random() * list.length)]
        if (speaker && this.speak(s, now, speaker.botId, 'solar.campfire.chat')) {
          s.chatCount++
          s.nextChatAt = now + this.nextChatDelay(isNight, s.storiesTold === 0 && s.chatCount >= 1)
        } else if (now - s.lastLineAt >= CAMPFIRE_MIN_LINE_GAP_S) {
          s.nextChatAt = now + 3
        }
      }
    }
  }

  private nextStory(): CampfireGhostStory {
    if (this.storyOrder.length === 0) {
      this.storyOrder = Array.from({ length: CAMPFIRE_GHOST_STORIES.length }, (_, i) => i)
      for (let i = this.storyOrder.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1))
        const tmp = this.storyOrder[i]
        this.storyOrder[i] = this.storyOrder[j]
        this.storyOrder[j] = tmp
      }
      const len = this.storyOrder.length
      if (len > 1 && CAMPFIRE_GHOST_STORIES[this.storyOrder[len - 1]].id === this.lastStoryId) {
        const tmp = this.storyOrder[0]
        this.storyOrder[0] = this.storyOrder[len - 1]
        this.storyOrder[len - 1] = tmp
      }
    }
    const idx = this.storyOrder.pop() ?? 0
    const picked = CAMPFIRE_GHOST_STORIES[idx]
    this.lastStoryId = picked.id
    return picked
  }

  private nextStoryBeatDelay(): number {
    return CAMPFIRE_STORY_BEAT_MIN_S + this.random() * (CAMPFIRE_STORY_BEAT_MAX_S - CAMPFIRE_STORY_BEAT_MIN_S)
  }

  private nextChatDelay(isNight: boolean, preFirstStory: boolean): number {
    if (isNight && preFirstStory) return 7 + this.random() * 3
    return CAMPFIRE_CHAT_MIN_S + this.random() * (CAMPFIRE_CHAT_MAX_S - CAMPFIRE_CHAT_MIN_S)
  }

  private speak(
    session: CampfireSession,
    now: number,
    botId: number,
    key: string,
    force = false,
    extraCtx?: Record<string, string>,
  ): boolean {
    if (!force && now - session.lastLineAt < CAMPFIRE_MIN_LINE_GAP_S) return false
    const said = this.hooks.sayEvent(botId, key, { player: session.hostName, ...extraCtx }, true)
    if (said) {
      session.lastLineAt = now
      session.lastSpeakerId = botId
    }
    return said
  }

  private speakTemplate(
    session: CampfireSession,
    now: number,
    botId: number,
    template: string,
    extraCtx?: Record<string, string>,
    force = false,
  ): boolean {
    if (!this.hooks.sayTemplate) return false
    if (!force && now - session.lastLineAt < CAMPFIRE_MIN_LINE_GAP_S) return false
    const said = this.hooks.sayTemplate(botId, template, { player: session.hostName, ...extraCtx }, true)
    if (said) {
      session.lastLineAt = now
      session.lastSpeakerId = botId
    }
    return said
  }

  private releaseMemberGear(member: CampfireMember, target: Vehicle): void {
    member.hooked = false
    member.gear?.release(target)
  }

  private releaseMember(member: CampfireMember, target: Vehicle): void {
    this.releaseMemberGear(member, target)
    if (member.brain.directive === member.control) {
      member.brain.directive = null
      member.brain.mind?.reset()
    }
  }

  private endSession(speakLeave: boolean): void {
    const s = this.session
    if (!s) return
    this.session = null
    if (speakLeave && s.hadHooked) {
      const hooked = s.members.find((m) => m.hooked && m.botId !== s.lastSpeakerId) ?? s.members.find((m) => m.hooked) ?? s.members[0]
      if (hooked) this.speak(s, this.hooks.now(), hooked.botId, 'solar.campfire.leave', true)
    }
    for (let i = 0; i < s.members.length; i++) {
      this.releaseMember(s.members[i], s.hostVehicle)
    }
    s.members.length = 0
  }
}
