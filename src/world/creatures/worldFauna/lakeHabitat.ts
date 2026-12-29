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

/** Resolved habitat used internally by worldFauna after filling deterministic defaults if needed. */
export interface ResolvedFreshwaterHabitat {
  readonly waterY: number
  readonly beaverLodge?: BeaverLodgeAnchor
  readonly beaverLodges: readonly BeaverLodgeAnchor[]
  readonly lodgeInterior?: Vec3XYZ
  readonly sunkenLogs: readonly SunkenLogAnchor[]
  readonly otterHome?: { x: number; z: number; radius: number }
  /** The log the otters loop round: one of `sunkenLogs`, or a line through open water where none will do. */
  readonly otterLog?: SunkenLogAnchor
  readonly turtleBask?: { x: number; y: number; z: number; yaw: number; waterDirX: number; waterDirZ: number }
  readonly turtleGlide?: { x: number; z: number; radius: number }
  readonly loonHome?: { x: number; z: number; radius: number }
}

const TAU = Math.PI * 2
const angle = (radians: number) => Math.atan2(Math.sin(radians), Math.cos(radians))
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
  let otterHome: { x: number; z: number; radius: number } | undefined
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
  /** 0..1 playful barrel-roll / back-float / peering highlight. */
  play: number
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
  crossing?: Vec2XZ & { yaw: number; leaving: boolean },
): AquaticPose {
  const r = clamp(retreatDepth, 0, 1)
  const ent = lodge.underwaterEntrance
  const exit = lodge.surfaceExit
  const safeX = Number.isFinite(patrolX) ? patrolX : exit.x
  const safeZ = Number.isFinite(patrolZ) ? patrolZ : exit.z
  const safeYaw = Number.isFinite(patrolYaw) ? patrolYaw : 0
  const safePace = clamp(patrolPace, 0, 1)
  const safeSurfaceY = Number.isFinite(surfaceY) ? surfaceY : exit.y

  if (!r) {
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
  const clearance = .28
  let x: number, y: number, z: number, pitch: number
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
    y = Number.isFinite(floor) ? Math.max(floor + clearance, targetY) : targetY
    pitch = -0.32 * Math.sin(u * Math.PI)
  } else {
    const u = smooth01((r - 0.55) / 0.45)
    x = lerp(ent.x, lodgeInterior.x, u)
    z = lerp(ent.z, lodgeInterior.z, u)
    // Start at the same height above the bed as the last open-water stroke.
    // The tunnel itself can run under the bank.
    const floor = land(ent.x, ent.z)
    const mouthY = Number.isFinite(floor) ? Math.max(floor + clearance, ent.y) : ent.y
    y = lerp(mouthY, lodgeInterior.y, u)
    pitch = -.14 * Math.sin(u * Math.PI)
  }

  // Choose the two turns from the start of the crossing. A heading taken
  // from the last millimetre to the mouth collapses to zero on arrival.
  const reverse = crossing?.leaving ? Math.PI : 0
  const tunnel = Math.atan2(ent.z - lodgeInterior.z, lodgeInterior.x - ent.x) + reverse
  const dx = ent.x - (crossing?.x ?? safeX), dz = ent.z - (crossing?.z ?? safeZ)
  const approach = Math.hypot(dx, dz) > 1e-3 ? Math.atan2(-dz, dx) + reverse : tunnel
  const start = crossing?.yaw ?? safeYaw
  const surface = approach + angle(start - approach) + angle(safeYaw - start)
  out.x = x
  out.y = y
  out.z = z
  out.yaw = lerp(surface, approach, smooth01(r / .32)) + angle(tunnel - approach) * smooth01((r - .25) / .30)
  out.pitch = crossing?.leaving ? -pitch : pitch
  out.roll = 0
  out.submerged = smooth01(r / 0.35)
  out.pace = lerp(safePace, Math.max(safePace, .65), out.submerged)
  out.rest = (1 - safePace) * (1 - out.submerged)
  out.play = 0
  out.visible = r < 0.96
  return out
}

/** The young otter rolls onto its back first, then dives while the adult still floats. */
export const OTTERS = [{ scale: 1, phase: 0 }, { scale: .84, phase: 10 }] as const

/** The log and its two ends give every client the same axis for a shorter
 * swimming loop when a parked vehicle occupies part of the water. */
export function otterLoop(home: { x:number; z:number; radius:number }, log: SunkenLogAnchor | undefined, scale:number) {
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
  const reach = otterReach(home.radius), size = 0.85 + 0.15 * scale
  const rx = reach.along * size
  const rz = reach.across * 2 * size
  return { cx,cz,ax,az,rx,rz,fraction:1 }
}

export interface CuriousUnderwaterGuest {
  readonly x: number
  readonly y: number
  readonly z: number
  /** How far the otter has made up its mind to go along with them, 0 to 1. All the way when left out. */
  readonly share?: number
}

/**
 * Evaluate a river otter's deterministic aquatic dance:
 * - Sinuous underwater corkscrew figure-8 around sunken logs / deep water (`roll` barrel rolls)
 * - Playful surfacing and belly-up back-floating (`rest > 0`, `roll ~ PI`)
 * - Gentle curious underwater curve toward a patient diving player (`guest`)
 */
export function evaluateRiverOtterPose(
  home: { x: number; z: number; radius: number },
  log: SunkenLogAnchor | undefined,
  land: Ground,
  surface: Ground,
  t: number,
  phase: number,
  scale: number,
  guest: CuriousUnderwaterGuest | undefined,
  out: AquaticPose,
  loop?: ReturnType<typeof otterLoop>,
): AquaticPose {
  const safeT = Number.isFinite(t) ? t : 0
  const safePhase = Number.isFinite(phase) ? phase : 0
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1
  const cycleLen = 44
  const localT = (((safeT + safePhase) % cycleLen) + cycleLen) % cycleLen
  // Float after the second barrel roll. For part of this spell both are belly up.
  const backFloat = smooth01((localT - 22) / 2.4) * (1 - smooth01((localT - 41.6) / 2.2))

  const {cx,cz,ax,az,rx,rz,fraction} = loop ?? otterLoop(home,log,safeScale)
  const px = -az, pz = ax
  // One lap per round. Ease both through the same stretch of quiet water
  // so the first to roll over never gets overtaken. Integrate the speed
  // on the room clock so a new visitor sees the same pair immediately.
  const rate = TAU / cycleLen
  const lap = (safeT % cycleLen - 6) * rate // slowest at 28 s, halfway through the shared float
  const swing = .24 - rate
  const speed = rate + swing * Math.cos(lap)
  // Rest on a bend. Leave two seconds of full swimming between the two bodies.
  const theta = lap + swing / rate * Math.sin(lap) + TAU / 6 - safePhase * .2 * .24
  const u = Math.sin(theta) * rx * fraction
  const v = Math.sin(2 * theta) * 0.5 * rz * fraction
  // A newly parked vehicle can shorten the track in one frame. Keep the
  // same swimming pitch and heading while the animal steers into it.
  const du = Math.cos(theta) * rx * speed
  const dv = Math.cos(2 * theta) * rz * speed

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
  const dy = -Math.cos(theta * 2.0 + 0.8) * 1.1 * speed * (1 - backFloat)

  // Curious underwater visit: if a patient player is underwater nearby, curve smoothly past them!
  let curiousBlend = 0
  if (guest && Number.isFinite(guest.x + guest.y + guest.z) && backFloat < 0.25) {
    const gx = guest.x - x, gz = guest.z - z
    const gd = Math.hypot(gx, gz)
    if (gd > 2.2 && gd < 14) {
      curiousBlend = (guest.share ?? 1) * smooth01((14 - gd) / 5) * smooth01((gd - 2.2) / 1.8) * (1 - backFloat * 4)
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

  // The log lies above the bed and can slope uphill. Sample its actual
  // segment, even when a parked car has moved the crossing along the trunk.
  if (log && backFloat < 1) {
    const { start, end, radius } = log
    const dx = end.x - start.x, dz = end.z - start.z
    const length2 = dx * dx + dz * dz
    const along = length2 ? clamp(((x - start.x) * dx + (z - start.z) * dz) / length2, 0, 1) : 0
    const gap = Math.hypot(x - (start.x + dx * along), z - (start.z + dz * along)) - radius
    const over = Math.min(sY - .22, lerp(start.y, end.y, along) + radius + .44)
    // Start lifting a body length before the nose reaches the wood.
    y += Math.max(0, over - y) * smooth01((1.65 - gap) / 1.3)
  }

  const hSpeed = Math.hypot(vx, vz)
  const yaw = hSpeed > 1e-3 ? Math.atan2(-vz, vx) : 0
  const swimPitch = clamp(Math.atan2(dy, Math.max(0.4, hSpeed)), -0.45, 0.45)

  // Sinuous corkscrew barrel roll during mid-dive stretches (two playful rolls per 44 s cycle).
  const rollWindowA = smooth01((localT - 5.5) / 0.8) * (1 - smooth01((localT - 10.5) / 0.8))
  const rollWindowB = smooth01((localT - 16.0) / 0.8) * (1 - smooth01((localT - 21.0) / 0.8))
  const corkscrew = Math.max(rollWindowA, rollWindowB) * (1 - backFloat)
  // The lean of its round fades as a barrel roll begins and comes back as it ends. A whole turn more or less is the same.
  const rollAngle = Math.sin(theta * 2) * 0.35 * (1 - backFloat) * (1 - corkscrew)
    + (corkscrew ? TAU * smooth01((localT < 13 ? localT - 5.5 : localT - 16.0) / 5.0) : 0)

  out.x = x
  out.y = y
  out.z = z
  out.yaw = yaw
  out.pitch = lerp(swimPitch, -0.18, backFloat)
  out.roll = lerp(rollAngle, Math.PI, backFloat)
  out.submerged = 1 - backFloat
  out.pace = clamp((1 - .82 * backFloat) * (1 - .25 * backFloat), .12, 1)
  out.rest = backFloat
  out.play = Math.max(corkscrew, backFloat * 0.85, curiousBlend)
  out.visible = true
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
  const climb = .5, leave = 22, slide = 3.2
  const plateau = bask
    ? smooth01((localT - climb) / 2.8) * (1 - smooth01((localT - leave) / slide))
    : 0
  const baskWeight = clamp(plateau * (1 - clamp(disturbed, 0, 1)), 0, 1)

  // Quiet underwater figure-oval just above the cobble lake bed.
  const omega = 0.13
  const offset = safePhase * .7
  const ang = (safeT + offset) * omega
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
  const gPitch = .08 * Math.cos(2 * ang)
  const gRoll = -.10 * Math.sin(ang)

  if (!bask || !baskWeight) {
    out.x = gx
    out.y = gy
    out.z = gz
    out.yaw = gYaw
    out.pitch = gPitch
    out.roll = gRoll
    out.submerged = 1
    out.pace = 0.65
    out.rest = 0
    out.play = 0
    out.visible = true
    return out
  }

  // Smooth transition between basking perch and underwater glide without clipping through the bank.
  const x = lerp(gx, bask.x, baskWeight)
  const z = lerp(gz, bask.z, baskWeight)
  const y = lerp(gy, bask.y, baskWeight)
  // Choose the turn once per visit. The oval's tangent can pass opposite
  // the log during a climb, making the shorter turn flip sides mid-stroke.
  // Neither half of the visit covers half the oval, so the tangent stays
  // on the same arc relative to the midpoint, even on a partial climb.
  const start = Math.floor((safeT + safePhase) / cycleLen) * cycleLen - safePhase
  const mid = (start + (climb + leave + slide) / 2 + offset) * omega
  const heading = Math.atan2(-rz * Math.cos(mid), -rx * Math.sin(mid))
  const yawDiff = Math.atan2(Math.sin(bask.yaw - heading), Math.cos(bask.yaw - heading))
    + Math.atan2(Math.sin(heading - gYaw), Math.cos(heading - gYaw))
  out.x = x
  out.y = y
  out.z = z
  out.yaw = gYaw + yawDiff * baskWeight
  // Gentle downward pitch while sliding smoothly into the water.
  const sliding = 4 * baskWeight * (1 - baskWeight)
  out.pitch = lerp(gPitch, .04, baskWeight) - .28 * sliding
  out.roll = gRoll * (1 - baskWeight)
  out.submerged = 1 - baskWeight
  out.pace = 0.65 * (1 - baskWeight)
  out.rest = baskWeight
  out.play = 0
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
