// Submit with nexus-queue.py add --needs none --here capture <commit> rey-study-2002 --limit 300 -- 'node tools/rey-suit-capture.mjs'
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { browserEnv } from './lib/safe-env.mjs'

const { NEXUS_URL: url, NEXUS_OUT: out, NEXUS_QUEUE_JOB: job } = process.env
if (!job || !out || !url) throw Error('Run as a queued Nexus capture')
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
const browser = await chromium.launch({
  channel: 'chrome', env: browserEnv(), headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
})
const errors = []
try {
  const page = await browser.newPage()
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', msg => {
    if (msg.type() === 'error' || /GPUValidationError|device lost|shader compilation failed/i.test(msg.text())) {
      errors.push(msg.text())
    } else if (msg.type() === 'warning') console.warn(msg.text().slice(0, 250))
  })
  await page.route('**/suit-study.html*', route => route.fulfill({
    contentType: 'text/html', body: '<title>Rey</title><link rel="icon" href="data:,">',
  }))
  await page.goto(new URL('suit-study.html?suitStudy=current', url).href)
  const setup = await page.evaluate(async () => {
    const { makeStudio } = await import('/tools/rey-suit-sheet.mjs')
    window.studio = await makeStudio()
    return window.studio.report
  })
  const results = []
  for (const variant of ['current', 'A', 'B', 'C']) {
    const { png, ...info } = await page.evaluate(id => {
      history.replaceState(null, '', '?suitStudy=' + id)
      return window.studio.capture()
    }, variant)
    const file = Buffer.from(png, 'base64')
    if (info.id !== variant || file.readUInt32BE(16) !== setup.width || file.readUInt32BE(20) !== setup.height) {
      throw Error('Unexpected sheet ' + variant)
    }
    await writeFile(out + '/rey-' + variant + '.png', file)
    results.push(info)
    console.log(variant, setup.backend, setup.width, setup.height, file.length, info.swatches)
  }
  await writeFile(out + '/study.json', JSON.stringify({ job, commit, ...setup, results, errors }, null, 2))
  if (errors.length) throw Error(errors.join('\n'))
} finally {
  if (errors.length) console.error(errors)
  await browser.close()
}
