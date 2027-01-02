import type { Point, StockParts } from '../omega/stockGeometry'
import { BAJA_LIP, BAJA_ROCKER_X, BAJA_TUB_X, bajaRocker, sideGlassX } from './shape'
import { belt, dark, satin, sheet, steel, tail, trim, type Pair } from './variantPanels'

const rearFold = tail + 0.28
const noseFold = 2.56
const cut = 0.009

/** Split the steel and its liner where each meets the rocker. A single
 * chord across that fold would bury the dark lip in the rear quarter. */
function opening(path: Pair[], offset = cut) {
  const line: Pair[] = []
  for (const [i, [y, h]] of path.entries()) {
    const gap = h + offset - bajaRocker(y)
    if (i) {
      const [a, z] = path[i - 1]
      const last = z + offset - bajaRocker(a)
      if (gap * last < 0) {
        const edge = a + (y - a) * last / (last - gap)
        line.push([edge, bajaRocker(edge)])
      }
    }
    if (gap >= 0 || !offset) line.push([y, h + offset])
  }
  return line
}

export function bajaOutline([front, rear]: Pair[][]): Pair[] {
  return [[rearFold, bajaRocker(rearFold)], ...opening(rear), ...opening(front), [noseFold, 0.62]]
}

/** There is no crease below the window. Only the last few millimetres
 * at the cut turn under. Sweep the tail corner back to the original lens. */
export function bajaSection(y: number, lo: number, tuck: number, side: number, near: boolean): Point[] {
  const topY = y - (rearFold - tail - 0.012) * Math.max(0, 1 - (y - rearFold) / 0.2)
  const point = (u: number, z: number, d: number): Point => [side * (sideGlassX(u, z) - tuck - d), u, z]
  return [
    point(topY, belt(topY), 0),
    ...(near ? [point(y, lo + 0.002, 0), point(y, lo + 0.000586, 0.000586)] : []),
    point(y, lo, near ? 0.002 : 0),
    point(y, lo, 0.018),
    point(topY, belt(topY), 0.018),
  ]
}

/** A slim, dark return hugs the sloped sheet instead of a second
 * projecting fender. Its inside edge is the physical bump stop contour. */
function arch(kit: StockParts, path: Pair[], side: number, front: boolean, near: boolean) {
  const lip = BAJA_LIP - BAJA_ROCKER_X
  const line = opening(path, 0)
  const sections = line.map(([y, z], j) => {
    const a = line[j - 1], b = line[j + 1]
    const tangent = (p: Pair, q: Pair) => Math.atan2(q[1] - p[1], q[0] - p[0])
    const angle = !a ? tangent(line[j], b) : !b ? tangent(a, line[j]) : (tangent(a, line[j]) + tangent(line[j], b)) / 2
    const end = front && j === line.length - 1
    const dy = end ? 0.034 : -0.032 * Math.sin(angle)
    const dz = end ? 0.02 : 0.032 * Math.cos(angle)
    const p = (u: number, depth: number): Point => {
      const at = y + dy * u, h = z + dz * u
      const beam = !front && j === 0
      const width = beam ? BAJA_ROCKER_X - 0.042 : Math.min(BAJA_ROCKER_X, sideGlassX(at, h))
      return [side * (width + depth), at, h]
    }
    const base: Point = [side * BAJA_TUB_X, y, z]
    const inside: Point = [side * BAJA_TUB_X, y + dy * 0.8, z + dz * 0.8]
    if (!near) return [base, p(0, lip), p(1, lip), inside]
    return [base, p(0, -0.002), p(0.14, lip), p(0.78, lip), p(1, 0.002), p(1, -0.019), inside]
  })
  kit.rings(trim, sections, 0)
}

export function bajaReturns(body: StockParts, kit: StockParts, side: number, paths: Pair[][], near: boolean) {
  const [front, rear] = paths
  arch(kit, front, side, true, near)
  arch(kit, rear, side, false, near)
  const p = (x: number, y: number, z: number): Point => [side * x, y, z]

  // Close the two swept ends against the unchanged nose and tailgate.
  sheet(body, steel, [
    p(1, noseFold, belt(noseFold)),
    p(sideGlassX(noseFold, 0.62), noseFold, 0.62),
    p(0.984, noseFold - 0.019, 0.62),
  ], [0, -0.016, 0])
  sheet(body, steel, [
    p(1, tail + 0.012, belt(tail + 0.012)),
    p(BAJA_ROCKER_X, rearFold, bajaRocker(rearFold)),
    p(0.973, tail + 0.055, 0.713),
    p(0.995, tail + 0.019, 1.212),
  ], [0, 0.018, 0])

  // Finish the sill between the two arches with an inward folded skid.
  // The upper corners meet the cut while the feet clear the tire sweep.
  const rearCut = opening(rear)
  const begin = rearCut.at(-1)![0], end = opening(front)[0][0]
  const aft = rear.at(-1)![0], fore = front[0][0]
  kit.rings(trim, [[begin, aft], [end, fore]].map(([y, foot]) => {
    const z = bajaRocker(y)
    return [
      p(1.194, y, z + 0.012), p(BAJA_ROCKER_X, y, z - 0.001),
      p(BAJA_ROCKER_X, foot, 0.436), p(1.193, foot, 0.392),
      p(0.862, foot, 0.338), p(BAJA_TUB_X - 0.014, foot, 0.346), p(BAJA_TUB_X - 0.014, y, z),
    ]
  }), 0)
  kit.rings(dark, [rearFold, rearCut[0][0]].map(y => [
    p(1.19, y, bajaRocker(y) + 0.012), p(1.219, y, bajaRocker(y)),
    p(1.209, y, 0.724), p(0.94, y, 0.699), p(0.94, y, 0.764),
  ]), 0)
  if (near) kit.rings(satin, [aft + 0.052, fore - 0.052].map(y => [
    p(1.208, y, 0.46), p(1.224, y, 0.453), p(1.224, y, 0.433),
    p(1.194, y, 0.398), p(1.182, y, 0.403),
  ]), 0)
}
