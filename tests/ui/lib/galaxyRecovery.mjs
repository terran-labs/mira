import assert from 'node:assert/strict'

// Refuse only the lobby's context. The world renderer remains available for direct entry.
export async function verifyLobbyRecovery(browser, base, out) {
  const errors = []
  for (const [view, width, height] of [['phone', 390, 844], ['tablet', 1000, 606], ['desktop', 1440, 900]]) {
    const touch = view !== 'desktop'
    const page = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch })
    page.on('pageerror', error => errors.push(error.message))
    try {
      await page.addInitScript(() => {
        const get = HTMLCanvasElement.prototype.getContext
        window.attempts = 0
        window.refuse = true
        HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
          if (this.className !== 'galaxy-canvas') return get.call(this, kind, ...args)
          window.attempts++
          if (window.refuse) return null
          const gl = get.call(this, kind, ...args)
          if (window.rejectLink) {
            window.rejectLink = false
            const param = gl.getProgramParameter.bind(gl)
            gl.getProgramParameter = (p, name) => name === gl.LINK_STATUS ? false : param(p, name)
          }
          return gl
        }
      })
      const live = () => page.waitForFunction(() => {
        const g = window.mira?.shell?.galaxy
        return g?.live && g.painted > 0 && !g.opening && g.screen.some(p => p.visible) &&
          document.documentElement.dataset.boot === 'done' && !document.querySelector('.galaxy-flat, .lobby-recovery')
      }, null, { timeout: 45000 })
      await page.goto(base + '?intro=0')
      const retry = page.getByRole('button', { name: 'Retry 3D Lobby' })
      await retry.waitFor({ timeout: 90000 })
      await page.waitForFunction(() => document.documentElement.dataset.boot === 'done')
      assert.equal(await page.locator('.galaxy-labels.modal-card').count(), 1)
      assert.equal(await page.locator('.recovery-sky').count(), 1)
      await page.screenshot({ path: out + '/' + view + '-outage.png' })
      for (const label of await page.locator('.galaxy-label').all()) await label.click({ trial: true, timeout: 4000 })
      const desert = page.locator('.galaxy-label[data-world="desert"]')
      if (touch) await desert.tap()
      else await desert.click()
      const close = page.getByRole('button', { name: 'Close biome details' })
      await close.waitFor({ timeout: 8000 })
      if (touch) await close.tap()
      else await close.click()
      await retry.waitFor()
      const attempts = await page.evaluate(() => { window.refuse = false; return window.attempts })
      console.log(view, 'outage after', attempts, 'attempts')
      if (view === 'tablet') await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      else if (touch) await retry.tap()
      else await retry.click()
      await live()
      assert.equal(await page.locator('.galaxy-canvas').count(), 1)

      // Refuse the first request on a fresh boot. Never show the previous text-only lobby.
      await page.addInitScript(() => {
        Object.defineProperty(window, 'refuse', { get: () => window.attempts === 1, set() {} })
        new MutationObserver(() => {
          if (document.querySelector('.galaxy-flat')) window.sawFallback = true
        }).observe(document, { attributes: true, subtree: true, attributeFilter: ['class'] })
      })
      await page.reload()
      await live()
      await page.waitForFunction(() => window.mira.shell.galaxy.painted >= window.mira.planets.lobbyOrbitPlanets().length, null, { timeout: 45000 })
      assert.equal(await page.evaluate(() => !!window.sawFallback), false)
      assert.ok(await page.evaluate(() => window.attempts > 1))
      // Let the opening wordmark finish fading in before the review frame.
      const fade = await page.evaluate(async () => (await import('/src/ui/galaxy/opening.ts')).WORDMARK_FADE_SECONDS)
      await page.waitForFunction(seconds => {
        const g = window.mira.shell.galaxy
        return g.settled && (g.markStart === null || g.present.now - g.markStart >= 1000 * seconds)
      }, fade)
      await page.screenshot({ path: out + '/' + view + '-recovered.png' })
      console.log(view, 'automatic recovery', await page.evaluate(() => window.mira.shell.graphics))

      // Restore the original context or leave it lost and force a fresh canvas.
      await page.evaluate(restore => {
        const { canvas, gl } = window.mira.shell.galaxy
        window.oldCanvas = canvas
        const ext = gl.getExtension('WEBGL_lose_context')
        if (restore) canvas.addEventListener('webglcontextlost', () => setTimeout(() => ext.restoreContext(), 20))
        else window.rejectLink = true
        ext.loseContext()
      }, touch)
      await page.waitForFunction(() => !window.oldCanvas.isConnected)
      await live()
      assert.equal(await page.locator('.galaxy-canvas').count(), 1)
      const log = await page.evaluate(() => window.miraStartup.phases.filter(p => p.name === 'lobby graphics').map(p => p.detail))
      assert.ok(log.includes('lost'))
      if (!touch) assert.ok(log.includes('shader'))
      console.log(view, log)
    } finally { await page.close() }
  }
  assert.deepEqual(errors, [])
}
