import type { SiteGrade } from '../architecture/siteGrading'
import type { TerrainData, TerrainPass } from './generate'
import { length2D, smoothstep } from './noise'
import { PAD_DECK_RADIUS, ROAD_FLAT_HALF } from './roadConstants'

/** The first turn and the run up to driving speed, in metres. */
export const FIRE_TURN_RADIUS = 24
export const FIRE_RUNOUT = 40
export const FIRE_MAX_GRADE = .21

// The landing and the ramp can be several metres apart vertically. Keep
// the fitted toe and lane vector through generation, before they become
// a display heading. No angles or extra data in the worker result.
const ramps = new WeakMap<TerrainData, { x: number; z: number; toe: number; floor: number }>()
// The oceanless study keeps the actual cuts and landings clear, including
// the outlying ramps. This plan stays local to generation.
export const fireGrade = new WeakMap<TerrainData, SiteGrade>()
export function rememberFireRamp(data: TerrainData, grade: SiteGrade) {
  fireGrade.set(data, grade)
  const pad = grade.landing!
  const lane = grade.lanes.find(l => l.dx === pad.dx && l.dz === pad.dz)
  if (!lane) return pad.y
  const toe = lane.toeY ?? grade.y
  const free = length2D(lane.x - pad.x, lane.z - pad.z) - PAD_DECK_RADIUS - 2 * data.cell * Math.SQRT2
  const delta = Math.max(0, free) * FIRE_MAX_GRADE / Math.SQRT2
  // The collider and the sampled ground store Float32 heights.
  const floor = new Float32Array([Math.max(toe - delta, Math.min(toe + delta, pad.y))])[0]
  ramps.set(data, { x: lane.x, z: lane.z, toe, floor })
  return floor
}

/** The welcome camera picks its bearing on the finished ground. Keep every
 * possible exit gentle without feeding that camera choice back into heights.
 * Only clip excessive grades. A level disc would erase the folds and leave a
 * circular bank where it met the natural hillside. */
export const fireApronPass: TerrainPass = {
  name: 'fireApron',
  run(data) {
    if (!data.fireRegions) return
    const base = data.spaceBases?.[0]?.featured
    const pad = base?.joined ? base : data.layout.spawns[0]
    if (!pad) return
    const { heights, roadDist, cell, size, resolution: n } = data
    const period = n - 1
    const gx = (pad.x + size / 2) / cell, gz = (pad.z + size / 2) / cell
    const cx = Math.floor(gx + .5), cz = Math.floor(gz + .5)
    const lane = ramps.get(data)
    const floor = lane?.floor ?? heights[cz * n + cx]
    // Include all three corners of the last collider triangle under a wheel.
    const full = FIRE_RUNOUT + cell * Math.SQRT2
    const end = full + 20
    const reach = Math.floor(end / cell) + 1
    const stride = 2 * reach + 1
    const patch = new Float64Array(stride * stride)
    const wrap = (v: number) => v - period * Math.floor(v / period)
    const offset = (i: number) => i % 2 ? (i + 1) / 2 : -i / 2

    // Walk each quadrant out from the pad. The two inward neighbours have
    // a common predecessor, so their allowed height intervals overlap.
    // Each triangle has two perpendicular grid edges. Bounding both bounds
    // its steepest slope, even when a vehicle crosses the grid diagonally.
    for (let j = 0; j < stride; j++) {
      const z = offset(j), row = wrap(cz + z)
      for (let i = 0; i < stride; i++) {
        const x = offset(i), col = wrap(cx + x)
        const d = length2D(cx + x - gx, cz + z - gz) * cell
        if (d >= end) continue
        const k = row * n + col
        const slot = (z + reach) * stride + x + reach
        const rise = cell * FIRE_MAX_GRADE / Math.SQRT2 * (.65 + .35 * smoothstep(FIRE_TURN_RADIUS, FIRE_RUNOUT, d))
        const h = heights[k]
        let y = d <= PAD_DECK_RADIUS + cell * Math.SQRT2 ? floor : h
        if (x) {
          const a = patch[slot + (x < 0 ? 1 : -1)]
          y = Math.max(a - rise, Math.min(a + rise, y))
        }
        if (z) {
          const b = patch[slot + (z < 0 ? stride : -stride)]
          y = Math.max(b - rise, Math.min(b + rise, y))
        }
        patch[slot] = y
        if (lane) {
          const dist = length2D((cx + x) * cell - size / 2 - lane.x, (cz + z) * cell - size / 2 - lane.z)
          const room = Math.max(0, dist - cell * Math.SQRT2) * FIRE_MAX_GRADE / Math.SQRT2
          y = Math.max(lane.toe - room, Math.min(lane.toe + room, y))
        }
        if (y === h) continue
        const shoulder = .5 + 8 * smoothstep(FIRE_TURN_RADIUS + cell * Math.SQRT2, FIRE_RUNOUT, d)
        const blend = smoothstep(end, full, d) * smoothstep(ROAD_FLAT_HALF, ROAD_FLAT_HALF + shoulder, roadDist[k])
        heights[k] = h + (y - h) * blend
        if (!col) heights[k + period] = heights[k]
        if (!row) heights[k + period * n] = heights[k]
        if (!col && !row) heights[n * n - 1] = heights[k]
      }
    }
  },
}
