import { Quaternion, Vector3 } from 'three/webgpu'
import type { Terrain } from '../../world/Terrain'
import type { ThrusterOut, ThrusterTune } from '../chassis/ThrusterPack'
import {
  cyberLandingReserve, cyberLandingSpeed, cyberLandingWindow, cyberThrusterBurn,
  cyberThrusterRecharge, LANDING_MAX_SLOPE, LANDING_RESPONSE,
} from './params'

type Vec = { x: number; y: number; z: number }
const normal = new Vector3(), rates = new Vector3(), inverse = new Quaternion()

/** A bounded angle controller. Start braking a fast flip while there is still
 * room to stop it. Near the target this reduces to a critically damped PD. */
function demand(angle: number, rate: number, authority: number): number {
  if (!(authority > 0)) return 0
  const speed = Math.min(LANDING_RESPONSE * Math.abs(angle) / 2, Math.sqrt(1.5 * authority * Math.abs(angle)))
  const command = 2 * LANDING_RESPONSE * (Math.sign(angle) * speed - rate) / authority
  return Math.abs(command) < 0.015 ? 0 : Math.max(-1, Math.min(1, command))
}

/** Per-truck landing accumulator. Never writes a pose or a velocity. */
export class LandingJets {
  private remaining = 1
  private burning = false

  reset(): void { this.remaining = 1; this.burning = false }
  disengage(): void { this.burning = false }

  ground(dt: number): void {
    this.burning = false
    this.remaining = Math.min(1, this.remaining + dt / cyberThrusterRecharge.value)
  }

  fire(
    dt: number, terrain: Terrain, p: Vec, v: Vec, q: Vec & { w: number }, w: Vec,
    gravity: number, ride: number, tune: ThrusterTune, jets: ThrusterOut, mass: number, inertia: Vec,
  ): void {
    const wasBurning = this.burning
    this.burning = false
    const capacity = cyberThrusterBurn.value * cyberLandingReserve.value
    const horizon = cyberLandingWindow.value
    if (!(dt > 0 && capacity > 0 && this.remaining > 0 && horizon > 0)) return

    // Bracket the first intersection along the ballistic arc, including an
    // uphill catch before the apex. Refine only if terrain enters the window.
    const floor = terrain.heightAt(p.x, p.z)
    if (p.y <= floor + ride || (terrain.liquidHeightAt?.(p.x, p.z, p.y) ?? -Infinity) > floor) return
    let lo = 0, hi = 0
    for (let i = 1; i <= 8; i++) {
      const t = horizon * i / 8
      if (p.y + v.y * t - 0.5 * gravity * t * t - ride <= terrain.heightAt(p.x + v.x * t, p.z + v.z * t)) {
        hi = t
        break
      }
      lo = t
    }
    if (!hi) return
    for (let i = 0; i < 6; i++) {
      const t = (lo + hi) / 2
      if (p.y + v.y * t - 0.5 * gravity * t * t - ride > terrain.heightAt(p.x + v.x * t, p.z + v.z * t)) lo = t
      else hi = t
    }
    const x = p.x + v.x * hi, z = p.z + v.z * hi
    const ground = terrain.heightAt(x, z)
    if ((terrain.liquidHeightAt?.(x, z, p.y) ?? -Infinity) > ground) return
    terrain.normalAt(x, z, normal)
    if (!(normal.y > 0) || !Number.isFinite(normal.lengthSq() + ground)) return
    normal.y = Math.max(normal.y, Math.hypot(normal.x, normal.z) / Math.tan(LANDING_MAX_SLOPE))
    normal.normalize()

    // Express the target in body coordinates. Up cross target has no yaw.
    const closing = -normal.dot(v) / normal.y
    if (closing <= 0) return
    inverse.set(q.x, q.y, q.z, q.w).invert()
    normal.applyQuaternion(inverse)
    rates.set(w.x, w.y, w.z).applyQuaternion(inverse)
    const sin = Math.hypot(normal.x, normal.z)
    const angle = Math.atan2(sin, normal.y)
    const lead = Math.min(horizon, 0.9 + 0.4 * angle + 0.12 * Math.hypot(rates.x, rates.z))
    if (hi > lead && !wasBurning) return
    // Exactly inverted has two equally short paths. Prefer continuing the roll.
    const pitch = demand(sin > 1e-6 ? angle * normal.z / sin : 0, rates.x, tune.pitch)
    const roll = demand(sin > 1e-6 ? -angle * normal.x / sin : angle * (rates.z < 0 ? -1 : 1), rates.z, tune.roll)

    // Gap to the impact tangent plane, in vertical metres. Account for gravity
    // and the actual direction of the belly jets. Leave some sink for the springs.
    const up = 1 - 2 * (q.x * q.x + q.z * q.z)
    const lift = tune.lift * up
    const gap = (closing + 0.5 * gravity * hi) * hi
    const threshold = cyberLandingSpeed.value
    const sink = threshold * 0.45
    const brake = Math.min(-v.y, closing) - sink
    const inRange = gap <= closing * closing / (2 * Math.max(1, lift - gravity))
    this.burning = up > 0.7 && normal.y > 0.85 && brake > 0 && (wasBurning || (-v.y > threshold && inRange))
    const belly = this.burning ? Math.min(1, brake / (dt * lift)) : 0

    const cost = dt * (belly + (Math.abs(pitch) + Math.abs(roll)) * tune.attitudeCost)
    if (!(cost > 0 && Number.isFinite(cost))) return
    const share = Math.min(1, this.remaining * capacity / cost)
    this.remaining = Math.max(0, this.remaining - share * cost / capacity)
    jets.pitch = pitch * share
    jets.roll = roll * share
    jets.belly = belly * share
    jets.firing = Math.abs(jets.pitch) + Math.abs(jets.roll) + jets.belly
    jets.tx = jets.pitch * tune.pitch * inertia.x
    jets.tz = jets.roll * tune.roll * inertia.z
    jets.fy = jets.belly * tune.lift * mass
  }
}
