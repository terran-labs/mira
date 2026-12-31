import { Vector3 } from 'three/webgpu'
import { worldGravity } from '../../../../shared/params'
import { buildFallSheet } from '../../water/falls'
import { waterRiverMaxSpeed } from '../../water/params'
import type { LavaRiver, LavaRiverPoint } from '../lava'
import { rng } from '../noise'
import type { Shard } from './shape'

type Ground = { heightAt(x: number, z: number): number }
export interface FallSection {
  dx: number; dz: number; half: number
  /** Flight fraction, signed split centre in half widths and half gap in metres. */
  t: number; split: number; gap: number
}
type Row = LavaRiverPoint & { fall: FallSection }
const fallSeed = (p: LavaRiverPoint) => Math.floor(p.x * 41 + p.z * 71)
type River = Pick<LavaRiver, 'points' | 'glassLips' | 'width'>

export interface Fall {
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
      const random = rng(fallSeed(p) ^ 0x1372)
      // Leave the centre of the channel clear even on the narrowest
      // accepted drop. The fracture has to fit beside the running line.
      const opening = Math.min(1.38, width * (.033 + random() * .043))
      const offset = Math.max(.21 + .17 * random(), (1.2 * (opening + .22) + .15) / (width * .5))
      const split = (random() > .5 ? 1 : -1) * offset
      const pull = random() * .42 - .12, curl = random() * 4
      for (let k = 0; k < a.count; k += 2) {
        const half = .5 * Math.hypot(a.getX(k + 1) - a.getX(k), a.getZ(k + 1) - a.getZ(k))
        const t = k / (a.count - 2)
        // The streams pull apart at the lip and meet again in the pool.
        const gap = opening * (1 + pull * t + .08 * Math.sin(12 * t + curl)) * Math.min(1, (1 - t) * 18)
        rows.push({ x: p.x + dx * run * t, y: a.getY(k), z: p.z + dz * run * t, fall: { dx, dz, half, t, split, gap } })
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
      approach.push({ x: p.x - dx * k, z: p.z - dz * k, y: p.y + .04 + .01 * k, fall: {
        dx, dz, half, t: -k / BACK, split: rows[0].fall.split, gap: rows[0].fall.gap * Math.max(0, 1 - k / 2),
      } })
    }
    result.splice(first, end - first + 1, ...approach, ...rows)
  }
  return result
}

/** Only the fitted toe can throw sparks, never a rejected terrain step. */
export function fallImpacts(line: readonly (LavaRiverPoint | Row)[]) {
  return line.flatMap(r => 'fall' in r && r.fall.t === 1
    ? [{ x: r.x, y: r.y, z: r.z, dx: r.fall.dx, dz: r.fall.dz, half: r.fall.half }]
    : [])
}

/** Break the rim into independent courses. Each course encloses just the
 * part of the arc at its height. Across the bank the fault runs back
 * into the terrain, leaving the hillside exposed beside the wet edge. */
export function glassSill({ p, q, dx, dz, run, half, outer, rows }: Fall): Shard[] {
  const foot = q.y - 2.5, shards: Shard[] = []
  const point = (u: number, v: number, y: number) => new Vector3(p.x + dx * v - dz * u, y, p.z + dz * v + dx * u)
  const seed = fallSeed(p), random = rng(seed)
  // Translate the entire top plane to make the base. A leaning plate
  // remains convex and the wheel hull has exactly the drawn corners.
  function slab(points: Vector3[], thickness: number, lean = 0, rake = 0) {
    const n = points.length, top = points.map((_, i) => i)
    const offset = new Vector3(dx * rake - dz * lean, -thickness, dz * rake + dx * lean)
    for (let i = 0; i < n; i++) points.push(points[i].clone().add(offset))
    const faces = [{ loop: top, broken: .65 }, { loop: top.map(i => 2 * n - 1 - i), broken: 1 }]
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      faces.push({ loop: [i, i + n, j + n, j], broken: .1 + random() * .32 })
    }
    const base = Math.min(...points.map(v => v.y)), height = Math.max(...points.map(v => v.y)) - base
    shards.push({ points, faces, height, turn: Math.atan2(dx, dz), driftX: 0, driftZ: 0,
      foot: base, seed: seed + shards.length })
  }
  // A backing face below both streams, buried at the upper end.
  const back = -BACK - .4, bed = p.y - .41
  slab([point(-outer, back, bed), point(outer, back, bed),
    point(outer, 0, bed), point(-outer, 0, bed)], bed - foot, 0, .9)
  for (const side of [-1, 1]) {
    let high = p.y + .32 + random() * .74
    while (high > q.y - .15) {
      const low = high - (.86 + random() * 1.86)
      // Include the next row at each joint, including the full lip and
      // toe. A bevel or a change of mesh spacing cannot open a slit.
      let min = half, max = 0, reach = 0
      for (let i = 0; i < rows.length; i++) {
        if (rows[i - 1]?.y < low - .35 || rows[i + 1]?.y > high + .35) continue
        const r = rows[i]
        min = Math.min(min, r.fall.half)
        max = Math.max(max, r.fall.half)
        reach = Math.max(reach, (r.x - p.x) * dx + (r.z - p.z) * dz)
      }
      // Push one edge of each course under the next. Bound the shear
      // by the width of the smaller stream so it cannot be dammed.
      const lean = (random() - .5) * Math.min(1.35, half * .24)
      const inward = min - Math.min(.17 + random() ** 2 * .76, half * .095) - Math.max(0, lean)
      const corner = max + .14 + random() * .18 - Math.min(0, lean)
      const end = Math.min(outer, corner + 1.22 + random() * 2.2)
      const front = reach + .18 + random() ** 2 * 1.05
      const rear = high >= p.y ? back : -.4 - random() * 1.8
      const cut = Math.min(front - rear - .15, 1.7 + random() * 3.7)
      const dip = (random() - .68) * .73, pitch = (random() - .55) * .2
      const at = (u: number, v: number) => point(side * u, v, high + .31 + (u - min) * dip + (v - reach) * pitch)
      const breakBack = Math.min(front - reach - .13, (corner - inward) * (.24 + random() * .85))
      const top = [at(inward, rear), at(end, rear), at(end, front - cut),
        at(corner, front), at(inward, front - breakBack)]
      slab(side > 0 ? top : top.reverse(), high - low + .79, side * lean, .81 * random() - .04)
      high = low
    }
  }

  // One tilted fragment interrupts the upper sill. Its broad root sits
  // behind the opening, with a narrower chipped corner at the lip.
  const { split, gap } = rows[0].fall
  const u = half * split, h = p.y + .32 + random() * 1.06, w = gap + .22
  const cant = (.28 + random() * .48) * Math.sign(split)
  const crest = (du: number, v: number) => point(u + du * w, v, h + du * cant - v * .14)
  slab([crest(-1.2, -1.9), crest(.82, -1.9), crest(1.16, .28), crest(.2, 1.1), crest(-1, .7)],
    h - p.y + 2.1, .17 * Math.sign(split), .46)

  // A broken corner caught in the chute partly hides the point where
  // the two streams meet. It is embedded in the bed and in the sill.
  const rise = Math.min((p.y - q.y) * .33, 1.3 + random() * 2.1)
  const side = Math.sign(split)
  // A slanting break in the backing catches the light through the split.
  const ledge = (a: number, b: number) => point(u + a * w, b, p.y - 1.25 + a * side * .94 - b * .27)
  slab([ledge(-1, -.5), ledge(1.1, -.5), ledge(.68, 1.5), ledge(-.3, 2), ledge(-.88, .91)],
    (p.y - q.y) * .59, -.54 * side, .82)
  const toe = (a: number, b: number) => point(u + a * w, b, q.y + rise - (b - run) * .23 + a * side * .68)
  slab([toe(-1, -.15), toe(1.13, 0), toe(.82, run - .5), toe(.04, run + .19), toe(-.56, run - .4)],
    rise + 2.3, .35 * side, .44)
  return shards
}
