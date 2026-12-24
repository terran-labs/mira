/**
 * Glacial's polar bears (#1012) as groups of the ground animal system. The owner, 24 December
 * 2026: "Give some cute, peaceful polar bears, too." A mother with two cubs, and a bear on its own
 * further along the shore. Their bodies and gaits are in polarBear.ts and polarBearSpecies.ts.
 *
 * Their ground is the land or the top of the frozen sea, whichever is higher (habitat.ts), so a
 * round takes them down the beach and out onto the ice, where the one furthest out is where they
 * fish. Neither species has a gait faster than a walk.
 */
import type { GroupSpec, MemberSpec } from '../plan'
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
export const BEAR_MAX_SLOPE = .3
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
