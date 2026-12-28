/**
 * Living arrival (issue #864): the one setting that gates the fuller planting of a world, on
 * land near where a player arrives and on the seabed near its shores.
 *
 * World scoped: it decides where plants stand and which carry colliders, so every player in a
 * room must hold the same value; the room imports this module to validate it. Off by default,
 * and the same on beta and production (#680, tests/core/channel-parity-680.test.ts). With it
 * off a world is exactly what it was before: same plants, same places, same colliders.
 *
 * No renderer imports here: the room server loads this file.
 */
import { defineParam } from './params'

/** Fuller planting on land and seabed. 0 the world as it has been, 1 the living arrival. */
export const floraLivingArrival = defineParam<number>({
  id: 'flora.livingArrival', label: 'Living arrival: fuller planting on land and seabed', group: 'World', scope: 'world',
  default: 0, min: 0, max: 1, step: 1,
})
