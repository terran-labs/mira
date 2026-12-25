/**
 * The whales' sky floor (issue #1089): settings shared by the game and the room.
 *
 * World-scoped settings decide where the floor's markers are, so every player in a room must
 * hold the same value. Client-scoped settings change only how it is drawn on this screen.
 *
 * No renderer imports here: the room server may load this file.
 */
import { defineParam } from './params'

const W = { group: 'Water: Sky floor', scope: 'world' as const }
const C = { group: 'Water: Sky floor', scope: 'client' as const }

/** The floor's horizon ring, metres from its centre stone. The zenith is the centre. */
export const skyFloorRadius = defineParam<number>({
  ...W, id: 'water.skyFloorRadius', label: 'Sky floor horizon radius (m)', default: 30, min: 16, max: 48, step: 1,
})
/** Drawn at all on this screen. Placed by graphics level (src/core/quality.ts). */
export const skyFloorDrawn = defineParam<number>({
  ...C, id: 'water.skyFloor', label: 'Sky floor', default: 1, min: 0, max: 1, step: 1,
})
/** How much of the fixed coral chart is drawn: 0 the horizon ring only, 1 every ring and spoke. Placed by graphics level. */
export const skyFloorDetail = defineParam<number>({
  ...C, id: 'water.skyFloorDetail', label: 'Sky floor chart detail', default: 1, min: 0, max: 1, step: 1,
})
/** Size of every marker stone against its designed size. */
export const skyFloorStoneScale = defineParam<number>({
  ...C, id: 'water.skyFloorStoneScale', label: 'Sky floor stone size (scale)', default: 1, min: 0.5, max: 2, step: 0.05,
})
/** The stones' and coral heads' own soft light, which the deep floor is found by. 0 none. */
export const skyFloorGlow = defineParam<number>({
  ...C, id: 'water.skyFloorGlow', label: 'Sky floor glow', default: 1, min: 0, max: 3, step: 0.05,
})
