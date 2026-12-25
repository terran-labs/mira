/**
 * Portal settings (#37). `portal.allowed` and `portal.range` are the room's; `gear.gatewayGun` is
 * each player's own (#1038). Registered with identical defaults on beta and production
 * (#680) and clean non-violence labels (tests/ui/wording.test.ts). All are hidden, so no settings
 * list shows them: the portal gun is not open to every player yet (#1075). Values already set stay.
 */
import { defineParam } from '../../../shared/params'

const group = 'Portals'
const scope = 'world' as const

/** Allow players to open linked portal pairs in this world. */
export const portalAllowed = defineParam<boolean>({
  id: 'portal.allowed',
  label: 'Portals allowed',
  group,
  scope,
  default: true,
  hidden: true,
})

/** Maximum placement reach in metres when aiming at terrain or rock surfaces. */
export const portalRange = defineParam<number>({
  id: 'portal.range',
  label: 'Portal reach, m',
  group,
  scope,
  default: 180,
  min: 20,
  max: 400,
  step: 10,
  hidden: true,
})

/**
 * How far the tool reaches from its muzzle, metres, for a value of `portal.range`. The client aims
 * with it and the room checks placements against it, so the two cannot drift apart.
 */
export function portalReach(range: number): number {
  const { min = 20, max = 400 } = portalRange.def
  return Math.max(min, Math.min(max, range))
}

/**
 * Whether this player's gear offers the portal gun (#1038). Off by default on the owner's word,
 * 24 December 2026. Personal on purpose: the room's `portal.allowed` closes every pair and refuses
 * every placement when it is off, while this one only takes the tool out of this player's hands
 * and closes the pair they had open. Pairs other players open are still drawn here and still
 * carry this player.
 */
export const gatewayGunOffered = defineParam<boolean>({
  id: 'gear.gatewayGun',
  label: 'Portals in my gear',
  group: 'Input',
  scope: 'client',
  default: false,
  hidden: true,
})
