// Run from this checkout through the trunk heavy queue. Vite and Chrome share one slot.
import { createServer } from 'vite'
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const out = '/tmp/biome-veg-study/fire-astra'
await mkdir(out, { recursive: true })
const server = await createServer({
  configFile: false,
  server: { host: '127.0.0.1', port: 5317, hmr: false },
  logLevel: 'error',
})
let browser
try {
  await server.listen()
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e)
    errors.push(e.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'warning' || m.type() === 'error') console.log(m.text().slice(0, 800))
    if (m.type() === 'error') errors.push(m.text())
  })
  for (const view of ['daylight-grove', 'closeup', 'dusk']) {
    await page.goto(server.resolvedUrls.local[0] + 'fire-veg-astra.html?capture&view=' + view)
    await page.waitForFunction(() => window.fireAstra, null, { timeout: 45000 })
    const { stats, png } = await page.evaluate(() => {
      const stats = window.fireAstra.draw(1.4)
      return { stats, png: document.querySelector('canvas').toDataURL().split(',')[1] }
    })
    const buffer = Buffer.from(png, 'base64')
    if (
      errors.length ||
      stats.backend !== 'WebGPU' ||
      buffer.readUInt32BE(16) !== 1440 ||
      buffer.readUInt32BE(20) !== 900
    )
      throw Error('Invalid capture ' + view)
    await writeFile(out + '/astra-fire-' + view + '.png', buffer)
    console.log(view, JSON.stringify(stats))
    if (view === 'dusk') {
      console.log('impostors', await page.evaluate(() => window.fireAstra.checkBake()))
      if (errors.length) throw Error(errors.join('\n'))
    }
  }
} finally {
  await browser?.close()
  await server.close()
}
