import type { Point, StockParts } from '../omega/stockGeometry'
import { BAJA_LIP, BAJA_ROCKER_X, BAJA_TUB_X, bajaCrease, bajaPanelX, bajaRocker } from './shape'
import { belt, satin, tail, trim, type Pair } from './variantPanels'

const rearFold = tail + 0.28
const noseFold = 2.56
const cut = 0.009

/** Clip the steel against the rocker and split the two sloping edges of
 * each cut at the shoulder. Both door planes then end on the same line. */
function opening(path: Pair[]) {
  const line: Pair[] = []
  for (const [i, [y, h]] of path.entries()) {
    if (i) {
      const [a, z] = path[i - 1]
      const cuts: Pair[] = []
      for (const level of [bajaRocker, bajaCrease]) {
        const from = z + cut - level(a), to = h + cut - level(y)
        if (from * to < 0) {
          const edge = a + (y - a) * from / (from - to)
          cuts.push([edge, level(edge)])
        }
      }
      line.push(...cuts.sort((a, b) => a[0] - b[0]))
    }
    if (h + cut >= bajaRocker(y)) line.push([y, h + cut])
  }
  return line
}

export function bajaOutline([front, rear]: Pair[][]): Pair[] {
  const leading = opening(front)
  // Finish the metal on the same line as the lower edge of the frunk.
  // Only the folded cladding below this seam runs down to the bumper.
  const [y, z] = leading.pop()!, [a, h] = leading.at(-1)!
  const seam = 0.669
  leading.push([a + (y - a) * (seam - h) / (z - h), seam], [y, seam], [noseFold, seam])
  return [[tail + 0.012, 0.69], [rearFold, 0.715], ...opening(rear), ...leading]
}

/** A small rolled highlight separates the window plane from the turned
 * lower sheet. Above each wheel the cut runs through the fold itself. */
export function bajaSection(y: number, lo: number, tuck: number, side: number, near: boolean): Point[] {
  const fold = Math.max(bajaCrease(y), lo + 0.009)
  const point = (z: number, d = 0): Point => [side * (bajaPanelX(y, z) - tuck - d), y, z]
  return [
    point(belt(y)),
    ...(near ? [point(fold + 0.003), point(fold, 0.0006), point(fold - 0.003), point(lo + 0.002)] : [point(fold)]),
    point(lo, near ? 0.002 : 0),
    point(lo, 0.018),
    point(fold, 0.018),
    point(belt(y), 0.018),
  ]
}

/** Build the rolled arch around the unchanged tire clearance contour.
 * At the nose the outward fold turns in to the bumper end cap, never
 * continuing as a vertical leg in front of the tire. */
export function bajaArch(kit: StockParts, path: Pair[], side: number, front: boolean, level: 0 | 1 | 2) {
  const sections = path.map(([y, z], j) => {
    const a = path[j - 1], b = path[j + 1]
    const tangent = (p: Pair, q: Pair) => Math.atan2(q[1] - p[1], q[0] - p[0])
    const angle = !a ? tangent(path[j], b) : !b ? tangent(a, path[j]) : (tangent(a, path[j]) + tangent(path[j], b)) / 2
    const nose = front && !b
    const beam = !front && j <= 1
    const crown = j === 2 || j === 3
    const lip = nose ? 1.002 : beam ? BAJA_LIP - 0.012 : crown ? BAJA_LIP : !a || !b ? 1.123 : 1.184
    const dy = nose ? 0.019 : -0.094 * Math.sin(angle)
    const dz = nose ? 0.066 : crown ? 0.084 : 0.094 * Math.cos(angle)
    const p = (x: number, u: number): Point => [side * x, y + dy * u, z + dz * u]
    const root = Math.min(lip - 0.024, bajaPanelX(y + dy, z + dz) - 0.012)
    if (level === 2) return [p(root, 0), p(lip, 0), p(root, 1)]
    if (level === 1) return [p(BAJA_TUB_X, 0), p(lip, 0), p(lip, 0.68), p(root, 1), p(BAJA_TUB_X, 0.34)]
    return [
      p(BAJA_TUB_X, 0), p(lip - 0.012, 0), p(lip - 0.003, 0.05), p(lip, 0.12),
      p(lip, 0.62), p(lip - 0.004, 0.69), p(lip - 0.012, 0.74),
      p(root, 1), p(root - 0.018, 0.71), p(BAJA_TUB_X, 0.34),
    ]
  })
  kit.rings(trim, sections, 0)
}

export function bajaReturns(kit: StockParts, side: number, paths: Pair[][], near: boolean) {
  const [front, rear] = paths
  bajaArch(kit, front, side, true, near ? 0 : 1)
  bajaArch(kit, rear, side, false, near ? 0 : 1)
  const p = (x: number, y: number, z: number): Point => [side * x, y, z]

  // Fold the sill behind the arch feet and seat it on the narrow pan.
  const begin = opening(rear).at(-1)![0], end = opening(front)[0][0]
  const aft = rear.at(-1)![0], fore = front[0][0]
  kit.rings(trim, [[begin, aft], [end, fore]].map(([y, foot]) => {
    const z = bajaRocker(y)
    return [
      p(BAJA_ROCKER_X - 0.019, y, z + 0.01), p(BAJA_ROCKER_X + 0.006, y, z),
      p(1.116, foot, 0.425), p(1.097, foot, 0.392),
      p(0.862, foot, 0.338), p(BAJA_TUB_X - 0.014, foot, 0.346), p(BAJA_TUB_X - 0.014, y, z),
    ]
  }), 0)
  if (near) kit.rings(satin, [aft + 0.052, fore - 0.052].map(y => [
    p(1.09, y, 0.432), p(1.147, y, 0.431), p(1.153, y, 0.415),
    p(1.128, y, 0.397), p(1.085, y, 0.403),
  ]), 0)
}
