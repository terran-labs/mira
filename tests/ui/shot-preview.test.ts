import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'

it('reveals the frame for either capture control and restores it on leave, blur and resume', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    const shell = readFileSync('src/ui/Shell.ts', 'utf8')
    const buttons = ['shot', 'ultrashot'].map(name => {
      const tag = shell.match(new RegExp('<button[^>]*class="pause-' + name + ' [^>]*>'))![0]
      return tag + name + '</button>'
    })
    await page.setContent('<div class="mira-shell exploration-ui is-paused"><div class="bottom-stack"><div class="pause-actions">' +
      buttons.join('') + '<button>Other</button></div></div><div class="pause-veil">Paused</div></div>')
    await page.addStyleTag({ path: 'src/ui/pause-screen.css' })
    const opacity = () => page.locator('.pause-veil').evaluate(el => getComputedStyle(el).opacity)
    for (const name of ['shot', 'ultrashot']) {
      await page.locator('.pause-' + name).hover()
      expect(await opacity()).toBe('0')
      await page.mouse.move(0, 0)
      expect(await opacity()).toBe('1')
    }
    for (const expected of ['0', '0', '1']) {
      await page.keyboard.press('Tab')
      expect(await opacity()).toBe(expected)
    }
    await page.keyboard.press('Shift+Tab')
    await page.locator('.mira-shell').evaluate(el => el.classList.remove('is-paused'))
    expect(await opacity()).toBe('1')
  } finally {
    await browser.close()
  }
})
