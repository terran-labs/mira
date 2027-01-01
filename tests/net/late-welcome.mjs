// Run against a local Workers build with node tests/net/late-welcome.mjs <origin>.
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { browserEnv } from '../../tools/lib/safe-env.mjs'

const url = new URL(process.argv[2])
assert(['localhost', '127.0.0.1'].includes(url.hostname))
const browser = await chromium.launch({
  channel: 'chrome', env: browserEnv(),
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
})
const errors = []
const room = 'late-' + Date.now()
async function enter(name, seed, delay) {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } })
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(hold => {
    localStorage.setItem('mira.quality.v2', JSON.stringify({ level: 1, auto: false, pinned: true, overrides: {} }))
    if (!hold) return
    // Keep the wire order, including the other driver's first position after welcome.
    const queued = []
    window.WebSocket = class extends WebSocket {
      constructor(...args) {
        super(...args)
        this.addEventListener('message', event => {
          if (!hold) return
          if (typeof event.data === 'string' && JSON.parse(event.data).type === 'welcome') window.welcomeAt = performance.now()
          queued.push([this, event.data])
          event.stopImmediatePropagation()
        })
      }
    }
    window.deliver = () => {
      hold = false
      for (const [socket, data] of queued) socket.dispatchEvent(new MessageEvent('message', { data }))
    }
  }, delay)
  url.search = new URLSearchParams({ room, name, seed, autoplay: '1', vehicle: 'buggy' })
  await page.goto(url.href)
  await page.waitForFunction(() => window.mira?.shell)
  await page.evaluate(() => { window.mira.shell.play(); document.activeElement?.blur() })
  await page.waitForFunction(() => {
    const { shell, materialize, player } = window.mira
    return shell.playing && !shell.transitioning && !materialize.isMaterializing(player) && player.wheelsGrounded > 0
  }, null, { timeout: 60000 })
  return page
}
try {
  const host = await enter('Host', '4242', false)
  const hostId = await host.evaluate(() => {
    const n = window.miraNet
    return n.connected && !n.arrivalPlacementPending && n.id
  })
  assert(hostId)
  for (const seed of ['4242', '777']) {
    const guest = await enter('Driver', seed, true)
    await guest.waitForFunction(() => window.welcomeAt && !window.miraNet.connected)
    const start = await guest.evaluate(() => {
      const v = window.mira.player
      window.teleports = 0
      const teleport = v.teleport.bind(v)
      v.teleport = (...args) => { window.teleports++; return teleport(...args) }
      return { ...v.body.translation() }
    })
    await guest.keyboard.down('KeyW')
    await guest.waitForFunction(start => {
      const p = window.mira.player.body.translation()
      return Math.hypot(p.x - start.x, p.z - start.z) > 12
    }, start)
    const result = await guest.evaluate(async () => {
      const pose = () => {
        const { player, params } = window.mira
        const { p, q, v, w } = player.getState()
        return { p, q, v, w, seed: params.get('world.seed').value, pending: window.miraNet.arrivalPlacementPending }
      }
      const before = pose(), delayMs = performance.now() - window.welcomeAt
      window.deliver()
      // Let the terrain rebuild microtask run before physics can move the car again.
      await Promise.resolve()
      return { before, delayMs, after: pose(), id: window.miraNet.id }
    })
    await guest.keyboard.up('KeyW')
    console.log(JSON.stringify({ start, ...result }))
    const { before, after } = result
    assert.equal(before.seed, Number(seed))
    assert.equal(after.seed, 4242)
    assert.equal(before.pending, false)
    assert.equal(after.pending, false)
    assert.equal(after.p[0], before.p[0])
    assert.equal(after.p[2], before.p[2])
    assert(after.p[1] >= before.p[1])
    assert.deepEqual(after.v, before.v)
    assert.deepEqual(after.w, before.w)
    assert(after.q.every((n, i) => Math.abs(n - before.q[i]) < 1e-6))
    await guest.waitForFunction(id => window.miraNet.connected && window.miraNet.remotes.has(id), hostId)
    await host.waitForFunction(({ id, p }) => {
      const seen = window.miraNet.remotes.get(id)?.buffer.newest?.p
      return seen && Math.hypot(seen[0] - p[0], seen[2] - p[2]) < 12
    }, { id: result.id, p: after.p })
    // Check again after the pad stack would have finished and both peers have exchanged states.
    await guest.waitForFunction(() => window.miraNet.stats.statesSent >= 10)
    assert.equal(await guest.evaluate(() => window.teleports), 0)
    console.log('Drive preserved and replicated for seed', seed)
    await guest.close()
  }
  assert.deepEqual(errors, [])
} finally {
  await browser.close()
}
