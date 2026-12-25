/**
 * Redwood grove captures (#1044): the same eyes on a grove before and after redwoods are drawn,
 * with what each frame costs to draw. A capture for review, not a check.
 *
 *   node tools/redwood-grove-shots.mjs <outDir> --seed=894493 --grove=-440,-552 [--desktop|--phone]
 *     [--gfx=3] [--tag=name] [--shots=pad,road,wide] [--hour=14]
 *
 * `--grove` is the grove's centre from the forest map (tools/forest-kinds-map.ts). Every pose is
 * found from the pad, the roads and the heights, which a build without redwoods shares, so the
 * same command on an older commit gives the matching frame:
 *  - pad: behind and beside the vehicle on the pad nearest the grove, eye 2.4 m up, looking
 *    down the road into the grove.
 *  - road: on the road where it comes nearest the pad on the grove's side, eye 2.2 m up, looking
 *    along the road into the grove.
 *  - wide: 60 m up and 190 m back toward the pad, the whole grove in frame.
 * Serves this checkout itself and stops it when done (or uses $NEXUS_URL). Writes report-<size>-<tag>.json: per frame
 * the level, draw calls, triangles, each conifer mesh's drawn count, and the console's errors.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira-1044-grove', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const seed = flag('seed', '894493')
const grove = flag('grove', '-440,-552').split(',').map(Number)
const gfx = Number(flag('gfx', '3'))
const tag = flag('tag', 'run')
const hour = Number(flag('hour', '14'))
const shots = flag('shots', 'pad,road,wide').split(',')
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
const PINNED_NOW = Date.UTC(2026, 11, 22, 20, 0, 0)
// The whole job is bounded: a hung page must not hold a slot.
setTimeout(() => { console.log('redwood-grove-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

// On Nexus the capture runner serves the worktree and gives its address; elsewhere serve it here.
let server = null
if (!process.env.NEXUS_URL) {
  const { createServer } = await import('vite')
  // Its own cache folder: a worktree that shares node_modules must not rewrite another server's.
  server = await createServer({ cacheDir: `/tmp/mira-1044-vite-${process.cwd().split('/').pop()}-${tag}`, server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn' })
  await server.listen()
}
// Read at each use: a first start can restart the server (generated files its config reads) on a new port.
const base = () => process.env.NEXUS_URL ?? `http://127.0.0.1:${server.httpServer.address().port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 240000 })
}

const helpers = ([gx, gz]) => {
  const s = window.mira, V = s.game.camera.position.constructor, d = s.terrain.data
  const h = (x, z) => s.terrain.heightAt(x, z)
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  const pad = d.layout.spawns.reduce((best, p) => Math.hypot(p.x - gx, p.z - gz) < Math.hypot(best.x - gx, best.z - gz) ? p : best)
  const toGrove = Math.hypot(gx - pad.x, gz - pad.z)
  const ux = (gx - pad.x) / toGrove, uz = (gz - pad.z) / toGrove
  // The road point nearest the pad among those on the grove's side of it, and the road's way there.
  let spot = null
  for (const road of d.roads) {
    const pts = road.points
    for (let i = 3; i < pts.length - 3; i++) {
      const p = pts[i]
      const along = (p.x - pad.x) * ux + (p.z - pad.z) * uz
      if (along < 12 || Math.hypot(p.x - gx, p.z - gz) > toGrove) continue
      const from = Math.hypot(p.x - pad.x, p.z - pad.z)
      if (spot && from >= spot.from) continue
      const a = pts[i - 3], b = pts[i + 3], len = Math.hypot(b.x - a.x, b.z - a.z) || 1
      let dx = (b.x - a.x) / len, dz = (b.z - a.z) / len
      if (dx * ux + dz * uz < 0) { dx = -dx; dz = -dz }
      spot = { x: p.x, z: p.z, dx, dz, from }
    }
  }
  window.groveInfo = { pad: [pad.x, pad.z].map(Math.round), padToGrove: Math.round(toGrove), roadSpot: spot && [spot.x, spot.z].map(Math.round), roadFromPad: spot && Math.round(spot.from) }
  window.poses = {
    pad: () => {
      // Behind and beside the vehicle on the pad, so it gives the scale without filling the frame.
      const ex = pad.x - ux * 11 - uz * 4.5, ez = pad.z - uz * 11 + ux * 4.5
      const to = spot ?? { x: gx, z: gz, dx: ux, dz: uz }
      const lx = to.x + to.dx * 40, lz = to.z + to.dz * 40
      return { eye: new V(ex, h(ex, ez) + 2.4, ez), look: new V(lx, h(lx, lz) + 14, lz), fov: 62 }
    },
    road: () => {
      if (!spot) return window.poses.pad()
      const ex = spot.x - spot.dx * 10, ez = spot.z - spot.dz * 10
      const lx = spot.x + spot.dx * 40, lz = spot.z + spot.dz * 40
      return { eye: new V(ex, h(ex, ez) + 2.2, ez), look: new V(lx, h(lx, lz) + 9, lz), fov: 62 }
    },
    wide: () => {
      const ex = gx - ux * 190, ez = gz - uz * 190
      return { eye: new V(ex, Math.max(h(ex, ez), h(gx, gz)) + 60, ez), look: new V(gx, h(gx, gz) + 22, gz), fov: 55 }
    },
    // The grove's old stump from the clearest side, with the buggy parked beside it for scale. It is
    // moved there here and rests, brakes on, through the settle before the frame is taken.
    stump: () => {
      const o = nearestOf(17)
      if (!o) return window.poses.road()
      const v = clearSide(o.x, o.z, 15)
      const px = o.x - v.z * 6.5 + v.x * 1.5, pz = o.z + v.x * 6.5 + v.z * 1.5
      s.player.teleport(new V(px, h(px, pz) + 0.9, pz), Math.atan2(v.z, -v.x))
      const ex = o.x + v.x * 15, ez = o.z + v.z * 15
      return { eye: new V(ex, h(ex, ez) + 2.4, ez), look: new V(o.x - v.z * 2.5, h(o.x, o.z) + 2.2, o.z + v.x * 2.5), fov: 55 }
    },
    // The grove's fallen log, seen across its length from the clearest side.
    log: () => {
      const o = nearestOf(16)
      if (!o) return window.poses.road()
      const v = clearSide(o.x, o.z, 17)
      const ex = o.x + v.x * 17, ez = o.z + v.z * 17
      return { eye: new V(ex, h(ex, ez) + 2.4, ez), look: new V(o.x, h(o.x, o.z) + 1.2, o.z), fov: 58 }
    },
  }
  /** The tree of a species (forest.ts SPECIES) nearest the grove's centre. */
  const nearestOf = kind => {
    let best = null
    for (let i = 0; i < d.trees.length; i += 5) {
      if (d.trees[i + 4] !== kind) continue
      const from = Math.hypot(d.trees[i] - gx, d.trees[i + 2] - gz)
      if (!best || from < best.from) best = { x: d.trees[i], z: d.trees[i + 2], from }
    }
    return best
  }
  /** The level direction from (x, z) along which a camera `range` metres off sees it past the fewest trunks. */
  const clearSide = (x, z, range) => {
    let best = null
    for (let k = 0; k < 16; k++) {
      const vx = Math.cos(k * Math.PI / 8), vz = Math.sin(k * Math.PI / 8)
      let room = Infinity
      for (let i = 0; i < d.trees.length; i += 5) {
        if (d.trees[i + 4] !== 10 && d.trees[i + 4] !== 11) continue
        for (const t of [0.35, 0.7, 1, 1.25]) {
          room = Math.min(room, Math.hypot(d.trees[i] - x - vx * range * t, d.trees[i + 2] - z - vz * range * t) - 3.2 * d.trees[i + 3])
        }
      }
      // Level ground between the eye and the subject, too.
      room -= Math.abs(h(x + vx * range, z + vz * range) - h(x, z))
      if (!best || room > best.room) best = { x: vx, z: vz, room }
    }
    return best
  }
  /** What the frame drew: the game's own counters and each conifer mesh's live count. */
  window.drawn = () => {
    const m = s.game.performance, conifers = {}, ferns = { triangles: 0 }
    let impostors = 0
    s.game.scene.traverse(o => {
      if (o.name?.startsWith('Conifer ') && o.isInstancedMesh && o.visible && o.count) conifers[o.name.slice(8)] = o.count
      if (o.name === 'Conifer impostors') impostors = o.geometry.instanceCount
      if (o.name?.startsWith('Grove fern ') && o.isInstancedMesh && o.visible && o.count) {
        ferns[o.name.slice(11)] = o.count
        ferns.triangles += o.count * o.geometry.getAttribute('position').count / 3
      }
    })
    const species = {}
    for (let i = 4; i < d.trees.length; i += 5) species[d.trees[i]] = (species[d.trees[i]] ?? 0) + 1
    // Redwoods changing form: in a handover band both forms are drawn, the one arriving over the
    // one leaving. Their quads' share of the screen bounds the overdraw that adds.
    const cam = s.game.camera, canvas = s.game.renderer.domElement
    const reach = Number(s.params.get('trees.coniferMidReach')?.value ?? 140), band = 20
    const perMetre = canvas.height / 2 / Math.tan(cam.fov * Math.PI / 360)
    const dir = new V(); cam.getWorldDirection(dir)
    const cosEdge = Math.cos(Math.atan(Math.tan(cam.fov * Math.PI / 360) * Math.hypot(1, cam.aspect)))
    const handover = { trees: 0, quadShare: 0 }
    for (let i = 0; i < d.trees.length; i += 5) {
      const kind = d.trees[i + 4]
      if (kind !== 10 && kind !== 11) continue
      let dx = d.trees[i] - cam.position.x, dz = d.trees[i + 2] - cam.position.z
      dx -= d.size * Math.round(dx / d.size); dz -= d.size * Math.round(dz / d.size)
      const scale = d.trees[i + 3], dy = d.trees[i + 1] + 31 * scale - cam.position.y
      const dist = Math.hypot(dx, d.trees[i + 1] - cam.position.y, dz), toCentre = Math.hypot(dx, dy, dz)
      const bands = kind === 10 && reach < 120 ? [reach, 120] : [reach]
      if (!bands.some(from => dist >= from && dist <= from + band)) continue
      if ((dx * dir.x + dy * dir.y + dz * dir.z) / toCentre < cosEdge) continue
      handover.trees++
      handover.quadShare += Math.min(canvas.height, 62 * scale * perMetre / dist) * Math.min(canvas.width, (kind === 10 ? 19 : 13) * scale * perMetre / dist) / (canvas.width * canvas.height)
    }
    handover.quadShare = +handover.quadShare.toFixed(3)
    return {
      level: s.game.quality.governor?.level, profile: s.params.get('gfx.profile')?.value, backend: s.game.backend, drawCalls: m.drawCalls, triangles: m.triangles,
      midReach: s.params.get('trees.coniferMidReach')?.value, buffer: [s.game.renderer.domElement.width, s.game.renderer.domElement.height],
      conifers, impostors, ferns, trees: d.trees.length / 5, species, handover,
    }
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const v = VIEW[size]
    const context = await browser.newContext({ viewport: v, deviceScaleFactor: size === 'phone' ? 2 : 1, isMobile: size === 'phone', hasTouch: size === 'phone' })
    await context.addInitScript(t => { Date.now = () => t }, PINNED_NOW)
    // Browser emulation reads as a desktop device: a phone frame takes the mobile preset table from
    // the start (gfx.profile 1), so the trees are planted, baked and drawn as a phone does it.
    if (size === 'phone') await context.addInitScript(() => { localStorage.setItem('mira.graphics.profile', '1') })
    const page = await context.newPage()
    const errors = [], notes = []
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
    page.on('console', m => {
      if (m.type() === 'error') { errors.push(m.text()); console.error(m.text()) }
      else if (m.text().startsWith('[conifers]') || m.text().startsWith('[ferns]')) notes.push(m.text())
    })
    const query = `?world=alpine.${seed}~terrain.alpineRevision=2&autoplay=1&vehicle=buggy&daydream=0&gfx=${gfx}&room=grove1044-${size}-${Date.now().toString(36)}`
    for (let attempt = 0; ; attempt++) {
      try { await page.goto(base() + query); break } catch (error) {
        if (attempt >= 4) throw error
        await new Promise(resolve => setTimeout(resolve, 3000))
      }
    }
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 300000 })
    await page.evaluate(helpers, grove)
    await page.evaluate(hour => {
      const { params, game } = window.mira
      game.quality.setAuto?.(false)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('sun.timeOfDay', hour)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      game.input.external.brakes = true
      window.hideUi()
    }, hour)
    const info = await page.evaluate(() => window.groveInfo)
    console.log(JSON.stringify({ size, info, notes }))
    for (const name of shots) {
      const pose = await page.evaluate(name => {
        const p = window.poses[name]()
        window.mira.camera.setCinematicPose(p.eye, p.look, p.fov)
        return { eye: [p.eye.x, p.eye.y, p.eye.z].map(n => +n.toFixed(1)), look: [p.look.x, p.look.y, p.look.z].map(n => +n.toFixed(1)) }
      }, name)
      // The camera eases to its pose, the ground refines round it and the exposure settles.
      await ticks(page, 300)
      const drawn = await page.evaluate(() => window.drawn())
      const file = `${name}-${size}-gfx${gfx}-${tag}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const row = { file, size, seed, ...pose, ...drawn, load: +loadavg()[0].toFixed(1), errors: errors.splice(0) }
      report.push(row)
      console.log(JSON.stringify(row))
    }
    report.push({ size, info, notes })
    await context.close()
  }
} finally {
  await browser.close()
  await server?.close()
}
await writeFile(`${out}/report-${sizes.join('+')}-${tag}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => r.errors?.length)
console.log(`redwood-grove-shots: ${report.filter(r => r.file).length} frames, ${bad.length} with console errors`)
