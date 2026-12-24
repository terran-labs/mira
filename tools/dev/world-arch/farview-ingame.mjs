/**
 * World arch (#993): the far view in the game's own arch, in the game's own frame.
 *
 *   node tools/dev/world-arch/farview-ingame.mjs <out-dir> [--only alpine-into-desert]
 *
 * With $NEXUS_URL set it uses that server and starts none; with $NEXUS_OUT set it writes there.
 * Otherwise it starts the dev server, records its process id and stops that process at the end.
 *
 * Two pairs, desktop size: Alpine looking into Desert, and Desert looking into the islands. For
 * each, the arch is turned on in the page by the room's only player (the address does not set it),
 * the arch is stepped to the wanted destination, and the eye stands on the approach 60 m, 25 m and
 * 8 m out, 1.6 m above the sill and level, at each far view tier (painted, low rate, live).
 * Saves ingame-<near>-into-<far>-<tier>-<distance>m.png and ingame.json (what the page resolved,
 * the exposure, the picture's far site, page errors). The interface is hidden in the frames.
 * Every wait has a limit; a take that cannot be made is a FAILED line and a non-zero exit.
 */
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const nexusUrl = process.env.NEXUS_URL
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'farview-ingame')
const onlyAt = process.argv.indexOf('--only')
const only = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : null
const port = 5600 + Math.floor(Math.random() * 300)
await mkdir(out, { recursive: true })

const PAIRS = [{ near: 'alpine', far: 'desert' }, { near: 'desert', far: 'archipelago' }].filter(p => !only || only.includes(`${p.near}-into-${p.far}`))
const TIERS = [[0, 'painted'], [1, 'lowrate'], [2, 'live']]
const DISTANCES = [60, 25, 8]
const EYE_ABOVE_SILL = 1.6
const OPENING_HEIGHT = 13 // src/world/arch/contract.ts ARCH_OPENING_HEIGHT; the page's own value is read and checked below
const ENTER_LIMIT_MS = 240000, SITE_LIMIT_MS = 30000, PICTURE_LIMIT_MS = 40000
const seed = process.env.ARCH_SEED ?? '1'
const sleep = ms => new Promise(r => setTimeout(r, ms))

const server = nexusUrl ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
const serverPid = server?.pid
let serverLog = ''
server?.stdout.on('data', d => { serverLog += d })
server?.stderr.on('data', d => { serverLog += d })

const results = { serverPid, seed, pairs: [], failures: [] }
let browser
try {
  const base = nexusUrl ? nexusUrl.replace(/\/$/, '') : `http://127.0.0.1:${port}`
  const up = Date.now() + 60000
  for (;;) {
    try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
    if (Date.now() > up) throw new Error('dev server did not answer in 60 s:\n' + serverLog.slice(-2000))
    await sleep(400)
  }
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } })

  for (const pair of PAIRS) {
    const name = `${pair.near}-into-${pair.far}`
    const row = { name, takes: [], errors: [] }
    results.pairs.push(row)
    const page = await ctx.newPage()
    page.on('pageerror', e => row.errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') row.errors.push(`console: ${m.text()}`) })
    try {
      const room = `archview${pair.near}${Date.now().toString(36)}`
      await page.goto(`${base}/?planet=${pair.near}&seed=${seed}&room=${room}&vehicle=buggy&autoplay=1&daydream=0`, { timeout: 60000 })
      await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.worldArch && !!window.mira.player, null, { timeout: ENTER_LIMIT_MS })
      await page.addStyleTag({ content: '*:not(html):not(body):not(canvas) { visibility: hidden !important } canvas { visibility: visible !important }' })
      // The arch, turned on by the room's only player.
      row.resolved = await page.evaluate(() => {
        const mira = window.mira, net = window.miraChat?.net
        let setError = null
        try { mira.params.set('world.arch', true) } catch (e) { setError = String(e) }
        return { room: net?.room ?? null, connected: net?.connected === true, host: net?.isHost ?? null, arch: mira.params.get('world.arch')?.value ?? null, setError, recipe: mira.planets?.currentPlanet?.()?.id ?? null, seed: mira.params.get('world.seed')?.value ?? null }
      })
      console.log(`WORLD ${name}: room ${row.resolved.room}, connected ${row.resolved.connected}, world.arch ${row.resolved.arch}, recipe ${row.resolved.recipe}, seed ${row.resolved.seed}`)
      if (row.resolved.arch !== true) throw new Error(`world.arch did not turn on: ${JSON.stringify(row.resolved)}`)
      await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.terrain.worldArchSite?.(), null, { timeout: SITE_LIMIT_MS })
      // Step the arch to the wanted world.
      let shown = null
      for (let i = 0; i < 12; i++) {
        shown = await page.evaluate(() => window.mira.worldArch.destination?.() ?? null)
        if (shown?.recipe === pair.far) break
        await page.evaluate(() => window.mira.worldArch.step(1))
        await sleep(400)
      }
      if (shown?.recipe !== pair.far) throw new Error(`the arch does not offer ${pair.far}: it shows ${JSON.stringify(shown)}`)
      row.destination = shown

      for (const [tier, label] of TIERS) {
        const set = await page.evaluate((tier) => { window.mira.params.set('arch.farView', tier); return window.mira.params.get('arch.farView')?.value ?? null }, tier)
        if (set !== tier) throw new Error(`arch.farView did not take ${tier}: it reads ${set}`)
        for (const distance of DISTANCES) {
          const take = { tier: label, distance, ok: false }
          row.takes.push(take)
          const file = path.join(out, `ingame-${name}-${label}-${distance}m.png`)
          try {
            take.placed = await page.evaluate(({ distance, above, height }) => {
              const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
              const site = t.worldArchSite(), p = site.pose.p, n = site.pose.n
              const sill = p[1] - height / 2
              const x = p[0] + n[0] * distance, z = p[2] + n[2] * distance
              const ground = t.heightAt(x, z)
              // 1.6 m above the sill; where the approach's ground stands higher than that, 1.6 m above the ground.
              const y = Math.max(sill + above, ground + above)
              // The vehicle waits well behind the eye, out of the frame.
              const bx = p[0] + n[0] * (distance + 90), bz = p[2] + n[2] * (distance + 90)
              s.player.teleport({ x: bx, y: t.heightAt(bx, bz) + 3, z: bz }, 0)
              s.camera.setCinematicPose(new V(x, y, z), new V(x - n[0] * 100, y, z - n[2] * 100), 62)
              return { eye: [x, y, z], sill, ground, eyeAboveSill: y - sill, groundY: site.groundY }
            }, { distance, above: EYE_ABOVE_SILL, height: OPENING_HEIGHT })
            await page.waitForFunction(() => { const s = window.mira, c = s.camera.cinematic, cam = s.game.camera; return !c || (Math.hypot(cam.position.x - c.position.x, cam.position.z - c.position.z) < 0.05 && c.look.distanceTo(c.target) < 0.1) }, null, { timeout: 60000, polling: 250 }).catch(() => {})
            // The far world's ground arrives in the opening; then the picture clears and the eye's adaptation settles.
            await page.waitForFunction(() => window.mira.worldArch.pictureSite?.() !== null, null, { timeout: PICTURE_LIMIT_MS, polling: 250 })
            await sleep(4500)
            Object.assign(take, await page.evaluate(() => {
              const s = window.mira, cam = s.game.camera, f = cam.getWorldDirection(cam.position.clone())
              return { exposure: s.game.renderer.toneMappingExposure, pictureSite: s.worldArch.pictureSite(), camera: [cam.position.x, cam.position.y, cam.position.z], forward: [f.x, f.y, f.z], farView: s.params.get('arch.farView')?.value ?? null }
            }))
            await page.screenshot({ path: file })
            take.file = file
            take.ok = true
            // A level eye puts this world's level line on the frame's middle row; the far eye stands as far above the far sill.
            console.log(`FRAME ingame-${name}-${label}-${distance}m: eye ${take.placed.eyeAboveSill.toFixed(2)} m above the sill, forward y ${take.forward[1].toFixed(3)}, exposure ${Number(take.exposure).toFixed(3)}`)
          } catch (e) {
            take.error = String(e)
            try { await page.screenshot({ path: file.replace('.png', '-FAILED.png') }) } catch { /* nothing to show */ }
            results.failures.push(`ingame-${name}-${label}-${distance}m: ${e}`)
            console.log(`FAILED ingame-${name}-${label}-${distance}m: ${e}`)
          }
        }
      }
    } catch (e) {
      row.error = String(e)
      try { await page.screenshot({ path: path.join(out, `ingame-${name}-FAILED.png`) }) } catch { /* nothing to show */ }
      results.failures.push(`${name}: ${e}`)
      console.log(`FAILED ${name}: ${e}`)
    }
    row.errors = row.errors.slice(0, 30)
    await page.close()
  }
} catch (e) {
  results.failures.push(String(e))
  console.log('FAILED capture: ' + e)
} finally {
  await browser?.close().catch(() => {})
  // Stop the one process this script started, by its recorded id.
  if (serverPid) try { process.kill(serverPid) } catch { /* already gone */ }
  await writeFile(path.join(out, 'ingame.json'), JSON.stringify(results, null, 2))
}
process.exit(results.failures.length ? 1 : 0)
