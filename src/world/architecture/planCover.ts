/**
 * What of a base hangs over water, as the pieces its shade in the caustics is drawn from
 * (water/sunCover.ts, #1085): every raised road, bridge and deck of a plan with water under it.
 */
import type { SpaceBasePlan } from './grammar'

/** A line or a spot in world metres, `grow` metres wide all round, with its underside's height. */
export interface CoverPiece { outline: number[]; grow: number; underside: number }

/** Straight runs a ring deck is drawn as. */
const RING_RUNS = 20

export function planCover(at: { x: number; y: number; z: number; yaw: number }, plan: SpaceBasePlan, wet: (x: number, z: number) => boolean): CoverPiece[] {
  const pieces: CoverPiece[] = []
  const c = Math.cos(at.yaw), s = Math.sin(at.yaw)
  /** One straight run between two points of the plan, kept where any of its length is over water. */
  const run = (a: readonly [number, number, number], b: readonly [number, number, number], grow: number, thickness: number): void => {
    const ax = at.x + a[0] * c + a[2] * s, az = at.z - a[0] * s + a[2] * c, bx = at.x + b[0] * c + b[2] * s, bz = at.z - b[0] * s + b[2] * c
    if (!wet(ax, az) && !wet((ax + bx) / 2, (az + bz) / 2) && !wet(bx, bz)) return
    pieces.push({ outline: ax === bx && az === bz ? [ax, az] : [ax, az, bx, bz], grow, underside: at.y + Math.min(a[1], b[1]) - thickness })
  }
  for (const p of plan.primitives) {
    if (p.kind === 'ramp' || p.kind === 'overpass') {
      for (let i = 1; i < p.points.length; i++) run(p.points[i - 1], p.points[i], p.halfWidth, p.thickness)
      if (p.kind === 'overpass' && p.closed) run(p.points[p.points.length - 1], p.points[0], p.halfWidth, p.thickness)
    } else if (p.kind === 'skybridge') run(p.from, p.to, p.halfWidth, p.thickness)
    else if (p.kind === 'deck') {
      const hole = p.innerRadius ?? 0
      if (hole <= 0.2) { run([p.x, p.y, p.z], [p.x, p.y, p.z], p.radius, p.thickness); continue }
      const middle = (p.radius + hole) / 2
      const on = (k: number): [number, number, number] => [p.x + Math.cos(k * 2 * Math.PI / RING_RUNS) * middle, p.y, p.z + Math.sin(k * 2 * Math.PI / RING_RUNS) * middle]
      for (let k = 0; k < RING_RUNS; k++) run(on(k), on(k + 1), (p.radius - hole) / 2, p.thickness)
    }
  }
  return pieces
}
