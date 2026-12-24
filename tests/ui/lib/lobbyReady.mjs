// The galaxy lobby, ready to use. Since 8 December 2026 (3a858055b, "Defer world and vehicle shader
// compilation out of the galaxy lobby to first world entry") the covered lobby runs no world
// simulation before entry: `game.tick` stays at 0 until a world is entered, and only the 15 Hz
// lobby tick (Game.stepLobbyTick) runs. A lobby check therefore waits for the lobby itself: the
// boot finished, the galaxy drawing, quality settled and the lower-right buttons on screen. Checks
// that need the simulation (a world in play) keep waiting on `game.tick` after entering one.

/** A predicate for page.waitForFunction: true once the lobby is usable. */
export const lobbyUsable = () => {
  const { game, shell } = window.mira ?? {}
  const dock = document.querySelector('.lobby-gear-dock')
  return document.documentElement.dataset.boot === 'done' && !!shell?.galaxy?.live && !!game && !game.quality.isLoading &&
    !!dock && dock.getClientRects().length > 0
}

/** Wait until the lobby on `page` is usable. */
export const waitForLobby = (page, timeout = 120000) => page.waitForFunction(lobbyUsable, null, { timeout })
