import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { expect, it } from 'vitest'

it('reveals the frame for capture controls without showing the minimap until resume', async () => {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' })
    const shell = readFileSync('src/ui/Shell.ts', 'utf8')
    const captures = ['ultrashot', 'bugshot', 'shot']
    const buttons = captures.map(name => {
      const tag = shell.match(new RegExp('<button[^>]*class="pause-' + name + ' [^>]*>'))![0]
      return tag + name + '</button>'
    })
    await page.setContent('<div class="mira-shell exploration-ui is-paused"><div class="bottom-stack"><div class="pause-actions">' +
      buttons.join('') + '<button>Other</button></div></div><div class="pause-veil">Paused</div><div class="shell-minimap">Map</div></div>')
    await page.addStyleTag({ path: 'src/ui/pause-screen.css' })
    const opacity = () => page.locator('.pause-veil').evaluate(el => getComputedStyle(el).opacity)
    const display = () => page.locator('.shell-minimap').evaluate(el => getComputedStyle(el).display)
    for (const name of captures) {
      await page.locator('.pause-' + name).hover()
      expect(await opacity()).toBe('0')
      expect(await display()).toBe('none')
      await page.mouse.move(0, 0)
      expect(await opacity()).toBe('1')
    }
    for (const expected of ['0', '0', '0', '1']) {
      await page.keyboard.press('Tab')
      expect(await opacity()).toBe(expected)
    }
    await page.keyboard.press('Shift+Tab')
    await page.locator('.mira-shell').evaluate(el => el.classList.add('is-pause-dragging'))
    expect(await display()).toBe('none')
    await page.locator('.mira-shell').evaluate(el => el.classList.remove('is-paused'))
    expect(await opacity()).toBe('1')
    expect(await display()).toBe('block')
    await page.locator('.shell-minimap').evaluate(el => el.setAttribute('hidden', ''))
    await page.locator('.mira-shell').evaluate(el => el.classList.add('is-paused'))
    expect(await display()).toBe('none')
    await page.locator('.mira-shell').evaluate(el => el.classList.remove('is-paused'))
    expect(await display()).toBe('none')
  } finally {
    await browser.close()
  }
})
