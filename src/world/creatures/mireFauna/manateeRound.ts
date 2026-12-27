import { MathUtils, Vector3, type Object3D } from 'three/webgpu'
import { wrapDelta, wrapDistance } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import type { Ground } from '../worldFauna/sculpt'
import { CHEST, lengths, type Manatee } from './manateeBody'
import type { ManateePool } from './manateeSite'

const { sin, cos, atan2, PI, hypot, min, max } = Math
const { smoothstep, lerp } = MathUtils
const tau = 2 * PI
export const CIRCUIT = 96
export const NOTICE = 12
export interface Visit {
  x: number
  z: number
  start: number
  end: number
  who: number
}

export function swimmer() {
  return { x: 0, z: 0, hx: 0, hz: 0, graze: 0, breath: 0, roll: 0, shelter: 0, look: 0, beat: 0,
    last: -Infinity, previousX: 0, previousZ: 0, outside: new Map<number, boolean>() }
}
type Stroke = ReturnType<typeof swimmer>
const bout = (t: number, a: number, b: number, ramp: number) =>
  smoothstep(t, a, a + ramp) * (1 - smoothstep(t, b - ramp, b))

// A smooth upper bound on the positive part, so the hull is still
// clear while the swimmer starts its turn.
function excess(x: number) {
  return x > 1 ? x : x < -1 ? 0 : .25 * (1 + x) ** 2
}
export function hull(v: WorldPerson) {
  return max(v.hull ?? v.radius ?? 2.6, hypot(v.beam ?? 0, v.long ?? 0))
}

const byId = (a: WorldPerson, b: WorldPerson) => a.id - b.id
export function poolTraffic(home: ManateePool, vehicles: readonly WorldPerson[], traffic: WorldPerson[]) {
  traffic.length = 0
  for (const v of vehicles) {
    if (wrapDistance(home.x, home.z, v.x, v.z, home.size) < 26 && v.y <= home.water + 3) traffic.push(v)
  }
  if (traffic.length > 1) traffic.sort(byId)
  return traffic
}

/** Choose a side when the vehicle comes within reach and keep it until
 * the swimmer is clear. A drifting hull cannot flip a detour mid-stroke.
 * The mother and calf take the same detour around their combined outline. */
function pass(p: Stroke, home: ManateePool, vehicles: readonly WorldPerson[], reach: number, now: number) {
  const dt = now - p.last
  if (dt < 0 || dt > 1) p.outside.clear()
  for (const v of vehicles) {
    if (v.y > home.water + 3) continue
    const x = wrapDelta(home.x, v.x, home.size), z = wrapDelta(home.z, v.z, home.size)
    const keep = hull(v) + reach + .08
    const d = hypot(x, z)
    if (d > 11 + keep) { p.outside.delete(v.id); continue }
    const dx = p.x - x, dz = p.z - z
    const gap = hypot(dx, dz)
    const inward = d ? (dx * x + dz * z) / d + keep : -Infinity
    if (gap > keep + 1 && inward < -1) { p.outside.delete(v.id); continue }
    const outer = p.outside.get(v.id) ?? (d + keep < 9.7)
    p.outside.set(v.id, outer)
    if (outer || !d) {
      const grow = excess(keep - gap) / max(.001, gap)
      p.x += grow * dx
      p.z += grow * dz
    } else {
      const move = excess(inward)
      p.x -= move * x / d
      p.z -= move * z / d
    }
  }
  // If a second vehicle narrows the lane, follow the nearest free
  // edge instead of snapping to the other side of either obstacle.
  if (dt > 0 && dt < 1) {
    const step = hypot(p.x - p.previousX, p.z - p.previousZ)
    if (step > dt * 1.35) {
      p.x = lerp(p.previousX, p.x, dt * 1.35 / step)
      p.z = lerp(p.previousZ, p.z, dt * 1.35 / step)
    }
  }
  for (let i = 0; i < 8; i++) {
    let clear = true
    for (const v of vehicles) {
      if (v.y > home.water + 3) continue
      const dx = p.x - wrapDelta(home.x, v.x, home.size), dz = p.z - wrapDelta(home.z, v.z, home.size)
      const gap = hypot(dx, dz), keep = hull(v) + reach + .04
      if (gap >= keep - .00001) continue
      p.x += (gap ? dx / gap : cos(p.beat)) * (keep - gap)
      p.z += (gap ? dz / gap : sin(p.beat)) * (keep - gap)
      clear = false
    }
    if (clear) break
  }
  if (!vehicles.length) p.outside.clear()
  p.previousX = p.x
  p.previousZ = p.z
  p.last = now
}

/** All clocks are room seconds. The mother makes room before the calf
 * slips in, then keeps that flipper high until the calf is clear again. */
export function swim(p: Stroke, home: ManateePool, age: number, now: number,
  vehicles: readonly WorldPerson[], visit?: Visit) {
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
  p.graze = bout(t, 61, 95, 10)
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
  pass(p, home, vehicles, pair ? 2.19 : 1.91 * lengths[age] / lengths[0], now)
  if (pair) {
    p.x += (side - .25) * c - forward * s
    p.z += (side - .25) * s + forward * c
  }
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
  b.neck.rotation.set(.04 * cos(beat), .046 * sin(beat * .5) + .12 * look, -.32 * breath + .245 * graze - .07 * look)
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
  const nose = landmark(m, b.skull, .087, .034, 0)
  const air = water(x + nose.x, z + nose.z) + .012 * k - nose.y
  const chin = landmark(m, b.jaw, .135, -.28, 0)
  let bed = ground(x + chin.x, z + chin.z) - chin.y + .065 * k
  for (const side of [-1, 1]) {
    const fin = landmark(m, b['palm'+side], 1.12, -.58, side * .61)
    bed = max(bed, ground(x + fin.x, z + fin.z) - fin.y + .015)
  }
  const below = max(ground(x, z) + .64 * k, bed)
  const idle = home.water - 1.18 + .08 * sin(beat * .5) + look * .49
  const depth = lerp(lerp(idle, below, graze), air, breath)
  root.position.set(p.x, max(below, depth - (calf ? .68 * p.shelter : 0)), p.z)
}
