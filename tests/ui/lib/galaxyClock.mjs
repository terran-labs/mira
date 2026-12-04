/** Hold the lobby at a known alignment without changing the game's room or animation clocks. */
export async function holdGalaxyAt(page, seconds) {
  const frame = await page.evaluate(seconds => {
    const galaxy = window.mira.shell.galaxy
    galaxy.clockHold = true
    galaxy.clock = seconds
    galaxy.refreshCaptions()
    return galaxy.frames
  }, seconds)
  await page.waitForFunction(frame => window.mira.shell.galaxy.frames > frame, frame)
}
