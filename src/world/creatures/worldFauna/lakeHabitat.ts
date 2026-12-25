/**
 * Freshwater lake habitat anchors and deterministic aquatic motion evaluators (#762).
 *
 * Defines the core `BeaverLodgeAnchor` and `SunkenLogAnchor` contract shared between lake-floor
 * scenery and `worldFauna`. When scenery passes real anchors through `WorldFaunaContext.lakeHabitat`,
 * beavers, otters, pond turtles, and diving loons inhabit those exact world structures. When
 * omitted, deterministic fallback anchors are derived from the basin frame and terrain height
 * so every world works seamlessly on its own.
 *
 * All motion is pure, deterministic on the shared room clock (`dayNow`), calm, and non-violent:
 * zero fear, flinch, or teleport states.
 */
import { nearestImage } from '../../../../shared/wrap'
import type { FaunaFrame } from './species'
import type { Ground } from './sculpt'

export interface Vec2XZ {
  readonly x: number
  readonly z: number
}

export interface Vec3XYZ {
  readonly x: number
  readonly y: number
  readonly z: number
}

/**
 * Inhabited beaver lodge and dam anchor placed by lake-floor scenery and consumed by worldFauna.
 * World metres, with settled lake surface at y = 0 (negative y underwater).
 */
export interface BeaverLodgeAnchor {
  /** World centre of the domed stick lodge (partially submerged beside the bank/dam). */
  readonly lodgeCenter: Vec3XYZ
  /** Approximate outer radius of the stick lodge dome (m), used for clearance and retreat hiding. */
  readonly lodgeRadius: number
  /** Two endpoints defining the beaver dam line across the cove or inlet edge. */
  readonly damLine: readonly [Vec3XYZ, Vec3XYZ]
  /** Submerged entry mouth of the underwater lodge tunnel (y < -0.45 m, outside the lodge wall). */
  readonly underwaterEntrance: Vec3XYZ
  /** Deeper interior waypoint inside the lodge tunnel where a retreating beaver slips out of sight. */
  readonly lodgeInterior?: Vec3XYZ
  /** Calm open-water surface exit point just beyond the underwater tunnel mouth (y ~ 0). */
  readonly surfaceExit: Vec3XYZ
  /** Which of the world's lakes it is in: 0, or left out, for the animals' own, beside the landing pad. */
  readonly lake?: number
}

/**
 * Fallen log in the lake (fully submerged or half-sunken), used by otters for corkscrew play
 * loops, by beavers on dam patrols, and by pond turtles basking calmly in the sun.
 */
export interface SunkenLogAnchor {
  readonly start: Vec3XYZ
  readonly end: Vec3XYZ
  readonly radius: number
  /** Optional exposed sun-warmed perch on the log for a basking pond turtle (y >= -0.05). */
  readonly baskSpot?: Vec3XYZ
  /** Optional heading (radians, +X = 0) along the log for basking alignment. */
  readonly baskYaw?: number
  /** Which of the world's lakes it is in: 0, or left out, for the animals' own, beside the landing pad. */
  readonly lake?: number
}

/** Optional freshwater lake habitat anchors supplied by lake-floor scenery into `WorldFaunaContext`. */
export interface FreshwaterHabitatAnchors {
  /** Settled water surface elevation (m) for this lake; defaults to `frame.lake.waterY` or 0. */
  readonly waterY?: number
  readonly beaverLodge?: BeaverLodgeAnchor
  /** Multiple inhabited beaver lodges for multi-lake worlds (merged with singular `beaverLodge`). */
  readonly beaverLodges?: readonly BeaverLodgeAnchor[]
  readonly sunkenLogs?: readonly SunkenLogAnchor[]
  /** Optional underwater cave or shelf waypoints for deeper aquatic exploration loops. */
  readonly underwaterCaves?: readonly Vec3XYZ[]
}

interface ShoreSurvey {
  seed: number
  clear(x: number, z: number, r: number): boolean
  bare(x: number, z: number, r: number): boolean
  grassy(x: number, z: number): boolean
}

interface OtterHome extends Vec2XZ {
  radius: number
  bank?: OtterBank
}

interface OtterBank extends Vec3XYZ {
  /** Heading along the crest. Turn over the shoulder into the water on the way down. */
  yaw: number
  roll: number
}

/** Find firm ground once per pair. Search from the existing log, so a deep lake
 * without a gentle shore within swimming distance keeps the whole water routine. */
function findOtterBank(home: Vec2XZ, water: number, land: Ground, survey: ShoreSurvey,
  lodges: readonly BeaverLodgeAnchor[], perch?: Vec2XZ): OtterBank | undefined {
  const start = (survey.seed * .61803398875 % 1) * TAU
  let shelf: OtterBank | undefined
  // Keep the original dry-shore search first. If nothing fits, a second
  // pass between rays can find a narrow shelf on the next terrain face.
  for (let ray = 0; ray < 96; ray++) {
    if (ray >= 48 && shelf) break
    const angle = start + (ray % 48 + (ray >= 48 ? .5 : 0)) * TAU / 48
    const dx = Math.cos(angle), dz = Math.sin(angle)
    for (let d = 3; d <= 18;) {
      const x = home.x + dx * d, z = home.z + dz * d
      const y = land(x, z)
      if (!Number.isFinite(y) || y > water + .28) break
      // Cross deep water cheaply. Only a narrow strip of shore has room
      // for the feet and belly to rest on the same ground triangle.
      d += y < water - .62 ? 1.05 : y < water - .15 ? .15 : .09
      const wet = y < water
      if (wet) {
        // Revised Alpine turf can run to the very edge. A shallow ledge
        // with dry land immediately behind it lets the pair brace there.
        if (shelf || y < water - .1 || y > water - .06) continue
      } else if (y < water + .065) continue
      const gx = (land(x + .25, z) - land(x - .25, z)) * 2
      const gz = (land(x, z + .25) - land(x, z - .25)) * 2
      const grade = Math.hypot(gx, gz)
      if (!(grade <= .3 && dx * gx + dz * gz > .045)) continue
      const ux = gz / grade, uz = -gx / grade
      if (wet && !(land(x - uz * .7, z + ux * .7) > water)) continue
      if (perch && Math.hypot(x - perch.x, z - perch.z) < 2) continue
      if (lodges.some(l => Math.hypot(x - l.lodgeCenter.x, z - l.lodgeCenter.z) < l.lodgeRadius + 3)) continue
      if (!survey.clear(x, z, 1.1) || !survey.bare(x, z, 1.1)) continue
      // The arc offsets the animal along the contour. Measuring across the
      // line to the log instead can look uphill into grass it never reaches.
      let usable = true
      for (let k = 0; k <= 6 && usable; ++k) {
        const u = x - dx * k * .5, v = z - dz * k * .5
        const h = land(u, v)
        if (!(h <= y + .03 && h >= y - .23 * k) || (k === 6 && h > water - .2)
          || !survey.bare(u, v, 1.35) || !survey.clear(u, v, 1.35)) usable = false
        for (let j = -2; j <= 2 && usable; ++j) {
          if (survey.grassy(u + ux * j * .5, v + uz * j * .5)) usable = false
        }
      }
      if (!usable) continue
      // Local X points along the shore, local Z uphill. Reject ridges and
      // hollows under the paws rather than balancing on one foot.
      for (let i = -8; i <= 5 && usable; i++) {
        for (let j = -2; j <= 2; j++) {
          const a = i * .1, b = j * .09
          const h = land(x + ux * a - uz * b, z + uz * a + ux * b)
          if (!(Math.abs(h - y - b * grade) < (i < -4 ? .018 : .0016))) usable = false
        }
      }
      if (usable) {
        const bank = { x, y, z, yaw: Math.atan2(-uz, ux), roll: -Math.atan(grade) }
        if (!wet) return bank
        shelf = bank
      }
    }
  }
  return shelf
}

/** Resolved habitat used internally by worldFauna after filling deterministic defaults if needed. */
export interface ResolvedFreshwaterHabitat {
  readonly waterY: number
  readonly beaverLodge?: BeaverLodgeAnchor
  readonly beaverLodges: readonly BeaverLodgeAnchor[]
  readonly lodgeInterior?: Vec3XYZ
  readonly sunkenLogs: readonly SunkenLogAnchor[]
  readonly otterHome?: OtterHome
  /** The log the otters loop round: one of `sunkenLogs`, or a line through open water where none will do. */
  readonly otterLog?: SunkenLogAnchor
  readonly turtleBask?: { x: number; y: number; z: number; yaw: number; waterDirX: number; waterDirZ: number }
  readonly turtleGlide?: { x: number; z: number; radius: number }
  readonly loonHome?: { x: number; z: number; radius: number }
}

const TAU = Math.PI * 2
const clamp = (v: number, lo: number, hi: number) => !Number.isFinite(v) ? lo : v < lo ? lo : v > hi ? hi : v
const smooth01 = (x: number) => !(x > 0) ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x)
const lerp = (a: number, b: number, t: number) => a + (b - a) * t

function finiteVec3(v: Vec3XYZ | undefined): v is Vec3XYZ {
  return Boolean(v && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z))
}

function findDeepPatch(
  land: Ground,
  frame: FaunaFrame,
  waterY: number,
  minDepth: number,
  clearRadius: number,
  candidates: readonly (readonly [number, number])[],
  avoid?: readonly Vec2XZ[],
  avoidDist = 8,
): { x: number; z: number } | undefined {
  const ok = (at: Vec2XZ): boolean => {
    if (avoid) {
      for (let i = 0; i < avoid.length; i++) {
        const dx = at.x - avoid[i].x, dz = at.z - avoid[i].z
        if (dx * dx + dz * dz < avoidDist * avoidDist) return false
      }
    }
    if (!(land(at.x, at.z) < waterY - minDepth)) return false
    for (let k = 0; k < 8; k++) {
      const a = (k * TAU) / 8
      const px = at.x + Math.cos(a) * clearRadius
      const pz = at.z + Math.sin(a) * clearRadius
      if (!(land(px, pz) < waterY - minDepth * 0.72)) return false
    }
    return true
  }
  for (let i = 0; i < candidates.length; i++) {
    const at = frame.toWorld({ x: candidates[i][0], z: candidates[i][1] })
    if (ok(at)) return at
  }
  // Fallback along the line from inlet toward lake centre at staggered lateral offsets.
  const { inlet, lake } = frame
  const dx = lake.centre.x - inlet.x, dz = lake.centre.z - inlet.z
  const len = Math.hypot(dx, dz) || 1
  const px = -dz / len, pz = dx / len
  for (const f of [0.22, 0.36, 0.50, 0.64, 0.78, 0.92, 1.0]) {
    for (const side of [0, 8, -8, 15, -15]) {
      const at = { x: inlet.x + dx * f + px * side, z: inlet.z + dz * f + pz * side }
      if (ok(at)) return at
    }
  }
  return undefined
}

function findShallowBankPerch(
  land: Ground,
  frame: FaunaFrame,
  waterY: number,
  near: Vec2XZ,
): { x: number; y: number; z: number; yaw: number; waterDirX: number; waterDirZ: number } | undefined {
  // Walk radially outward from `near` toward shore to find a calm sunlit bank edge
  // sitting just above settled water (y - waterY in [0.03, 0.38]) with deeper water adjacent.
  const { lake } = frame
  let best: { x: number; y: number; z: number; yaw: number; waterDirX: number; waterDirZ: number; score: number } | undefined
  for (let aIdx = 0; aIdx < 32; aIdx++) {
    const a = (aIdx * TAU) / 32
    const dirX = Math.cos(a), dirZ = Math.sin(a)
    for (let d = 2.5; d <= 36; d += 1.0) {
      const x = near.x + dirX * d, z = near.z + dirZ * d
      const h = land(x, z)
      if (!(h >= waterY + 0.03 && h <= waterY + 0.38)) continue
      // Check step toward water is submerged and step away is gently sloped.
      const wx = x - dirX * 2.2, wz = z - dirZ * 2.2
      const wh = land(wx, wz)
      if (!(wh < waterY - 0.3)) continue
      const slope = Math.abs(land(x + 0.6, z) - land(x - 0.6, z)) + Math.abs(land(x, z + 0.6) - land(x, z - 0.6))
      if (slope > 0.9) continue
      const toLake = Math.hypot(x - lake.centre.x, z - lake.centre.z)
      const score = -slope * 2 - Math.abs(h - (waterY + 0.14)) * 3 - toLake * 0.01
      if (!best || score > best.score) {
        const wLen = Math.hypot(wx - x, wz - z) || 1
        const wdx = (wx - x) / wLen, wdz = (wz - z) / wLen
        best = {
          x, y: h + 0.03, z,
          yaw: Math.atan2(-wdz, wdx),
          waterDirX: wdx, waterDirZ: wdz,
          score,
        }
      }
      break
    }
  }
  return best
}

function defaultBeaverLodge(
  land: Ground,
  frame: FaunaFrame,
  waterY: number,
  swimCenter: Vec2XZ | undefined,
): BeaverLodgeAnchor | undefined {
  if (!swimCenter) return undefined
  // Find a calm bank-edge lodge spot near the swimming beaver's cove so the beaver emerges
  // directly into open water and retreats straight into its submerged tunnel.
  const bank = findShallowBankPerch(land, frame, waterY, swimCenter)
  const lodgeX = bank ? bank.x : swimCenter.x
  const lodgeZ = bank ? bank.z : swimCenter.z
  const outX = bank ? bank.waterDirX : 0
  const outZ = bank ? bank.waterDirZ : -1
  const sideX = -outZ, sideZ = outX
  const lodgeRadius = 1.9
  const entX = lodgeX + outX * (lodgeRadius + 0.75)
  const entZ = lodgeZ + outZ * (lodgeRadius + 0.75)
  const entFloor = land(entX, entZ)
  const entY = Number.isFinite(entFloor) ? clamp(entFloor + 0.35, waterY - 1.6, waterY - 0.55) : waterY - 0.75
  const exitX = lodgeX + outX * (lodgeRadius + 3.2)
  const exitZ = lodgeZ + outZ * (lodgeRadius + 3.2)
  const interior: Vec3XYZ = {
    x: lodgeX + outX * 0.35,
    y: Math.min(entY, waterY - 0.55),
    z: lodgeZ + outZ * 0.35,
  }
  const damA: Vec3XYZ = { x: lodgeX - sideX * 4.5 + outX * 1.4, y: waterY + 0.05, z: lodgeZ - sideZ * 4.5 + outZ * 1.4 }
  const damB: Vec3XYZ = { x: lodgeX + sideX * 4.5 + outX * 1.4, y: waterY + 0.05, z: lodgeZ + sideZ * 4.5 + outZ * 1.4 }
  return {
    lodgeCenter: { x: lodgeX, y: Math.max(waterY + 0.05, land(lodgeX, lodgeZ)), z: lodgeZ },
    lodgeRadius,
    damLine: [damA, damB],
    underwaterEntrance: { x: entX, y: entY, z: entZ },
    lodgeInterior: interior,
    surfaceExit: { x: exitX, y: waterY, z: exitZ },
  }
}

/** Radius of the otters' home, m. */
const OTTER_RADIUS = 7.5
/** Metres their loop reaches along their log and, at its widest, to each side of it. */
const otterReach = (radius: number) => ({ along: Math.min(radius * 0.72, 5.2), across: Math.min(radius * 0.44, 3.1) * 0.5 })

/** Whether otters can loop round a log: it lies under water, and so does the bed all the way round their loop. */
function loopsClear(log: SunkenLogAnchor, land: Ground, waterY: number): boolean {
  const { start, end } = log
  if (!((start.y + end.y) * 0.5 < waterY - 0.9 && Math.max(start.y, end.y) < waterY - 0.45)) return false
  const len = Math.hypot(end.x - start.x, end.z - start.z) || 1
  const ax = (end.x - start.x) / len, az = (end.z - start.z) / len, { along, across } = otterReach(OTTER_RADIUS)
  for (let k = 0; k < 32; k++) {
    const u = Math.sin((k * TAU) / 32) * along, v = Math.sin((k * TAU) / 16) * across
    if (!(land((start.x + end.x) * 0.5 + ax * u - az * v, (start.z + end.z) * 0.5 + az * u + ax * v) < waterY - 0.5)) return false
  }
  return true
}

/**
 * A home in the animals' own lake, written beside the rest of their country. Where the lake is across the
 * world's seam from the pad, the lodge and logs are numbered from the other side of the world, and an
 * animal sent to those numbers is drawn a whole world away from its lake.
 */
function beside<A extends BeaverLodgeAnchor | SunkenLogAnchor>(anchor: A, at: Vec3XYZ, frame: FaunaFrame, size: number): A {
  if (anchor.lake || !(size > 0)) return anchor
  const dx = nearestImage(at.x, frame.lake.centre.x, size) - at.x, dz = nearestImage(at.z, frame.lake.centre.z, size) - at.z
  if (!dx && !dz) return anchor
  const moved = (v: unknown): unknown => Array.isArray(v) ? v.map(moved)
    : v && typeof v === 'object' ? { ...v, x: (v as Vec3XYZ).x + dx, z: (v as Vec3XYZ).z + dz } : v
  return Object.fromEntries(Object.entries(anchor).map(([k, v]) => [k, moved(v)])) as unknown as A
}

function validLodge(l: BeaverLodgeAnchor | undefined): l is BeaverLodgeAnchor {
  return Boolean(l && finiteVec3(l.lodgeCenter) && finiteVec3(l.underwaterEntrance) && finiteVec3(l.surfaceExit))
}

/**
 * Resolve freshwater habitat anchors from optional scenery-provided anchors, falling back
 * deterministically to basin-frame lake sites so every Alpine world is richly inhabited.
 *
 * The animals live in the frame's lake, so only a lodge, a log or a perch in that lake is a home. Building
 * can take the last one there: the next in the list may be another lake's, a walk over the hills away.
 * `size`: the world's width where it wraps.
 */
export function resolveFreshwaterHabitat(
  land: Ground,
  frame: FaunaFrame,
  swimCenter: Vec2XZ | undefined,
  supplied?: FreshwaterHabitatAnchors,
  size = 0,
  shore?: ShoreSurvey,
): ResolvedFreshwaterHabitat {
  const frameWaterY = frame.waterY ?? (frame.lake as { waterY?: number }).waterY
  const waterY = supplied?.waterY !== undefined && Number.isFinite(supplied.waterY)
    ? supplied.waterY
    : (frameWaterY !== undefined && Number.isFinite(frameWaterY) ? frameWaterY : 0)

  const suppliedLodges: BeaverLodgeAnchor[] = []
  if (validLodge(supplied?.beaverLodge)) suppliedLodges.push(beside(supplied.beaverLodge, supplied.beaverLodge.lodgeCenter, frame, size))
  if (supplied?.beaverLodges) {
    for (let i = 0; i < supplied.beaverLodges.length; i++) {
      const l = supplied.beaverLodges[i]
      if (validLodge(l) && l !== supplied.beaverLodge) suppliedLodges.push(beside(l, l.lodgeCenter, frame, size))
    }
  }
  const rawLodge = suppliedLodges.find(l => !l.lake) ?? defaultBeaverLodge(land, frame, waterY, swimCenter)
  const beaverLodges = suppliedLodges.length ? suppliedLodges : (rawLodge ? [rawLodge] : [])

  const lodgeInterior: Vec3XYZ | undefined = rawLodge
    ? (finiteVec3(rawLodge.lodgeInterior)
      ? rawLodge.lodgeInterior
      : {
        x: lerp(rawLodge.underwaterEntrance.x, rawLodge.lodgeCenter.x, 0.72),
        y: Math.min(rawLodge.underwaterEntrance.y - 0.1, waterY - 0.55),
        z: lerp(rawLodge.underwaterEntrance.z, rawLodge.lodgeCenter.z, 0.72),
      })
    : undefined

  const logs: SunkenLogAnchor[] = []
  if (supplied?.sunkenLogs) {
    for (let i = 0; i < supplied.sunkenLogs.length; i++) {
      const l = supplied.sunkenLogs[i]
      if (finiteVec3(l.start) && finiteVec3(l.end) && Number.isFinite(l.radius) && l.radius > 0.05) {
        logs.push(beside(l, l.start, frame, size))
      }
    }
  }

  const used: Vec2XZ[] = []
  if (swimCenter) used.push(swimCenter)

  // River otter play zone: wide open deep water around a sunken log or deep lake pocket
  // (6.8 m clearance radius keeps corkscrew figure-8 loops cleanly off steep underwater banks).
  let otterHome: OtterHome | undefined
  let otterLog = logs.find(l => !l.lake && loopsClear(l, land, waterY))
  if (otterLog) {
    const mx = (otterLog.start.x + otterLog.end.x) * 0.5
    const mz = (otterLog.start.z + otterLog.end.z) * 0.5
    otterHome = { x: mx, z: mz, radius: OTTER_RADIUS }
    used.push({ x: mx, z: mz })
  } else {
    const spot = findDeepPatch(
      land, frame, waterY, 2.0, 6.8,
      [[-8, -32], [10, -34], [-12, -40], [8, -44], [0, -48], [14, -30]],
      used, 10,
    ) ?? findDeepPatch(
      land, frame, waterY, 1.4, 4.2,
      [[-6, -24], [6, -24], [0, -30]],
      used, 6,
    )
    if (spot) {
      otterHome = { x: spot.x, z: spot.z, radius: OTTER_RADIUS }
      used.push(spot)
      // A line through the open water stands in for the log.
      const axis = frame.dirToWorld({ x: 1, z: 0.35 })
      const aLen = Math.hypot(axis.x, axis.z) || 1
      const ax = (axis.x / aLen) * 3.0, az = (axis.z / aLen) * 3.0
      const floorY = land(spot.x, spot.z)
      const ly = Number.isFinite(floorY) ? Math.max(floorY + 0.32, waterY - 2.2) : waterY - 1.8
      otterLog = {
        start: { x: spot.x - ax, y: ly, z: spot.z - az },
        end: { x: spot.x + ax, y: ly, z: spot.z + az },
        radius: 0.28,
      }
    }
  }

  // Pond turtle basking perch & sunlit shallow-water gliding zone (shore-first search so turtles
  // always bask on a real sunlit log/bank and glide in bright shallow water, never abyssal depths).
  let turtleBask: ResolvedFreshwaterHabitat['turtleBask']
  let turtleGlide: { x: number; z: number; radius: number } | undefined
  const baskLog = logs.find(l => !l.lake && finiteVec3(l.baskSpot))
  if (baskLog && baskLog.baskSpot) {
    const bs = baskLog.baskSpot
    const yaw = Number.isFinite(baskLog.baskYaw)
      ? (baskLog.baskYaw as number)
      : Math.atan2(-(baskLog.end.z - baskLog.start.z), baskLog.end.x - baskLog.start.x)
    const toCenterX = frame.lake.centre.x - bs.x, toCenterZ = frame.lake.centre.z - bs.z
    const toLen = Math.hypot(toCenterX, toCenterZ) || 1
    turtleBask = { x: bs.x, y: bs.y, z: bs.z, yaw, waterDirX: toCenterX / toLen, waterDirZ: toCenterZ / toLen }
    turtleGlide = { x: bs.x + (toCenterX / toLen) * 4.5, z: bs.z + (toCenterZ / toLen) * 4.5, radius: 3.4 }
    used.push({ x: turtleGlide.x, z: turtleGlide.z })
  } else {
    const shoreSeed = swimCenter ?? frame.toWorld({ x: 8, z: -22 })
    const perch = findShallowBankPerch(land, frame, waterY, frame.toWorld({ x: 10, z: -22 }))
      ?? findShallowBankPerch(land, frame, waterY, shoreSeed)
    if (perch) {
      turtleBask = perch
      turtleGlide = {
        x: perch.x + perch.waterDirX * 4.5,
        z: perch.z + perch.waterDirZ * 4.5,
        radius: 3.4,
      }
      used.push({ x: turtleGlide.x, z: turtleGlide.z })
    } else {
      const spot = findDeepPatch(
        land, frame, waterY, 0.9, 3.0,
        [[10, -20], [-12, -22], [14, -28], [-16, -30], [6, -26]],
        used, 8,
      )
      if (spot) {
        turtleGlide = { x: spot.x, z: spot.z, radius: 3.8 }
        used.push(spot)
      }
    }
  }

  // Common diving loon territory: wide open deep water (9.2 m clear radius keeps dives off banks).
  const loonSpot = findDeepPatch(
    land, frame, waterY, 2.2, 9.2,
    [[2, -52], [-12, -54], [14, -50], [0, -60], [-16, -46], [16, -42]],
    used, 11,
  ) ?? findDeepPatch(
    land, frame, waterY, 1.5, 5.5,
    [[2, -46], [-12, -48], [16, -44], [0, -56]],
    used, 9,
  ) ?? findDeepPatch(
    land, frame, waterY, 1.2, 3.6,
    [[0, -28], [6, -32], [-6, -32]],
    used, 5,
  )
  const loonHome = loonSpot ? { x: loonSpot.x, z: loonSpot.z, radius: frame.lake.radius < 60 ? 5.5 : 9.0 } : undefined

  // This optional outing never competes with lake residents for their homes.
  if (otterHome && shore) {
    const bank = findOtterBank(otterHome, waterY, land, shore, beaverLodges, turtleBask)
    if (bank) otterHome = { ...otterHome, bank }
  }

  return {
    waterY,
    beaverLodge: rawLodge,
    beaverLodges,
    lodgeInterior,
    sunkenLogs: logs,
    otterHome,
    otterLog,
    turtleBask,
    turtleGlide,
    loonHome,
  }
}

export interface AquaticPose {
  x: number
  y: number
  z: number
  yaw: number
  pitch: number
  roll: number
  /** 0 on surface/land, 1 fully underwater. */
  submerged: number
  /** 0..1 forward swimming speed ratio. */
  pace: number
  /** 0..1 calm basking or back-floating rest posture. */
  rest: number
  /** 0..1 barrel roll, back float, basking stretch or peering. */
  play: number
  /** Otter only. Seconds from the push off the bank, zero on ordinary circuits. */
  slideTime?: number
  /** False when calmly tucked out of sight inside the beaver lodge tunnel. */
  visible: boolean
}

export function newAquaticPose(): AquaticPose {
  return { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, submerged: 0, pace: 0, rest: 0, play: 0, visible: true }
}

/**
 * Evaluate the inhabited swimming beaver's lodge-aware pose:
 * - On its ordinary room-clock cycle, it patrols its lake/dam loop, periodically diving gently
 *   down near the lodge entrance or dam base before resurfacing cleanly.
 * - When `retreatDepth` rises (`0 -> 1` on crowding or laser hit), it calmly tucks its nose,
 *   dives smoothly toward `lodge.underwaterEntrance`, and swims straight into `lodgeInterior`
 *   (turning invisible once tucked inside). As `retreatDepth` eases back (`1 -> 0`), it emerges
 *   calmly from the underwater tunnel back to `lodge.surfaceExit` and resumes its patrol.
 */
export function evaluateBeaverLodgePose(
  lodge: BeaverLodgeAnchor,
  lodgeInterior: Vec3XYZ,
  patrolX: number,
  patrolZ: number,
  patrolYaw: number,
  patrolPace: number,
  land: Ground,
  surfaceY: number,
  t: number,
  retreatDepth: number,
  out: AquaticPose,
): AquaticPose {
  const r = clamp(retreatDepth, 0, 1)
  const ent = lodge.underwaterEntrance
  const exit = lodge.surfaceExit
  const safeX = Number.isFinite(patrolX) ? patrolX : exit.x
  const safeZ = Number.isFinite(patrolZ) ? patrolZ : exit.z
  const safeYaw = Number.isFinite(patrolYaw) ? patrolYaw : 0
  const safePace = clamp(patrolPace, 0, 1)
  const safeSurfaceY = Number.isFinite(surfaceY) ? surfaceY : exit.y

  if (r <= 1e-4) {
    out.x = safeX
    out.z = safeZ
    out.y = safeSurfaceY
    out.yaw = safeYaw
    out.pitch = 0
    out.roll = 0
    out.submerged = 0
    out.pace = safePace
    out.rest = 1 - safePace
    out.play = 0
    out.visible = true
    return out
  }

  // Smooth 2-stage underwater retreat into the lodge:
  //   r in [0, 0.55]: curve from patrol point smoothly down to `underwaterEntrance`
  //   r in [0.55, 1.0]: glide smoothly along tunnel from `underwaterEntrance` into `lodgeInterior`
  let x: number, y: number, z: number, tx: number, tz: number, pitch: number
  if (r < 0.55) {
    const u = smooth01(r / 0.55)
    // Arc gently through `surfaceExit` on the way down so the beaver never clips the bank/dam.
    const mx = lerp(safeX, exit.x, 0.5)
    const mz = lerp(safeZ, exit.z, 0.5)
    const q0x = lerp(safeX, mx, u), q0z = lerp(safeZ, mz, u)
    const q1x = lerp(mx, ent.x, u), q1z = lerp(mz, ent.z, u)
    x = lerp(q0x, q1x, u)
    z = lerp(q0z, q1z, u)
    const floor = land(x, z)
    const targetY = lerp(safeSurfaceY, ent.y, u * u)
    y = Number.isFinite(floor) ? Math.max(floor + 0.28, targetY) : targetY
    tx = ent.x - x
    tz = ent.z - z
    pitch = -0.32 * Math.sin(u * Math.PI)
  } else {
    const u = smooth01((r - 0.55) / 0.45)
    x = lerp(ent.x, lodgeInterior.x, u)
    y = lerp(ent.y, lodgeInterior.y, u)
    z = lerp(ent.z, lodgeInterior.z, u)
    tx = lodgeInterior.x - ent.x
    tz = lodgeInterior.z - ent.z
    pitch = -0.14 * (1 - u)
  }

  const hLen = Math.hypot(tx, tz)
  const travelYaw = hLen > 1e-3 ? Math.atan2(-tz, tx) : safeYaw
  // Blend yaw smoothly from patrol heading to tunnel heading.
  const yawBlend = smooth01(r / 0.22)
  const diff = Math.atan2(Math.sin(travelYaw - safeYaw), Math.cos(travelYaw - safeYaw))
  out.x = x
  out.y = y
  out.z = z
  out.yaw = safeYaw + diff * yawBlend
  out.pitch = pitch
  out.roll = 0
  out.submerged = smooth01(r / 0.35)
  out.pace = Math.max(safePace, 0.65)
  out.rest = 0
  out.play = 0
  out.visible = r < 0.96
  return out
}

export interface CuriousUnderwaterGuest {
  readonly x: number
  readonly y: number
  readonly z: number
  /** How far the otter has made up its mind to go along with them, 0 to 1. All the way when left out. */
  readonly share?: number
}

const angleNear = (axis: number, yaw: number) => yaw + TAU * Math.round((axis - yaw) / TAU)

/** On every third circuit, follow a single curved track out of the lake,
 * stop across the slope, then follow its tangent down into the water again.
 * Only the room clock drives this. A visitor can turn the head, never start a slide. */
function visitBank(bank: OtterBank, home: Vec2XZ, land: Ground, local: number, scale: number,
  swimAxis: number, pose: AquaticPose) {
  const approach = local < 20
  const sincePush = local - 25
  const distance = approach ? (20 - local) / 19 : sincePush / 18
  const u = clamp(distance, 0, 1)
  const p = (approach ? -1 : 1) * u * smooth01(u * 9)
  const across = Math.cos(bank.yaw), along = -Math.sin(bank.yaw)
  const dx = home.x - bank.x, dz = home.z - bank.z
  // The sideways stroke carries the animal through the turn. It brakes on
  // its forepaws before the pause, and comes down the other side head first.
  // The peak offset of this cubic is 96 cm, inside the surveyed metre.
  const arc = 2.5 * p * (1 - p * p)
  const tangent = 2.5 * (1 - 3 * p * p)
  const x = bank.x + p * p * dx + arc * across
  const z = bank.z + p * p * dz + arc * along
  const vx = 2 * p * dx + tangent * across
  const vz = 2 * p * dz + tangent * along
  const yaw = Math.atan2(-vz, vx)
  const blend = 1 - smooth01((u - .72) / .28)
  if (!blend) return
  pose.x = lerp(pose.x, x, blend)
  pose.z = lerp(pose.z, z, blend)
  // A shortest turn chosen afresh each frame reverses when the two paths
  // point opposite ways. Unwrap each tangent about its own fixed axis.
  // The figure eight never heads directly away from its cross-log axis,
  // and each half of the bank arc stays on one side of the contour.
  const shoreAxis = angleNear(swimAxis, bank.yaw + (approach ? -.5 : .5) * Math.PI)
  pose.yaw = lerp(angleNear(swimAxis, pose.yaw), angleNear(shoreAxis, yaw), blend)

  const bed = land(pose.x, pose.z)
  const lift = (.096 * scale + .002) / Math.cos(bank.roll)
  const afloat = smooth01((bank.y - bed - .18) / .54)
  const brace = (1 - afloat) * blend
  const reach = Math.abs(p)
  const forward = Math.cos(pose.yaw), side = -Math.sin(pose.yaw)
  const heading = pose.yaw - bank.yaw
  const slope = -Math.tan(bank.roll)
  const pitch = Math.atan(slope * -Math.sin(heading) * Math.cos(bank.roll))
  const roll = Math.atan(-slope * Math.cos(heading))
  // Support the whole length on the way up and over a convex lip.
  const front = land(pose.x + .36 * forward, pose.z + .36 * side)
  const tail = land(pose.x - .73 * forward, pose.z - .73 * side)
  const rise = Math.tan(pitch) / Math.cos(roll)
  const floor = Math.max(bed, front - .36 * rise, tail + .73 * rise - .045)
  const running = smooth01(reach * 10)
  const clearance = lift + running * .017 + afloat * .30
  // Ease out the extra tail clearance with the rest of the visit. The
  // swimming loop has its own bed clearance at either end of the curve.
  const supported = floor + clearance
  pose.y = lerp(pose.y, supported, pose.y < supported ? blend : brace)
  pose.pitch = lerp(pose.pitch, pitch, brace)
  pose.roll = lerp(pose.roll, roll, brace)
  pose.pace = lerp(pose.pace, .65 * running, blend)
  pose.play = lerp(pose.play, approach ? running : 0, blend)
  pose.slideTime = Math.max(0, sincePush)
  pose.submerged = 1 - brace
}

/**
 * Evaluate a river otter's deterministic aquatic dance:
 * - Sinuous underwater corkscrew figure-8 around sunken logs / deep water (`roll` barrel rolls)
 * - Playful surfacing and belly-up back-floating (`rest > 0`, `roll ~ PI`)
 * - Gentle curious underwater curve toward a patient diving player (`guest`)
 */
export function evaluateRiverOtterPose(
  home: OtterHome,
  log: SunkenLogAnchor | undefined,
  land: Ground,
  surface: Ground,
  t: number,
  phase: number,
  scale: number,
  guest: CuriousUnderwaterGuest | undefined,
  out: AquaticPose,
): AquaticPose {
  const safeT = Number.isFinite(t) ? t : 0
  const safePhase = Number.isFinite(phase) ? phase : 0
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  const cycleLen = 44
  const localT = (((safeT + safePhase) % cycleLen) + cycleLen) % cycleLen
  // Back-floating calm spell from 25 s to 37 s; sinuous underwater corkscrew swim otherwise.
  const round = Math.floor((safeT + safePhase) / cycleLen) % 3
  const bank = round === 1 ? home.bank : undefined
  const backFloat = bank ? 0 : smooth01((localT - 25) / 2.4) * (1 - smooth01((localT - 35.5) / 2.2))

  // Lemniscate / figure-8 loop aligned with the sunken log axis when present.
  let ax = 1, az = 0
  let cx = home.x, cz = home.z
  if (log) {
    cx = (log.start.x + log.end.x) * 0.5
    cz = (log.start.z + log.end.z) * 0.5
    const dx = log.end.x - log.start.x, dz = log.end.z - log.start.z
    const len = Math.hypot(dx, dz)
    if (len > 0.2) { ax = dx / len; az = dz / len }
  }
  const px = -az, pz = ax
  const aSpeed = 0.24 * (1 - 0.82 * backFloat)
  const theta = (safeT + safePhase * 1.37) * 0.24
  // Slow the angular progression visually during back-float by easing the sample angle.
  const reach = otterReach(home.radius), size = 0.85 + 0.15 * safeScale
  const rx = reach.along * size
  const rz = reach.across * 2 * size
  const u = Math.sin(theta) * rx
  const v = Math.sin(2 * theta) * 0.5 * rz
  const du = Math.cos(theta) * rx * 0.24
  const dv = Math.cos(2 * theta) * rz * 0.24

  let x = cx + ax * u + px * v
  let z = cz + az * u + pz * v
  let vx = ax * du + px * dv
  let vz = az * du + pz * dv

  const surfY = surface(x, z)
  const sY = Number.isFinite(surfY) ? surfY : 0
  const floorY = land(x, z)
  const fY = Number.isFinite(floorY) ? floorY : sY - 2.2

  // Undulating underwater swim depth: weaves over and under log elevation while staying clear of the bed.
  const swimDepth = 1.15 + 0.55 * Math.sin(theta * 2.0 + 0.8)
  const safeSwimY = Math.max(fY + 0.38, Math.min(sY - 0.42, sY - swimDepth))
  const floatY = sY - 0.06
  let y = lerp(safeSwimY, floatY, backFloat)
  const dy = -Math.cos(theta * 2.0 + 0.8) * 0.55 * 0.48 * (1 - backFloat)

  // Curious underwater visit: if a patient player is underwater nearby, curve smoothly past them!
  let curiousBlend = 0
  if (!bank && guest && Number.isFinite(guest.x + guest.y + guest.z) && backFloat < 0.25) {
    const gx = guest.x - x, gz = guest.z - z
    const gd = Math.hypot(gx, gz)
    if (gd > 2.2 && gd < 14) {
      // A visitor can draw the swimmer several metres off its loop. Give
      // it time to rejoin before the shore trip and peel away afterwards.
      const freedom = home.bank ? smooth01((round === 0 ? cycleLen - localT : localT) / 4) : 1
      curiousBlend = freedom * (guest.share ?? 1) * smooth01((14 - gd) / 5) * smooth01((gd - 2.2) / 1.8) * (1 - backFloat * 4)
      // Orbit calmly at 2.9 m beside the diving vehicle's canopy.
      const orbitA = safeT * 0.48 + safePhase
      const targetX = guest.x + Math.cos(orbitA) * 2.9
      const targetZ = guest.z + Math.sin(orbitA) * 2.9
      const targetFloor = land(targetX, targetZ)
      const targetY = clamp(guest.y + 0.4, (Number.isFinite(targetFloor) ? targetFloor : sY - 3) + 0.45, sY - 0.45)
      x = lerp(x, targetX, curiousBlend * 0.55)
      z = lerp(z, targetZ, curiousBlend * 0.55)
      y = lerp(y, targetY, curiousBlend * 0.55)
      vx = lerp(vx, -Math.sin(orbitA) * 1.4, curiousBlend * 0.6)
      vz = lerp(vz, Math.cos(orbitA) * 1.4, curiousBlend * 0.6)
    }
  }

  const hSpeed = Math.hypot(vx, vz)
  const yaw = hSpeed > 1e-3 ? Math.atan2(-vz, vx) : 0
  const swimPitch = clamp(Math.atan2(dy, Math.max(0.4, hSpeed)), -0.45, 0.45)

  // Sinuous corkscrew barrel roll during mid-dive stretches (two playful rolls per 44 s cycle).
  const rollWindowA = smooth01((localT - 5.5) / 0.8) * (1 - smooth01((localT - 10.5) / 0.8))
  const rollWindowB = smooth01((localT - 16.0) / 0.8) * (1 - smooth01((localT - 21.0) / 0.8))
  const corkscrew = bank ? 0 : Math.max(rollWindowA, rollWindowB) * (1 - backFloat)
  const rollAngle = Math.sin(theta * 2) * .35 * (1 - corkscrew)
    + (corkscrew ? TAU * smooth01((localT < 13 ? localT - 5.5 : localT - 16.0) / 5.0) : 0)

  out.x = x
  out.y = y
  out.z = z
  out.yaw = yaw
  out.pitch = lerp(swimPitch, -0.18, backFloat)
  out.roll = lerp(rollAngle, Math.PI, backFloat)
  out.submerged = 1 - backFloat
  out.pace = clamp(aSpeed / 0.24 * (0.75 + 0.25 * (1 - backFloat)), 0.12, 1)
  out.rest = backFloat
  out.play = Math.max(corkscrew, backFloat * 0.85, curiousBlend)
  out.slideTime = 0
  out.visible = true
  if (bank) visitBank(bank, home, land, localT, safeScale, Math.atan2(ax, az), out)
  return out
}

/**
 * Evaluate a freshwater pond turtle's calm cycle:
 * - Basking quietly on a half-sunken log or warm shore stone (stretched neck, slight sun turn)
 * - Unhurried slide into the water and quiet underwater cobble-bed gliding with four-flipper strokes
 */
export function evaluatePondTurtlePose(
  bask: ResolvedFreshwaterHabitat['turtleBask'],
  glide: { x: number; z: number; radius: number },
  land: Ground,
  surface: Ground,
  t: number,
  phase: number,
  disturbed: number,
  out: AquaticPose,
): AquaticPose {
  const safeT = Number.isFinite(t) ? t : 0
  const safePhase = Number.isFinite(phase) ? phase : 0
  const cycleLen = 52
  const localT = (((safeT + safePhase) % cycleLen) + cycleLen) % cycleLen
  // Symmetric calm plateau: bask 2..22 s when a sunlit perch exists, glide underwater 25..49 s.
  const plateau = bask
    ? smooth01((localT - 0.5) / 2.8) * (1 - smooth01((localT - 22.0) / 3.2))
    : 0
  const baskWeight = clamp(plateau * (1 - clamp(disturbed, 0, 1)), 0, 1)

  // Quiet underwater figure-oval just above the cobble lake bed.
  const omega = 0.13
  const ang = (safeT + safePhase * 0.7) * omega
  const rx = glide.radius * 0.78
  const rz = glide.radius * 0.56
  const gx = glide.x + Math.cos(ang) * rx
  const gz = glide.z + Math.sin(ang) * rz
  const gvx = -Math.sin(ang) * rx * omega
  const gvz = Math.cos(ang) * rz * omega
  const gFloor = land(gx, gz)
  const gSurf = surface(gx, gz)
  const sY = Number.isFinite(gSurf) ? gSurf : 0
  const fY = Number.isFinite(gFloor) ? gFloor : sY - 1.5
  // Keep pond turtles gliding in sunlit upper/shallow water (0.35..2.4 m below surface) while
  // staying cleanly above the lake bed, rather than sinking into deep glacial trenches.
  const sunlitFloor = Math.max(fY + 0.42, sY - 2.3)
  const gy = Math.min(sY - 0.32, sunlitFloor + 0.16 * Math.sin(ang * 2.0))
  const gYaw = Math.atan2(-gvz, gvx)

  if (!bask || baskWeight <= 1e-4) {
    out.x = gx
    out.y = gy
    out.z = gz
    out.yaw = gYaw
    out.pitch = 0.08 * Math.cos(ang * 2.0)
    out.roll = -0.10 * Math.sin(ang)
    out.submerged = 1
    out.pace = 0.65
    out.rest = 0
    out.play = 0
    out.visible = true
    return out
  }

  // Turn towards the water at the end of the warm spell. The nose leads
  // down the near side of the log before the feet begin their first stroke.
  const depart = smooth01((localT - 18) / 4)
  const wet = 1 - baskWeight
  const sliding = 4 * wet * baskWeight
  const turn = Math.atan2(-bask.waterDirZ, bask.waterDirX) - bask.yaw
  const aim = bask.yaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * depart
  const slip = depart * smooth01(wet / .37)
  const glideWeight = lerp(wet, smooth01((wet - .18) / .82), depart)
  out.x = lerp(bask.x + bask.waterDirX * .42 * slip, gx, glideWeight)
  out.z = lerp(bask.z + bask.waterDirZ * .42 * slip, gz, glideWeight)
  const y = lerp(bask.y, gy, glideWeight) + .02 * sliding * (1 - slip)
  const bed = land(out.x, out.z)
  out.y = Number.isFinite(bed) ? Math.max(y, bed + .06 * sliding) : y
  out.yaw = aim + Math.atan2(Math.sin(gYaw - aim), Math.cos(gYaw - aim)) * glideWeight
  out.pitch = .08 * Math.cos(ang * 2) * glideWeight - .31 * sliding * depart
  out.roll = -.10 * Math.sin(ang) * glideWeight
  out.submerged = 1 - baskWeight
  out.pace = 0.65 * (1 - baskWeight)
  out.rest = baskWeight
  // The same foot reaches for the sun on every client. Finish the stretch
  // before turning to leave, and let the foot come down if the log empties.
  out.play = baskWeight * smooth01((localT - 5) / 4) * (1 - smooth01((localT - 13) / 4.5))
  out.visible = true
  return out
}

/**
 * Evaluate a Common Diving Loon's calm Alpine lake cycle:
 * - Graceful open-water surface glide with periodic underwater peering (`play`)
 * - Smooth head-first tuck into a deep underwater foraging glide across the lake floor
 * - Calm protective dive (`diveOverride > 0`) when closely crowded or shot near
 */
export function evaluateDivingLoonPose(
  home: { x: number; z: number; radius: number },
  land: Ground,
  surface: Ground,
  t: number,
  phase: number,
  diveOverride: number,
  out: AquaticPose,
): AquaticPose {
  const safeT = Number.isFinite(t) ? t : 0
  const safePhase = Number.isFinite(phase) ? phase : 0
  const cycleLen = 38
  const localT = (((safeT + safePhase) % cycleLen) + cycleLen) % cycleLen
  // Surface 0..19 s (peering underwater 15.5..18.5 s), smooth dive 19..35 s, surface 35..38 s.
  const naturalDive = smooth01((localT - 18.8) / 2.0) * (1 - smooth01((localT - 34.5) / 2.2))
  const dive = Math.max(naturalDive, clamp(diveOverride, 0, 1))
  const peering = dive < 0.05
    ? smooth01((localT - 15.2) / 0.8) * (1 - smooth01((localT - 18.2) / 0.6))
    : 0

  // Wide serene oval across open water; moves slightly brisker while gliding underwater.
  const omega = 0.095
  const ang = (safeT + safePhase * 1.1) * omega
  const rx = home.radius * 0.88
  const rz = home.radius * 0.62
  const x = home.x + Math.cos(ang) * rx
  const z = home.z + Math.sin(ang) * rz
  const vx = -Math.sin(ang) * rx * omega
  const vz = Math.cos(ang) * rz * omega

  const surfY = surface(x, z)
  const sY = Number.isFinite(surfY) ? surfY : 0
  const floorY = land(x, z)
  const fY = Number.isFinite(floorY) ? floorY : sY - 3.0

  // Dive down cleanly ~1.8 m below surface while keeping 0.55 m clearance above the lake bed.
  const deepY = Math.max(fY + 0.55, sY - 2.1)
  const surfFloatY = sY - 0.07
  const y = lerp(surfFloatY, deepY, dive)

  // Pitch nose down smoothly while entering the dive, level underwater, nose up while surfacing.
  const entering = smooth01((localT - 18.5) / 1.2) * (1 - smooth01((localT - 20.6) / 1.0))
  const surfacing = smooth01((localT - 34.0) / 1.0) * (1 - smooth01((localT - 36.4) / 1.0))
  const overrideDip = clamp(diveOverride, 0, 1) * (1 - clamp(diveOverride, 0, 1)) * 4
  const pitch = -0.52 * Math.max(entering, overrideDip * 0.7) + 0.42 * surfacing

  out.x = x
  out.y = y
  out.z = z
  out.yaw = Math.atan2(-vz, vx)
  out.pitch = pitch
  out.roll = -0.08 * Math.sin(ang) * (1 + dive)
  out.submerged = dive
  out.pace = lerp(0.45, 0.95, dive)
  out.rest = (1 - dive) * 0.35
  out.play = peering
  out.visible = true
  return out
}
