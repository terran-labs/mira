/** Vertical room reserved for migratory animals above the local swimmers (#1303). */
import { WHALE_RADIUS, WHALE_REACH } from '../creatures/seaFauna/whaleSite'
import type { TerrainData } from '../terrain/generate'
import { unbuilt } from '../terrain/madeGround'
import type { WhaleSharkPlan } from './whaleSharks/plan'
import type { SliceStep } from '../../core/sliced'

export const SWIM_CELL = 44
export interface Passages { sea: number; depth: Float32Array }
/** Filed under the world without the player's pieces, as the routes themselves are: a house changes neither. */
const charts = new WeakMap<TerrainData, Passages>()
const byPlan = new WeakMap<WhaleSharkPlan, Passages>()
export function passagesOf(data?: TerrainData): Passages | undefined {
  return data && charts.get(unbuilt(data))
}

/**
 * Stamp the itinerary once, never the visible animals. The homes survey and
 * the small camera window can visit cells in either order, across the seam.
 * Publish only the finished chart. The next settled sea replaces it.
 */
export function* chartPassages(data: TerrainData, plan: WhaleSharkPlan): Generator<SliceStep> {
  // A reset can reuse a saved route after another sea replaced its chart.
  const known = byPlan.get(plan)
  if (known) { charts.set(unbuilt(data), known); return }
  const n = Math.max(1, Math.round(plan.size / SWIM_CELL)), cell = plan.size / n
  const depth = new Float32Array(n * n)
  const routes = new Uint8Array(depth.length)
  const passing = new Float32Array(depth.length)
  const stamp = (x: number, z: number, reach: number, d: number, family: number, extra: number) => {
    const u = x / cell + n / 2, v = z / cell + n / 2
    const r = reach / cell
    for (let j = Math.floor(v - r); j <= Math.floor(v + r); j++) {
      for (let i = Math.floor(u - r); i <= Math.floor(u + r); i++) {
        const k = ((j % n + n) % n) * n + (i % n + n) % n
        depth[k] = Math.max(d, depth[k])
        routes[k] |= 1 << family
        passing[k] = Math.max(passing[k], d + extra)
      }
    }
  }
  for (const family of plan.families) {
    const length = Math.max(...family.members.map(m => m.length))
    const width = Math.max(...family.members.map(m => Math.abs(m.slotX))) + length
    // A layer has room for both tips of a swept tail and its pitch.
    // At a vent the adults and young circle on separate rings.
    const layer = length * .65
    for (const leg of family.legs) {
      if (leg.kind === 'linger') {
        stamp(leg.x, leg.z, width + leg.ringR * 2, plan.sea - leg.y + 3 * layer, family.index, 2 * layer)
        continue
      }
      for (let k = 1; k < leg.cum.length; k++) {
        const count = Math.ceil((leg.cum[k] - leg.cum[k - 1]) / (cell / 2))
        const x = leg.path[2 * k - 2], z = leg.path[2 * k - 1]
        const d = plan.sea - Math.min(leg.pathY[k - 1], leg.pathY[k]) + 2 * layer
        for (let a = 0; a <= count; a++) {
          const f = a / Math.max(1, count)
          stamp(x + f * (leg.path[2 * k] - x), z + f * (leg.path[2 * k + 1] - z), width + cell / 4, d, family.index, 2 * layer)
        }
      }
    }
    yield
  }
  // Where two itineraries cross, a whole formation can pass under
  // another. Count distinct families, never repeated visits by one.
  for (let k = 0; k < depth.length; k++) {
    if (routes[k] & (routes[k] - 1)) depth[k] = passing[k]
  }
  const watch = plan.watch
  // Allow a full dive beneath a hull with the flukes pointing down.
  if (watch) stamp(watch.x, watch.z, watch.radius, watch.radius / WHALE_RADIUS * (8 + 15 + WHALE_REACH), 0, 0)
  const chart = { sea: plan.sea, depth }
  byPlan.set(plan, chart)
  charts.set(unbuilt(data), chart)
}
