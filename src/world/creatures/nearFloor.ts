/** Metres from the eye within which a hero animal keeps its near shape: the Creature Ship Gate (#1731). */
export const HERO_NEAR = 25
/** Where the near shape ends: a level may hold it further out, never closer than the gate. */
export const nearEnd = (metres: number): number => Math.max(HERO_NEAR, metres)
/** Where the far shape starts: at least six metres behind the near one, so the middle shape always has its turn. */
export const farStart = (near: number, metres: number): number => Math.max(near + 6, metres)
