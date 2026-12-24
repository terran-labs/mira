/**
 * What a paused player's name tag, and their row in the player list, say (#966). A microphone
 * left open through a pause must show, to the room as to its owner, so a player in voice says
 * which. One who is not in voice, only listens, or has a build that cannot say (undefined) is
 * shown as neither.
 */
export function pausedNote(micOpen: boolean | undefined): string {
  return micOpen === undefined ? 'PAUSED' : micOpen ? 'PAUSED · MIC ON' : 'PAUSED · MIC OFF'
}
