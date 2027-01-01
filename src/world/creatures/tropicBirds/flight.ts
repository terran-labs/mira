/** Where a frigatebird is, metres and metres a second from the middle of its own air (`Shore.sky`). No scene and no pose:
 * the same numbers on every client, from the room's clock and the shared shore. */
export interface Flight {
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  /** The way it faces, radians from +X toward +Z. */
  heading: number
  /** How far it leans into its turn, radians. */
  bank: number
}
const turn = Math.PI * 2
const mod = (v: number, period: number) => ((v % period) + period) % period
const ease = (v: number, a: number, b: number) => { const s = Math.min(1, Math.max(0, (v - a) / (b - a))); return s * s * (3 - 2 * s) }

export const flight = (): Flight => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, heading: 0, bank: 0 })

/** Nobody that flies here leaves this circle, metres. */
export const skySweep = 12
/** The lowest and the highest any of them flies over `Shore.sky`, metres. */
export const skyHeights = [7.5, 13.5] as const

/** How many frigatebirds ride the wind over the shore. */
export const gliders = 3
/** Half the length and half the width of each one's round, metres. */
const ovals = [[10, 6], [11, 6.5], [10.5, 6.2]] as const
/** Seconds a round, the same for all, so that they keep their distance and one is always on its way in. */
const round = 12.6
/** The fastest any of them sinks on its round, metres a second. */
export const sinking = 1.5 * turn / round
/** The most a bird may stand over its round as it comes in, metres: past the top of a picture that looks 18 degrees up. */
export const entryHeight = 45
/** How fast a bird still `over` metres above its round comes down onto it, metres a second, while the round itself rises at
 * `vy`. The two together never sink faster than the round does, and over the last 3 m the bird slows to stop on it. */
export const descent = (over: number, vy: number) => (sinking + vy) * Math.min(1, Math.sqrt(over / 3))
/** How far each leans over on the near half, radians: 35 degrees. Level, a phone sees its wings almost edge on, thinner
 * than one pixel, and the bird turns into a pale stroke. Leaning, it shows the whole dark underside. */
export const lean = .61

/** A slow oval on still wings, long the way `facing` looks (a heading): so the birds mostly come and go before the
 * arrival, with both wings open to the driver, and turn high up at the near end and small at the far one. They
 * follow one another round, and rise a little on the way out. */
export function glide(i: number, t: number, facing: number, out: Flight): Flight {
  const [far, wide] = ovals[i], w = turn / round, a = turn * (mod(t, round) / round + i / gliders)
  const c = Math.cos(a), s = Math.sin(a), fx = -Math.sin(facing), fz = -Math.cos(facing)
  // `n` metres on the way ahead and `m` to its right.
  const set = (n: number, m: number) => [n * fx - m * fz, n * fz + m * fx]
  ;[out.x, out.z] = set(far * c, wide * s)
  ;[out.vx, out.vz] = set(-far * w * s, wide * w * c)
  out.y = 9 + 1.5 * i + 1.5 * c; out.vy = -1.5 * w * s
  out.heading = Math.atan2(out.vz, out.vx)
  // Level on the far half, and all the way over for the third of the round nearest the driver, where one of the three always is.
  out.bank = lean * ease(-c, -.35, .5)
  return out
}
