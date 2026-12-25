/**
 * Issue 1085: where the underwater caustic network lands. A capture for review, not a check.
 *
 *   node tools/caustics-reach-shots.mjs <base url> <out dir> <scene,scene> [--tag=before] [--phone|--desktop] [--level=3]
 *
 * Scenes, each computed from the world's own data so a before and an after stand in the same place:
 *   cave    the shallowest submerged cavern of the first --cave-world that has one (a comma list): from inside looking out
 *           at the mouth with ceiling and floor both in frame, and from outside looking in.
 *   bed     open sea bed on --bed-world (default archipelago.8526): a level bed from above at early
 *           afternoon, and two slopes that lean opposite ways at a low sun, seen across.
 *   deck    the bed under a base's raised road over the sea, on the first --deck-world that has one: where
 *           its shadow falls: from the sunlit bed looking in, from the shade looking out, and from above.
 *   floes   a frozen sea with floes (needs the #1019 line; --floe-world, default glacial.406384): the
 *           owner's pose near 861, 775, about 13 m down, looking up and across at the ice, and the bed
 *           straight under the nearest floe, looking down.
 *   shader  no frames: the generated fragment shader of up to 24 lit materials on --bed-world, on WebGPU
 *           and on WebGL 2 (?webgl=1), counted for texture reads and bindings, to shader-<tag>.json. Run
 *           it on two commits and compare the counts per material to see whether a change added a lookup.
 *
 * The vehicle is a Hovercraft, placed and left to settle before anything is shot. Everything but the
 * canvas is hidden. Each frame's pose, level and world go to trace-<tag>.json beside the frames.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [base = 'http://127.0.0.1:5617/', out = '/tmp/mira-1085/shots', scenesArg = 'cave,bed', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.split('=')[1] ?? fallback
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const tag = flag('tag', 'now'), level = Number(flag('level', 3))
const WORLDS = { cave: flag('cave-world', 'archipelago.406384'), bed: flag('bed-world', 'archipelago.8526'), deck: flag('deck-world', 'archipelago.406384,archipelago.8526,archipelago.4,archipelago.7'), floes: flag('floe-world', 'ice.406384') }
// A narrow window alone runs the desktop's shaders: the game picks its phone profile from these.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 16; Pixel 11 Pro) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36'
const AFTERNOON = 13.5, LOW_SUN = 17.2
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('caustics-reach-shots: deadline reached'); process.exit(2) }, 40 * 60 * 1000).unref()

const trace = []
if (scenesArg.split(',').includes('shader')) {
  const counts = {}
  for (const backend of ['webgpu', 'webgl']) {
    const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
    try {
      const page = await b.newPage({ viewport: { width: 1280, height: 720 } })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.goto(`${base}?autoplay=1&vehicle=hovercraft&world=${flag('shader-world', WORLDS.bed)}&daydream=0&gfx=${level}${backend === 'webgl' ? '&webgl=1' : ''}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 300000 })
      await page.waitForTimeout(4000)
      counts[backend] = await page.evaluate(async () => {
        const s = window.mira, seen = new Map()
        s.game.scene.traverse(o => {
          const m = o.material
          if (!o.isMesh || !m || Array.isArray(m) || !o.visible || seen.has(m.uuid)) return
          // The ones the caustic code is compiled into: lit, opaque or blended, never basic, sprite or additive.
          if (m.isMeshBasicNodeMaterial || m.isSpriteNodeMaterial || m.isPointsNodeMaterial || m.isMeshBasicMaterial || m.blending === 2) return
          seen.set(m.uuid, o)
        })
        const out = {}
        const count = (text, re) => (text.match(re) ?? []).length
        for (const o of [...seen.values()].slice(0, 24)) {
          const key = `${o.name || o.parent?.name || o.type}|${o.material.name || o.material.type}`
          try {
            const sh = await s.game.renderer.debug.getShaderAsync(s.game.scene, s.game.camera, o)
            const f = sh.fragmentShader ?? ''
            out[key] = {
              reads: count(f, /textureSample\w*\(|textureLoad\(|texture(Lod|Grad)?\(|texelFetch\(/g),
              bindings: count(f, /@binding\(|uniform\s+\w*sampler\w*\s/g),
              skyAccess: count(f, /skyAccess\w*\(/g), chars: f.length,
            }
          } catch (e) { out[key] = { error: String(e.message ?? e).slice(0, 120) } }
        }
        return { backend: s.game.renderer.backend?.isWebGPUBackend ? 'webgpu' : 'webgl', materials: out }
      })
      console.log(`shader ${backend}: ${Object.keys(counts[backend].materials).length} materials, drawn on ${counts[backend].backend}`)
    } finally { await b.close() }
  }
  await writeFile(`${out}/shader-${tag}.json`, JSON.stringify(counts, null, 1))
}
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) for (const scene of scenesArg.split(',').filter(x => x !== 'shader')) for (const world of WORLDS[scene].split(',')) {
    if (trace.some(t => t.scene === scene && t.size === size && !t.error)) continue
    const phone = size === 'phone'
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 720 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, ...(phone ? { userAgent: PHONE_AGENT } : {}) })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=hovercraft&world=${world}&daydream=0`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 300000 })
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (profile !== (phone ? 'mobile' : 'desktop')) throw new Error(`${size} came up with the ${profile} profile`)
    const hour = h => page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), h)
    await page.evaluate(() => {
      const s = window.mira
      s.game.quality.setAuto(false)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0)
      s.params.set('weather.storminess', 0)
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    })
    await hour(AFTERNOON)
    const ticks = async n => {
      const from = await page.evaluate(() => window.mira.game.tick)
      await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
    }
    await page.evaluate(l => window.mira.game.quality.setLevel(l), level)
    await page.waitForFunction(l => window.mira.game.quality.governor.level === l && !document.querySelector('.quality-change-veil'), level, { timeout: 120000 })

    // The sun glides to a new hour. A pose worked out from it before it rests differs from run to run.
    await page.waitForFunction(() => {
      const v = window.mira.game.scene.children.find(o => 'sunDirection' in o && 'underwaterTint' in o)?.sunDirection?.value
      if (!v) return false
      const now = [v.x, v.y, v.z], was = window.sunWas
      window.sunWas = now
      return !!was && now.every((n, k) => Math.abs(n - was[k]) < 1e-5)
    }, null, { timeout: 60000, polling: 1000 })

    // Each scene's shots: where the vehicle waits, and the camera's eye and target.
    const shots = await page.evaluate(async ({ scene }) => {
      const s = window.mira, t = s.terrain, data = t.data
      const sea = x => t.liquidLevelAt?.(x.x, x.z) ?? 0
      if (scene === 'cave') {
        const shape = await import('/src/world/terrain/caves/cavernShape.ts')
        const wet = (data.caverns ?? []).filter(c => c.submerged)
        if (!wet.length) return { error: `no submerged cavern on this world (${(data.caverns ?? []).length} caverns)` }
        // The shallowest: its ceiling sits where the network is strongest.
        const depth = c => (t.liquidLevelAt?.(c.x, c.z) ?? 0) - c.y
        const c = wet.sort((a, b) => depth(a) - depth(b))[0]
        // Past 30 m there is no caustic light at all, and from 12 m it thins: a cave that deep shows nothing either way.
        // Sea caves are cut deep (seaCaveLayout.ts: floors 10 to 45 m down, and of seven worlds looked at on
        // 24 December 2026 none had one above 28 m), so the shallowest is shot as it is, with its depth in the note.
        if (depth(c) - c.tunnelHeight > 26) return { error: `submerged caverns are too deep for caustics: floors ${wet.map(w => depth(w).toFixed(1)).join(', ')} m down` }
        // A tide grotto is half under water: its floor is a few metres down and its mouth opens on the sea,
        // so the network on its floor shows how far in the light is let reach.
        const g = (data.caverns ?? []).find(q => q.coastalGrotto)
        const gAt = (along, lift) => {
          const w = shape.toWorld(g, along, shape.centreline(g, along), { x: 0, z: 0 })
          return { x: w.x, y: shape.floorAt(g, along) + lift, z: w.z }
        }
        const grotto = g ? [
          { name: 'grotto-looking-in', eye: gAt(-g.apron - 4, 2.4), target: gAt(g.portal + 10, 0.4), fov: 72, at: gAt(-g.apron - 12, 3) },
          { name: 'grotto-looking-out', eye: gAt(Math.min(g.length * 0.6, g.portal + 14), 2.6), target: gAt(-g.apron, 0.3), fov: 78, at: gAt(-g.apron - 12, 3) },
        ] : []
        const at = (along, lift) => {
          const w = shape.toWorld(c, along, shape.centreline(c, along), { x: 0, z: 0 })
          return { x: w.x, y: shape.floorAt(c, along) + lift, z: w.z }
        }
        const inside = Math.min(c.length * 0.5, c.portal + 9)
        return {
          note: { caverns: wet.length, floorDepth: +depth(c).toFixed(1), ceilingDepth: +(depth(c) - c.tunnelHeight).toFixed(1), portal: c.portal, length: c.length, grotto: g ? { floorDepth: +depth(g).toFixed(1), portal: g.portal, length: g.length } : null },
          vehicle: at(-c.apron - 14, 3),
          shots: [
            { name: 'cave-looking-out', eye: at(inside, c.tunnelHeight * 0.42), target: at(-c.apron - 6, c.tunnelHeight * 0.5), fov: 78 },
            { name: 'cave-looking-in', eye: at(-c.apron - 5, c.tunnelHeight * 0.45), target: at(c.portal + 8, c.tunnelHeight * 0.5), fov: 70 },
            ...grotto,
          ],
        }
      }
      if (scene === 'bed') {
        const p0 = s.player.body.translation()
        const bedAt = (x, z) => ({ h: t.heightAt(x, z), gx: (t.heightAt(x + 2, z) - t.heightAt(x - 2, z)) / 4, gz: (t.heightAt(x, z + 2) - t.heightAt(x, z - 2)) / 4 })
        let level = null, east = null, west = null
        const half = data.size / 2, onTile = v => v - data.size * Math.floor((v + half) / data.size)
        for (let r = 20; r < 900 && !(level && east && west); r += 12) for (let a = 0; a < 6.28; a += 12 / r) {
          // On the world's own tile: a point past its edge is the same ground, but the vehicle and the drawn terrain are on the tile.
          const x = onTile(p0.x + Math.cos(a) * r), z = onTile(p0.z + Math.sin(a) * r), b = bedAt(x, z), d = sea({ x, z }) - b.h
          if (Math.abs(x) > half - 40 || Math.abs(z) > half - 40) continue
          if (d < 3 || d > 6) continue
          const slope = Math.hypot(b.gx, b.gz)
          if (!level && slope < 0.05) level = { x, z, y: b.h }
          // A bed that still faces up but leans: 20 to 35 degrees, falling east or falling west.
          if (slope > 0.36 && slope < 0.7 && Math.abs(b.gx) > Math.abs(b.gz) * 2) {
            if (b.gx < 0 && !east) east = { x, z, y: b.h, gx: b.gx, gz: b.gz }
            if (b.gx > 0 && !west) west = { x, z, y: b.h, gx: b.gx, gz: b.gz }
          }
        }
        if (!level) return { error: 'no level bed 3 to 6 m down within 900 m' }
        const across = (q, name) => q && { name, low: true, eye: { x: q.x, y: q.y + 2.2, z: q.z + 9 }, target: { x: q.x, y: q.y + 0.2, z: q.z }, fov: 62, lean: [+q.gx.toFixed(2), +q.gz.toFixed(2)] }
        return {
          vehicle: { x: level.x + 14, y: sea({ x: level.x + 14, z: level.z + 14 }) + 0.4, z: level.z + 14 }, loose: true,
          shots: [
            { name: 'bed-level-from-above', eye: { x: level.x, y: level.y + 3, z: level.z + 4.5 }, target: { x: level.x, y: level.y, z: level.z }, fov: 62 },
            across(east, 'bed-slope-falling-east-low-sun'), across(west, 'bed-slope-falling-west-low-sun'),
          ].filter(Boolean),
        }
      }
      if (scene === 'deck') {
        // Raised roads stand high, so their shade lies well to the side of them. Find where each one's shadow
        // meets the bed, and take the deepest such place 2.5 to 9 m down.
        const sky = s.game.scene.children.find(o => 'sunDirection' in o && 'underwaterTint' in o)
        const sun = sky.sunDirection.value, wide = Math.hypot(sun.x, sun.z) * 0.75, bend = 0.75 / Math.sqrt(1 - wide * wide)
        let best = null
        for (const b of data.spaceBases ?? []) for (const q of b.plan?.primitives ?? []) {
          if (q.kind !== 'ramp') continue
          for (let i = 1; i < q.points.length; i++) {
            const m = q.points[i - 1].map((v, k) => (v + q.points[i][k]) / 2), c = Math.cos(b.yaw), n = Math.sin(b.yaw)
            const at = (x, z) => ({ x: b.x + x * c + z * n, z: b.z - x * n + z * c })
            const road = at(m[0], m[2]), top = sea(road), under = b.y + m[1] - q.thickness - top
            if (under < 1) continue
            const enter = { x: road.x - sun.x / sun.y * under, z: road.z - sun.z / sun.y * under }
            const p = { ...enter }
            for (let k = 0; k < 4; k++) { const deep = top - t.heightAt(p.x, p.z); p.x = enter.x - sun.x * bend * deep; p.z = enter.z - sun.z * bend * deep }
            const bed = t.heightAt(p.x, p.z), d = top - bed, dx = q.points[i][0] - q.points[i - 1][0], dz = q.points[i][2] - q.points[i - 1][2], l = Math.hypot(dx, dz)
            if (d < 2.5 || d > 9 || (best && best.d >= d)) continue
            const side = at(m[0] - dz / l, m[2] + dx / l), along = at(m[0] + dx / l, m[2] + dz / l)
            best = { ...p, bed, d, top, under, w: q.halfWidth, off: Math.hypot(p.x - road.x, p.z - road.z), sx: side.x - road.x, sz: side.z - road.z, ax: along.x - road.x, az: along.z - road.z }
          }
        }
        if (!best) return { error: `no road's shadow on a bed 2.5 to 9 m deep (${(data.spaceBases ?? []).length} bases)` }
        const o = best, at = (side, along, y) => ({ x: o.x + o.sx * side + o.ax * along, y, z: o.z + o.sz * side + o.az * along }), lens = o.top - 1.2
        return {
          note: { depth: +o.d.toFixed(1), roadOverSea: +o.under.toFixed(1), shadowToTheSide: +o.off.toFixed(1), halfWidth: o.w, sun: [sun.x, sun.y, sun.z].map(v => +v.toFixed(2)) },
          vehicle: at(40, 0, o.top + 0.5), loose: true,
          shots: [
            { name: 'deck-shade-from-the-sun', eye: at(o.w + 5, -2, lens), target: at(o.w - 2, 0, o.bed), fov: 74 },
            { name: 'deck-shade-from-inside', eye: at(0, -2, lens), target: at(-o.w - 1, 0, o.bed), fov: 74 },
            { name: 'deck-shade-from-above', eye: at(o.w + 12, -14, o.top + 11), target: at(-2, 0, o.bed), fov: 62 },
          ],
        }
      }
      // floes: the owner's pose, then the bed under the floe nearest it.
      const mount = await import('/src/world/terrain/floes/mount.ts').catch(() => null)
      const view = mount?.activeFloeView?.()
      if (!view) return { error: 'no floes on this build or world' }
      const V0 = { x: 861, z: 775 }
      let best = -1, bestD = Infinity
      for (let i = 0; i < view.count; i++) { const d = Math.hypot(view.x[i] - V0.x, view.z[i] - V0.z) - view.radius[i]; if (d < bestD) { bestD = d; best = i } }
      const f = { x: view.x[best], z: view.z[best], r: view.radius[best] }, level = sea(V0), bed = t.heightAt(f.x, f.z)
      const toFloe = Math.atan2(f.z - V0.z, f.x - V0.x)
      return {
        note: { floes: view.count, nearest: [+f.x.toFixed(1), +f.z.toFixed(1), +f.r.toFixed(1)], rimFromPose: +bestD.toFixed(1), sea: +level.toFixed(2), bedUnderFloe: +bed.toFixed(1) },
        vehicle: { x: V0.x, y: level - 13, z: V0.z },
        shots: [
          { name: 'floe-from-below', behind: 7, eye: { x: V0.x - Math.cos(toFloe) * 7, y: level - 12.2, z: V0.z - Math.sin(toFloe) * 7 }, target: { x: f.x - Math.cos(toFloe) * f.r * 0.4, y: level - 2.5, z: f.z - Math.sin(toFloe) * f.r * 0.4 }, fov: 70 },
          { name: 'bed-under-floe', eye: { x: f.x + f.r * 1.15, y: Math.min(level - 4, bed + 7), z: f.z }, target: { x: f.x + f.r * 0.2, y: bed, z: f.z }, fov: 70 },
        ],
      }
    }, { scene })
    if (shots.error) { console.log(`${scene} ${world} ${size}: ${shots.error}`); trace.push({ tag, scene, world, size, error: shots.error }); await page.close(); continue }
    console.log(`${scene} ${size}: ${JSON.stringify(shots.note ?? {})}`)

    // Place and settle. A teleport issued while the world is still seating the player can be undone,
    // so place again until it holds.
    let placed = false
    for (let attempt = 0; attempt < 5 && !placed; attempt++) {
      await page.evaluate(v => { const s = window.mira, V = s.game.camera.position.constructor; s.player.teleport(new V(v.x, v.y, v.z), 0) }, shots.vehicle)
      await ticks(240)
      placed = await page.evaluate(v => { const p = window.mira.player.body.translation(); return Math.hypot(p.x - v.x, p.z - v.z) < 12 }, shots.vehicle)
    }
    const off = await page.evaluate(v => { const p = window.mira.player.body.translation(); return +Math.hypot(p.x - v.x, p.z - v.z).toFixed(1) }, shots.vehicle)
    // The open bed is shot with nothing but the bed in frame: there the vehicle only has to be near.
    if (!placed && !(shots.loose && off < 400)) { console.log(`${scene} ${size}: placement did not hold, ${off} m off`); trace.push({ tag, scene, world, size, error: `placement did not hold, ${off} m off` }); await page.close(); continue }
    if (!placed) console.log(`${scene} ${size}: the vehicle rests ${off} m from where it was put`)

    for (const shot of shots.shots) {
      if (shot.at) {
        await page.evaluate(v => { const s = window.mira, V = s.game.camera.position.constructor; s.player.teleport(new V(v.x, v.y, v.z), 0) }, shot.at)
        await ticks(240)
      }
      await hour(shot.low ? LOW_SUN : AFTERNOON)
      await page.evaluate(({ eye, target, fov }) => {
        const s = window.mira, V = s.game.camera.position.constructor
        window.frameShot = () => s.camera.setCinematicPose(new V(eye.x, eye.y, eye.z), new V(target.x, target.y, target.z), fov)
        window.frameShot()
      }, shot)
      await ticks(90)
      const probe = await page.evaluate(() => {
        const s = window.mira, p = s.player.body.translation(), v = s.player.body.linvel()
        return { vehicle: [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)], speed: +Math.hypot(v.x, v.y, v.z).toFixed(2), level: s.game.quality.governor.level, graph: s.game.drawnPostTier ?? 'unknown', build: s.build?.version ?? null }
      })
      await page.evaluate(() => { window.frameShot(); window.mira.game.pause?.() })
      await page.waitForTimeout(300)
      const path = `${out}/${tag}-${shot.name}-L${level}-${size}.png`
      await page.screenshot({ path })
      await page.evaluate(() => window.mira.game.resume?.())
      trace.push({ tag, scene, world, size, profile, path, hour: shot.low ? LOW_SUN : AFTERNOON, eye: shot.eye, target: shot.target, lean: shot.lean, ...probe, errors: errors.length })
      console.log(`${shot.name} ${size}: ${JSON.stringify(probe)}`)
    }
    if (errors.length) console.log(`${scene} ${size} page errors: ${errors.slice(0, 3).join(' | ')}`)
    await page.close()
  }
} finally { await browser.close() }
await writeFile(`${out}/trace-${tag}-${scenesArg.replace(/,/g, '-')}.json`, JSON.stringify(trace, null, 1))
