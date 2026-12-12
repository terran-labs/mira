import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { build } from 'vite'

/** Bundle stock scene builders for an offline, single-frame authoring browser. */
export async function renderArchipelago() {
  const entry = fileURLToPath(new URL('./archipelago-scene.ts', import.meta.url))
  const result = await build({
    configFile: false, publicDir: false, logLevel: 'error',
    build: { write: false, target: 'es2022', lib: { entry, formats: ['iife'], name: 'MiraInvite' } },
  })
  const { output } = Array.isArray(result) ? result[0] : result
  const browser = await chromium.launch({
    ...(process.env.MIRA_CHROME ? { executablePath: process.env.MIRA_CHROME } : { channel: 'chrome' }),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--js-flags=--random-seed=11'],
  })
  try {
    const page = await browser.newPage()
    await page.route('**/*', route => route.abort())
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') })
    await page.clock.pauseAt(new Date('2026-01-01T00:00:05Z'))
    await page.addScriptTag({ content: output.find(item => item.type === 'chunk').code })
    const png = await page.evaluate(() => MiraInvite.capture())
    return await sharp(Buffer.from(png, 'base64')).webp({ quality: 80, effort: 6 }).toBuffer()
  } finally {
    await browser.close()
  }
}

/** Only the game build emits the crawler bitmap. The marker also travels with frozen pages. */
export function archipelagoInviteAsset() {
  let fileName
  return {
    name: 'mira-archipelago-invite',
    apply: 'build',
    async buildStart() {
      const start = performance.now()
      const source = await renderArchipelago()
      const hash = createHash('sha256').update(source).digest('hex').slice(0, 8)
      fileName = 'assets/archipelago-invite-' + hash + '.webp'
      this.emitFile({ type: 'asset', fileName, source })
      this.info(`Archipelago invite: ${source.length} bytes, ${Math.round(performance.now() - start)} ms`)
    },
    transformIndexHtml(_html, ctx) {
      if (ctx.path !== '/index.html') return
      return [{ tag: 'meta', attrs: { name: 'mira:archipelago-image', content: '/' + fileName }, injectTo: 'head' }]
    },
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await writeFile(process.argv[2], await renderArchipelago())
}
