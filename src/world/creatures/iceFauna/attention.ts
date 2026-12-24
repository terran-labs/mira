/**
 * How an ice animal takes notice of someone (#1019). The rounds are pure functions of the clock;
 * this is the one thing on top of them that is not, so it is kept as state and always eased: a head
 * turns to a visitor and turns back, a narwhal comes over and goes home. The visitor may leave in one
 * frame (they drove off); the animal may not, so what it was looking at is remembered until its
 * interest has faded.
 */
export interface Attention {
  /** How taken it is with a visitor, 0..1. */
  interest: number
  /** Head turn toward what it looks at, radians. */
  yaw: number
  /** What it faces, on the ground. */
  lookX: number
  lookZ: number
  /** How far it has left its round for (x, z), 0..1. */
  lean: number
  x: number
  z: number
}

export const newAttention = (): Attention => ({ interest: 0, yaw: 0, lookX: 0, lookZ: 0, lean: 0, x: 0, z: 0 })

/** Below this an interest is too faint to see, so a new target may be taken up at once. */
const FAINT = 0.01
/** How far from someone a visiting animal stops, metres. */
const STOP_SHORT = 10

export function forget(a: Attention): void { a.interest = 0; a.lean = 0 }

/** Turn the head toward `want` radians, or with nothing to look at let it come back. */
export function glance(a: Attention, want: number | undefined, dt: number): void {
  if (!(dt > 0)) return
  if (want !== undefined) a.yaw = a.interest < FAINT ? want : a.yaw + (want - a.yaw) * (1 - Math.exp(-dt * 4))
  a.interest += ((want === undefined ? 0 : 1) - a.interest) * (1 - Math.exp(-dt * 1.5))
}

/**
 * Leave a round at (x, z) for someone waiting at `who`, stopping ten metres short and only where
 * `open` allows; go back to it when they leave. Slow both ways: seconds, never a dart.
 */
export function approach(a: Attention, x: number, z: number, who: { x: number; z: number } | undefined,
  open: (x: number, z: number) => boolean, dt: number): void {
  if (!(dt > 0)) return
  const slow = 1 - Math.exp(-dt * 0.3), follow = 1 - Math.exp(-dt * 2)
  let come = 0
  if (who) {
    const seen = a.interest < FAINT ? 1 : follow
    a.lookX += (who.x - a.lookX) * seen; a.lookZ += (who.z - a.lookZ) * seen
    const dx = x - who.x, dz = z - who.z, d = Math.sqrt(dx * dx + dz * dz) || 1
    const tx = who.x + dx / d * STOP_SHORT, tz = who.z + dz / d * STOP_SHORT
    if (d > STOP_SHORT && open(tx, tz)) {
      come = 1
      const taken = a.lean < FAINT ? 1 : follow
      a.x += (tx - a.x) * taken; a.z += (tz - a.z) * taken
    }
  }
  a.interest += ((who ? 1 : 0) - a.interest) * slow
  a.lean += (come - a.lean) * slow
}
