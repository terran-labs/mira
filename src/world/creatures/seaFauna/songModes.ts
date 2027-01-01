/** Surface modes of a disc with no flow through its rim. The radial
 * factors are J_m(k r). These are the second, second and fourth positive
 * zeros of J'_m respectively. r is a fraction of the radius. */
export const MODES = [
  { order: 0, k: 7.015586669815618 },
  { order: 4, k: 9.28239628524161 },
  { order: 0, k: 13.323691936314226 },
] as const
export const SONG_SIZE = 256
export const SONG_RADIUS = 22

/** Power series for integral orders 0 and 4. Only used to tabulate the
 * three radii during covered preparation, never by the shader. */
export function radial(mode: typeof MODES[number], r: number): number {
  const u = (mode.k * r * .5) ** 2
  let term = mode.order ? u * u / 24 : 1, sum = term
  for (let i = 1; i < 36; i++) {
    term *= -u / (i * (mode.order + i))
    sum += term
    if (Math.abs(term) < 1e-14) break
  }
  return sum
}

const STEPS = SONG_SIZE * 4
function table(mode: typeof MODES[number]) {
  const values = new Float64Array(STEPS + 1)
  for (let i = 0; i <= STEPS; i++) values[i] = radial(mode, i / STEPS)
  return values
}

// The plankton gather at a common amplitude. Dividing by the magnitude
// of the local gradient makes the bands about equally wide in metres.
function band(height: number, slope: number, width: number, density: number) {
  const d = (height - .204) * SONG_RADIUS / (Math.max(.85, slope) * width)
  const q = d * d
  return Math.min(1, density * (.82 * Math.exp(-q / .024) + .26 * Math.exp(-q / .17)
    + .09 * Math.exp(-q / 1.1) + .022))
}

/** One channel per figure. The last is the root sum of squares of
 * the new radial mode and the eight lobes still ringing from the second
 * note. Store density rather than the individual flecks so the shader
 * can resolve them even within one texel at the side of a boat. */
export function* songMapSteps(): Generator<void, Uint8Array> {
  const data = new Uint8Array(SONG_SIZE * SONG_SIZE * 4)
  const [first, lobes, last] = MODES.map(table)
  let seed = 114985
  for (let j = 0; j < SONG_SIZE; j++) {
    if ((j & 7) === 0) yield
    const y = (2 * j + 1) / SONG_SIZE - 1
    for (let i = 0; i < SONG_SIZE; i++) {
      const x = (2 * i + 1) / SONG_SIZE - 1
      const rr = x * x + y * y
      if (rr >= 1) continue
      const r = Math.sqrt(rr), u = r * STEPS, n = Math.floor(u), f = u - n
      // cos(4 theta) and sin(4 theta) without an angle or a seam.
      const a = (x*x - y*y) / rr, b = 2*x*y / rr
      const c = a*a - b*b, s = 2*a*b
      const m = first[n] + f * (first[n+1] - first[n])
      const v = .94 * (lobes[n] + f * (lobes[n+1] - lobes[n]))
      const p = v * c, q = last[n] + f * (last[n+1] - last[n])
      const dp = .94 * c * (lobes[n+1] - lobes[n]) * STEPS, dt = -4 * v * s / r
      const dq = (last[n+1] - last[n]) * STEPS
      const h = Math.sqrt(p*p + q*q)
      const dr = p*dp + q*dq
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const fleck = seed / 4294967296
      const patch = Math.sin(x*39 + y*67 + 1.3*Math.sin(21*y)) * Math.sin(y*29 - x*15)
      const width = 1 + .46 * patch
      const density = (.7 + .57 * fleck) * Math.min(1, 1 + .97 * patch)
      const edge = Math.min(1, (1 - r) / .072)
      const peak = 255 * edge * edge * (3 - 2 * edge)
      const at = (j * SONG_SIZE + i) * 4
      data[at] = Math.round(peak * band(Math.abs(m), Math.abs(first[n+1] - first[n]) * STEPS, width, density))
      data[at+1] = Math.round(peak * band(Math.abs(p), Math.sqrt(dp*dp + dt*dt), width, density))
      data[at+2] = Math.round(peak * band(h, Math.sqrt(dr*dr + (p*dt)**2) / Math.max(.0001, h), width, density))
      data[at+3] = Math.round(255 * fleck)
    }
  }
  return data
}
