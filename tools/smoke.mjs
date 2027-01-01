/**
 * Headless smoke test. Loads the running dev server in the system Chrome, drives forward
 * for a few seconds, and reports what happened.
 *
 *   node tools/smoke.mjs [url] [screenshot.png]
 *
 * Fails on page or console errors, unavailable controls, a fall or insufficient travel.
 */
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'

// ?autoplay=1 skips the lobby so the test drives straight away.
const base = process.argv[2] ?? 'http://localhost:5173/'
const url = base + (base.includes('?') ? '&' : '?') + 'autoplay=1'
const shot = process.argv[3] ?? `${tmpdir()}/syn3h-smoke.png`

// Physics ticks also advance behind the menu and while arrival pins the vehicle.
// Capture the starting position on the first ready sample, before pressing any keys.
function read(mode) {
  const s = window.mira
  const player = s?.player
  const controls = {
    playing: s?.shell?.playing, transitioning: s?.shell?.transitioning,
    suspended: s?.game?.input?.suspended, typing: s?.game?.input?.typing,
    local: player?.isLocal, held: player && s.materialize?.isHeld?.(player),
    dynamic: player?.body?.isDynamic?.(),
  }
  if (mode === 'status') return { tick: s?.game?.tick, player: !!player, controls }
  if (mode === 'before' && !(controls.playing === true && controls.transitioning === false &&
      controls.suspended === false && controls.typing === false && controls.local === true &&
      controls.held === false && controls.dynamic === true)) return false
  if (!player) return null
  const p = player.body.translation()
  const v = player.body.linvel()
  return {
    controls, vehicle: player.kind, world: s.planets.currentPlanet().id, seed: s.params.get('world.seed')?.value,
    velocity: [v.x, v.y, v.z],
    backend: s.game.backend, tick: s.game.tick, fps: Math.round(s.game.fps),
    pos: [p.x, p.y, p.z].map((n) => +n.toFixed(2)),
    ground: +s.terrain.heightAt(p.x, p.z).toFixed(2),
    params: s.params.all().length,
    hud: (document.querySelector('.shell-hud') ?? document.getElementById('hud')).textContent,
  }
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'],
})
const errors = []
let before, after
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })

  await page.goto(url, { waitUntil: 'load' })
  try {
    // main.ts exposes the lobby shell early. The player appears only after autoplay
    // has had its turn, so the fallback cannot race it for the Play button.
    await page.waitForFunction(() => !!window.mira?.shell && !!window.mira.player, null, { timeout: 30000 })
    if (await page.evaluate(() => window.mira.shell.playing === false && window.mira.shell.transitioning === false)) {
      await page.locator('.shell-play').click({ timeout: 3000 })
    }
    const start = await page.waitForFunction(read, 'before', { timeout: 60000 })
    before = await start.jsonValue()
  } catch (cause) {
    const state = await page.evaluate(read, 'status').catch(() => null)
    throw new Error(`SMOKE FAILED: driving controls unavailable ${JSON.stringify({ state, errors })}`, { cause })
  }

  // The jet starts in hover, where W is pitch and R is throttle, so it needs both to travel.
  const jet = url.includes('vehicle=jet')
  if (jet) await page.keyboard.down('KeyR')
  await page.keyboard.down('KeyW')
  // Shader compilation and shared host load can make three wall seconds only a few ticks.
  // Measure a real three seconds of physics while still bounding a stalled game.
  await page.waitForFunction(tick => window.mira?.game.tick >= tick + 150, before.tick, { timeout: 60000 })
  await page.keyboard.up('KeyW')
  if (jet) await page.keyboard.up('KeyR')
  after = await page.evaluate(read, 'after')
  await page.screenshot({ path: shot })
} finally {
  await browser.close()
}

console.log(JSON.stringify({ before, after, errors, screenshot: shot }, null, 2))
const fell = !after || after.pos[1] < after.ground - 2
const moved = before && after && Math.hypot(after.pos[0] - before.pos[0], after.pos[2] - before.pos[2]) > 1
if (errors.length || fell || !moved) {
  console.error(`SMOKE FAILED: errors=${errors.length} fell=${fell} moved=${moved}`)
  process.exit(1)
}
console.log('SMOKE OK')
