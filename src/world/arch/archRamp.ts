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

/** The road before burying loose stone. Even at the foot the bank must
 * spread out, or one triangle stands upright beside a wheel. */
export function rampOnGrade(g: (x: number, z: number) => number, half: number, start: number, dir: 1 | -1, length: number, end: number) {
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

// A road skimming a crest is still joined. Only a separate patch standing
// more than the same clearance above ground needs to be buried.
const CLEARANCE = Math.fround(0.05)

/** Find connected patches on the road and banks, including diagonal joins.
 * The first row touches the deck. The survey uses the same rule on the solid. */
export function looseStone(over: Float32Array, columns: number, visit: (patch: number[], peak: number) => void) {
  const seen = new Uint8Array(over.length)
  const patch: number[] = []
  for (let i = 0; i < over.length; i++) {
    if (seen[i] || over[i] <= CLEARANCE) continue
    patch.length = 0
    patch.push(i)
    seen[i] = 1
    let joins = false, peak = 0
    for (let k = 0; k < patch.length; k++) {
      const p = patch[k]
      if (p < columns) joins = true
      peak = Math.max(peak, over[p])
      const x = p % columns
      const left = x ? -1 : 0, right = x < columns - 1 ? 1 : 0
      for (let row = p - columns; row <= p + columns; row += columns) {
        if (row < 0 || row >= over.length) continue
        for (let q = row + left; q <= row + right; q++) {
          if (seen[q] || over[q] <= -CLEARANCE) continue
          seen[q] = 1
          patch.push(q)
        }
      }
    }
    if (!joins) visit(patch, peak)
  }
}

/** The same three cross sections for the stone, its solid and the view through the ring. */
export function rampSections(g: (x: number, z: number) => number, half: number, start: number, dir: 1 | -1, length: number, end: number) {
  const original = rampOnGrade(g, half, start, dir, length, end)
  const rows = original.slice()
  const outer = rows[0].outer
  const xs = [outer, ...rows[0].top.map((_, i) => rampX(half, i)), -outer]
  // Keep the panel seams on the grid. Read the ground just once, even
  // when sinking a shared corner uncovers a gap in the next panel.
  const density = 4 // samples per metre
  const last = Math.ceil(outer * 2 * density), columns = last + 1, count = Math.ceil(length * density)
  const panel = new Uint8Array(columns), u = new Float64Array(columns)
  const ground = new Float64Array(columns * (count + 1)), over = new Float32Array(ground.length)
  let low = Infinity
  for (let j = 0, i = 0; j <= last; j++) {
    const x = outer * (1 - 2 * j / last)
    if (x < xs[i + 1]) i++
    panel[j] = i
    u[j] = (xs[i] - x) / (xs[i] - xs[i + 1])
    for (let m = 0; m <= count; m++) {
      const h = g(x, start + dir * length * m / count)
      ground[m * columns + j] = h
      low = Math.min(low, h)
    }
  }
  for (let pass = 0; pass <= RAMP_PANELS; pass++) {
    const heights = rows.map(r => [r.base, ...r.top, r.base])
    const bend = dir * (rows[1].z - start)
    for (let m = 0; m <= count; m++) {
      const out = length * m / count, k = out < bend ? 1 : 2
      const a = heights[k - 1], b = heights[k], t = k === 1 ? out / bend : (out - bend) / (length - bend)
      for (let j = 0; j < columns; j++) {
        // Both meshes split each panel from the near right to the far left.
        const i = panel[j], w = u[j], diagonal = Math.min(t, w)
        const y = a[i] * (1 - Math.max(t, w)) + a[i + 1] * (w - diagonal) + b[i] * (t - diagonal) + b[i + 1] * diagonal
        over[m * columns + j] = y - ground[m * columns + j]
      }
    }
    let first = Infinity
    const sink = xs.map(() => 0)
    looseStone(over, columns, patch => {
      for (const p of patch) {
        const out = length * Math.floor(p / columns) / count
        first = Math.min(first, out)
        if (out <= bend) continue
        // Lower both far corners just enough to put the patch 10 cm under.
        const i = panel[p % columns], drop = (over[p] + 0.1) * (length - bend) / (out - bend)
        sink[i] = Math.max(sink[i], drop)
        sink[i + 1] = Math.max(sink[i + 1], drop)
      }
    })
    if (first === Infinity) return rows
    if (!bend || bend > first * 0.75) {
      // Move the bend towards the deck, still on grade, before turning down.
      const a = rows[0], b = bend ? rows[1] : rows[2], t = first / 2 / (bend || length)
      rows[1] = { z: start + dir * first / 2, y: b.y * t, top: b.top.map(h => h * t), outer, base: a.base + (b.base - a.base) * t }
      continue
    }
    const foot = rows[2]
    const top = foot.top.map((y, i) => y - sink[i + 1])
    const base = Math.min(foot.base - Math.max(sink[0], sink[sink.length - 1]), Math.min(...top) - 0.15)
    // Even the bottom of the bank must stay within a metre of the lowest ground.
    if (base < low - 1) return original
    rows[2] = { ...foot, top, base }
  }
  // If the loose stone cannot be buried safely, keep the entire road.
  return original
}
