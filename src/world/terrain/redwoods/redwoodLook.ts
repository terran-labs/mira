/** Plain options so the lab and prep worker can grow the same stand. */
export const REDWOOD_LOOKS = {
  ancient: { bark: [0.78, 0.91, 1], moss: 2.9, lichen: 0.24, foliage: 0.76, spread: 1.17, fern: 0.93 },
  cinnamon: { bark: [1.22, 0.88, 0.71], moss: 1.15, lichen: 0.06, foliage: 1.12, spread: 1, fern: 1 },
  coastal: { bark: [0.99, 1.27, 1.56], moss: 1.95, lichen: 0.68, foliage: 0.94, spread: 1.08, fern: 1.08 },
} as const
export type RedwoodLook = keyof typeof REDWOOD_LOOKS
export const DEFAULT_REDWOOD_LOOK: RedwoodLook = 'cinnamon'

/** The moss follows the shaded folds. Lichen forms discontinuous pale patches above it. */
export function barkTint(look: RedwoodLook, a: number, y: number, shade: number): [number, number, number] {
  const { bark, moss, lichen } = REDWOOD_LOOKS[look]
  const patch = Math.sin(a * 9 + y) * Math.cos(a * 4 - 2.7 * y)
  const green = Math.min(1, Math.max(0, moss * (0.75 + shade * 0.42 + 0.45 * patch) - y))
  const pale = lichen * Math.max(0, patch)
  return [bark[0] * (1 - green * 0.65) + pale, bark[1] * (1 - green * 0.19) + pale * 1.65, bark[2] * (1 - green * 0.55) + pale * 1.74]
}
