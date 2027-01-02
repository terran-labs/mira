import * as THREE from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import type { MeetStart } from '../Terrain'
import { PAD_EDGE } from './shuttle'
import {
  clearSpaceportClockOffset,
  cueSpaceportClockOffset,
  effectivePortTime,
  launchCueOffset,
  nearestLaunchTower,
  portTime,
  SPACEPORT_JUMP_COUNTDOWN_S,
  spaceportClockOffset,
  timeToNextLaunch,
  type SitePoint,
  type Tower,
} from './schedule'
import { canonical, portSite, type PortSite } from './site'

/** Safe viewing distance band from the active Orbital Launch Mount (metres). */
export const SPACEPORT_VIEW_MIN_DIST = 55
export const SPACEPORT_VIEW_MAX_DIST = 75
/** Minimum clearance from the second launch mount (strictly outside its 39 m tower/arm exclusion). */
export const SPACEPORT_OTHER_MOUNT_CLEAR = 45
/** Minimum clearance from either shuttle landing pad (strictly outside PAD_EDGE = 9.25 m). */
export const SPACEPORT_PAD_CLEAR = Math.ceil(PAD_EDGE) + 6
/** Flat concrete blast apron radius shared with #2086 Lane 5 (strictly inside #1409's 76 m apron). */
export const SPACEPORT_APRON_RADIUS = 70
/** Maximum local apron radius including the smooth outer concrete bevel / #1409 graded apron. */
export const SPACEPORT_APRON_MAX_RADIUS = 75
/** Grounded #2086 Lane 5 adjacent HLS Cargo Starship berth and cryogenic propellant sphere farms. */
export const SPACEPORT_HLS_LOCAL = { x: 0, z: -44, clearRadius: 26 } as const
export const SPACEPORT_PROPELLANT_FARMS = [
  { x: -46, z: -42, clearRadius: 20 },
  { x: 46, z: -42, clearRadius: 20 },
] as const
/** Minimum clearance from #2086 Lane 5's Spaceport Causeway touchdown ramp and side guard rails (metres). */
export const SPACEPORT_CAUSEWAY_CLEAR = 12
/** Minimum centre-to-centre spacing between neighboring vehicles on the viewing apron (metres). */
export const SPACEPORT_VIEW_CAR_GAP = 8.5
/** Chase camera framing on `/spaceport` arrival: 12 m arm, +13.75 deg upward tilt to frame Behemoth + Starship. */
export const SPACEPORT_CAMERA_ARM = 12
export const SPACEPORT_CAMERA_TIP = -0.24
/** Crisp mid-morning Martian sunlight when the visitor opens a fresh room. */
export const SPACEPORT_SUN_HOUR = 10.5

export interface SpaceportPlanLike {
  port: SitePoint
  solar: Pick<SitePoint, 'x' | 'z'>
  townPad?: SitePoint
  town?: Pick<SitePoint, 'x' | 'z'>
}

export interface SpaceportGroundLike {
  size: number
  seed: number
  heightAt(x: number, z: number): number
  liquidHeightAt?(x: number, z: number): number
  clear?(x: number, z: number, radius: number): boolean
}

export interface SpaceportJumpOptions {
  /** Synchronized room seconds (`dayNow()`). */
  now: number
  /** Other human vehicles already present in the room. */
  others?: readonly { x: number; z: number }[]
  /** Server-assigned arrival slot index for multiplayer separation. */
  slot?: number
}

export interface SpaceportJumpResult extends MeetStart {
  readonly tower: Tower
  readonly mount: SitePoint
  readonly distanceToMount: number
  readonly secondsToLaunch: number
}

/** Active solo-jump tower waiting for cover lift so slow shader warm-ups do not eat the T-13 s countdown. */
let pendingRevealTower: Tower | null = null

export function clearPendingSpaceportReveal(): void {
  pendingRevealTower = null
}

/**
 * Cue an imminent ~10 to 15 s Starship launch countdown on solo / fresh-room `/spaceport` entry
 * without mutating the synchronized room clock. Joining an occupied multiplayer room (`opens === false`)
 * clears any local cue so all players stay 100% synchronized on the room clock.
 */
export function cueSpaceportJump(
  seed: number,
  now: number,
  opens: boolean,
  countdownSeconds = SPACEPORT_JUMP_COUNTDOWN_S,
): { tower: Tower; secondsToLaunch: number; offset: number } {
  const rawClock = portTime(now, seed)
  if (!opens) {
    pendingRevealTower = null
    clearSpaceportClockOffset()
    const live = nearestLaunchTower(rawClock)
    return { tower: live.tower, secondsToLaunch: live.secondsToLaunch, offset: 0 }
  }
  const existing = spaceportClockOffset()
  if (existing !== 0) {
    const cued = nearestLaunchTower(effectivePortTime(now, seed))
    pendingRevealTower ??= cued.tower
    return { tower: cued.tower, secondsToLaunch: cued.secondsToLaunch, offset: existing }
  }
  const live = nearestLaunchTower(rawClock)
  pendingRevealTower = live.tower
  // Already inside the dramatic 10..15 s pre-launch window: no nudge needed.
  if (live.secondsToLaunch >= 10 && live.secondsToLaunch <= 15) {
    return { tower: live.tower, secondsToLaunch: live.secondsToLaunch, offset: 0 }
  }
  const offset = launchCueOffset(rawClock, live.tower, countdownSeconds)
  cueSpaceportClockOffset(offset, seed, now, countdownSeconds)
  const cued = nearestLaunchTower(effectivePortTime(now, seed))
  return { tower: cued.tower, secondsToLaunch: cued.secondsToLaunch, offset }
}

/**
 * Re-anchor the one-shot solo `/spaceport` launch countdown right as the arrival cover lifts,
 * keeping the exact same active launch tower regardless of how many seconds shader warm-up took.
 * No-op for occupied multiplayer joins (`pendingRevealTower === null`) and after its first reveal.
 */
export function reanchorSpaceportJump(
  seed: number,
  now: number,
  countdownSeconds = SPACEPORT_JUMP_COUNTDOWN_S,
): { tower: Tower; secondsToLaunch: number; offset: number } | undefined {
  const tower = pendingRevealTower
  if (tower === null) return undefined
  pendingRevealTower = null
  const rawClock = portTime(now, seed)
  const offset = launchCueOffset(rawClock, tower, countdownSeconds)
  cueSpaceportClockOffset(offset, seed, now, countdownSeconds)
  const cued = nearestLaunchTower(effectivePortTime(now, seed))
  return { tower, secondsToLaunch: cued.secondsToLaunch, offset }
}

/** Reconstruct the Spaceport local frame from `TrafficPlan` (shared by #1409 and #2086 Lane 5). */
export function spaceportSiteFromPlan(plan: SpaceportPlanLike, ground: Pick<SpaceportGroundLike, 'size' | 'heightAt'>): {
  site: PortSite
  groundedY: number
} {
  const port = { x: plan.port.x, y: ground.heightAt(plan.port.x, plan.port.z), z: plan.port.z }
  const yaw = Math.atan2(wrapDelta(plan.solar.x, port.x, ground.size), wrapDelta(plan.solar.z, port.z, ground.size))
  const townPad = plan.townPad ?? { x: port.x, y: port.y, z: port.z }
  const site = portSite(port, yaw, ground.size, townPad, port.y + 115)
  const m0 = canonical(site, site.mounts[0])
  const m1 = canonical(site, site.mounts[1])
  const groundedY = Math.max(port.y, ground.heightAt(m0.x, m0.z), ground.heightAt(m1.x, m1.z))
  return { site, groundedY }
}

/** True when local `(lx, lz)` stays clear of #2086 Lane 5's Spaceport Causeway touchdown ramp & guard rails. */
export function isClearOfSpaceportCauseway(
  lx: number,
  lz: number,
  site: PortSite,
  town?: Pick<SitePoint, 'x' | 'z'>,
): boolean {
  if (!town) return true
  const dx = wrapDelta(site.origin.x, town.x, site.size)
  const dz = wrapDelta(site.origin.z, town.z, site.size)
  const totalDist = Math.hypot(dx, dz)
  if (totalDist < 220) return true
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  // Unit vector from port centre toward Citadel in local port coordinates.
  const tx = (c * dx - s * dz) / totalDist
  const tz = (s * dx + c * dz) / totalDist
  const endInset = Math.min(SPACEPORT_APRON_RADIUS - 1.5, totalDist * 0.22)
  // Causeway ramp touches down at r = endInset with a 4.2 m inward lead-in toe and continues outward to Citadel.
  const along = lx * tx + lz * tz
  if (along < endInset - 4.5 - SPACEPORT_CAUSEWAY_CLEAR) return true
  const clampedAlong = Math.max(endInset - 4.5, Math.min(endInset + 16, along))
  const lateral = Math.hypot(lx - tx * clampedAlong, lz - tz * clampedAlong)
  return lateral >= SPACEPORT_CAUSEWAY_CLEAR
}

/** True when local apron coordinates `(lx, lz)` are safely clear of every mount, pad, HLS ship, cryo farm, and causeway ramp. */
export function isSafeSpaceportViewingSpot(
  lx: number,
  lz: number,
  site: PortSite,
  activeTower: Tower,
  town?: Pick<SitePoint, 'x' | 'z'>,
): boolean {
  const active = site.mounts[activeTower]
  const other = site.mounts[activeTower === 0 ? 1 : 0]
  const dActive = Math.hypot(lx - active.x, lz - active.z)
  if (dActive < SPACEPORT_VIEW_MIN_DIST || dActive > SPACEPORT_VIEW_MAX_DIST) return false
  if (Math.hypot(lx - other.x, lz - other.z) < SPACEPORT_OTHER_MOUNT_CLEAR) return false
  if (Math.hypot(lx, lz) > SPACEPORT_APRON_MAX_RADIUS) return false
  for (const pad of site.pads) {
    if (Math.hypot(lx - pad.x, lz - pad.z) < SPACEPORT_PAD_CLEAR) return false
  }
  if (Math.hypot(lx - SPACEPORT_HLS_LOCAL.x, lz - SPACEPORT_HLS_LOCAL.z) < SPACEPORT_HLS_LOCAL.clearRadius) return false
  for (const farm of SPACEPORT_PROPELLANT_FARMS) {
    if (Math.hypot(lx - farm.x, lz - farm.z) < farm.clearRadius) return false
  }
  if (!isClearOfSpaceportCauseway(lx, lz, site, town)) return false
  return true
}

/** Ordered viewing-apron local offsets `(xFactor * activeSide, z)` facing the active launch mount.
 * Primary hero seats sit strictly inside the 70 m flat concrete blast apron (`r <= 69 m`). */
function candidateLocalSpots(tower: Tower): Array<{ x: number; z: number }> {
  const s = tower === 0 ? -1 : 1
  return [
    // Primary row on the dead-flat <= 70 m concrete apron (hero spot first: 60 m from active mount).
    { x: s * 8, z: 67 },
    { x: s * 18, z: 66 },
    { x: -s * 2, z: 67 },
    { x: -s * 12, z: 66 },
    { x: -s * 21, z: 65 },
    // Inner row still >= 55 m from active mount and >= 45 m from inactive mount.
    { x: 0, z: 57 },
    { x: -s * 10, z: 56 },
    { x: -s * 20, z: 55.5 },
    // Outer apron shoulder seats (70..75 m, inside #1409 76 m apron & #2086 smooth concrete bevel).
    { x: s * 28, z: 67 },
    { x: s * 22, z: 71 },
    { x: s * 12, z: 73 },
    { x: s * 2, z: 74 },
  ]
}

/**
 * Compute a safe, grounded Cyber Behemoth initial spawn pose on the Spaceport viewing apron,
 * angled directly toward the launch mount closest to liftoff with upward camera framing.
 */
export function spaceportJumpStart(
  plan: SpaceportPlanLike,
  ground: SpaceportGroundLike,
  options: SpaceportJumpOptions,
): SpaceportJumpResult | undefined {
  const { site, groundedY } = spaceportSiteFromPlan(plan, ground)
  const clock = effectivePortTime(options.now, ground.seed)
  const live = nearestLaunchTower(clock)
  // Stay locked to the cued solo launch tower through cover warm-up so a slow shader compile
  // never rotates the Behemoth onto the inactive tower before `reanchorSpaceportJump` fires.
  const tower: Tower = pendingRevealTower ?? live.tower
  const secondsToLaunch = tower === live.tower ? live.secondsToLaunch : timeToNextLaunch(clock, tower)
  const activeMount = canonical(site, site.mounts[tower])
  const others = options.others ?? []

  const valid: Array<{
    wx: number
    wz: number
    y: number
    deckY?: number
    dist: number
  }> = []

  for (const local of candidateLocalSpots(tower)) {
    if (!isSafeSpaceportViewingSpot(local.x, local.z, site, tower, plan.town)) continue
    const world = canonical(site, { x: local.x, y: 0, z: local.z })
    const rawY = ground.heightAt(world.x, world.z)
    if (!Number.isFinite(rawY)) continue
    const localRadius = Math.hypot(local.x, local.z)
    const surfaceY = localRadius <= SPACEPORT_APRON_RADIUS ? Math.max(rawY, groundedY) : rawY
    const liquid = ground.liquidHeightAt?.(world.x, world.z) ?? -Infinity
    if (Number.isFinite(liquid) && surfaceY <= liquid + 0.15) continue
    if (ground.clear && !ground.clear(world.x, world.z, 3.2)) continue
    const dist = Math.hypot(
      wrapDelta(activeMount.x, world.x, ground.size),
      wrapDelta(activeMount.z, world.z, ground.size),
    )
    valid.push({
      wx: world.x,
      wz: world.z,
      y: surfaceY,
      deckY: localRadius <= SPACEPORT_APRON_RADIUS ? surfaceY : undefined,
      dist,
    })
  }
  if (!valid.length) return undefined

  const open = (spot: typeof valid[number]) =>
    others.every(car =>
      Math.hypot(wrapDelta(spot.wx, car.x, ground.size), wrapDelta(spot.wz, car.z, ground.size)) >= SPACEPORT_VIEW_CAR_GAP,
    )

  const preferredIndex = options.slot !== undefined && Number.isInteger(options.slot) && options.slot >= 0
    ? options.slot % valid.length
    : 0
  const ordered = [...valid.slice(preferredIndex), ...valid.slice(0, preferredIndex)]
  const chosen = ordered.find(open) ?? valid[0]

  const dx = wrapDelta(activeMount.x, chosen.wx, ground.size)
  const dz = wrapDelta(activeMount.z, chosen.wz, ground.size)
  const heading = Math.atan2(dx, dz)

  return {
    position: new THREE.Vector3(chosen.wx, chosen.y, chosen.wz),
    ...(chosen.deckY !== undefined ? { deckY: chosen.deckY } : {}),
    heading,
    look: heading,
    tip: SPACEPORT_CAMERA_TIP,
    arm: SPACEPORT_CAMERA_ARM,
    animal: { x: activeMount.x, y: groundedY + 28, z: activeMount.z },
    home: site.origin.x,
    hour: SPACEPORT_SUN_HOUR,
    beside: ordered.filter(s => s !== chosen).map(s => ({ x: s.wx, z: s.wz })),
    note: `Spaceport launch mount ${tower + 1}, ${Math.round(chosen.dist)} m out, T-${Math.round(secondsToLaunch)}s`,
    tower,
    mount: activeMount,
    distanceToMount: chosen.dist,
    secondsToLaunch,
  }
}
