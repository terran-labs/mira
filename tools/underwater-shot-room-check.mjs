/**
 * Issue 733: slow shots under water in a real room, on the real Workers runtime. Two headless
 * clients in one fresh room on Archipelago seed 8526, both Hovercraft in their sub form 25 m down,
 * B 14 m ahead of A. A sends a tag shot and then a Thunder shot at B. Checks:
 *  1. both clients fly each shot as a slow puff under water, at the underwater speed;
 *  2. at the same age both put the shot in the same place (each client flies it from the room's
 *     fire time, so this is the same flight), and each client's age for it follows the room clock;
 *  3. B's client judges the tag, the room accepts it at the slow time, and both clients get the
 *     room's word (its "hit");
 *  4. nothing is shoved: B's velocity changes no more across the hit than it drifts on its own
 *     over the same span with no shot, and no Thunder burst is reported.
 *
 * Positions are compared by the shot's age, not the wall clock: a sample taken between frames sees
 * the shot where its last physics step left it, so on a loaded machine wall-clock samples measure
 * frame lag (10 m/s for 130 ms is 1.3 m), not disagreement. Room clock times are in seconds.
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
      window.velLog = []
      window.burstsSeen = 0
      const net = window.miraNet, lasers = net.lasers
      const confirm = lasers.confirmHit.bind(lasers)
      lasers.confirmHit = (shooter, shot, at) => { window.hitsSeen.push({ shooter, shot, t: net.clock.now() }); return confirm(shooter, shot, at) }
      const detonated = lasers.detonated.bind(lasers)
      lasers.detonated = (...a) => { window.burstsSeen++; return detonated(...a) }
      setInterval(() => {
        const t = net.clock.now()
        for (const p of lasers.shots) window.shotLog.push({ t, age: p.age, shooter: p.shooter, id: p.id, red: !!p.red, under: !!p.under, pos: [p.pos.x, p.pos.y, p.pos.z], speed: p.vel.length() })
        const v = window.mira.player.body.linvel()
        window.velLog.push({ t, v: [v.x, v.y, v.z] })
        if (window.velLog.length > 4000) window.velLog.shift()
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
    await B.page.waitForTimeout(4000)
    const logs = await Promise.all([A.page, B.page].map(p => p.evaluate(({ shooter, id }) => window.shotLog.filter(s => s.shooter === shooter && s.id === id), { shooter: idA, id: fired.id })))
    const under = logs.map(l => l.filter(s => s.under))
    const speeds = under.map(l => l.map(s => s.speed))
    const expected = await A.page.evaluate(red => window.mira.params.get(red ? 'bigRed.waterSpeed' : 'laser.waterSpeed').value, red)
    check(`${label}: a slow puff on both clients`, under[0].length > 3 && under[1].length > 3 && speeds.flat().every(s => Math.abs(s - expected) < 0.01),
      `samples under water A ${under[0].length}, B ${under[1].length}; speeds ${[...new Set(speeds.flat().map(s => s.toFixed(2)))].join(', ')} m/s against ${expected}`)
    // Same age, same place: B's sample against A's flight at that age (linear between A's samples).
    let worst = 0, compared = 0
    for (const s of under[1]) {
      const a = under[0]
      for (let k = 1; k < a.length; k++) if (a[k - 1].age <= s.age && a[k].age >= s.age && a[k].age > a[k - 1].age) {
        const f = (s.age - a[k - 1].age) / (a[k].age - a[k - 1].age)
        const x = a[k - 1].pos.map((v, j) => v + (a[k].pos[j] - v) * f)
        worst = Math.max(worst, Math.hypot(x[0] - s.pos[0], x[1] - s.pos[1], x[2] - s.pos[2]))
        compared++
        break
      }
    }
    // Each client's age for the shot against the room clock since it was fired: how far its
    // drawn shot runs behind room time (frame lag, and the catch-up of a late learner).
    const lag = logs.map(l => l.map(s => (s.t - fired.t) - s.age))
    const lagText = lag.map((l, i) => `${'AB'[i]} ${Math.min(...l).toFixed(3)} to ${Math.max(...l).toFixed(3)} s`).join(', ')
    const allowed = 0.05
    const lagOk = lag.every(l => l.length > 0 && Math.max(...l.map(Math.abs)) < 0.5)
    check(`${label}: in step on both clients`, compared > 3 && worst <= allowed && lagOk, `${compared} samples matched by age, largest gap ${worst.toFixed(3)} m (allowed ${allowed} m); age behind the room clock ${lagText}`)
    const after = await B.page.evaluate(() => window.miraNet.stats.hitsJudged)
    const hits = await Promise.all([A.page.evaluate(() => window.hitsSeen), B.page.evaluate(() => window.hitsSeen)])
    const roomHit = hits.map((h, i) => h.slice(startHits[i]).find(x => x.shooter === idA && x.shot === fired.id))
    check(`${label}: tag registers`, after > before.judged && roomHit[0] && roomHit[1],
      `B judged ${after - before.judged}; room's word on A ${roomHit[0] ? `${(roomHit[0].t - fired.t).toFixed(2)} s after firing` : 'none'}, on B ${roomHit[1] ? 'yes' : 'none'}`)
    // B's velocity change over the 0.4 s from just before the hit, against the largest change over
    // any 0.4 s of B drifting with no shot (the 2.6 s before firing, after the last placement settled). A shove (Thunder's is 18 m/s)
    // would stand far above that.
    const vel = await B.page.evaluate(() => window.velLog)
    const span = (from, to) => { const a = vel.filter(x => x.t >= from && x.t <= to); if (a.length < 2) return 0; let m = 0; for (const x of a) for (const y of a) m = Math.max(m, Math.hypot(x.v[0] - y.v[0], x.v[1] - y.v[1], x.v[2] - y.v[2])); return m }
    const hitT = roomHit[1]?.t ?? fired.t + 2
    const atHit = span(hitT - 0.2, hitT + 0.2)
    let drift = 0
    for (let t0 = fired.t - 2.6; t0 < fired.t - 0.4; t0 += 0.1) drift = Math.max(drift, span(t0, t0 + 0.4))
    const bursts = await Promise.all([A.page.evaluate(() => window.burstsSeen), B.page.evaluate(() => window.burstsSeen)])
    check(`${label}: no shove`, atHit <= drift + 0.2 && bursts[0] === startBursts[0] && bursts[1] === startBursts[1], `B's velocity change across the hit ${atHit.toFixed(2)} m/s, its own drift with no shot up to ${drift.toFixed(2)} m/s; bursts reported ${bursts[0] - startBursts[0]} / ${bursts[1] - startBursts[1]}`)
    await writeFile(`${out}/${label}-trace.json`, JSON.stringify({ fired, logs, hits }, null, 1))
  }
  check('no page errors', A.errors.length === 0 && B.errors.length === 0, `A ${A.errors.join(' | ')} B ${B.errors.join(' | ')}`)
} finally { await browser.close() }
const ok = results.length > 0 && results.every(r => r.ok)
console.log(ok ? 'UNDERWATER SHOT ROOM OK' : 'UNDERWATER SHOT ROOM FAILED')
process.exit(ok ? 0 : 1)
