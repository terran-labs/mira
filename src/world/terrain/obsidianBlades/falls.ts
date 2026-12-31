import { Vector3 } from 'three/webgpu'
import { worldGravity } from '../../../../shared/params'
import { buildFallSheet } from '../../water/falls'
import { waterRiverMaxSpeed } from '../../water/params'
import type { LavaRiver, LavaRiverPoint } from '../lava'
import { rng } from '../noise'
import type { Shard } from './shape'

type Ground = { heightAt(x: number, z: number): number }
type Row = LavaRiverPoint & { fall: { dx: number; dz: number; half: number } }
type River = Pick<LavaRiver, 'points' | 'glassLips' | 'width'>

interface Fall {
  p: LavaRiverPoint
  q: LavaRiverPoint
  dx: number
  dz: number
  run: number
  rows: Row[]
  half: number
  outer: number
}

/** The terrain cutter leaves a straight reach above each lip. The final
 * grid triangle can be several metres lower than the rock across it. */
const BACK = 4

/** Test the whole curtain against the finished terrain, including the
 * receiving edge. The glass field and river use exactly the same fit. */
export function* glassFalls(ground: Ground, river: River, sea: number): Generator<Fall> {
  for (const i of river.glassLips ?? []) {
    const p = river.points[i], q = river.points[i + 1]
    if (!p || !q || q.y <= sea) continue
    const length = Math.hypot(q.x - p.x, q.z - p.z)
    if (length < .1) continue
    const dx = (q.x - p.x) / length, dz = (q.z - p.z) / length
    // A corner of the last terrain triangle can stand up through the
    // toe. Try landing slightly farther into the receiving reach before
    // giving up the channel width. Sample across at 12.5 cm intervals.
    for (const [fraction, extra] of [[.76, 0], [.76, .65], [.63, 0], [.63, .65], [.5, 0], [.36, 0]]) {
      const run = length + extra, width = river.width * fraction
      const toe = { x: q.x + extra * dx, y: q.y, z: q.z + extra * dz }
      const sheet = buildFallSheet(ground, p, toe, width, worldGravity.value, waterRiverMaxSpeed.value, true, 8)
      if (!sheet) continue
      const a = sheet.getAttribute('position')
      const rows: Row[] = []
      for (let k = 0; k < a.count; k += 2) {
        const half = .5 * Math.hypot(a.getX(k + 1) - a.getX(k), a.getZ(k + 1) - a.getZ(k))
        const t = k / (a.count - 2)
        rows.push({ x: p.x + dx * run * t, y: a.getY(k), z: p.z + dz * run * t, fall: { dx, dz, half } })
      }
      sheet.dispose()
      yield { p, q, dx, dz, run, rows, half: width * .5, outer: river.width * .5 + 3 }
      break
    }
  }
}

/** Replace the downhill strip, including the last few metres over the
 * sill. Keeping one indexed ribbon makes the flow coordinate continuous
 * from the upper channel to the pool. The falling film adds no buoyancy. */
export function lavaFallLine(ground: Ground, river: River, line: readonly LavaRiverPoint[], sea: number): readonly (LavaRiverPoint | Row)[] {
  if (!river.glassLips?.length) return line
  const result = line.slice()
  for (const { p, q, dx, dz, run, rows, half } of glassFalls(ground, river, sea)) {
    const start = result.findIndex(o => Math.hypot(p.x - o.x, p.z - o.z) < .01)
    let end = result.findIndex(o => Math.hypot(q.x - o.x, q.z - o.z) < .01)
    if (start < 1 || end <= start) continue
    while (end + 1 < result.length && Math.hypot(result[end + 1].x - p.x, result[end + 1].z - p.z) <= run + .12) end++
    let first = start
    while (first > 0 && Math.hypot(result[first - 1].x - p.x, result[first - 1].z - p.z) <= BACK + .25) first--
    const approach: Row[] = []
    for (let k = BACK; k > 0; k--) {
      approach.push({ x: p.x - dx * k, z: p.z - dz * k, y: p.y + .04 + .01 * k, fall: { dx, dz, half } })
    }
    result.splice(first, end - first + 1, ...approach, ...rows)
  }
  return result
}

/** One glass weir and two overlapping broken plates on each side. The
 * inner faces sit just inside the narrowest part of the arc. The upper
 * plate catches the crest and the lower one runs into the channel bed. */
export function glassSill({ p, q, dx, dz, run, half, outer, rows }: Fall): Shard[] {
  const foot = q.y - 2.5
  const throat = Math.min(...rows.map(r => r.fall.half)) - .18
  const shards: Shard[] = []
  const point = (u: number, v: number, y: number) => new Vector3(p.x + dx * v - dz * u, y, p.z + dz * v + dx * u)
  const seed = Math.floor(p.x * 41 + p.z * 71), random = rng(seed)
  function slab(points: Vector3[]) {
    const n = points.length, top = points.map((_, i) => i)
    for (let i = 0; i < n; i++) points.push(points[i].clone().setY(foot))
    const faces = [{ loop: top, broken: .6 }, { loop: top.map(i => 2 * n - 1 - i), broken: 1 }]
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      faces.push({ loop: [i, i + n, j + n, j], broken: .14 })
    }
    const height = Math.max(...points.map(v => v.y)) - foot
    shards.push({ points, faces, height, turn: Math.atan2(dx, dz), driftX: 0, driftZ: 0,
      foot, seed: seed + shards.length })
  }
  slab([point(-outer, -BACK - .4, p.y - .35), point(outer, -BACK - .4, p.y - .35),
    point(outer, 0, p.y - .46), point(-outer, 0, p.y - .46)])
  for (const side of [-1, 1]) {
    // The corner break starts beyond the widest part of the stream.
    // The five corners of the top share one plane, keeping it convex.
    function plate(inner: number, back: number, front: number, high: number, low: number, setback: number) {
      const fall = (high - low) / (front - back)
      const shift = Math.min(setback, (front - back) * .8)
      const rise = random() * 1.35 - .2
      const corner = half + .18
      const top = [point(side * inner, back, high), point(side * outer, back, high + rise),
        point(side * outer, front - shift, low + shift * fall + rise),
        point(side * corner, front, low + rise * (corner - inner) / (outer - inner)), point(side * inner, front, low)]
      slab(side > 0 ? top : top.reverse())
    }
    const joint = run * (.39 + .19 * random())
    plate(throat, -BACK - .8, joint, p.y + .6 + random(), p.y + .15, 1.8 + random() * 2)
    // Keep the top of the lower plate above the parabola at its
    // steepest unsupported point, even with an early joint.
    plate(throat - .12, joint - .18, run + .76 + random() * .12, p.y + .33, q.y + .75, 1.3 + random())
  }
  return shards
}
