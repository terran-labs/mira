import { chromium } from 'playwright-core'
import { createServer } from 'vite'
import { mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const dir = process.argv[2] || '/tmp/biome-veg-study/tropic-astra'
await mkdir(dir, { recursive: true })
const server = await createServer({
  root,
  configFile: false,
  cacheDir: dir + '/.vite',
  server: { host: '127.0.0.1', port: 0, hmr: false },
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e)
    errors.push(e)
  })
  page.on('console', (m) => {
    if (['error', 'warning'].includes(m.type())) console.log(m.text())
    if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text())
  })
  for (const shot of ['daylight-grove', 'closeup', 'dusk']) {
    await page.goto(server.resolvedUrls.local[0] + '?shot=' + shot)
    await page.waitForFunction(() => window.study, undefined, { timeout: 45000 })
    console.log(shot, JSON.stringify(await page.evaluate(() => window.study)))
    const bounds = await page.locator('canvas').boundingBox()
    if (!bounds || bounds.x !== 0 || bounds.y !== 0 || bounds.width !== 1440 || bounds.height !== 900)
      throw Error('The study must fill the capture')
    await page.screenshot({ path: dir + '/astra-tropic-' + shot + '.png', timeout: 20000 })
    if (errors.length) throw Error('Chrome reported rendering errors')
  }
} finally {
  await browser?.close()
  await server.close()
}
