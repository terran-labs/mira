// browser-checks: skip (standalone visual review with its own Vite server)
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

process.env.MIRA_NO_ROOM_SERVER = '1'
const server = await createServer({ server: { host: '127.0.0.1', port: 0 } })
await server.listen()
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(45000)
  const folder = 'node_modules/.cache/welcome-frames'
  await mkdir(folder, { recursive: true })
  const frame = name => page.screenshot({ path: folder + '/' + name + '.png' })
  const url = server.resolvedUrls.local[0]
  await page.goto(url + '#TOS')
  const welcome = page.locator('.lobby-sheet-about[open]')
  await welcome.locator('details[open] [data-welcome-anchor="TOS"]').waitFor()
  assert.equal(await welcome.locator('.welcome-ring video').count(), 0)
  assert.equal(await welcome.locator('.welcome-ring img').count(), 4)
  await frame('terms')
  await welcome.locator('.welcome-ring').scrollIntoViewIfNeeded()
  await page.waitForFunction(() => {
    const img = document.querySelector('.lobby-sheet-about .welcome-ring img')
    return !!img?.complete && img.naturalWidth > 0
  })
  await frame('desktop')
  const track = welcome.locator('.welcome-ring-track')
  for (const end of [40, 40, 160]) {
    await track.dispatchEvent('pointerdown', { pointerId: 1, clientX: 100, clientY: 50 })
    await track.dispatchEvent('pointerup', { pointerId: 1, clientX: end, clientY: 50 })
  }
  assert.equal(await welcome.locator('[aria-current=true][data-ring-dot]').getAttribute('data-ring-dot'), '1')
  await page.setViewportSize({ width: 390, height: 844 })
  await welcome.locator('.welcome-cards').scrollIntoViewIfNeeded()
  await frame('portrait-cards')
  await welcome.locator('.welcome-modes').scrollIntoViewIfNeeded()
  await frame('portrait-modes')
  await welcome.locator('.lobby-sheet-close').click()
  const lobbyOpener = page.locator('.lobby-menu-button, [data-lobby-version]').first()
  await lobbyOpener.waitFor({ state: 'visible' })
  const lobbyMenu = page.locator('.lobby-menu-button')
  if (await lobbyMenu.isVisible()) await lobbyMenu.click()
  await page.locator('[data-lobby-version]').click()
  const updates = page.locator('.lobby-sheet-updates[open]')
  await updates.locator('.update-day').first().waitFor()
  await frame('portrait-updates')
  await page.setViewportSize({ width: 844, height: 390 })
  await updates.locator('.lobby-sheet-close').waitFor()
  await frame('landscape-updates')
  assert.equal(await updates.locator('.updates-more-button').count(), 0)
  for (let pageNumber = 0; pageNumber < 20 && !await updates.locator('.updates-end').count(); pageNumber++) {
    const count = await updates.locator('.update-day').count()
    await updates.locator('.updates-more').scrollIntoViewIfNeeded()
    await page.waitForFunction(previous => document.querySelectorAll('.lobby-sheet-updates .update-day').length > previous || document.querySelector('.lobby-sheet-updates .updates-end'), count)
  }
  await updates.locator('.updates-end').waitFor()
  await page.setViewportSize({ width: 390, height: 844 })
  await updates.locator('.lobby-sheet-close').click()
} finally {
  await browser.close()
  await server.close()
}
