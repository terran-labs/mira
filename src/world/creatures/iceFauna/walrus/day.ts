import { wrapCoord, wrapDelta } from '../../../../../shared/wrap'
import type { WorldPerson } from '../../../people'
import { ease, sizes } from './body'
import type { Posture } from './pose'
import { LANE, type HaulOut } from './site'

const { sin, cos, PI, hypot, max, min } = Math
export const ROUND = 270
const HALF = ROUND / 2
const HOME = 112 // Last swimmer settles. The next departure is at HALF.
const LAND = 5.15
const toLead = 4.9
const toTurn = 8.95
const swimBack = 7.58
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
  rest: number
  water: number
  ride: number
  reach: number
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
    rest: 1,
    water: 0,
    ride: 0,
    reach: 0,
    phase: 0,
    act: 'rest',
  }
}

type Key = [number, Posture]
const contact: Key[] = [
  [0, 'nest'],
  [6, 'stand'],
  [13, 'settle'],
  // The grounded pose changes while the animal is out in deep water.
  // Depth at the ribs decides how much of that pose is still in use.
  [31, 'settle'],
  [55, 'reach'],
  [79, 'reach'],
  [82, 'plant'],
  [86, 'pull'],
  [92, 'settle'],
  [96, 'stand'],
  [HOME, 'nest'],
]
const step = (phase: number) => 0.5 - 0.5 * cos(phase * PI * 2)
function posture(p: WalrusPlace, t: number, i: number) {
  if (t >= HOME || i === 1) {
    p.from = 'nest'
    p.to = i === 3 ? 'lean' : 'rest'
    // Both shared naps have the same pose. Lean in while the other lane swims.
    p.blend = i === 1 ? step(t / HALF) : step(sat(HALF, HALF + HOME, t))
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
  const away = cow ? 0 : sat(0, 8, t) * (1 - sat(102, HOME, t))
  const shuffle = 1 - sat(13, 24, t) * (1 - sat(72, 85, t))
  const circle = cow ? 0 : sat(39, 58, t)
  const turn = circle + (cow ? 0 : sat(94, 103, t))
  const angle = side * PI * turn
  const rest = (p.rest = cow ? 1 : 1 - away)
  p.warm = cow ? 1 : 1 - sat(11, 24, t) * (1 - sat(90, 233, t))
  p.ride = calf ? sat(26, 35, t) * (1 - sat(64, 72, t)) : 0
  posture(p, t, i)
  // Give the muzzle room to reach and set the tusks before hauling the hips up.
  let u = LAND
  const lip = h.purchase?.[i]?.u ?? 0
  const approach = sat(72, 82, t)
  const across = sat(86, 96, t)
  if (!cow) {
    u -= toLead * sat(6, 16, t) + toTurn * sat(14, 31, t) + 3.7 * sat(30, 43, t)
    // Start the reach out in the lead. On the last length the calf
    // leaves the swim line to put its own hands on the lip beside Mum.
    const slow = 2 * sat(72, 77, t)
    u += 3.7 * sat(55, 67, t) + swimBack * sat(66, 80, t - slow)
    const arrival = LAND - toLead - toTurn + swimBack
    // Bring the chest to the lip. A short paddle can bear weight beside
    // the tusks without stretching to the end of the neck's reach.
    const catchAt = lip - (calf ? 1.04 : 1.285) * scale
    const pull = (calf ? 0.34 : 0.085) * scale
    u += (catchAt - arrival) * approach + pull * sat(82, 86, t) + (LAND - catchAt - pull) * across
  }
  const slide = step(t / 4) * 0.085 * away * shuffle
  u += slide * cos(angle) * (1 - approach + across)
  let v = side * ((bull ? 1.036 : 0.884) * rest + LANE * away)
  // A broad half circle keeps the calf aboard as they turn for shore.
  u -= 1.42 * sin(PI * circle)
  v -= side * 1.34 * (1 - cos(PI * circle)) * (1 - sat(55, 69, t))
  // The middle cow stays planted. Her neighbours make room on their
  // own way out, and the calf leans from the neck instead of sliding.
  if (cow) {
    v = 0
    u += 0.12
  }
  if (calf) {
    const spread = sat(3, 10, t) * (1 - sat(102, 110, t))
    const around = sat(89, 94, t) * (1 - sat(103, 108, t))
    // Swing out of the way before coming in to lean against her side.
    const close = sat(23, 27, t) * sat(74, 70, t)
    v += 0.656 * cos((p.ride * PI) / 2) + 0.56 * spread * (1 - close) + 1.145 * around
    u += 0.12 * (1 - approach + across)
  }
  p.reach = (lip - u) / scale
  p.x = wrapCoord(h.x + u * h.nx - v * h.nz, h.size)
  p.z = wrapCoord(h.z + u * h.nz + v * h.nx, h.size)
  p.yaw = -Math.atan2(h.nz, h.nx) - angle
  const shelf = min(0, h.floor(p.x, p.z))
  // The ribs float 23 cm below the surface, with 57 cm of belly beneath
  // them on the bull. The calf floats sooner on the very same shelf.
  const immersion = 0.23 * scale
  p.water = sat(0, immersion + 0.57 * scale, -shelf)
  const floatY = -immersion + 0.045 * sin(0.8 * t) * p.water
  // When sliding, the grounded pose already raises the ribs off the ice.
  // Reaching and swimming both start with the spine at the root instead.
  const reach = cow ? 0 : sat(31, 55, t) * (1 - sat(72, 80, t))
  const belly = 0.5 * scale
  p.y = h.sea + max(shelf + belly, floatY) - belly * (1 - reach) * (1 - p.water)
  if (calf) {
    const lift = sin((p.ride * PI) / 2)
    p.y += (0.64 - 0.23 * sizes[2] + immersion) * lift
  }
  if (cow || t >= HOME) p.act = 'rest'
  else if (p.ride > 0.5) p.act = 'ride'
  else if (t >= 94) p.act = 'settle'
  else if (t >= 74) p.act = 'haul out'
  else p.act = p.water > 0.5 ? 'swim' : 'shuffle'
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
    home: HaulOut | undefined,
    changed = -Infinity
  const one = place(),
    next = place(),
    before = sizes.map(() => 0)

  // Only warmth distinguishes the two naps. Remember the departing half
  // even if the wait ends while the family is outside the camera.
  function join(h: HaulOut, now: number, halves: number) {
    if (halves % 2) {
      changed = now
      for (let i = 0; i < sizes.length; i++) before[i] = walrusAt(h, i, shown, one).warm
    }
    shown += halves * HALF
  }

  function warmth(i: number, p: WalrusPlace, now: number) {
    return p.warm + (before[i] - p.warm) * (1 - ease(0, 3, now - changed))
  }

  function tick(h: HaulOut, now: number, vehicles: readonly WorldPerson[]) {
    if (previous === now && h === home) return shown
    const lag = max(0, previous - shown)
    const dt = now - previous
    previous = now
    const reset = h !== home || !(dt >= 0 && dt < 1)
    if (reset) {
      home = h
      shown = now
      changed = -Infinity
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
    // Never change the speed of a swim or climb to recover room time.
    const phase = (((shown + h.phase) % HALF) + HALF) % HALF
    if (pace === 1 && lag > 0 && phase >= HOME && phase < HALF - 1) {
      const halves = Math.floor(lag / HALF)
      const remaining = lag - halves * HALF
      if (remaining > 30) {
        // The room will reach this same pose in less than half a round.
        // Sighs and scratches keep running on real time during the wait.
        if (remaining + dt < HALF) return shown
        join(h, now, halves + 1)
        shown = now
      } else {
        if (halves) join(h, now, halves)
        // Two quiet windows can absorb thirty seconds. Stay clear of launch.
        const gain = min(3 * dt * sat(HOME, HOME + 1, phase), HALF - phase - dt)
        shown = remaining <= gain ? now : shown + dt + gain
      }
    } else {
      shown += dt * pace
    }
    return shown
  }
  return Object.assign(tick, { warmth })
}
