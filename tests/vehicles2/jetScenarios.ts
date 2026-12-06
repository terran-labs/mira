/**
 * Headless scenarios for the jet, shared by its invariant tests (tests/vehicles2/jet.test.ts) and
 * the handling report (tools/handling-report.ts). Forward is local -Z. Call initPhysics first.
 */
import * as THREE from 'three/webgpu'
import { FIXED_DT } from '../../src/core/physics'
import { Jet, jetNeutralThrottle, jetVectorResponse } from '../../src/vehicles/Jet'
import { harness } from './harness'
import { worldGravity } from '../../shared/params'

type Jetbed = ReturnType<typeof harness>

/** A remote-free jet in a bed with no floor, under the world's gravity, at `altitude`, ready for `fn`. Freed afterwards. */
export function withJet<T>(altitude: number, fn: (v: Jet, h: Jetbed) => T, floor = false): T {
  const h = harness(worldGravity.value, floor)
  const v = new Jet(h.game, h.terrain, new THREE.Vector3(0, altitude, 0))
  v.isLocal = false
  try { return fn(v, h) } finally { v.dispose(); h.world.free() }
}

/** Four seconds of steering followed by two seconds hands off, at the requested physics cadence. */
export function brakeTurn(axis: 'x' | 'w', brakes: boolean, hz: number, flight = false) {
  return withJet(500, (v, h) => {
    const dt = 1 / hz
    h.world.timestep = dt
    v.input.special = flight
    v.input.brakes = brakes
    v.input[axis] = 1
    let minUp = 1
    const step = () => {
      v.fixedUpdate(dt)
      h.world.step()
      v.postPhysics(dt)
      const q = v.body.rotation()
      minUp = Math.min(minUp, 1 - 2 * (q.x * q.x + q.z * q.z))
      return -v.body.angvel().y * 180 / Math.PI
    }
    let rate = 0
    for (let i = 0; i < 4 * hz; i++) rate = step()
    v.input[axis] = 0
    let released = rate, minReleased = rate
    for (let i = 0; i < 2 * hz; i++) {
      released = step()
      minReleased = Math.min(minReleased, released)
    }
    return { rate, minUp, released, minReleased }
  })
}

export const jetSpeed = (v: Jet) => {
  const l = v.body.linvel()
  return Math.hypot(l.x, l.y, l.z)
}

/**
 * Pitch or yaw rate (degrees per second) at 12 m/s in flight mode, under the 20 m/s stall speed
 * where the wings have little authority, with the thrust vectoring slider at `vector`.
 */
export const vectorRate = (axis: 'y' | 'w', vector: number) => {
  const old = jetVectorResponse.value
  jetVectorResponse.value = vector
  try {
    return withJet(500, (v, h) => {
      v.input.special = true; v.input.z = 1
      h.step(v, 2)
      v.body.setLinvel({ x: 0, y: 0, z: -12 }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      v.input[axis] = -1
      h.step(v, 20)
      const w = v.body.angvel()
      return Math.hypot(w.x, w.y, w.z) * 180 / Math.PI
    })
  } finally { jetVectorResponse.value = old }
}

/** Forward speed (m/s) after `steps` fixed steps at full flight thrust from a standstill high up. */
export const flightSpeedAfter = (steps: number) =>
  withJet(500, (v, h) => {
    v.input.special = true; v.input.z = 1
    h.step(v, steps)
    return -v.body.linvel().z
  })

/** Full flight thrust from a standstill for `seconds`, level flight held by zeroing vertical speed: speed every step. */
export const flightSpeedTrace = (seconds = 120) =>
  withJet(3000, (v, h) => {
    v.input.special = true; v.input.z = 1
    const trace: number[] = []
    for (let t = 0; t < seconds; t += FIXED_DT) {
      h.step(v)
      const l = v.body.linvel()
      v.body.setLinvel({ x: l.x, y: 0, z: l.z }, true)
      trace.push(jetSpeed(v))
    }
    return trace
  })

/** Hover mode: vertical speed (m/s) after one second of full lift and of full descend. */
export const hoverClimb = () => {
  const run = (z: number) => withJet(100, (v, h) => { v.input.z = z; h.step(v, Math.round(1 / FIXED_DT)); return v.body.linvel().y })
  return { up: run(1), down: run(-1) }
}

/** Steady flight speed (m/s) at `throttle` held level at `altitude` for `seconds`. */
export const steadyFlightSpeed = (throttle = jetNeutralThrottle.value, altitude = 500, seconds = 45) =>
  withJet(altitude, (v, h) => {
    v.input.special = true; v.input.z = throttle
    for (let t = 0; t < seconds; t += FIXED_DT) {
      h.step(v)
      const l = v.body.linvel()
      v.body.setLinvel({ x: l.x, y: 0, z: l.z }, true)
    }
    return jetSpeed(v)
  })

/** In flight at `speed` m/s and `throttle`, nose pitched up at full input for `seconds`: turn radius v / pitch rate (m). */
export const loopRadius = (speed = 60, seconds = 1, throttle = 1) =>
  withJet(1500, (v, h) => {
    v.input.special = true; v.input.z = throttle
    h.step(v)
    v.body.setLinvel({ x: 0, y: 0, z: -speed }, true)
    v.input.y = -1
    h.step(v, Math.round(seconds / FIXED_DT))
    const w = v.body.angvel(), rate = Math.hypot(w.x, w.y, w.z)
    return rate > 1e-6 ? jetSpeed(v) / rate : Infinity
  })

/**
 * Horizontal turn radius (m) in a sustained banked turn at `bankDeg` with full pitch-up pull.
 * Integrates horizontal distance and heading change after a 0.4 s entry up to 180 deg.
 */
export const bankedTurnRadius = (speed: number, throttle: number, bankDeg = 70, seconds = 5) =>
  withJet(500, (v, h) => {
    v.input.special = true; v.input.z = throttle
    h.step(v)
    const q0 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, -1), bankDeg * Math.PI / 180)
    v.body.setRotation({ x: q0.x, y: q0.y, z: q0.z, w: q0.w }, true)
    v.body.setLinvel({ x: 0, y: 0, z: -speed }, true)
    const worldUp = new THREE.Vector3(0, 1, 0)
    const fwd = new THREE.Vector3(), up = new THREE.Vector3(), levelUp = new THREE.Vector3(), levelRight = new THREE.Vector3()
    const inv = new THREE.Quaternion(), wLoc = new THREE.Vector3(), q = new THREE.Quaternion()
    let hdgPrev = 0, totalHdg = 0, dist = 0, started = false
    const steps = Math.round(seconds / FIXED_DT)
    for (let i = 0; i < steps; i++) {
      const r = v.body.rotation()
      q.set(r.x, r.y, r.z, r.w); inv.copy(q).invert()
      fwd.set(0, 0, -1).applyQuaternion(q)
      up.set(0, 1, 0).applyQuaternion(q)
      levelUp.copy(worldUp).addScaledVector(fwd, -worldUp.dot(fwd)).normalize()
      levelRight.crossVectors(fwd, levelUp).normalize()
      const bank = Math.atan2(up.dot(levelRight), up.dot(levelUp)) * 180 / Math.PI
      const av = v.body.angvel()
      wLoc.set(av.x, av.y, av.z).applyQuaternion(inv)
      v.input.x = THREE.MathUtils.clamp((bankDeg - bank) * 0.04 + wLoc.z * 0.4, -1, 1)
      v.input.y = -1
      h.step(v)
      const t = (i + 1) * FIXED_DT
      const l = v.body.linvel()
      if (t >= 0.4 && Math.abs(totalHdg) < Math.PI) {
        const hdg = Math.atan2(l.x, -l.z)
        if (started) {
          let dh = hdg - hdgPrev
          while (dh > Math.PI) dh -= 2 * Math.PI
          while (dh < -Math.PI) dh += 2 * Math.PI
          totalHdg += dh
          dist += Math.hypot(l.x, l.z) * FIXED_DT
        }
        hdgPrev = hdg; started = true
      }
    }
    return Math.abs(totalHdg) > 0.1 ? dist / Math.abs(totalHdg) : Infinity
  })

/** Flight at `speed` m/s with brakes held and no thrust: metres travelled until under 1 m/s (or after 60 s). */
export const flightBrakeDistance = (speed = 60) =>
  withJet(3000, (v, h) => {
    v.input.special = true
    h.step(v)
    v.body.setLinvel({ x: 0, y: 0, z: -speed }, true)
    v.input.brakes = true
    let d = 0
    for (let t = 0; t < 60 && jetSpeed(v) > 1; t += FIXED_DT) {
      h.step(v)
      const l = v.body.linvel()
      v.body.setLinvel({ x: l.x, y: 0, z: l.z }, true)
      d += Math.hypot(l.x, l.z) * FIXED_DT
    }
    return d
  })

/**
 * Full pull-back held from level flight at `speed` m/s and `throttle`, for up to `seconds`.
 * Angles are in the vertical plane of the start heading (-Z), unwrapped: the flight path's
 * (velocity) and the nose's. loopTime is when the flight path has turned 360 degrees (null if
 * never); pastVertical when the nose has passed 90 degrees up; maxAlpha the most the nose led
 * the flight path (degrees); noseLoop when the nose has turned 360 degrees; loopHeight the height gained or lost at 360 degrees.
 */
export const holdPullBack = (speed: number, throttle: number, seconds = 12, wantTrace = false) =>
  withJet(3000, (v, h) => {
    v.input.special = true; v.input.z = throttle
    h.step(v)
    v.body.setLinvel({ x: 0, y: 0, z: -speed }, true); v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    v.input.y = -1
    const q = new THREE.Quaternion(), nose = new THREE.Vector3()
    const y0 = v.body.translation().y
    let path = 0, pitch = 0, prevPath = 0, prevPitch = 0
    let loopTime: number | null = null, noseLoop: number | null = null, pastVertical: number | null = null, loopHeight: number | null = null
    let maxAlpha = 0, minSpeed = Infinity
    const trace: string[] = []
    const unwrap = (a: number, prev: number) => { let d = a - prev; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return d }
    const steps = Math.round(seconds / FIXED_DT)
    for (let i = 1; i <= steps; i++) {
      h.step(v)
      const t = i * FIXED_DT, l = v.body.linvel(), r = v.body.rotation()
      q.set(r.x, r.y, r.z, r.w); nose.set(0, 0, -1).applyQuaternion(q)
      const s = Math.hypot(l.x, l.y, l.z)
      const pathNow = s > 0.5 ? Math.atan2(l.y, -l.z) : prevPath
      const pitchNow = Math.atan2(nose.y, -nose.z)
      path += unwrap(pathNow, prevPath); pitch += unwrap(pitchNow, prevPitch)
      prevPath = pathNow; prevPitch = pitchNow
      minSpeed = Math.min(minSpeed, s)
      if (s > 0.5) maxAlpha = Math.max(maxAlpha, (pitch - path) * 180 / Math.PI)
      if (pastVertical === null && pitch > Math.PI / 2) pastVertical = t
      if (noseLoop === null && pitch >= 2 * Math.PI) noseLoop = t
      if (loopTime === null && path >= 2 * Math.PI) { loopTime = t; loopHeight = v.body.translation().y - y0 }
      if (wantTrace && i % Math.round(0.25 / FIXED_DT) === 0) {
        trace.push(`t=${t.toFixed(2)} speed=${s.toFixed(1)} path=${(path * 180 / Math.PI).toFixed(0)} nose=${(pitch * 180 / Math.PI).toFixed(0)} alpha=${((pitch - path) * 180 / Math.PI).toFixed(0)} stall=${v.stallFactor.toFixed(2)} dy=${(v.body.translation().y - y0).toFixed(0)}`)
      }
      if (loopTime !== null && !wantTrace) break
    }
    return { loopTime, noseLoop, pastVertical, maxAlpha, minSpeed, loopHeight, trace }
  })
