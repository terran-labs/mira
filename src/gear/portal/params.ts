/**
 * The room's portal settings (#37): `portal.allowed` and `portal.range`. The room server imports
 * this file, so nothing of the player's own lives here (that is ./access.ts). Registered with
 * identical defaults on beta and production (#680) and clean non-violence labels
 * (tests/ui/wording.test.ts).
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
})

/**
 * How far the tool reaches from its muzzle, metres, for a value of `portal.range`. The client aims
 * with it and the room checks placements against it, so the two cannot drift apart.
 */
export function portalReach(range: number): number {
  const { min = 20, max = 400 } = portalRange.def
  return Math.max(min, Math.min(max, range))
}
