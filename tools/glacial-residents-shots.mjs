/**
 * Glacial's Yeti family and polar bears on film (#1012): stills of each look, close and from a
 * vehicle's distance, at desktop and phone size, and runs of frames for a clip. A capture, not a
 * check.
 *
 *   tools/heavy.sh node tools/glacial-residents-shots.mjs /tmp/out [--takes='[...]'] [--frames=1] [--every=2]
 *
 * A take is { size: desktop|phone, level, hour, subject: 'yeti'|'bears'|'lone', look: 0|1|2,
 * shot: 'close'|'drive'|'wide'|'portrait' (of `member`, default the leader), tag, frames, every, params, at } (`at`: seconds added to the room
 * clock, to film another part of their day). The camera stands still on the side of the animals
 * with the clearest view, `close` a few metres off at a standing person's eye, `drive` at a
 * driver's eye from where a passing vehicle would be, `wide` far enough to hold the whole file.
 * The page's clock advances 1/60 s per drawn frame, and the first recorded frame comes after a
 * three second preroll, so everybody is already about their day. Each frame gets a line in
 * report.json: where every filmed animal is, how fast it is going and whether it is walking.
 * The interface is hidden in every frame.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira1012-residents', ...flags] = process.argv.slice(2)
const flag = (name) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
const FRAMES = Number(flag('frames') ?? 1)
const EVERY = Number(flag('every') ?? 2)
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const VIEW = { desktop: { width: 1280, height: 720 }, phone: { width: 390, height: 844 } }
const looks = [0, 1, 2], sizes = ['desktop', 'phone'], shots = ['close', 'drive']
const takes = JSON.parse(flag('takes') ?? 'null') ?? ['yeti', 'bears'].flatMap(subject =>
  looks.flatMap(look => sizes.flatMap(size => shots.map(shot => ({ size, level: 4, hour: 12, subject, look, shot })))))
setTimeout(() => { console.log('glacial-residents-shots: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

const { createServer } = await import('vite')
const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, allowedHosts: ['beta.localhost'] }, logLevel: 'warn' })
await server.listen()
const base = `http://beta.localhost:${server.httpServer.address().port}/`

/** Before the page's scripts: a 60 fps virtual clock and a hook after each drawn frame. */
const initHook = () => {
  const realNow = performance.now.bind(performance)
  let virtual = realNow(), lastReal = -1
  performance.now = () => virtual
  const raf = window.requestAnimationFrame.bind(window)
  window.__frames = 0
  window.requestAnimationFrame = cb => raf(t => {
    // While a screenshot is taken (`__hold`), time stands still, so saved frames are consecutive game frames.
    if (t !== lastReal) { lastReal = t; if (!window.__hold) { virtual += 1000 / 60; window.__frames++ } }
    cb(virtual)
    window.__afterFrame?.()
  })
}

const install = () => {
  const s = window.mira, game = s.game, V = game.camera.position.constructor
  window.residents = () => s.terrain.fauna?.residents
  /**
   * Run the animals' room clock on the page's frame clock, from `ahead` seconds after now. The room
   * clock is wall time, so on a slow machine everybody would otherwise walk fast between frames.
   */
  window.frameClock = async (ahead) => {
    const day = await import('/src/world/sky/dayCycle.ts')
    const t0 = day.dayNow() + ahead, f0 = window.__frames
    day.setDayClock(() => t0 + (window.__frames - f0) / 60)
    return t0
  }
  /** How far the camera moved and turned since the last call: it eases to a pose, and a frame taken on the way is smeared. */
  let lastEye = null, lastTurn = null
  window.cameraDrift = () => {
    const c = game.camera, drift = lastEye ? c.position.distanceTo(lastEye) + c.quaternion.angleTo(lastTurn) : Infinity
    lastEye = c.position.clone(); lastTurn = c.quaternion.clone()
    return drift
  }
  window.hideUi = () => {
    const canvas = game.renderer.domElement
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  /** The animals a take films. */
  window.cast = (subject) => {
    const r = window.residents()
    if (!r) return []
    if (subject === 'yeti') return r.yeti
    return r.bears.filter(b => b.group === (subject === 'lone' ? 1 : 0))
  }
  /**
   * Stand the camera on the side of the animals with the clearest view of all of them: of sixteen
   * bearings, the one whose sight lines clear the ground by most. Returns what it chose.
   */
  window.frameCast = (subject, shot, member) => {
    let cast = window.cast(subject)
    if (!cast.length) return null
    // A portrait is of one of them: `member`, or the leader.
    if (shot === 'portrait') cast = [cast.find(one => one.index === (member ?? 0)) ?? cast[0]]
    const h = (x, z) => Math.max(s.terrain.heightAt(x, z), 0)
    let cx = 0, cz = 0
    for (const one of cast) { cx += one.pose.x; cz += one.pose.z }
    cx /= cast.length; cz /= cast.length
    let spread = 0
    for (const one of cast) spread = Math.max(spread, Math.hypot(one.pose.x - cx, one.pose.z - cz))
    const scale = cast[0].member.spec.scale
    const tall = (subject === 'yeti' ? 2.1 : 1.3) * (shot === 'portrait' ? scale : 1)
    const dist = shot === 'portrait' ? 3.4 * Math.max(.5, scale) + (subject === 'yeti' ? 0 : 1.2)
      : shot === 'close' ? Math.max(5.5, spread * 1.5 + 3.5) : shot === 'drive' ? Math.max(24, spread * 2 + 16) : Math.max(40, spread * 3 + 24)
    const up = shot === 'portrait' ? tall * .8 : shot === 'close' ? 1.5 : 1.8
    // Which way they face, taken together: the camera would rather see faces than backs.
    let fx = 0, fz = 0
    for (const one of cast) { fx += one.pose.hx; fz += one.pose.hz }
    const facing = Math.hypot(fx, fz) / cast.length
    let best = null
    for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8, ex = cx + Math.cos(a) * dist, ez = cz + Math.sin(a) * dist, ey = h(ex, ez) + up
      // The least height by which a sight line to any of them clears the ground on the way.
      let clear = Infinity
      for (const one of cast) {
        const ty = h(one.pose.x, one.pose.z) + tall * .5
        for (let i = 1; i < 12; i++) {
          const f = i / 12, x = ex + (one.pose.x - ex) * f, z = ez + (one.pose.z - ez) * f
          clear = Math.min(clear, ey + (ty - ey) * f - h(x, z))
        }
      }
      // Three quarters from the front is best; a view that does not clear the ground is worth nothing.
      const front = facing > .2 ? (Math.cos(a) * fx + Math.sin(a) * fz) / (facing * cast.length) : 0
      const score = (clear > .3 ? 1 : -4) + Math.min(clear, 1.2) * .4 + (1 - Math.abs(front - .8)) * 1.2
      if (!best || score > best.score) best = { score, clear, front, eye: [ex, ey, ez], bearing: a }
    }
    const at = [cx, h(cx, cz) + tall * (shot === 'portrait' ? .72 : .55), cz]
    const eye = new V(...best.eye), look = new V(...at), fov = shot === 'drive' || shot === 'wide' ? 38 : shot === 'portrait' ? 36 : 50
    window.__afterFrame = () => s.camera.setCinematicPose(eye, look, fov)
    s.camera.setCinematicPose(eye, look, fov)
    return { count: cast.length, centre: [cx, cz], spread, dist, clear: best.clear, front: best.front, eye: best.eye, at }
  }
  let before = null
  /** Every filmed animal this frame: place, speed measured from the last frame, and what it is doing. */
  window.castNow = (subject) => {
    const now = window.cast(subject).map(one => ({
      i: one.index, x: +one.pose.x.toFixed(3), y: +one.pose.y.toFixed(3), z: +one.pose.z.toFixed(3),
      moving: one.pose.moving, speed: +one.pose.speed.toFixed(3), activity: one.activity, trip: Boolean(one.trip),
    }))
    const frames = window.__frames
    if (before && frames > before.frames) for (const [k, one] of now.entries()) {
      const was = before.now[k], dt = (frames - before.frames) / 60
      if (was) { one.measured = +(Math.hypot(one.x - was.x, one.z - was.z) / dt).toFixed(3); one.rise = +((one.y - was.y) / dt).toFixed(3) }
    }
    before = { frames, now }
    return now
  }
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.__frames)
  await page.waitForFunction(({ from, n }) => window.__frames >= from + n, { from, n }, { timeout: 180000 })
}
const veil = (page) => page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const take of takes) {
    const name = `${take.subject}-look${take.look}-${take.shot}${take.member != null ? take.member : ''}-${take.size}-L${take.level}${take.tag ? `-${take.tag}` : ''}`
    const phone = take.size === 'phone'
    // A phone-sized window is not a phone page: the game calls a page a phone by its user agent
    // (src/core/device.ts), so without one a narrow window still runs the desktop shaders.
    const page = await browser.newPage({ viewport: VIEW[take.size], deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, ...(phone ? { userAgent: PHONE_AGENT } : {}) })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) errors.push(m.text()) })
    await page.addInitScript(initHook)
    await page.goto(`${base}?planet=ice&autoplay=1&vehicle=buggy&daydream=0&room=res-${Date.now().toString(36)}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (profile !== (phone ? 'mobile' : 'desktop')) {
      report.push({ name, take, error: `the game runs its ${profile} profile on a ${take.size} page`, errors })
      console.log(JSON.stringify({ name, error: `the game runs its ${profile} profile on a ${take.size} page` }))
      await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
      await page.close()
      continue
    }
    await page.evaluate(install)
    await page.evaluate(ahead => window.frameClock(ahead), take.at ?? 0)
    await page.evaluate(({ level }) => {
      const { game, params } = window.mira
      game.quality.setAuto(false); game.quality.setLevel(level === 0 ? 1 : 0); game.quality.setLevel(level)
    }, { level: take.level })
    await page.waitForFunction(l => window.mira.game.quality.governor.level === l, take.level, { timeout: 120000 })
    await veil(page)
    await page.evaluate(take => {
      const { params } = window.mira
      params.set('sun.dayLength', 0); params.set('sun.spatialScale', 0); params.set('sun.timeOfDay', take.hour)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      params.set('fauna.yetiLook', take.look); params.set('fauna.bearLook', take.look)
      for (const [id, v] of Object.entries(take.params ?? {})) params.set(id, v)
      window.hideUi()
    }, take)
    // The look is a world setting: the residents are rebuilt with it, behind the veil.
    await ticks(page, 60); await veil(page)
    await page.waitForFunction(() => window.residents()?.all.length > 0, null, { timeout: 60000 }).catch(() => {})
    let framing = await page.evaluate(([subject, shot, member]) => window.frameCast(subject, shot, member), [take.subject, take.shot, take.member ?? null])
    if (!framing) {
      report.push({ name, take, framing: null, errors })
      console.log(JSON.stringify({ name, error: 'no residents to film', errors }))
      await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
      await page.close()
      continue
    }
    // Three seconds of the world running with the camera in place, then aim again at where they are now.
    await ticks(page, 180)
    framing = await page.evaluate(([subject, shot, member]) => window.frameCast(subject, shot, member), [take.subject, take.shot, take.member ?? null])
    // The camera eases to its pose. Wait until it has stopped, or say that it never did.
    let drift = Infinity
    for (let i = 0; i < 90 && drift > 1e-4; i++) { await ticks(page, 10); drift = await page.evaluate(() => window.cameraDrift()) }
    framing.cameraDrift = drift
    await ticks(page, 30)
    await page.evaluate(subject => window.castNow(subject), take.subject)
    const count = take.frames ?? FRAMES, every = take.every ?? EVERY
    const dir = count > 1 ? `${out}/${name}` : out
    await mkdir(dir, { recursive: true })
    const frames = []
    for (let f = 0; f < count; f++) {
      await ticks(page, 1)
      if (f % every !== 0) continue
      await page.evaluate(() => { window.__hold = true })
      const cast = await page.evaluate(subject => window.castNow(subject), take.subject)
      await page.screenshot({ path: count > 1 ? `${dir}/f${String(f).padStart(4, '0')}.png` : `${dir}/${name}.png` })
      await page.evaluate(() => { window.__hold = false })
      frames.push({ f, cast })
    }
    report.push({ name, take, profile, framing, frames, errors })
    console.log(JSON.stringify({ name, count: framing.count, drift: framing.cameraDrift, dist: +framing.dist.toFixed(1), clear: +framing.clear.toFixed(2), errors: errors.length, firstError: errors[0] }))
    await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
console.log(`glacial-residents-shots: ${report.length} takes in ${out}`)
process.exit(0)
