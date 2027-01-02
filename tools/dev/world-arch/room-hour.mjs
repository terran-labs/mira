/**
 * World arch (#993): the hour in the opening is the hour in the room behind it.
 *
 *   NEXUS_URL=<a build in the real Workers runtime, its public rooms empty> node tools/dev/world-arch/room-hour.mjs <out-dir>
 *
 * For each pair of public worlds a first player enters the far one as from the lobby and stays there for
 * $ROOM_HOUR_STAY_S seconds (default 180). A second enters the near one, is seated in front of its ring by
 * the test, and drives through. Said and compared: the hour and the height of the sun in the opening at the
 * plane, the same after the arrival, and the clock the first player has on their own page at that moment.
 * Also how far off the picture would have been by the rule for an empty world, and what the directory says.
 * The test places the driver's vehicle at rest on the ring's deck. From there it drives, and the crossing is the game's own.
 * before.png and after.png of each pair are the driver's own view. Prints PASS or FAIL lines. The two pages
 * share the machine: read no time from this run.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const base = process.env.NEXUS_URL?.replace(/\/$/, '')
if (!base) throw new Error('NEXUS_URL names the server: room-hour-job.sh starts one')
const out = path.resolve(process.argv[2] ?? process.env.NEXUS_OUT ?? 'room-hour')
const STAY_S = Number(process.env.ROOM_HOUR_STAY_S) || 180
const ENTER_MS = (Number(process.env.ARCH_ENTER_LIMIT_S) || 420) * 1000
/** From, to (the next world in the circle, which its front shows), and what the first player does to the far day. */
const PAIRS = [
  { from: 'archipelago', to: 'alpine', day: 'runs' },
  { from: 'desert', to: 'ares', day: 'runs' },
  { from: 'swamp', to: 'archipelago', day: 'stopped' },
].filter(pair => !process.env.ROOM_HOUR_TO || process.env.ROOM_HOUR_TO.split(' ').includes(pair.to))
/** Game hours two readings may differ by: the clock's last digits. */
const CLOSE_H = 0.05
/** Metres out on the deck where the driver waits, on the centre line. */
const WAIT_M = 13
const sleep = ms => new Promise(r => setTimeout(r, ms))
const apart = (a, b) => Math.abs(((a - b) % 24 + 36) % 24 - 12)
const results = []
let failed = 0
const say = (ok, line) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${line}`); if (!ok) failed++ }

await mkdir(out, { recursive: true })
const launch = () => chromium.launch({ ...(process.env.NEXUS_CHROME ?? process.env.CHROME_PATH ? { executablePath: process.env.NEXUS_CHROME ?? process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })

async function enter(browser, recipe) {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage()
  page.on('pageerror', e => console.log(`PAGE ERROR on ${recipe}: ${e.message}`))
  await page.goto(`${base}/?planet=${recipe}&vehicle=buggy&autoplay=1`, { timeout: 60000 })
  await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.archTransit && window.miraChat?.net?.connected === true
    && window.mira.terrain.ready !== false && !window.mira.materialize.isMaterializing(window.mira.player), null, { timeout: ENTER_MS })
  await page.evaluate(() => window.mira.params.set('world.arch', true))
  await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.terrain.worldArchSite?.() && !!window.mira.worldArch.view, null, { timeout: 60000 })
  return page
}

/** The room's day as this page holds it, its seed, and the sun over this page. */
const day = page => page.evaluate(() => {
  const { params, planets, shell } = window.mira, of = id => params.get(id).value, sky = shell.skyEnvironment()
  return { recipe: planets.currentPlanet().id, room: (window.miraNet ?? window.miraChat.net).room, seed: of('world.seed'), hour: of('sun.timeOfDay'), epoch: of('sun.dayEpoch'), length: of('sun.dayLength'), up: Math.asin(sky.sunDirection.y) * 180 / Math.PI, local: sky.hour, at: Date.now() / 1000 }
})
/** What the opening shows now: the hour it is lit by, the sun in it, and the hour an empty world would have given. */
const opening = page => page.evaluate(() => {
  const arch = window.mira.worldArch, to = arch.destination(true), sun = arch.view?.uSun?.value
  // A planet nobody has told about gets the hour of an empty world: what the opening showed before it knew of rooms.
  return { to, hour: arch.hourOf(to), empty: arch.hourOf({ ...to, seed: -1 }), up: sun ? Math.asin(sun.y / Math.hypot(sun.x, sun.y, sun.z)) * 180 / Math.PI : null, picture: arch.pictureSite(true) !== null, at: Date.now() / 1000, arriving: window.mira.archTransit.arriving === true, lastHold: window.mira.archTransit.lastHold ?? null }
})

async function pass({ from, to, day: kind }) {
  const name = `${from} to ${to}${kind === 'stopped' ? ', its day stopped' : ''}`, file = `${from}-${to}`
  const [hostBrowser, driverBrowser] = [await launch(), await launch()]
  try {
    const host = await enter(hostBrowser, to)
    if (kind === 'stopped') await host.evaluate(() => { const { params } = window.mira; params.set('sun.dayLength', 0); params.set('sun.timeOfDay', 21) })
    const first = await day(host)
    console.log(`HOST in ${first.room}: seed ${first.seed}, ${first.hour} h at ${first.epoch.toFixed(1)}, a day of ${first.length} s`)
    await sleep(STAY_S * 1000)
    const driver = await enter(driverBrowser, from)
    const row = await driver.evaluate(async recipe => (await (await fetch('/public-rooms?')).json()).byRecipe.find(g => g.recipeId === recipe)?.sample[0] ?? null, to)
    const bytes = JSON.stringify(row).length, without = JSON.stringify({ ...row, clock: undefined }).length
    console.log(`ROW ${JSON.stringify(row)}`)
    say(Array.isArray(row?.clock), `${name}: the directory tells the far room's clock, ${bytes - without} of the row's ${bytes} bytes`)

    // At rest in front of the opening until the far world is in it and lit, then straight through.
    await driver.evaluate(out => {
      const mira = window.mira, { p, n } = mira.terrain.worldArchSite().pose, x = p[0] + n[0] * out, z = p[2] + n[2] * out
      const hit = mira.game.world.castRay({ origin: { x, y: p[1] + 3, z }, dir: { x: 0, y: -1, z: 0 } }, 20, true, 8, (0xffff << 16) | 1)
      mira.player.teleport({ x, y: (hit ? p[1] + 3 - hit.timeOfImpact : p[1]) + 1.5, z, clone() { return { ...this } } }, Math.atan2(n[0], n[2]))
    }, WAIT_M)
    await sleep(5000)
    await driver.evaluate(() => { try { window.mira.camera?.snapBehind?.(window.mira.player.body.rotation()) } catch { /* it follows by itself */ } })
    await driver.waitForFunction(() => window.mira.worldArch.pictureSite(true) !== null && window.mira.worldArch.view.settled, null, { timeout: 90000 })
    const early = await opening(driver)
    await sleep(12000)
    await driver.screenshot({ path: path.join(out, `${file}-before.png`), timeout: 20000 }).catch(e => console.log(`no picture before: ${e.message}`))
    const shown = await opening(driver)
    say(shown.to.seed === first.seed, `${name}: the opening shows the world the first player is in, seed ${shown.to.seed}`)

    const by = Date.now() + 120000
    let last = shown
    for (;;) {
      const now = await opening(driver)
      if (now.arriving || now.lastHold) break
      last = now
      if (Date.now() > by) throw new Error(`${name}: the vehicle never crossed`)
      await driver.evaluate(() => {
        const mira = window.mira, { p, n } = mira.terrain.worldArchSite().pose, t = mira.player.body.translation(), q = mira.player.body.rotation(), v = mira.player.body.linvel()
        const front = (t.x - p[0]) * n[0] + (t.z - p[2]) * n[2], aim = front - 12
        const fx = -2 * (q.w * q.y + q.x * q.z), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
        const off = Math.atan2(-fx, -fz) - Math.atan2(t.x - p[0] - n[0] * aim, t.z - p[2] - n[2] * aim), input = mira.game.input.external
        input.x = Math.max(-1, Math.min(1, Math.atan2(Math.sin(off), Math.cos(off)) * 1.6))
        input.y = Math.max(0, Math.min(1, 0.25 + (14 - Math.hypot(v.x, v.z)) * 0.5))
      })
      await sleep(40)
    }
    await driver.evaluate(() => { const input = window.mira.game.input.external; input.x = input.y = 0 })
    await driver.waitForFunction(() => window.mira.archTransit.arriving !== true && !!window.mira.archTransit.lastHold && (window.miraNet ?? window.miraChat.net).connected, null, { timeout: 60000 })
    await sleep(1500)
    const there = await day(driver), hosts = await day(host)
    await driver.screenshot({ path: path.join(out, `${file}-after.png`), timeout: 20000 }).catch(e => console.log(`no picture after: ${e.message}`))
    say(there.room === hosts.room && there.seed === hosts.seed, `${name}: the driver came out in ${there.room} beside the first player, seed ${there.seed}`)
    const same = there.hour === hosts.hour && there.epoch === hosts.epoch && there.length === hosts.length
    say(same, `${name}: driver and first player hold one clock, ${there.hour} h at ${there.epoch.toFixed(1)}, a day of ${there.length} s`)
    // Game hours a second. A day of -1 follows the orbit: only the game knows how long that is, so it is read off the opening. The sun below checks it.
    const moved = (last.hour - early.hour + 24) % 24, pace = there.length < 0 ? moved / (last.at - early.at) : there.length > 0 ? 24 / there.length : 0
    const far = (there.hour + (last.at - there.epoch) * pace) % 24
    say(apart(last.hour, far) < CLOSE_H, `${name}: ${last.hour.toFixed(2)} h in the opening at the plane, ${far.toFixed(2)} h in that room at that moment`)
    console.log(`${name}: as for an empty world the opening would have had ${last.empty.toFixed(2)} h, ${apart(last.empty, far).toFixed(2)} h off`)
    // The picture takes the sun in steps of 2 degrees, of 10 in full night, and the day goes on while the vehicle is held.
    const may = (last.up < -12 && there.up < -12 ? 10 : 2) + 1 + (there.at - last.at) * pace * 15
    say(last.up !== null && Math.abs(last.up - there.up) < may, `${name}: the sun stood ${last.up?.toFixed(1)} degrees up in the opening and ${there.up.toFixed(1)} over the driver ${(there.at - last.at).toFixed(1)} s later, ${may.toFixed(1)} allowed`)
    results.push({ name, first, row, shown, last, there, hosts })
  } finally {
    await hostBrowser.close()
    await driverBrowser.close()
  }
}

for (const pair of PAIRS) {
  try { await pass(pair) } catch (e) { say(false, `${pair.from} to ${pair.to}: ${e.message}`) }
}
await writeFile(path.join(out, 'room-hour.json'), JSON.stringify(results, null, 1))
console.log(`ROOM HOUR ${failed ? 'FAILED' : 'OK'}: ${failed} failed, ${results.length} of ${PAIRS.length} pairs driven`)
process.exit(failed ? 1 : 0)
