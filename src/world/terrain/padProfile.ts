import { PAD_DECK_RADIUS } from './roadConstants'

export const rings = [
  { r: 0.0, y: 0.036 },
  { r: 1.5, y: 0.036 },
  { r: 2.1, y: 0.026 },
  { r: 4.5, y: 0.026 },
  { r: 5.15, y: 0.052 },
  { r: 5.65, y: 0.048 },
  { r: PAD_DECK_RADIUS, y: -0.025 },
]

/** Top of the visible pad above its flat centre. Its bevel is not in the land height field. */
export function padRise(radius: number): number {
  for (let i = 1; i < rings.length; i++) {
    const b = rings[i]
    if (radius > b.r) continue
    const a = rings[i - 1]
    return a.y + (b.y - a.y) * (radius - a.r) / (b.r - a.r)
  }
  return -Infinity
}
