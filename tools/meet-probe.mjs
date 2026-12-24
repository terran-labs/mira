/**
 * Does `?meet=<animal>` start a visit beside the animal (#1065)? A probe to read, not a check.
 *
 *   node tools/meet-probe.mjs <out dir> [--visits='[{"animal":"goat","planet":"alpine","seed":894493}]']
 *
 * Needs a server already up at NEXUS_URL (the Nexus queue gives a capture one). For each visit it
 * opens the link, waits for play, and writes the page's own `[meet]` lines, where the vehicle is
 * five seconds later, and one frame, so a person can see the animal in front of the vehicle.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/meet-probe', ...flags] = process.argv.slice(2)
const flag = (name) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
const visits = JSON.parse(flag('visits') ?? '[{"animal":"goat","planet":"alpine","seed":894493}]')
const base = process.env.NEXUS_URL
if (!base) { console.log('meet-probe: NEXUS_URL is not set; this probe starts no server of its own'); process.exit(2) }
setTimeout(() => { console.log('meet-probe: deadline reached, giving up'); process.exit(2) }, 12 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
for (const visit of visits) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const lines = []
  page.on('console', message => { const text = message.text(); if (text.includes('[meet]') || message.type() === 'error') lines.push(text.slice(0, 300)) })
  const entry = { ...visit, lines }
  report.push(entry)
  try {
    const extra = visit.vehicle ? `&vehicle=${visit.vehicle}` : '&vehicle=buggy'
    await page.goto(`${base}?planet=${visit.planet}&seed=${visit.seed}&meet=${visit.animal}&autoplay=1${extra}&daydream=0&room=meet-${Date.now().toString(36)}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await page.waitForTimeout(5000)
    entry.after = await page.evaluate(() => {
      const m = window.mira, vehicle = m.player ?? m.slot?.current
      const p = vehicle?.body?.translation?.(), c = m.game.camera.position
      const again = m.terrain.meetStart?.(new URLSearchParams(location.search).get('meet'))
      return {
        vehicle: p ? { x: p.x, y: p.y, z: p.z, ground: m.terrain.heightAt(p.x, p.z) } : null,
        camera: { x: c.x, y: c.y, z: c.z },
        animalNow: again?.animal ? { x: again.animal.x, y: again.animal.y, z: again.animal.z } : null,
      }
    })
    const v = entry.after.vehicle ?? entry.after.camera, a = entry.after.animalNow
    if (a) entry.metres = Math.hypot(v.x - a.x, v.z - a.z)
    await page.screenshot({ path: `${out}/meet-${visit.animal}.png` })
  } catch (error) {
    entry.error = String(error).slice(0, 400)
  }
  await page.close()
  console.log(JSON.stringify(entry))
}
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
await browser.close()
