/**
 * Wait until the lobby's planet names stand still: none has come, gone or begun to leave for a second.
 * A name waits CAPTION_SHOW_HOLD_MS (Shell.ts) before it even starts to fade in, so a shorter wait can
 * end just before one arrives (#1129). Only for worlds that stand still themselves: reduced motion, or
 * galaxy.clockHold. Names that never come to rest fail here.
 */
export async function namesAtRest(page, timeout = 15000) {
  await page.evaluate(() => { delete window.__names })
  await page.waitForFunction(() => {
    const state = [...document.querySelectorAll('.galaxy-label')].filter(chip => !chip.hidden)
      .map(chip => `${chip.dataset.world} ${Number(getComputedStyle(chip).opacity) >= 0.5} ${chip.classList.contains('is-reflowing')}`).join()
    if (window.__names?.state !== state) window.__names = { state, since: performance.now() }
    return performance.now() - window.__names.since > 1000
  }, null, { timeout })
}
