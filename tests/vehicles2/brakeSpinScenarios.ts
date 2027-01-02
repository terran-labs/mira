/**
 * Headless brake and steer spin on ice, for every vehicle (#2059). Shared by the invariants
 * (tests/vehicles2/brake-spin-2059.test.ts) and the handling report (tools/handling-report.ts).
 *
 * Each vehicle slides forward at a set speed on level ground of one surface, then holds the brake,
 * with full steering or none, with or without throttle, until it has nearly stopped.
 */
import * as THREE from 'three/webgpu'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Tank } from '../../src/vehicles/Tank'
import { Jet } from '../../src/vehicles/Jet'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { makeBed, type Bed } from '../vehicles/harness'
import { CYBER_DRIFT_BUILDS, OMEGA_DRIFT_BUILDS } from './driftScenarios'

export type SpinSurface = 'seaIce' | 'ice' | 'dry'
export interface SpinBuild { readonly name: string; readonly build: (bed: Bed) => Vehicle; readonly flight?: boolean }

const at = (y: number) => new THREE.Vector3(0, y, 0)
export const SPIN_BUILDS: readonly SpinBuild[] = [
  { name: 'Buggy', build: b => new MiraBuggy(b.game, b.terrain, at(1.5), 0) },
  ...CYBER_DRIFT_BUILDS.map(x => ({ name: `Cyber ${x.name}`, build: x.build })),
  ...OMEGA_DRIFT_BUILDS.map(x => ({ name: `Omega ${x.name}`, build: x.build })),
  { name: 'Hovercraft', build: b => new Hovercraft(b.game, b.terrain, at(1.5), 0) },
  { name: 'Tank', build: b => new Tank(b.game, b.terrain, at(1.5), 0) },
  { name: 'Jet (hover, gear down)', build: b => new Jet(b.game, b.terrain, at(1.4), 0) },
  { name: 'Jet (flight mode, taxiing)', build: b => new Jet(b.game, b.terrain, at(1.4), 0), flight: true },
]

export interface SpinOptions {
  speed: number
  surface: SpinSurface
  /** -1 to 1; 0 is a straight stop. */
  steer: number
  throttle?: number
  /** Longest hold, seconds. It ends sooner once the vehicle is under `until` m/s. */
  hold?: number
  until?: number
  release?: number
}
export interface SpinResult {
  /** Yaw turned while held, degrees, positive the way it was steered (absolute when not steered). */
  turned: number
  /** Seconds to the first full turn, NaN if it never came. */
  fullTurn: number
  /** Fastest turn rate, deg/s. */
  peakRate: number
  seconds: number
  distance: number
  endSpeed: number
  /** Fastest it slid while held, m/s. */
  topSpeed: number
  /** Turn rate after `release` seconds with the brake and steering let go, deg/s. */
  releasedRate: number
  minUp: number
  maxHeight: number
  finite: boolean
}

export async function brakeSpin(b: SpinBuild, o: SpinOptions): Promise<SpinResult> {
  const bed = await makeBed()
  // The registry decides how slick each surface is; the bed only says what it is.
  if (o.surface === 'seaIce') bed.terrain.isSeaIceAt = () => true
  else if (o.surface === 'ice') bed.terrain.surfaceAt = () => 'ice'
  const v = bed.add(b.build(bed))
  try {
    v.isLocal = false
    v.input.special = b.flight === true
    bed.run(1)
    const throttle = o.throttle ?? 0
    // Slide it up to speed with the wheels turning at the speed of the ground.
    if (v.kind !== 'jet') v.input.y = 0.3
    bed.run(0.5, () => {
      v.body.setLinvel({ x: 0, y: v.body.linvel().y, z: -o.speed }, true)
      v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    })
    const start = { ...v.body.translation() }
    let last = yawOf(v.body.rotation()), yaw = 0, seconds = 0, fullTurn = NaN, peakRate = 0, topSpeed = 0, minUp = 1, maxHeight = 0, finite = true
    const way = o.steer === 0 ? 1 : -Math.sign(o.steer)
    const sample = () => {
      const q = v.body.rotation(), p = v.body.translation(), h = yawOf(q)
      let d = h - last
      if (d > Math.PI) d -= 2 * Math.PI
      if (d < -Math.PI) d += 2 * Math.PI
      yaw += d * way; last = h; seconds += 1 / 60
      if (!(fullTurn > 0) && yaw >= 2 * Math.PI) fullTurn = seconds
      peakRate = Math.max(peakRate, v.body.angvel().y * way * DEG)
      minUp = Math.min(minUp, 1 - 2 * (q.x * q.x + q.z * q.z))
      maxHeight = Math.max(maxHeight, p.y - start.y)
      finite = finite && Number.isFinite(p.x + p.y + p.z + yaw)
    }
    v.input.brakes = true; v.input.x = o.steer; v.input.y = throttle
    const speed = () => Math.hypot(v.body.linvel().x, v.body.linvel().z)
    const until = o.until ?? 3.5
    while (seconds < (o.hold ?? 12) && speed() > until) { bed.run(1 / 60, sample); topSpeed = Math.max(topSpeed, speed()) }
    const end = v.body.translation()
    const held = { turned: o.steer === 0 ? Math.abs(yaw) * DEG : yaw * DEG, fullTurn, peakRate, seconds, distance: Math.hypot(end.x - start.x, end.z - start.z), endSpeed: speed(), topSpeed }
    v.input.brakes = false; v.input.x = 0; v.input.y = 0
    bed.run(o.release ?? 1, sample)
    return { ...held, releasedRate: Math.abs(v.body.angvel().y) * DEG, minUp, maxHeight, finite }
  } finally {
    v.dispose()
    bed.game.world.free()
  }
}

const DEG = 180 / Math.PI
function yawOf(q: { x: number; y: number; z: number; w: number }): number {
  return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
}
