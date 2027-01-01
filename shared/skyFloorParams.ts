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

// The room and the sea use the same clock. A phrase waits for the
// chosen elder to be still, so individual intervals vary by a watch.
export const whaleSongRest = defineParam<number>({
  ...W, id: 'water.whaleSongRest', label: 'Mean rest between whale songs (s)', default: 200, min: 120, max: 600, step: 1,
})
export const whaleSongLight = defineParam<number>({
  ...C, id: 'water.whaleSongLight', label: 'Whale song plankton light', default: 1, min: 0, max: 3, step: .05,
})
export const whaleSongVolume = defineParam<number>({
  ...C, id: 'water.whaleSongVolume', label: 'Whale song volume', default: 1, min: 0, max: 2, step: .05,
})

/** The floor's horizon ring, metres from its centre stone. The zenith is the centre. */
export const skyFloorRadius = defineParam<number>({
  ...W, id: 'water.skyFloorRadius', label: 'Sky floor horizon radius (m)', default: 30, min: 16, max: 48, step: 1,
})
/**
 * 1 the whole floor, 0 its centre stone alone. The stone is drawn at every graphics level, because
 * the thread of lights, the map's mark and Search all lead to it. Placed by graphics level (src/core/quality.ts).
 */
export const skyFloorDrawn = defineParam<number>({
  ...C, id: 'water.skyFloor', label: 'Sky floor (0 centre stone only)', default: 1, min: 0, max: 1, step: 1,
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
/** How many small lights rise from the centre stone. Placed by graphics level. */
export const skyFloorLights = defineParam<number>({
  ...C, id: 'water.skyFloorLights', label: 'Sky floor rising lights', default: 220, min: 0, max: 240, step: 10,
})
/** Brightness of the rising lights. 0 none. */
export const skyFloorLightsGlow = defineParam<number>({
  ...C, id: 'water.skyFloorLightsGlow', label: 'Sky floor rising lights glow', default: 1, min: 0, max: 4, step: 0.05,
})
