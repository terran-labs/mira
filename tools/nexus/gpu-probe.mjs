import { chromium } from 'playwright-core'
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  console.log('browser', browser.version())
  const page = await browser.newPage()
  await page.goto(process.env.NEXUS_URL, { waitUntil: 'domcontentloaded', timeout: 60000 })
  console.log(JSON.stringify(await page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' })
    if (!adapter) return { webgpu: false }
    const { vendor, architecture, device, description, isFallbackAdapter } = adapter.info
    const gl = document.createElement('canvas').getContext('webgl2'), dbg = gl?.getExtension('WEBGL_debug_renderer_info')
    const gpu = await adapter.requestDevice()
    return { webgpu: true, vendor, architecture, device, description, isFallbackAdapter, f16: adapter.features.has('shader-f16'), deviceMade: !!gpu, webgl: gl?.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER) }
  }), null, 1))
  await page.waitForTimeout(15000)
  await page.screenshot({ path: `${process.env.NEXUS_OUT}/lobby.png` })
} finally { await browser.close() }
