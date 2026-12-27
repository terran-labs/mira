/**
 * Meadow outcrop captures (#1033): the owner's rock and four more of its kind, from driving distance
 * and close, by day and in the Buggy's headlights. A capture for review, not a check.
 *
 *   MIRA_ROOM_PORT=8841 tools/heavy.sh node tools/meadow-outcrop-shots.mjs /tmp/out \
 *     [--seeds=853714,349433] [--sizes=desktop,phone] [--hours=10.5,2.37] \
 *     [--port=5233] [--url=http://127.0.0.1:5233/] [--revision=1]
 *
 * With --revision it enters that Alpine revision (1 is the first basin world), leaves out the
 * owner's pose, which belongs to today's ground, and takes one hillside shelf (archetype 2) and one
 * of the taller kind that stands alone (archetype 3), both chosen from the anchors and not from how
 * they are seated, so an older checkout frames the same two.
 *
 * With --url it uses a dev server that is already running and starts none of its own. It imports
 * the game's own modules in the page, so it needs a dev server of the checkout, not a built site.
 *
 * It runs unchanged on any checkout, so the same poses can be taken before and after a change:
 * the outcrops are picked from the world's own anchors (plantAlpineOutcroppings), which a change to
 * how an outcrop is drawn does not move. The before of a pair is this tool on the older checkout.
 *
 * The owner's pose, 24 December 2026, seed 853714: Buggy at (-781.1, 23.4, 367.2), camera at
 * (-790.1, 24.1, 365.9), local solar hour 2.37, High. His Diagnostics panel read "Yaw / pitch
 * (rad): -1.41 / 2.57", which is the camera's rotation.y and rotation.x in three's default XYZ
 * order (Shell.ts), not a heading and a tilt. For a camera with no roll those two numbers mean a
 * heading of -1.71 rad and 5 degrees up: straight over the Buggy, as a chase camera looks. The
 * take uses that direction and the chase camera's own field of view. His rock is the outcrop
 * anchored at (-760.5, 366.1). The same pose is taken at each hour given. An outcrop's drive pose is 40 m off by
 * day and, at a night hour, 24 m off with the Buggy 14 m from the rock so its lamps reach it.
 * Desktop 1280 x 720 at level 3 (High, where the headlights first light the ground), phone
 * 915 x 412 at level 2 with the phone's own quality profile. The phone has no headlights at its
 * level, so it takes the day hours only. WebGPU. The whole job has a deadline.
 *
 * The Buggy is placed, braked and left for 240 ticks before every frame, so it is at rest on its
 * suspension with its lamps settled when the frame is taken.
 *
 * The sky is held for where each camera stands, after the pose is set, and a take whose sun is on
 * the wrong side of the horizon for its hour throws. The first run of this tool (24 December 2026)
 * set the hour before the pose and gave daylight frames named for night.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira-1033/frames', ...flags] = process.argv.slice(2)
const opt = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const seeds = opt('seeds', '853714,349433').split(',').map(Number)
const sizes = opt('sizes', 'desktop,phone').split(',')
const hours = opt('hours', '10.5,2.37').split(',').map(Number)
const port = Number(opt('port', '5233'))
const VIEW = { desktop: { width: 1280, height: 720, level: 3 }, phone: { width: 915, height: 412, level: 2 } }
// A narrow window is not a phone: src/core/device.ts classes a page as a phone by its user agent alone.
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const givenUrl = opt('url', '')
const revision = opt('revision', '')
/** A night hour: the sun is down and the headlights are what lights the rock. */
const isNight = hour => hour < 5 || hour > 20
const OWNER = { seed: 853714, buggy: [-781.1, 23.4, 367.2], eye: [-790.1, 24.1, 365.9], rock: [-760.5, 366.1], euler: { y: -1.41, x: 2.57 } }
/**
 * The way a camera with no roll looks, from the rotation.y and rotation.x its XYZ Euler angles show.
 * With heading h and tilt t (R = Ry(h) Rx(t)): sin(y) = sin(h) cos(t) and tan(x) = sin(t) / (cos(h) cos(t)).
 */
const forwardOf = ({ x, y }) => {
  let tilt = 0, heading = 0
  for (let pass = 0; pass < 20; pass++) {
    const sine = Math.max(-1, Math.min(1, Math.sin(y) / Math.cos(tilt)))
    // rotation.x beyond a quarter turn means the camera faces the far half of the circle.
    heading = Math.abs(x) > Math.PI / 2 ? Math.sign(sine || 1) * Math.PI - Math.asin(sine) : Math.asin(sine)
    tilt = Math.atan(Math.tan(x) * Math.cos(heading))
  }
  return { heading, tilt, forward: [-Math.sin(heading) * Math.cos(tilt), Math.sin(tilt), -Math.cos(heading) * Math.cos(tilt)] }
}
setTimeout(() => { console.log('meadow-outcrop-shots: deadline reached'); process.exit(2) }, 40 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

// A fresh Alpine world (lobby selection) stamps these at creation; a bare world link does not, so
// put them in the world code. Read from the source so the capture never drifts from the game.
const sierraSource = await readFile(new URL('../shared/alpineSierra.ts', import.meta.url), 'utf8')
const sierra = [...sierraSource.matchAll(/'([a-zA-Z]+\.[a-zA-Z]+)':\s*([-0-9.]+)/g)]
  .filter(m => m[1] !== 'sun.timeOfDay').map(m => `${m[1]}=${m[2]}`).join(',')
const world = revision ? sierra.replace(/terrain\.alpineRevision=[0-9]+/, `terrain.alpineRevision=${revision}`) : sierra

let server = null
if (!givenUrl) {
  const { createServer } = await import('vite')
  server = await createServer({ server: { port, host: '127.0.0.1', strictPort: true }, cacheDir: '/tmp/mira-1033/vite-cache', logLevel: 'warn' })
  await server.listen()
}
const base = givenUrl ? givenUrl.replace(/\/*$/, '/') : `http://127.0.0.1:${port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/**
 * Hold the sky at local solar hour `want` where the camera now stands. The hour of a place is the
 * room's hour plus the camera's longitude (Environment.ts), so it is set after the pose, read back
 * after the game has stepped, and corrected until it agrees. Throws when it cannot be reached.
 * The same hold as tools/alpine-landform-shots.mjs (#1009).
 */
const holdLocalHour = async (page, want) => {
  let local = NaN
  for (let pass = 0; pass < 6; pass++) {
    local = await page.evaluate(async () => (await import('/src/world/sky/localHour.ts')).localSolarHour.value)
    const off = ((want - local + 36) % 24) - 12
    if (Math.abs(off) < 0.1) return +local.toFixed(2)
    await page.evaluate(off => {
      const { params } = window.mira
      params.set('sun.timeOfDay', (((Number(params.get('sun.timeOfDay').value) + off) % 24) + 24) % 24)
    }, off)
    await ticks(page, 30)
  }
  throw new Error(`the sky's local hour is ${local}, not ${want}`)
}

const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  /** The height of the sun's direction, as the Diagnostics panel reports it (sunY): above 0 is day. */
  window.sunY = () => {
    const sky = s.game.systems.find(x => x && x.sunDirection && typeof x.sunDirection.y === 'number' && 'hour' in x)
    return sky ? sky.sunDirection.y : NaN
  }
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  /**
   * The meadow outcrops of this world: every drawn piece that stands exactly on a hillside anchor
   * (archetype 2 or 3). The walls surveyed from steep ground stand on a 16 m grid of their own.
   */
  window.meadowOutcrops = async () => {
    const { plantAlpineOutcroppings } = await import('/src/world/terrain/outcropRecipes.ts')
    const { composeBands } = await import('/src/world/terrain/alpineCliffs/bands.ts')
    const { HeightSampler } = await import('/src/world/terrain/sampler.ts')
    const sampler = new HeightSampler(s.terrain.data)
    const anchors = plantAlpineOutcroppings(s.terrain.data, sampler)
    const drawn = composeBands(sampler, anchors)
    const list = []
    const size = s.terrain.data.size
    const wrap = d => d - Math.round(d / size) * size
    anchors.forEach((a, index) => {
      if (a.archetype < 2) return
      // Alone: no cliff anchor overlaps it (the outer slabs of the first basin world's walls are archetype 3 too).
      const alone = !anchors.some(w => w.archetype < 2 && Math.hypot(wrap(a.x - w.x), wrap(a.z - w.z)) < a.radius + w.radius)
      const piece = drawn.find(p => p.x === a.x && p.z === a.z)
      // The pose is planned from the anchor's own widths, which no change to the seat moves, so a
      // before and an after of one outcrop are taken from the same spot. What was drawn is reported beside it.
      if (piece) list.push({ index, x: a.x, z: a.z, archetype: a.archetype, alone, sx: a.sx, sz: a.sz, drawn: { sx: piece.sx, sy: piece.sy, sz: piece.sz, y: piece.y, top: piece.topY }, knob: piece.variant ?? 0 })
    })
    return { total: drawn.length, anchors: anchors.length, list }
  }
  /** The chase camera's own field of view, which is what a player's screenshot was taken with. */
  window.chaseFov = async () => (await import('/src/core/ChaseCamera.ts')).camFov.value
  /** Stand the Buggy at `at`, nose toward `toward`, braked. Its forward is -Z, so heading h faces (-sin h, -cos h). */
  window.park = (at, toward) => {
    const y = s.terrain.heightAt(at[0], at[1]) + 1
    s.player.teleport(new V(at[0], y, at[1]), Math.atan2(-(toward[0] - at[0]), -(toward[1] - at[1])))
    s.game.input.external.brakes = true
  }
  window.look = (eye, target, fov) => {
    const ground = s.terrain.heightAt(eye[0], eye[2])
    const e = new V(eye[0], Math.max(eye[1], ground + 1.2), eye[2])
    s.camera.setCinematicPose(e, new V(target[0], target[1], target[2]), fov)
    return { eye: [e.x, e.y, e.z].map(v => +v.toFixed(1)), target: target.map(v => +v.toFixed(1)) }
  }
  /** A pose looking at an outcrop from `range` metres off its downhill edge, a little to one side, with the Buggy beside the eye. */
  window.planOutcrop = async (site, range, lead) => {
    const { TREE_STRIDE } = await import('/src/world/terrain/forest.ts')
    const t = s.terrain, d = 6, trees = t.data.trees
    const gx = (t.heightAt(site.x + d, site.z) - t.heightAt(site.x - d, site.z)) / (2 * d)
    const gz = (t.heightAt(site.x, site.z + d) - t.heightAt(site.x, site.z - d)) / (2 * d)
    const g = Math.hypot(gx, gz) || 1
    const downhill = Math.atan2(-gx / g, -gz / g)
    const reach = Math.max(site.sx, site.sz) + range
    const rockY = t.heightAt(site.x, site.z)
    /** Trees that stand within 4 m of the eye or the Buggy, or within 2.5 m of the sight line. */
    const blocked = (ex, ez, buggy) => {
      let n = 0
      const lx = site.x - ex, lz = site.z - ez, l2 = lx * lx + lz * lz
      for (let i = 0; i < trees.length; i += TREE_STRIDE) {
        const x = trees[i], z = trees[i + 2]
        if (Math.abs(x - ex) > reach + 8 || Math.abs(z - ez) > reach + 8) continue
        const along = Math.max(0, Math.min(0.85, ((x - ex) * lx + (z - ez) * lz) / l2))
        if (Math.hypot(x - ex, z - ez) < 4 || Math.hypot(x - buggy[0], z - buggy[1]) < 4
          || Math.hypot(x - ex - lx * along, z - ez - lz * along) < 2.5) n++
      }
      return n
    }
    // Downhill, turned 35 degrees so the face and one flank both show; other turns when a tree is in the way.
    let best = null
    for (const turn of [0.61, -0.61, 0.25, -0.25, 1, -1, 0]) {
      const a = downhill + turn
      const ex = site.x + Math.sin(a) * reach, ez = site.z + Math.cos(a) * reach
      // The Buggy stands ahead of the eye and to its right, nose on the rock, so its lamps light the face.
      const fx = (site.x - ex) / reach, fz = (site.z - ez) / reach
      const ahead = lead ?? Math.min(6, range * 0.4)
      const buggy = [ex + fx * ahead - fz * 3.2, ez + fz * ahead + fx * 3.2]
      const count = blocked(ex, ez, buggy)
      if (!best || count < best.trees) best = { eye: [ex, t.heightAt(ex, ez) + 1.8, ez], target: [site.x, rockY + 1.5, site.z], buggy, rock: [site.x, site.z], fov: 58, turn, trees: count }
      if (count === 0) break
    }
    return best
  }
}

/** On the owner's seed, the two outcrops the standing rule changed most: the low slab on a moderate slope and the widest one on the gentlest site. */
const FRAMED = { 853714: [[851.9, -643.0], [-558.8, 846.9]] }
/** Two outcrops a seed is judged by: the ones named above, else the first two anchors in planting order that stand 250 m apart. */
const pick = (list, seed) => {
  if (revision) {
    const shelf = list.find(s => s.archetype === 2)
    const far = s => !shelf || Math.hypot(s.x - shelf.x, s.z - shelf.z) >= 250
    const second = list.find(s => s.archetype === 3 && s.alone && far(s)) ?? list.find(s => s.archetype === 2 && s !== shelf && far(s))
    return [shelf, second].filter(Boolean)
  }
  if (FRAMED[seed]) {
    return FRAMED[seed].map(([x, z]) => {
      const site = list.find(s => Math.hypot(s.x - x, s.z - z) < 2)
      if (!site) throw new Error(`seed ${seed} has no meadow outcrop at ${x}, ${z}`)
      return site
    })
  }
  const chosen = []
  for (const site of list) {
    if (seed === OWNER.seed && Math.hypot(site.x - OWNER.rock[0], site.z - OWNER.rock[1]) < 250) continue
    if (chosen.some(c => Math.hypot(site.x - c.x, site.z - c.z) < 250)) continue
    chosen.push(site)
    if (chosen.length === 2) break
  }
  return chosen
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const seed of seeds) for (const size of sizes) {
    const view = VIEW[size]
    const context = await browser.newContext(size === 'phone'
      ? { viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_UA }
      : { viewport: { width: view.width, height: view.height }, deviceScaleFactor: 1 })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    const room = `rock1033-${seed}-${size}-${Date.now().toString(36)}`
    await page.goto(`${base}?world=alpine.${seed}~${world}&autoplay=1&vehicle=buggy&daydream=0&gfx=${view.level}&room=${room}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    // The entry's materialisation owns the vehicle until it ends and undoes a teleport made before
    // then: the first frame of every page had the Buggy on its pad, out of the picture.
    await ticks(page, 30)
    await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.player.object.visible, null, { timeout: 120000 })
    // A phone take that is not on the phone's quality profile is a desktop frame at phone size: refuse it.
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (size === 'phone' && profile !== 'mobile') throw new Error(`phone take resolved the '${profile}' quality profile, not 'mobile'`)
    await page.evaluate(helpers)
    await page.evaluate(({ level }) => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      game.quality.setLevel(level)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      // Hold the clock. Each take then sets the hour for where its camera stands.
      params.set('sun.dayLength', 0)
      window.hideUi()
    }, { level: view.level })
    const outcrops = await page.evaluate(() => window.meadowOutcrops())
    const settings = await page.evaluate(() => {
      const d = window.mira.terrain.data
      return { revision: d.settings.alpineRevision ?? 0, geomorph: d.settings.alpineGeomorph ?? 0, backend: window.mira.game.backend }
    })
    console.log(JSON.stringify({ seed, size, profile, settings, drawn: outcrops.total, anchors: outcrops.anchors, meadow: outcrops.list.length, knobs: outcrops.list.filter(o => o.knob).length }))

    /** [name, pose] where a pose has eye, target, buggy (x, z), rock (x, z) and fov. */
    const poses = []
    if (seed === OWNER.seed && !revision) {
      const [bx, , bz] = OWNER.buggy, [ex, ey, ez] = OWNER.eye
      const { forward, heading, tilt } = forwardOf(OWNER.euler)
      const fov = await page.evaluate(() => window.chaseFov())
      console.log(JSON.stringify({ owner: { heading: +heading.toFixed(3), tiltDegrees: +(tilt * 180 / Math.PI).toFixed(1), forward: forward.map(n => +n.toFixed(3)), fov } }))
      // The Buggy's nose is on the line from the camera through it, as a chase camera has it.
      poses.push(['owner', { eye: OWNER.eye, target: [ex + forward[0] * 30, ey + forward[1] * 30, ez + forward[2] * 30], buggy: [bx, bz], rock: [bx + (bx - ex), bz + (bz - ez)], fov }])
    }
    const chosen = pick(outcrops.list, seed)
    for (const [k, site] of chosen.entries()) {
      for (const [name, range] of [['drive', 40], ['close', 10]]) {
        // At 40 m the lamps light grass a few metres out and the rock stands in moonlight, which
        // says nothing about headlights. The night take of the drive pose stands the Buggy 14 m
        // off the rock, nose on it, with the eye 10 m behind.
        const night = name === 'drive' ? await page.evaluate(site => window.planOutcrop(site, 24, 10), site) : null
        poses.push([`rock${k + 1}-${name}`, await page.evaluate(({ site, range }) => window.planOutcrop(site, range), { site, range }), site, night])
      }
    }

    for (const hour of hours) {
      if (size === 'phone' && isNight(hour)) continue
      for (const [name, day, site, night] of poses) {
        const p = isNight(hour) && night ? night : day
        await page.evaluate(p => window.park(p.buggy, p.rock), p)
        // The Buggy drops a metre onto its suspension and comes to rest before the camera moves.
        await ticks(page, 180)
        const pose = await page.evaluate(p => window.look(p.eye, p.target, p.fov), p)
        // The camera eases to its pose, then the sky is set for where it stands, the ground refines
        // round it and the exposure settles.
        await ticks(page, 30)
        const local = await holdLocalHour(page, hour)
        await ticks(page, 240)
        // The sky that was drawn, not the hour that was asked: the take fails on a wrong one.
        const sunY = await page.evaluate(() => window.sunY())
        if (!Number.isFinite(sunY) || (isNight(hour) ? sunY > -0.05 : sunY < 0.05)) {
          throw new Error(`${name} at hour ${hour}: the sun stands at y ${sunY}, which is not ${isNight(hour) ? 'night' : 'day'}`)
        }
        const file = `${name}-seed${seed}-${size}-h${hour}.png`
        // Anything the interface has shown since entry (a tool list, a hint) is hidden again.
        await page.evaluate(() => window.hideUi())
        await page.screenshot({ path: `${out}/${file}` })
        const state = await page.evaluate(p => {
          const s = window.mira, v = s.player.body.linvel(), at = s.player.object.position
          // How far the Buggy's nose is from pointing at the rock, in degrees: a large angle means it slid or was knocked round.
          const q = s.player.object.quaternion, nose = at.clone().set(0, 0, -1).applyQuaternion(q)
          const tx = p.rock[0] - at.x, tz = p.rock[1] - at.z, tl = Math.hypot(tx, tz) || 1
          const off = Math.acos(Math.max(-1, Math.min(1, (nose.x * tx + nose.z * tz) / (tl * (Math.hypot(nose.x, nose.z) || 1))))) * 180 / Math.PI
          return { level: s.game.quality.governor.level, speed: +Math.hypot(v.x, v.y, v.z).toFixed(3), buggy: [at.x, at.y, at.z].map(n => +n.toFixed(1)), noseOffRock: +off.toFixed(0) }
        }, p)
        const row = { file, seed, size, hour, localHour: local, sunY: +sunY.toFixed(3), profile, settings, pose, site: site ?? null, ...state, errors: errors.splice(0) }
        // A Buggy that is not where it was parked is a frame without its Buggy, or with one that slid.
        const strayed = Math.hypot(state.buggy[0] - p.buggy[0], state.buggy[2] - p.buggy[1])
        if (strayed > 8) row.errors.push(`the Buggy is ${strayed.toFixed(0)} m from where it was parked`)
        report.push(row)
        console.log(JSON.stringify(row))
      }
    }
    await context.close()
  }
} finally {
  await browser.close()
  if (server) await server.close()
}
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
console.log(`meadow-outcrop-shots: ${report.length} frames, ${report.filter(r => r.errors.length).length} with errors`)
