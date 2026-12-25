/**
 * Seabed captures for issue #145: the reef's formations and the sunken structures, under
 * water on an ocean world. A capture for review, not a blocking check.
 *
 *   tools/heavy.sh node tools/reef-shots.mjs <built checkout> <out dir> [planet:seed] [hour]
 *
 * Serves the checkout's production build itself (no dev server to start or stop), opens one
 * page, and for each subject parks the camera on the bed on the sunlit side. Writes shots.json
 * beside the PNGs.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'

const [dir = '.', out = '/tmp/mira-reef-145', world = 'archipelago:17', hourArg = '13', only = ''] = process.argv.slice(2)
const [planet, seed] = world.split(':')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('reef-shots: deadline reached, giving up'); process.exit(2) }, 20 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** The subjects to shoot, found in the page from what the world actually built. */
const subjects = () => {
  const s = window.mira, reef = s.terrain.benthic.layout, sunken = s.terrain.sunken.placed
  const NAMES = ['rock-spire', 'boulders', 'table-coral', 'staghorn', 'tube-coral', 'coral-arch', 'fan-coral', 'brain-coral']
  const HEIGHT = [10.2, 3.2, 3.4, 4.8, 4.6, 11.8, 3.9, 2.0]
  const list = []
  const inst = reef.instances, n = inst.length / 7
  const at = i => ({ x: inst[i * 7], y: inst[i * 7 + 1], z: inst[i * 7 + 2], scale: inst[i * 7 + 3], yaw: inst[i * 7 + 4], kind: inst[i * 7 + 5] })
  // The best lit large example of each kind: big, and not in the abyss.
  for (let kind = 0; kind < NAMES.length; kind++) {
    let best = null, bestScore = -Infinity
    for (let i = 0; i < n; i++) {
      const f = at(i)
      if (f.kind !== kind) continue
      const score = f.scale * 2 - Math.max(0, -f.y - 26) * 0.12
      if (score > bestScore) { bestScore = score; best = f }
    }
    if (best) list.push({ name: `reef-${NAMES[kind]}`, x: best.x, y: best.y, z: best.z, size: HEIGHT[kind] * best.scale, yaw: best.yaw, through: kind === 5, depth: -best.y })
  }
  // The densest grove: the coral with the most coral within 60 m.
  let grove = null, most = -1
  for (let i = 0; i < n; i += 2) {
    const f = at(i)
    if (f.kind < 2 || -f.y > 34) continue
    let near = 0
    for (let j = 0; j < n; j++) { const g = at(j); if (g.kind >= 2 && Math.hypot(g.x - f.x, g.z - f.z) < 60) near++ }
    if (near > most) { most = near; grove = f }
  }
  if (grove) list.push({ name: 'reef-grove', x: grove.x, y: grove.y, z: grove.z, size: 22, wide: true, depth: -grove.y, near: most })
  const WRECKS = ['starship-hull', 'ring-gate', 'beacon-tower', 'hull-ribs']
  const seen = new Set()
  for (const p of sunken) {
    if (seen.has(p.site.kind)) continue
    seen.add(p.site.kind)
    list.push({
      name: `sunken-${WRECKS[p.site.kind]}`,
      x: p.site.x, y: p.site.y, z: p.site.z,
      size: p.height, radius: p.site.radius, scale: p.site.scale,
      yaw: Math.atan2(p.site.dirX, p.site.dirZ),
      wreck: true, through: p.site.kind !== 2,
      tunnel: p.tunnel ?? null,
      depth: -p.site.y, colliders: p.colliders.length,
    })
  }
  const breach = sunken.find(p => p.site.breaching)
  if (breach) {
    list.push({
      name: 'sunken-coastal-breach',
      x: breach.site.x, y: breach.site.y, z: breach.site.z,
      size: breach.height, radius: breach.site.radius, scale: breach.site.scale,
      yaw: Math.atan2(breach.site.dirX, breach.site.dirZ),
      breach: true, depth: -breach.site.y, colliders: breach.colliders.length,
    })
  }
  const deepBeam = sunken.find(p => !p.site.breaching && (p.site.kind === 1 || p.site.kind === 2))
  if (deepBeam) {
    list.push({
      name: 'sunken-deep-beams',
      x: deepBeam.site.x, y: deepBeam.site.y, z: deepBeam.site.z,
      size: deepBeam.height, radius: deepBeam.site.radius, scale: deepBeam.site.scale,
      yaw: Math.atan2(deepBeam.site.dirX, deepBeam.site.dirZ),
      deepBeam: true, depth: -deepBeam.site.y, colliders: deepBeam.colliders.length,
    })
  }
  return { list, reef: { instances: n, solid: reef.colliders.length, colliders: s.terrain.benthic.colliders.length }, sunken: sunken.map(p => ({ kind: p.site.kind, breaching: !!p.site.breaching, x: Math.round(p.site.x), z: Math.round(p.site.z), depth: +(-p.site.y).toFixed(1), scale: +p.site.scale.toFixed(2), colliders: p.colliders.length })) }
}

/** Aim the camera at a subject. `view` is 'wide', 'close', 'through', or 'narrow'. Runs in the page. */
const pose = ({ t, view }) => {
  const s = window.mira, V = s.game.camera.position.constructor
  const ground = (x, z) => s.terrain.heightAt(x, z)
  let sun = { x: 0.6, z: 0.8 }
  s.game.scene.traverse(o => { if (o.isDirectionalLight && o.intensity > 0) sun = { x: o.position.x - o.target.position.x, z: o.position.z - o.target.position.z } })
  const sl = Math.hypot(sun.x, sun.z) || 1
  let dx = sun.x / sl, dz = sun.z / sl

  if (t.breach) {
    const sea = s.params.get('world.lavaAltitude')?.value ?? 0
    const dist = 46
    const cx = t.x + dx * dist, cz = t.z + dz * dist
    const position = new V(cx, Math.max(ground(cx, cz) + 2.5, sea + 6.5), cz)
    const carX = t.x + dx * 20 - dz * 12, carZ = t.z + dz * 20 + dx * 12
    s.player.teleport(new V(carX, Math.max(ground(carX, carZ) + 0.8, sea + 0.4), carZ), Math.atan2(carX - t.x, carZ - t.z))
    s.camera.setCinematicPose(position, new V(t.x, sea + 2.2, t.z), view === 'narrow' ? 62 : 52)
    return { camera: { x: +position.x.toFixed(1), y: +position.y.toFixed(1), z: +position.z.toFixed(1) }, car: { x: carX, z: carZ } }
  }

  if (t.deepBeam) {
    const dist = 52
    const cx = t.x + dx * dist, cz = t.z + dz * dist
    const position = new V(cx, Math.max(ground(cx, cz) + 2.0, t.y + 9), cz)
    const carX = t.x - dz * 9 + dx * 16, carZ = t.z + dx * 9 + dz * 16
    s.player.teleport(new V(carX, ground(carX, carZ) + 1.0, carZ), Math.atan2(carX - t.x, carZ - t.z))
    s.camera.setCinematicPose(position, new V(t.x, t.y + Math.min(20, t.size * 0.85), t.z), 58)
    return { camera: { x: +position.x.toFixed(1), y: +position.y.toFixed(1), z: +position.z.toFixed(1) }, car: { x: carX, z: carZ } }
  }

  if (view === 'through' && t.tunnel) {
    const cy = Math.cos(t.yaw), sy = Math.sin(t.yaw), sc = t.scale ?? 1
    const mid = [
      t.x + (t.tunnel.center[0] * cy + t.tunnel.center[2] * sy) * sc,
      t.y + t.tunnel.center[1] * sc,
      t.z + (-t.tunnel.center[0] * sy + t.tunnel.center[2] * cy) * sc,
    ]
    const raw = [
      t.tunnel.along[0] * cy + t.tunnel.along[2] * sy,
      t.tunnel.along[1],
      -t.tunnel.along[0] * sy + t.tunnel.along[2] * cy,
    ]
    const rl = Math.hypot(raw[0], raw[1], raw[2]) || 1
    const ax = raw[0] / rl, ay = raw[1] / rl, az = raw[2] / rl
    const cx = mid[0] - ax * 18.5 * sc, cz = mid[2] - az * 18.5 * sc
    const position = new V(cx, Math.max(ground(cx, cz) + 1.5, mid[1] - ay * 18.5 * sc + 0.6), cz)
    const carX = mid[0] - ax * 4.5 * sc, carZ = mid[2] - az * 4.5 * sc
    s.player.teleport(new V(carX, ground(carX, carZ) + 0.9, carZ), Math.atan2(ax, az))
    s.camera.setCinematicPose(position, new V(mid[0] + ax * 14 * sc, mid[1] + ay * 14 * sc + 0.5, mid[2] + az * 14 * sc), 62)
    return { camera: { x: +position.x.toFixed(1), y: +position.y.toFixed(1), z: +position.z.toFixed(1) }, car: { x: carX, z: carZ } }
  }

  // Local +Z of the subject, for looking along the way through it.
  const fz = { x: Math.sin(t.yaw ?? 0), z: Math.cos(t.yaw ?? 0) }
  // Sea water hides anything past 25 m or so: stand close, leaving boulders and spires framed clearly.
  let dist = t.wreck
    ? Math.min(view === 'close' ? 21 : 34, t.radius * (view === 'close' ? 0.85 : 1.2))
    : t.wide
      ? 20
      : view === 'close'
        ? Math.max(8.5, Math.min(13.5, t.size * 1.15))
        : Math.max(11.5, Math.min(19.5, t.size * 1.85))
  let eye = t.wreck ? Math.max(3, t.size * 0.3) : Math.max(1.8, t.size * 0.3)
  let look = t.size * (t.wide ? 0.1 : 0.42)
  if (view === 'through') {
    const lit = fz.x * dx + fz.z * dz > 0 ? 1 : -1
    dx = fz.x * lit; dz = fz.z * lit
    dist = t.wreck ? Math.min(26, t.radius * 0.9) : Math.min(16, t.size * 1.4)
    eye = 2.2
    look = Math.min(3.5, t.size * 0.3)
  } else if (t.yaw !== undefined && t.through) {
    const side = { x: fz.z, z: -fz.x }
    const lit = fz.x * dx + fz.z * dz > 0 ? 1 : -1, ls = side.x * dx + side.z * dz > 0 ? 1 : -1
    dx = fz.x * lit * 0.8 + side.x * ls * 0.6; dz = fz.z * lit * 0.8 + side.z * ls * 0.6
  }
  const cx = t.x + dx * dist, cz = t.z + dz * dist
  const position = new V(cx, Math.max(ground(cx, cz) + 1.6, t.y + eye), cz)
  for (let tries = 0; tries < 40; tries++) {
    let blocked = false
    for (let i = 1; i < 20 && !blocked; i++) {
      const k = i / 20, x = cx + (t.x - cx) * k, z = cz + (t.z - cz) * k
      blocked = ground(x, z) + 0.5 > position.y + (t.y + look - position.y) * k
    }
    if (!blocked) break
    position.y += 0.6
  }
  // The buggy beside the subject for scale; it floats up, so the caller shoots soon after.
  const px = t.x + (t.wreck ? -dz * 6 + dx * t.radius * 0.45 : -dz * (t.size * 0.5 + 3) + dx * 2), pz = t.z + (t.wreck ? dx * 6 + dz * t.radius * 0.45 : dx * (t.size * 0.5 + 3) + dz * 2)
  s.player.teleport(new V(px, ground(px, pz) + 1.0, pz), Math.atan2(px - t.x, pz - t.z))
  s.camera.setCinematicPose(position, new V(t.x, t.y + look, t.z), view === 'through' ? 62 : 55)
  return { camera: { x: +position.x.toFixed(1), y: +position.y.toFixed(1), z: +position.z.toFixed(1) }, car: { x: px, z: pz } }
}

const app = await serveStable({ dir, port: 0 })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.goto(`http://127.0.0.1:${app.server.address().port}/?autoplay=1&vehicle=buggy&planet=${planet}&seed=${seed}&gfx=4&daydream=0&room=reef145-${Date.now().toString(36)}`)
  await page.waitForFunction(() => window.mira?.game.tick > 10 && window.mira.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
  // The creator's map: the room vouches for a creator from a key this tool does not have, so
  // the page's own copy of this player is marked for the capture only. Shot before the
  // interface is hidden.
  const marked = await page.evaluate(() => {
    const s = window.mira
    s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
    const isNet = v => v && typeof v === 'object' && v.players instanceof Map && 'id' in v
    const pool = [...Object.values(s), ...Object.values(s.game).flatMap(v => (Array.isArray(v) ? v.map(e => e?.system ?? e) : v instanceof Map ? [...v.values(), ...v.keys()] : v instanceof Set ? [...v] : [v]))]
    const net = pool.find(isNet)
    const me = net?.players.get(net.id)
    if (me) me.role = 'creator'
    return { found: !!net, marked: !!me, landmarks: s.terrain.landmarks().map(l => ({ x: Math.round(l.x), z: Math.round(l.z), color: l.color ?? 'gold' })) }
  })
  console.log(`creator map ${JSON.stringify(marked)}`)
  await ticks(page, 150)
  await page.screenshot({ path: `${out}/map-creator-arrows.png` })
  const mapBox = await page.evaluate(() => {
    let best = null
    for (const c of document.querySelectorAll('canvas')) { const r = c.getBoundingClientRect(); if (r.width > 60 && r.width < 500 && r.height < 500) best = { x: Math.max(0, r.x - 70), y: Math.max(0, r.y - 70), width: r.width + 140, height: r.height + 140 } }
    return best
  })
  if (mapBox) await page.screenshot({ path: `${out}/map-creator-arrows-zoom.png`, clip: mapBox })
  const start = await page.evaluate(({ hour }) => {
    const s = window.mira
    s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
    s.params.set('sun.timeOfDay', hour); s.params.set('sun.dayLength', 0)
    s.params.set('gfx.quality', 4); s.params.set('weather.storminess', 0)
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    return { backend: s.game.renderer.backend?.constructor?.name, seaKind: s.params.get('world.seaKind')?.value, size: s.terrain.data.size }
  }, { hour: Number(hourArg) })
  console.log(`${planet}:${seed} start ${JSON.stringify(start)}`)
  await ticks(page, 120)
  const found = await page.evaluate(subjects)
  console.log(`reef ${JSON.stringify(found.reef)}`)
  console.log(`sunken ${JSON.stringify(found.sunken)}`)
  for (const t of found.list) {
    if (only && !t.name.includes(only)) continue
    const views = t.breach
      ? ['wide', 'narrow']
      : t.deepBeam
        ? ['wide']
        : t.wreck
          ? (t.through ? ['wide', 'close', 'through'] : ['wide', 'close'])
          : t.through
            ? ['wide', 'through']
            : t.wide
              ? ['wide']
              : ['wide', 'close']
    for (const view of views) {
      // The same desktop page made narrow, to see the framing. It is not the phone game (#1135).
      if (view === 'narrow') await page.setViewportSize({ width: 390, height: 844 })
      const placed = await page.evaluate(pose, { t, view })
      // Let the camera settle and the patches near it draw, then put the buggy back on the bed.
      await ticks(page, view === 'narrow' ? 20 : 260)
      await page.evaluate(pose, { t, view })
      await ticks(page, 8)
      const file = `${out}/${t.name}-${view}.png`
      await page.screenshot({ path: file })
      if (view === 'narrow') await page.setViewportSize({ width: 1440, height: 900 })
      const row = { file, name: t.name, view, depth: +t.depth.toFixed(1), size: +t.size.toFixed(1), colliders: t.colliders, errors: errors.splice(0), ...placed }
      report.push(row)
      console.log(`${file} depth=${row.depth} size=${row.size} errors=${row.errors.length}`)
      for (const e of row.errors) { failed = true; console.log(`  ${e.slice(0, 300)}`) }
    }
  }
  await page.close()
} finally {
  await writeFile(`${out}/shots.json`, JSON.stringify(report, null, 1))
  await browser.close()
  await app.close()
}
process.exit(failed ? 1 : 0)
