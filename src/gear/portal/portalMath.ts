/**
 * Pure placement and crossing math for the Portal Gun (#37, #1075).
 *
 * Strictly player-triggered: a vehicle is carried only when its centre actually passes front to
 * back through a linked portal. Nothing here moves a vehicle that is standing still.
 */

export type Vec3Tuple = [number, number, number]

export interface PortalPose {
  readonly p: Vec3Tuple
  readonly n: Vec3Tuple
  readonly up: Vec3Tuple
}

export interface QuatLike {
  x: number
  y: number
  z: number
  w: number
}

export interface Vec3Like {
  x: number
  y: number
  z: number
}

/** Aperture trigger and visual radius in metres (wide enough for Buggy, Omega, Cyber, Hovercraft, Jet). */
export const PORTAL_RADIUS = 3.2
/** Centre elevation above horizontal ground so the lower rim sits cleanly on the ground. */
export const PORTAL_GROUND_LIFT = 2.6
/** Minimum surface-normal Y component treated as near-horizontal ground (portal stands upright). */
export const PORTAL_GROUND_NORMAL_Y = 0.7
/** Radial horizontal clearance check around wall-mounted portals in metres. */
export const PORTAL_WALL_CLEARANCE = 4.2
/** Upward clearance above a wall portal centre (fits cleanly inside 5.5 to 6 m cavern walls). */
export const PORTAL_WALL_CEIL_CLEARANCE = 2.4
/** Downward clearance below a wall portal centre so drivable walls right above a floor succeed. */
export const PORTAL_WALL_FLOOR_CLEARANCE = 1.4
/** Minimum separation between Portal A and Portal B centres in metres. */
export const PORTAL_MIN_SEPARATION = 6.5

function finite(n: number): boolean {
  return Number.isFinite(n)
}

export function isFiniteVec3(v: readonly number[]): v is Vec3Tuple {
  return Array.isArray(v) && v.length === 3 && finite(v[0]) && finite(v[1]) && finite(v[2])
}

export function normalizeTuple(v: readonly [number, number, number], fallback: Vec3Tuple = [0, 0, 1]): Vec3Tuple {
  const len = Math.hypot(v[0], v[1], v[2])
  if (!(len > 1e-5) || !Number.isFinite(len)) return [fallback[0], fallback[1], fallback[2]]
  return [v[0] / len, v[1] / len, v[2] / len]
}

export function crossTuple(a: readonly [number, number, number], b: readonly [number, number, number]): Vec3Tuple {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

export function dotTuple(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/** Orthonormalize (n, up) into a right-handed portal frame: right = cross(up, n). */
export function orthonormalPortalFrame(
  rawN: readonly [number, number, number],
  rawUp: readonly [number, number, number],
): { right: Vec3Tuple; up: Vec3Tuple; n: Vec3Tuple } {
  const n = normalizeTuple(rawN, [0, 0, 1])
  const d = dotTuple(rawUp, n)
  let upProj: Vec3Tuple = [rawUp[0] - n[0] * d, rawUp[1] - n[1] * d, rawUp[2] - n[2] * d]
  if (Math.hypot(upProj[0], upProj[1], upProj[2]) < 1e-4) {
    const ref: Vec3Tuple = Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [0, 0, -1]
    const dr = dotTuple(ref, n)
    upProj = [ref[0] - n[0] * dr, ref[1] - n[1] * dr, ref[2] - n[2] * dr]
  }
  const up = normalizeTuple(upProj, [0, 1, 0])
  const right = normalizeTuple(crossTuple(up, n), [1, 0, 0])
  return { right, up, n }
}

/**
 * Compute portal placement pose on terrain or a cliff/wall.
 * - On near-horizontal ground (surfaceNormal.y > 0.7): stand upright facing back toward the
 *   player's horizontal aim with the base seated cleanly on the ground so wheeled vehicles drive
 *   straight through without hopping.
 * - On steep walls/cliffs (surfaceNormal.y <= 0.7): align directly to the surface normal.
 */
export function computePortalPlacement(
  hitPoint: Vec3Like,
  surfaceNormal: Vec3Like,
  aimForward: Vec3Like,
  groundAt: (x: number, z: number) => number,
): PortalPose {
  const sn = normalizeTuple([surfaceNormal.x, surfaceNormal.y, surfaceNormal.z], [0, 1, 0])
  if (sn[1] > PORTAL_GROUND_NORMAL_Y) {
    // Upright ground-standing portal facing back toward the player horizontally.
    const hx = -aimForward.x
    const hz = -aimForward.z
    const hLen = Math.hypot(hx, hz)
    const n: Vec3Tuple = hLen > 1e-4 ? [hx / hLen, 0, hz / hLen] : [0, 0, 1]
    const gy = groundAt(hitPoint.x, hitPoint.z)
    const baseY = Number.isFinite(gy) ? Math.max(hitPoint.y, gy) : hitPoint.y
    return {
      p: [hitPoint.x, baseY + PORTAL_GROUND_LIFT, hitPoint.z],
      n,
      up: [0, 1, 0],
    }
  }
  // Steep cliff or wall: align with surface normal and keep a small standoff to avoid z-fighting.
  const frame = orthonormalPortalFrame(sn, [0, 1, 0])
  const px = hitPoint.x + frame.n[0] * 0.28
  const py = hitPoint.y + frame.n[1] * 0.28
  const pz = hitPoint.z + frame.n[2] * 0.28
  const gy = groundAt(px, pz)
  const minWallY = Number.isFinite(gy) ? gy + PORTAL_GROUND_LIFT * 0.65 : py
  return {
    p: [px, Math.max(py, minWallY), pz],
    n: frame.n,
    up: frame.up,
  }
}

/** Convert a 3x3 column-major orthonormal rotation matrix to a unit quaternion. */
function mat3ToQuat(
  m00: number, m10: number, m20: number,
  m01: number, m11: number, m21: number,
  m02: number, m12: number, m22: number,
): QuatLike {
  const trace = m00 + m11 + m22
  let x: number, y: number, z: number, w: number
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2
    w = 0.25 * s
    x = (m21 - m12) / s
    y = (m02 - m20) / s
    z = (m10 - m01) / s
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2
    w = (m21 - m12) / s
    x = 0.25 * s
    y = (m01 + m10) / s
    z = (m02 + m20) / s
  } else if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2
    w = (m02 - m20) / s
    x = (m01 + m10) / s
    y = 0.25 * s
    z = (m12 + m21) / s
  } else {
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2
    w = (m10 - m01) / s
    x = (m02 + m20) / s
    y = (m12 + m21) / s
    z = 0.25 * s
  }
  const len = Math.hypot(x, y, z, w) || 1
  return { x: x / len, y: y / len, z: z / len, w: w / len }
}

function mulQuat(a: QuatLike, b: QuatLike): QuatLike {
  const x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y
  const y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x
  const z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w
  const w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
  const len = Math.hypot(x, y, z, w) || 1
  return { x: x / len, y: y / len, z: z / len, w: w / len }
}

/**
 * A rigid move as 16 numbers, column major, as `Matrix4.fromArray` takes them: a rotation and a
 * translation, no scale. One of these is the whole of a crossing (#1075). The vehicle's position,
 * rotation, velocity and spin, the camera and its histories all go through the same one, so nothing
 * moves relative to anything else. The world arch (#993) uses it too.
 */
export type PortalTurn = readonly number[]

/** The rotation of `entry -> exit` as m[row][column]: -n_in becomes +n_out and up_in becomes up_out. */
function turnRotation(entry: PortalPose, exit: PortalPose): number[] {
  const inF = orthonormalPortalFrame(entry.n, entry.up)
  const outF = orthonormalPortalFrame(exit.n, exit.up)
  const rIn = normalizeTuple(crossTuple([-inF.n[0], -inF.n[1], -inF.n[2]], inF.up), [1, 0, 0])
  const rOut = normalizeTuple(crossTuple(outF.n, outF.up), [1, 0, 0])
  const uIn = inF.up, uOut = outF.up, zIn = inF.n
  const zOut: Vec3Tuple = [-outF.n[0], -outF.n[1], -outF.n[2]]
  const m: number[] = []
  // R = M_out * M_in^T, a proper rotation.
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) m.push(rOut[row] * rIn[col] + uOut[row] * uIn[col] + zOut[row] * zIn[col])
  return m
}

/**
 * The move that takes everything in front of `entry` to where it belongs behind `exit`, exactly: a
 * point a metre short of the entry's plane lands a metre behind the exit's, so it comes out of the
 * exit as far through as it had gone in. No clearance, no floor on speed and no clamp are in here.
 * A caller that must correct something (ground under the exit) adds it with `shiftTurn`, so that
 * the correction also reaches everything else it carries.
 */
export function portalTurn(entry: PortalPose, exit: PortalPose): number[] {
  const m = turnRotation(entry, exit)
  const a = entry.p, b = exit.p
  return [
    m[0], m[3], m[6], 0,
    m[1], m[4], m[7], 0,
    m[2], m[5], m[8], 0,
    b[0] - (m[0] * a[0] + m[1] * a[1] + m[2] * a[2]),
    b[1] - (m[3] * a[0] + m[4] * a[1] + m[5] * a[2]),
    b[2] - (m[6] * a[0] + m[7] * a[1] + m[8] * a[2]),
    1,
  ]
}

/** `turn` followed by a plain move of (x, y, z) metres. */
export function shiftTurn(turn: PortalTurn, x: number, y: number, z: number): number[] {
  const out = turn.slice()
  out[12] += x; out[13] += y; out[14] += z
  return out
}

/** Where a point goes. */
export function turnPoint(turn: PortalTurn, v: Vec3Like): Vec3Like {
  return {
    x: turn[0] * v.x + turn[4] * v.y + turn[8] * v.z + turn[12],
    y: turn[1] * v.x + turn[5] * v.y + turn[9] * v.z + turn[13],
    z: turn[2] * v.x + turn[6] * v.y + turn[10] * v.z + turn[14],
  }
}

/** Where a direction, a velocity or a spin goes: turned, not moved. */
export function turnDirection(turn: PortalTurn, v: Vec3Like): Vec3Like {
  return {
    x: turn[0] * v.x + turn[4] * v.y + turn[8] * v.z,
    y: turn[1] * v.x + turn[5] * v.y + turn[9] * v.z,
    z: turn[2] * v.x + turn[6] * v.y + turn[10] * v.z,
  }
}

/** Where a rotation goes. */
export function turnRotationOf(turn: PortalTurn, q: QuatLike): QuatLike {
  return mulQuat(mat3ToQuat(turn[0], turn[1], turn[2], turn[4], turn[5], turn[6], turn[8], turn[9], turn[10]), q)
}

/**
 * Seconds until a point moving at `velocity` passes through `opening` from its front, on its
 * present path, or null when it is behind the opening, heading away, or will pass outside `radius`.
 * `lead` moves the plane that many metres out in front of the opening, as in portalCrossedAt: a
 * hull with rock close behind the opening is taken that much sooner.
 * The camera eases toward the ride view by this (ChaseCamera.approach).
 */
export function predictCrossing(opening: PortalPose, position: Vec3Like, velocity: Vec3Like, radius = PORTAL_RADIUS, lead = 0): number | null {
  const n = opening.n
  const dx = position.x - opening.p[0], dy = position.y - opening.p[1], dz = position.z - opening.p[2]
  const depth = dx * n[0] + dy * n[1] + dz * n[2] - lead
  const closing = -(velocity.x * n[0] + velocity.y * n[1] + velocity.z * n[2])
  if (!(depth >= 0) || !(closing > 1e-3)) return null
  const t = depth / closing
  const hx = dx + velocity.x * t, hy = dy + velocity.y * t, hz = dz + velocity.z * t
  // Across the opening, whichever plane it is read at.
  const along = hx * n[0] + hy * n[1] + hz * n[2]
  const rx = hx - along * n[0], ry = hy - along * n[1], rz = hz - along * n[2]
  return rx * rx + ry * ry + rz * rz <= radius * radius ? t : null
}

/**
 * Did a point pass through `opening` from front to back between `prev` and `curr`? Returns how far
 * through the step it did so, 0 to 1, or null. `lead` moves the plane it is judged against that
 * many metres out in front of the opening, for a hull that would otherwise meet the rock the
 * opening stands on before its centre reached it. Only an actual change of side counts, so a
 * parked vehicle is never carried, however close it stands, and one that backs out goes back.
 */
export function portalCrossedAt(opening: PortalPose, prev: Vec3Like, curr: Vec3Like, radius = PORTAL_RADIUS, lead = 0): number | null {
  const n = opening.n
  const px = prev.x - opening.p[0], py = prev.y - opening.p[1], pz = prev.z - opening.p[2]
  const cx = curr.x - opening.p[0], cy = curr.y - opening.p[1], cz = curr.z - opening.p[2]
  const dPrev = px * n[0] + py * n[1] + pz * n[2] - lead
  const dCurr = cx * n[0] + cy * n[1] + cz * n[2] - lead
  if (!(dPrev > 0) || !(dCurr <= 0)) return null
  const t = dPrev / (dPrev - dCurr)
  const hx = px + (cx - px) * t, hy = py + (cy - py) * t, hz = pz + (cz - pz) * t
  const along = hx * n[0] + hy * n[1] + hz * n[2]
  const rx = hx - along * n[0], ry = hy - along * n[1], rz = hz - along * n[2]
  return rx * rx + ry * ry + rz * rz <= radius * radius ? t : null
}
