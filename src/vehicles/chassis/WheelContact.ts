/**
 * Shared wheel ground & volume contact sampling across Mira's wheeled fleet (#691).
 *
 * Replaces single-ray / sparse-cross tyre probing with a zero-garbage swept `RoundCylinder`
 * volume cast (`ShapeCaster`) for player Buggy, Omega, and Cyber wheels, with automatic fallback
 * to steered multi-ray `tyreProbe` sampling for bots, wall-scrape rejection, extreme initial
 * penetration, or ray-only mock worlds.
 *
 * Kept strictly in `WheelContact.ts` (zero edits to `WheelSuspension.ts` spring/damper math) so
 * contact geometry evolves independently of shock/spring tuning (#688).
 */
import { defineParam } from '../../../shared/params'
import { RAPIER, WHEEL_GROUND_GROUPS, loopSurfaces } from '../../core/physics'
import type { RayCaster, ShapeCaster } from '../rayCast'
import type { TyreSample } from './WheelSuspension'

/** Ground to a wheel: vehicle hulls and terrain except standing timber (physics.ts, `TIMBER_GROUPS`). */
const GROUND_GROUPS = WHEEL_GROUND_GROUPS
const SQRT1_2 = Math.SQRT1_2
/** Minimum dot(contactNormal, chassisUp) accepted as drivable ground rather than a vertical wall scrape. */
export const DEFAULT_GROUND_MIN = 0.25
/** Fast exponential normal-smoothing time constant (s) to filter micro-seam jitter across triangles/wedges. */
const NORMAL_SMOOTH_TAU = 0.018
/** Below this dot(prevNormal, newNormal), snap immediately so intentional ramp/cap landings never lag. */
const NORMAL_SNAP_DOT = 0.72

/**
 * Unified toggle for swept-cylinder (`RoundCylinder`) wheel volume contact on player vehicles (#691).
 * 1 uses continuous swept-cylinder contact with multi-ray fallback; 0 uses steered multi-ray fallback only.
 */
export const wheelShapeCast = defineParam<number>({
  id: 'vehicle.wheelShapeCast',
  label: 'Swept cylinder wheel contact',
  group: 'Vehicle',
  scope: 'client',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

/** Cast one suspension sample with the ordinary wheel filters. The caller supplies its footprint and reach. */
export function castWheelGround(
  rays: RayCaster, world: RAPIER.World, origin: RAPIER.Vector, down: RAPIER.Vector, reach: number,
  body: RAPIER.RigidBody, slot = 0,
): RAPIER.RayColliderIntersection | null {
  return rays.cast(world, origin, down, reach, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, GROUND_GROUPS, body, slot)
}

/**
 * Rounded pneumatic tyre cylinder dimensions for `RAPIER.RoundCylinder(coreHalfHeight, coreRadius, bevel)`.
 * Outer cylinder radius equals `coreRadius + bevel === radius`, and total width equals `2 * (coreHalfHeight + bevel) === 2 * halfWidth`.
 * Beveling the tyre shoulders lets wheels roll over heightfield diagonals, kerbs, and 16-wedge mushroom caps without edge snagging.
 */
export function wheelCylinderDimensions(
  radius: number,
  halfWidth: number,
  out: { coreHalfHeight: number; coreRadius: number; bevel: number } = { coreHalfHeight: 0, coreRadius: 0, bevel: 0 },
): { coreHalfHeight: number; coreRadius: number; bevel: number } {
  const r = Number.isFinite(radius) ? Math.max(0.05, radius) : 0.05
  const hw = Number.isFinite(halfWidth) ? Math.max(0.03, halfWidth) : 0.03
  const bevel = Math.min(hw * 0.35, r * 0.16, 0.08)
  out.coreHalfHeight = Math.max(0.01, hw - bevel)
  out.coreRadius = Math.max(0.02, r - bevel)
  out.bevel = bevel
  return out
}

/**
 * Compute world-space orientation quaternion for a Rapier Y-axis cylinder aligned with a steered wheel's axle.
 * Composes `qChassis * qYawY(yaw) * qZ90`, mapping Rapier local `+Y` onto the steered wheel axle `(-cos(yaw), 0, sin(yaw))`
 * in chassis space while keeping the circular tread in the steered rolling plane.
 */
export function wheelCylinderRotation(
  qx: number, qy: number, qz: number, qw: number, yaw: number,
  out: { x: number; y: number; z: number; w: number } = { x: 0, y: 0, z: 0, w: 1 },
): { x: number; y: number; z: number; w: number } {
  const hy = yaw * 0.5
  const s = Math.sin(hy) * SQRT1_2
  const c = Math.cos(hy) * SQRT1_2
  out.x = qw * s + qx * c + qy * c - qz * s
  out.y = qw * s - qx * c + qy * c + qz * s
  out.z = qw * c + qx * s - qy * s + qz * c
  out.w = qw * c - qx * s - qy * s - qz * c
  return out
}

/**
 * Zero-allocation per-wheel contact normal smoother (#691).
 * Snaps immediately on fresh touchdown or sharp slope transitions (`dot < 0.72`), and applies a
 * fast 18 ms filter while continuously grounded to suppress single-frame seam spikes across
 * heightfield triangles and 16-wedge mushroom caps.
 */
export class ContactNormalSmoother {
  private readonly normals: Float32Array
  private readonly grounded: Uint8Array

  constructor(maxWheels = 8) {
    this.normals = new Float32Array(maxWheels * 3)
    this.grounded = new Uint8Array(maxWheels)
  }

  /** Clear grounded memory for wheel `i` when airborne so its next landing snaps cleanly. */
  reset(i: number): void {
    if (i >= 0 && i < this.grounded.length) this.grounded[i] = 0
  }

  /** Clear all wheels (e.g. teleport or Zorb enter). */
  resetAll(): void {
    this.grounded.fill(0)
  }

  /** Filter raw outward contact normal `(rawNx, rawNy, rawNz)` into `out.{nx, ny, nz}`. */
  smooth(
    i: number, rawNx: number, rawNy: number, rawNz: number, dt: number,
    out: { nx: number; ny: number; nz: number },
  ): void {
    let lenSq = rawNx * rawNx + rawNy * rawNy + rawNz * rawNz
    let nx: number, ny: number, nz: number
    if (lenSq > 1e-10) {
      const inv = 1 / Math.sqrt(lenSq)
      nx = rawNx * inv; ny = rawNy * inv; nz = rawNz * inv
    } else {
      nx = 0; ny = 1; nz = 0
    }
    if (i < 0 || i >= this.grounded.length) {
      out.nx = nx; out.ny = ny; out.nz = nz
      return
    }
    const o = i * 3
    if (this.grounded[i] && dt > 0) {
      const px = this.normals[o], py = this.normals[o + 1], pz = this.normals[o + 2]
      const d = px * nx + py * ny + pz * nz
      if (d >= NORMAL_SNAP_DOT) {
        const a = 1 - Math.exp(-dt / NORMAL_SMOOTH_TAU)
        nx = px + (nx - px) * a
        ny = py + (ny - py) * a
        nz = pz + (nz - pz) * a
        lenSq = nx * nx + ny * ny + nz * nz
        if (lenSq > 1e-10) {
          const inv = 1 / Math.sqrt(lenSq)
          nx *= inv; ny *= inv; nz *= inv
        }
      }
    }
    this.grounded[i] = 1
    this.normals[o] = nx; this.normals[o + 1] = ny; this.normals[o + 2] = nz
    out.nx = nx; out.ny = ny; out.nz = nz
  }
}

/** Output populated in place by `castWheelVolume` (zero per-step allocations). */
export interface WheelVolumeHit {
  /** Hub drop below bump-stop origin along suspension `down` (m; negative = compressed past bump stop). */
  drop: number
  /** World-space contact point on the ground, rock, kerb, or mushroom cap. */
  px: number; py: number; pz: number
  /** Stabilized unit world-space outward contact normal. */
  nx: number; ny: number; nz: number
  /** Rapier collider struck by the wheel. */
  collider: RAPIER.Collider | null
  /** True when solved via swept `RoundCylinder` castShape; false when solved via multi-ray fallback. */
  fromShape: boolean
}

export function createWheelVolumeHit(): WheelVolumeHit {
  return { drop: Infinity, px: 0, py: 0, pz: 0, nx: 0, ny: 1, nz: 0, collider: null, fromShape: false }
}

/** Input parameters for one wheel volume query (reused scratch object per vehicle). */
export interface WheelVolumeQuery {
  world: RAPIER.World
  body: RAPIER.RigidBody
  rays: RayCaster
  shapes: ShapeCaster | null
  /** Hub position at bump stop in world space. */
  bx: number; by: number; bz: number
  /** Chassis world rotation quaternion. */
  qx: number; qy: number; qz: number; qw: number
  /** Chassis down unit vector (suspension stroke axis). */
  downX: number; downY: number; downZ: number
  /** Steered wheel lateral unit axis (along axle) in world space. */
  wsx: number; wsy: number; wsz: number
  /** Steered wheel forward unit axis in world space. */
  wfx: number; wfy: number; wfz: number
  /** Wheel steering angle around chassis +Y (radians). */
  yaw: number
  /** Outer tyre radius, metres. */
  radius: number
  /** Tyre half-width, metres. */
  halfWidth: number
  /** Suspension reach below bump stop (`travel + droop`), metres. */
  reach: number
  /** Steered multi-ray fallback probe (at radius 1, lateral `dx` in metres). */
  probe: readonly TyreSample[]
  /** Multiplier on `probe[s].dx` for the multi-ray fallback (default 1). */
  widthScale: number
  /** Optional collision groups bitmask (default `GROUND_GROUPS`). */
  filterGroups?: number
  /** Minimum `dot(normal, up)` accepted as drivable ground (default `DEFAULT_GROUND_MIN`). */
  groundMin?: number
  /** Also require support against gravity, even when the strut points into a wall. */
  minNormalY?: number
  /** True for AI bots: bypasses shape-cast and uses cheap steered multi-ray probe. */
  botDriven?: boolean
  /** Optional per-wheel normal smoother and index/dt. */
  smoother?: ContactNormalSmoother
  wheelIndex?: number
  dt?: number
}

const POS_SCRATCH = { x: 0, y: 0, z: 0 }
const ROT_SCRATCH = { x: 0, y: 0, z: 0, w: 1 }
const DOWN_SCRATCH = { x: 0, y: -1, z: 0 }
const CYL_SCRATCH = { coreHalfHeight: 0, coreRadius: 0, bevel: 0 }

/**
 * Sample true 3D wheel contact against terrain, rocks, kerbs, and mushroom caps (#691).
 *
 * For player vehicles with `vehicle.wheelShapeCast = 1`, sweeps a steered `RoundCylinder` from
 * `startLift` metres above the bump stop (`min(0.28, radius * 0.45)`, staying inside the hull)
 * down across `startLift + reach`. That gives continuous zero-blind-spot tyre-volume contact even
 * under deep bump-stop compression, while falling back automatically to steered multi-ray
 * `tyreProbe` sampling on sidewall scrapes (`nDotUp < groundMin`), extreme initial penetration
 * (`toi <= 1e-4`), bot vehicles, or ray-only test worlds.
 */
export function castWheelVolume(q: WheelVolumeQuery, out: WheelVolumeHit): boolean {
  const flags = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
  const filterGroups = q.filterGroups ?? GROUND_GROUPS
  const groundMin = q.groundMin ?? DEFAULT_GROUND_MIN
  const minNormalY = q.minNormalY ?? -Infinity
  const upX = -q.downX, upY = -q.downY, upZ = -q.downZ
  DOWN_SCRATCH.x = q.downX; DOWN_SCRATCH.y = q.downY; DOWN_SCRATCH.z = q.downZ

  const useShape = !q.botDriven && q.shapes !== null && wheelShapeCast.value > 0.5
  if (useShape) {
    // Start well above bump stop so even bottomed-out compressions on steep bumps produce a clean non-zero TOI & normal.
    const startLift = Math.max(0.35, q.radius * 0.85)
    POS_SCRATCH.x = q.bx + upX * startLift
    POS_SCRATCH.y = q.by + upY * startLift
    POS_SCRATCH.z = q.bz + upZ * startLift
    wheelCylinderRotation(q.qx, q.qy, q.qz, q.qw, q.yaw, ROT_SCRATCH)
    wheelCylinderDimensions(q.radius, q.halfWidth, CYL_SCRATCH)
    const res = q.shapes!.castCylinder(
      q.world,
      POS_SCRATCH,
      ROT_SCRATCH,
      DOWN_SCRATCH,
      CYL_SCRATCH.coreHalfHeight,
      CYL_SCRATCH.coreRadius,
      CYL_SCRATCH.bevel,
      startLift + q.reach,
      flags,
      filterGroups,
      q.body,
    )
    if (res.supported) {
      // Analytic center-ray anchor: a convex wheel cylinder strictly contains its center axis, so
      // true contact drop can never exceed `rayToi - radius`. Fusing `min(shapeDrop, centerRayDrop)`
      // eliminates Parry3D f32 GJK overshoot/misses on huge colliders (e.g. 40 km slabs or large
      // decks) while preserving 100% 3D cylinder lift over ridges, kerbs, rocks, and mushroom caps.
      POS_SCRATCH.x = q.bx; POS_SCRATCH.y = q.by; POS_SCRATCH.z = q.bz
      const centerHit = q.rays.cast(q.world, POS_SCRATCH, DOWN_SCRATCH, q.reach + q.radius, true, flags, filterGroups, q.body, 0)
      const centerValid = centerHit !== null && (centerHit.normal.y >= minNormalY || loopSurfaces.has(centerHit.collider)) &&
        (centerHit.normal.x * upX + centerHit.normal.y * upY + centerHit.normal.z * upZ >= groundMin)
      const centerDrop = centerValid ? centerHit.timeOfImpact - q.radius : Infinity

      const hit = res.hit
      if (!hit && !centerValid) {
        if (q.smoother && q.wheelIndex !== undefined) q.smoother.reset(q.wheelIndex)
        out.collider = null
        return false
      }
      let shapeValid = false
      let shapeDrop = Infinity
      let sNx = 0, sNy = 1, sNz = 0
      if (hit && hit.time_of_impact > 1e-4) {
        const hn = hit.normal1
        let nx = hn.x, ny = hn.y, nz = hn.z
        const nLenSq = nx * nx + ny * ny + nz * nz
        if (nLenSq > 1e-10) {
          const inv = 1 / Math.sqrt(nLenSq)
          nx *= inv; ny *= inv; nz *= inv
          if ((ny >= minNormalY || loopSurfaces.has(hit.collider)) && nx * upX + ny * upY + nz * upZ >= groundMin) {
            shapeValid = true
            shapeDrop = hit.time_of_impact - startLift
            sNx = nx; sNy = ny; sNz = nz
          }
        }
      }
      // Prefer the swept RoundCylinder whenever it hits as high or higher than the center ray
      // (within 1.5 mm tolerance); clamp to centerDrop if Parry3D GJK overshot on a huge flat slab.
      if (shapeValid && shapeDrop <= centerDrop + 0.0015) {
        const clampedToCenter = centerValid && shapeDrop > centerDrop
        out.drop = clampedToCenter ? centerDrop : shapeDrop
        const nx = sNx, ny = sNy, nz = sNz
        if (clampedToCenter) {
          const cToi = centerHit!.timeOfImpact
          out.px = q.bx + q.downX * cToi
          out.py = q.by + q.downY * cToi
          out.pz = q.bz + q.downZ * cToi
        } else {
          // Exact supporting-plane distance for a RoundCylinder tilted against normal `n`:
          // `coreRadius * sqrt(1 - (a.n)^2) + coreHalfHeight * |a.n| + bevel`, reducing to
          // `radius` when upright while placing `out.p` strictly on tilted ground planes.
          const hx = q.bx + q.downX * out.drop
          const hy = q.by + q.downY * out.drop
          const hz = q.bz + q.downZ * out.drop
          const an = Math.min(1, Math.abs(q.wsx * nx + q.wsy * ny + q.wsz * nz))
          const supportDist = CYL_SCRATCH.coreRadius * Math.sqrt(Math.max(0, 1 - an * an))
            + CYL_SCRATCH.coreHalfHeight * an + CYL_SCRATCH.bevel
          out.px = hx - nx * supportDist
          out.py = hy - ny * supportDist
          out.pz = hz - nz * supportDist
        }
        if (q.smoother && q.wheelIndex !== undefined) {
          q.smoother.smooth(q.wheelIndex, nx, ny, nz, q.dt ?? 0, out)
        } else {
          out.nx = nx; out.ny = ny; out.nz = nz
        }
        out.collider = hit!.collider
        out.fromShape = true
        return true
      }
      // When RoundCylinder returned no hit at all (Parry3D f32 GJK miss on a huge flat slab),
      // recover via the exact analytic center ray. If RoundCylinder DID hit but was rejected
      // (wall scrape or extreme initial penetration), fall through to the full steered multi-ray probe.
      if (!hit && centerValid) {
        out.drop = centerDrop
        const cToi = centerHit!.timeOfImpact
        out.px = q.bx + q.downX * cToi
        out.py = q.by + q.downY * cToi
        out.pz = q.bz + q.downZ * cToi
        if (q.smoother && q.wheelIndex !== undefined) {
          q.smoother.smooth(q.wheelIndex, centerHit!.normal.x, centerHit!.normal.y, centerHit!.normal.z, q.dt ?? 0, out)
        } else {
          out.nx = centerHit!.normal.x; out.ny = centerHit!.normal.y; out.nz = centerHit!.normal.z
        }
        out.collider = centerHit!.collider
        out.fromShape = false
        return true
      }
      // If RoundCylinder returned a valid hit that overshot the center ray by > 1.5 mm (Parry3D GJK
      // f32 cancellation on huge colliders), use the exact analytic center ray instead.
      if (shapeValid && centerValid && shapeDrop > centerDrop + 0.0015) {
        out.drop = centerDrop
        const cToi = centerHit!.timeOfImpact
        out.px = q.bx + q.downX * cToi
        out.py = q.by + q.downY * cToi
        out.pz = q.bz + q.downZ * cToi
        if (q.smoother && q.wheelIndex !== undefined) {
          q.smoother.smooth(q.wheelIndex, centerHit!.normal.x, centerHit!.normal.y, centerHit!.normal.z, q.dt ?? 0, out)
        } else {
          out.nx = centerHit!.normal.x; out.ny = centerHit!.normal.y; out.nz = centerHit!.normal.z
        }
        out.collider = centerHit!.collider
        out.fromShape = true
        return true
      }
      // Wall scrape (nDotUp < groundMin) or deep initial penetration (toi <= 1e-4):
      // fall through cleanly to steered multi-ray probe so ground under the tread is still found.
    }
  }

  // Steered multi-ray fallback (also the fast path for bots & ray-only mock worlds).
  const probe = q.probe
  const r = q.radius
  const wScale = q.widthScale
  let bestDrop = Infinity
  let bestHit: RAPIER.RayColliderIntersection | null = null
  let hitOx = q.bx, hitOy = q.by, hitOz = q.bz
  for (let s = 0; s < probe.length; s++) {
    const sample = probe[s]
    const sdx = sample.dx * wScale
    const sdz = sample.dz * r
    const sdepth = sample.depth * r
    const ox = q.bx + q.wsx * sdx - q.wfx * sdz
    const oy = q.by + q.wsy * sdx - q.wfy * sdz
    const oz = q.bz + q.wsz * sdx - q.wfz * sdz
    POS_SCRATCH.x = ox; POS_SCRATCH.y = oy; POS_SCRATCH.z = oz
    const found = q.rays.cast(q.world, POS_SCRATCH, DOWN_SCRATCH, q.reach + sdepth, true, flags, filterGroups, q.body, s)
    if (!found || (found.normal.y < minNormalY && !loopSurfaces.has(found.collider))) continue
    if (found.normal.x * upX + found.normal.y * upY + found.normal.z * upZ < groundMin) continue
    const drop = found.timeOfImpact - sdepth
    if (drop < bestDrop) {
      bestDrop = drop
      bestHit = found
      hitOx = ox; hitOy = oy; hitOz = oz
    }
  }
  if (!bestHit) {
    if (q.smoother && q.wheelIndex !== undefined) q.smoother.reset(q.wheelIndex)
    out.collider = null
    return false
  }
  const toi = bestHit.timeOfImpact
  out.drop = bestDrop
  out.px = hitOx + q.downX * toi
  out.py = hitOy + q.downY * toi
  out.pz = hitOz + q.downZ * toi
  if (q.smoother && q.wheelIndex !== undefined) {
    q.smoother.smooth(q.wheelIndex, bestHit.normal.x, bestHit.normal.y, bestHit.normal.z, q.dt ?? 0, out)
  } else {
    out.nx = bestHit.normal.x; out.ny = bestHit.normal.y; out.nz = bestHit.normal.z
  }
  out.collider = bestHit.collider
  out.fromShape = false
  return true
}
