import type { RampSpec, SpaceBasePlan } from '../../../world/architecture/grammar'
import type { StudyView } from './links'

type Point = readonly [number, number, number]
type Direction = readonly [number, number]
type Road = { points: readonly Point[]; halfWidth: number; thickness: number }
export type StudyPose = { eye: Point; target: Point; start: Point; heading: number }

function tangent(from: Point, to: Point): Direction {
  const x = to[0] - from[0], z = to[2] - from[2]
  const length = Math.hypot(x, z) || 1
  return [x / length, z / length]
}

function offset(point: Point, [x, z]: Direction, forward: number, across: number, up: number): Point {
  return [point[0] + forward * x - across * z, point[1] + up, point[2] + forward * z + across * x]
}

/** Pick a bend by change of direction over several stations so a single mesh edge cannot win. */
function bend(road: Road): { index: number; score: number; side: number } {
  const points = road.points
  let best = { index: Math.floor(points.length / 2), score: -1, side: 1 }
  for (let i = 3; i < points.length - 3; i++) {
    const a = tangent(points[i - 3], points[i]), b = tangent(points[i], points[i + 3])
    const dot = a[0] * b[0] + a[1] * b[1]
    const score = 1 - dot
    if (score > best.score) best = { index: i, score, side: Math.sign(a[0] * b[1] - a[1] * b[0]) || 1 }
  }
  return best
}

/** Base-local anchors use the built plan so candidate and baseline URLs sample the same feature. */
export function studyPose(plan: SpaceBasePlan, view: StudyView): StudyPose | undefined {
  const roads = plan.primitives.flatMap<Road>(primitive => {
    if (primitive.kind === 'ramp' || primitive.kind === 'overpass') return [primitive]
    if (primitive.kind === 'skybridge') return [{ ...primitive, points: [primitive.from, primitive.to] }]
    return []
  }).filter(road => road.points.length > 1)
  const road = roads[0]
  if (!road) return
  const entry = plan.primitives.find((primitive): primitive is RampSpec =>
    primitive.kind === 'ramp' && primitive.groundEntry === true && primitive.points.length > 1) ?? road
  let curved: Road = road
  let turn = bend(road)
  for (const candidate of roads.slice(1)) {
    const test = bend(candidate)
    if (test.score > turn.score) {
      curved = candidate
      turn = test
    }
  }
  const i = Math.min(turn.index, curved.points.length - 2)
  const apex = curved.points[i]
  const approach = curved.points[Math.max(0, i - 3)]
  const dir = tangent(curved.points[Math.max(0, i - 1)], curved.points[i + 1])
  const driveHeading = ([x, z]: Direction) => Math.atan2(x, z)
  const headingAt = (road: Road, index: number) => driveHeading(tangent(road.points[index], road.points[index + 1]))
  const turnHeading = headingAt(curved, Math.max(0, i - 3))
  const end = entry.points.length - 1
  const tip = entry.points[end]
  const rampDir = tangent(entry.points[Math.max(0, end - 2)], tip)

  if (view === 'landing') {
    const start = Math.max(0, end - 4)
    return { eye: offset(tip, rampDir, -21, entry.halfWidth * 1.75, 13), target: offset(tip, rampDir, -5, 0, 0), start: entry.points[start], heading: headingAt(entry, start) }
  }
  if (view === 'wheel') {
    const index = Math.floor(end / 2)
    const start = entry.points[index]
    const dir = tangent(start, entry.points[index + 1])
    return { eye: offset(start, dir, -9, entry.halfWidth * 0.63, 1.1), target: offset(start, dir, 7, entry.halfWidth * 0.83, 1.1), start, heading: headingAt(entry, index) }
  }
  if (view === 'under') {
    return { eye: offset(apex, dir, -11, -turn.side * (curved.halfWidth + 9), -curved.thickness - 3), target: offset(apex, dir, 3, 0, -curved.thickness * 0.75), start: approach, heading: turnHeading }
  }
  return { eye: offset(apex, dir, -22, -turn.side * (curved.halfWidth + 17), 24), target: offset(apex, dir, 3, 0, 0), start: approach, heading: turnHeading }
}
