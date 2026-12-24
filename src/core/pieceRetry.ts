/**
 * Pieces a world loads late (#1008): plants, a truck's sculpted body, a ground texture pack. When one
 * cannot be fetched the world opens without it and asks again after this pause, for as long as
 * the player is there to see it, so it appears by itself once the connection is back.
 */
export const PIECE_RETRY_MS = 5000
