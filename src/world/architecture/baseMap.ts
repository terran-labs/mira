import type { SpaceBasePlan } from './grammar'

type Flat = { x: number; z: number }

/** What a map shows of a base: its raised roads and each way in, in world metres from the base's centre (#542). */
export interface BaseMap {
  readonly roads: readonly { readonly points: readonly Flat[]; readonly closed: boolean }[]
  /** Where each ramp meets the ground, and the unit direction a driver takes up it. */
  readonly entries: readonly (Flat & { readonly dx: number; readonly dz: number })[]
}

/** Two ramp toes this close are one way in: an apron and the ramp it leads to, or a pair side by side (m). */
const SAME_ENTRY = 14

export function baseMap(plan: SpaceBasePlan, yaw: number): BaseMap {
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const flat = ([x, , z]: readonly [number, number, number]): Flat => ({ x: x * c + z * s, z: z * c - x * s })
  const roads: { points: Flat[]; closed: boolean }[] = []
  const toes: (Flat & { dx: number; dz: number })[] = []
  for (const p of plan.primitives) {
    if (p.kind === 'skybridge') roads.push({ points: [flat(p.from), flat(p.to)], closed: false })
    if (p.kind !== 'ramp' && p.kind !== 'overpass') continue
    const points = p.points.map(flat)
    if (points.length < 2) continue
    roads.push({ points, closed: p.kind === 'overpass' && !!p.closed })
    if (p.kind !== 'ramp' || p.openTip || !(p.groundEntry || p.terrainSeated || p.points[0][1] <= 1.5)) continue
    const [toe, next] = points
    const run = Math.hypot(next.x - toe.x, next.z - toe.z) || 1
    toes.push({ ...toe, dx: (next.x - toe.x) / run, dz: (next.z - toe.z) / run })
  }
  // The outermost toe stands for its neighbours: it is the first one a driver reaches.
  toes.sort((a, b) => Math.hypot(b.x, b.z) - Math.hypot(a.x, a.z))
  const entries: typeof toes = []
  for (const toe of toes) {
    if (entries.every(e => Math.hypot(e.x - toe.x, e.z - toe.z) > SAME_ENTRY)) entries.push(toe)
  }
  return { roads, entries }
}
