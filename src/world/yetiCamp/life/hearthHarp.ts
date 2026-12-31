import { coatRadius } from '../../creatures/glacialFauna/yetiCrowd'
import { misses, track } from '../../creatures/glacialFauna/yetiForage'
import type { HarpWork } from '../../creatures/glacialFauna/yetiHarpWalk'
import type { CreaturePath } from '../../creatures/plan'

/** Place the Ice Harp beside the Ceremonial Drum/Gong on the left arc of the
 * hearth (#1670) so both instruments and their musicians share one cohesive
 * tribal jam stage facing across the coals. Falls back to the right bay only
 * if sloping terrain rejects the left jam stage on a seed. */
export function hearthHarp(work: HarpWork, across: number, behind: number,
  walkable: (path: CreaturePath, index: number) => boolean) {
  const { site, group, paths, ground, seed } = work
  const { hearth: h, approach: a, seats, parking } = site
  const point = (u: number, v: number) => ({ x: h.x + u * a.z + v * a.x, z: h.z + v * a.z - u * a.x })
  const baseYaw = Math.atan2(a.x, a.z)

  const candidates: readonly { side: -1 | 1; u: number; v: number; angle: number; rimProfiles: readonly [number, number][] }[] = [
    // Primary jam-session stage: camp-left beside the drum (-1.82, -2.02), blades facing the drummer and hearth.
    // Primary rim profile tapers cleanly inward past the entrance lantern so outer cave-approach lamps stay clear on every seed.
    { side: -1, u: -6.50, v: -.75, angle: baseYaw + Math.PI / 2 + .42, rimProfiles: [[9.56, 8.80], [9.56, 9.56]] },
    // Fallback right-side bay if terrain slopes steeply or outer approach lamps crowd the left rim.
    { side: 1, u: 7.15, v: 1.34, angle: baseYaw - Math.PI / 2 + .42, rimProfiles: [[9.56, 9.56]] },
  ]

  for (const cand of candidates) {
    const c = point(cand.u, cand.v)
    const hx = Math.sin(cand.angle), hz = Math.cos(cand.angle)
    const local = (u: number, v: number) => ({ x: c.x - u * hz - v * hx, z: c.z + u * hx - v * hz })
    const mark = local(across, behind)
    const way = local(across, behind + 1.07)
    const y = ground(c.x, c.z)
    if (!(Math.abs(ground(mark.x, mark.z) - y) < .14) || !work.free(c.x, c.z, 1.55) ||
        paths.some(({ i, path }) => !misses(path, c, coatRadius(i) + 1.45)) ||
        seats.some((s, i) => Math.hypot(s.x - c.x, s.z - c.z) < coatRadius(i) + 1.45)) continue
    // The middle fixes hand height. The feet can sink into uneven powder,
    // but never bridge a drop or bury the resonator.
    let level = true
    for (const u of [-1.24, 0, 1.24]) for (const v of [-.38, .38]) {
      const p = local(u, v)
      if (!(Math.abs(ground(p.x, p.z) - y) < .15)) level = false
    }
    if (!level) continue
    // Compute the exact rim exit angle directly behind `way` so the approach curves smoothly inward without bulging outside r = 9.6 m.
    const dx = way.x - h.x, dz = way.z - h.z
    const wayU = dx * a.z - dz * a.x, wayV = dx * a.x + dz * a.z
    const endT = Math.max(.9, Math.min(1.9, Math.atan2(cand.side * wayU, wayV)))
    const startT = cand.side < 0 ? .42 : .46
    // Preserve seed musician alternation (even -> seat 8, odd -> seat 9).
    for (const index of seed % 2 ? [9, 8] : [8, 9]) {
      const { spec } = group.members[index]
      const coat = coatRadius(index)
      const onOtherSide = (cand.side < 0 && index === 8) || (cand.side > 0 && index === 9)
      for (const [rStart, rEnd] of cand.rimProfiles) {
        const route = work.approach(index).slice(0, -1)
        if (onOtherSide) route.push(point(0, 7.28), point(cand.side * 2.4, 7.24))
        for (let i = 0; i <= 12; i++) {
          const t = startT + (endT - startT) * (i / 12)
          const blend = t <= .85 ? 0 : Math.min(1, (t - .85) / .35)
          const rimR = rStart + (rEnd - rStart) * blend
          route.push(point(cand.side * rimR * Math.sin(t), rimR * Math.cos(t)))
        }
        route.push(way, mark)
        const path = track(route, () => false, () => true, h, spec.species.turnRadius * spec.scale)
        if (!path || !walkable(path, index)) continue
        // Ensure full coat clearance from outer approach lamps/obstacles surveyed in `work.free`.
        let clear = true
        for (let k = 0; k < path.n; k += 4) {
          if (!work.free(path.x[k], path.z[k], coat)) { clear = false; break }
        }
        if (clear && work.free(mark.x, mark.z, coat)) {
          return { place: { ...c, hx, hz, y, visit: { x: parking.x, z: parking.z, side: cand.side } }, index, path }
        }
      }
    }
  }
}
