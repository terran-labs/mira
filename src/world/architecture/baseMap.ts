import { wrapDelta } from '../../../shared/wrap'
import type { SpaceBasePlan } from './grammar'
import type { SpaceBasePlacement } from './spaceBaseLayout'

type Flat = { x: number; z: number }

/** What a map shows of a base: its raised roads and each way in, in world metres from the base's centre (#542). */
export interface BaseMap {
  readonly roads: readonly { readonly points: readonly Flat[]; readonly closed: boolean }[]
  /** Where each ramp meets the ground, and the unit direction a driver takes up it. */
  readonly entries: readonly (Flat & { readonly dx: number; readonly dz: number })[]
}

/** Two ramp toes this close are one way in: an apron and the ramp it leads to, or a pair side by side (m). */
const SAME_ENTRY = 14

/** One plan on the map, and where it stands from the middle of the mark that shows it. */
interface Part { readonly plan: SpaceBasePlan; readonly yaw: number; readonly x: number; readonly z: number }

export const baseMap = (plan: SpaceBasePlan, yaw: number): BaseMap => mapOf([{ plan, yaw, x: 0, z: 0 }])

function mapOf(parts: readonly Part[]): BaseMap {
  const roads: { points: Flat[]; closed: boolean }[] = []
  const toes: (Flat & { dx: number; dz: number })[] = []
  for (const { plan, yaw, x: atX, z: atZ } of parts) {
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const flat = ([x, , z]: readonly [number, number, number]): Flat => ({ x: atX + x * c + z * s, z: atZ + z * c - x * s })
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
  }
  // The outermost toe stands for its neighbours: it is the first one a driver reaches.
  toes.sort((a, b) => Math.hypot(b.x, b.z) - Math.hypot(a.x, a.z))
  const entries: typeof toes = []
  for (const toe of toes) {
    if (entries.every(e => Math.hypot(e.x - toe.x, e.z - toe.z) > SAME_ENTRY)) entries.push(toe)
  }
  return { roads, entries }
}

/** Things built with less than this between them are one place on the map (m). */
const SAME_PLACE = 40

/**
 * One mark for each place somebody has built, however many pieces stand there. The first thing built that is
 * worth finding (`SpaceBasePlacement.landmark`) holds the mark, so it stays put while the place grows round it.
 * A ramp, a race gate or a fountain on its own is not a place.
 */
export function builtPlaces(placements: readonly SpaceBasePlacement[], size: number): { x: number; z: number; base: BaseMap }[] {
  const left = [...placements], places: { x: number; z: number; base: BaseMap }[] = []
  for (let i = left.findIndex(p => p.landmark); i >= 0; i = left.findIndex(p => p.landmark)) {
    const near = left.splice(i, 1), [mark] = near
    for (const p of near) {
      for (let k = left.length - 1; k >= 0; k--) {
        const q = left[k], apart = Math.hypot(wrapDelta(p.x, q.x, size), wrapDelta(p.z, q.z, size))
        if (apart < p.footprintRadius + q.footprintRadius + SAME_PLACE) near.push(...left.splice(k, 1))
      }
    }
    places.push({ x: mark.x, z: mark.z, base: mapOf(near.flatMap(({ plan, yaw, x, z }) =>
      plan ? [{ plan, yaw, x: wrapDelta(mark.x, x, size), z: wrapDelta(mark.z, z, size) }] : [])) })
  }
  return places
}
