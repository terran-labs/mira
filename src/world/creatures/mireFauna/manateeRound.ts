import { MathUtils, Vector3, type Object3D } from 'three/webgpu'
import { wrapDelta, wrapDistance } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { bowAround, hull } from '../../water/swimClearance'
import type { Ground } from '../worldFauna/sculpt'
import { CHEST, lengths, type Manatee } from './manateeBody'
import { POOL_RADIUS, type ManateePool } from './manateeSite'

const { sin, cos, atan2, PI, hypot, min, max } = Math
const { smoothstep, lerp } = MathUtils
const tau = 2 * PI
export const CIRCUIT = 96
/** Metres per second at the chest, including a turn around a visitor. */
export const SWIM_SPEED = 1.35
// A silhouette on the bank can draw a glance. Only a neighbour in
// the water, much closer, invites the adult to swim over.
export const NOTICE = 36
export const VISIT_RANGE = 12
/** Real-time underwater clearance predicate: true when a body of `radius` centred at `(worldX, worldZ)` clears walls, cliffs, rocks, caves, and shallows (#1729). */
export type WaterObstacleCheck = (worldX: number, worldZ: number, radius: number) => boolean
export interface Visit {
  x: number
  z: number
  start: number
  end: number
  who: number
}

export function swimmer() {
  return { x: 0, z: 0, hx: 0, hz: 0, graze: 0, breath: 0, roll: 0, shelter: 0, look: 0, beat: 0,
    last: -Infinity, step: 0, previousX: 0, previousZ: 0, clear: true, glance: 0 }
}
type Stroke = ReturnType<typeof swimmer>
const bout = (t: number, a: number, b: number, ramp: number) =>
  smoothstep(t, a, a + ramp) * (1 - smoothstep(t, b - ramp, b))

export { hull }

const byId = (a: WorldPerson, b: WorldPerson) => a.id - b.id
export function poolTraffic(home: ManateePool, vehicles: readonly WorldPerson[], traffic: WorldPerson[]) {
  traffic.length = 0
  for (const v of vehicles) {
    if (wrapDistance(home.x, home.z, v.x, v.z, home.size) < NOTICE + POOL_RADIUS) traffic.push(v)
  }
  if (traffic.length > 1) traffic.sort(byId)
  return traffic
}

// A radial correction against a second boat can put the calf right back
// inside the first. The nearest free point lies on a circle, or where two
// circles meet. Include the edge of the surveyed bed in that search.
function freeEdge(p: Stroke, home: ManateePool, boats: readonly WorldPerson[], reach: number, budget: number, solidClear?: WaterObstacleCheck) {
  const limit = POOL_RADIUS - reach
  const circles = [{ x: 0, z: 0, r: limit }]
  // Clipping to a hull after limiting the stroke can spend the distance
  // twice. Intersect the reachable disc with the bed and the clear water.
  if (budget < Infinity) circles.push({ x: p.previousX, z: p.previousZ, r: budget })
  const boatsFrom = circles.length
  for (const v of boats) {
    if (v.y > home.water + 3) continue
    circles.push({ x: wrapDelta(home.x, v.x, home.size), z: wrapDelta(home.z, v.z, home.size),
      r: hull(v) + reach + .04 })
  }
  const x = p.x, z = p.z
  let best = Infinity
  function tryPoint(a: number, b: number) {
    const distance = (a - x) ** 2 + (b - z) ** 2
    if (distance >= best || hypot(a, b) > limit + 1e-6) return
    if (hypot(a - p.previousX, b - p.previousZ) > budget + 1e-7) return
    for (let i = boatsFrom; i < circles.length; i++) {
      const c = circles[i]
      if (hypot(a - c.x, b - c.z) < c.r - 1e-6) return
    }
    if (solidClear && !solidClear(home.x + a, home.z + b, reach)) return
    best = distance
    p.x = a
    p.z = b
  }
  for (let i = 0; i < circles.length; i++) {
    const a = circles[i], angle = atan2(z - a.z, x - a.x)
    tryPoint(a.x + a.r * cos(angle), a.z + a.r * sin(angle))
    for (let j = 0; j < i; j++) {
      const b = circles[j], dx = b.x - a.x, dz = b.z - a.z, d = hypot(dx, dz)
      if (!d || d > a.r + b.r || d < Math.abs(a.r - b.r)) continue
      const u = (d * d + a.r * a.r - b.r * b.r) / (2 * d)
      const v = Math.sqrt(max(0, a.r * a.r - u * u))
      tryPoint(a.x + (dx * u - dz * v) / d, a.z + (dz * u + dx * v) / d)
      tryPoint(a.x + (dx * u + dz * v) / d, a.z + (dz * u - dx * v) / d)
    }
  }
  // When an underwater wall, boulder, or ledge blocks the outer edge, probe clear water within budget (#1729).
  if (solidClear && !Number.isFinite(best)) {
    if (budget < Infinity) {
      const aimA = atan2(z - p.previousZ, x - p.previousX)
      const radii = [budget * 0.99, budget * 0.72, budget * 0.45, budget * 0.2]
      for (const r of radii) {
        if (r <= 1e-6) continue
        for (let k = 0; k < 32; k++) {
          const a = aimA + (k * tau) / 32
          tryPoint(p.previousX + r * cos(a), p.previousZ + r * sin(a))
        }
        if (Number.isFinite(best)) break
      }
      if (!Number.isFinite(best)) tryPoint(p.previousX, p.previousZ)
    } else {
      const baseR = hypot(x, z)
      const baseA = atan2(z, x)
      for (let ring = 0.4; ring <= 5.2; ring += 0.45) {
        for (let k = 0; k < 24; k++) {
          const a = baseA + (k * tau) / 24
          tryPoint(x + ring * cos(a), z + ring * sin(a))
        }
        if (Number.isFinite(best)) break
      }
      if (!Number.isFinite(best) && baseR > 1e-4) {
        for (let s = 0.95; s >= 0; s -= 0.05) {
          tryPoint(x * s, z * s)
          if (Number.isFinite(best)) break
        }
      }
    }
  }
  return Number.isFinite(best)
}

/** Take the inshore arc on every client, including one that just joined.
 * In coordinates along and across a hull, -r + across² / (2r) lies
 * outside the entire disc. That gives the detour a rounded shoulder and
 * avoids choosing a different side when the vehicle has drifted a little.
 * Mother and calf take the same arc around their combined outline. */
function pass(p: Stroke, home: ManateePool, vehicles: readonly WorldPerson[], pair: boolean, reach: number, now: number, solidClear?: WaterObstacleCheck) {
  const dt = now - p.last
  // Seconds since the last stroke, or 0 for a swimmer who has only just been placed.
  p.step = dt > 0 && dt < 1 ? dt : 0
  for (const v of vehicles) {
    // Make room while an approaching hull is still overhead. At three
    // metres the whole lane must already be clear for landing.
    const weight = 1 - smoothstep(v.y - home.water, 3, 18)
    if (!weight) continue
    const x = wrapDelta(home.x, v.x, home.size), z = wrapDelta(home.z, v.z, home.size)
    const keep = hull(v) + reach + .08
    const d = hypot(x, z)
    if (d > 11 + keep) continue
    // Work in the hull's radial frame. Interpolating its azimuth
    // would turn +pi and -pi into two different detours. A boat well
    // inside the swimming ring leaves the circuit itself unchanged.
    const inner = 7 - .35 + (pair ? .25 : 0)
    // Overlapping envelopes may leave no passage between the boats.
    // Project along their common radial direction on BOTH sides of the
    // inner ring. The radius affects the strength, never the bearing.
    let rx = x, rz = z, overlap = 0
    if (vehicles.length > 1) for (const u of vehicles) {
      if (u === v || u.y > home.water + 18) continue
      const ux = wrapDelta(home.x, u.x, home.size), uz = wrapDelta(home.z, u.z, home.size)
      const gap = hypot(ux - x, uz - z) - keep - hull(u) - reach - .08
      const together = (1 - smoothstep(gap, 0, 1)) * (1 - smoothstep(u.y - home.water, 3, 18))
      rx += together * ux
      rz += together * uz
      overlap = max(overlap, together)
    }
    const pressure = max(overlap, smoothstep(d + keep, inner - 1.5, inner))
    if (!pressure) continue
    const radial = hypot(rx, rz)
    const nx = radial ? rx / radial : 1, nz = radial ? rz / radial : 0
    const along = (p.x - x) * nx + (p.z - z) * nz
    const across = (p.z - z) * nx - (p.x - x) * nz
    const move = weight * pressure * bowAround(along, across, keep)
    p.x -= move * nx
    p.z -= move * nz
  }
  // If a second vehicle narrows the lane, follow the nearest free
  // edge instead of snapping to the other side of either obstacle.
  let budget = Infinity
  if (p.step) {
    const step = hypot(p.x - p.previousX, p.z - p.previousZ)
    // Reserve part of the stroke for rising. Both swimmers spend the
    // same allowance on the calf moving under the flipper. Outside
    // those seconds only the rotation of the pair costs them speed.
    const phase = (now + home.phase) % CIRCUIT
    const slip = pair ? .97 * Math.abs(bout(phase, 3, 37, 6) - bout(phase - dt, 3, 37, 6)) : 0
    const orbit = pair ? (1.39 + .16) * tau / CIRCUIT : 0
    budget = max(0, dt * (.9 * SWIM_SPEED - orbit) - slip)
    if (step > budget) {
      p.x = lerp(p.previousX, p.x, budget / step)
      p.z = lerp(p.previousZ, p.z, budget / step)
    }
  }
  p.clear = hypot(p.x, p.z) <= POOL_RADIUS - reach && (!solidClear || solidClear(home.x + p.x, home.z + p.z, reach))
  for (const v of vehicles) {
    if (v.y > home.water + 3) continue
    const dx = p.x - wrapDelta(home.x, v.x, home.size), dz = p.z - wrapDelta(home.z, v.z, home.size)
    if (hypot(dx, dz) < hull(v) + reach + .04) { p.clear = false; break }
  }
  if (!p.clear && !freeEdge(p, home, vehicles, reach, budget, solidClear)) {
    p.last = -Infinity
    return
  }
  p.clear = true
  p.previousX = p.x
  p.previousZ = p.z
  p.last = now
}

/** All clocks are room seconds. The mother makes room before the calf
 * slips in, then keeps that flipper high until the calf is clear again. */
export function swim(p: Stroke, home: ManateePool, age: number, now: number,
  vehicles: readonly WorldPerson[], visit?: Visit, solidClear?: WaterObstacleCheck) {
  const calf = age === 3, pair = calf || age === 0
  const t = (now + home.phase + (pair ? 0 : age * 32)) % CIRCUIT
  const a = tau * t / CIRCUIT
  const c = cos(a), s = sin(a)
  const sheltered = bout(t, 3, 37, 6)
  const side = calf ? lerp(1.56, .59, sheltered) : 0
  const forward = calf ? .36 + .08 * sin(2 * a) : 0
  const r = 7 + .35 * cos(2 * a) + (pair ? .25 : 0)
  p.x = r * c
  p.z = r * s
  p.hx = -s
  p.hz = c
  p.beat = tau * ((now + home.phase) % CIRCUIT) / CIRCUIT * (calf ? 28 : 20) + age
  p.shelter = pair ? bout(t, 0, 40, 5) : 0
  p.breath = bout(t, 38, 58, 8)
  // Twelve seconds down and up, so that a deep pool leaves them time to reach the bed.
  p.graze = bout(t, 59, 96, 12)
  p.roll = !pair ? tau * smoothstep(t, 7, 26) : 0
  p.look = 0
  if (age === 1 && visit) {
    // A recorded visitor gives the adult a destination, never a new clock.
    const w = bout(now, visit.start, visit.end, 11)
    const x = wrapDelta(home.x, visit.x, home.size), z = wrapDelta(home.z, visit.z, home.size)
    const startAngle = tau * ((visit.start + home.phase + 32) % CIRCUIT) / CIRCUIT
    const dx = x - 7 * cos(startAngle), dz = z - 7 * sin(startAngle)
    const d = hypot(dx, dz) || 1
    const tx = x - dx / d * 4.6, tz = z - dz / d * 4.6
    const k = min(1, 9 / (hypot(tx, tz) || 1))
    p.x = lerp(p.x, tx * k, w)
    p.z = lerp(p.z, tz * k, w)
    // Unwrap about the heading at departure so looking round never
    // changes sides while the animal is holding its gaze.
    const h = startAngle + PI / 2
    const turn = atan2(dz, dx) - h
    const angle = lerp(h + (now - visit.start) * tau / CIRCUIT, h + atan2(sin(turn), cos(turn)), w)
    p.hx = cos(angle)
    p.hz = sin(angle)
    p.look = w
    p.graze *= 1 - w
    p.breath *= 1 - w
    // The animal finishes rolling before an invitation is made.
  }
  pass(p, home, vehicles, pair, pair ? 2.19 : 1.91 * lengths[age] / lengths[0], now, solidClear)
  if (pair) {
    p.x += (side - .25) * c - forward * s
    p.z += (side - .25) * s + forward * c
  }
  let turn = 0
  for (const v of vehicles) {
    const dx = wrapDelta(home.x + p.x, v.x, home.size), dz = wrapDelta(home.z + p.z, v.z, home.size)
    const d = hypot(dx, dz, v.y - home.water)
    if (d < NOTICE) turn += (dx * p.hz - dz * p.hx) / max(d, 1) * (1 - smoothstep(d, 12, NOTICE))
  }
  p.glance = .18 * Math.tanh(turn) * (1 - p.graze) * (1 - p.look)
  return p
}

const tip = new Vector3()
// A point in the rest skin, after bending but before translating the animal.
// Never read a previous frame's bone matrices to decide whether it can breathe.
function landmark(m: Manatee, bone: Object3D, x: number, y: number, z: number) {
  tip.set(x - CHEST, y, z).sub(bone.userData.rest)
  for (let b = bone; b !== m.root; b = b.parent!) tip.applyQuaternion(b.quaternion).add(b.position)
  return tip.multiplyScalar(m.root.scale.x).applyQuaternion(m.root.quaternion)
}

export function animateManatee(m: Manatee, p: Stroke, home: ManateePool, ground: Ground, water: Ground) {
  const { root, ids: b, age } = m
  const { beat, breath, graze, look } = p
  const k = root.scale.x, calf = age === 3
  const beatSize = 1 - .82 * graze - .45 * look
  const yaw = atan2(p.hz, -p.hx)
  const roll = p.roll + .052 * sin(beat * .5) + .045 * look
  root.rotation.set(roll, yaw, .13 * graze - .14 * breath + .019 * sin(beat), 'YZX')
  b.trunk.rotation.y = .027 * sin(beat - .2)
  b.chest.rotation.set(0, .03 * sin(beat), -.19 * breath + .08 * graze)
  b.shoulder.rotation.z = -.23 * breath + .053 * graze
  b.neck.rotation.set(.04 * cos(beat), .046 * sin(beat * .5) + .12 * look + p.glance, -.32 * breath + .245 * graze - .07 * look)
  b.skull.rotation.z = -.17 * breath + .085 * graze + .038 * graze * sin(2 * beat)
  b.jaw.rotation.z = .12 * graze * (.5 + .5 * sin(2 * beat))
  b.back.rotation.set(.03 * cos(beat), -.043, .065 * beatSize * sin(beat - .6))
  b.loin.rotation.set(0, -.042 + .05 * sin(beat), .098 * beatSize * sin(beat - .95))
  b.stock.rotation.z = .18 * beatSize * sin(beat - 1.55)
  b.wrist.rotation.z = .19 * beatSize * sin(beat - 2.16)
  b.fan.rotation.z = .16 * beatSize * sin(beat - 2.9)
  b.edge.rotation.z = .085 * beatSize * sin(beat - 3.4)
  for (const side of [-1, 1]) {
    const stroke = beat + (side > 0 ? PI : 0)
    const lift = age === 0 && side > 0 ? p.shelter : 0
    const step = .5 + .5 * cos(stroke)
    b['arm'+side].rotation.set(side * lerp(-.12 + .17 * sin(stroke) + graze * (.34 - .22 * step), -.86 + .12 * sin(stroke), lift),
      side * .08 * cos(stroke), lerp(.21 * sin(stroke) - .29 * graze, -.05, lift))
    b['elbow'+side].rotation.set(-side * (.17 * lift + .16 * step), 0, -.13 + .15 * sin(stroke))
    b['palm'+side].rotation.set(-side * .15 * step, 0, -.1 - .27 * graze * sin(stroke))
    b['lip'+side].rotation.y = side * graze * (.12 + .1 * sin(2 * beat + side))
    b['valve'+side].position.y = .030 - .035 - .018 * smoothstep(breath, .95, 1)
  }

  const x = home.x + p.x, z = home.z + p.z
  const nose = landmark(m, b.skull, .052, .017, 0)
  const surface = water(x + nose.x, z + nose.z)
  // A dry cell returns negative infinity. Even a zero blend with it is NaN.
  if (!Number.isFinite(surface)) return false
  const air = surface + .023 * k - nose.y
  const chin = landmark(m, b.jaw, .135, -.28, 0)
  let bed = max(
    ground(x + chin.x, z + chin.z) - chin.y + .065 * k,
    ground(x + nose.x, z + nose.z) - nose.y + .22 * k,
  )
  for (const side of [-1, 1]) {
    const fin = landmark(m, b['palm'+side], 1.12, -.58, side * .61)
    bed = max(bed, ground(x + fin.x, z + fin.z) - fin.y + .035)
    const flank = landmark(m, b.trunk, 1.31, -.42, side * .48)
    bed = max(bed, ground(x + flank.x, z + flank.z) - flank.y + .08 * k)
  }
  const paddle = landmark(m, b.edge, 3.10, -.09, 0)
  bed = max(bed, ground(x + paddle.x, z + paddle.z) - paddle.y + .14 * k)
  const below = max(ground(x, z) + .64 * k, bed)
  const idle = home.water - 1.18 + .08 * sin(beat * .5) + look * .49
  const depth = lerp(lerp(idle, below, graze), air, breath)
  if (!Number.isFinite(depth)) return false
  let y = depth - (calf ? .68 * p.shelter : 0)
  if (p.step) {
    // Going round a boat can take nearly the whole stroke. What is left of it is for rising and sinking (#542).
    const was = root.position, stroke = SWIM_SPEED * p.step
    const left = Math.sqrt(max(0, stroke ** 2 - (p.x - was.x) ** 2 - (p.z - was.z) ** 2))
    y = MathUtils.clamp(y, was.y - left, was.y + left)
  }
  root.position.set(p.x, max(below, y), p.z)
  return true
}
