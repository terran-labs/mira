/**
 * Glacial's polar bears (#1012) as groups of the ground animal system. The owner, 24 December
 * 2026: "Give some cute, peaceful polar bears, too." A mother with two cubs, and a bear on its own
 * further along the shore. Their bodies and gaits are in polarBear.ts and polarBearSpecies.ts.
 *
 * Their ground is the land or the top of the frozen sea, whichever is higher (habitat.ts), so a
 * round takes them down the beach and out onto the ice, where the one furthest out is where they
 * fish. Neither species has a gait faster than a walk.
 */
import { legDistance, type CreatureGroup, type GroupSpec, type MemberSpec } from '../plan'
import type { CreatureGround } from '../pose'
import { BEAR_GROUPS } from '../../../../shared/creatureEvents'
import type { BearKind } from './polarBear'
import { POLAR_BEAR, POLAR_CUB } from './polarBearSpecies'

export interface BearMember { kind: BearKind; name: string; salt: number; spec: MemberSpec }

const bear = (kind: BearKind, name: string, salt: number, scale: number, lag: number, side: number): BearMember =>
  ({ kind, name, salt, spec: { species: kind === 'cub' ? POLAR_CUB : POLAR_BEAR, scale, lag, side } })

/** In order of march: the mother leads and her cubs follow, one close at her heel and one dawdling. */
export const BEAR_FAMILIES: readonly (readonly BearMember[])[] = [
  [bear('mother', 'Polar bear mother', 0xc41d7, .92, 0, 0), bear('cub', 'Polar bear cub', 0xd2e93, .42, 1.8, 1.5), bear('cub', 'Small polar bear cub', 0xe70b5, .38, 4, -1.4)],
  [bear('lone', 'Polar bear', 0xf3a61, 1.08, 0, 0)],
]
if (BEAR_FAMILIES.some((family, g) => family.length !== BEAR_GROUPS[g]) || BEAR_FAMILIES.length !== BEAR_GROUPS.length) {
  throw new Error('The polar bears and their room record shape disagree')
}

/** The steepest ground a bear walks, rise over run. */
const BEAR_MAX_SLOPE = .3
export const BEAR_HOME_RADIUS = 52

/** Bear group `g` at a home on the shore. `linger` scales how long it stays at each place. */
export function bearGroup(g: number, home: { x: number; z: number }, linger: number): GroupSpec {
  return {
    id: 70 + g,
    home: { x: home.x, z: home.z, radius: BEAR_HOME_RADIUS },
    members: BEAR_FAMILIES[g].map(m => m.spec),
    stops: 4,
    drinks: false,
    linger: [40 * linger, 110 * linger],
    // No coarser: the planner lets a smoothed path cross a cell's width of blocked ground, and on
    // a 1.2 m grid that let these animals through anything, each other included (#1012).
    cell: .75,
    // A cub walks round its sibling instead of through it, and they stand a little apart to allow it.
    courteous: true,
    spread: .6,
    reach: 42,
    maxSlope: BEAR_MAX_SLOPE,
  }
}

/**
 * The sea ice is level. A slide gets its start on a downhill approach, then runs out
 * over solid ice. Work out that stretch once from the actual route. Never turn a
 * visit, a turn in place, or a walk across a water-filled lead into a slide.
 */
export function bearSlide(group: CreatureGroup, index: number, ground: CreatureGround,
  ice: (x: number, z: number) => boolean): (time: number) => number {
  const member = group.members[index], scale = member.spec.scale
  const room = member.spec.species.radius * scale
  for (const leg of member.legs) {
    const { path: p } = leg
    if (leg.still || p.length < 4 * room) continue
    const approach = Math.ceil(3 / p.ds)
    for (let i = approach; i < p.n; i++) {
      // Most of the round is level. Only ask about open water after
      // a downhill approach, then only while the path stays straight.
      if (!(ground(p.x[i - approach], p.z[i - approach]) > ground(p.x[i], p.z[i]) + .095)) continue
      const start = i, first = start * p.ds + room, limit = first + 6 * scale
      let last = first
      // A failed sample also ends the approach. Resume just beyond it.
      for (; i < p.n; i++) {
        if (i > start && !(p.hx[i] * p.hx[start] + p.hz[i] * p.hz[start] > .94)) break
        const x = p.x[i], z = p.z[i]
        const dx = p.hz[i] * .47 * scale, dz = -p.hx[i] * .47 * scale
        if (!ice(x, z) || !ice(x + dx, z + dz) || !ice(x - dx, z - dz)) break
        last = Math.min(i * p.ds - room, limit)
        if (last === limit) break
      }
      if (last - first < 2.6 * scale) continue
      return time => {
        const clock = time + group.phase - leg.start
        const into = (clock % group.cycle + group.cycle) % group.cycle - leg.pre
        if (into <= 0 || into >= leg.move) return 0
        const s = legDistance(leg, into)
        const t = Math.max(0, Math.min(1, Math.min(s - first, last - s) / scale))
        return t * t * (3 - 2 * t)
      }
    }
  }
  return () => 0
}
