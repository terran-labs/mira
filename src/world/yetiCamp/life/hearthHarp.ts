import { coatRadius } from '../../creatures/glacialFauna/yetiCrowd'
import { misses, track } from '../../creatures/glacialFauna/yetiForage'
import type { HarpWork } from '../../creatures/glacialFauna/yetiHarpWalk'
import type { CreaturePath } from '../../creatures/plan'

/** The gap between the sleds and the clothes line. The blades look back
 * across the coals. The musician comes up behind them, outside the seats. */
export function hearthHarp(work: HarpWork, across: number, behind: number,
  walkable: (path: CreaturePath, index: number) => boolean) {
  const { site, group, paths, ground, seed } = work
  const { hearth: h, approach: a, seats, parking } = site
  const point = (u: number, v: number) => ({ x: h.x + u * a.z + v * a.x, z: h.z + v * a.z - u * a.x })
  const c = point(7.24, 1.34)
  const angle = Math.atan2(a.x, a.z) - Math.PI / 2 - .16
  const hx = Math.sin(angle), hz = Math.cos(angle)
  const local = (u: number, v: number) => ({ x: c.x - u * hz - v * hx, z: c.z + u * hx - v * hz })
  const mark = local(across, behind)
  const y = ground(mark.x, mark.z)
  if (!Number.isFinite(y) || !work.free(c.x, c.z, 1.55) ||
      paths.some(({ i, path }) => !misses(path, c, coatRadius(i) + 1.45)) ||
      seats.some((s, i) => Math.hypot(s.x - c.x, s.z - c.z) < coatRadius(i) + 1.45)) return
  // The seat fixes hand height. The feet can sink into uneven powder,
  // but never bridge a drop or bury the resonator.
  for (const u of [-1.24, 0, 1.24]) for (const v of [-.38, .38]) {
    const p = local(u, v)
    if (!(Math.abs(ground(p.x, p.z) - y) < .15)) return
  }
  // Either musician can take the last stretch from the right lantern.
  // The elder crosses inside the parking spot while everyone else sits.
  for (const index of seed % 2 ? [9, 8] : [8, 9]) {
    const { spec } = group.members[index]
    const route = work.approach(index)
    if (index === 9) route.splice(-1, 1, point(0, 7.28), point(2.4, 7.24), point(4.55, 8.55))
    route.push(point(7.12, 7.67), point(9.18, 4.9), local(across, behind + 1.2), mark)
    const path = track(route, () => false, () => true, h, spec.species.turnRadius * spec.scale)
    if (path && walkable(path, index)) {
      return { place: { ...c, hx, hz, y, visit: { x: parking.x, z: parking.z, side: -1 as const } }, index, path }
    }
  }
}
