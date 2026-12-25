import { defineParam } from '../../../shared/params'

const P = { group: 'Graphics', scope: 'client', lobbyGroup: 'Orbits' } as const

/** Requested inner lane radius, capped by the physical space available inside the outer orbit. */
export const orbitInnerRadius = defineParam({
  ...P, id: 'lobby.orbitInnerRadius', label: 'Lobby orbits: inner radius',
  default: 4.02, min: 1.4, max: 4.02, step: 0.01,
})

/** Fraction by which the outermost gap is smaller than the innermost gap. */
export const orbitGapTaper = defineParam({
  ...P, id: 'lobby.orbitGapTaper', label: 'Lobby orbits: outer gap compression',
  default: 0.25, min: 0.05, max: 0.35, step: 0.01,
})

/** Tighten the lobby lanes, with the strongest compression on the outer ellipses. */
export const orbitOuterTightness = defineParam({
  ...P, id: 'lobby.orbitOuterTightness', label: 'Lobby orbits: outer ring tightness',
  default: 1, min: 0, max: 1, step: 0.01,
})

/** Physical gap between neighboring lane envelopes, including their moons. */
export const orbitMinGap = defineParam({
  ...P, id: 'lobby.orbitMinGap', label: 'Lobby orbits: minimum physical gap',
  default: 0.02, min: 0.005, max: 0.05, step: 0.001,
})

/** Brightness of the planetary orbital path lines in the lobby. */
export const orbitLineOpacity = defineParam({
  ...P, id: 'lobby.orbitLineOpacity', label: 'Lobby orbits: path line brightness',
  default: 0.1, min: 0, max: 0.5, step: 0.01,
})

// The lobby's drawn rings (#1073). The owner, 24 December 2026: "the near planets are a little
// farther out and the far planets are a little nearer in ... tighten up the rings more on the
// farther planets without planetary collisions". These shape only what the lobby draws
// (lobbyRingOrbits in Galaxy.ts); the skies of the worlds keep their own orbits.

/** How far from the Sun the innermost world's nearest point is. */
export const ringInnerRadius = defineParam({
  ...P, id: 'lobby.ringInnerRadius', label: 'Lobby rings: innermost ring radius',
  default: 2.7, min: 1.5, max: 3, step: 0.01,
})

/**
 * A parallel public room of a world is drawn as a smaller globe on that world's ring, this far
 * round it, degrees, one either side (publicDirectory.ts places them; the lobby's rings keep room
 * for them), at this share of the world's size.
 */
export const ROOM_ORBIT_PHASES = [72, -72] as const
export const ROOM_GLOBE_SHARE = 0.72

/** Space between the innermost ring and the next: with lobby.ringInnerRadius, it moves one world and no other. */
export const ringInnerGap = defineParam({
  ...P, id: 'lobby.ringInnerGap', label: 'Lobby rings: space outside the innermost ring',
  default: 0.68, min: 0.6, max: 1.6, step: 0.01,
})

/** Space between the rings farther out, before they close up by lobby.ringTaper. */
export const ringGap = defineParam({
  ...P, id: 'lobby.ringGap', label: 'Lobby rings: space between rings',
  default: 1, min: 0.6, max: 1.6, step: 0.01,
})

/** Fraction by which the outermost space between rings is smaller than the innermost. */
export const ringTaper = defineParam({
  ...P, id: 'lobby.ringTaper', label: 'Lobby rings: outer rings closer together',
  default: 0.3, min: 0, max: 0.5, step: 0.01,
})

/**
 * Share of a moon's swing the neighbouring rings stay clear of. At 0 the rings are spaced by
 * lobby.ringGap and lobby.ringTaper alone, so the outer rings close up and a moon passes over its
 * neighbours' lines (never over their globes: lobbyRingOrbits keeps that room). At 1 a moon never
 * crosses a line, and the rings either side of its world stand that much farther apart.
 */
export const ringMoonRoom = defineParam({
  ...P, id: 'lobby.ringMoonRoom', label: 'Lobby rings: room kept for a moon',
  default: 0, min: 0, max: 1, step: 0.01,
})

/** Tilt of the drawn rings against the system's plane, as a share of each ring's own tilt. */
export const ringTilt = defineParam({
  ...P, id: 'lobby.ringTilt', label: 'Lobby rings: tilt',
  default: 1, min: 0, max: 1.5, step: 0.01,
})
