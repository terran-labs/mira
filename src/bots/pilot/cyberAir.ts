import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Cyber } from '../../vehicles/cyber/Cyber'
import { cyberThrusterBurn, cyberThrusterSteer, THRUST_PITCH_ACCEL, THRUST_ROLL_ACCEL, THRUST_RATE_DAMP } from '../../vehicles/cyber/params'
import type { Terrain } from '../../world/Terrain'
import { touchdown } from './groundAir'

const turn = 2 * Math.PI
const clamp = (n: number, limit = 1) => Math.max(-limit, Math.min(limit, n))
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))

/** The truck damps only an axis with an active nozzle. Brake that axis
 * before reaching the horizon, then let go once it has settled. */
function command(error: number, rate: number, authority: number) {
  const want = clamp(4 * error, Math.sqrt(1.55 * authority * Math.abs(error)))
  return -clamp((THRUST_RATE_DAMP * want + 6 * (want - rate)) / authority)
}

/** Take over only after a real departure from a crest. The same Space,
 * W/S and A/D controls operate the player's truck and its fuel tank. */
export function createCyberAirPilot(vehicle: Vehicle, terrain: Terrain, slot: number) {
  const truck = vehicle as Cyber
  let grounded = 0, age = 0, cooldown = 0, launches = slot
  let trick: 'pitch' | 'roll' | null = null
  let turning = false, direction = 1, angle = 0, last = 0
  let flying = false
  function reset() {
    grounded = age = 0
    flying = turning = false
    trick = null
  }
  return {
    get flying() { return flying },
    step(dt: number, input: InputState, free: boolean) {
      cooldown = Math.max(0, cooldown - dt)
      const steer = cyberThrusterSteer.value
      if (!free || !truck.botDriven || truck.isLocal || !truck.hasThrusters || truck.zorbed ||
        truck.liquidState.hullWet > 0 || truck.liquidState.hull.mean > 0 || steer <= 0 || truck.thrusterFuel <= 0) {
        reset()
        return false
      }
      if (truck.wheelsGrounded > 0) {
        if (age > 0) reset()
        grounded += dt
        return false
      }

      const p = truck.state.translation(), v = truck.state.linvel()
      const { x, y, z, w } = truck.state.rotation()
      const up = 1 - 2 * (x * x + z * z)
      const nose = 2 * (w * x - y * z), right = 2 * (x * y + w * z)
      const speed = Math.hypot(v.x, v.z)
      const clearance = truck.restHeight()
      const height = p.y - terrain.heightAt(p.x, p.z) - clearance
      const gravity = -truck.worldGravityY
      age += dt
      // Ignore a momentary loss of contact at a seam. A ramp sends us up,
      // a ridge or canyon sends the ground ahead down.
      if (age < 0.10 || gravity <= 0) return false
      if (!flying) {
        if (height < 0.35 && !truck.thrusterAirborne) return false
        flying = true
        const ahead = terrain.heightAt(p.x + v.x * 0.6, p.z + v.z * 0.6)
        const crest = v.y > 1.4 || p.y - clearance - ahead > 3
        if (grounded > 0.24 && !cooldown && speed > 8 && crest && up > 0.91 && steer >= 0.7 &&
          truck.thrusterFuel * cyberThrusterBurn.value > 2.5 && !terrain.liquidKindAt?.(p.x, p.z)) {
          trick = launches % 2 ? 'roll' : 'pitch'
          direction = launches % 4 < 2 ? 1 : -1
        }
      }
      // Release the pedals before asking for a new pitch, as a driver must.
      input.x = input.y = input.w = input.z = 0
      input.special = input.brakes = false
      const a = truck.state.angvel()
      const pitchRate = a.x * (1 - 2 * (y * y + z * z)) + a.y * right + a.z * 2 * (x * z - w * y)
      const rollRate = a.x * 2 * (x * z + w * y) - a.y * nose + a.z * (1 - 2 * (x * x + y * y))
      const pitch = Math.atan2(nose, up), roll = Math.atan2(right, up)
      const pitchAccel = THRUST_PITCH_ACCEL * steer, rollAccel = THRUST_ROLL_ACCEL * steer
      if (trick && !turning) {
        // Add height with belly jets while upright. Reject a rising landing,
        // water or a short arc before committing to a full rotation.
        if (age < 1.85 && up > 0.88 && v.y < 1.9 * gravity && v.y > -4 && height < 25) {
          // Space starts the lift near the lip. Once clear, Shift allows
          // pitch corrections without diverting the gas into forward boost.
          if (truck.thrusterAirborne) {
            input.brakes = true
            input.y = command(-pitch, pitchRate, pitchAccel)
          } else input.special = true
          input.x = command(-roll, rollRate, rollAccel)
          return true
        }
        const time = touchdown(terrain, p, v, gravity, clearance)
        const needed = (trick === 'pitch' ? 2.35 : 1.8) / steer + 0.85
        const landing = Math.min(5, time)
        const tx = p.x + v.x * landing, tz = p.z + v.z * landing
        const slope = terrain.heightAt(tx + v.x * 0.1, tz + v.z * 0.1) - terrain.heightAt(tx - v.x * 0.1, tz - v.z * 0.1)
        if (truck.thrusterAirborne && time > needed && up > 0.84 && Math.abs(slope) < 0.09 * speed &&
          !terrain.liquidKindAt?.(tx, tz) && truck.thrusterFuel * cyberThrusterBurn.value > 1) {
          turning = true
          angle = last = trick === 'pitch' ? pitch : roll
          launches++
          cooldown = 10 + slot % 5
        } else trick = null
      }
      if (!truck.thrusterAirborne) return true
      let pitchError = -pitch, rollError = -roll
      if (turning) {
        const now = trick === 'pitch' ? pitch : roll
        angle += wrap(now - last)
        last = now
        const remaining = direction * turn - angle
        if (Math.abs(remaining) < 0.16 || (v.y < 0 && height < 5)) { turning = false; trick = null }
        else if (trick === 'pitch') {
          pitchError = remaining
          rollError = -Math.asin(clamp(right))
        } else {
          rollError = remaining
          pitchError = -Math.asin(clamp(nose))
        }
      }
      input.y = command(pitchError, pitchRate, pitchAccel)
      input.x = command(rollError, rollRate, rollAccel)
      // Use the truck's landing flare only once level, never through an inversion.
      if (!turning && up > 0.98 && height < 14 && v.y < -7 && Math.abs(input.y) < 0.15) {
        input.special = true
        input.y = 0
      }
      return true
    },
  }
}
