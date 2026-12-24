/**
 * World-scoped Portal settings (#37). Registered with identical defaults on beta and production
 * (#680) and clean non-violence labels (tests/ui/wording.test.ts).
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
