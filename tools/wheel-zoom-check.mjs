/**
 * Issue 735: with a Grapple cord attached, the mouse wheel zooms the camera and leaves the cord
 * alone. A capture for review, not a blocking check.
 *
 *   tools/heavy.sh node tools/wheel-zoom-check.mjs <base url> <out dir> <label>
 *
 * Drives an Omega on Archipelago 8526, selects the Grapple, hooks the ground ahead, then scrolls
 * the real mouse wheel over the canvas: out four notches, in eight, out four. After each notch it
 * records the camera's distance from the vehicle and the cord's rest length, and takes a frame
 * with the game paused. Writes `<out>/wheel-<label>.json` and `<out>/wheel-<label>.mp4` (5 frames a
 * second), and prints how far each moved.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

const [base = 'http://127.0.0.1:5735/', out = '/tmp/mira-735', label = 'after'] = process.argv.slice(2)
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('wheel-zoom-check: deadline reached, giving up'); process.exit(2) }, 10 * 60 * 1000).unref()

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error' && !/status of (404|405)/.test(m.text())) errors.push(`console: ${m.text()}`) })
  await page.goto(`${base}?autoplay=1&vehicle=omega&world=archipelago.8526&gfx=3&daydream=0&room=wheel-735-${Date.now()}`)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet?.bungee, null, { timeout: 240000 })
  const ticks = async n => {
    const from = await page.evaluate(() => window.mira.game.tick)
    await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 60000 })
  }
  await page.evaluate(() => {
    const s = window.mira
    s.game.quality.setAuto(false)
    s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0); s.params.set('bungee.allowed', true)
  })
  await ticks(300)
  // The Grapple in hand, hooked to the ground 12 m ahead and a little down.
  const hooked = await page.evaluate(() => {
    const net = window.miraNet, b = net.bungee, p = window.mira.player
    net.gear.select('bungee')
    const q = p.body.rotation(), V = window.mira.game.camera.position.constructor
    const f = new V(0, 0, -1).applyQuaternion(window.mira.game.camera.quaternion.clone().set(q.x, q.y, q.z, q.w))
    for (let k = 0; k < 4 && !b.mine; k++) b.launch([f.x * 12, -1.5 - k, f.z * 12])
    return Boolean(b.mine)
  })
  if (!hooked) throw new Error('the grapple did not launch')
  await page.waitForFunction(() => { const c = window.miraNet.bungee.mine; return c && !c.hook }, null, { timeout: 20000 })
  await ticks(60)
  const sample = () => page.evaluate(() => {
    const s = window.mira, c = s.game.camera.position, v = s.player.body.translation(), cord = window.miraNet.bungee.mine
    return { distance: +Math.hypot(c.x - v.x, c.y - v.y, c.z - v.z).toFixed(3), cord: cord ? +cord.rest.toFixed(3) : null, inHand: window.miraNet.gear.current }
  })
  const box = await page.locator('canvas').first().boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  const frames = [], rows = []
  let n = 0
  const shoot = async () => {
    await page.evaluate(() => window.mira.game.pause?.())
    const path = `${out}/f-${label}-${String(n++).padStart(3, '0')}.png`
    await page.screenshot({ path })
    frames.push(path)
    await page.evaluate(() => window.mira.game.resume?.())
  }
  rows.push({ notch: 'start', ...(await sample()) }); await shoot()
  for (const dy of [120, 120, 120, 120, -120, -120, -120, -120, -120, -120, -120, -120, 120, 120, 120, 120]) {
    await page.mouse.wheel(0, dy)
    await ticks(30)
    rows.push({ notch: dy > 0 ? 'down' : 'up', ...(await sample()) })
    await shoot()
  }
  await writeFile(`${out}/wheel-${label}.json`, JSON.stringify({ errors, rows }, null, 1))
  const list = `${out}/list-${label}.txt`
  await writeFile(list, frames.map(f => `file '${f}'\nduration 0.2`).join('\n'))
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'scale=960:-2,format=yuv420p', '-r', '5', `${out}/wheel-${label}.mp4`])
  for (const f of frames.slice(1)) await rm(f)
  await rm(list)
  const d = rows.map(r => r.distance), c = rows.map(r => r.cord)
  console.log(`${label}: camera distance ${Math.min(...d)} to ${Math.max(...d)} m; cord rest ${Math.min(...c)} to ${Math.max(...c)} m; in hand ${rows.at(-1).inHand}; errors ${errors.length}`)
  for (const r of rows) console.log(`  ${r.notch}: distance ${r.distance}, cord ${r.cord}`)
  for (const e of errors.slice(0, 5)) console.log('  ' + e.slice(0, 300))
} finally { await browser.close() }
