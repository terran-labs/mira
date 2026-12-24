/**
 * Whale shark families (issue #717): the settings shared by the game and the room.
 *
 * World-scoped settings decide where every family is and what it does, so every player in a
 * room must hold the same value; the room imports this module to validate them. Client-scoped
 * settings change only how a shark is drawn on this screen.
 *
 * No renderer imports here: the room server loads this file.
 */
import { defineParam } from './params'

const W = { group: 'Water: Whale sharks', scope: 'world' as const }
const C = { group: 'Water: Whale sharks', scope: 'client' as const }

/** Families of whale sharks in liquid water oceans. 0 none. */
export const whaleSharksOn = defineParam<number>({
  ...W, id: 'water.whaleSharks', label: 'Whale shark families', default: 1, min: 0, max: 1, step: 1,
})
/** How many families a world's ocean holds, against what its open water can carry. 0 none, 1 as planned, 2 twice. */
export const whaleSharkFamilies = defineParam<number>({
  ...W, id: 'water.whaleSharkFamilies', label: 'Whale shark family count (scale)', default: 1, min: 0, max: 2, step: 0.1,
})
/** Minutes for a family to go round its whole itinerary of migrations, gatherings and pods once. */
export const whaleSharkCycle = defineParam<number>({
  ...W, id: 'water.whaleSharkCycle', label: 'Whale shark itinerary (minutes)', default: 40, min: 10, max: 120, step: 5,
})
/** Cruising speed of a migrating family, m/s. Real whale sharks cruise at 1 to 2; these are game giants. */
export const whaleSharkCruise = defineParam<number>({
  ...W, id: 'water.whaleSharkCruise', label: 'Whale shark cruise speed (m/s)', default: 5, min: 1, max: 12, step: 0.5,
})
/** Shallowest water a planned route may cross, metres: giants keep to open water. Not a limit on where a tow may leave a player (owner, 15 December 2026: stranding is its own adventure). */
export const whaleSharkMinDepth = defineParam<number>({
  ...W, id: 'water.whaleSharkMinDepth', label: 'Whale shark route minimum depth (m)', default: 14, min: 8, max: 40, step: 1,
})
/** Length of an adult, metres, before each animal's own variation. */
export const whaleSharkAdultLength = defineParam<number>({
  ...W, id: 'water.whaleSharkLength', label: 'Whale shark adult length (m)', default: 14, min: 8, max: 22, step: 0.5,
})
/** How often a family's adults rise to breach, per adult per itinerary. 0 never. */
export const whaleSharkBreaches = defineParam<number>({
  ...W, id: 'water.whaleSharkBreaches', label: 'Whale shark breaches per adult per itinerary', default: 1, min: 0, max: 4, step: 0.5,
})

/** Brightness of the spots' glow. 0 unlit spots. */
export const whaleSharkGlow = defineParam<number>({
  ...C, id: 'water.whaleSharkGlow', label: 'Whale shark spot glow', default: 1, min: 0, max: 3, step: 0.05,
})
/** Spot density: 0.6 sparse, 1 true to life, 1.6 dense. */
export const whaleSharkSpots = defineParam<number>({
  ...C, id: 'water.whaleSharkSpots', label: 'Whale shark spot density', default: 1, min: 0.4, max: 2, step: 0.05,
})
/** Glow colour: 0 the sea life's cyan, 1 moonlight white, 2 tinted to the planet's sea (owner's choice, 15 December 2026). */
export const whaleSharkHue = defineParam<number>({
  ...C, id: 'water.whaleSharkHue', label: 'Whale shark glow colour (0 cyan, 1 white, 2 sea tint)', default: 2, min: 0, max: 2, step: 1,
})
/** Body proportions: 0 true to life, 1 long and elegant, 2 heavy (owner's choice, 15 December 2026). Look only: the colliders keep the true shape. */
export const whaleSharkBuild = defineParam<number>({
  ...C, id: 'water.whaleSharkBuild', label: 'Whale shark build (0 true, 1 elegant, 2 heavy)', default: 2, min: 0, max: 2, step: 1,
})
/** Bubble rings blown in pods. 0 none. */
export const whaleSharkBubbles = defineParam<number>({
  ...C, id: 'water.whaleSharkBubbles', label: 'Whale shark bubble rings', default: 1, min: 0, max: 1, step: 0.05,
})

/** Families drawn on this screen, nearest first (set by the quality level, `PRESET_TABLE`). */
export const whaleSharkDrawn = defineParam<number>({
  ...C, id: 'water.whaleSharkDrawn', label: 'Whale shark families drawn', default: 6, min: 0, max: 12, step: 1,
})
/** Sharks within this many metres draw the near shape; 0 never (set by the quality level). */
export const whaleSharkNear = defineParam<number>({
  ...C, id: 'water.whaleSharkNear', label: 'Whale shark full detail within (m)', default: 60, min: 0, max: 120, step: 5,
})
/** Sharks within this many metres draw the mid shape; beyond it the far shape, to `whaleSharkFar`. */
export const whaleSharkMid = defineParam<number>({
  ...C, id: 'water.whaleSharkMid', label: 'Whale shark mid detail within (m)', default: 160, min: 40, max: 300, step: 10,
})
export const whaleSharkFar = defineParam<number>({
  ...C, id: 'water.whaleSharkFar', label: 'Whale shark draw distance (m)', default: 320, min: 80, max: 600, step: 10,
})

/**
 * Strongest pull of a cord tied to a whale shark, in g. Above the cord's own strength
 * (bungee.maxPull) so a breach launches whoever holds on: owner, 15 December 2026, "Vertical
 * yanks off of a breaching whale shark ... This is a feature, not a bug."
 */
export const whaleSharkTowPull = defineParam<number>({
  ...W, id: 'water.whaleSharkTowPull', label: 'Whale shark tow: cord strength (g)', default: 10, min: 2, max: 25, step: 0.5,
})
/** Stiffness of a cord tied to a whale shark (rad/s), at least the cord's own: a breach yanks rather than stretches. */
export const whaleSharkTowStiffness = defineParam<number>({
  ...W, id: 'water.whaleSharkTowStiffness', label: 'Whale shark tow: cord stiffness (rad/s)', default: 3, min: 0.5, max: 4, step: 0.05,
})

/** Room-wide frequency, shared with the room's parameter registry. */
export const botsCreatureTrips = defineParam({
  id: 'bots.creatureTrips', label: 'Bot creature trips per hour', group: 'Bots', scope: 'world',
  default: 12, min: 0, max: 60, step: 1,
})
