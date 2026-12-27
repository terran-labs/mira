import { wrapCoord, wrapDelta } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import { ease, sizes } from './body'
import type { Posture } from './pose'
import { LANE, type HaulOut } from './site'

const { sin, cos, PI, hypot, max, min } = Math
export const ROUND = 270
const HALF = ROUND / 2
const LAND = 5.15
const sat = ease
export interface WalrusPlace {
  x: number
  y: number
  z: number
  yaw: number
  from: Posture
  to: Posture
  blend: number
  warm: number
  stroke: number
  rest: number
  water: number
  ride: number
  phase: number
  act: string
}

export function place(): WalrusPlace {
  return {
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    from: 'rest',
    to: 'rest',
    blend: 0,
    warm: 1,
    stroke: 0,
    rest: 1,
    water: 0,
    ride: 0,
    phase: 0,
    act: 'rest',
  }
}

type Key = [number, Posture]
const contact: Key[] = [
  [0, 'nest'],
  [6, 'stand'],
  [13, 'settle'],
  [24, 'swim'],
  [72, 'swim'],
  [79, 'reach'],
  [82, 'plant'],
  [86, 'pull'],
  [92, 'settle'],
  [96, 'stand'],
  [112, 'nest'],
]
const step = (phase: number) => 0.5 - 0.5 * cos(phase * PI * 2)
function posture(p: WalrusPlace, t: number, i: number) {
  if (t >= 112 || i === 1) {
    p.from = 'nest'
    p.to = i === 3 ? 'lean' : 'rest'
    p.blend = i === 1 ? step(t / HALF) : step((t - 112) / (ROUND - 112))
    return
  }
  for (let j = 1; j < contact.length; j++) {
    if (t > contact[j][0]) continue
    p.from = contact[j - 1][1]
    p.to = contact[j][1]
    p.blend = ease(contact[j - 1][0], contact[j][0], t)
    return
  }
}

// The resident cow stays on the ice. Alternating lanes keep her clear
// of the turn on shore. Mother and calf always use a single clock.
export function walrusAt(h: HaulOut, i: number, seconds: number, p: WalrusPlace) {
  const bull = i === 0,
    cow = i === 1,
    calf = i === 3,
    side = bull ? -1 : 1,
    scale = sizes[i]
  const t = (p.phase = (((seconds + h.phase + (i >= 2 ? HALF : 0)) % ROUND) + ROUND) % ROUND)
  const away = cow ? 0 : sat(0, 8, t) * (1 - sat(102, 112, t))
  const afloat = cow ? 0 : sat(13, 24, t) * (1 - sat(72, 85, t))
  const circle = cow ? 0 : sat(39, 58, t)
  const turn = circle + (cow ? 0 : sat(94, 103, t))
  const angle = side * PI * turn
  const rest = (p.rest = cow ? 1 : 1 - away)
  p.warm = cow ? 1 : 1 - sat(11, 24, t) * (1 - sat(90, 233, t))
  p.water = afloat
  p.ride = calf ? sat(26, 35, t) * (1 - sat(64, 72, t)) : 0
  p.stroke = cow ? 0 : sin(1.83 * t) * away * (1 - afloat)
  posture(p, t, i)
  // Give the muzzle room to reach and set the tusks before hauling the hips up.
  let u = LAND
  if (!cow) {
    u -= 4.9 * sat(6, 16, t) + 8.95 * sat(14, 31, t) + 3.7 * sat(30, 43, t)
    u += 3.7 * sat(55, 67, t) + 7.58 * sat(66, 80, t) + 1.6 * sat(82, 86, t) + 4.67 * sat(86, 96, t)
  }
  const slide = step(t / 4) * 0.085 * away * (1 - afloat)
  u += slide * cos(angle)
  let v = side * ((bull ? 1.036 : 0.884) * rest + LANE * away)
  // A broad half circle keeps the calf aboard as they turn for shore.
  u -= 1.42 * sin(PI * circle)
  v -= side * 1.34 * (1 - cos(PI * circle)) * (1 - sat(55, 69, t))
  if (cow) {
    // Follow the departing shoulder a little, then shuffle back for the return.
    const move = (s: number) => sat(1, 7, s) * (1 - sat(92, 103, s))
    v = 0.025 * (move((t + HALF) % ROUND) - move(t))
    // The cow moves lengthways too so her inner wrist is clear.
    u += 0.12 + 0.24 * step(t / HALF)
  }
  if (calf) {
    const spread = sat(3, 10, t) * (1 - sat(102, 110, t))
    const around = sat(89, 94, t) * (1 - sat(103, 108, t))
    // Swing out of the way before coming in to lean against her side.
    const close = sat(23, 27, t) * sat(74, 70, t)
    v += (0.656 + 0.018 * step(t / 15)) * cos((p.ride * PI) / 2) + 0.56 * spread * (1 - close) + 1.145 * around
    u += 0.12 + 0.07 * step(t / 18)
    if (t >= 24 && t <= 72) {
      p.from = 'swim'
      p.to = 'ride'
      p.blend = p.ride
    }
  }
  p.x = wrapCoord(h.x + u * h.nx - v * h.nz, h.size)
  p.z = wrapCoord(h.z + u * h.nz + v * h.nx, h.size)
  p.yaw = -Math.atan2(h.nz, h.nx) - angle
  const shelf = min(0, h.floor(p.x, p.z))
  const glide = 0.045 * sin(0.8 * t) * afloat
  const floatY = -0.23 * scale + glide
  // The bone pose already includes the height of the ribs on dry ice.
  // At the lip let the sloping shelf take the belly before the forefeet set.
  const height = cow ? 0 : sat(13, 24, t) * (1 - sat(82, 86, t))
  p.y = h.sea + max(shelf + 0.5 * scale * height, floatY)
  if (calf) {
    const lift = sin((p.ride * PI) / 2)
    p.y += (0.64 - 0.23 * sizes[2] + 0.23 * scale) * lift
  }
  p.act = cow || t >= 112 ? 'rest' : p.ride > 0.5 ? 'ride' : t < 14 ? 'shuffle' : t < 74 ? 'swim' : t < 94 ? 'haul out' : 'settle'
  return p
}

// Look ahead along the actual track, including the offset of the riding
// calf. The shared phase stops before contact. There is no projection to
// the far side of a parked car and no rush to make up a lost minute.
function space(p: WalrusPlace, scale: number, v: WorldPerson, size: number) {
  const dx = wrapDelta(p.x, v.x, size),
    dz = wrapDelta(p.z, v.z, size)
  const along = dx * cos(p.yaw) - dz * sin(p.yaw)
  return (
    hypot(max(0, Math.abs(along) - 1.28 * scale), dx * sin(p.yaw) + dz * cos(p.yaw)) - 0.8 * scale - (v.hull ?? v.radius ?? 2.6)
  )
}

export function walrusClock() {
  let shown = NaN,
    previous = NaN,
    home: HaulOut | undefined
  const one = place(),
    next = place()
  return (h: HaulOut, now: number, vehicles: readonly WorldPerson[]) => {
    if (previous === now && h === home) return shown
    const dt = now - previous
    previous = now
    const reset = h !== home || !(dt >= 0 && dt < 1)
    if (reset) {
      home = h
      shown = now
      // A guest may arrive with the car already across the lane. Only
      // before the first picture, walk the route back to clear water.
      if (vehicles.length) {
        for (let n = 0; n < ROUND; n++) {
          let occupied = false
          for (const v of vehicles) {
            if (Math.abs(v.y - h.sea) > 3) continue
            for (const i of [0, 2, 3]) {
              if (space(walrusAt(h, i, shown, one), sizes[i], v, h.size) < 0.15) occupied = true
            }
          }
          if (!occupied) break
          shown -= 0.5
        }
      }
    }
    let pace = 1
    for (const v of vehicles) {
      if (Math.abs(v.y - h.sea) > 3 || hypot(wrapDelta(h.x, v.x, h.size), wrapDelta(h.z, v.z, h.size)) > 35) continue
      for (const i of [0, 2, 3]) {
        const gap = space(walrusAt(h, i, shown, one), sizes[i], v, h.size)
        if (gap > 2) continue
        const future = space(walrusAt(h, i, shown + max(dt, 0.05), next), sizes[i], v, h.size)
        if (future < gap) pace = min(pace, sat(0.12, 1.7, gap))
      }
    }
    if (reset) return shown
    // Recover the shared clock only in the quiet part of the round.
    // The swim and climb keep their normal speed after any delay.
    const phase = (((shown + h.phase) % HALF) + HALF) % HALF
    const spare = sat(112, 118, phase) * sat(134, 129, phase)
    const behind = (now - shown - dt) % ROUND
    shown += (dt + spare * min(dt * 2, max(0, behind))) * pace
    return shown
  }
}
