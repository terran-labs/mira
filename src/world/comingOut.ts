/**
 * World arch (#993): where the person will be when a crossing's picture gives way.
 *
 * What is made only near a person (an animal's body, a trail, a worn seam) finds them by the camera, the vehicle or a
 * saved place. Behind a crossing's picture all of those may still be in the world that is being left. Until the picture
 * gives way this is the one place to ask for instead: what stands near it is made then, in pieces, and what does not
 * waits as after any arrival.
 *
 * Null outside a covered crossing, so always with rings off: everybody then looks as they always did.
 */
export interface ComingOut { readonly x: number; readonly y: number; readonly z: number }

let place: ComingOut | null = null

/** Said by the terrain: before the first of the new world's animals, and null as the picture goes or its world is given up. */
export function comesOutAt(at: ComingOut | null): void { place = at }
export const comingOut = (): ComingOut | null => place

/**
 * How much farther than it is seen a thing is made ready, metres: the 60 m within which it would be made in one go in play,
 * and as much again for a driver who is let go while the picture still stands.
 */
export const EXIT_ROOM = 120
