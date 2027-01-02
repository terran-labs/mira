import { CATCH, portPose, STAND } from './flight'

/** Seconds on the synchronized room clock. Watch two exchanges the towers.
 * A ship stays for five minutes. The approach starts above the draw range. */
export const PERIOD = 1200
/** Seconds after catch when a standing Starship begins Raptor ignition and lifts off. */
export const IGNITION_AGE = 294
export const LAUNCH_AGE = 300
/** Default T-minus countdown (seconds) cued on solo/opener `/spaceport` jump links (#2154). */
export const SPACEPORT_JUMP_COUNTDOWN_S = 13
const catches = [0, 180, 390, 600, 780, 990] as const
const mod = (t: number) => ((t % PERIOD) + PERIOD) % PERIOD
export type Tower = 0 | 1

/**
 * Quiet turnaround intervals `[start, end)` within `[0, PERIOD)` where BOTH towers hold a static
 * standing rocket (`age` in `[34, 284]`, CAA = 1, QD = 1, arms open, thrust = 0) and the shuttle
 * hopper sits parked at the town pad (`d` in `[70, 124)`, thrust = 0). Every spaceport mesh,
 * collider, arm, plume, and sound is identical across all six windows, allowing a zero-pop handoff
 * from a solo `/spaceport` launch cue back to the shared room clock (#2163).
 */
const QUIET_SYNC_WINDOWS: readonly (readonly [number, number])[] = [
  [70, 74],
  [250, 284],
  [460, 464],
  [670, 674],
  [850, 884],
  [1060, 1064],
]

/** Seconds after liftoff (`LAUNCH_AGE`) when the ascending rocket clears view (`present === false`). */
export const LAUNCH_CLEAR_AFTER_S = 30

interface SpaceportResyncPlan {
  readonly seed: number
  /** Room seconds when the cued schedule settles into a quiet turnaround window and holds. */
  readonly holdAt: number
  /** Static quiet clock held while waiting for the shared room clock to enter a matching window. */
  readonly holdClock: number
  /** Room seconds when the shared room clock enters a matching quiet window and offset resets to 0. */
  readonly syncAt: number
}

let localCueOffset = 0
let resyncPlan: SpaceportResyncPlan | null = null

/** True when `clock` sits inside a completely static turnaround window across both towers and the hopper. */
export function isQuietSyncClock(clock: number): boolean {
  const c = mod(clock)
  for (const [start, end] of QUIET_SYNC_WINDOWS) {
    if (c >= start && c < end) return true
  }
  return false
}

/** Padding (seconds) inside a quiet window start to keep epoch float arithmetic strictly inside `[start, end)`. */
const QUIET_WINDOW_PAD = 0.05

/** Seconds from `clock` until the next quiet turnaround window (`0` if already inside one). */
export function nextQuietSyncDelay(clock: number): number {
  const c = mod(clock)
  if (isQuietSyncClock(c)) return 0
  let best = PERIOD
  for (const [start] of QUIET_SYNC_WINDOWS) {
    const delta = mod(start + QUIET_WINDOW_PAD - c)
    if (delta < best) best = delta
  }
  return best === PERIOD ? 0 : best
}

/** Active local launch-countdown offset (seconds) set by `/spaceport` for solo/opener visits; 0 when synced to the room clock. */
export function spaceportClockOffset(): number {
  return localCueOffset
}

/** Read-only snapshot of the pending post-launch room-clock resync schedule, or null when synced/manual. */
export function spaceportResyncSchedule(): { readonly holdAt: number; readonly holdClock: number; readonly syncAt: number } | null {
  return resyncPlan ? { holdAt: resyncPlan.holdAt, holdClock: resyncPlan.holdClock, syncAt: resyncPlan.syncAt } : null
}

export function setSpaceportClockOffset(offsetSeconds: number): void {
  localCueOffset = Number.isFinite(offsetSeconds) ? mod(offsetSeconds) : 0
  resyncPlan = null
}

/**
 * Apply a one-shot solo `/spaceport` launch cue and arm its automatic zero-pop return to the
 * shared room clock (`localCueOffset = 0`) once the initial cued launch finishes (#2163).
 */
export function cueSpaceportClockOffset(
  offsetSeconds: number,
  seed: number,
  now: number,
  countdownSeconds = SPACEPORT_JUMP_COUNTDOWN_S,
): void {
  const offset = Number.isFinite(offsetSeconds) ? mod(offsetSeconds) : 0
  localCueOffset = offset
  if (offset === 0) {
    resyncPlan = null
    return
  }
  const clamped = Math.max(1, Math.min(60, countdownSeconds))
  const afterLaunch = now + clamped + LAUNCH_CLEAR_AFTER_S
  const cuedAfterLaunch = portTime(afterLaunch + offset, seed)
  const toQuiet = nextQuietSyncDelay(cuedAfterLaunch)
  const holdAt = afterLaunch + toQuiet
  const holdClock = mod(cuedAfterLaunch + toQuiet)
  const syncAt = holdAt + nextQuietSyncDelay(portTime(holdAt, seed))
  resyncPlan = { seed, holdAt, holdClock, syncAt }
}

export function clearSpaceportClockOffset(): void {
  localCueOffset = 0
  resyncPlan = null
}

export function portTime(roomSeconds: number, seed: number) {
  // Reduce before applying the seed offset. Never scale the epoch by a changing rate.
  return mod(mod(roomSeconds) + (seed >>> 0) % PERIOD)
}

/** Synchronized room-clock port time plus any active solo `/spaceport` launch cue.
 * Automatically returns to the unmodified shared room clock at a quiet turnaround window
 * once the initial cued launch finishes (#2163). */
export function effectivePortTime(roomSeconds: number, seed: number) {
  if (localCueOffset === 0) return portTime(roomSeconds, seed)
  if (resyncPlan && resyncPlan.seed === seed) {
    if (roomSeconds >= resyncPlan.syncAt) {
      localCueOffset = 0
      resyncPlan = null
      return portTime(roomSeconds, seed)
    }
    if (roomSeconds >= resyncPlan.holdAt) return resyncPlan.holdClock
  }
  return portTime(roomSeconds + localCueOffset, seed)
}

/** Seconds until the next liftoff (`age === LAUNCH_AGE`) on `tower` from `clock`.
 * Returns `0` while a ship is actively lifting off (`age` in `[300, 308)`). */
export function timeToNextLaunch(clock: number, tower: Tower): number {
  const c = mod(clock)
  const age = sinceCatch(c, tower)
  if (age >= LAUNCH_AGE && age < LAUNCH_AGE + 8) return 0
  let best = PERIOD
  for (let i = tower; i < catches.length; i += 2) {
    const launchClock = mod(catches[i] + LAUNCH_AGE)
    const wait = mod(launchClock - c)
    if (wait < best) best = wait
  }
  return best
}

/** Pick whichever launch tower is closest to liftoff at `clock` (preferring an active/imminent liftoff). */
export function nearestLaunchTower(clock: number): { tower: Tower; secondsToLaunch: number; age: number } {
  const c = mod(clock)
  const w0 = timeToNextLaunch(c, 0)
  const w1 = timeToNextLaunch(c, 1)
  const tower: Tower = w1 < w0 ? 1 : 0
  return { tower, secondsToLaunch: tower === 0 ? w0 : w1, age: sinceCatch(c, tower) }
}

/**
 * Compute a local clock offset in `[0, PERIOD)` so `tower` sits at `T-countdownSeconds` before
 * liftoff (`age === LAUNCH_AGE - countdownSeconds`, default 13 s -> age 287).
 * Never mutates the synchronized room clock; callers apply it only for solo/room-opener jumps.
 */
export function launchCueOffset(clock: number, tower: Tower, countdownSeconds = SPACEPORT_JUMP_COUNTDOWN_S): number {
  const clamped = Math.max(1, Math.min(60, countdownSeconds))
  const targetAge = LAUNCH_AGE - clamped
  const c = mod(clock)
  let best = PERIOD
  for (let i = tower; i < catches.length; i += 2) {
    const targetClock = mod(catches[i] + targetAge)
    const delta = mod(targetClock - c)
    if (delta < best) best = delta
  }
  return best === PERIOD ? 0 : best
}

export function sinceCatch(clock: number, tower: Tower) {
  let age = PERIOD
  for (let i = tower; i < catches.length; i += 2) {
    age = Math.min(age, mod(clock - catches[i] + 60) - 60)
  }
  return age
}

export function flightAt(clock: number, tower: Tower, site?: FlightSite) {
  const age = sinceCatch(clock, tower)
  const phase = age < 0 ? .46 * Math.max(0, 1 + age / 40)
    : age < 30 ? .46 + age / 100
    : age < 294 ? .76
    : age < 300 ? .76 + .04 * ((age - 294) / 6)
    : .8 + .2 * Math.min(1, (age - 300) / 16)
  const p = portPose(phase)
  // Continue the endpoint velocities. Both ends are out of sight when the
  // next flight takes the slot. Only the high, open carriage remains.
  if (age < -40) {
    const u = -40 - age
    p.y += (2 * 206 / 40) * u + .43 * u ** 3
  } else if (age > 316) {
    const u = Math.min(14, age - 316)
    p.y += (2 * 260 / 16) * u + 1.1 * u ** 3
  }
  const present = age < 330
  if (age > 320) p.thrust *= smooth((330 - age) / 10)
  const h = restHeight(age)
  const rest = h === CATCH ? 'caught' : h === STAND ? 'standing' : null
  let x=0, yaw=0
  if (site?.entry && age < -13) {
    const gate=site.entry, mount=site.mounts[tower]
    // Drift across the pad's skyline before turning down into the catch.
    // A cubic join leaves both position and velocity continuous at the turn.
    const u=Math.max(0,(age+36)/23)
    const weight=1-smooth(u)
    const progress=age < -36 ? 1-(age+43)*.008 : .944*weight-.184*u*(1-u)**2
    const dx=gate.x-mount.x, dz=gate.z-mount.z
    yaw=Math.atan2(dx,dz)*(1-smooth((age+30)/17))
    x=dx*progress
    p.z=dz*progress+p.z*(1-weight)
    const high=gate.y-(age+43)*3+3.3*Math.max(0,-49-age)**3
    p.y+=weight*(high-p.y)
  }
  p.y+=(site?.approachLift??0)*liftWeight(age)
  return { ...p, x, yaw, age, phase, present, rest }
}

export interface SitePoint { x: number; y: number; z: number }
export interface FlightSite {
  /** Unwrapped local coordinates, metres from the graded centre. */
  mounts: readonly [SitePoint, SitePoint]
  pads: readonly [SitePoint, SitePoint]
  town: SitePoint
  /** Clear of the tallest ground along both hopper legs. */
  cruiseY: number
  crossing?: { town: SitePoint; gate: SitePoint; tangent: SitePoint }
  entry?: SitePoint
  approachLift?: number
}

const smooth = (u: number) => {
  const v = Math.min(1, Math.max(0, u))
  return v * v * (3 - 2 * v)
}

// Cross the ridge at altitude, then descend vertically over the apron.
export const liftWeight=(age:number)=>smooth((age+37)/9)*smooth((-age-8)/7)

/** First rise vertically, then cross at altitude, then set down feet first.
 * On the second leg use the next tower, so the watch boundary is a hold. */
export function hopperLeg(clock: number, site: FlightSite) {
  let age = PERIOD, tower: Tower = 0
  for (let i = 0; i < catches.length; i++) {
    const d = mod(clock - catches[i])
    if (d < age) { age = d; tower = (i % 2) as Tower }
  }
  const outbound = age < 124
  const a = outbound ? site.pads[tower] : site.town
  const b = outbound ? site.town : site.pads[1 - tower]
  const t = age - (outbound ? 42 : 124)
  return { a, b, t }
}

export function parkedPad(clock: number, site: FlightSite) {
  const { a, b, t } = hopperLeg(clock, site)
  return t < 0 ? a : t >= 28 ? b : null
}

/** Two Hermite arcs share a sideways velocity at the canyon. The town
 * image for the return can differ from the direct route across the seam. */
export function crossingPoint(site: FlightSite, pad: SitePoint, u: number) {
  const {town,gate,tangent}=site.crossing!
  const first=u<.5, v=first?2*u:2*u-1
  const a=first?town:gate, b=first?gate:pad
  const f=smooth(v), g=first?v*v*(v-1):v*(1-v)*(1-v)
  return {x:a.x+(b.x-a.x)*f+tangent.x*g,z:a.z+(b.z-a.z)*f+tangent.z*g}
}

export function hopperAt(clock: number, site: FlightSite) {
  const { a, b, t } = hopperLeg(clock, site)
  // Exact pad coordinates while parked, including at the instant of
  // touchdown. The return arc may use another image of the same town.
  if (t<=0 || t>=28) return {...(t<=0?a:b), thrust:0, parked:t<0 || t>=28}
  const lift = smooth(t / 6), across = smooth((t - 5) / 18), land = smooth((t - 22) / 6)
  const crossing = a===site.town && site.crossing
  const point = crossing ? crossingPoint(site,b,Math.max(0,Math.min(1,(t-5)/18))) :
    {x: a.x + (b.x - a.x) * across, z: a.z + (b.z - a.z) * across}
  const height = crossing ? crossing.gate.y : site.cruiseY
  return {
    ...point,
    y: a.y + (height - a.y) * lift + (b.y - height) * land,
    thrust: smooth(t / 2) * smooth((28 - t) / 2) * (1 - .65 * smooth((t - 3) / 5) * smooth((25 - t) / 5)),
    parked: false,
  }
}

/** No dynamic pose is needed to tell physics that a stationary hull has left. */
export function parkedHeight(clock: number, tower: Tower) {
  return restHeight(sinceCatch(clock, tower))
}

function restHeight(t: number) {
  return t >= 0 && t < 5 ? CATCH : t >= 17 && t < 300 ? STAND : null
}
