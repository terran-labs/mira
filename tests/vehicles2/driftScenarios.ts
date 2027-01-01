/**
 * Headless high-speed e-brake drift scenario shared by the drift stability invariants
 * (tests/vehicles2/trucks-tuning-473.test.ts) and the handling report (tools/handling-report.ts).
 *
 * Accelerates a vehicle to `cruiseSpeed` m/s on the flat, holds full steer + brakes + throttle
 * for `holdSec`, then releases brakes and steering while keeping throttle on for 1.5 s.
 */
import * as THREE from 'three/webgpu'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { makeBed } from '../vehicles/harness'

export type DriftBed = Awaited<ReturnType<typeof makeBed>>
export type DriftVehicle = MiraBuggy | Cyber | Omega | Hovercraft
export type DriftBuilder = (bed: DriftBed) => DriftVehicle

export interface DriftBuildSpec {
  readonly name: string
  readonly build: DriftBuilder
}

export interface DriftResult {
  /** Total yaw turned while brakes and steering were held, degrees. */
  relYaw: number
  /** Total yaw turned by the end of the 1.5 s release window, degrees. */
  endYaw: number
  /** Peak slip angle seen across hold and release, degrees. */
  maxSlip: number
  /** Slip angle at the end of the 1.5 s release window, degrees. */
  endSlip: number
  /** Horizontal speed at the end of the 1.5 s release window, m/s. */
  endSpeed: number
  /** Least upright body up.y across hold and release (1 level, below 0 inverted). */
  minUp: number
}

export const DRIFT_CRUISE_SPEED = 28
export const DRIFT_HOLD_SEC = 0.8
export const HOVER_DRIFT_TAP_SEC = 0.4

export const buggyDriftBuild: DriftBuilder = (b) =>
  new MiraBuggy(b.game, b.terrain, new THREE.Vector3(0, 1.5, 0), 0)

export const hovercraftDriftBuild: DriftBuilder = (b) =>
  new Hovercraft(b.game, b.terrain, new THREE.Vector3(0, 1.5, 0), 0)

export const CYBER_DRIFT_BUILDS: readonly DriftBuildSpec[] = [
  { name: 'Standard', build: (b) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.standard) },
  { name: 'Behemoth', build: (b) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.knobby) },
  { name: 'Tracks', build: (b) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.tracks) },
  { name: 'Leviathan 6x6', build: (b) => new Cyber(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, CYBER_CONFIG.leviathan) },
]

export const OMEGA_DRIFT_BUILDS: readonly DriftBuildSpec[] = [
  { name: 'Standard', build: (b) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, OMEGA_BUILDS[0].id) },
  { name: 'Behemoth', build: (b) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, OMEGA_BUILDS[1].id) },
  { name: 'Tracks', build: (b) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, OMEGA_BUILDS[2].id) },
  { name: 'Leviathan 6x6', build: (b) => new Omega(b.game, b.terrain, new THREE.Vector3(0, 1.8, 0), 0, OMEGA_BUILDS[3].id) },
]

function yawOf(q: { x: number; y: number; z: number; w: number }): number {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
}

function slipDegOf(v: { x: number; z: number }, q: { x: number; y: number; z: number; w: number }): number {
  const spd = Math.hypot(v.x, v.z)
  if (spd < 1) return 0
  const x2 = q.x + q.x, y2 = q.y + q.y, z2 = q.z + q.z
  const fx = -(q.x * z2 + q.w * y2)
  const fz = -(1 - (q.x * x2 + q.y * y2))
  const rx = 1 - (q.y * y2 + q.z * z2)
  const rz = q.x * z2 - q.w * y2
  const vf = v.x * fx + v.z * fz
  const vs = v.x * rx + v.z * rz
  return Math.atan2(Math.abs(vs), vf) * 180 / Math.PI
}

export async function runDrift(
  build: DriftBuilder,
  cruiseSpeed = DRIFT_CRUISE_SPEED,
  holdSec = DRIFT_HOLD_SEC,
): Promise<DriftResult> {
  const bed = await makeBed()
  const v = bed.add(build(bed))
  try {
    v.isLocal = false
    bed.run(0.8)
    v.input.y = 1
    for (let i = 0; i < 600; i++) {
      bed.run(1 / 60)
      const lv = v.body.linvel()
      if (Math.hypot(lv.x, lv.z) >= cruiseSpeed) break
    }
    let prevH = yawOf(v.body.rotation()), totalYaw = 0, maxSlip = 0, minUp = 1
    const sample = () => {
      const q = v.body.rotation(), lv = v.body.linvel()
      const h = yawOf(q)
      let dh = h - prevH
      while (dh > Math.PI) dh -= 2 * Math.PI
      while (dh < -Math.PI) dh += 2 * Math.PI
      totalYaw += dh
      prevH = h
      const sl = slipDegOf(lv, q)
      if (sl > maxSlip) maxSlip = sl
      const up = 1 - 2 * (q.x * q.x + q.z * q.z)
      if (up < minUp) minUp = up
    }
    v.input.brakes = true
    v.input.x = 1
    v.input.y = 1
    bed.run(holdSec, sample)
    const relYaw = Math.abs(totalYaw * 180 / Math.PI)
    v.input.brakes = false
    v.input.x = 0
    v.input.y = 1
    bed.run(1.5, sample)
    const endYaw = Math.abs(totalYaw * 180 / Math.PI)
    const endSlip = slipDegOf(v.body.linvel(), v.body.rotation())
    const endSpeed = Math.hypot(v.body.linvel().x, v.body.linvel().z)
    return { relYaw, endYaw, maxSlip, endSlip, endSpeed, minUp }
  } finally {
    v.dispose()
    bed.game.world.free()
  }
}
