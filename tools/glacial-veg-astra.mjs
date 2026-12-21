/** Run with the trunk heavy wrapper from the study root. Optional arguments select views. */
import { writeFile, mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const out = '/tmp/biome-veg-study/glacial-astra'
await mkdir(out, { recursive: true })
const server = await createServer({
  configFile: false,
  cacheDir: out + '/vite',
  server: { host: '127.0.0.1', port: 5372, hmr: false },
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
  page.setDefaultTimeout(120000)
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e)
    errors.push(e.message)
  })
  page.on('console', (m) => {
    if (['warning', 'error'].includes(m.type())) console.log(m.text().slice(0, 1200))
    if (m.type() === 'error') errors.push(m.text())
  })
  const views = process.argv.length > 2 ? process.argv.slice(2) : ['daylight-grove', 'closeup', 'dusk']
  for (const view of views) {
    if (!['daylight-grove', 'closeup', 'dusk'].includes(view)) throw Error('Unknown view')
    await page.goto(server.resolvedUrls.local[0] + 'glacial-veg-astra.html?capture&view=' + view)
    await page.waitForFunction(() => window.grove)
    const { png, ...stats } = await page.evaluate(() => {
      const { draw, ...report } = window.grove
      const frame = draw(1.4)
      const png = document.querySelector('canvas').toDataURL('image/png').split(',')[1]
      return { ...report, frame, png }
    })
    if (errors.length || !stats.webgpu) throw Error('Failed WebGPU capture')
    const buffer = Buffer.from(png, 'base64')
    if (buffer.readUInt32BE(16) !== 1440 || buffer.readUInt32BE(20) !== 900) throw Error('Unexpected size')
    console.log(view, JSON.stringify(stats))
    await writeFile(out + '/astra-glacial-' + view + '.png', buffer)
  }
} finally {
  await browser?.close()
  await server.close()
}
