/** COST TRIAL, not for players (issue 954): which stored clouds this page draws (skyCloudMap.ts). Alone here so the weather map can ask too. */
export type SkyMapMode = 0 | 1 | 2 | 3 | 4
/** The half of the trial this page runs, from its address, read once. */
export const skyMapMode: SkyMapMode = (() => {
  // The address the page was opened with: the game may have rewritten its own by the time this file loads.
  const opened = typeof performance === 'undefined' ? undefined : performance.getEntriesByType?.('navigation')[0]?.name
  const asked = opened?.startsWith('http') ? new URL(opened).searchParams.get('skyMap') : null
  return asked === '1' ? 1 : asked === '2' ? 2 : asked === '3' ? 3 : asked === '4' ? 4 : 0
})()
