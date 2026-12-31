import { Vector3 } from 'three/webgpu'
import { worldGravity } from '../../../../shared/params'
import { buildFallSheet } from '../../water/falls'
import { waterRiverMaxSpeed } from '../../water/params'
import type { LavaRiver, LavaRiverPoint } from '../lava'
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
    const run = Math.hypot(q.x - p.x, q.z - p.z)
    for (const fraction of [.76, .63, .5, .36]) {
      const width = river.width * fraction
      const sheet = buildFallSheet(ground, p, q, width, worldGravity.value, waterRiverMaxSpeed.value, true)
      if (!sheet) continue
      const dx = (q.x - p.x) / run, dz = (q.z - p.z) / run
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
  for (const { p, q, dx, dz, rows, half } of glassFalls(ground, river, sea)) {
    const start = result.findIndex(o => Math.hypot(p.x - o.x, p.z - o.z) < .01)
    const end = result.findIndex(o => Math.hypot(q.x - o.x, q.z - o.z) < .01)
    if (start < 1 || end <= start) continue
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
export function glassSill({ p, q, dx, dz, run, outer, rows }: Fall): Shard[] {
  const foot = q.y - 2.5
  const throat = Math.min(...rows.map(r => r.fall.half)) - .18
  const shards: Shard[] = []
  const point = (u: number, v: number, y: number) => new Vector3(p.x + dx * v - dz * u, y, p.z + dz * v + dx * u)
  function slab(left: number, right: number, back: number, front: number, high: number, low: number) {
    const points = [point(left, back, high), point(right, back, high), point(right, front, low), point(left, front, low)]
    for (let i = 0; i < 4; i++) points.push(points[i].clone().setY(foot))
    const faces = [{ loop: [0, 1, 2, 3], broken: .6 }, { loop: [7, 6, 5, 4], broken: 1 }]
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4
      faces.push({ loop: [i, i + 4, j + 4, j], broken: .14 })
    }
    shards.push({ points, faces, height: high - foot, turn: Math.atan2(dx, dz), driftX: 0, driftZ: 0,
      foot, seed: Math.floor(p.x * 41 + p.z * 71) + shards.length })
  }
  slab(-outer, outer, -BACK - .4, 0, p.y - .35, p.y - .46)
  for (const side of [-1, 1]) {
    const l = side < 0 ? -outer : throat, r = side < 0 ? -throat : outer
    const joint = run * (.46 + side * .055)
    slab(l, r, -BACK - .7, joint, p.y + 1.55 + side * .38, p.y + .26)
    slab(l - .07, r + .07, joint - .32, run + .85, p.y + .25, q.y + .34)
  }
  return shards
}
