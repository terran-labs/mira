/**
 * Beach crab captures (#707): a crab on Archipelago filmed from close by while a vehicle drives
 * at it, so its burrow (and later its walks and dances) can be seen frame by frame. A capture,
 * not a check.
 *
 *   tools/heavy.sh node tools/crab-shots.mjs /tmp/out [--takes='[...]'] [--frames=150] [--every=3]
 *
 * A take is { size: desktop|phone, backend: webgpu|webgl, level, hour, tag, act: 'burrow'|'watch'|'manta',
 * params, dist, height, frames, every } (frames and every override --frames and --every for that take). `burrow` sends a vehicle (as the crab perceives one) at it from 40 m at 12 m/s;
 * `watch` leaves the crab alone. The camera holds `dist` metres from the crab's start (default 5),
 * `height` up (default 1.6), looking at it. The page's clock advances 1/60 s per drawn frame, so
 * the crab and the vehicle move as in 60 fps play whatever the headless frame rate. Every
 * `every`th frame is written as a PNG with a line in report.json: the crab's state, burrow
 * progress and position. The first recorded frame is taken after a two second preroll, so the
 * crab is already about its business. `moment` ({ kind: 'dance' | 'journey', figure?, lead? }) runs
 * the crabs' room clock from just before such a moment in the filmed crab's plan.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira707-crabs', ...flags] = process.argv.slice(2)
const flag = (name) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
const FRAMES = Number(flag('frames') ?? 150)
const EVERY = Number(flag('every') ?? 3)
const VIEW = { desktop: { width: 1280, height: 720 }, phone: { width: 390, height: 844 } }
const takes = JSON.parse(flag('takes') ?? 'null') ?? [
  { size: 'desktop', backend: 'webgpu', level: 4, hour: 12, tag: 'day', act: 'burrow' },
  { size: 'desktop', backend: 'webgpu', level: 4, hour: 23, tag: 'night', act: 'burrow' },
  { size: 'phone', backend: 'webgpu', level: 4, hour: 12, tag: 'day', act: 'burrow' },
  { size: 'phone', backend: 'webgpu', level: 4, hour: 23, tag: 'night', act: 'burrow' },
]
setTimeout(() => { console.log('crab-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()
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
  // The crab system before (#707's first crab: one instanced mesh) and after the rebuild (near and far meshes).
  window.crabSystem = () => game.systems.find(x => x && 'crabs' in x && (x.mesh?.name === 'space-crabs' || Array.isArray(x.meshes)))
  /**
   * Run the crabs' room clock from `t0` seconds (on the page's 60 fps clock from now), and let every
   * crab start again from where its plan has it. For filming a moment of the plan without waiting for it.
   */
  window.setRoomTime = (t0) => {
    const sys = window.crabSystem(), f0 = window.__frames
    sys.hooks.roomTime = () => t0 + (window.__frames - f0) / 60
    for (const a of sys.crabs) a.live = false
    return t0
  }
  /**
   * A room time when crab `index` is about to do `kind`: 'dance' (its colony dancing figure `figure`, or
   * any) or 'journey' (walking fast, far from home). `lead` seconds before it starts. Null if none found.
   */
  window.findMoment = async (index, kind, figure, lead) => {
    const plan = await import('/src/world/terrain/crabPlan.ts')
    const sys = window.crabSystem(), a = sys.crabs[index], col = sys.colonies
    if (a.colony < 0) return null
    const route = col.routes[a.colony], members = col.members[a.colony], cs = col.colonySeeds[a.colony]
    const seeds = []
    for (const sd of col.seeds) if (sd.colony === a.colony) seeds[sd.member] = sd.seed
    const p = { x: 0, z: 0, vx: 0, vz: 0, dance: 0, figure: -1, beat: 0, danceYaw: NaN }
    const sea = { x: route.seaX[route.home], z: route.seaZ[route.home] }
    // A camera `back` m landward of `at` and `up` m above the sand, looking at it.
    const camOn = (x, z, back, up) => {
      const ex = x - sea.x * back, ez = z - sea.z * back
      return { eye: [ex, s.terrain.heightAt(ex, ez) + up, ez], at: [x, s.terrain.heightAt(x, z) + 0.3, z] }
    }
    for (let t = 1000; t < 1000 + 12 * 3600; t += 1) {
      if (kind === 'dance') {
        const d = plan.danceAt(cs, members, t)
        if (!d || d.share !== 1 || (figure != null && d.figure !== figure)) continue
        const floor = { x: 0, z: 0 }
        if (!plan.danceFloor(route, seeds, t, floor)) continue
        // Start (after the 2 s preroll) `lead` s into the full figure, looking at the floor.
        return { t: t - 2 + lead, figure: d.figure, members, floor: [floor.x, floor.z], ...camOn(floor.x, floor.z, 7, 2.4) }
      } else {
        if (plan.danceAt(cs, members, t) || plan.danceAt(cs, members, t + 8)) continue
        plan.walkPlan(route, a.seed, a.member, t, p)
        const x0 = p.x, z0 = p.z
        plan.walkPlan(route, a.seed, a.member, t + 8, p)
        const far = Math.hypot(p.x - x0, p.z - z0)
        if (far < 12) continue
        const mx = (x0 + p.x) / 2, mz = (z0 + p.z) / 2
        return { t: t - 2 + lead, far, ...camOn(mx, mz, far * 0.9 + 4, 3) }
      }
    }
    return null
  }
  /** Hold the camera still at `eye`, looking at `at`. */
  window.fixCamera = (eye, at) => {
    const e = new V(...eye), l = new V(...at)
    window.__afterFrame = () => s.camera.setCinematicPose(e, l, 50)
    s.camera.setCinematicPose(e, l, 50)
  }
  window.hideUi = () => {
    const canvas = game.renderer.domElement
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  /** The crab nearest the spawn pad that sits on open beach, and the camera set on it. */
  window.pickCrab = (dist, height, index) => {
    const sys = window.crabSystem(), pad = s.terrain.spawnPoint(0).position
    const crabs = sys.crabs
    let best = -1, bestD = Infinity
    for (let i = 0; i < crabs.length; i++) {
      const c = crabs[i], d = Math.hypot(c.x - pad.x, c.z - pad.z)
      if (index != null ? i === index : d < bestD) { bestD = d; best = i }
    }
    const c = crabs[best]
    // Camera on the landward side, looking down the beach at the crab.
    const toSea = Math.atan2(c.z - pad.z, c.x - pad.x)
    const eye = new V(c.x - Math.cos(toSea + 0.6) * dist, c.y + height, c.z - Math.sin(toSea + 0.6) * dist)
    // At least `height` (eye level for a crab when small) above the sand under the camera.
    eye.y = Math.max(eye.y, s.terrain.heightAt(eye.x, eye.z) + Math.min(1.2, height))
    window.__crab = { index: best, eye, at: new V(c.x, c.y + 0.25, c.z), offset: new V(eye.x - c.x, eye.y - c.y, eye.z - c.z) }
    s.camera.setCinematicPose(eye, window.__crab.at, 50)
    // Follow the crab as it walks: the camera keeps its offset and looks at where the crab is now.
    window.__afterFrame = () => {
      const k = window.crabSystem().crabs[window.__crab.index]
      window.__crab.at.set(k.x, k.y + 0.25, k.z)
      window.__crab.eye.set(k.x + window.__crab.offset.x, Math.max(k.y + window.__crab.offset.y, s.terrain.heightAt(k.x + window.__crab.offset.x, k.z + window.__crab.offset.z) + Math.min(1.2, window.__crab.offset.y)), k.z + window.__crab.offset.z)
      s.camera.setCinematicPose(window.__crab.eye, window.__crab.at, 50)
    }
    return { index: best, count: crabs.length, x: c.x, y: c.y, z: c.z, scale: c.scale, distFromPad: bestD }
  }
  /**
   * A vehicle 40 m from the crab driving straight through it at 12 m/s, as the crab sees it: a
   * threat added to the list its hooks fill each frame, on the page's 60 fps clock. A physics
   * vehicle teleported onto the beach was thrown clear within a second, so the crab never saw it.
   */
  window.charge = () => {
    const sys = window.crabSystem(), c = sys.crabs[window.__crab.index]
    const ang = Math.atan2(c.z - window.__crab.eye.z, c.x - window.__crab.eye.x) + 1.4
    const from = { x: c.x - Math.cos(ang) * 40, z: c.z - Math.sin(ang) * 40 }
    const v = { x: Math.cos(ang) * 12, z: Math.sin(ang) * 12 }
    const t0 = window.__frames, y = c.y + 0.8
    const fill = sys.hooks.fillVehicles.bind(sys.hooks)
    sys.hooks.fillVehicles = (out) => {
      fill(out)
      const t = (window.__frames - t0) / 60
      out.push({ x: from.x + v.x * t, y, z: from.z + v.z * t, vx: v.x, vy: 0, vz: v.z })
    }
    window.__phantom = () => { const t = (window.__frames - t0) / 60; return { x: from.x + v.x * t, z: from.z + v.z * t } }
    return { from: [from.x, y, from.z], speed: 12 }
  }
  /** Where things are, for when the crab is not where the camera looks. */
  window.crabDebug = () => {
    if (!window.crabSystem().mesh) return null
    const sys = window.crabSystem(), m = sys.mesh, c = sys.crabs[window.__crab.index], cam = game.camera.position
    const e = m.instanceMatrix.array, list = []
    for (let i = 0; i < Math.min(m.count, 6); i++) list.push([e[i * 16 + 12], e[i * 16 + 13], e[i * 16 + 14]].map(v => +v.toFixed(2)))
    return { count: m.count, visible: m.visible, inScene: !!m.parent, camera: [cam.x, cam.y, cam.z].map(v => +v.toFixed(2)), crab: [c.x, c.y, c.z].map(v => +v.toFixed(2)), ground: +s.terrain.heightAt(c.x, c.z).toFixed(2), instances: list, eye: window.__crab.eye.toArray().map(v => +v.toFixed(2)) }
  }
  /** Every drawn slot's instance data this frame: translation, scale, crabState, and which slot is our crab. */
  window.crabSlots = () => {
    if (!window.crabSystem().mesh) return null
    const sys = window.crabSystem(), m = sys.mesh, c = sys.crabs[window.__crab.index]
    const e = m.instanceMatrix.array, st = sys.stateArray ?? m.geometry.getAttribute('crabState').array
    const slots = []
    let ours = -1
    for (let i = 0; i < m.count; i++) {
      const o = i * 16, tx = e[o + 12], ty = e[o + 13], tz = e[o + 14]
      const sx = Math.hypot(e[o], e[o + 1], e[o + 2]), sy = Math.hypot(e[o + 4], e[o + 5], e[o + 6]), sz = Math.hypot(e[o + 8], e[o + 9], e[o + 10])
      const state = Array.from(st.slice(i * 4, i * 4 + 4)).map(v => +v.toFixed(3))
      if (Math.abs(tx - c.x) < 0.01 && Math.abs(tz - c.z) < 0.01) ours = i
      const bad = ![tx, ty, tz, sx, sy, sz, ...state].every(Number.isFinite) || sx > 2 || sy > 2 || sz > 2 || Math.abs(state[1]) > 2 || Math.abs(state[2]) > 1.01 || Math.abs(state[3]) > 1.01
      slots.push({ i, t: [tx, ty, tz].map(v => +v.toFixed(2)), s: [sx, sy, sz].map(v => +v.toFixed(3)), state, bad })
    }
    return { count: m.count, ours, slots }
  }
  /**
   * A manta to film beside the crabs (#707: "one frame beside a manta under the same light"). Mantas are
   * laid out only near the camera and only in deep basins, so try deep points, deepest first, until the
   * fauna draw one; then hold the camera `dist` m off it at its depth, following it.
   */
  window.findManta = async (dist) => {
    const w = game.systems.find(x => x && x.fauna && x.fauna.field), f = w.fauna.field
    const { seaLevel } = await import('/src/world/seaLevel.ts')
    const sea = seaLevel(), size = s.terrain.data.size, cands = []
    for (let x = -size / 2; x < size / 2; x += 48) for (let z = -size / 2; z < size / 2; z += 48) {
      const depth = sea - s.terrain.heightAt(x, z)
      if (depth > 18) cands.push({ x, z, depth })
    }
    cands.sort((a, b) => b.depth - a.depth)
    const frames = (n) => new Promise(r => { const f0 = window.__frames; const tick = () => (window.__frames >= f0 + n ? r() : setTimeout(tick, 20)); tick() })
    for (const c of cands.slice(0, 120)) {
      const eye = new V(c.x, sea - Math.min(10, c.depth * 0.5), c.z)
      s.camera.setCinematicPose(eye, new V(c.x + 10, eye.y, c.z), 55)
      await frames(4)
      if (f.mantaCount > 0) {
        const m = f.mantaAt
        window.__manta = { f, dist }
        window.__afterFrame = () => {
          if (f.mantaCount === 0) return
          const at = new V(m[0], m[1], m[2])
          // Back along the water at nearly the manta's own depth (a camera held near the surface broke the
          // surface), far enough to hold the whole wing span.
          s.camera.setCinematicPose(new V(at.x - dist * 0.8, Math.min(at.y + 2, sea - 2.5), at.z - dist * 0.6), at, 60)
        }
        return { tried: cands.indexOf(c) + 1, at: [m[0], m[1], m[2]], depth: c.depth, sea }
      }
    }
    return { tried: Math.min(120, cands.length), found: false }
  }
  window.crabNow = () => {
    const c = window.crabSystem().crabs[window.__crab.index], p = window.__phantom ? window.__phantom() : { x: NaN, z: NaN }
    return { state: c.state, burrow: +c.burrowProgress.toFixed(3), peek: +c.peekAmount.toFixed(3), x: +c.x.toFixed(2), z: +c.z.toFixed(2), vehicleDist: +Math.hypot(p.x - c.x, p.z - c.z).toFixed(2) }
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
    const name = `${take.size}-${take.backend}-L${take.level}-${take.tag}`
    const page = await browser.newPage(take.size === 'phone' ? PHONE : { viewport: VIEW[take.size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) errors.push(m.text()) })
    await page.addInitScript(initHook)
    await page.goto(`${base}?planet=archipelago&seed=4&autoplay=1&vehicle=buggy&daydream=0&room=crab-${Date.now().toString(36)}${take.backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, take.size === 'phone', 'crab-shots')
    await page.evaluate(install)
    await page.evaluate(({ level, phone }) => {
      const { game, params } = window.mira
      if (phone) params.set('gfx.profile', 1)
      game.quality.setAuto(false); game.quality.setLevel(level === 0 ? 1 : 0); game.quality.setLevel(level)
    }, { level: take.level, phone: take.size === 'phone' })
    await page.waitForFunction(l => window.mira.game.quality.governor.level === l, take.level, { timeout: 120000 })
    await veil(page)
    await page.evaluate(take => {
      const { params } = window.mira
      params.set('sun.dayLength', 0); params.set('sun.spatialScale', 0); params.set('sun.timeOfDay', take.hour)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      for (const [id, v] of Object.entries(take.params ?? {})) params.set(id, v)
      window.hideUi()
    }, take)
    await ticks(page, 30); await veil(page)
    // Diagnosis (#707): collapse every vertex of the named crab parts (0 shell, 1 eyes, 2 claws, 3 legs,
    // 4 sand mound and clods) to a point, to see which part draws a fault.
    if (take.collapse?.length) await page.evaluate(ids => {
      const sys = window.crabSystem()
      for (const m of sys.meshes ?? [sys.mesh]) {
        const g = m.geometry, pos = g.getAttribute('position'), part = g.getAttribute('crabPart')
        for (let v = 0; v < pos.count; v++) if (ids.includes(Math.round(part.getX(v)))) pos.setXYZ(v, 0, -5, 0)
        pos.needsUpdate = true
      }
    }, take.collapse)
    // Diagnosis: zero the flex weight of the named parts, which every gait and pose term multiplies by.
    if (take.flexZero?.length) await page.evaluate(ids => {
      const sys = window.crabSystem()
      for (const m of sys.meshes ?? [sys.mesh]) {
        const part = m.geometry.getAttribute('crabPart')
        for (let v = 0; v < part.count; v++) if (ids.includes(Math.round(part.getX(v)))) part.setW(v, 0)
        part.needsUpdate = true
      }
    }, take.flexZero)
    // Diagnosis: the vertex and fragment code three actually compiled for the crab mesh.
    if (take.dumpShader) {
      const code = await page.evaluate(async () => {
        const g = window.mira.game, sys = window.crabSystem(), m = sys.mesh ?? sys.meshes[0]
        const sh = await g.renderer.debug.getShaderAsync(g.scene, g.camera, m)
        return { vertex: sh.vertexShader, fragment: sh.fragmentShader }
      })
      await writeFile(`${out}/${name}-vertex.wgsl`, code.vertex)
      await writeFile(`${out}/${name}-fragment.wgsl`, code.fragment)
    }
    if (take.act === 'manta') {
      const manta = await page.evaluate(d => window.findManta(d), take.dist ?? 7)
      await ticks(page, 90)
      const dir = `${out}/${name}`
      await mkdir(dir, { recursive: true })
      for (let f = 0; f < (take.frames ?? FRAMES); f++) {
        await ticks(page, 1)
        if (f % (take.every ?? EVERY) !== 0) continue
        await page.evaluate(() => { window.__hold = true })
        await page.screenshot({ path: `${dir}/f${String(f).padStart(3, '0')}.png` })
        await page.evaluate(() => { window.__hold = false })
      }
      report.push({ name, take, manta, errors })
      console.log(JSON.stringify({ name, manta, errors: errors.length }))
      await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
      await page.close()
      continue
    }
    // `index`: film that crab (the same one in a before and an after); otherwise the one nearest the pad.
    let crab = await page.evaluate(([d, h, i]) => window.pickCrab(d, h, i), [take.dist ?? 5, take.height ?? 1.6, take.index ?? null])
    // A moment of the plan (a dance, a journey): run the room clock from just before it, then aim again.
    if (take.moment) {
      const m = await page.evaluate(([i, k, f, lead]) => window.findMoment(i, k, f, lead), [crab.index, take.moment.kind, take.moment.figure ?? null, take.moment.lead ?? 2])
      crab.moment = m
      if (m) {
        await page.evaluate(t => window.setRoomTime(t), m.t)
        await ticks(page, 2)
        crab = { ...(await page.evaluate(([d, h, i]) => window.pickCrab(d, h, i), [take.dist ?? 5, take.height ?? 1.6, crab.index])), moment: m }
        // A dance or a journey is filmed from a still camera that holds the whole of it.
        await page.evaluate(([e, a]) => window.fixCamera(e, a), [m.eye, m.at])
      }
    }
    await ticks(page, 120)
    console.log(JSON.stringify({ debug: await page.evaluate(() => window.crabDebug()) }))
    const charge = take.act === 'burrow' ? await page.evaluate(() => window.charge()) : null
    const dir = `${out}/${name}`
    await mkdir(dir, { recursive: true })
    const frames = []
    for (let f = 0; f < (take.frames ?? FRAMES); f++) {
      await ticks(page, 1)
      if (f % (take.every ?? EVERY) !== 0) continue
      await page.evaluate(() => { window.__hold = true })
      const st = await page.evaluate(() => ({ ...window.crabNow(), slots: window.crabSlots() }))
      const file = `${dir}/f${String(f).padStart(3, '0')}.png`
      await page.screenshot({ path: file })
      await page.evaluate(() => { window.__hold = false })
      frames.push({ f, ...st })
    }
    report.push({ name, take, crab, charge, frames, errors })
    console.log(JSON.stringify({ name, crab, charge, burrowFrames: frames.filter(x => x.burrow > 0).length, maxBurrow: Math.max(...frames.map(x => x.burrow)), errors: errors.length }))
    await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
console.log(`crab-shots: ${report.length} takes in ${out}`)
process.exit(0)
