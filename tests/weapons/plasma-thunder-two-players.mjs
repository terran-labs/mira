// Two players in one room (#294): A charges Plasma Thunder aiming up and to the right; B, who
// only has what the room relays, must draw A's charge along A's aim, follow it when A turns,
// and stop when A lets go. Needs the dev server with its room server. Writes B's view of A's
// charge to <out>. Prints one PASS or FAIL line per check; exits 1 on any FAIL.
//
//   MIRA_URL=http://127.0.0.1:<port>/ tools/heavy.sh node tests/weapons/plasma-thunder-two-players.mjs [out dir]
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

assert.ok(process.env.MIRA_URL, 'MIRA_URL is required')
const base = process.env.MIRA_URL.replace(/\/+$/, '') + '/'
const out = process.argv[2] ?? '/tmp/pico/plasma-thunder-294'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const lines = []
let failed = false
const check = (ok, text) => { lines.push(`${ok ? 'PASS' : 'FAIL'} ${text}`); if (!ok) failed = true }
try {
  const room = `plasma-two-${Date.now()}`
  const errors = []
  const open = async (who, webgl) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push(`${who} page: ${e.message}`))
    const url = new URL(base)
    url.searchParams.set('world', 'alpine.7~sun.dayLength=0,sun.timeOfDay=22')
    url.searchParams.set('autoplay', '1'); url.searchParams.set('room', room)
    if (webgl) url.searchParams.set('webgl', '1')
    await page.goto(url.href)
    await page.waitForFunction(() => window.mira?.shell?.playing && window.miraNet?.connected && window.miraNet.bigRed && window.mira.game.tick > 60, null, { timeout: 180000 })
    return page
  }
  // A on WebGPU, B on WebGL 2: the relay is the same for both, and B's frame shows the other backend.
  const a = await open('A', false)
  await a.evaluate(() => { const p = window.mira.params; p.set('bots.count', 0); p.set('daydream.seconds', 0); p.set('thunder.plasmaLook', true); p.set('bigRed.allowed', true) })
  const b = await open('B', true)
  await Promise.all([a, b].map(p => p.waitForFunction(() => [...window.miraNet.players.values()].filter(q => !q.bot).length === 2, null, { timeout: 30000 })))
  const idA = await a.evaluate(() => window.miraNet.id)
  await b.waitForFunction(id => window.miraNet.remotes.get(id)?.vehicle, idA, { timeout: 20000 })
  await b.evaluate(() => { window.mira.params.set('daydream.seconds', 0); window.mira.params.set('gfx.auto', false) })
  await b.waitForTimeout(2000)

  // A holds the trigger with Thunder in hand, aiming up and to the right of its nose.
  await a.evaluate(() => {
    const red = window.miraNet.bigRed
    window.miraNet.gear.select('red')
    window.__aim = [0.55, 0.42]
    red.takeAim = (_body, o) => { red.aim.set(window.__aim[0], window.__aim[1], -1).normalize().applyQuaternion(o.quaternion) }
    window.mira.game.input.external.fire = true
  })
  const seen = await b.waitForFunction(id => window.miraNet.remoteCharges.chargeOf(id) >= 0, idA, { timeout: 5000 }).then(() => true, () => false)
  check(seen, 'B draws a charge for A within 5 s of A pressing')
  const chargeSeconds = await a.evaluate(() => window.mira.params.get('bigRed.charge').value)
  await a.waitForTimeout(chargeSeconds * 1000 + 600)
  const angle = async () => {
    const mine = await a.evaluate(() => window.miraNet.bigRed.aim.toArray())
    const theirs = await b.evaluate(id => window.miraNet.remoteCharges.aimOf(id)?.toArray() ?? null, idA)
    if (!theirs) return Infinity
    return Math.acos(Math.max(-1, Math.min(1, mine[0] * theirs[0] + mine[1] * theirs[1] + mine[2] * theirs[2]))) * 180 / Math.PI
  }
  const first = await angle()
  check(first < 3, `B's funnel for A points within 3 degrees of A's aim (${first.toFixed(2)} degrees)`)
  const [full, drawn] = await b.evaluate(id => [window.miraNet.remoteCharges.chargeOf(id), window.miraNet.remoteCharges.field.look.active], idA)
  check(full === 1 && drawn === 1, `B shows A fully charged, one funnel drawn (charge ${full}, funnels ${drawn})`)

  // B looks at A from the side: the frame another player sees.
  await b.evaluate(id => {
    const s = window.mira, o = window.miraNet.remotes.get(id).vehicle.object
    for (const node of document.body.children) if (node.tagName !== 'CANVAS' && node.tagName !== 'SCRIPT') node.style.visibility = 'hidden'
    s.game.add({ update() {
      const at = v => o.position.clone().add(o.position.clone().set(...v).applyQuaternion(o.quaternion))
      s.game.camera.position.copy(at([9, 3.2, -1])); s.game.camera.up.set(0, 1, 0); s.game.camera.lookAt(at([0, 1.6, -3])); s.game.camera.updateMatrixWorld()
    } })
  }, idA)
  await b.waitForTimeout(800)
  const backendB = await b.evaluate(() => window.mira.game.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2')
  await writeFile(`${out}/two-players-B-sees-A-${backendB}-upright.png`, await b.screenshot())

  // A turns its aim: B follows.
  await a.evaluate(() => { window.__aim = [-0.6, 0.1] })
  // The observer smooths the received direction in simulation time. A busy GPU
  // can draw only a few frames during a wall-clock sleep.
  const turnTime = await b.evaluate(() => window.mira.game.time)
  await b.waitForFunction(t => window.mira.game.time >= t + 0.9, turnTime, { timeout: 15000 })
  const turned = await angle()
  check(turned < 3, `B follows A's aim after A turns (${turned.toFixed(2)} degrees off after 0.9 s of simulation)`)
  await writeFile(`${out}/two-players-B-sees-A-${backendB}-turned.png`, await b.screenshot())

  // A lets go: the bolt flies and B stops drawing the charge.
  await a.evaluate(() => { window.mira.game.input.external.fire = false })
  const ended = await b.waitForFunction(id => window.miraNet.remoteCharges.chargeOf(id) < 0 && window.miraNet.remoteCharges.field.look.active === 0, idA, { timeout: 3000 }).then(() => true, () => false)
  check(ended, 'B stops drawing A\'s charge within 3 s of A letting go')
  const sent = await a.evaluate(() => window.miraNet.bigRed.stats.sent)
  check(sent === 1, `A's bolt was sent (${sent})`)
  check(errors.length === 0, `no page errors on either client${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`)
} finally {
  await browser.close()
}
console.log(lines.join('\n'))
await writeFile(`${out}/two-players-report.txt`, lines.join('\n') + '\n')
console.log(failed ? 'PLASMA THUNDER TWO PLAYERS: FAILED' : 'PLASMA THUNDER TWO PLAYERS OK')
process.exit(failed ? 1 : 0)
