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
  const rows = [0, bend, length].map(out => {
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
  if (looseStone(rows, half, g) === null) return rows
  // At a short foot the bend can coincide with the deck. Put it before
  // the first loose strip, still on grade. Only the last span turns down.
  // Sinking a shared corner can uncover a gap in the next panel.
  // The bend can move, but the ground samples are fixed to the run.
  const samples: Float64Array[] = []
  for (let pass = 0; pass <= RAMP_PANELS; pass++) {
    const cut = looseStone(rows, half, g, samples)
    if (cut === null) break
    if (typeof cut === 'number') {
      const a = rows[0], b = rows[1].z === start ? rows[2] : rows[1], t = (cut - start) / (b.z - start)
      rows[1] = { z: cut, y: b.y * t, top: b.top.map(h => h * t), outer, base: a.base + (b.base - a.base) * t }
    } else {
      const foot = rows[2]
      foot.top = foot.top.map((y, i) => y - cut[i + 1])
      foot.base = Math.min(foot.base - Math.max(cut[0], cut[cut.length - 1]), Math.min(...foot.top) - 0.15)
    }
  }
  return rows
}

type Section = { z: number; y: number; top: number[]; outer: number; base: number }

// At quarter-metre spacing a narrow gap can look joined, or a tip buried.
// Check the same ground at small offsets too before dismissing a ramp.
const CHECK = [1e-5, 0.025, -0.025, 0.05, -0.05], FIT = [1e-5]

/** Walk outwards across the road and banks. An exposed strip can widen over
 * a dip but must meet some stone in the previous strip. A suspect ramp gets
 * a finer walk to set the bend and the drops needed at the foot. */
function looseStone(rows: Section[], half: number, ground: (x: number, z: number) => number, fine?: Float64Array[]): number[] | number | null {
  const xs = [rows[0].outer, ...rows[0].top.map((_, i) => rampX(half, i)), -rows[0].outer]
  const heights = rows.map(r => [r.base, ...r.top, r.base])
  // Halve the spacing across the road, keeping the 1.75 m panel seams on
  // the grid. Look twice as closely along it for narrow gaps between strips.
  const density = fine ? 8 : 4, levels = fine ? FIT : CHECK
  const last = Math.ceil(xs[0] * 2 * density)
  const over = new Float64Array(last + 1), panel = new Uint8Array(last + 1)
  const x = new Float64Array(last + 1), u = new Float64Array(last + 1)
  for (let j = 0, i = 0; j <= last; j++) {
    x[j] = xs[0] * (1 - 2 * j / last)
    if (x[j] < xs[i + 1]) i++
    panel[j] = i
    u[j] = (xs[i] - x[j]) / (xs[i] - xs[i + 1])
  }
  const joined = levels.map(() => new Uint8Array(last + 1).fill(1))
  const start = rows[0].z, bend = rows[1].z, run = rows[2].z - start, count = Math.ceil(Math.abs(run) * (fine ? 16 : 4))
  let drops: number[] | null = null
  for (let m = 0; m <= count; m++) {
    const z = start + run * m / count
    const k = m / count < (bend - start) / run ? 1 : 2
    const a = heights[k - 1], b = heights[k], t = (z - rows[k - 1].z) / (rows[k].z - rows[k - 1].z)
    let line = fine?.[m]
    if (fine && !line) {
      line = fine[m] = new Float64Array(last + 1)
      for (let j = 0; j <= last; j++) line[j] = ground(x[j], z)
    }
    for (let j = 0; j <= last; j++) {
      // Both meshes split each panel from the near right to the far left.
      const i = panel[j], w = u[j], diagonal = Math.min(t, w)
      const y = a[i] * (1 - Math.max(t, w)) + a[i + 1] * (w - diagonal) + b[i] * (t - diagonal) + b[i + 1] * diagonal
      over[j] = y - (line ? line[j] : ground(x[j], z))
    }
    for (let l = 0; l < levels.length; l++) {
      const attached = joined[l], clearance = levels[l]
      for (let j = 0; j <= last;) {
        if (!(over[j] > clearance)) { attached[j++] = 0; continue }
        const from = j
        let joins = false
        while (j <= last && over[j] > clearance) { if (attached[j]) joins = true; j++ }
        if (joins) { attached.fill(1, from, j); continue }
        if (!fine) return start // On the first walk only the presence of a gap matters.
        // Leave room to sink the foot. A bend right at the gap would
        // take a very large drop to make even a small difference there.
        if (bend === start || Math.abs(bend - start) > Math.abs(z - start) * 0.75) return (start + z) / 2
        drops ??= xs.map(() => 0)
        for (let p = from; p < j; p++) {
          // Lowering both far corners by h lowers the strip by t * h.
          const i = panel[p], sink = (over[p] + Math.min(0.1, Math.abs(z - bend) * 0.1)) / t
          drops[i] = Math.max(drops[i], sink)
          drops[i + 1] = Math.max(drops[i + 1], sink)
        }
      }
    }
  }
  return drops
}
