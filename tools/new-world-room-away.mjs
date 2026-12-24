// A real drive of #1008: New World for Me with the room service away, then back.
//
//   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/new-world-room-away.mjs <folder for frames> [desktop|phone]
//
// Name one size to run it alone: the two share nothing and can run side by side.
//
// It starts its own dev server with no room service behind it, opens a biome card, presses New
// World for Me and requires a playable world. Then it starts the room service and requires the
// same page, the same world and the same vehicle place to end up in a public room. Desktop and
// phone sizes. Frames of the card and of each line the player is shown go in the folder.
// A report, not a release gate: run it when the open or join path changes.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'

const root = resolve(import.meta.dirname, '..')
const out = resolve(process.argv[2] ?? join(tmpdir(), 'mira-1008-frames'))
const only = process.argv[3]
assert.ok(!only || only === 'desktop' || only === 'phone', `unknown size: ${only}`)
mkdirSync(out, { recursive: true })
const freePort = () => new Promise((done, fail) => {
  const s = createServer(); s.on('error', fail)
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)) })
})
const sleep = ms => new Promise(done => setTimeout(done, ms))

// Every process this script starts is recorded here and stopped by its own id, nothing else.
const started = new Map()
function start(name, command, argv, env) {
  const log = []
  const child = spawn(command, argv, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', d => log.push(d)); child.stderr.on('data', d => log.push(d))
  started.set(name, { child, log })
  child.on('exit', () => { writeFileSync(join(out, `${only ? `${only}-` : ''}${name}.log`), Buffer.concat(log)) })
  return child
}
async function stop(name) {
  const entry = started.get(name)
  if (!entry) return
  started.delete(name)
  if (entry.child.exitCode !== null) return
  const gone = new Promise(done => entry.child.once('exit', done))
  entry.child.kill('SIGTERM')
  await Promise.race([gone, sleep(5000)])
  if (entry.child.exitCode === null) entry.child.kill('SIGKILL')
}
async function answers(url, ms) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(2000) })).ok) return true } catch { /* not yet */ }
    await sleep(500)
  }
  return false
}

const devPort = String(await freePort()), roomPort = String(await freePort())
const base = `http://127.0.0.1:${devPort}/`
const startRoom = async () => {
  start('room', process.execPath, ['node_modules/tsx/dist/cli.mjs', 'server/dev.ts'], { PORT: roomPort, MIRA_CHANNEL: 'beta' })
  assert.ok(await answers(`http://127.0.0.1:${roomPort}/presence`, 60_000), 'the room service started')
}

// src/core/device.ts knows a phone by its user agent, not its size: without this a phone-sized
// page runs the desktop profile.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const results = []
const record = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`) }
let browser
try {
  // No room service: MIRA_NO_ROOM_SERVER stops the dev server from starting one, and its proxy
  // for the list, the claim and the socket points at a port nothing listens on.
  start('dev', process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', devPort, '--strictPort'], {
    MIRA_NO_ROOM_SERVER: '1', MIRA_ROOM_PORT: roomPort, MIRA_VITE_CACHE: mkdtempSync(join(tmpdir(), 'mira-1008-vite-')),
  })
  assert.ok(await answers(base, 180_000), 'the dev server started')
  browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--ignore-gpu-blocklist'] })

  const views = [
    { name: 'desktop', context: { viewport: { width: 1440, height: 900 } } },
    { name: 'phone', context: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } },
  ]
  for (const view of views.filter(view => !only || view.name === only)) {
    await stop('room') // each size starts with the room service away
    const context = await browser.newContext({ ...view.context, reducedMotion: 'reduce' })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(String(error)))
    const press = selector => view.context.hasTouch ? page.locator(selector).first().tap() : page.locator(selector).first().click()
    const frame = (name, options = {}) => page.screenshot({ path: join(out, `${view.name}-${name}.png`), ...options })
    const state = () => page.evaluate(() => {
      const net = window.miraChat?.net, p = window.mira.player?.body.translation()
      return {
        marker: window.__drive1008, origin: performance.timeOrigin, playing: window.mira.shell.playing,
        room: net?.room, connected: net?.connected, seed: window.mira.params.get('world.seed')?.value,
        nameSeed: window.mira.params.get('world.nameSeed')?.value,
        at: p ? [p.x, p.y, p.z] : null, search: location.search,
        notice: (window.__toasts1008 ?? []).join(' | '),
      }
    })

    await page.goto(`${base}?gfx=1`, { waitUntil: 'commit' })
    await page.waitForFunction(() => window.mira?.shell && document.querySelector('.galaxy-label[data-world="volcanic"], .galaxy-world-key[data-world="volcanic"]'), null, { timeout: 120_000 })
    await page.evaluate(() => {
      window.__drive1008 = 'same page'
      // Every line the player is shown at the top of the screen, in order.
      const shell = window.mira.shell, toast = shell.toast.bind(shell)
      window.__toasts1008 = []
      shell.toast = (text, ...rest) => { window.__toasts1008.push(text); return toast(text, ...rest) }
    })
    // Open the Fire card. The label can be suppressed on a narrow screen; its key twin is always there.
    await page.evaluate(() => {
      const target = document.querySelector('.galaxy-label[data-world="volcanic"]:not(:disabled)') ?? document.querySelector('.galaxy-world-key[data-world="volcanic"]')
      target.disabled = false; target.click()
    })
    await page.waitForSelector('.biome-banner:not([hidden]) .biome-banner-new', { timeout: 30_000 })
    // Long enough for the list request to fail and be retried at least once.
    await page.locator('.biome-banner:not([hidden])').first().screenshot({ path: join(out, `${view.name}-0-card-first-moment.png`) })
    await sleep(4000)
    const card = await page.evaluate(() => {
      const banner = document.querySelector('.biome-banner:not([hidden])')
      const button = banner.querySelector('.biome-banner-new')
      return { text: banner.innerText, disabled: button.disabled, ariaDisabled: button.getAttribute('aria-disabled') }
    })
    await frame('1-card-room-away')
    await page.locator('.biome-banner:not([hidden])').first().screenshot({ path: join(out, `${view.name}-1-card-only.png`) })
    record(`${view.name}: card settles to no line about the list`, !/could not|try again|unavailable|failed|finding public/i.test(card.text), JSON.stringify(card.text.replace(/\s+/g, ' ').slice(0, 160)))
    record(`${view.name}: New World for Me is enabled`, !card.disabled && card.ariaDisabled !== 'true')

    const pressed = Date.now(), pressedAt = await page.evaluate(() => performance.now())
    await press('.biome-banner:not([hidden]) .biome-banner-new')
    await page.waitForFunction(() => {
      const { shell, game } = window.mira ?? {}
      return shell?.playing && !shell.transitioning && !game.input.suspended && window.mira.player
    }, null, { timeout: 120_000 })
    const alone = await state()
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (view.context.hasTouch && profile !== 'mobile') throw new Error(`the game runs its ${profile} profile on a phone page`)
    const steps = await page.evaluate(async () => (await import('/src/core/diagnostics.ts')).startupTiming.entrySteps ?? [])
    console.log(`${view.name} entry, ms from the press:`, JSON.stringify(steps.map(step => [step.name, Math.round(step.endMs - pressedAt)])))
    record(`${view.name}: no wait for a room that is not there`, !steps.some(step => /^join/.test(step.name) && step.ms > 1000), steps.filter(step => /^join/.test(step.name)).map(step => `${step.name} ${Math.round(step.ms)} ms`).join())
    record(`${view.name}: graphics profile`, true, profile)
    record(`${view.name}: room service away, New World for Me ends in a playable world`, alone.playing === true, `${((Date.now() - pressed) / 1000).toFixed(1)} s after the press`)
    record(`${view.name}: the world is a private one of the player's own`, /^p-[a-z0-9]{22}$/.test(alone.room ?? '') && alone.connected === false, String(alone.room))
    record(`${view.name}: the line shown while alone`, /yours alone/i.test(alone.notice), JSON.stringify(alone.notice))
    await frame('2-driving-alone')

    // Drive: the world must take input with no room at all.
    await page.keyboard.down('w'); await sleep(4000); await page.keyboard.up('w')
    const driven = await state()
    const moved = Math.hypot(driven.at[0] - alone.at[0], driven.at[2] - alone.at[2])
    record(`${view.name}: the vehicle moves under input with no room`, view.context.hasTouch || moved > 1, `${moved.toFixed(1)} m`)
    // The vehicle may still be rolling. A move by the game would be a jump: sample its place
    // ten times a second from here to the end and look at the longest single step.
    await page.evaluate(() => {
      const track = window.__track1008 = { longest: 0, excess: 0, last: null, speed: 0, hours: [] }
      let sky
      let place
      void import('/src/world/sky/dayCycle.ts').then(module => { sky = module })
      void import('/src/world/sky/localHour.ts').then(module => { place = module.localSolarHour })
      setInterval(() => {
        const now = performance.now()
        const p = window.mira.player.body.translation(), v = window.mira.player.body.linvel()
        const speed = Math.hypot(v.x, v.y, v.z)
        if (track.last) {
          const step = Math.hypot(p.x - track.last.x, p.y - track.last.y, p.z - track.last.z)
          track.longest = Math.max(track.longest, step)
          // Beyond what the faster of the two speeds covers in the time that really passed.
          track.excess = Math.max(track.excess, step - Math.max(speed, track.last.speed) * (now - track.last.now) / 1000)
        }
        track.last = { x: p.x, y: p.y, z: p.z, speed, now }
        track.speed = Math.max(track.speed, speed)
        if (sky && place) track.hours.push([now, sky.currentHour(), place.value])
      }, 100)
    })
    await sleep(2000)

    // The room service comes back behind the player.
    await startRoom()
    const returned = Date.now()
    await page.waitForFunction(() => {
      const net = window.miraChat?.net
      return net?.connected && /^public-volcanic#\d+~/.test(net.room ?? '')
    }, null, { timeout: 120_000 }).catch(() => {})
    await sleep(600)
    const shared = await state()
    // At its fastest the vehicle covers speed x 0.1 s between samples; a slow frame can double that.
    const track = await page.evaluate(() => window.__track1008)
    // The planet's hour runs on the room clock. The hour overhead also moves as the vehicle drives
    // round the small planet, so a sky that changes is only wrong if one of them leaps.
    const fastest = column => track.hours.slice(1).reduce((most, sample, i) => {
      const d = Math.abs(sample[column] - track.hours[i][column])
      return Math.max(most, Math.min(d, 24 - d) / Math.max(0.05, (sample[0] - track.hours[i][0]) / 1000))
    }, 0)
    const [first, last] = [track.hours[0], track.hours.at(-1)]
    record(`${view.name}: the room returning makes the world public`, shared.connected === true && /^public-volcanic#\d+~/.test(shared.room ?? ''), `${shared.room} after ${((Date.now() - returned) / 1000).toFixed(1)} s`)
    record(`${view.name}: no reload`, shared.marker === 'same page' && shared.origin === alone.origin)
    record(`${view.name}: same world`, shared.seed === alone.seed && shared.nameSeed === alone.nameSeed, `seed ${alone.seed} then ${shared.seed}`)
    record(`${view.name}: the vehicle was not moved`, track.excess < 1.5, `at most ${track.excess.toFixed(2)} m beyond its speed, up to ${track.speed.toFixed(1)} m/s`)
    // A day runs 24 hours in minutes; a jump is hours between two samples.
    for (const [column, label] of [[1, "the planet's hour"], [2, 'the hour overhead']]) {
      const rate = fastest(column)
      record(`${view.name}: ${label} did not jump`, track.hours.length > 10 && rate < 1, `${first?.[column].toFixed(2)} to ${last?.[column].toFixed(2)} in ${((last?.[0] - first?.[0]) / 1000).toFixed(1)} s, fastest ${rate.toFixed(3)} hours a second`)
    }
    record(`${view.name}: the address names the public room`, /room=public-volcanic/.test(decodeURIComponent(shared.search)), shared.search)
    record(`${view.name}: the line shown when shared`, /public/i.test(shared.notice), JSON.stringify(shared.notice))
    const listed = await fetch(`http://127.0.0.1:${roomPort}/public-rooms?recipe=volcanic&order=recommended`).then(r => r.json()).catch(() => null)
    record(`${view.name}: the world is in the public list`, Boolean(listed?.rows?.some(row => row.room === shared.room)), `total ${listed?.total}`)
    await frame('3-now-public')
    record(`${view.name}: no page errors`, errors.length === 0, errors.slice(0, 2).join(' | '))
    await context.close()
  }
} catch (error) {
  record('the drive ran to its end', false, String(error?.stack ?? error).split('\n').slice(0, 3).join(' '))
} finally {
  await browser?.close().catch(() => {})
  await stop('room')
  await stop('dev')
}
const failed = results.filter(r => !r.ok)
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed. Frames in ${out}`)
process.exit(failed.length ? 1 : 0)
