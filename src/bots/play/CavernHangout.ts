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
import {
  type CavernPlacement,
  centreline,
  chamberCentreS,
  chamberPillarLocal,
  isBurrow,
  planDistance,
  toLocal,
  toWorld,
} from '../../world/terrain/caves/cavernShape'
import { isSeaCavern } from '../../world/terrain/caves/seaCaveLayout'
import { cavernSkylights } from '../../world/terrain/caves/skyAccess'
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

/** Wholesome discovery remarks bots share when spotting crystals, side branches, skylights, or a visiting player (#805). */
export const CAVERN_CRYSTAL_LINES = [
  'Look at those crystal clusters lighting up the vault.',
  'Headlights on these crystal seams look like a whole galaxy underground.',
  'Pull up by the crystals for a second. The reflections in here are unreal.',
] as const

export const CAVERN_BRANCH_LINES = [
  'Found a side gallery branching off the main hall. Going to scout the pocket.',
  'There is a hidden side tunnel over here. Looping down to check the back room.',
  'Splitting off into the side branch for a quick look. Meet you back by the pillar.',
] as const

export const CAVERN_SKYLIGHT_LINES = [
  'Look up. Sunlight pouring straight down through that roof skylight.',
  'There is a natural skylight opening right over the chamber floor.',
  'Caught a shaft of sky right in the middle of the cave.',
] as const

export const CAVERN_PLAYER_WELCOME_LINES = [
  'Welcome to the secret cave! Plenty of room to cruise around the vault.',
  'Glad you followed us in. Try the side tunnels and listen to those echoes.',
  'You found the hideout! Stick around and explore the deep chamber.',
] as const

const GROUND_KINDS = new Set(['buggy', 'buggy-syn3h', 'buggy-classic', 'cyber', 'omega', 'tank'])
const INITIAL_DELAY_S = 35
/** Long enough to drive there round lakes and ridges, s: half a planet is a kilometre. */
const APPROACH_TIMEOUT_S = 150
/** Between two looks at the map for a road to the cave, s: each can take as long as a frame. */
const LOOK_UP_EVERY_S = 0.25
const EXIT_TIMEOUT_S = 45
const CIRCLE_SPEED = 7.5
const TUNNEL_SPEED = 9.5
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
  const safeAngle = Number.isFinite(angle) ? angle : 0
  const cs = Math.cos(safeAngle)
  const ct = Math.sin(safeAngle)
  const qa = (cs * cs) / (a * a) + (ct * ct) / (b * b)
  const qb = (ds * cs) / (a * a) + (dt * ct) / (b * b)
  const qc = (ds * ds) / (a * a) + (dt * dt) / (b * b) - 1
  const disc = Math.max(0, qb * qb - qa * qc)
  let rMax = qa > 1e-8 ? Math.max(5.5, (-qb + Math.sqrt(disc)) / qa) : 8
  // Keep the whole ring HANGOUT_PILLAR_CLEAR from the pillar without flipping negative.
  if (pillar) rMax = Math.max(0.5, Math.min(rMax, Math.hypot(centre.s - pillar.s, centre.t - pillar.t) - HANGOUT_PILLAR_CLEAR))
  const rMin = Math.min(6.4, rMax * 0.88)
  const lane = Number.isFinite(laneOffset) ? Math.max(-1, Math.min(1, laneOffset)) : 0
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

/**
 * Safe drivable world point along a welded cavern side branch (`c.branches[branchIndex]`) and its
 * back turnaround pocket (#805).
 *
 * `progress` in `[0, 1]`:
 *  - `0.0 .. 0.72`: runs smoothly down the branch centreline from the fork origin to the pocket.
 *  - `0.72 .. 1.0`: curves gently inside the turnaround pocket with safe wall clearance so a bot
 *    can loop cleanly back out without scraping rock.
 */
export function cavernBranchWaypoint(
  c: CavernPlacement,
  branchIndex: number,
  progress: number,
  out: Point = { x: 0, z: 0 },
): Point {
  const branches = c.branches
  const chS = chamberCentreS(c)
  if (!branches || branchIndex < 0 || branchIndex >= branches.length) {
    return toWorld(c, chS, centreline(c, chS), out)
  }
  const b = branches[branchIndex]
  const u = Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : 0
  const dirLen = Math.hypot(b.dirS, b.dirT)
  const ds = dirLen > 1e-6 ? b.dirS / dirLen : 1
  const dt = dirLen > 1e-6 ? b.dirT / dirLen : 0
  const perpS = -dt
  const perpT = ds
  const endS = b.startS + ds * b.length
  const endT = b.startT + dt * b.length

  if (u <= 0.72) {
    const along = u / 0.72
    const dist = along * b.length
    return toWorld(c, b.startS + ds * dist, b.startT + dt * dist, out)
  }
  // Arc smoothly around the turnaround pocket interior with >= 2.2 m wall margin.
  const arcU = (u - 0.72) / 0.28
  const pocketR = Math.max(0, Math.min(b.pocketRadius - 2.4, b.pocketRadius * 0.42))
  const angle = arcU * Math.PI
  const ls = endS + (ds * Math.sin(angle) + perpS * Math.cos(angle)) * pocketR
  const lt = endT + (dt * Math.sin(angle) + perpT * Math.cos(angle)) * pocketR
  return toWorld(c, ls, lt, out)
}

type Phase = 'approach' | 'enter' | 'hangout' | 'exit'
type BranchStage = 'none' | 'out' | 'back'

interface Member {
  brain: BotBrain
  control: Control
  phase: Phase
  slot: number
  lane: number
  enteredAt: number
  branchIndex: number
  branchStage: BranchStage
  branchProgress: number
  branchDone: boolean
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
  discoverySpoken: boolean
  playerWelcomed: boolean
  exitSpoken: boolean
  members: Member[]
}

/** The most bots that go together. */
const MOST_GUESTS = 4

/** A cave's mouth, the place before it that a bot drives to, and a coordinate on the side of the planet that `ref` is on. */
function wayTo(cavern: CavernPlacement, { wrapSize: size }: BotTerrain) {
  return {
    near: (v: number, ref: number) => size ? nearestImage(v, ref, size) : v,
    mouth: toWorld(cavern, -cavern.apron, 0, { x: 0, z: 0 }), front: toWorld(cavern, -cavern.apron - 6, 0, { x: 0, z: 0 }),
  }
}

export class CavernHangout {
  private people: Vehicle[] = []
  private session: Session | null = null
  private nextAt = INITIAL_DELAY_S
  /** An outing being thought about: the cave, the caves still to try, who has been looked up and who has a road there. */
  private outing: { cavern: CavernPlacement; others: CavernPlacement[]; asked: Set<BotBrain>; able: BotBrain[]; checking?: { brain: BotBrain; road: Generator<void, boolean, void> } } | null = null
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
      for (const m of this.session.members) this.letGo(m)
      this.session = null
    }
    this.people = []
    this.outing = null
    this.nextAt = INITIAL_DELAY_S
  }

  /** Give a bot back to its own mind, with nothing left of the trip there. */
  private letGo(m: Member): void {
    if (m.brain.directive !== m.control) return
    m.brain.directive = null
    m.brain.mind?.reset()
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
    if (!Number.isFinite(now)) return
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
      this.tendSession(now, terrain, brains, say)
      return
    }

    if (now < this.nextAt) return
    this.nextAt = now + 5
    const crew = this.crewWithRoad(now, terrain, caverns, brains)
    if (crew) this.start(now, terrain, crew.cavern, crew.bots, say)
  }

  private tendSession(now: number, terrain: BotTerrain, brains: readonly BotBrain[], say: Tell): void {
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

    // Playful feature discovery chatter (#805): rate-limited to one wonder line per hangout,
    // firing only when the cavern actually contains crystals, side branches, or roof skylights.
    if (s.insideSpoken && !s.discoverySpoken && s.hangoutStartedAt >= 0 && now - s.hangoutStartedAt >= 12) {
      const hasBranches = Boolean(s.cavern.branches && s.cavern.branches.length > 0)
      const hasSkylights = cavernSkylights(s.cavern).length > 0
      const hasCrystals = Boolean(s.cavern.hasCrystals)
      const pools: (readonly string[])[] = []
      if (hasBranches) pools.push(CAVERN_BRANCH_LINES)
      if (hasSkylights) pools.push(CAVERN_SKYLIGHT_LINES)
      if (hasCrystals) pools.push(CAVERN_CRYSTAL_LINES)
      if (pools.length > 0) {
        s.discoverySpoken = true
        const scout = s.members.find(m => m.branchStage !== 'none')
          ?? s.members.find(m => m.phase === 'hangout')
          ?? s.members[0]
        const chosenPool = hasBranches && scout.branchStage !== 'none'
          ? CAVERN_BRANCH_LINES
          : pools[Math.floor(this.random() * pools.length)]
        say(scout.brain, this.pick(chosenPool))
      }
    }

    // Friendly welcome when a human player explores inside the cavern alongside the crew (#805).
    if (!s.playerWelcomed && insideCount > 0 && this.people.length > 0) {
      const size = terrain.wrapSize
      for (let hi = 0; hi < this.people.length; hi++) {
        const human = this.people[hi]
        if (!human.body.isValid()) continue
        const p = human.body.translation()
        const hx = size ? nearestImage(p.x, s.cavern.x, size) : p.x
        const hz = size ? nearestImage(p.z, s.cavern.z, size) : p.z
        const loc = toLocal(s.cavern, hx, hz, this.scratchLoc)
        if (loc.s >= s.cavern.portal - 2 && planDistance(s.cavern, loc.s, loc.t) < 2) {
          s.playerWelcomed = true
          const greeter = s.members.find(m => m.phase === 'hangout') ?? s.members[0]
          say(greeter.brain, this.pick(CAVERN_PLAYER_WELCOME_LINES))
          break
        }
      }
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
        // One still on its way has no cave to leave: steered to the mouth from there, it would drive into whatever stands between.
        if (m.phase === 'approach') this.letGo(m)
        else m.phase = 'exit'
      }
    }
  }

  private isPausing(hangoutAge: number): boolean {
    if (hangoutAge < 14) return false
    const cycle = (hangoutAge - 14) % PAUSE_CYCLE_S
    return cycle >= PAUSE_CYCLE_S - PAUSE_HOLD_S
  }

  /**
   * Who goes, and where to. Nobody is asked along to a cave they have no road to: their minds would give the trip up in the
   * first moments, just after somebody had said to come (#1238). One bot is looked up a step, the nearest first; where fewer
   * than two can come, another cave is tried, and after the last one they stay at home for as long as between two gatherings.
   */
  private crewWithRoad(now: number, terrain: BotTerrain, caverns: readonly CavernPlacement[], brains: readonly BotBrain[]): { cavern: CavernPlacement; bots: BotBrain[] } | null {
    const free = brains.filter(b =>
      !b.directive && !b.holdRecovery && !b.vehicle.isLocal && !b.remote &&
      GROUND_KINDS.has(b.vehicle.kind) && b.vehicle.body.isValid() && !b.vehicle.zorb.active,
    )
    if (free.length < 2) { this.outing = null; return null }

    const turnTo = (caves: CavernPlacement[]) => {
      const cavern = caves[Math.floor(this.random() * caves.length)]
      this.outing = cavern ? { cavern, others: caves.filter(c => c !== cavern), asked: new Set(), able: [] } : null
    }
    // A bot flock circles a chamber; a hillside burrow's turnaround room is too small for one (#705 phase 4).
    if (!this.outing || !caverns.includes(this.outing.cavern)) turnTo(caverns.filter(c => !isSeaCavern(c) && !isBurrow(c)))
    const outing = this.outing
    if (!outing) return null
    const { cavern, asked } = outing, { near, mouth, front } = wayTo(cavern, terrain)
    // One that was called to something else since it was looked up is no longer free.
    outing.able = outing.able.filter(brain => free.includes(brain))
    if (outing.checking) {
      const { brain, road } = outing.checking
      if (free.includes(brain)) {
        const result = road.next()
        if (!result.done) return null
        if (result.value) outing.able.push(brain)
      } else road.return(false)
      outing.checking = undefined
    }
    const ranked = free
      .filter(brain => !asked.has(brain))
      .map(brain => {
        const p = brain.vehicle.body.translation()
        const dx = near(p.x, mouth.x) - mouth.x
        const dz = near(p.z, mouth.z) - mouth.z
        return { brain, d: Math.sqrt(dx * dx + dz * dz) }
      })
      .sort((a, b) => a.d - b.d)

    for (const { brain } of ranked) {
      if (outing.able.length >= MOST_GUESTS) break
      asked.add(brain)
      const p = brain.vehicle.body.translation()
      if (!brain.mind) outing.able.push(brain)
      else {
        const road = brain.mind.hasRoadTo({ x: near(front.x, p.x), y: cavern.y, z: near(front.z, p.z) })
        const result = road.next()
        if (!result.done) { outing.checking = { brain, road }; return null }
        if (result.value) outing.able.push(brain)
        if (outing.able.length < MOST_GUESTS && ranked.some(r => !asked.has(r.brain))) { this.nextAt = now + LOOK_UP_EVERY_S; return null }
      }
    }
    if (outing.able.length >= 2) { this.outing = null; return { cavern, bots: outing.able } }
    turnTo(outing.others)
    this.nextAt = now + (this.outing ? LOOK_UP_EVERY_S : tuning.botsCavernInterval.value)
    return null
  }

  private start(now: number, terrain: BotTerrain, cavern: CavernPlacement, crew: readonly BotBrain[], say: Tell): void {
    const { near, mouth, front } = wayTo(cavern, terrain), count = crew.length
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
      discoverySpoken: false,
      playerWelcomed: false,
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
      let goal: { x: number; y: number; z: number } | null = null
      let ashore = false
      const branchCount = cavern.branches?.length ?? 0
      const member: Member = {
        brain,
        control: null as unknown as Control,
        phase: 'approach',
        slot: i,
        lane: count <= 2 ? 0 : (i % 2 === 0 ? -0.45 : 0.45),
        enteredAt: -1,
        branchIndex: branchCount > 0 && (i % 2 === 1 || count === 1) ? i % branchCount : -1,
        branchStage: 'none',
        branchProgress: 0,
        branchDone: false,
      }
      const control: Control = {
        kind: 'control',
        playful: () => member.phase === 'hangout',
        step: (dt, input) => {
          const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
          elapsed += safeDt
          if (brain.remote || vehicle.isLocal || vehicle.zorb.active || brain.raceGoal || !tuning.botsCavernHangout.value) return false
          const pos = vehicle.body.translation()
          const wx = near(pos.x, cavern.x)
          const wz = near(pos.z, cavern.z)
          const loc = toLocal(cavern, wx, wz, this.scratchLoc)

          let targetX = mouth.x
          let targetZ = mouth.z
          let speed = TUNNEL_SPEED
          let holdBrake = false

          if (member.phase === 'approach') {
            if (elapsed > APPROACH_TIMEOUT_S) return false
            const dx = wx - front.x, dz = wz - front.z
            // At the mouth, or in the cave already; not on the hill above it or behind.
            const atMouth = dx * dx + dz * dz < 14 * 14 || (loc.s >= -cavern.apron - 6 && loc.s <= 2 && Math.abs(loc.t) <= cavern.tunnelHalf + 4)
            if (atMouth || (loc.s > 0 && planDistance(cavern, loc.s, loc.t) < 4 && pos.y < terrain.heightAt(pos.x, pos.z) - 4)) {
              member.phase = 'enter'
            } else {
              // The way there is an ordinary drive. Steered straight at the mouth, a bot ran into whatever stood between: a base, trees, a lake.
              // When its own mind gives the trip up, finding no way or stuck on something, so does the bot. One that stopped
              // in water is sent to the shore first (BotBrain.ts), and carries on from there.
              const { kind, destination } = brain.mind!.activity, holds = kind === 'hold', ours = destination?.x === goal?.x && destination?.z === goal?.z
              if (goal && !holds && !ashore) return false
              const fresh = goal === null || !holds
              ashore = !fresh && !ours
              goal ??= { x: near(front.x, pos.x), y: cavern.y, z: near(front.z, pos.z) }
              brain.driveTo(safeDt, input, goal, 8, APPROACH_TIMEOUT_S, fresh)
              return true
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
            // Playful branch scout excursion (#805): designated crew members loop down a welded
            // side gallery to its turnaround pocket and return cleanly to the main chamber ring.
            if (member.branchIndex >= 0 && !member.branchDone && member.branchStage === 'none' && hangoutAge >= 8) {
              member.branchStage = 'out'
              member.branchProgress = 0.15
            }

            if (member.branchStage !== 'none' && member.branchIndex >= 0) {
              const wp = cavernBranchWaypoint(cavern, member.branchIndex, member.branchProgress, this.scratchA)
              targetX = wp.x; targetZ = wp.z
              speed = CIRCLE_SPEED
              const dx = wx - targetX
              const dz = wz - targetZ
              if (dx * dx + dz * dz < 6.5 * 6.5) {
                if (member.branchStage === 'out') {
                  member.branchProgress += 0.25
                  if (member.branchProgress >= 1) {
                    member.branchProgress = 0.65
                    member.branchStage = 'back'
                  }
                } else {
                  member.branchProgress -= 0.28
                  if (member.branchProgress <= 0) {
                    member.branchProgress = 0
                    member.branchStage = 'none'
                    member.branchDone = true
                  }
                }
              }
            } else {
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
          }

          if (member.phase === 'exit') {
            exitElapsed += safeDt
            if (exitElapsed > EXIT_TIMEOUT_S || loc.s < -cavern.apron - 5) return false
            if (member.branchStage !== 'none' && member.branchIndex >= 0) {
              // Return cleanly to the branch fork before heading out the main tunnel.
              const fork = cavernBranchWaypoint(cavern, member.branchIndex, 0, this.scratchA)
              targetX = fork.x; targetZ = fork.z
              speed = TUNNEL_SPEED
              const fdx = wx - targetX
              const fdz = wz - targetZ
              if (fdx * fdx + fdz * fdz < 7 * 7) {
                member.branchStage = 'none'
                member.branchDone = true
              }
            } else {
              const wp = cavernTunnelWaypoint(cavern, wx, wz, false, this.scratchA)
              targetX = wp.x; targetZ = wp.z
              speed = TUNNEL_SPEED
            }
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
          const status = pilot.drive({ x: tx, z: tz, speed }, input, safeDt)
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
