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

/** The brow from one side of the mouth to the other, a point every `step` metres. Gaps are where there is no roof. */
export function springBrow(data: TerrainData, c: CavernPlacement, step = 0.7): BrowPoint[] {
  const m = c.mouths?.[0], brow: BrowPoint[] = []
  if (!c.solved || !m) return brow
  const wide = m.half + 5
  for (let side = -wide; side <= wide; side += step) {
    for (let out = 11; out >= -7; out -= 0.35) {
      const x = m.x + m.outX * out + m.outZ * side, z = m.z + m.outZ * out - m.outX * side
      const roof = springRoofAt(data, c, x, z)
      if (!roof) continue
      brow.push({ x, z, side, out, ...roof })
      break
    }
  }
  return brow
}
