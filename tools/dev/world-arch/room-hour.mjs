/**
 * World arch (#993): the hour in the opening is the hour in the room behind it.
 *
 *   NEXUS_URL=<a build in the real Workers runtime, its public rooms empty> node tools/dev/world-arch/room-hour.mjs <out-dir>
 *
 * For each pair of public worlds a first player enters the far one as from the lobby, sets its hour and stays
 * there for $ROOM_HOUR_STAY_S seconds (default 180). A second enters the near one, is seated in front of its
 * ring by the test, and drives through. The truth is the far page's own clock: the hour its sky is drawn for,
 * written down on the first player's page all the while. Compared with it, at the same moment each: the hour in
 * the opening at the plane, and the hour the driver's page has after the arrival. Then the whole direction of
 * the sun in the opening against the one over the driver, for its height alone is the same before noon and after.
 * Before that the driver stands 200 m out, where the opening is already seen: the hour in it there is printed, and in a
 * private group it must be the far world's own. far.png is that view. There the driver is taken out before the ring is
 * switched on, for within 120 m the page asks by itself; if it was ever that near, the line has no reading.
 * The far hour is set so that the rule for an empty world, which the opening followed before it knew of rooms,
 * is hours off at the plane. Where it comes out close all the same, the pair proves nothing, and fails.
 * The test places the driver's vehicle at rest on the ring's deck. From there it drives, and the crossing is the game's own.
 * With ROOM_HOUR_GROUP=1 both are in one private group instead: the first drives through the ring, sets another hour
 * over there and makes room, and the second, who comes into the group's home world after them, follows. The public
 * list must then know nothing of the group. In one pair the first sets no hour but brings the one every world has
 * that nobody set, which a page leaves out of what it tells the room. For that the test gives its ring that hour,
 * after waiting until the rule for an empty world is well away from it: the two days pass at nearly one pace.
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
const GROUP = process.env.ROOM_HOUR_GROUP === '1'
const PAIRS = [
  { from: 'archipelago', to: 'alpine', day: 'runs' },
  { from: 'desert', to: 'ares', day: GROUP ? 'untouched' : 'runs' },
  ...(GROUP ? [] : [{ from: 'swamp', to: 'archipelago', day: 'stopped' }]),
].filter(pair => !process.env.ROOM_HOUR_TO || process.env.ROOM_HOUR_TO.split(' ').includes(pair.to))
/** Game hours two readings may differ by: the clock's last digits. */
const CLOSE_H = 0.05
/** The least the rule for an empty world must be off at the plane, or a pair cannot tell the two apart. */
const TELLING_H = 3
/** The same as the first player goes in where nobody sets an hour: the rule gains an hour or so on that world's day before the driver comes. */
const WAIT_TELLING_H = 8
/** Metres out where the opening is read from afar, and those within which a page asks again by itself (ARCH_PREPARE_RANGE). */
const FAR_M = 200, NEAR_M = 120
/** About how long after the far hour is set the driver crosses, beyond STAY_S: a page load, the wait at the ring, the drive. */
const DRIVE_IN_S = 110
/** Metres out on the deck where the driver waits, on the centre line. */
const WAIT_M = 13
const sleep = ms => new Promise(r => setTimeout(r, ms))
const apart = (a, b) => Math.abs(((a - b) % 24 + 36) % 24 - 12)
const results = []
let failed = 0, unread = 0
const say = (ok, line) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${line}`); if (!ok) failed++ }
const noReading = line => { console.log(`NO READING ${line}`); unread++ }

await mkdir(out, { recursive: true })
const launch = () => chromium.launch({ ...(process.env.NEXUS_CHROME ?? process.env.CHROME_PATH ? { executablePath: process.env.NEXUS_CHROME ?? process.env.CHROME_PATH } : { channel: 'chrome' }), headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })

/** `ring`: where this world's ring will stand, for a player who must be far from it before it does. */
async function enter(browser, recipe, room = '', ring = null) {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage()
  page.on('pageerror', e => console.log(`PAGE ERROR on ${recipe}: ${e.message}`))
  await page.goto(`${base}/?planet=${recipe}${room && `&room=${room}`}&vehicle=buggy&autoplay=1`, { timeout: 60000 })
  await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.archTransit && window.miraChat?.net?.connected === true
    && window.mira.terrain.ready !== false && !window.mira.materialize.isMaterializing(window.mira.player), null, { timeout: ENTER_MS })
  await keepDistance(page)
  if (ring) await goFar(page, ring)
  await page.evaluate(() => window.mira.params.set('world.arch', true))
  await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.terrain.worldArchSite?.() && !!window.mira.worldArch.view, null, { timeout: 60000 })
  await keepHours(page)
  return page
}

/** In the page: how far the vehicle is from the ring, and the least it has been since the ring stands. */
const keepDistance = page => page.evaluate(() => {
  const { terrain } = window.mira, wrap = d => d - Math.round(d / terrain.wrapSize) * terrain.wrapSize
  let least = Infinity
  window.roomHourMetres = () => {
    const p = terrain.worldArchSite?.()?.pose.p, t = window.mira.player.body.translation()
    const now = p ? Math.hypot(wrap(t.x - p[0]), wrap(t.z - p[2])) : Infinity
    return { now, least: least = Math.min(least, now) }
  }
  window.roomHourMetres()
  setInterval(window.roomHourMetres, 50)
})
/** Out in front of the ring, or of the place where it will stand, looking at it. */
async function goFar(page, ring = null) {
  await page.evaluate(({ ring, out }) => {
    const { player, terrain } = window.mira, { p, n } = ring ?? terrain.worldArchSite().pose, x = p[0] + n[0] * out, z = p[2] + n[2] * out
    player.teleport({ x, y: Math.max(terrain.heightAt(x, z), terrain.liquidHeightAt?.(x, z) ?? -Infinity) + 1.5, z, clone() { return { ...this } } }, Math.atan2(n[0], n[2]))
  }, { ring, out: FAR_M })
  await sleep(4000)
}

/** The room's day as this page holds it, its seed, and the sun over this page. */
const day = page => page.evaluate(() => {
  const { params, planets, shell } = window.mira, of = id => params.get(id).value, sky = shell.skyEnvironment()
  return { recipe: planets.currentPlanet().id, room: (window.miraNet ?? window.miraChat.net).room, seed: of('world.seed'), hour: of('sun.timeOfDay'), epoch: of('sun.dayEpoch'), length: of('sun.dayLength'), sun: sky.sunDirection.toArray(), ...window.roomHourNow() }
})
/**
 * In the page: the hour its sky is drawn for, without what the camera's place adds to it (solarCoordinates in
 * skyMath.ts), so the hour of the room's clock as this player sees it. Written down ten times a second.
 */
const keepHours = page => page.evaluate(() => {
  const { params, shell, game, terrain } = window.mira
  const placeHours = window.roomHourPlace = x => 24 * Math.round(params.get('sun.spatialScale').value) * x / terrain.wrapSize
  window.roomHourNow = () => ({ clock: ((shell.skyEnvironment().hour - placeHours(game.camera.position.x)) % 24 + 24) % 24, at: Date.now() / 1000 })
  window.roomHours = []
  setInterval(() => window.roomHours.push(window.roomHourNow()), 100)
})
/** What that page had at a moment: between its two notes round it, which a busy machine may leave seconds apart. Null when they are more than five, or there are none. */
const noted = (page, at) => page.evaluate(async at => {
  const notes = window.roomHours
  for (let k = 0; k < 50 && !(notes.at(-1)?.at >= at); k++) await new Promise(r => setTimeout(r, 100))
  const next = notes.findIndex(one => one.at >= at), a = notes[next - 1], b = notes[next]
  if (!a || !b || b.at - a.at > 5) return null
  const gone = ((b.clock - a.clock) % 24 + 36) % 24 - 12
  return ((a.clock + gone * (at - a.at) / Math.max(b.at - a.at, 1e-6)) % 24 + 24) % 24
}, at)
/** What the opening shows now: the hour it is lit by, the sun in it, and the hour an empty world would have given. */
const opening = page => page.evaluate(() => {
  const arch = window.mira.worldArch, to = arch.destination(true), sun = arch.view?.uSun?.value
  // A planet nobody has told about gets the hour of an empty world: what the opening showed before it knew of rooms.
  return { to, hour: arch.hourOf(to), empty: arch.hourOf({ ...to, seed: -1 }), sun: sun ? sun.toArray() : null, picture: arch.pictureSite(true) !== null, at: Date.now() / 1000, arriving: window.mira.archTransit.arriving === true, lastHold: window.mira.archTransit.lastHold ?? null }
})
/** Degrees between two directions. */
const between = (a, b) => Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b)))) * 180 / Math.PI
const clockOf = (a, b) => ((a - b) % 24 + 36) % 24 - 12

/**
 * Sets the far room's hour so that, when the driver comes, its ring stands in daylight and the rule for an empty
 * world is as far off as it can be. Both paces are read here, on the far page itself.
 */
async function setHour(host, to, stopped) {
  const read = () => host.evaluate(to => ({ ...window.roomHourNow(), empty: window.mira.worldArch.hourOf({ recipe: to, seed: -1 }) }), to)
  const a = await read()
  await sleep(10000)
  const b = await read(), ahead = (STAY_S + DRIVE_IN_S) / (b.at - a.at)
  const empty = b.empty + clockOf(b.empty, a.empty) * ahead, goes = stopped ? 0 : clockOf(b.clock, a.clock) * ahead
  const place = await host.evaluate(() => window.roomHourPlace(window.mira.terrain.worldArchSite().pose.p[0]))
  const then = [7, 12.5, 18].map(local => local - place).sort((p, q) => apart(q, empty) - apart(p, empty))[0]
  const hour = ((then - goes) % 24 + 24) % 24
  await host.evaluate(({ hour, stopped }) => { const { params } = window.mira; if (stopped) params.set('sun.dayLength', 0); params.set('sun.timeOfDay', hour) }, { hour, stopped })
  await sleep(3000)
  console.log(`HOUR set in ${to}: ${hour.toFixed(2)} h, for ${((then % 24 + 24) % 24).toFixed(2)} h as the driver comes, where an empty world would have ${((empty % 24 + 24) % 24).toFixed(2)} h`)
}

/** At rest on the deck in front of the ring, looking in. */
async function seat(page) {
  await page.evaluate(out => {
    const mira = window.mira, { p, n } = mira.terrain.worldArchSite().pose, x = p[0] + n[0] * out, z = p[2] + n[2] * out
    const hit = mira.game.world.castRay({ origin: { x, y: p[1] + 3, z }, dir: { x: 0, y: -1, z: 0 } }, 20, true, 8, (0xffff << 16) | 1)
    mira.player.teleport({ x, y: (hit ? p[1] + 3 - hit.timeOfImpact : p[1]) + 1.5, z, clone() { return { ...this } } }, Math.atan2(n[0], n[2]))
  }, WAIT_M)
  await sleep(5000)
  await page.evaluate(() => { try { window.mira.camera?.snapBehind?.(window.mira.player.body.rotation()) } catch { /* it follows by itself */ } })
}
/** One moment of driving straight for the opening. */
const steer = page => page.evaluate(() => {
  const mira = window.mira, { p, n } = mira.terrain.worldArchSite().pose, t = mira.player.body.translation(), q = mira.player.body.rotation(), v = mira.player.body.linvel()
  const front = (t.x - p[0]) * n[0] + (t.z - p[2]) * n[2], aim = front - 12
  const fx = -2 * (q.w * q.y + q.x * q.z), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
  const off = Math.atan2(-fx, -fz) - Math.atan2(t.x - p[0] - n[0] * aim, t.z - p[2] - n[2] * aim), input = mira.game.input.external
  input.x = Math.max(-1, Math.min(1, Math.atan2(Math.sin(off), Math.cos(off)) * 1.6))
  input.y = Math.max(0, Math.min(1, 0.25 + (14 - Math.hypot(v.x, v.z)) * 0.5))
})
const letGo = page => page.evaluate(() => { const input = window.mira.game.input.external; input.x = input.y = 0 })
/** The sun over the player as they are let go in the far world, and how far round the planet from its ring. */
const arrival = page => page.evaluate(() => new Promise((done, fail) => {
  const by = performance.now() + 60000, { archTransit: transit, shell, game, terrain, params } = window.mira
  let frames = 0
  const look = () => {
    if (transit.arriving !== true && transit.lastHold && (window.miraNet ?? window.miraChat.net).connected) frames++
    if (frames > 2) {
      const site = terrain.worldArchSite(), size = terrain.wrapSize, c = game.camera.position
      if (!site) return fail(new Error('the far world has no ring'))
      const wrap = d => d - Math.round(d / size) * size
      // Degrees round the planet from the ring to the camera.
      const beside = 360 * Math.abs(Math.round(params.get('sun.spatialScale').value)) * Math.hypot(wrap(c.x - site.pose.p[0]), wrap(c.z - site.pose.p[2])) / size
      return done({ sun: shell.skyEnvironment().sunDirection.toArray(), beside, at: Date.now() / 1000 })
    }
    if (performance.now() > by) return fail(new Error('the vehicle was not let go in 60 s'))
    requestAnimationFrame(look)
  }
  look()
}))
/** The first of a private group goes through the ring and then stands aside, for the second comes out there too. Returns where that ring stands. */
async function goThrough(page, name, untouched) {
  const ring = await page.evaluate(() => { const { p, n } = window.mira.terrain.worldArchSite().pose; return { p: [...p], n: [...n] } })
  if (untouched) for (const by = Date.now() + 900000; ;) {
    const off = await page.evaluate(least => {
      const { worldArch: arch, params } = window.mira, hour = params.get('sun.timeOfDay').def.default, rule = arch.hourOf(arch.destination(true))
      const off = Math.abs(((rule - hour) % 24 + 36) % 24 - 12)
      if (off >= least) arch.hourOf = () => hour
      return off
    }, WAIT_TELLING_H)
    if (off >= WAIT_TELLING_H) break
    if (Date.now() > by) throw new Error(`${name}: the rule for an empty world stayed near the hour nobody set`)
    await sleep(5000)
  }
  await seat(page)
  await page.waitForFunction(() => window.mira.worldArch.pictureSite(true) !== null && window.mira.worldArch.view.settled, null, { timeout: 90000 })
  for (const by = Date.now() + 120000; !await page.evaluate(() => window.mira.archTransit.arriving === true || !!window.mira.archTransit.lastHold);) {
    if (Date.now() > by) throw new Error(`${name}: the first player's vehicle never crossed`)
    await steer(page)
    await sleep(40)
  }
  await letGo(page)
  await arrival(page)
  await page.evaluate(() => { delete window.mira.worldArch.hourOf })
  await sleep(3000)
  await page.evaluate(() => {
    const { player, terrain } = window.mira, { p, n } = terrain.worldArchSite().pose, x = p[0] + n[2] * 45, z = p[2] - n[0] * 45
    player.teleport({ x, y: Math.max(terrain.heightAt(x, z), terrain.liquidHeightAt?.(x, z) ?? -Infinity) + 2, z, clone() { return { ...this } } }, 0)
  })
  await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.worldArch.view && !window.mira.archTransit.arriving, null, { timeout: 60000 })
  return ring
}

async function pass({ from, to, day: kind }) {
  const name = `${GROUP ? 'private group, ' : ''}${from} to ${to}${kind === 'stopped' ? ', its day stopped' : kind === 'untouched' ? ', where nobody set an hour' : ''}`, file = `${GROUP ? 'group-' : ''}${from}-${to}`
  const group = GROUP ? `hour${Date.now().toString(36)}${to}` : ''
  const [hostBrowser, driverBrowser] = [await launch(), await launch()]
  try {
    const host = await enter(hostBrowser, GROUP ? from : to, group)
    const ring = GROUP ? await goThrough(host, name, kind === 'untouched') : null
    if (kind === 'untouched') {
      const left = await host.evaluate(() => window.mira.params.snapshot('world', true)['sun.timeOfDay'] === undefined)
      say(left, `${name}: the first player's page leaves the hour out of what it tells the room`)
    } else await setHour(host, to, kind === 'stopped')
    const first = await day(host)
    console.log(`HOST in ${first.room}: seed ${first.seed}, ${first.hour} h at ${first.epoch.toFixed(1)}, a day of ${first.length} s`)
    await sleep(STAY_S * 1000)
    const driver = await enter(driverBrowser, from, group, ring)
    const row = GROUP ? null : await driver.evaluate(async recipe => (await (await fetch('/public-rooms?')).json()).byRecipe.find(g => g.recipeId === recipe)?.sample[0] ?? null, to)
    if (GROUP) {
      const list = await driver.evaluate(async () => (await fetch('/public-rooms?')).text())
      say(first.room.startsWith(`${group}__`) && !list.includes(group), `${name}: the first player is in ${first.room}, and the public list does not know the group`)
    } else {
      const bytes = JSON.stringify(row).length, without = JSON.stringify({ ...row, clock: undefined }).length
      console.log(`ROW ${JSON.stringify(row)}`)
      say(Array.isArray(row?.clock), `${name}: the directory tells the far room's clock, ${bytes - without} of the row's ${bytes} bytes`)
    }
    if (!ring) await goFar(driver)
    await sleep(8000)
    const metres = await driver.evaluate(() => window.roomHourMetres()), seen = await opening(driver), hostThen = await noted(host, seen.at)
    await driver.screenshot({ path: path.join(out, `${file}-far.png`), timeout: 20000 }).catch(e => console.log(`no picture from far off: ${e.message}`))
    const farLine = `${name}: ${seen.hour.toFixed(2)} h in the opening from ${metres.now.toFixed(0)} m, never nearer than ${metres.least.toFixed(0)}, ${hostThen === null ? 'none noted' : hostThen.toFixed(2) + ' h'} on the first player's page`
    if (!GROUP) console.log(`HOUR ${farLine}`)
    else if (hostThen === null || metres.least <= NEAR_M) noReading(farLine)
    else say(apart(seen.hour, hostThen) < CLOSE_H, farLine)
    // At rest in front of the opening until the far world is in it and lit, then straight through.
    await seat(driver)
    await driver.waitForFunction(() => window.mira.worldArch.pictureSite(true) !== null && window.mira.worldArch.view.settled, null, { timeout: 90000 })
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
      await steer(driver)
      await sleep(40)
    }
    await letGo(driver)
    // A private ring has the group's own hour for that world, whatever the seed: the first player's page tells the other one.
    if (GROUP) last.empty = await host.evaluate(to => window.mira.worldArch.hourOf({ recipe: to, seed: -1 }), to)
    // The sun over the driver as they are let go, two frames on: later the vehicle has rolled on, and on a small planet the sun with it.
    const landed = await arrival(driver)
    await sleep(1500)
    const there = await day(driver), hosts = await day(host)
    await driver.screenshot({ path: path.join(out, `${file}-after.png`), timeout: 20000 }).catch(e => console.log(`no picture after: ${e.message}`))
    say(there.room === hosts.room && there.seed === hosts.seed, `${name}: the driver came out in ${there.room} beside the first player, seed ${there.seed}`)
    const same = there.hour === hosts.hour && there.epoch === hosts.epoch && there.length === hosts.length
    say(same, `${name}: driver and first player hold one clock, ${there.hour} h at ${there.epoch.toFixed(1)}, a day of ${there.length} s`)
    results.push({ name, first, row, shown, last, landed, there, hosts })
    const [far, then, free] = [await noted(host, last.at), await noted(host, there.at), await noted(host, landed.at)]
    if (far === null || then === null || free === null) {
      noReading(`${name}: the first player's page wrote down no hour at the plane or after it, so the hours were not compared`)
      return
    }
    say(apart(last.hour, far) < CLOSE_H, `${name}: ${last.hour.toFixed(2)} h in the opening at the plane, ${far.toFixed(2)} h on the first player's page at that moment`)
    say(apart(there.clock, then) < CLOSE_H, `${name}: ${there.clock.toFixed(2)} h on the driver's page after the arrival, ${then.toFixed(2)} h on the first player's`)
    const off = apart(last.empty, far)
    say(off >= TELLING_H, `${name}: ${off >= TELLING_H ? 'the pair tells' : 'THIS PAIR PROVES NOTHING'}: as for an empty world the opening would have had ${last.empty.toFixed(2)} h, ${off.toFixed(2)} h off, and ${TELLING_H} are needed`)
    // The picture takes the sun in steps of 2 degrees, of 10 in full night, and the day goes on while the vehicle is held. The
    // opening has the sun of the ring's place and the page that of its camera. Three more for a sky that sets its sun by the planet's orbit.
    const dark = last.sun && last.sun[1] < -0.2 && landed.sun[1] < -0.2
    const may = (dark ? 10 : 2) + 3 + apart(free, far) * 15 + landed.beside, turned = last.sun ? between(last.sun, landed.sun) : Infinity
    say(turned < may, `${name}: the sun in the opening stood ${turned.toFixed(1)} degrees from the one over the driver as they were let go ${(landed.at - last.at).toFixed(1)} s later, ${may.toFixed(1)} allowed (${landed.beside.toFixed(1)} for the place)`)
    // After a long hold so much is allowed that the sun no longer tells the two hours apart. Nothing failed then.
    const rule = `${name}: by the rule for an empty world it would have been about ${(off * 14).toFixed(0)} degrees`
    if (off * 14 > 2 * may) say(true, rule)
    else noReading(`${rule}, and ${may.toFixed(0)} are allowed`)
  } finally {
    await hostBrowser.close()
    await driverBrowser.close()
  }
}

for (const pair of PAIRS) {
  try { await pass(pair) } catch (e) { say(false, `${pair.from} to ${pair.to}: ${e.message}`) }
}
await writeFile(path.join(out, 'room-hour.json'), JSON.stringify(results, null, 1))
console.log(`ROOM HOUR ${failed ? 'FAILED' : unread ? 'NOT PROVEN' : 'OK'}: ${failed} failed, ${results.length} of ${PAIRS.length} pairs driven, ${unread} lines without a reading`)
// Without a reading nothing failed, and nothing is proven either.
process.exit(failed ? 1 : unread ? 3 : 0)
