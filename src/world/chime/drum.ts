/**
 * The three little tables are ideal circular membranes held at the rim.
 * Their standing modes are J_m(z r) cos(m theta), where z is a zero of
 * J_m and r is distance from the centre divided by the drum radius.
 * Mix the fourth radial mode with a different angular order per register.
 * All move at the driving frequency. Ash collects where they cancel.
 */
const orders = [0, 3, 4, 7]
const roots = [11.791534439, 6.380161896, 7.588342435, 11.086370019]
const SECOND_J7_ZERO = 14.821268727

/** J_m(x) by its power series. The largest argument here is about 14.8. */
function bessel(m: number, x: number): number {
  let term = 1
  for (let i = 1; i <= m; i++) term *= x / (2 * i)
  let sum = term
  for (let i = 1; i <= 24; i++) {
    term *= -x * x / (4 * i * (i + m))
    sum += term
  }
  return sum
}

// One signed sample per channel at each point of the grain solver's grid.
// The shader reads exactly these samples, also on levels without grains.
export const GRID = 96
let modes: Uint8Array | undefined
export function drumModes(): Uint8Array {
  if (modes) return modes
  modes = new Uint8Array(4 * (GRID + 1) ** 2)
  modes.fill(128)
  for (let y = 0; y <= GRID; y++) for (let x = 0; x <= GRID; x++) {
    const u = 2 * x / GRID - 1, v = 2 * y / GRID - 1
    const r = Math.hypot(u, v)
    if (r >= 1) continue
    const angle = Math.atan2(v, u)
    for (let i = 0; i < orders.length; i++) {
      const order = orders[i]
      let radial = bessel(order, roots[i] * r)
      // The first J7 alone draws points. The second changes sign near
      // the rim, closing each petal into a loop. The high drum drives
      // both in a fixed proportion, so they share one texture channel.
      if (order === 7) radial = .8 * radial + .68 * bessel(order, SECOND_J7_ZERO * r)
      const wave = radial * Math.cos(order * angle)
      modes[4 * (y * (GRID + 1) + x) + i] = 128 + Math.round(wave * 127)
    }
  }
  return modes
}

export interface DrumVoice { index: number; pitch: number }

/** Tune each skin to its own singer. At the singer's pitch the squared
 * drive frequency falls midway between the two squared resonances. The
 * membrane's wave speed scales with its radius, which cancels here.
 * As on the large plate, retain the change of sign above resonance. */
export function driveDrum(d: Float64Array, voice: DrumVoice, hz: number): void {
  const channel = voice.index + 1
  const a = roots[0] ** 2, b = roots[channel] ** 2
  const drive = (a + b) * .5 * (hz / voice.pitch) ** 2
  const response = (mode: number) => (mode >= drive ? 1 : -1) / Math.hypot(mode - drive, drive / 30)
  const radial = response(a), angular = response(b)
  const scale = 2 / Math.hypot(radial, angular)
  d[0] = -1 // Circular motion, with the four channel weights in the usual gain slot.
  d[4] = radial * scale
  d[4 + channel] = angular * scale
}

export function drumMotion(d: Float64Array, i: number): number {
  const grid = drumModes(), o = i * 4
  return (d[4] * (grid[o] - 128) + d[5] * (grid[o+1] - 128)
    + d[6] * (grid[o+2] - 128) + d[7] * (grid[o+3] - 128)) / 127
}
