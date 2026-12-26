/**
 * Real headless Chromium/WebGPU E2E check for #1332:
 *   1. Completely offline / broken backend (desktop 1280x800 HTTP 503 + phone 390x844 internetdisconnected,
 *      with /ws blocked): clicking Alpine -> "New World for Me" launches that exact Alpine world solo
 *      with bots (> 0), drives > 5 m, and produces 0 uncaught page errors.
 *   2. Direct offline link (?planet=alpine&autoplay=1): enters cleanly, spawns bots, drives > 5 m.
 *   3. Healthy online backend control: GET /public-rooms (200), POST /public-worlds (200/201), and
 *      joins the real shared room via /ws.
 *
 * MODE=before checks the pre-fix baseline (de9bce0af) where offline "New World for Me" traps the player
 * behind "The new public world could not open. Try again." and captures matched before screenshots.
 */
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright-core'

const base = process.env.NEXUS_URL ?? process.env.MIRA_URL ?? 'http://127.0.0.1:5187/'
const mode = process.env.MODE === 'before' ? 'before' : 'after'
const outDir = process.env.NEXUS_OUT ?? 'tests/ui/artifacts/offline-solo-1332'
await mkdir(outDir, { recursive: true })

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

const readyLobby = page => page.waitForFunction(() => {
  const { shell } = window.mira ?? {}
  return Boolean(shell) &&
    document.querySelector('.lobby-panels')?.dataset.busy === 'false' &&
    document.documentElement.dataset.boot === 'done'
}, null, { timeout: 120_000 })

async function installOfflineBackendBlock(page, failureKind) {
  const failRoute = route => failureKind === 'abort'
    ? route.abort('internetdisconnected')
    : route.fulfill({ status: 503, contentType: 'text/plain', body: 'Service Unavailable' })
  // Match strictly API pathnames — never Vite dev module paths like /src/ui/galaxy/presence.ts!
  await page.route(url => url.pathname === '/public-rooms' || url.pathname === '/public-worlds' || url.pathname === '/presence', failRoute)
  await page.addInitScript(() => {
    const NativeWS = window.WebSocket
    class OfflineBlockedWebSocket extends EventTarget {
      static CONNECTING = 0
      static OPEN = 1
      static CLOSING = 2
      static CLOSED = 3
      CONNECTING = 0
      OPEN = 1
      CLOSING = 2
      CLOSED = 3
      readyState = 0
      binaryType = 'blob'
      bufferedAmount = 0
      extensions = ''
      protocol = ''
      onopen = null
      onmessage = null
      onerror = null
      onclose = null
      constructor(url, protocols) {
        const parsed = new URL(String(url), location.href)
        if (parsed.pathname !== '/ws') {
          return protocols === undefined ? new NativeWS(url) : new NativeWS(url, protocols)
        }
        super()
        this.url = String(url)
        queueMicrotask(() => {
          if (this.readyState === 3) return
          this.readyState = 3
          const err = new Event('error')
          this.onerror?.(err)
          this.dispatchEvent(err)
          const ev = new CloseEvent('close', { code: 1006, reason: 'offline', wasClean: false })
          this.onclose?.(ev)
          this.dispatchEvent(ev)
        })
      }
      send() {}
      close() { this.readyState = 3 }
    }
    window.WebSocket = OfflineBlockedWebSocket
    window.__NativeWebSocket = NativeWS
  })
}

async function openAlpineBanner(page) {
  await page.waitForFunction(() => {
    const { shell } = window.mira ?? {}
    return Boolean(shell?.galaxy?.live) && !shell.deferEntry &&
      Boolean(document.querySelector('.galaxy-label[data-world="alpine"], .galaxy-world-key[data-world="alpine"]'))
  }, null, { timeout: 120_000 })
  await page.evaluate(() => {
    const target = document.querySelector('.galaxy-label[data-world="alpine"]:not(:disabled)') ??
      document.querySelector('.galaxy-world-key[data-world="alpine"]')
    if (!target) throw new Error('Alpine galaxy control not found')
    target.click()
  })
  const banner = page.locator('.biome-banner:not([hidden])')
  await banner.waitFor({ state: 'visible', timeout: 30_000 })
  await page.waitForFunction(() => {
    const el = document.querySelector('.biome-banner:not([hidden])')
    return Boolean(el && !el.classList.contains('is-reveal-held'))
  }, null, { timeout: 15_000 })
  await page.waitForTimeout(900)
  return banner
}

async function driveAndMeasure(page) {
  const start = await page.evaluate(() => {
    const { player, bots, game } = window.mira
    const p = player.body.translation()
    return { x: p.x, y: p.y, z: p.z, bots: bots.vehicles.length, tick: game.tick }
  })
  await page.evaluate(() => {
    const { game } = window.mira
    game.input.external.y = 1
    game.input.external.x = 0
    game.input.external.brakes = false
  })
  await page.waitForTimeout(2600)
  const end = await page.evaluate(() => {
    const { player, bots, game, planets, params } = window.mira
    game.input.external.y = 0
    const p = player.body.translation()
    return {
      x: p.x, y: p.y, z: p.z,
      bots: bots.vehicles.length,
      botsRemote: bots.remote,
      tick: game.tick,
      planet: planets.currentPlanet().id,
      seed: params.get('world.seed')?.value,
      nameSeed: params.get('world.nameSeed')?.value,
      offlineSolo: window.miraNet?.offlineSolo ?? null,
      connected: window.miraNet?.connected ?? null,
      room: window.miraNet?.room ?? null,
    }
  })
  const distanceM = Math.hypot(end.x - start.x, end.z - start.z)
  return { start, end, distanceM }
}

const report = { mode, cases: {} }

async function runOfflineCase(label, viewport, isMobile, failureKind) {
  const context = await browser.newContext({
    viewport,
    isMobile,
    hasTouch: isMobile,
    reducedMotion: 'reduce',
  })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(err.message))
  try {
    await installOfflineBackendBlock(page, failureKind)
    const url = new URL(base)
    url.search = '?intro=0&tap=0'
    await page.goto(url.href, { waitUntil: 'commit' })
    await readyLobby(page)
    await openAlpineBanner(page)

    // Wait for GET /public-rooms failure status to settle.
    await page.waitForFunction(() => {
      const status = document.querySelector('.biome-banner-status')?.textContent?.trim() ?? ''
      return status.length > 0 && !status.includes('Finding')
    }, null, { timeout: 20_000 })

    const lobbyState = await page.evaluate(() => {
      const status = document.querySelector('.biome-banner-status')?.textContent?.trim() ?? ''
      const newWorldBtn = document.querySelector('.biome-banner-new')
      const proposal = window.mira.shell.selectedBiome?.proposal ?? null
      return {
        status,
        newWorldDisabled: Boolean(newWorldBtn?.disabled),
        proposal,
      }
    })
    await page.screenshot({ path: path.join(outDir, `${mode}-offline-lobby-${label}.png`) })

    const clickStartedAt = Date.now()
    await page.locator('.biome-banner-new').click()

    if (mode === 'before') {
      await page.waitForFunction(() => {
        const text = document.body.innerText
        return text.includes('The new public world could not open. Try again.')
      }, null, { timeout: 15_000 })
      const trapped = await page.evaluate(() => ({
        playing: Boolean(window.mira.shell.playing),
        bannerOpen: Boolean(window.mira.shell.biomeBanner?.open),
        toastVisible: document.body.innerText.includes('The new public world could not open. Try again.'),
      }))
      await page.screenshot({ path: path.join(outDir, `${mode}-offline-result-${label}.png`) })
      assert.equal(trapped.playing, false, 'before baseline stays trapped in lobby')
      assert.equal(trapped.toastVisible, true, 'before baseline shows dead-end refusal toast')
      report.cases[`offline_${label}`] = { lobbyState, trapped, pageErrors }
      return
    }

    assert.equal(lobbyState.status, 'Offline · solo play available')
    assert.equal(lobbyState.newWorldDisabled, false)

    // After fix: enters Alpine solo with bots immediately (no 8s timeout stall).
    await page.waitForFunction(() => {
      const { shell, planets } = window.mira ?? {}
      return Boolean(shell?.playing) && !shell.transitioning && planets.currentPlanet().id === 'alpine'
    }, null, { timeout: 45_000 })
    const entryMs = Date.now() - clickStartedAt

    await page.waitForFunction(() => (window.mira?.bots?.vehicles?.length ?? 0) > 0, null, { timeout: 25_000 })
    const drive = await driveAndMeasure(page)
    await page.screenshot({ path: path.join(outDir, `${mode}-offline-gameplay-${label}.png`) })

    assert.equal(drive.end.planet, 'alpine')
    assert.equal(drive.end.seed, lobbyState.proposal.seed, 'exact proposed terrain seed preserved')
    assert.equal(drive.end.nameSeed, lobbyState.proposal.nameSeed, 'exact proposed nameSeed preserved')
    assert.ok(drive.end.bots > 0, `expected bots > 0, got ${drive.end.bots}`)
    assert.equal(drive.end.botsRemote, false, 'bots must be locally simulated offline')
    assert.equal(drive.end.offlineSolo, true, 'net client reports offlineSolo = true')
    assert.ok(drive.distanceM > 5, `expected vehicle to drive > 5 m, got ${drive.distanceM.toFixed(2)} m`)
    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`)

    report.cases[`offline_${label}`] = {
      failureKind,
      lobbyStatus: lobbyState.status,
      entryMs,
      proposedSeed: lobbyState.proposal.seed,
      actualSeed: drive.end.seed,
      bots: drive.end.bots,
      distanceM: Number(drive.distanceM.toFixed(2)),
      room: drive.end.room,
      offlineSolo: drive.end.offlineSolo,
      pageErrors,
    }
  } finally {
    await context.close()
  }
}

async function runDirectOfflineCase() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', err => pageErrors.push(err.message))
  try {
    await installOfflineBackendBlock(page, 'abort')
    const url = new URL(base)
    url.search = '?planet=alpine&autoplay=1&intro=0&tap=0'
    await page.goto(url.href, { waitUntil: 'commit' })
    await page.waitForFunction(() => {
      const { shell, planets } = window.mira ?? {}
      return Boolean(shell?.playing) && !shell.transitioning && planets.currentPlanet().id === 'alpine'
    }, null, { timeout: 120_000 })
    await page.waitForFunction(() => (window.mira?.bots?.vehicles?.length ?? 0) > 0, null, { timeout: 25_000 })
    const drive = await driveAndMeasure(page)
    assert.equal(drive.end.planet, 'alpine')
    assert.ok(drive.end.bots > 0, `expected direct offline link bots > 0, got ${drive.end.bots}`)
    assert.equal(drive.end.botsRemote, false)
    assert.ok(drive.distanceM > 5, `expected direct offline drive > 5 m, got ${drive.distanceM.toFixed(2)} m`)
    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`)
    report.cases.direct_offline_alpine = {
      bots: drive.end.bots,
      distanceM: Number(drive.distanceM.toFixed(2)),
      offlineSolo: drive.end.offlineSolo,
      pageErrors,
    }
  } finally {
    await context.close()
  }
}

async function runHealthyOnlineControl() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })
  const page = await context.newPage()
  const pageErrors = []
  const requests = { publicRooms: [], publicWorlds: [] }
  page.on('pageerror', err => pageErrors.push(err.message))
  page.on('response', res => {
    const u = res.url()
    if (u.includes('/public-rooms')) requests.publicRooms.push({ method: res.request().method(), status: res.status() })
    if (u.includes('/public-worlds')) requests.publicWorlds.push({ method: res.request().method(), status: res.status() })
  })
  try {
    const url = new URL(base)
    url.search = '?intro=0&tap=0'
    await page.goto(url.href, { waitUntil: 'commit' })
    await readyLobby(page)
    await openAlpineBanner(page)
    await page.waitForFunction(() => {
      const status = document.querySelector('.biome-banner-status')?.textContent?.trim() ?? ''
      return status === ''
    }, null, { timeout: 20_000 })

    const proposed = await page.evaluate(() => window.mira.shell.selectedBiome?.proposal ?? null)
    await page.locator('.biome-banner-new').click()

    await page.waitForFunction(() => {
      const { shell, planets } = window.mira ?? {}
      return Boolean(shell?.playing) && !shell.transitioning &&
        planets.currentPlanet().id === 'alpine' && window.miraNet?.connected === true
    }, null, { timeout: 60_000 })

    const state = await page.evaluate(() => ({
      planet: window.mira.planets.currentPlanet().id,
      seed: window.mira.params.get('world.seed')?.value,
      nameSeed: window.mira.params.get('world.nameSeed')?.value,
      connected: window.miraNet?.connected ?? false,
      offlineSolo: window.miraNet?.offlineSolo ?? null,
      room: window.miraNet?.room ?? null,
      actualRoomName: window.miraNet?.actualRoomName ?? null,
    }))
    assert.ok(requests.publicRooms.some(r => r.method === 'GET' && r.status === 200), `expected GET /public-rooms 200, saw ${JSON.stringify(requests.publicRooms)}`)
    assert.ok(requests.publicWorlds.some(r => r.method === 'POST' && (r.status === 200 || r.status === 201)), `expected POST /public-worlds 200/201, saw ${JSON.stringify(requests.publicWorlds)}`)
    assert.equal(state.connected, true, 'online control must connect over /ws')
    assert.equal(state.offlineSolo, false, 'online control must not be in offlineSolo')
    assert.match(state.room ?? '', /^public-alpine#\d+~/, 'online control must join real created public room')
    assert.equal(state.seed, proposed.seed)
    assert.equal(state.nameSeed, proposed.nameSeed)
    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`)
    report.cases.online_control = { requests, state, pageErrors }
  } finally {
    await context.close()
  }
}

try {
  await runOfflineCase('desktop', { width: 1280, height: 800 }, false, '503')
  await runOfflineCase('phone', { width: 390, height: 844 }, true, 'abort')
  if (mode === 'after') {
    await runDirectOfflineCase()
    await runHealthyOnlineControl()
  }
  await writeFile(path.join(outDir, `${mode}-report.json`), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser.close()
}
