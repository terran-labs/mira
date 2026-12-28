import { ARCH_RAMP_SLOPE } from './contract'

export const RAMP_HALF = 7, RAMP_PANELS = 8
export const RAMP_BANK = 3
export const rampX = (half: number, i: number): number => half * (1 - 2 * i / RAMP_PANELS)

/** Keep the centre line's run. Where the land falls sideways, turn just the exposed part of the
 * foot down. Check between corners too, in case a crease in the ground crosses a panel. */
function rampFoot(g: (x: number, z: number) => number, half: number, z: number, end: number): number[] {
  const panels = RAMP_PANELS, width = 2 * half / panels
  const drops = Array<number>(panels + 1).fill(0)
  for (let i = 0; i < panels; i++) {
    const x = half - i * width
    const drop = (t: number) => Math.max(0, end - g(x - t * width, z) + 0.15)
    const a = drop(0), b = drop(1)
    let sag = 0
    for (let j = 1; j < 16; j++) sag = Math.max(sag, drop(j / 16) - a - (b - a) * j / 16)
    drops[i] = Math.max(drops[i], a + sag)
    drops[i + 1] = Math.max(drops[i + 1], b + sag)
  }
  return drops
}

/** The same three cross sections for the stone, its solid and the view through the ring.
 * Even at the foot the bank must spread out, or one triangle stands upright beside a wheel. */
export function rampSections(g: (x: number, z: number) => number, half: number, start: number, dir: 1 | -1, length: number, end: number) {
  const drops = rampFoot(g, half, start + dir * length, end)
  const toe = Math.max(4, Math.max(...drops) / ARCH_RAMP_SLOPE)
  const bend = Math.max(0, length - toe)
  const outer = half + RAMP_BANK
  // A dip can lie between all three sections. Sink the bank without widening it.
  const lowest = (x: number) => {
    let low = g(x, start + dir * length)
    for (let out = 0; out < length; out += 0.25) low = Math.min(low, g(x, start + dir * out))
    return low
  }
  const left = lowest(-outer), right = lowest(outer)
  return [0, bend, length].map(out => {
    const z = start + dir * out, y = end * out / length
    const centre = g(0, z)
    const top = drops.map((drop, i) => {
      if (out === length) return end - drop
      if (!out) return 0
      // Let the downhill shoulder meet the hillside at the bend. Keep the middle on grade.
      const x = rampX(half, i)
      const shoulder = g(x, z) + (y - centre) * (1 - Math.abs(x) / half)
      // Carry the slope of a hollow across the shoulder. A short, steep lip here
      // launches the downhill wheels. Limit the fall on a short approach or deep cut.
      const bank = y + ((x < 0 ? left : right) - y) * Math.abs(x) / outer
      return Math.max(y - 1.5 * ARCH_RAMP_SLOPE * Math.min(out, Math.abs(x)), Math.min(y, shoulder, bank))
    })
    let base = Math.min(...top, left, right) - 0.15
    // Bury the outer edges too, including any crease between the corner and the bank.
    if (out === length) for (const side of [1, -1]) {
      const edge = top[side > 0 ? 0 : RAMP_PANELS]
      for (let j = 1; j < 24; j++) {
        const t = j / 24
        base = Math.min(base, edge + (g(side * (half + t * (outer - half)), z) - 0.1 - edge) / t)
      }
    }
    return { z, y, top, outer, base }
  })
}
