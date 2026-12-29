import type { ArchGround } from './archLayout'
import { RAMP_HALF, rampSections, rampX } from './archRamp'
import {
  ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_TERRACE_TREAD,
  archRampRun, archShore, archTerraceLifts,
} from './contract'

// From rest at full throttle on a tilted Rapier slab, gaining at least 0.5 m in the fourth second.
// At 9.81 m/s² the hovercraft climbs 0.42 and the buggy 0.90. At half gravity both climb 0.90,
// and at 1.62 the buggy limits us to 0.83. Leave a little room on light worlds.
export const archGrade = (gravity = 9.81): number => gravity <= 9.81 / 2 ? 0.8 : 0.42

type Bed = (side: number, out: number) => number

/** Where a wheel runs, including the two triangles of each bank and road panel. */
function ramp(bed: Bed, wet: boolean, dir: 1 | -1) {
  const edge = dir === 1 ? ARCH_DECK_FRONT : ARCH_DECK_BACK
  const start = wet ? archShore(edge, v => bed(0, v * dir)) : edge
  const { length, end } = archRampRun(v => bed(0, (start + v) * dir))
  const rows = rampSections(bed, RAMP_HALF, start * dir, dir, length, end)
  const bend = dir * rows[1].z - start, outer = rows[0].outer
  const xs = [outer, ...rows[0].top.map((_, i) => rampX(RAMP_HALF, i)), -outer]
  const heights = rows.map(r => [r.base, ...r.top, r.base])
  const height = (x: number, v: number, ground: number) => {
    if (Math.abs(x) >= outer || v > start + length) return ground
    if (v <= start) return Math.abs(x) <= RAMP_HALF ? Math.max(ground, 0) : ground
    const out = v - start, k = out < bend ? 1 : 2, a = heights[k - 1], b = heights[k]
    const t = k === 1 ? out / bend : (out - bend) / (length - bend)
    let i = 0
    while (x < xs[i + 1]) i++
    const w = (xs[i] - x) / (xs[i] - xs[i + 1]), diagonal = Math.min(w, t)
    return Math.max(ground, a[i] * (1 - Math.max(w, t)) + a[i + 1] * (w - diagonal) + b[i] * (t - diagonal) + b[i + 1] * diagonal)
  }
  // The metre grid can average a short, steep panel away. At the entrance
  // check the car's footprint across the actual bend and foot in half metres.
  const surface = (u: number, v: number) => height(u, v, bed(u, dir * v))
  function canEnter(grade: number) {
    for (let v = edge + 1; v <= edge + 5; v += 0.5) {
      if (Math.abs(v - start - bend) > 1 && Math.abs(v - start - length) > 1) continue
      for (let u = -2; u <= 2; u += 0.5) {
        const dx = Math.max(0, Math.abs(u) - 0.25), dz = Math.max(0, Math.abs(v - edge - 3) - 0.25)
        if (dx * dx + dz * dz >= 4) continue
        const a = surface(u + 0.5, v) - surface(u - 0.5, v)
        const b = surface(u, v + 0.5) - surface(u, v - 0.5)
        if (a * a + b * b > grade * grade) return false
      }
    }
    return true
  }
  return { height, foot: start + length, canEnter }
}

const extent = 48

/** A local way from the back approach to the front, outside the stone. Walk in 2 m steps,
 * checking each intervening metre. A longer detour may exist even when this fails. */
export function* wayRoundSteps(g: Pick<ArchGround, 'heightAt'>, x: number, z: number, nx: number, nz: number, sill: number, wet: boolean, grade: number): Generator<void, boolean> {
  const bed: Bed = (u, d) => g.heightAt(x + u * nz + d * nx, z - u * nx + d * nz) - sill
  const front = ramp(bed, wet, 1)
  if (!front.canEnter(grade)) return false
  yield
  const back = ramp(bed, wet, -1)
  if (!back.canEnter(grade)) return false
  yield
  const half = (ARCH_DECK_FRONT + ARCH_DECK_BACK) / 2, centre = ARCH_DECK_FRONT - half
  // The footing's sixteen edge samples, using tan(pi/8) to keep trig out of site selection.
  let fall = 0
  for (const sign of [-1, 1]) {
    for (const t of [-1, 1 - Math.SQRT2, 0, Math.SQRT2 - 1, 1]) {
      fall = Math.max(fall, -bed(ARCH_DECK_HALF_WIDTH * sign, centre + half * t))
      if (Math.abs(t) < 1) fall = Math.max(fall, -bed(ARCH_DECK_HALF_WIDTH * t, centre + half * sign))
    }
  }
  const step = ARCH_TERRACE_TREAD * (archTerraceLifts(fall, wet) - 1)
  // Leave turning space beyond the actual feet, including ramps that start at a distant shore.
  const reach = (foot: number) => Math.max(extent, 2 * Math.ceil(foot / 2) + 12)
  const behind = reach(back.foot), ahead = reach(front.foot)
  const width = behind + ahead + 1, count = width * (2 * extent + 1)
  const grid = new Float32Array(count), stone = new Uint8Array(count), closed = new Uint8Array(count)
  for (let u = -extent, i = 0; u <= extent; u++) {
    if (u % 16 === 0) yield
    for (let d = -behind; d <= ahead; d++, i++) {
      const ground = bed(u, d)
      if (Math.abs(u) <= ARCH_DECK_HALF_WIDTH + step && Math.abs(d - centre) <= half + step &&
          (Math.abs(u) > RAMP_HALF || Math.abs(d - centre) <= half)) stone[i] = 1
      if (d >= ARCH_DECK_FRONT) grid[i] = front.height(u, d, ground)
      else if (d <= -ARCH_DECK_BACK) grid[i] = back.height(u, -d, ground)
      else grid[i] = Math.abs(u) <= ARCH_DECK_HALF_WIDTH ? Math.max(ground, 0) : ground
    }
  }

  // Widen each obstacle by the car's two metres either side of its centre.
  const limit = 2 * grade
  for (let row = 2; row < 2 * extent - 1; row++) {
    if (row % 16 === 0) yield
    for (let col = 2; col < width - 2; col++) {
      const i = row * width + col
      const a = grid[i + 1] - grid[i - 1], b = grid[i + width] - grid[i - width]
      if (!stone[i] && a * a + b * b <= limit * limit) continue
      for (let j = -2; j <= 2; j++) for (let k = -2; k <= 2; k++) {
        if (j * j + k * k <= 5) closed[i + j * width + k] = 1
      }
    }
  }
  yield
  // First two-metre grid centres beyond the deck and the car's clearance. Starting
  // farther away could join two stretches below a cliff without ever reaching the ring.
  const mid = extent * width + behind
  const start = mid - ARCH_DECK_BACK - 3, goal = mid + ARCH_DECK_FRONT + 3
  if (closed[start] || closed[goal]) return false
  const queue = new Int32Array(count), moves = [-2, 2, -2 * width, 2 * width]
  let head = 0, tail = 0
  closed[start] = 1
  queue[tail++] = start
  while (head < tail) {
    const i = queue[head++]
    if (i === goal) return true
    for (const move of moves) {
      const k = i + move
      if (k < 2 * width || k >= count - 2 * width || k % width < 2 || k % width >= width - 2) continue
      if (closed[k] || closed[i + move / 2]) continue
      closed[k] = 1
      queue[tail++] = k
    }
  }
  return false
}
