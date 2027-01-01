import type { TerrainData } from './generate'
import type { LavaRiver, LavaRiverPoint } from './lava'
import { length2D } from './noise'
import type { HeightSampler } from './sampler'

/** A horizontal section of the seated stream. Each shoulder follows its own bank. */
export interface SpillRow extends LavaRiverPoint {
  dx: number
  dz: number
  left: number
  right: number
}

export const SPILL_STEPS = 7 // Wet intervals from the centre to each bank.
const MIN_WIDTH = 6

/** Follow the existing breach. A wide level strip can bury both banks in the
 * curved bed. Measure before removing rock so a cut cannot enlarge itself. */
export function fitFireSpill(data: TerrainData, ground: HeightSampler, river: LavaRiver, depth: number): SpillRow[] | undefined {
  const drop = river.drops[0]?.steepest
  const points = river.points
  if (!drop || drop.height < 6 || drop.start < 3 || drop.end + 3 >= points.length) return
  const rows: SpillRow[] = []
  let lip = 0, foot = 0
  // Two reaches on either side keep both joins clear of the steep part.
  for (let i = drop.start - 2; i <= drop.end + 2; i++) {
    if (i === drop.start) lip = rows.length
    if (i === drop.end) foot = rows.length
    const a = points[i], b = points[i + 1]
    const n = Math.floor(length2D(b.x - a.x, b.z - a.z) / 1.25) + 1
    for (let k = 0; k < (i === drop.end + 2 ? 1 : n); k++) {
      const x = a.x + (b.x - a.x) * (k / n), z = a.z + (b.z - a.z) * (k / n)
      rows.push({ x, z, y: ground.heightAt(x, z) + depth, dx: 0, dz: 0, left: 0, right: 0 })
    }
  }
  for (let i = 0; i < rows.length; i++) {
    const p = rows[i], a = rows[i - 1] ?? p, b = rows[i + 1] ?? p
    const length = length2D(b.x - a.x, b.z - a.z)
    if (length < .001) return
    p.dx = (b.x - a.x) / length
    p.dz = (b.z - a.z) / length
    const reach = (sign: number) => {
      let t = .25
      while (t <= river.width / 2 && ground.heightAt(p.x - p.dz * t * sign, p.z + p.dx * t * sign) <= p.y + .4) t += .25
      return t - .25
    }
    p.left = reach(-1)
    p.right = reach(1)
    widen(p)
  }
  // Each side can move a sixth of the run. Redistribute a shortfall
  // equally so the six metre minimum preserves the centre of the stream.
  const limit = (p: SpillRow, q: SpillRow) => {
    const step = length2D(p.x - q.x, p.z - q.z) / 6
    // Spread quickly over a bench, slowly along a steep shoulder.
    const follow = (t: number) => {
      const h = ground.heightAt(p.x - p.dz * t, p.z + p.dx * t)
      const rise = h - p.y + depth
      return step * (.35 + .65 / (1 + rise * rise))
    }
    if (p.left > q.left) {
      const left = q.left + follow(-q.left)
      if (p.left > left) p.left = left
    }
    if (p.right > q.right) {
      const right = q.right + follow(q.right)
      if (p.right > right) p.right = right
    }
  }
  for (let i = 1; i < rows.length; i++) limit(rows[i], rows[i - 1])
  for (let i = rows.length - 2; i >= 0; i--) limit(rows[i], rows[i + 1])
  for (const p of rows) widen(p)
  clearBed(data, rows, lip, foot, ground)
  return rows
}

function widen(p: SpillRow) {
  const extra = (MIN_WIDTH - p.left - p.right) / 2
  if (extra > 0) {
    p.left += extra
    p.right += extra
  }
}

/** Fit the collision grid itself. At a sample a correction shared by the
 * three grid heights in proportion to their interpolation weights moves the
 * least rock. Reapply the lip and foot heights after each pass. */
function clearBed(data: TerrainData, rows: SpillRow[], lip: number, foot: number, sampler: HeightSampler) {
  const { cell, size, resolution: n, heights } = data
  const original = new Map<number, number>()
  function correct(x: number, z: number, target: number, cut: number, pin = false) {
    const gx = (x + size / 2) / cell, gz = (z + size / 2) / cell
    const ix = Math.floor(gx), iz = Math.floor(gz), fx = gx - ix, fz = gz - iz
    const k = iz * n + ix, upper = fx + fz > 1
    const a = upper ? k + n + 1 : k, b = k + 1, c = k + n
    const u = upper ? 1 - fz : fx, v = upper ? 1 - fx : fz, w = 1 - u - v
    const change = target - (heights[a] * w + heights[b] * u + heights[c] * v)
    if (!pin && change >= 0) return
    const weight = (i: number, f: number) => {
      const h = original.get(i) ?? heights[i]
      original.set(i, h)
      const saturated = change < 0 ? heights[i] <= h - cut + .0001 : heights[i] >= h + .9998
      return saturated ? 0 : f * f
    }
    const sum = weight(a, w) + weight(b, u) + weight(c, v)
    if (!sum) return
    const shift = change / (sum < .1 ? .1 : sum)
    const adjust = (i: number, f: number) => {
      const h = original.get(i)!
      if (!pin && heights[i] <= h - cut) return
      const y = heights[i] + shift * f
      heights[i] = y < h - cut ? h - cut : y > h + .9999 ? h + .9999 : y
    }
    adjust(a, w)
    adjust(b, u)
    adjust(c, v)
  }
  const high = rows[lip], low = rows[foot]
  const h0 = sampler.heightAt(high.x, high.z), h1 = sampler.heightAt(low.x, low.z)
  // Include every diagonal midpoint between adjacent sections. Only a
  // minimum-width throat can use the deeper cut, after trying three metres.
  for (let pass = 0; pass < 6; pass++) {
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i], q = rows[i + 1]
      const cut = pass >= 3 && p.left + p.right <= MIN_WIDTH + .001 ? 4.4999 : 2.9999
      for (let j = -2 * SPILL_STEPS; j <= 2 * SPILL_STEPS; j++) {
        const t = j / (2 * SPILL_STEPS)
        const off = t * (j < 0 ? p.left : p.right)
        const x = p.x - p.dz * off, z = p.z + p.dx * off
        correct(x, z, p.y - .36, cut)
        if (q) {
          // Odd samples cross a diagonal from the right vertex of
          // this row to the left vertex of the following row.
          const du = (j / 2 - Math.floor(j / 2)) / SPILL_STEPS
          const start = (t + du) * (j < 0 ? p.left : p.right)
          const next = (t - du) * (j < 0 ? q.left : q.right)
          correct((p.x - p.dz * start + q.x - q.dz * next) / 2,
            (p.z + p.dx * start + q.z + q.dx * next) / 2, (p.y + q.y) / 2 - .36, cut)
        }
      }
    }
    for (let i = 0; i < 3; i++) {
      correct(high.x, high.z, h0, 4.4999, true)
      correct(low.x, low.z, h1, 4.4999, true)
    }
  }
}
