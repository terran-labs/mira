/**
 * Periodic bot cavern hangouts (#516): occasionally gathers 2 to 4 free ground bots inside a
 * hillside cavern (`terrain.data.caverns`) for 1 to 2 minutes, driving neat circular formations
 * around the central rock column (sometimes pausing together) before heading back out.
 *
 * Accompanied by intriguing bot-to-bot chatter inviting each other to meet at the secret spot so
 * human players get curious and follow them inside.
 */
import { nearestImage } from '../../../shared/wrap'
import type { Vehicle } from '../../vehicles/Vehicle'
import { type CavernPlacement, centreline, chamberCentreS, chamberPillarLocal, isBurrow, toLocal, toWorld } from '../../world/terrain/caves/cavernShape'
import { isSeaCavern } from '../../world/terrain/caves/seaCaveLayout'
import type { BotBrain, BotTerrain, BrainDirective } from '../BotBrain'
import { createGroundPilot } from '../pilot/ground'
import * as tuning from '../params'
import { hashString, seededRandom } from '../random'

type Point = { x: number; z: number }
type Tell = (bot: BotBrain, words: string) => void
type Control = Extract<BrainDirective, { kind: 'control' }>

/** Duration bounds (seconds) bots spend hanging out inside the cavern chamber: 1 to 2 minutes. */
export const CAVERN_HANGOUT_MIN_S = 60
export const CAVERN_HANGOUT_MAX_S = 120

/** Intriguing chatter lines bots trade when heading to, circling inside, and leaving a cavern. */
export const CAVERN_INVITE_LINES = [
  'Psst {other}. Meet me at the secret spot under the ridge?',
  'Hey {other}, heading to the hidden hollow in the hillside. Bring the crew.',
  'Anyone up for the secret cave? Rolling toward the arch now.',
  '{other}, same underground spot as earlier. Last one in misses the echo.',
] as const

export const CAVERN_REPLY_LINES = [
  'Say no more. Turning toward the secret spot now.',
  'On my way! Save me a lane around the pillar.',
  'Already heading for the ridge mouth. Nobody tell the humans.',
  'Count me in. That cavern floor is smoother than half the roads.',
] as const

export const CAVERN_INSIDE_LINES = [
  'Best echoes on the whole planet in here.',
  'Alright, clean laps around the column. Keep the spacing tidy.',
  'Still cannot believe how roomy this hideout is.',
  'Nice formation. Hold up a second and listen to that hush.',
] as const

export const CAVERN_EXIT_LINES = [
  'Alright, back out to the daylight before they send a search party.',
  'Good hangout. Heading back out through the tunnel.',
  'Time to roll back outside. Same cavern later.',
] as const

const GROUND_KINDS = new Set(['buggy', 'buggy-syn3h', 'buggy-classic', 'cyber', 'omega', 'tank'])
const INITIAL_DELAY_S = 35
const APPROACH_TIMEOUT_S = 80
const EXIT_TIMEOUT_S = 45
const CIRCLE_SPEED = 7.5
const TUNNEL_SPEED = 9.5
const APPROACH_SPEED = 14
const PAUSE_CYCLE_S = 34
const PAUSE_HOLD_S = 9
const HUMAN_CLEARANCE = 11
/** Least distance (m) from a chamber pillar's centre to the hangout ring. */
const HANGOUT_PILLAR_CLEAR = 6.2

/** Exact local (s, t) coordinates of a cavern's standing central rock column (matches cavernShape.ts). */
export function cavernPillarLocal(c: CavernPlacement): { s: number; t: number } {
  // A chamber too narrow for a free-standing pillar has none: circle its centre instead.
  return chamberPillarLocal(c) ?? { s: chamberCentreS(c), t: centreline(c, chamberCentreS(c)) }
}

/**
 * Safe drivable world point on a circular formation orbit around the cavern's central column.
 * Guaranteed by exact ray-ellipse clamping to stay outside the flared pillar base and inside the
 * domed chamber walls at every angle `[0, 2*pi]`.
 */
export function cavernFormationPoint(
  c: CavernPlacement,
  angle: number,
  laneOffset = 0,
  out: Point = { x: 0, z: 0 },
): Point {
  // The ring circles the chamber's open floor, beside the pillar where it has one (#705: the
  // pillar stands off the drive lane near the wall, so a ring round it would run into the wall).
  const pillar = chamberPillarLocal(c)
  const chS = chamberCentreS(c), chT = centreline(c, chS)
  const sideSign = Math.sign(c.bend || 1)
  const centre = pillar ? { s: chS, t: chT + sideSign * Math.min(4, c.chamberWide * 0.3) } : { s: chS, t: chT }
  const a = Math.max(6, c.chamberLong - 3.6)
  const b = Math.max(6, c.chamberWide - 3.6)
  const ds = centre.s - c.length
  const dt = centre.t - c.bend
  const cs = Math.cos(angle)
  const ct = Math.sin(angle)
  const qa = (cs * cs) / (a * a) + (ct * ct) / (b * b)
  const qb = (ds * cs) / (a * a) + (dt * ct) / (b * b)
  const qc = (ds * ds) / (a * a) + (dt * dt) / (b * b) - 1
  const disc = Math.max(0, qb * qb - qa * qc)
  let rMax = qa > 1e-8 ? Math.max(5.5, (-qb + Math.sqrt(disc)) / qa) : 8
  // Keep the whole ring HANGOUT_PILLAR_CLEAR from the pillar.
  if (pillar) rMax = Math.min(rMax, Math.hypot(centre.s - pillar.s, centre.t - pillar.t) - HANGOUT_PILLAR_CLEAR)
  const rMin = Math.min(6.4, rMax * 0.88)
  const lane = Math.max(-1, Math.min(1, laneOffset))
  const r = rMin + (rMax - rMin) * Math.max(0.15, Math.min(0.85, 0.5 + lane * 0.2))
  return toWorld(c, centre.s + cs * r, centre.t + ct * r, out)
}

/**
 * Smooth tunnel waypoint into or out of a cavern, keeping bots centred along the curved tunnel
 * axis and routing cleanly around the central column when heading back to the doorway.
 */
export function cavernTunnelWaypoint(
  c: CavernPlacement,
  x: number,
  z: number,
  entering: boolean,
  out: Point = { x: 0, z: 0 },
): Point & { s: number; t: number } {
  const loc = toLocal(c, x, z, { s: 0, t: 0 })
  if (entering) {
    if (loc.s < -c.apron - 2 || Math.abs(loc.t) > c.tunnelHalf + 5) {
      toWorld(c, -c.apron - 6, 0, out)
      return { x: out.x, z: out.z, s: loc.s, t: loc.t }
    }
    const nextS = Math.min(c.length - 2, Math.max(-c.apron * 0.5, loc.s) + 12)
    toWorld(c, nextS, centreline(c, nextS), out)
    return { x: out.x, z: out.z, s: loc.s, t: loc.t }
  }
  // Exiting: if deep behind the pillar, first arc around its open side toward the doorway.
  const pillar = cavernPillarLocal(c)
  if (loc.s > pillar.s - 2) {
    const openSide = c.bend + Math.sign(c.bend || 1) * Math.min(c.chamberWide * 0.45, 7)
    toWorld(c, c.length - 2, openSide, out)
    return { x: out.x, z: out.z, s: loc.s, t: loc.t }
  }
  const nextS = Math.max(-c.apron - 12, loc.s - 12)
  toWorld(c, nextS, nextS > 0 ? centreline(c, nextS) : 0, out)
  return { x: out.x, z: out.z, s: loc.s, t: loc.t }
}

type Phase = 'approach' | 'enter' | 'hangout' | 'exit'

interface Member {
  brain: BotBrain
  control: Control
  phase: Phase
  slot: number
  lane: number
  enteredAt: number
}

interface Session {
  cavern: CavernPlacement
  startedAt: number
  hangoutStartedAt: number
  duration: number
  orbitAngle: number
  orbitDir: 1 | -1
  lastOrbitTime: number
  replied: boolean
  insideSpoken: boolean
  exitSpoken: boolean
  members: Member[]
}

export class CavernHangout {
  private people: Vehicle[] = []
  private session: Session | null = null
  private nextAt = INITIAL_DELAY_S
  private readonly random: () => number
  private readonly scratchA: Point = { x: 0, z: 0 }
  private readonly scratchLoc = { s: 0, t: 0 }

  constructor(seed = 'cavern-hangout') {
    this.random = seededRandom(hashString(seed))
  }

  /** Active cavern hangout summary for tests and diagnostics, or null when idle. */
  get current(): { cavern: CavernPlacement; bots: readonly BotBrain[]; phase: 'gathering' | 'hanging-out' | 'leaving'; duration: number } | null {
    const s = this.session
    if (!s) return null
    const allExit = s.members.every(m => m.phase === 'exit')
    const anyInside = s.members.some(m => m.phase === 'hangout')
    return {
      cavern: s.cavern,
      bots: s.members.map(m => m.brain),
      phase: allExit ? 'leaving' : anyInside ? 'hanging-out' : 'gathering',
      duration: s.duration,
    }
  }

  clear(): void {
    if (this.session) {
      for (const m of this.session.members) {
        if (m.brain.directive === m.control) m.brain.directive = null
      }
      this.session = null
    }
    this.nextAt = INITIAL_DELAY_S
  }

  update(
    now: number,
    terrain: BotTerrain,
    brains: readonly BotBrain[],
    people: Vehicle[],
    explore: boolean,
    say: Tell,
  ): void {
    this.people = people
    if (!explore || !tuning.botsCavernHangout.value || brains.some(b => b.raceGoal)) {
      if (this.session) this.clear()
      return
    }
    const caverns = terrain.data?.caverns
    if (!caverns || caverns.length === 0) {
      if (this.session) this.clear()
      return
    }

    if (this.session) {
      this.tendSession(now, brains, say)
      return
    }

    if (now < this.nextAt) return
    this.nextAt = now + 5
    this.tryStart(now, terrain, caverns, brains, say)
  }

  private tendSession(now: number, brains: readonly BotBrain[], say: Tell): void {
    const s = this.session!
    // Drop bots that left, lost their directive, or finished exiting.
    s.members = s.members.filter(m => brains.includes(m.brain) && m.brain.directive === m.control)
    if (s.members.length === 0) {
      this.session = null
      this.nextAt = now + tuning.botsCavernInterval.value
      return
    }

    // Delayed reply from the second crew member so chat reads like an intriguing exchange.
    if (!s.replied && s.members.length >= 2 && now - s.startedAt >= 3.5) {
      s.replied = true
      say(s.members[1].brain, this.pick(CAVERN_REPLY_LINES))
    }

    const insideCount = s.members.filter(m => m.phase === 'hangout').length
    if (insideCount > 0 && s.hangoutStartedAt < 0) {
      s.hangoutStartedAt = now
    }
    if (!s.insideSpoken && insideCount >= Math.min(2, s.members.length) && s.hangoutStartedAt >= 0 && now - s.hangoutStartedAt >= 4) {
      s.insideSpoken = true
      const speaker = s.members.find(m => m.phase === 'hangout') ?? s.members[0]
      say(speaker.brain, this.pick(CAVERN_INSIDE_LINES))
    }

    // Advance shared formation orbit angle (pauses smoothly during periodic hangout stops).
    const orbitDt = Math.max(0, Math.min(1, now - s.lastOrbitTime))
    s.lastOrbitTime = now
    const hangoutAge = s.hangoutStartedAt >= 0 ? now - s.hangoutStartedAt : 0
    const pausing = s.hangoutStartedAt >= 0 && this.isPausing(hangoutAge)
    if (!pausing && orbitDt > 0) {
      s.orbitAngle += s.orbitDir * (CIRCLE_SPEED / 8.5) * orbitDt
    }

    // End hangout after 1 to 2 minutes inside (or if nobody ever made it in within APPROACH_TIMEOUT_S).
    const shouldLeave = (s.hangoutStartedAt >= 0 && hangoutAge >= s.duration) ||
      (s.hangoutStartedAt < 0 && now - s.startedAt >= APPROACH_TIMEOUT_S)
    if (shouldLeave) {
      if (!s.exitSpoken) {
        s.exitSpoken = true
        const speaker = s.members.find(m => m.phase === 'hangout') ?? s.members[0]
        if (s.hangoutStartedAt >= 0) say(speaker.brain, this.pick(CAVERN_EXIT_LINES))
      }
      for (const m of s.members) {
        if (m.phase !== 'exit') m.phase = 'exit'
      }
    }
  }

  private isPausing(hangoutAge: number): boolean {
    if (hangoutAge < 14) return false
    const cycle = (hangoutAge - 14) % PAUSE_CYCLE_S
    return cycle >= PAUSE_CYCLE_S - PAUSE_HOLD_S
  }

  private tryStart(
    now: number,
    terrain: BotTerrain,
    caverns: readonly CavernPlacement[],
    brains: readonly BotBrain[],
    say: Tell,
  ): void {
    const free = brains.filter(b =>
      !b.directive && !b.holdRecovery && !b.vehicle.isLocal && !b.remote &&
      GROUND_KINDS.has(b.vehicle.kind) && b.vehicle.body.isValid() && !b.vehicle.zorb.active,
    )
    if (free.length < 2) return

    // A bot flock circles a chamber; a hillside burrow's turnaround room is too small for one (#705 phase 4).
    const dryCaverns = caverns.filter(c => !isSeaCavern(c) && !isBurrow(c))
    if (dryCaverns.length === 0) return
    const cavern = dryCaverns[Math.floor(this.random() * dryCaverns.length)]
    const size = terrain.wrapSize
    const near = (v: number, ref: number) => size ? nearestImage(v, ref, size) : v
    const mouth = toWorld(cavern, -cavern.apron, 0, { x: 0, z: 0 })
    const ranked = free
      .map(brain => {
        const p = brain.vehicle.body.translation()
        const dx = near(p.x, mouth.x) - mouth.x
        const dz = near(p.z, mouth.z) - mouth.z
        return { brain, d: Math.sqrt(dx * dx + dz * dz) }
      })
      .sort((a, b) => a.d - b.d)

    const count = Math.min(4, ranked.length)
    const crew = ranked.slice(0, count).map(r => r.brain)
    const duration = CAVERN_HANGOUT_MIN_S + this.random() * (CAVERN_HANGOUT_MAX_S - CAVERN_HANGOUT_MIN_S)
    const session: Session = {
      cavern,
      startedAt: now,
      hangoutStartedAt: -1,
      duration,
      orbitAngle: this.random() * Math.PI * 2,
      orbitDir: this.random() < 0.5 ? 1 : -1,
      lastOrbitTime: now,
      replied: false,
      insideSpoken: false,
      exitSpoken: false,
      members: [],
    }

    const otherName = crew[1]?.vehicle.name || 'everyone'
    say(crew[0], this.pick(CAVERN_INVITE_LINES).replace('{other}', otherName))

    crew.forEach((brain, i) => {
      const vehicle = brain.vehicle
      const pilot = createGroundPilot(vehicle)
      let elapsed = 0
      let exitElapsed = 0
      const member: Member = {
        brain,
        control: null as unknown as Control,
        phase: 'approach',
        slot: i,
        lane: count <= 2 ? 0 : (i % 2 === 0 ? -0.45 : 0.45),
        enteredAt: -1,
      }
      const control: Control = {
        kind: 'control',
        step: (dt, input) => {
          elapsed += dt
          if (brain.remote || vehicle.isLocal || vehicle.zorb.active || brain.raceGoal || !tuning.botsCavernHangout.value) return false
          const pos = vehicle.body.translation()
          const wx = near(pos.x, cavern.x)
          const wz = near(pos.z, cavern.z)
          const loc = toLocal(cavern, wx, wz, this.scratchLoc)

          let targetX = mouth.x
          let targetZ = mouth.z
          let speed = APPROACH_SPEED
          let holdBrake = false

          if (member.phase === 'approach') {
            if (elapsed > APPROACH_TIMEOUT_S) return false
            const wp = cavernTunnelWaypoint(cavern, wx, wz, true, this.scratchA)
            targetX = wp.x; targetZ = wp.z
            const dx = wx - targetX, dz = wz - targetZ
            if ((loc.s >= -cavern.apron - 6 && Math.abs(loc.t) <= cavern.tunnelHalf + 4) || dx * dx + dz * dz < 14 * 14) {
              member.phase = 'enter'
            }
          }

          if (member.phase === 'enter') {
            if (elapsed > APPROACH_TIMEOUT_S + 25) return false
            const wp = cavernTunnelWaypoint(cavern, wx, wz, true, this.scratchA)
            targetX = wp.x; targetZ = wp.z
            speed = TUNNEL_SPEED
            if (loc.s >= cavern.length - 6) {
              member.phase = 'hangout'
              member.enteredAt = elapsed
            }
          }

          if (member.phase === 'hangout') {
            const hangoutAge = session.hangoutStartedAt >= 0 ? elapsed - Math.max(0, member.enteredAt) : 0
            const slotAngle = session.orbitAngle + (member.slot * Math.PI * 2) / Math.max(1, session.members.length)
            const leadAngle = slotAngle + session.orbitDir * 0.42
            const wp = cavernFormationPoint(cavern, leadAngle, member.lane, this.scratchA)
            targetX = wp.x; targetZ = wp.z
            speed = CIRCLE_SPEED
            if (this.isPausing(hangoutAge)) {
              holdBrake = true
              speed = 0
            }
          }

          if (member.phase === 'exit') {
            exitElapsed += dt
            if (exitElapsed > EXIT_TIMEOUT_S || loc.s < -cavern.apron - 5) return false
            const wp = cavernTunnelWaypoint(cavern, wx, wz, false, this.scratchA)
            targetX = wp.x; targetZ = wp.z
            speed = TUNNEL_SPEED
          }

          // Yield gently if a human player is close ahead inside the cavern or tunnel.
          for (let hi = 0; hi < this.people.length; hi++) {
            const human = this.people[hi]
            if (!human.body.isValid()) continue
            const h = human.body.translation()
            const hx = near(h.x, pos.x) - pos.x
            const hz = near(h.z, pos.z) - pos.z
            if (hx * hx + hz * hz < HUMAN_CLEARANCE * HUMAN_CLEARANCE) {
              const tdx = near(targetX, pos.x) - pos.x
              const tdz = near(targetZ, pos.z) - pos.z
              if (hx * tdx + hz * tdz > 0) { holdBrake = true; break }
            }
          }

          if (holdBrake) {
            input.brakes = true
            input.x = 0; input.y = 0
            return true
          }
          const tx = near(targetX, pos.x)
          const tz = near(targetZ, pos.z)
          const status = pilot.drive({ x: tx, z: tz, speed }, input, dt)
          return !status.flipped && status.stuckFor < tuning.recoveryTime.value * 1.5
        },
      }
      member.control = control
      session.members.push(member)
      brain.directive = control
    })

    this.session = session
  }

  private pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.random() * list.length)]
  }
}
