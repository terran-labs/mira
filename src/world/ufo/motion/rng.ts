/** Small seeded helpers shared by UFO motion, behaviour and sound. Pure, no allocation per call. */

/** A 32-bit hash of up to three integers, spread evenly. */
export function hash3(a: number, b = 0, c = 0): number {
  let h = Math.imul((a | 0) ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13) ^ (b | 0), 0xc2b2ae35)
  h = Math.imul(h ^ (h >>> 16) ^ Math.imul(c | 0, 0x27d4eb2f), 0x165667b1)
  h ^= h >>> 15
  return h >>> 0
}

/** A number in [0, 1) from up to three integers. */
export function unitHash(a: number, b = 0, c = 0): number {
  return hash3(a, b, c) / 4294967296
}

/** A seeded stream of numbers in [0, 1) (mulberry32). */
export function stream(seed: number): () => number {
  let s = hash3(seed, 0x51f15e) | 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function pick<T>(list: readonly T[], u: number): T {
  return list[Math.min(list.length - 1, Math.floor(u * list.length))]
}

export const clamp01 = (v: number) => (v > 1 ? 1 : v > 0 ? v : 0)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const smooth = (t: number) => { const x = clamp01(t); return x * x * (3 - 2 * x) }
export const smoother = (t: number) => { const x = clamp01(t); return x * x * x * (x * (x * 6 - 15) + 10) }
export const smoothRange = (a: number, b: number, t: number) => smooth((t - a) / (b - a))
/** Wrap an angle to (-pi, pi]. */
export function wrapAngle(a: number): number {
  const w = a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2))
  return w
}
