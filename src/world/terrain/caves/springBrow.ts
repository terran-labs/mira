/**
 * The edge of the rock over a spring cave's mouth (#819): where its roof ends and the open air begins, read
 * from the solved rock itself. What hangs from a mouth (roots and vines on Tropic, icicles on Ice) is placed
 * by it, so it follows each cave's own ragged brow and never hangs from nothing.
 */
import type { TerrainData } from '../generate'
import { type CavernPlacement, groundBefore } from './cavernShape'
import { solvedFloorAt, solvedRockAt } from './springSolve'

/** A point on the brow, world metres. */
export interface BrowPoint {
  x: number
  /** The underside of the rock there. */
  y: number
  z: number
  /** Metres to the right of the mouth's middle, looking in, and out from its door. */
  side: number
  out: number
  /** Open height under it, down to the water or the floor, and how much rock there is over it. */
  drop: number
  thick: number
}

/** The least rock a thing can hang from, metres. */
const HOLD = 0.6

/** The roof over a map position by a cave's door: its underside and how thick it is there. Undefined in the open. */
export function springRoofAt(data: TerrainData, c: CavernPlacement, x: number, z: number): { y: number; drop: number; thick: number } | undefined {
  const s = c.solved
  if (!s) return undefined
  const hill = groundBefore(c, data.cell, data.size / 2, x, z), from = s.water + 1.2
  if (hill < from + HOLD || !(solvedRockAt(s, x, from, z) < 0)) return undefined
  let below = solvedRockAt(s, x, from, z)
  for (let y = from; y < hill - HOLD; y += 0.4) {
    const next = solvedRockAt(s, x, y + 0.4, z)
    if (next >= 0) {
      const at = y + 0.4 * below / (below - next)
      if (hill - at < HOLD) return undefined
      return { y: at, drop: at - Math.max(s.water, solvedFloorAt(s, x, z, from) ?? s.water), thick: hill - at }
    }
    below = next
  }
  return undefined
}

/** Rock a hanging needs over it, and the steepest underside it holds to, metres down for each metre along. */
const THICK = 1.7, STEEP = 1.3
/** How far a hanging runs up past the rock's own face: the drawn rock strays this far from the solved one. */
const ROOT = 0.8

/**
 * The underside that something `reach` metres wide can hang from, and the `sink`, how far it must run up into
 * the rock for none of its top to show. Undefined at an edge or on the wall's face, where part of it would
 * hang from air or stick to the wall like a claw.
 */
export function springHoldAt(data: TerrainData, c: CavernPlacement, x: number, z: number, reach: number): { y: number; drop: number; thick: number; sink: number } | undefined {
  const roof = springRoofAt(data, c, x, z)
  if (!roof || roof.thick < THICK) return undefined
  let rise = 0
  for (const [dx, dz] of [[reach, 0], [-reach, 0], [0, reach], [0, -reach]]) {
    const near = springRoofAt(data, c, x + dx, z + dz)
    if (!near) return undefined
    rise = Math.max(rise, Math.abs(near.y - roof.y))
  }
  return rise > STEEP * reach ? undefined : { ...roof, sink: Math.min(rise + ROOT, roof.thick - 0.3) }
}

/**
 * The ground by a cave's door as it is now, worn down where the water has taken the hill's old ground away.
 * `foot` is its lowest point under something `reach` metres wide, so nothing stands with an edge in the air.
 * Undefined where it is too steep or broken to stand on, or deep in under a roof.
 */
export function springFooting(data: TerrainData, c: CavernPlacement, x: number, z: number, reach: number): { y: number; foot: number } | undefined {
  const at = (px: number, pz: number): number | undefined => {
    const hill = groundBefore(c, data.cell, data.size / 2, px, pz)
    for (const under of [0.45, 0.9]) if (solvedRockAt(c.solved!, px, hill - under, pz) < 0) return solvedFloorAt(c.solved!, px, pz, hill - under)
    return hill
  }
  const y = at(x, z)
  if (y === undefined) return undefined
  let foot = y
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]]) {
    const near = at(x + dx * reach, z + dz * reach)
    if (near === undefined || Math.abs(near - y) > 1.2 * reach) return undefined
    foot = Math.min(foot, near)
  }
  return { y, foot }
}

/** The mouth's roof along one line running in from the open air, `side` metres to the right of its middle. */
function* roofInward(data: TerrainData, c: CavernPlacement, side: number, from: number, to: number): Generator<BrowPoint | undefined> {
  const m = c.mouths![0]
  for (let out = from; out >= to; out -= 0.35) {
    const x = m.x + m.outX * out + m.outZ * side, z = m.z + m.outZ * out - m.outX * side, roof = springRoofAt(data, c, x, z)
    yield roof && { x, z, side, out, ...roof }
  }
}

/** The brow from one side of the mouth to the other, a point every `step` metres. Gaps are where there is no roof. */
export function springBrow(data: TerrainData, c: CavernPlacement, step = 0.7): BrowPoint[] {
  const m = c.mouths?.[0], brow: BrowPoint[] = []
  if (!c.solved || !m) return brow
  const wide = m.half + 5
  for (let side = -wide; side <= wide; side += step) for (const p of roofInward(data, c, side, 11, -7)) if (p) { brow.push(p); break }
  return brow
}

/** How far the underside must rise again past a low place for water to leave the rock there, metres. */
const DRIP = 0.12
/** Where it never does, water still lets go of a stretch this near level, metres down for each metre along. */
const LEVEL = 0.4

/**
 * The drip line over a mouth: the low edges of its overhang, where water running down the underside can
 * follow the rock no further. Up to two behind one another on each line in, or failing any, the most level
 * stretch. Under a brow that slopes steeply on down into the cave there is none, and nothing freezes there.
 */
export function springDrips(data: TerrainData, c: CavernPlacement, step = 0.45): BrowPoint[] {
  const m = c.mouths?.[0], drips: BrowPoint[] = []
  if (!c.solved || !m) return drips
  const wide = m.half + 5
  for (let side = -wide; side <= wide; side += step) {
    const line: BrowPoint[] = []
    for (const p of roofInward(data, c, side, 11, -8)) { if (p) line.push(p); else if (line.length) break }
    let low = line[0], high = Infinity, found = 0
    for (const p of line) {
      if (high < Infinity) {
        // Past a drip: the underside has to come down again before there can be another.
        high = Math.max(high, p.y)
        if (p.y > high - DRIP) continue
        high = Infinity; low = p
      } else if (p.y < low.y) low = p
      else if (p.y > low.y + DRIP) {
        drips.push(low)
        if (++found === 2) break
        high = p.y
      }
    }
    if (found) continue
    let level = LEVEL, best: BrowPoint | undefined
    for (let i = 2; i + 2 < line.length; i++) {
      const slope = Math.abs(line[i + 2].y - line[i - 2].y) / (line[i - 2].out - line[i + 2].out)
      if (slope < level) { level = slope; best = line[i] }
    }
    if (best) drips.push(best)
  }
  return drips
}
