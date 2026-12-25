// One stage for filming animals in the running game (#863). Import it from a shot list.
//
// Two shot lists once reported success on 249 frames of a parked buggy, and two more filmed "noon"
// at night. So a take here is refused, saved under refused/ and fails the run, unless the named
// animal is mounted, drawn, in frame, large enough to judge, on the stated side of the water,
// not behind a hill, and lit by day when the shot says day.
//
//   const page = await openWorld(browser, { base, planet: 'ice', seed: 373048 })
//   const film = await stageFor(page, out)
//   await film.take({ file: 'penguin.jpg', subject: 'Penguin 0.0', offset: [3, 1, 2], shows: 'side on' })
//   await film.finish()          // writes stage.json, throws when any take was refused
//
// `offset` is metres [ahead, up, right] of the animal, in the direction it faces. `eye` and `look`
// are world points for a fixed camera. `hour` is the LOCAL solar hour where the camera stands.
// Fish and eels are drawn as instances and have no body to measure: `shoal` names their meshes and the
// attribute that holds their places, and enough of them must be in the frame.
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const CHROME_ARGS = ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--hide-scrollbars']

const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'

/** Open a world, wait until it is playable, hide the interface and hold everything that wanders. */
export async function openWorld(browser, { base, planet, seed, gfx = 3, width = 1280, height = 720, query = '' }) {
  // A narrow window is not a phone: the game picks its phone shaders and levels by user agent and touch.
  const phone = width < 600
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, ...(phone ? { isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } : {}) })
  page.faults = []
  // A missing room server or release feed is the bench, not the game.
  const fault = text => { if (page.faults.length < 12 && !/failed to load resource|websocket/i.test(text)) page.faults.push(text) }
  await page.routeWebSocket(/\/ws/, s => s.close())
  page.on('pageerror', e => fault(e.message))
  page.on('console', m => { if (m.type() === 'error' || /validation error|uncaptured error|pipeline creation failed|exceeds the maximum/i.test(m.text())) fault(m.text()) })
  const url = new URL(`/?planet=${planet}&seed=${seed}&autoplay=1&daydream=0&gfx=${gfx}&room=stage-${seed}-${width}-${Date.now()}${query}`, base)
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 120000 })
  await page.waitForFunction(() => {
    const m = window.mira
    if (/graphics device was lost/i.test(document.body?.innerText ?? '')) return true
    return document.documentElement.dataset.boot === 'done' && m?.shell?.playing && !m.shell.transitioning
      && m.terrain?.ready && m.game?.performance.drawCalls > 0
  }, null, { timeout: 150000, polling: 250 })
  if (await page.evaluate(() => /graphics device was lost/i.test(document.body?.innerText ?? ''))) throw new Error('the graphics device was lost; it never comes back, so nothing was filmed')
  const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
  if (profile !== (phone ? 'mobile' : 'desktop')) fault(`the game runs its ${profile} profile on a ${phone ? 'phone' : 'desktop'} page`)
  await page.waitForFunction(() => {
    const m = window.mira
    return m.player?.object.visible && m.materialize?.isMaterializing(m.player) === false
  }, null, { timeout: 40000, polling: 250 }).catch(() => fault('the vehicle was still arriving after 40 s'))
  await page.evaluate(() => {
    const m = window.mira, canvas = m.game.canvas
    m.params.set('bots.count', 0); m.params.set('gfx.auto', false); m.params.set('sun.dayLength', 0)
    for (let node = canvas; node && node !== document.body; node = node.parentElement)
      for (const other of node.parentElement.children)
        if (other !== node && !other.contains(canvas)) other.style.visibility = 'hidden'
  })
  return page
}

/** Take the camera from the game. Everything below runs in the page as window.__stage. */
async function install(page) {
  await page.evaluate(async () => {
    if (window.__stage) return
    const m = window.mira, T = m.game.camera.position.constructor
    const day = await import('/src/world/sky/dayCycle.ts')
    const { liquidDaylight } = await import('/src/world/water/daylight.ts')
    const spot = new T()
    const camera = m.game.camera, own = m.camera.update, ground = (x, z) => m.terrain.heightAt(x, z)
    const water = (x, z) => { const y = m.terrain.liquidHeightAt?.(x, z); return Number.isFinite(y) ? y : -Infinity }
    const frame = () => new Promise(r => requestAnimationFrame(r))
    const S = window.__stage = { view: null, day, frame, ground, water, camera }
    S.find = name => m.game.scene.getObjectByName(name)
    // The way an animal faces, along the ground. Read from its matrix: `rotation.y` folds back past a quarter turn,
    // which filmed the tail of every animal that faced the far way.
    S.heading = o => {
      const e = o.matrixWorld.elements, l = Math.hypot(e[0], e[2]) || 1
      return { fx: e[0] / l, fz: e[2] / l, rise: Math.atan2(e[1], l), roll: Math.atan2(-e[9], e[5]) }
    }

    S.place = () => {
      const v = S.view
      if (!v) return
      let eye = v.eye, look = v.look
      if (v.subject && v.follow !== false) {
        const o = S.find(v.subject)
        if (!o) return
        const p = o.getWorldPosition(spot), { fx, fz } = S.heading(o), [ahead, up, right] = v.offset
        eye = [p.x + fx * ahead - fz * right, p.y + up, p.z + fz * ahead + fx * right]
        look = [p.x, p.y + v.aim, p.z]
      }
      let y = Math.max(eye[1], ground(eye[0], eye[2]) + .3)
      const top = water(eye[0], eye[2])
      if (v.side === 'air') y = Math.max(y, top + .25)
      if (v.side === 'water') y = Math.min(y, top - .3)
      camera.position.set(eye[0], y, eye[2])
      camera.up.set(0, 1, 0)
      camera.lookAt(...look)
      camera.fov = v.fov
      // A close study can put the face inside the chase camera’s near plane.
      if (v.near !== undefined) camera.near = v.near
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld()
    }
    // The game writes its camera every frame, so ours has to come after it every frame. Setting the
    // camera once is the fault that filmed the buggy.
    m.camera.update = function (...args) { own.apply(this, args); S.place() }

    /** Local solar hour where the camera stands: the planet's hour differs from it by longitude. */
    S.setHour = async local => {
      for (let i = 0; i < 3; i++) await frame()
      const planet = (((local - day.surfaceObserver.longitude * 12 / Math.PI) % 24) + 24) % 24
      m.params.set('sun.dayEpoch', day.dayNow()); m.params.set('sun.timeOfDay', planet)
      let last = liquidDaylight.value, still = 0
      const end = performance.now() + 8000
      while (performance.now() < end && still < 20) {
        await frame()
        still = Math.abs(liquidDaylight.value - last) < .001 ? still + 1 : 0
        last = liquidDaylight.value
      }
    }
    /** Run the room clock on from `t`. The far jump first makes every family snap instead of easing. */
    S.setClock = async t => {
      const at = v => { const start = performance.now() / 1000; day.setDayClock(() => v + performance.now() / 1000 - start) }
      at(t + 5000); await new Promise(r => setTimeout(r, 200)); at(t)
    }

    /**
     * Where every named animal is at each `step` of `span` seconds of the room clock from `from`.
     * Times are visited out of order, each far from the last, so families snap to them and never ease.
     * `family` is [module, export] of a family that reports its animals' acts and places itself. Its own
     * update is stepped directly then, with nothing drawn, so a thousand steps take about a second.
     * An animal out of range keeps a stale position, so `seen` says whether to believe a row.
     */
    S.scan = async ({ names, from, span, step, family }) => {
      const active = family ? (await import(family[0]))[family[1]]() : null, rows = []
      S.family = active
      const count = Math.floor(span / step), jump = Math.max(1, Math.ceil(23 / step))
      // The family's clock must only ever move on: learn the game's seconds, then step a hair at a time.
      let seconds = NaN
      const update = active?.update
      if (active) {
        active.update = s => { seconds = s; update(s) }
        for (let i = 0; i < 30 && !Number.isFinite(seconds); i++) await frame()
        active.update = update
        if (!Number.isFinite(seconds)) throw new Error('the family is mounted and never updated')
      }
      for (let lane = 0; lane < jump; lane++) for (let i = lane; i < count; i += jump) {
        const t = from + i * step
        day.setDayClock(() => t)
        if (active) update(seconds += 1e-6)
        else { await frame(); await frame() }
        const acts = active?.animals()
        for (const name of names) {
          const own = acts?.find(a => a.name === name), o = S.find(name)
          if (own) rows.push({ t, name, act: own.act, at: [own.x, own.y, own.z], seen: true, wet: water(own.x, own.z) > own.y + .05 })
          else if (o) { o.getWorldPosition(spot); const h = S.heading(o); rows.push({ t, name, at: spot.toArray(), yaw: Math.atan2(-h.fz, h.fx), pitch: h.rise, roll: h.roll, seen: o.visible }) }
        }
      }
      const shown = new Set(rows.map(r => r.act))
      if (active && shown.size < 2) throw new Error(`the scan saw one act only (${[...shown]}): the family is not following the clock`)
      return rows.sort((a, b) => a.t - b.t)
    }

    /** How many of a shoal's fish are in the frame, near the point looked at, and the box they fill. */
    S.shoal = (v, centre) => {
      const { mesh, at, need = 8, reach = 9 } = v.shoal, why = [], q = new T(), W = innerWidth, H = innerHeight
      let drawn = 0, inside = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      camera.updateMatrixWorld()
      m.game.scene.traverse(n => {
        if (!n.isMesh || !n.visible || !n.name.startsWith(mesh)) return
        const places = n.geometry.getAttribute(at)
        for (let i = 0; i < n.geometry.instanceCount; i++) {
          q.set(places.getX(i), places.getY(i), places.getZ(i))
          if (q.distanceTo(centre) > reach) continue
          drawn++
          if (q.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0) continue
          q.project(camera)
          const x = (q.x + 1) * W / 2, y = (1 - q.y) * H / 2
          if (x < 0 || x > W || y < 0 || y > H) continue
          inside++
          x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
        }
      })
      const pixels = inside ? Math.round(Math.max(x1 - x0, y1 - y0)) : 0
      if (inside < need) why.push(`${inside} of ${drawn} drawn are in the frame, wanted ${need}`)
      if (pixels < v.minPixels) why.push(`they fill ${pixels} pixels, wanted ${v.minPixels}`)
      return { why, drawn, inside, pixels, box: [x0, y0, x1, y1].map(n => Math.round(n)) }
    }

    /** What the frame holds of one animal, in pixels, and why it would not do. */
    S.measure = (name, v) => {
      const o = S.find(name), why = []
      if (!o) return { name, why: ['not in this world'] }
      if (v.shoal && name === v.subject) {
        const seen = S.shoal(v, o.getWorldPosition(new T())), rest = S.measureView({ ...v, eye: null, look: o.position.toArray() })
        return { ...rest, ...seen, name, why: [...seen.why, ...rest.why], at: o.position.toArray().map(n => +n.toFixed(2)) }
      }
      let mesh = null
      m.game.scene.traverse(n => {
        if (mesh || !n.isMesh || !n.visible || !n.name.startsWith(name + ', ')) return
        for (let up = n.parent; up; up = up.parent) if (!up.visible) return
        mesh = n
      })
      if (!mesh) why.push('mounted but not drawn')
      camera.updateMatrixWorld()
      const W = innerWidth, H = innerHeight, q = new T(), middle = new T()
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, count = 0, inside = 0
      o.updateWorldMatrix(true, true)
      o.traverse(n => {
        if (/shield/i.test(n.name)) return
        q.setFromMatrixPosition(n.matrixWorld); middle.add(q); count++
        const behind = q.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0
        q.project(camera)
        if (behind) return
        const x = (q.x + 1) * W / 2, y = (1 - q.y) * H / 2
        if (x >= 0 && x <= W && y >= 0 && y <= H) inside++
        x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y)
      })
      middle.divideScalar(count)
      const pixels = Math.round(Math.max(x1 - x0, y1 - y0)), share = +(inside / count).toFixed(2)
      if (!(share >= .6)) why.push(`only ${Math.round(share * 100)}% of it is in the frame`)
      if (!(pixels >= v.minPixels)) why.push(`${Number.isFinite(pixels) ? pixels : 0} pixels long, wanted ${v.minPixels}`)
      const e = camera.position
      let hill = false
      for (let i = 2; i < 47 && !hill; i++) {
        const k = i / 48, x = e.x + (middle.x - e.x) * k, y = e.y + (middle.y - e.y) * k, z = e.z + (middle.z - e.z) * k
        hill = ground(x, z) > y + .1
      }
      if (hill) why.push('behind the ground')
      if (e.y < ground(e.x, e.z)) why.push('the camera is under the ground')
      const eyeUnder = e.y < water(e.x, e.z), bodyUnder = middle.y < water(middle.x, middle.z)
      if (v.side && eyeUnder !== (v.side === 'water')) why.push(`the camera is ${eyeUnder ? 'under' : 'above'} water, the shot says ${v.side}`)
      if (v.clear && name === v.subject && bodyUnder) why.push('it is in the water, the shot says clear of it')
      const act = S.family?.animals?.().find(a => a.name === name)?.act ?? null
      if (v.act && name === v.subject && act !== v.act) why.push(`it is at '${act}', the shot says '${v.act}'`)
      const light = +liquidDaylight.value.toFixed(3)
      if (v.day && light < .6) why.push(`the shot says day and the daylight is ${light}`)
      return {
        name, why, act, pixels, share, light, level: o.userData.level ?? null, mesh: mesh?.name ?? null, eyeUnder, bodyUnder,
        box: [x0, y0, x1, y1].map(n => Math.round(n)), at: o.getWorldPosition(spot).toArray().map(n => +n.toFixed(2)),
        eye: [e.x, e.y, e.z].map(n => +n.toFixed(2)),
      }
    }
    /** The same for a view with no animal: the light, the water line, and a clear way to the look point. */
    S.measureView = v => {
      const why = [], e = camera.position, light = +liquidDaylight.value.toFixed(3), eyeUnder = e.y < water(e.x, e.z)
      if (e.y < ground(e.x, e.z)) why.push('the camera is under the ground')
      if (v.eye && e.distanceTo(spot.set(...v.eye)) > 1) why.push(`the camera was pushed ${e.distanceTo(spot).toFixed(1)} m off its place`)
      if (v.side && eyeUnder !== (v.side === 'water')) why.push(`the camera is ${eyeUnder ? 'under' : 'above'} water, the shot says ${v.side}`)
      if (v.day && light < .6) why.push(`the shot says day and the daylight is ${light}`)
      let hill = false
      for (let i = 2; i < 44 && !hill; i++) {
        const k = i / 48, x = e.x + (v.look[0] - e.x) * k, y = e.y + (v.look[1] - e.y) * k, z = e.z + (v.look[2] - e.z) * k
        hill = ground(x, z) > y + .1
      }
      if (hill) why.push('the look point is behind the ground')
      if (v.shoal && v.eye) {
        const seen = S.shoal(v, new T(...v.look))
        return { name: 'the view', light, eyeUnder, eye: e.toArray().map(n => +n.toFixed(2)), ...seen, why: [...why, ...seen.why] }
      }
      return { name: 'the view', why, light, eyeUnder, eye: e.toArray().map(n => +n.toFixed(2)) }
    }
    /** One second of an animal's motion, so a settle or a start-up on the first frame can be read. */
    S.trace = async name => {
      const o = S.find(name), s = []
      if (!o) return null
      for (const end = performance.now() + 1000; performance.now() < end;) {
        await frame(); s.push([performance.now() / 1000, o.position.x, o.position.y, o.position.z])
      }
      const at = i => { const a = s[i], b = s[i + 3], dt = b[0] - a[0]; return [Math.hypot(b[1] - a[1], b[3] - a[3]) / dt, (b[2] - a[2]) / dt].map(n => +n.toFixed(2)) }
      return s.length < 8 ? { samples: s.length } : { samples: s.length, start: at(0), end: at(s.length - 4), read: 'metres a second [along, up]' }
    }
    /** Brightness of the animal's box against a ring round it, read from the saved picture itself. */
    S.look = async (data, box) => {
      const image = await createImageBitmap(await (await fetch(data)).blob())
      const c = new OffscreenCanvas(image.width, image.height).getContext('2d', { willReadFrequently: true })
      c.drawImage(image, 0, 0)
      const px = c.getImageData(0, 0, image.width, image.height).data, [x0, y0, x1, y1] = box, pad = Math.max(12, (x1 - x0) * .25)
      let a = 0, an = 0, b = 0, bn = 0
      for (let y = Math.max(0, y0 - pad | 0); y < Math.min(image.height, y1 + pad); y += 2)
        for (let x = Math.max(0, x0 - pad | 0); x < Math.min(image.width, x1 + pad); x += 2) {
          const i = (y * image.width + x) * 4, l = (.2126 * px[i] + .7152 * px[i + 1] + .0722 * px[i + 2]) / 255
          if (x >= x0 && x <= x1 && y >= y0 && y <= y1) { a += l; an++ } else { b += l; bn++ }
        }
      return { animal: +(a / Math.max(1, an)).toFixed(3), around: +(b / Math.max(1, bn)).toFixed(3) }
    }
  })
}

export async function stageFor(page, out) {
  await mkdir(join(out, 'refused'), { recursive: true })
  await install(page)
  const takes = []
  return {
    takes,
    /** See S.scan: rows of { t, name, act or pitch and roll, at, seen } over a stretch of the room clock. */
    scan: options => page.evaluate(o => window.__stage.scan(o), options),
    /** The room clock now, to scan from. */
    now: () => page.evaluate(() => window.__stage.day.dayNow()),
    /** Stand the camera at a fixed place without taking a picture, so the animals round it wake. */
    stand: (eye, look) => page.evaluate(v => { window.__stage.view = { ...v, fov: 60 } }, { eye, look }),
    /**
     * One still. `clock` pins the room clock `lead` seconds before the moment. `also` names more animals
     * that must be in the frame. `park` puts the player's vehicle on the ground behind the camera, which
     * keeps the terrain there detailed; give false to leave it where it is. `from` is where the animal is
     * known to be ([x, y, z], from `scan`): an animal out of range is not placed at all, so the camera has
     * to arrive before the animal can be followed. `act` is what the family must say it is doing, before
     * and after the picture; scan with the family first. `clear` says its body must be out of the water.
     */
    async take({ file, shows, subject, offset = [2, 1, 3], aim = 0, eye, look, also = [], fov = 42, near, hour = 12, day = hour >= 8 && hour <= 16,
      clock, lead = 2.5, side, minPixels = 60, park = 45, from, act, clear, shoal, nudge = 0 }) {
      if (!subject && !(eye && look)) throw new Error(`${file}: give a subject, or an eye and a look point`)
      const names = [subject, ...also].filter(Boolean)
      const view = { subject, follow: !eye, offset, aim, eye, look, fov, near, side, minPixels, day, act, clear, shoal }
      const missing = await page.evaluate(names => names.filter(n => !window.__stage.find(n)), names)
      let seen = missing.map(name => ({ name, why: ['not in this world'] })), trace = null, light = null
      if (!missing.length) {
        await page.evaluate(async ({ view, clock, lead, hour, park, from }) => {
          const S = window.__stage, m = window.mira
          if (from) S.view = { eye: [from[0] + 6, from[1] + 3, from[2] + 6], look: from, fov: 50 }
          if (clock !== undefined) await S.setClock(clock - lead)
          for (let i = 0; from && i < 4; i++) await S.frame()
          S.view = view
          await S.frame(); await S.frame()
          const e = S.camera.position, d = S.camera.getWorldDirection(e.clone())
          const flat = Math.hypot(d.x, d.z) || 1, x = e.x - d.x / flat * park, z = e.z - d.z / flat * park
          if (park && S.water(x, z) < S.ground(x, z)) m.player.teleport(e.clone().set(x, S.ground(x, z) + 2, z), 0)
          await S.setHour(hour)
          // The light took seconds to settle: go back, so the picture falls on the moment asked for.
          if (clock !== undefined) await S.setClock(clock - lead)
          S.due = performance.now() + Math.max(1.5, lead) * 1000
        }, { view, clock: clock === undefined ? undefined : clock + nudge, lead, hour, park, from })
        trace = subject ? await page.evaluate(n => window.__stage.trace(n), subject) : null
        await page.waitForFunction(() => performance.now() >= window.__stage.due, null, { timeout: 30000 })
      }
      const measure = () => page.evaluate(({ names, view }) => names.length ? names.map(n => window.__stage.measure(n, view)) : [window.__stage.measureView(view)], { names, view })
      if (!missing.length) seen = await measure()
      // A short act can be over in a slow frame or two: try either side of the moment before refusing.
      if ((act || clear) && clock !== undefined && !nudge && seen.some(s => s.why.some(w => /^it is (at|in) /.test(w)))) for (const by of [-.4, .4, -.8])
        if (await this.take({ ...arguments[0], nudge: by })) return true
      const jpeg = /\.jpe?g$/.test(file)
      const image = await page.screenshot({ type: jpeg ? 'jpeg' : 'png', ...(jpeg ? { quality: 90 } : {}) })
      // The animal moved on while the picture was taken: it has to be in frame at both ends.
      if (!missing.length) for (const after of await measure()) {
        const before = seen.find(s => s.name === after.name)
        for (const w of after.why) if (!before.why.some(b => b.slice(0, 12) === w.slice(0, 12))) before.why.push(`${w} (just after)`)
      }
      const why = seen.flatMap(s => s.why.map(w => `${s.name}: ${w}`))
      if (!why.length && seen[0]?.box) light = await page.evaluate(({ data, box }) => window.__stage.look(data, box),
        { data: `data:image/${jpeg ? 'jpeg' : 'png'};base64,${image.toString('base64')}`, box: seen[0].box })
      const warn = []
      if (light && light.animal < .1 && Math.abs(light.animal - light.around) < .03) warn.push('the animal is dark on dark')
      await writeFile(join(out, why.length ? 'refused' : '.', file), image)
      const old = takes.findIndex(t => t.file === file)
      if (old >= 0) takes.splice(old, 1)
      takes.push({ file, shows, hour, clock, nudge, refused: why, warn, light, trace, seen })
      console.log(why.length ? 'REFUSED' : 'TAKEN', file, JSON.stringify(why.length ? why : { pixels: seen[0]?.pixels, level: seen[0]?.level, light, warn }))
      return !why.length
    },
    /** Write the record and fail the run when a take was refused, the page faulted or nothing was filmed. */
    async finish() {
      const refused = takes.filter(t => t.refused.length)
      await writeFile(join(out, 'stage.json'), JSON.stringify({ taken: takes.length - refused.length, refused: refused.length, faults: page.faults ?? [], takes }, null, 1))
      console.log(`STAGE ${takes.length - refused.length} taken, ${refused.length} refused, ${page.faults?.length ?? 0} page faults`)
      if (refused.length || !takes.length) throw new Error(`refused: ${refused.map(t => t.file).join(', ') || 'nothing was filmed'}`)
      if (page.faults?.length) throw new Error(`page faults: ${page.faults[0]}`)
    },
  }
}
