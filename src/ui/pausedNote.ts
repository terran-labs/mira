/**
 * What the player panel says of a paused player (#966). A microphone left open through a pause
 * must show, to the room as to its owner, so a player in voice says which. One who is not in
 * voice, only listens, or has a build that cannot say (undefined) is shown as neither.
 */
export function pausedStatus(micOpen: boolean | undefined): string {
  return micOpen === undefined ? 'Paused' : micOpen ? 'Paused · Mic on' : 'Paused · Mic off'
}
/** The same words as the name tag and the player list write their states. */
export function pausedNote(micOpen: boolean | undefined): string { return pausedStatus(micOpen).toUpperCase() }
