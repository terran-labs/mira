import { wrapCoord, wrapDelta } from '../../shared/wrap'
import type { WhaleSharkFamily, WhaleSharkMood, WhaleSharkPlan } from '../world/water/whaleSharks/plan'

interface Point { x: number; z: number }
type Member = Point & { mood: WhaleSharkMood }
interface Source {
  clock: { t: number }
  currentPlan(): WhaleSharkPlan
  mapPositions(fi: number): readonly Member[]
}

/** A roaming adult must clear the formation, then swim well back inside to rejoin. */
const LEAVE = 36, REJOIN = 25

export class WhaleSharkMarks {
  readonly points: Point[] = []
  count = 0
  // Plans replace their family objects on world or sea changes. No split carries across.
  private readonly apart = new WeakMap<WhaleSharkFamily, number>()

  update(source: Source | null, enabled: boolean): void {
    this.count = 0
    if (!enabled || !source || !Number.isFinite(source.clock.t)) return
    const { families, size } = source.currentPlan()
    for (let fi = 0; fi < families.length; fi++) {
      const family = families[fi], members = family.members
      const positions = source.mapPositions(fi)
      // Young stay with the pod even when several adults leave. Use a non-roaming
      // member as the origin so neither a solo nor the world seam shifts the group.
      const origin = positions[members.findIndex(isYoung)] ?? positions[0]
      if (!origin) continue
      let x = 0, z = 0, n = 0
      for (let i = 0; i < positions.length; i++) {
        const p = positions[i]
        if (members[i].adult && (p.mood === 'solo' || p.mood === 'curious')) continue
        x += wrapDelta(origin.x, p.x, size)
        z += wrapDelta(origin.z, p.z, size)
        n++
      }
      const cx = origin.x + x / (n || 1), cz = origin.z + z / (n || 1)
      const previous = this.apart.get(family) ?? 0
      let split = 0
      for (let i = 0; i < positions.length; i++) {
        const p = positions[i]
        if (!members[i].adult || (p.mood !== 'solo' && p.mood !== 'curious')) continue
        const radius = previous & (1 << i) ? REJOIN : LEAVE
        if (Math.hypot(wrapDelta(cx, p.x, size), wrapDelta(cz, p.z, size)) > radius) {
          split |= 1 << i
          this.add(p.x, p.z, size)
        } else {
          x += wrapDelta(origin.x, p.x, size)
          z += wrapDelta(origin.z, p.z, size)
          n++
        }
      }
      if (previous !== split) this.apart.set(family, split)
      if (n) this.add(origin.x + x / n, origin.z + z / n, size)
    }
  }

  private add(x: number, z: number, size: number): void {
    const point = this.points[this.count] ??= { x: 0, z: 0 }
    point.x = wrapCoord(x, size)
    point.z = wrapCoord(z, size)
    this.count++
  }
}

function isYoung(member: { adult: boolean }): boolean { return !member.adult }
