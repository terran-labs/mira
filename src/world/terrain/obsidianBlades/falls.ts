import { drain } from '../../../core/sliced'
import { RIVER_DRAPE_DEPTH, riverTriangleProbe } from '../lava'
import { Vector3 } from 'three/webgpu'
import { worldGravity } from '../../../../shared/params'
import { buildFallSheet } from '../../water/falls'
import { waterRiverMaxSpeed } from '../../water/params'
import type { LavaRiver, LavaRiverPoint } from '../lava'
import { SPILL_STEPS, type SpillRow } from '../fireSpill'
import { length2D, rng } from '../noise'
import { glassWave } from './direction'
import type { Shard } from './shape'

type Ground = { heightAt(x: number, z: number): number }
export interface FallSection {
  dx: number; dz: number; half: number
  /** Flight fraction, signed split centre in half widths and half gap in metres. */
  t: number; split: number; gap: number
  /** Blend from the continuous upstream river to the two streams. */
  feeder?: number
  /** A seated crater stream has two independent shores and no flying sheet. */
  spill?: { left: number; right: number; squeeze: number }
  vertices?: ReturnType<typeof fittedSection>
}
type Row = LavaRiverPoint & { fall: FallSection }
const fallSeed = (p: LavaRiverPoint) => Math.floor(p.x * 41 + p.z * 71)
type River = Pick<LavaRiver, 'points' | 'glassLips' | 'width'>

export interface Fall {
  ground: Ground
  start: number
  end: number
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
export function* glassFalls(ground: Ground, river: River, sea: number, line: readonly LavaRiverPoint[] = river.points): Generator<Fall> {
  for (const i of river.glassLips ?? []) {
    const p = river.points[i], q = river.points[i + 1]
    if (!p || !q || q.y <= sea) continue
    // A seated channel can enter the sea before its planned toe. Reject
    // that site for both the glass hulls and the ribbon.
    const start = line.findIndex(o => length2D(p.x - o.x, p.z - o.z) < .01)
    const end = line.findIndex(o => length2D(q.x - o.x, q.z - o.z) < .01)
    if (start < 1 || end <= start || line[start].y < sea || line[end].y < sea) continue
    const length = length2D(q.x - p.x, q.z - p.z)
    if (length < .1) continue
    const dx = (q.x - p.x) / length, dz = (q.z - p.z) / length
    // A corner of the last terrain triangle can stand up through the
    // toe. Try landing slightly farther into the receiving reach before
    // giving up the channel width. Sample across at 12.5 cm intervals.
    for (const [fraction, extra] of [[.76, 0], [.76, .65], [.63, 0], [.63, .65], [.5, 0], [.36, 0]]) {
      const run = length + extra, width = river.width * fraction
      const toe = { x: q.x + extra * dx, y: q.y, z: q.z + extra * dz }
      const sheet = buildFallSheet(ground, p, toe, width, worldGravity.value, waterRiverMaxSpeed.value, true, 8, glassWave)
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
        const half = .5 * length2D(a.getX(k + 1) - a.getX(k), a.getZ(k + 1) - a.getZ(k))
        const t = k / (a.count - 2)
        // The streams pull apart at the lip and meet again in the pool.
        const gap = opening * (1 + pull * t + .08 * glassWave(12 * t + curl)) * Math.min(1, (1 - t) * 18)
        rows.push({ x: p.x + dx * run * t, y: a.getY(k), z: p.z + dz * run * t, fall: { dx, dz, half, t, split, gap } })
      }
      sheet.dispose()
      yield { ground, start, end, p, q, dx, dz, run, rows, half: width * .5, outer: river.width * .5 + 3 }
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
  for (const { p, dx, dz, run, rows, half, start, end: toe } of glassFalls(ground, river, sea, result)) {
    let end = toe
    while (end + 1 < result.length && length2D(result[end + 1].x - p.x, result[end + 1].z - p.z) <= run + .12) end++
    // Follow the seated upstream channel, including steep cells. Ease the
    // last few metres onto the tangent of the falling sheet. A straight
    // extension of the lip can leave a cut end across a bend in the river.
    const approach: Row[] = []
    let first = start, distance = 0
    const reach = 28, rim = rows[0].fall
    while (first > 0 && distance < reach) {
      const a = result[first], b = result[--first]
      const length = length2D(b.x - a.x, b.z - a.z)
      if (length < .001) continue
      const steps = Math.ceil(length)
      for (let j = 1; j <= steps; j++) {
        const f = j / steps, k = distance + length * f
        const t = Math.min(1, k / reach)
        const level = a.y + (b.y - a.y) * f
        const round = Math.min(1, k / BACK)
        const flare = Math.min(1, k / 4)
        approach.push({
          x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f,
          y: p.y + Math.max(.02 * k * (1 - t), level - p.y) * round * round,
          fall: {
            dx, dz,
            half: half + (river.width * .5 + 1.25 - half) * flare * flare * (3 - 2 * flare),
            t: -t, split: rim.split, gap: rim.gap * Math.max(0, 1 - k / 2),
            feeder: Math.min(1, Math.max(0, (k - 2) / 2)),
          },
        })
      }
      distance += length
    }
    // A joint between steep stretches can be much closer than one
    // channel width. Turn across a chord so the inside shore cannot fold
    // back on itself at that joint.
    for (let i = 0; i < approach.length; i++) {
      const a = approach[i - 5] ?? p, b = approach[Math.min(i + 5, approach.length - 1)]
      const length = length2D(a.x - b.x, a.z - b.z)
      if (!length) continue
      const { fall } = approach[i]
      const turn = Math.min(1, -fall.t * 2)
      const u = dx + ((a.x - b.x) / length - dx) * turn
      const v = dz + ((a.z - b.z) / length - dz) * turn
      const mag = length2D(u, v)
      if (mag > .01) {
        fall.dx = u / mag
        fall.dz = v / mag
      }
    }
    const cols = 2 * Math.max(2, Math.round(river.width / 3)) + 3
    for (const row of [...approach, ...rows]) row.fall.vertices = fittedSection(ground, row, cols, sea)
    result.splice(first, end - first + 1, ...approach.reverse(), ...rows)
  }
  return result
}

// Keep the same transverse samples at every quality, including before a
// deferred ribbon exists. The render mesh and the liquid probe use the
// same vertices, diagonals and break between the streams.
function fittedSection(ground: Ground, row: Row, cols: number, sea: number) {
  const f: FallSection = row.fall
  const cut = Math.max(1, Math.min(cols - 3, Math.round((cols - 2) * .5 * (1 + f.split))))
  const offsets = new Float32Array(cols), xyz = new Float32Array(3 * cols)
  const centre = f.half * f.split
  for (let j = 0; j < cols; j++) {
    let u = j <= cut
      ? -f.half + (f.half + centre - f.gap) * j / cut
      : f.half - (f.half - centre - f.gap) * (cols - 1 - j) / (cols - 2 - cut)
    if (f.feeder) u += (f.half * (2 * j / (cols - 1) - 1) - u) * f.feeder
    offsets[j] = u
    const x = Math.fround(row.x - f.dz * u), z = Math.fround(row.z + f.dx * u)
    let y = row.y
    if (f.t < 0) {
      const g = ground.heightAt(x, z), tuck = Math.min(1, -f.t * 7)
      if (!j || j === cols - 1) y += Math.min(0, g - .45 - y) * tuck
      else {
        const core = Math.min(1, Math.max(0, (.9 - Math.abs(u) / f.half) * 5))
        const depth = Math.min(tuck, (1 + f.t) * 4) * RIVER_DRAPE_DEPTH
        y += Math.max(0, g + depth - y) * core
      }
    }
    xyz[3 * j] = x
    xyz[3 * j + 1] = Math.max(sea, y)
    xyz[3 * j + 2] = z
  }
  return { xyz, offsets, cut }
}

/** Seat the stream between the two measured banks. Keep a submerged
 * skirt on either side so the cooled margin can roll down into the bed. */
export function spillRibbon(ground: Ground, line: ReturnType<typeof lavaFallLine>, spill: readonly SpillRow[], width: number) {
  const first = spill[0], last = spill[spill.length - 1]
  const at = (p: SpillRow) => line.findIndex(r => length2D(r.x - p.x, r.z - p.z) < .001)
  const lo = at(first), hi = at(last)
  if (lo < 0 || hi <= lo || line.slice(lo, hi + 1).some(p => 'fall' in p)) return
  // Widen back to the river on its inclined surface. Index these rows
  // too, otherwise a wheel could float on the old width of the approach.
  const approach = (index: number, dir: number, inner: SpillRow) => {
    const extension: SpillRow[] = []
    for (let j = index + dir; j > 0 && j + 1 < line.length; j += dir) {
      const p = line[j], a = line[j - 1], b = line[j + 1]
      if ('fall' in p || 'fall' in a || 'fall' in b) break
      const length = length2D(b.x - a.x, b.z - a.z)
      if (length < .001) break
      const dx = (b.x - a.x) / length, dz = (b.z - a.z) / length
      const run = length2D(p.x - inner.x, p.z - inner.z)
      const step = length2D(run, p.y - inner.y) / 6
      const extend = (sign: number, side: number) => {
        const rise = ground.heightAt(p.x - dz * side * sign, p.z + dx * side * sign) - p.y
        const next = side + step * (rise > 0 ? .7 + .3 / (1 + rise) : 1)
        return next < width / 2 ? next : width / 2
      }
      const left = extend(-1, inner.left), right = extend(1, inner.right)
      if (left + right >= width) break
      inner = { ...p, dx, dz, left, right }
      extension.push(inner)
    }
    return extension
  }
  const before = approach(lo, -1, first).reverse(), after = approach(hi, 1, last)
  const banks = [...before, ...spill, ...after]
  const cols = 2 * SPILL_STEPS + 3
  const rows: Row[] = banks.map((p, row) => {
    const { left, right, dx, dz } = p
    const offsets = new Float32Array(cols), xyz = new Float32Array(cols * 3)
    for (let i = 0; i < cols; i++) {
      const k = i - SPILL_STEPS - 1
      const skirt = !i || i === cols - 1
      const off = !i ? -left - 1.25 : i === cols - 1 ? right + 1.25 : k * (k < 0 ? left : right) / SPILL_STEPS
      offsets[i] = off
      xyz[3 * i] = p.x - dz * off
      xyz[3 * i + 2] = p.z + dx * off
      const bed = ground.heightAt(xyz[3 * i], xyz[3 * i + 2])
      const atBank = k / SPILL_STEPS
      const roll = atBank * atBank * atBank * atBank
      const shoulder = p.y - (p.y - bed - .16) * roll
      const onApproach = row < before.length || row >= before.length + spill.length
      xyz[3 * i + 1] = skirt ? Math.min(p.y, bed - .45)
        : onApproach ? Math.min(p.y, bed + RIVER_DRAPE_DEPTH, shoulder) : p.y
    }
    const half = (left + right) / 2
    return { ...p, fall: {
      dx, dz, half, t: -1, split: 0, gap: 0,
      spill: { left, right, squeeze: 1 - 2 * half / width },
      vertices: { xyz, offsets, cut: -1 },
    } }
  })
  const ribbon = [...line.slice(0, lo - before.length), ...rows, ...line.slice(hi + 1 + after.length)]
  const read = sectionProbe(rows)
  // Within the reach a miss means dry rock, even inside the old full
  // width. Outside it, leave the original upstream and downstream tests.
  const start = banks[0], end = banks[banks.length - 1]
  const reach = length2D(end.x - start.x, end.z - start.z) + width
  function surface(x: number, z: number) {
    const u = x - start.x, v = z - start.z
    if (u * u + v * v > reach * reach) return
    const fromStart = u * start.dx + v * start.dz
    const fromEnd = (end.x - x) * end.dx + (end.z - z) * end.dz
    if (fromStart < -.001 || fromEnd < -.001) return
    const y = read(x, z)
    if (y > -Infinity) return y
    // Float32 vertices can put the terminal edge a few microns inside
    // the planned joint. Retry within the same millimetre of tolerance,
    // along the stream only. Never fall back to the old full-width bed.
    if (fromStart < .001) return read(x + (.001 - fromStart) * start.dx, z + (.001 - fromStart) * start.dz)
    if (fromEnd < .001) return read(x - (.001 - fromEnd) * end.dx, z - (.001 - fromEnd) * end.dz)
    return y
  }
  return { ribbon, surface, banks }
}

/** Index only the short approach. Do not change the ordinary river's
 * sampling density, the bank setback or the water below the fall. */
export function feederSurface(ribbon: ReturnType<typeof lavaFallLine>) {
  const rows = ribbon.filter((p): p is Row => 'fall' in p && !p.fall.spill && p.fall.t <= 0)
  if (rows.length) return sectionProbe(rows)
}

function sectionProbe(rows: Row[]) {
  const cols = rows[0].fall.vertices!.offsets.length
  const pos = new Float32Array(rows.length * cols * 3)
  const ix = new Uint32Array((rows.length - 1) * (cols - 1) * 6)
  let k = 0
  for (let i = 0; i < rows.length; i++) {
    const { fall } = rows[i]
    pos.set(fall.vertices!.xyz, i * cols * 3)
    if (!i || rows[i - 1].fall.t === 0) continue
    k = connectFallRows(ix, k, (i - 1) * cols, cols, rows[i - 1].fall, fall)
  }
  return drain(riverTriangleProbe(pos, ix.subarray(0, k)))
}

/** Skip the same stones in the solid and visible strips. */
export function connectFallRows(indices: Uint16Array | Uint32Array, k: number, first: number,
  cols: number, previous: FallSection, current: FallSection) {
  const split = previous.feeder || current.feeder ? -1 : current.vertices!.cut
  for (let j = 0; j < cols - 1; j++) {
    if (j === split) continue
    const a = first + j
    indices[k++] = a
    indices[k++] = a + 1
    indices[k++] = a + cols
    indices[k++] = a + 1
    indices[k++] = a + cols + 1
    indices[k++] = a + cols
  }
  return k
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
export function glassSill({ ground, p, q, dx, dz, run, half, outer, rows }: Fall): Shard[] {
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
    shards.push({ points, faces, height, dirX: dx, dirZ: dz, driftX: 0, driftZ: 0,
      foot: base, seed: seed + shards.length })
  }
  // A backing face below both streams, buried at the upper end.
  const back = -BACK - .4, bed = p.y - .41
  slab([point(-half, back, bed), point(half, back, bed),
    point(half, 0, bed), point(-half, 0, bed)], bed - foot, 0, .9)
  // Project the wet edge back along the lean of each plate. Fitting the
  // projected points encloses the entire arc between them as well. Only
  // the inside corner projects from the hill. Bury the long outside edge.
  const drop = p.y - q.y
  const highSide = random() > .5 ? 1 : -1
  for (const side of [-1, 1]) {
    const hill = (u: number, v: number) => ground.heightAt(p.x + dx * v - side * dz * u, p.z + dz * v + side * dx * u)
    if (rows.every(r => hill(r.fall.half + .2, run * r.fall.t) >= r.y)) continue
    const joint = q.y + drop * ((side === highSide ? .51 : .24) + .17 * random())
    const lows = drop < 8 && side !== highSide ? [q.y] : [joint, q.y]
    let high = p.y
    for (const low of lows) {
      // The root can kick either way. Limit lateral travel so the narrow
      // branch stays open and the foot stays inside the reserved bank.
      const depth = high - low
      const lean = (random() < .5 ? -1 : 1) * Math.min(.19 + .24 * random(), half * .13 / depth)
      const rake = Math.min(.22 + .27 * random(), 1.92 / depth)
      const edge = rows.filter((_, i) => !(rows[i - 1]?.y < low || rows[i + 1]?.y > high))
        .map(r => ({ u: r.fall.half - lean * (high - r.y), v: run * r.fall.t - rake * (high - r.y), y: r.y }))
      const inner = Math.min(...edge.map(a => a.u)) - .14 - random() * .22
      const corner = Math.max(...edge.map(a => a.u)) + .18
      const end = outer - Math.max(0, lean * (depth + 2))
      const reach = Math.max(...edge.map(a => a.v))
      const front = reach + .19 + random() * .43
      const rear = back + random() * .74
      const root = -1.55 - random() * 1.2
      const pitch = .23 + random() * .17
      let dip = .22 + random() * .22
      const slope = (u: number, v: number) => (v - reach) * pitch - (u - inner) * dip
      const margin = .22 + random() * .48
      // The terrain is triangulated independently of the plate. Sink the
      // outer edge into the hillside without moving the wet edge off it.
      let topY = 0
      for (let i = 0; i < 5; i++) {
        topY = Math.max(...edge.map(a => a.y - slope(a.u, a.v))) + margin
        let exposed = 0
        for (let j = 0; j <= 6; j++) {
          const v = rear + (root - rear) * j / 6
          const y = topY + slope(end, v)
          exposed = Math.max(exposed, y + .35 - hill(end + lean * (high - y), v + rake * (high - y)))
        }
        if (!exposed || i === 4) break
        dip += exposed / (end - corner)
      }
      const thick = topY - Math.min(...edge.map(a => a.y - slope(a.u, a.v))) + .57
      const at = (u: number, v: number) => {
        const y = topY + slope(u, v)
        return point(side * (u + lean * (high - y)), v + rake * (high - y), y)
      }
      const top = [at(inner, rear), at(end, rear), at(end, root),
        at(corner, front), at(inner, reach + .11)]
      slab(side > 0 ? top : top.reverse(), thick, side * lean * thick, rake * thick)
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
