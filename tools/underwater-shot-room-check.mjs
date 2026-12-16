/**
 * Issue 733: slow shots under water in a real room, on the real Workers runtime. Two headless
 * clients in one fresh room on Archipelago seed 8526, both Hovercraft in their sub form 25 m down,
 * B 14 m ahead of A. A sends a tag shot and then a Thunder shot at B. Checks:
 *  1. both clients fly each shot as a slow puff under water, at the underwater speed;
 *  2. at the same room time both put the shot in the same place (within what one physics step and
 *     the clock difference between them allow);
 *  3. B's client judges the tag, the room accepts it at the slow time, and both clients get the
 *     room's word (its "hit");
 *  4. nothing is shoved: B's vehicle velocity barely changes, and no Thunder burst is reported.
 *
 *   node tools/underwater-shot-room-check.mjs http://127.0.0.1:8795/ [/tmp/out]
 *
 * Prints PASS / FAIL lines and "UNDERWATER SHOT ROOM OK" when every check passes; exits 1 otherwise.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'

const [base = 'http://127.0.0.1:8795/', out = '/tmp/mira-733/room'] = process.argv.slice(2)
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('underwater-shot-room-check: deadline reached'); process.exit(2) }, 15 * 60 * 1000).unref()

const room = `uw733-${randomBytes(3).toString('hex')}`
const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`) }
const V0 = { x: 717.4, y: -25.7, z: 788.7 }
const AHEAD = 14

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  const open = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } })
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(`${base}?room=${room}&name=${name}&autoplay=1&vehicle=hovercraft&world=archipelago.8526&gfx=2&daydream=0`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet?.id, null, { timeout: 300000 })
    await page.evaluate(() => {
      window.mira.params.set('bots.count', 0); window.mira.params.set('daydream.seconds', 0)
      // Every shot in flight on this client, sampled against the room clock.
      window.shotLog = []
      window.hitsSeen = []
      window.burstsSeen = 0
      const net = window.miraNet, lasers = net.lasers
      const confirm = lasers.confirmHit.bind(lasers)
      lasers.confirmHit = (shooter, shot, at) => { window.hitsSeen.push({ shooter, shot, t: net.clock.now() }); return confirm(shooter, shot, at) }
      const detonated = lasers.detonated.bind(lasers)
      lasers.detonated = (...a) => { window.burstsSeen++; return detonated(...a) }
      setInterval(() => {
        const t = net.clock.now()
        for (const p of lasers.shots) window.shotLog.push({ t, shooter: p.shooter, id: p.id, red: !!p.red, under: !!p.under, pos: [p.pos.x, p.pos.y, p.pos.z], speed: p.vel.length() })
      }, 50)
    })
    return { page, errors }
  }
  const A = await open('Ana')
  const B = await open('Ben')
  const idA = await A.page.evaluate(() => window.miraNet.id)
  const idB = await B.page.evaluate(() => window.miraNet.id)
  await B.page.waitForFunction(id => window.miraNet.remotes.has(id), idA, { timeout: 120000 })
  await A.page.waitForFunction(id => window.miraNet.remotes.has(id), idB, { timeout: 120000 })
  const place = (page, z) => page.evaluate(({ V0, z }) => { const s = window.mira, V = s.game.camera.position.constructor; s.player.teleport(new V(V0.x, V0.y, z), 0) }, { V0, z })
  const settle = async () => { await place(A.page, V0.z); await place(B.page, V0.z - AHEAD); await A.page.waitForTimeout(3000); await place(A.page, V0.z); await place(B.page, V0.z - AHEAD); await A.page.waitForTimeout(3000) }
  await settle()
  const where = page => page.evaluate(() => { const p = window.mira.player.body.translation(); return [p.x, p.y, p.z] })
  const [pA, pB] = await Promise.all([where(A.page), where(B.page)])
  check('both placed under water', pA[1] < -20 && pB[1] < -20 && Math.abs(pA[2] - V0.z) < 2 && Math.abs(pB[2] - (V0.z - AHEAD)) < 2, `A at ${pA.map(n => n.toFixed(1))}, B at ${pB.map(n => n.toFixed(1))}`)

  for (const red of [false, true]) {
    const label = red ? 'Thunder' : 'tag'
    if (red) await settle()
    const before = await B.page.evaluate(() => { const v = window.mira.player.body.linvel(); return { v: [v.x, v.y, v.z], judged: window.miraNet.stats.hitsJudged } })
    const startHits = await Promise.all([A.page.evaluate(() => window.hitsSeen.length), B.page.evaluate(() => window.hitsSeen.length)])
    const startBursts = await Promise.all([A.page.evaluate(() => window.burstsSeen), B.page.evaluate(() => window.burstsSeen)])
    // Aim from A's muzzle straight at B's centre.
    const fired = await A.page.evaluate(({ to, red }) => {
      const net = window.miraNet, b = window.mira.player.body.translation()
      net.fire([to[0] - b.x, to[1] - b.y, to[2] - b.z], undefined, red ? 'red' : undefined)
      const p = net.lasers.shots[net.lasers.shots.length - 1]
      return { id: p.id, t: net.clock.now() }
    }, { to: pB, red })
    // Watch B's velocity through the flight and the hit.
    let maxDv = 0
    for (let i = 0; i < 40; i++) {
      await B.page.waitForTimeout(100)
      const v = await B.page.evaluate(() => { const v = window.mira.player.body.linvel(); return [v.x, v.y, v.z] })
      maxDv = Math.max(maxDv, Math.hypot(v[0] - before.v[0], v[1] - before.v[1], v[2] - before.v[2]))
    }
    const logs = await Promise.all([A.page, B.page].map(p => p.evaluate(({ shooter, id }) => window.shotLog.filter(s => s.shooter === shooter && s.id === id), { shooter: idA, id: fired.id })))
    const under = logs.map(l => l.filter(s => s.under))
    const speeds = under.map(l => l.map(s => s.speed))
    const expected = await A.page.evaluate(red => window.mira.params.get(red ? 'bigRed.waterSpeed' : 'laser.waterSpeed').value, red)
    check(`${label}: a slow puff on both clients`, under[0].length > 3 && under[1].length > 3 && speeds.flat().every(s => Math.abs(s - expected) < 0.01),
      `samples under water A ${under[0].length}, B ${under[1].length}; speeds ${[...new Set(speeds.flat().map(s => s.toFixed(2)))].join(', ')} m/s against ${expected}`)
    // Same room time, same place: B's sample against A's flight at that time (linear between A's samples).
    let worst = 0, compared = 0
    for (const s of under[1]) {
      const a = under[0]
      for (let k = 1; k < a.length; k++) if (a[k - 1].t <= s.t && a[k].t >= s.t && a[k].t > a[k - 1].t) {
        const f = (s.t - a[k - 1].t) / (a[k].t - a[k - 1].t)
        const x = a[k - 1].pos.map((v, j) => v + (a[k].pos[j] - v) * f)
        worst = Math.max(worst, Math.hypot(x[0] - s.pos[0], x[1] - s.pos[1], x[2] - s.pos[2]))
        compared++
        break
      }
    }
    // One physics step at the slow speed, plus 50 ms of clock difference.
    const allowed = expected * (1 / 60) + expected * 0.05
    check(`${label}: in step on both clients`, compared > 3 && worst <= allowed, `${compared} matched samples, largest gap ${worst.toFixed(3)} m (allowed ${allowed.toFixed(3)} m)`)
    const after = await B.page.evaluate(() => window.miraNet.stats.hitsJudged)
    const hits = await Promise.all([A.page.evaluate(() => window.hitsSeen), B.page.evaluate(() => window.hitsSeen)])
    const roomHit = hits.map((h, i) => h.slice(startHits[i]).find(x => x.shooter === idA && x.shot === fired.id))
    check(`${label}: tag registers`, after > before.judged && roomHit[0] && roomHit[1],
      `B judged ${after - before.judged}; room's word on A ${roomHit[0] ? `after ${((roomHit[0].t - fired.t) / 1000).toFixed(2)} s` : 'none'}, on B ${roomHit[1] ? 'yes' : 'none'}`)
    const bursts = await Promise.all([A.page.evaluate(() => window.burstsSeen), B.page.evaluate(() => window.burstsSeen)])
    check(`${label}: no shove`, maxDv < 0.6 && bursts[0] === startBursts[0] && bursts[1] === startBursts[1], `B's largest velocity change ${maxDv.toFixed(2)} m/s; bursts reported ${bursts[0] - startBursts[0]} / ${bursts[1] - startBursts[1]}`)
    await writeFile(`${out}/${label}-trace.json`, JSON.stringify({ fired, logs, hits }, null, 1))
  }
  check('no page errors', A.errors.length === 0 && B.errors.length === 0, `A ${A.errors.join(' | ')} B ${B.errors.join(' | ')}`)
} finally { await browser.close() }
const ok = results.length > 0 && results.every(r => r.ok)
console.log(ok ? 'UNDERWATER SHOT ROOM OK' : 'UNDERWATER SHOT ROOM FAILED')
process.exit(ok ? 0 : 1)
