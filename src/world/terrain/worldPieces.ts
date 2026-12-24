/**
 * The code a world's own plants need, fetched when its card opens in the lobby (#1008), so a page that
 * loses its connection after that still opens the whole world. Only modules, a few kilobytes: nothing
 * is built or drawn, and an idle lobby with no card open asks for nothing (#151). Alpine's ground pack
 * is left out for its size (1.3 MB); it arrives in the world. The vehicle needs nothing here: the lobby
 * already holds the chosen one.
 */
const PIECES: Readonly<Record<string, () => Promise<unknown>>> = {
  volcanic: () => import('./fireFlora/FireFlora'),
  mire: () => import('./mireFlora/grove'),
}

/** Resolves when they are here, or could not be fetched: the world itself asks again (pieceRetry.ts). */
export async function fetchWorldPieces(recipe: string): Promise<void> {
  try { await PIECES[recipe]?.() } catch { /* The world asks again. */ }
}
