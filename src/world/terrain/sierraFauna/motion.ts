export type DeerKind = 'buck' | 'doe' | 'fawn'
type Ground = (x: number, z: number) => number
type Clearance = (x: number, z: number, radius: number) => boolean

export interface DeerHoof {
  x: number
  y: number
  z: number
  yaw: number
  nx: number
  ny: number
  nz: number
  stance: 0 | 1
}

/** World metres and radians. Hooves are fore +Z, fore -Z, hind +Z, hind -Z. */
export interface DeerPose {
  x: number
  y: number
  z: number
  yaw: number
  speed: number
  feed: number
  bodyLift: number
  pitch: number
  roll: number
  hooves: readonly [DeerHoof, DeerHoof, DeerHoof, DeerHoof]
}

export const SIERRA_DEER_SCALE: Readonly<Record<DeerKind, number>> = { buck: 1.01, doe: .91, fawn: .57 }
const KINDS = ['buck', 'doe', 'fawn'] as const
const MEADOW_X = 9, MEADOW_Z = 3, MEADOW_RADIUS = 4.8
const TAU = 2 * Math.PI
const LIFT_DISTANCE = .22
const HIP_Y = .822, ANKLE = .054
const mod = (x: number, d: number) => ((x % d) + d) % d
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))
const mix = (a: number, b: number, t: number) => a + (b - a) * t
const ease = (t: number) => t * t * (3 - 2 * t)
const angle = (a: number, b: number, t: number) => a + (mod(b - a + Math.PI, TAU) - Math.PI) * t

const LEGS = [
  [.396, .119, .34, .075, .390, .407, 55],
  [.296, -.119, .34, -.075, .390, .407, 55],
  [-.350, .128, -.356, .080, .412, .416, 70],
  [-.450, -.128, -.356, -.080, .412, .416, 70],
].map(([footX, footZ, hipX, hipZ, upper, lower, flex]) => ({
  footX, footZ, hipX, hipZ,
  far: upper + lower - .004,
  nearSquared: upper ** 2 + lower ** 2 + 2 * upper * lower * Math.cos(flex * Math.PI / 180),
}))
const SWING_PHASES = [.04, .54, .77, .29]

// Disjoint lateral bands, including body clearance: 1.28, 1.30 and .92 m
// half widths. Two straight passes on each track are longer than the turns.
const HERD = {
  buck: { lane: -2.65, half: 1.45, turn: .52, bound: .76, speed: .57, rest: 8 },
  doe: { lane: 0, half: 1.95, turn: .60, bound: .70, speed: .48, rest: 12 },
  fawn: { lane: 2.42, half: 1.62, turn: .44, bound: .48, speed: .44, rest: 6 },
}
type Track = typeof HERD[DeerKind] & {
  scale: number
  shift: number
  length: number
  stride: number
  cycles: number
  epoch: number
  moving: boolean
}
type Seat = { x: number; z: number; yaw: number }

function seedUnit(seed: number, salt: number) {
  const h = Math.imul(seed ^ salt, 0x45d9f3b)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

function trackAt(track: Track, distance: number, out: Seat): void {
  const { half, turn } = track
  const straight = 2 * half, bend = Math.PI * turn
  let d = mod(distance, track.length)
  let x: number, z: number, yaw: number
  if (d < straight) {
    x = -half + d; z = -turn; yaw = 0
  } else if ((d -= straight) < bend) {
    const a = d / turn
    x = half + turn * Math.sin(a); z = -turn * Math.cos(a); yaw = -a
  } else if ((d -= bend) < straight) {
    x = half - d; z = turn; yaw = -Math.PI
  } else {
    const a = (d - straight) / turn
    x = -half - turn * Math.sin(a); z = turn * Math.cos(a); yaw = -Math.PI - a
  }
  out.x = MEADOW_X + track.shift + x
  out.z = MEADOW_Z + track.lane + z
  out.yaw = yaw
}

function touchdown(track: Track, cycle: number, phase: number): number {
  // Each leg starts and finishes at its neutral parked anchor.
  if (cycle < 0 || !track.moving) return 0
  if (cycle >= track.cycles - 1) return track.length
  return (cycle + phase + .61) * track.stride
}

function anchor(track: Track, distance: number, index: number, out: Seat): void {
  trackAt(track, distance, out)
  const { footX, footZ } = LEGS[index]
  const c = Math.cos(out.yaw), s = Math.sin(out.yaw)
  out.x += track.scale * (footX * c + footZ * s)
  out.z += track.scale * (footZ * c - footX * s)
}

function makeHoof(): DeerHoof {
  return { x: 0, y: 0, z: 0, yaw: 0, nx: 0, ny: 1, nz: 0, stance: 1 }
}

export function createSierraDeerPose(): DeerPose {
  return {
    x: 0, y: 0, z: 0, yaw: 0, speed: 0, feed: 0, bodyLift: 0, pitch: 0, roll: 0,
    hooves: [makeHoof(), makeHoof(), makeHoof(), makeHoof()],
  }
}

/** Sample using dayNow seconds. A clearance callback checks the whole closed
 * disk against static obstacles. Rebuild the plan when terrain is adopted. */
export function createSierraDeerMotion({ seed, ground, isClear }: {
  seed: number
  ground: Ground
  isClear?: Clearance
}) {
  const root = { x: 0, z: 0, yaw: 0 }, a = { ...root }, b = { ...root }
  const validation = createSierraDeerPose()
  const plans: Partial<Record<DeerKind, { walk?: Track; park: Track }>> = {}
  const clear = (x: number, z: number, radius: number) =>
    Math.hypot(x - MEADOW_X, z - MEADOW_Z) + radius <= MEADOW_RADIUS && (isClear?.(x, z, radius) ?? true)

  function sole(x: number, z: number, yaw: number, scale: number, out: DeerHoof, margin: number): boolean {
    if (!clear(x, z, .09 * scale + margin)) return false
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const front = .065 * scale, back = .018 * scale, toe = .017 * scale, side = .028 * scale
    const center = ground(x, z)
    const leftToe = ground(x + c * front + s * toe, z - s * front + c * toe)
    const rightToe = ground(x + c * front - s * toe, z - s * front - c * toe)
    const heel = ground(x - c * back, z + s * back)
    const left = ground(x + s * side, z + c * side)
    const right = ground(x - s * side, z - c * side)
    if (!(Math.min(center, leftToe, rightToe, heel, left, right) > .05)) return false
    const along = ((leftToe + rightToe) * .5 - heel) / (front + back)
    const across = (left - right) / (2 * side)
    const upper = Math.max(center, heel + along * back, left - across * side, right + across * side,
      leftToe - along * front - across * toe, rightToe - along * front + across * toe)
    const lower = Math.min(center, heel + along * back, left - across * side, right + across * side,
      leftToe - along * front - across * toe, rightToe - along * front + across * toe)
    if (!(upper - lower <= .008 * scale && Math.hypot(along, across) <= .40)) return false
    const inv = 1 / Math.hypot(along, 1, across)
    out.y = upper
    out.nx = (-along * c - across * s) * inv
    out.ny = inv
    out.nz = (along * s - across * c) * inv
    return true
  }

  function sampleDistance(track: Track, distance: number, pose: DeerPose, margin = 0): boolean {
    trackAt(track, distance, root)
    pose.x = root.x; pose.z = root.z; pose.y = ground(root.x, root.z); pose.yaw = root.yaw
    pose.pitch = 0; pose.roll = 0
    if (!(pose.y > .05 && Number.isFinite(pose.y)) || !clear(pose.x, pose.z, track.bound + margin)) return false
    const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw), phaseDistance = distance / track.stride
    let low = -.045, high = .030
    for (let i = 0; i < 4; i++) {
      const hoof = pose.hooves[i], phase = SWING_PHASES[i], cycle = Math.floor(phaseDistance - phase)
      const progress = phaseDistance - (cycle + phase)
      const swinging = track.moving && cycle >= 0 && cycle < track.cycles && progress < LIFT_DISTANCE
      anchor(track, touchdown(track, cycle, phase), i, b)
      hoof.x = b.x; hoof.z = b.z; hoof.yaw = b.yaw; hoof.stance = 1
      let lift = 0
      if (swinging) {
        anchor(track, touchdown(track, cycle - 1, phase), i, a)
        const u = ease(clamp(progress / LIFT_DISTANCE, 0, 1))
        hoof.x = mix(a.x, b.x, u); hoof.z = mix(a.z, b.z, u)
        hoof.yaw = angle(a.yaw, b.yaw, u); hoof.stance = 0
        lift = .070 * track.scale * Math.sin(Math.PI * u)
      }
      if (!sole(hoof.x, hoof.z, hoof.yaw, track.scale, hoof, margin)) return false
      hoof.y += lift
      const leg = LEGS[i]
      const hipX = pose.x + track.scale * (leg.hipX * c + leg.hipZ * s)
      const hipZ = pose.z + track.scale * (leg.hipZ * c - leg.hipX * s)
      const dx = (hipX - hoof.x) / track.scale - ANKLE * hoof.nx
      const dz = (hipZ - hoof.z) / track.scale - ANKLE * hoof.nz
      const horizontal = dx * dx + dz * dz
      const reach = leg.far - (margin > 0 ? .003 : 0)
      if (horizontal >= reach * reach) return false
      const dy = (pose.y - hoof.y) / track.scale + HIP_Y - ANKLE * hoof.ny
      low = Math.max(low, Math.sqrt(Math.max(0, leg.nearSquared - horizontal)) - dy)
      high = Math.min(high, Math.sqrt(reach * reach - horizontal) - dy)
      if (low > high) return false
    }
    pose.bodyLift = clamp(0, low, high) * track.scale
    return true
  }

  function preflight(track: Track): boolean {
    // Cheap centreline rejection avoids paying for hooves at blocked sites.
    const segments = Math.ceil(track.length / .20)
    for (let j = 0; j <= segments; j++) {
      trackAt(track, track.length * j / segments, root)
      if (!(ground(root.x, root.z) > .05) || !clear(root.x, root.z, track.bound + .10)) return false
    }
    // Check the gait events explicitly, including the lift apex and the
    // long extensions near the ends of stance. Clearance has headroom
    // between calls. This is a sampled check, not a continuous obstacle sweep.
    for (let k = 0; k < track.cycles; k++) {
      for (const phase of SWING_PHASES) {
        for (const offset of [0, .055, .11, .165, .22]) {
          if (!sampleDistance(track, (k + phase + offset) * track.stride, validation, .028)) return false
        }
      }
    }
    return sampleDistance(track, 0, validation, .028) && sampleDistance(track, track.length, validation, .028)
  }

  for (const [i, kind] of KINDS.entries()) {
    const shape = HERD[kind], scale = SIERRA_DEER_SCALE[kind]
    const length = 4 * shape.half + TAU * shape.turn
    const epoch = seedUnit(seed, 1187 + i * 131) * 17
    const initialShift = (seedUnit(seed, 941 + i * 89) - .5) * .20
    let park: Track | undefined, walk: Track | undefined
    for (const shift of [initialShift, initialShift - .17, initialShift + .17, -.39, .39]) {
      const parked = { ...shape, scale, shift, length, epoch, stride: length, cycles: 1, moving: false }
      if (!sampleDistance(parked, 0, validation)) continue
      park ??= parked
      for (const step of [.28, .23, .19]) {
        const cycles = Math.ceil(length / (step * scale))
        const track = { ...parked, cycles, stride: length / cycles, moving: true }
        if (preflight(track)) {
          park = parked
          walk = track
          break
        }
      }
      if (walk) break
    }
    if (park) plans[kind] = { walk, park }
  }

  return {
    /** False means no safe park exists. Keep the renderer's verified static
     * placement, if any, and do not consume the partially written pose. */
    sample(kind: DeerKind, seconds: number, out: DeerPose): boolean {
      const plan = plans[kind]
      if (!plan || !Number.isFinite(seconds)) return false
      const track = plan.walk
      if (track) {
        const ramp = 1.25, duration = track.length / track.speed + ramp
        const time = mod(seconds + track.epoch, duration + track.rest)
        let distance = track.length, speed = 0
        if (time < ramp) {
          distance = track.speed * time * time / (2 * ramp)
          speed = track.speed * time / ramp
        } else if (time < duration - ramp) {
          distance = track.speed * (time - ramp * .5)
          speed = track.speed
        } else if (time < duration) {
          const left = duration - time
          distance = track.length - track.speed * left * left / (2 * ramp)
          speed = track.speed * left / ramp
        }
        if (sampleDistance(track, distance, out)) {
          out.speed = speed
          const rest = time - duration
          out.feed = ease(clamp(Math.min(rest, track.rest - rest) / 1.3, 0, 1))
          return true
        }
      }
      if (!sampleDistance(plan.park, 0, out)) return false
      out.speed = 0
      const time = mod(seconds + plan.park.epoch, plan.park.rest)
      out.feed = ease(clamp(Math.min(time, plan.park.rest - time) / 1.3, 0, 1))
      return true
    },
  }
}
