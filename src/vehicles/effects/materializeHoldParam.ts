/**
 * World-scoped materialization hold duration (seconds), kept in its own tiny module so
 * `server/room.ts` can import and validate `materialize.hold`'s `betaDefault` without pulling
 * every cosmetic materialization slider into the legacy 8 KiB welcome payload (#538).
 */
import { defineParam } from '../../../shared/params'

export const materializeHold = defineParam({
  id: 'materialize.hold',
  label: 'Materialize hold (seconds)',
  group: 'Vehicle looks',
  scope: 'world',
  default: 1,
  betaDefault: 2.2,
  min: 0,
  max: 4,
  step: 0.05,
})
