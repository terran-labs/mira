import { coatRadius } from '../../creatures/glacialFauna/yetiCrowd'
import { misses, track } from '../../creatures/glacialFauna/yetiForage'
import type { HarpWork } from '../../creatures/glacialFauna/yetiHarpWalk'
import type { CreaturePath } from '../../creatures/plan'

/** The gap between the sleds and the visitor sign. The blades look back
 * across the coals. The musician comes up behind them, outside the seats. */
export function hearthHarp(work: HarpWork, across: number, behind: number,
  walkable: (path: CreaturePath, index: number) => boolean) {
  const { site, group, paths, ground, seed } = work
  const { hearth: h, approach: a, seats, parking } = site
  const point = (u: number, v: number) => ({ x: h.x + u * a.z + v * a.x, z: h.z + v * a.z - u * a.x })
  const c = point(7.15, 1.34)
  const angle = Math.atan2(a.x, a.z) - Math.PI / 2 + .42
  const hx = Math.sin(angle), hz = Math.cos(angle)
  const local = (u: number, v: number) => ({ x: c.x - u * hz - v * hx, z: c.z + u * hx - v * hz })
  const mark = local(across, behind)
  const y = ground(c.x, c.z)
  if (!(Math.abs(ground(mark.x, mark.z) - y) < .14) || !work.free(c.x, c.z, 1.55) ||
      paths.some(({ i, path }) => !misses(path, c, coatRadius(i) + 1.45)) ||
      seats.some((s, i) => Math.hypot(s.x - c.x, s.z - c.z) < coatRadius(i) + 1.45)) return
  // The middle fixes hand height. The feet can sink into uneven powder,
  // but never bridge a drop or bury the resonator.
  for (const u of [-1.24, 0, 1.24]) for (const v of [-.38, .38]) {
    const p = local(u, v)
    if (!(Math.abs(ground(p.x, p.z) - y) < .15)) return
  }
  // Either musician can take the last stretch from the right lantern.
  // The elder crosses inside the parking spot while everyone else sits.
  for (const index of seed % 2 ? [9, 8] : [8, 9]) {
    const { spec } = group.members[index]
    const route = work.approach(index).slice(0, -1)
    if (index === 9) route.push(point(0, 7.28), point(2.4, 7.24))
    // Follow the rim of the surveyed clearing around the lantern. The
    // straight chord cuts through it, the outer meadow may be impassable.
    for (let i = 0; i <= 10; i++) {
      const t = .46 + .074 * i
      route.push(point(9.56 * Math.sin(t), 9.56 * Math.cos(t)))
    }
    route.push(local(across, behind + 1.07), mark)
    const path = track(route, () => false, () => true, h, spec.species.turnRadius * spec.scale)
    if (path && walkable(path, index)) {
      return { place: { ...c, hx, hz, y, visit: { x: parking.x, z: parking.z, side: -1 as const } }, index, path }
    }
  }
}
