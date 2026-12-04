/** At epoch zero the arrival view has reachable planet discs and Alpine's saved moon. */
export async function holdGalaxyAt(page, seconds = 0) {
  const frame = await page.evaluate(seconds => {
    const galaxy = window.mira.shell.galaxy
    galaxy.clockHold = true
    galaxy.clock = seconds
    galaxy.refreshCaptions()
    return galaxy.frames
  }, seconds)
  await page.waitForFunction(frame => window.mira.shell.galaxy.frames > frame, frame)
}
