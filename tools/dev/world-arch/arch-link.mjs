/**
 * World arch (#993): what someone who follows a `?arch=1` link has in front of them, on the built game.
 *
 *   node tools/dev/world-arch/arch-link.mjs <out-dir>
 *
 * Needs a server at $NEXUS_URL and starts none (arch-link-job.sh builds, serves and stops one). With
 * no folder named it writes to $NEXUS_OUT. Three pages, one after another:
 *
 * - own: the link itself ($ARCH_LINK, default `planet=alpine&seed=373048&arch=1`), which opens a room of
 *   its own. From the first frame drawn in play the arch must stand and the picture in it be whole,
 *   and for eight seconds after that no ground may be built again. first.png is that frame, copied
 *   from the game's canvas behind its draw; ring.png is the same page with the car put 25 m in front
 *   of the opening by this script, to see the picture close.
 * - open: a room somebody already runs without the arch, joined with `&arch=1`. That room's world
 *   must stay as it is for both, and the console must say the link did nothing.
 * - shared: `planet=alpine&arch=1`, the planet's shared world. The same.
 *
 * The ring's own files must be asked for by the first page, and never by a page without `arch=1` or on the
 * planet's shared world. The world in the ring must come from the worker, not from slices of
 * the first page's frames.
 *
 * It prints one PASS or FAIL line for each and exits non-zero on a failure. Every wait has a limit.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { installShots, readPicture } from './drive-on.mjs'

const base = (process.env.NEXUS_URL ?? '').replace(/\/$/, '')
if (!base) { console.error('set NEXUS_URL'); process.exit(2) }
const out = path.resolve(process.argv[2] ?? process.env.NEXUS_OUT ?? 'arch-link')
await mkdir(out, { recursive: true })
const ENTER_LIMIT_MS = (Number(process.env.ARCH_ENTER_LIMIT_S) || 240) * 1000
const WATCH_MS = 8000
const own = process.env.ARCH_LINK ?? 'planet=alpine&seed=373048&arch=1'
const stamp = Date.now().toString(36)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const result = { own, load: os.loadavg()[0], checks: [], pages: {}, errors: [] }
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); result.checks.push({ ok, what }) }

/**
 * In the page before anything of the game: as soon as the game is there, look behind every draw. `install` is
 * installShots, which wraps the draw and copies the canvas.
 */
function watchEntry(install) {
  const seen = (window.__archEntry = { from: null, first: null, rebuilds: [], broken: null, last: null })
  const start = () => {
    const mira = window.mira
    if (!mira?.worldArch || !mira.terrain) { requestAnimationFrame(start); return }
    install()
    seen.from = performance.now()
    mira.terrain.onRegenerate(() => { seen.rebuilds.push(performance.now()) })
    window.__archShots.after.push(() => {
      if (!mira.shell.playing) return
      const view = mira.worldArch.view, site = mira.worldArch.standing ?? null
      const now = {
        at: performance.now(), arch: mira.params.get('world.arch').value, stands: site !== null, ready: view?.ready === true, clear: !!view && view.haze <= 0 && view.dim >= 1,
        tier: view?.tier ?? null, drawn: view?.apertureMesh.visible === true, groundReady: mira.terrain.ready !== false, transitioning: mira.shell.transitioning,
        away: site ? Math.hypot(mira.player.object.position.x - site.pose.p[0], mira.player.object.position.z - site.pose.p[2]) : null,
        generationMs: view?.stats.generationMs ?? null, sliced: view?.stats.sliced ?? null,
      }
      if (!seen.first) { seen.first = now; window.__archShots.take('first') }
      // The first frame after it in which something that was there is gone.
      else if (!seen.broken && ((seen.first.stands && !now.stands) || (seen.first.clear && !now.clear) || !now.groundReady)) seen.broken = now
      seen.last = now
    })
  }
  requestAnimationFrame(start)
}

const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
const browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })

/** Open `query` in a browser profile of its own and wait until the player has control. */
async function enter(name, query) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage(), said = [], files = []
  page.on('request', r => { if (/\/assets\/[^/?]*(WorldArch|farWorldJob)[^/?]*\.js/.test(r.url())) files.push(r.url().split('/').pop()) })
  page.on('pageerror', e => result.errors.push(`${name}: ${e.message}`))
  page.on('console', m => { if (m.text().includes('?arch=1')) said.push(m.text()); if (m.text().startsWith('world arch: the entry waited')) console.log(`WAIT ${name}: ${m.text()}`); if (m.text().startsWith('world arch: the entry built')) console.log(`BUILT ${name}: ${m.text()}`); if (m.type() === 'error') result.errors.push(`${name}: ${m.text()}`) })
  await page.addInitScript({ content: `(${watchEntry})(${installShots})` })
  await page.goto(`${base}/?${query}&vehicle=buggy&autoplay=1`, { timeout: 60000 })
  try {
    await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.__archEntry?.first, null, { timeout: ENTER_LIMIT_MS, polling: 100 })
  } catch { throw new Error(`NOT IN PLAY ${ENTER_LIMIT_MS / 1000} s after ${name} opened`) }
  const joined = await page.evaluate(() => ({ room: window.miraChat?.net?.room ?? null, connected: window.miraChat?.net?.connected === true, host: window.miraChat?.net?.isHost ?? null }))
  console.log(`JOINED ${name}: ${JSON.stringify(joined)}`)
  return { page, said, joined, files }
}
async function save(page) {
  const count = await page.evaluate(() => window.__archShots?.pictures.length ?? 0)
  for (let i = 0; i < count; i++) {
    const picture = await page.evaluate(readPicture, i)
    if (picture.png) await writeFile(path.join(out, `${picture.name}.png`), Buffer.from(picture.png, 'base64'))
    delete picture.png
    console.log(`FRAME ${picture.name}: ${picture.error ? `NOT SAVED, ${picture.error}` : `light ${picture.light.map(v => v.toFixed(0)).join('/')}`}`)
  }
}
const archOf = page => page.evaluate(() => ({ arch: window.mira.params.get('world.arch').value, stands: !!window.mira.worldArch.standing, seed: window.mira.params.get('world.seed').value }))

try {
  {
    const { page, said, joined, files } = await enter('own', own)
    await sleep(WATCH_MS)
    const seen = result.pages.own = { joined, said, ...await page.evaluate(() => window.__archEntry) }
    const { first } = seen, after = seen.rebuilds.filter(at => at > first.at), before = seen.rebuilds.length - after.length
    console.log(`FIRST in play ${(first.at / 1000).toFixed(1)} s after the page opened, load ${result.load.toFixed(0)}: ${JSON.stringify(first)}`)
    console.log(`REBUILDS of the ground once the page was running: ${before} before that frame, ${after.length} after it`)
    check(first.stands, 'the arch stands in the first frame drawn in play')
    check(files.length > 0, `its own files were downloaded: ${files.join(' ') || 'none'}`)
    check(first.sliced === false && first.generationMs > 0, `the worker made the next world: ${first.generationMs} ms`)
    check(first.ready && first.clear, 'the picture of the next world is whole in that frame')
    check(after.length === 0 && !seen.broken, `nothing is built again or taken away in the ${WATCH_MS / 1000} s after it${seen.broken ? `: ${JSON.stringify(seen.broken)}` : ''}`)
    check(said.length === 0, `the console does not say the link did nothing${said.length ? `: ${said.join(' ')}` : ''}`)
    if (first.stands) {
      await page.evaluate(() => {
        const { terrain, player } = window.mira, { p, n } = terrain.worldArchSite().pose, x = p[0] + n[0] * 25, z = p[2] + n[2] * 25
        player.teleport({ x, y: terrain.heightAt(x, z) + 1.5, z, clone() { return { ...this } } }, Math.atan2(n[0], n[2]))
      })
      await sleep(4000)
      await page.evaluate(() => { window.__archShots.wanted.push('ring') })
      await page.waitForFunction(() => window.__archShots.pictures.some(p => p.name === 'ring'), null, { timeout: 20000 })
    }
    await save(page)
    await page.context().close()
  }
  {
    const room = `archopen${stamp}`, first = await enter('host', `planet=alpine&room=${room}`), had = await archOf(first.page)
    const second = await enter('guest', `planet=alpine&room=${room}&arch=1`)
    await sleep(3000)
    const host = await archOf(first.page), guest = await archOf(second.page)
    result.pages.open = { had, host, guest, said: second.said }
    check(second.joined.host === false && !host.arch && !guest.arch && !guest.stands && guest.seed === had.seed, `a room that is already open keeps its world: ${JSON.stringify({ had, host, guest })}`)
    check(second.said.length === 1, `the console says so once: ${second.said.join(' ') || 'nothing said'}`)
    check(first.files.length === 0, `the one who opened it downloads no ring: ${first.files.join(' ') || 'none'}`)
    // The guest's link asks for a ring until the room has answered, so the file may be under way by then.
    console.log(`GUEST asked for: ${second.files.join(' ') || 'none'}`)
    await second.page.context().close()
    await first.page.context().close()
  }
  {
    const { page, said, joined, files } = await enter('shared', 'planet=alpine&arch=1'), now = await archOf(page)
    result.pages.shared = { joined, now, said }
    check(!now.arch && !now.stands, `a planet's shared world stays as it is: ${JSON.stringify(now)}`)
    check(said.length === 1, `the console says so once: ${said.join(' ') || 'nothing said'}`)
    check(files.length === 0, `nor is the ring downloaded there: ${files.join(' ') || 'none'}`)
    await page.context().close()
  }
} catch (error) { check(false, String(error?.message ?? error)) } finally {
  for (const line of result.errors.slice(0, 12)) console.log(`PAGE ERROR ${line}`)
  await writeFile(path.join(out, 'arch-link.json'), JSON.stringify(result, null, 1))
  await browser.close().catch(() => {})
}
process.exit(result.checks.every(c => c.ok) ? 0 : 1)
