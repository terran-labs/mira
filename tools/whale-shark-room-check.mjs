/**
 * Issue 717: whale sharks in a real room, on the real Workers runtime. Two headless clients in
 * one fresh room on Archipelago seed 7:
 *  1. both plan the same families (a digest of every family's phase, members and legs);
 *  2. their shark clocks agree with the room clock to within a quarter second;
 *  3. at one room time both put every shark in exactly the same place;
 *  4. A grapples an adult: the cord ties to the shark (not the ground), the room relays it, and
 *     B holds A's cord tied to the same shark at the same hook point;
 *  5. while A is towed, A's vehicle on B is where A has it (within the replication lag), and
 *     both clients put the shark's end of the cord in the same place.
 *
 *   node tools/whale-shark-room-check.mjs http://127.0.0.1:8795/ [/tmp/out]
 *
 * Prints PASS / FAIL lines and "WHALE SHARK ROOM OK" when every check passes; exits 1 otherwise.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'

const [base = 'http://127.0.0.1:8795/', out = '/tmp/mira-717/room'] = process.argv.slice(2)
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('whale-shark-room-check: deadline reached'); process.exit(2) }, 15 * 60 * 1000).unref()

const room = `ws717-${randomBytes(3).toString('hex')}`
const results = []
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`) }

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  const open = async (name) => {
    const ctx = await browser.newContext({ viewport: { width: 960, height: 540 } })
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(`${base}?room=${room}&name=${name}&autoplay=1&vehicle=hovercraft&world=archipelago.7&gfx=2&daydream=0`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.whaleSharks && window.miraNet?.id, null, { timeout: 300000 })
    await page.evaluate(() => { window.mira.params.set('bots.count', 0); window.mira.params.set('daydream.seconds', 0) })
    return { page, errors }
  }
  const A = await open('Ana')
  const B = await open('Ben')
  const idA = await A.page.evaluate(() => window.miraNet.id)
  await B.page.waitForFunction(id => window.miraNet.remotes.has(id), idA, { timeout: 120000 })
  // Let both settle on the room's world and clock.
  await A.page.waitForTimeout(8000)

  // 1. The same plan.
  const digest = () => window.mira.whaleSharks.currentPlan().families.map(f => [
    +f.phase.toFixed(6), f.members.map(m => +m.length.toFixed(4)), f.legs.map(l => [l.mood, +l.start.toFixed(3), +l.x.toFixed(3), +l.z.toFixed(3)]),
  ])
  const [dA, dB] = await Promise.all([A.page.evaluate(digest), B.page.evaluate(digest)])
  check('same plan', JSON.stringify(dA) === JSON.stringify(dB) && dA.length > 0, `${dA.length} families on A, ${dB.length} on B`)

  // 2. Clocks: each client's shark clock against its own wall clock.
  const offset = () => window.mira.whaleSharks.clock.t - Date.now() / 1000
  const [oA, oB] = await Promise.all([A.page.evaluate(offset), B.page.evaluate(offset)])
  check('clocks agree', Math.abs(oA - oB) < 0.25, `A and B differ by ${(oA - oB).toFixed(3)} s`)

  // 3. One room time, every shark in the same place.
  const T = await A.page.evaluate(() => window.mira.whaleSharks.clock.t)
  const poses = t => { const ws = window.mira.whaleSharks, plan = ws.currentPlan(); return plan.families.flatMap((f, fi) => f.members.map((_, mi) => { const p = ws.poseAt(fi, mi, t); return [p.x, p.y, p.z] })) }
  const [pA, pB] = await Promise.all([A.page.evaluate(poses, T), B.page.evaluate(poses, T)])
  let worst = 0
  pA.forEach((p, i) => { worst = Math.max(worst, Math.hypot(p[0] - pB[i][0], p[1] - pB[i][1], p[2] - pB[i][2])) })
  check('same places', worst < 1e-6 && pA.length === pB.length, `${pA.length} sharks, largest difference ${worst.toExponential(2)} m`)

  // 4. A grapples the nearest adult cruising near the surface.
  const target = await A.page.evaluate(() => {
    const s = window.mira, ws = s.whaleSharks, plan = ws.currentPlan(), t = ws.clock.t
    let best = null
    plan.families.forEach((f, fi) => f.members.forEach((m, mi) => {
      if (!m.adult) return
      const p = ws.poseAt(fi, mi, t)
      if (p.mood === 'breach' || p.y < plan.sea - 9) return
      // A migrating adult if there is one (it goes somewhere), else the shallowest.
      const score = (p.mood === 'migrating' ? 100 : 0) + p.y
      if (!best || score > best.score) best = { fi, mi, p, sea: plan.sea, score }
    }))
    if (!best) return null
    s.params.set('bungee.allowed', true); s.params.set('bungee.vehicles', true)
    const V = s.game.camera.position.constructor, p = best.p
    // Hovering on the surface 7 m to the side of the shark's path, a little ahead of it.
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw)
    s.player.teleport(new V(p.x + fz * 7 + fx * 4, best.sea + 0.6, p.z - fx * 7 + fz * 4), p.yaw)
    return best
  })
  if (!target) throw new Error('no adult near the surface')
  await A.page.waitForTimeout(1500)
  const hooked = await A.page.evaluate(({ fi, mi }) => {
    const s = window.mira, ws = s.whaleSharks, b = window.miraNet.bungee
    for (let attempt = 0; attempt < 6 && !b.mine; attempt++) {
      const p = ws.poseAt(fi, mi, ws.physicsTime()), v = s.player.body.translation()
      b.launch([p.x - v.x, p.y + 0.8 - v.y, p.z - v.z])
    }
    return Boolean(b.mine)
  }, target)
  await A.page.waitForFunction(() => window.miraNet.bungee.attached, null, { timeout: 10000 }).catch(() => {})
  const cordA = await A.page.evaluate(() => { const c = window.miraNet.bungee.mine; return c ? { mover: c.mover ?? null, to: c.to } : null })
  check('A ties to the shark', hooked && Boolean(cordA?.mover), `cord ${JSON.stringify(cordA)}`)
  await B.page.waitForTimeout(2500)
  const cordB = await B.page.evaluate(id => { const c = window.miraNet.bungee.cords?.get(id); return c ? { mover: c.mover ?? null } : null }, idA)
  const sameTie = cordA?.mover && cordB?.mover && cordA.mover.key === cordB.mover.key &&
    cordA.mover.local.every((v, i) => Math.abs(v - cordB.mover.local[i]) < 0.02)
  check('B sees the same tie', Boolean(sameTie), `A ${JSON.stringify(cordA?.mover)} B ${JSON.stringify(cordB?.mover)}`)

  // 5. Towed for twelve seconds: A's place on A and on B, and the shark's end on both.
  const startA = await A.page.evaluate(() => { const p = window.mira.player.body.translation(); return [p.x, p.y, p.z] })
  const sharkAt = ({ fi, mi }) => { const ws = window.mira.whaleSharks, p = ws.poseAt(fi, mi, ws.clock.t); return [p.x, p.y, p.z, p.mood] }
  const startShark = await A.page.evaluate(sharkAt, target)
  let worstPlace = 0, worstAnchor = 0
  for (let k = 0; k < 6; k++) {
    await A.page.waitForTimeout(2000)
    const anchorAt = ({ key, local }) => {
      const P = window.mira.game.camera.position.constructor
      const pos = new P(), vel = new P()
      window.mira.whaleSharks.anchorAt(key, local, pos, vel)
      return [pos.x, pos.y, pos.z, window.mira.whaleSharks.clock.t]
    }
    const [aSelf, bView, aAnchor, bAnchor] = await Promise.all([
      A.page.evaluate(() => { const p = window.mira.player.body.translation(); return [p.x, p.y, p.z] }),
      B.page.evaluate(id => { const r = window.miraNet.remotes.get(id); const p = r?.vehicle.body.translation(); return p ? [p.x, p.y, p.z, r.delay ?? 0] : null }, idA),
      A.page.evaluate(anchorAt, { key: cordA.mover.key, local: cordA.mover.local }),
      B.page.evaluate(anchorAt, { key: cordA.mover.key, local: cordA.mover.local }),
    ])
    if (bView) worstPlace = Math.max(worstPlace, Math.hypot(aSelf[0] - bView[0], aSelf[2] - bView[2]))
    // The anchors are each client's own clock: bring B's to A's time by the shark's speed.
    const dt = Math.abs(aAnchor[3] - bAnchor[3])
    worstAnchor = Math.max(worstAnchor, Math.hypot(aAnchor[0] - bAnchor[0], aAnchor[1] - bAnchor[1], aAnchor[2] - bAnchor[2]) - dt * 12)
  }
  const endA = await A.page.evaluate(() => { const p = window.mira.player.body.translation(); return [p.x, p.y, p.z] })
  const endShark = await A.page.evaluate(sharkAt, target)
  const moved = Math.hypot(endA[0] - startA[0], endA[2] - startA[2])
  const sharkMoved = Math.hypot(endShark[0] - startShark[0], endShark[2] - startShark[2])
  const stillTied = await A.page.evaluate(() => Boolean(window.miraNet.bungee.mine?.mover))
  // Towed: A goes where the shark goes, at least half as far over the same twelve seconds.
  check('A is towed', stillTied && sharkMoved > 3 && moved > 0.5 * sharkMoved, `A moved ${moved.toFixed(1)} m while the ${startShark[3]} shark moved ${sharkMoved.toFixed(1)} m in 12 s, still tied ${stillTied}`)
  // Replication: a remote vehicle is drawn about a tenth of a second behind; at tow speed that is a few metres at most.
  check('B places towed A', worstPlace < 6, `largest gap ${worstPlace.toFixed(2)} m`)
  check('same shark end of the cord', worstAnchor < 0.5, `largest gap beyond clock difference ${Math.max(0, worstAnchor).toFixed(3)} m`)
  await A.page.screenshot({ path: `${out}/A.png` })
  await B.page.screenshot({ path: `${out}/B.png` })
  check('no page errors', A.errors.length + B.errors.length === 0, `A ${A.errors.slice(0, 2).join(' | ')} B ${B.errors.slice(0, 2).join(' | ')}`)
} finally {
  await browser.close()
}
await writeFile(`${out}/results.json`, JSON.stringify({ room, results }, null, 1))
const ok = results.length > 0 && results.every(r => r.ok)
console.log(ok ? 'WHALE SHARK ROOM OK' : 'WHALE SHARK ROOM FAILED')
process.exit(ok ? 0 : 1)
