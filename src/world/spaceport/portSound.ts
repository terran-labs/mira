import { nearestImage } from '../../../shared/wrap'
import type { SitePoint } from './schedule'

export interface PortEngine extends SitePoint {
  active: boolean
  kind: 'ship' | 'hopper'
  burn: number
  launch: boolean
  /** Seconds into the approved envelope, including propagation delay. */
  offset: number
}

function engine(kind: PortEngine['kind']): PortEngine {
  return { kind, active: false, x: 0, y: 0, z: 0, burn: 0, launch: false, offset: 0 }
}

// The two heavy burns never overlap. The hopper can leave during a heavy burn.
export interface PortSound {
  present: boolean
  ship: PortEngine
  hopper: PortEngine
  samples?: Float32Array
}

function state(present: boolean): PortSound {
  return { present, ship: engine('ship'), hopper: engine('hopper') }
}

export let portSound = state(false)
export const PORT_RATE = 22050

// Rebuilding ground can overlap the disposal of the previous world.
export function beginPortSound() {
  portSound = state(true)
  return portSound
}

export const HOPPER_RATE = 1.6

export function clearPortSound(s = portSound) {
  s.present = s.ship.active = s.hopper.active = false
  s.ship.burn = s.hopper.burn = 0
  s.samples = undefined
}

/** The landing already contains the rise and release heard at 37 metres.
 * Shift the start over distance. A late join goes straight to the same sample. */
export function cueEngine(out: PortEngine, age: number, launch: boolean, p: SitePoint, eye: SitePoint, size: number) {
  const rate = out.kind === 'ship' ? 1 : HOPPER_RATE
  const t = age * rate + (launch ? 3 : 17)
  if (t < 0 || t >= 20 + 3 * rate) return
  out.x = nearestImage(p.x, eye.x, size)
  out.z = nearestImage(p.z, eye.z, size)
  out.y = p.y
  const distance = Math.hypot(out.x - eye.x, out.y - eye.y, out.z - eye.z)
  out.offset = t - rate * Math.max(0, distance - 37) / 343
  out.active = out.offset >= 0 && out.offset < 20
  out.launch = launch
  out.burn = out.active ? Math.min(1, out.offset * 10, (20 - out.offset) * 10) : 0
}
