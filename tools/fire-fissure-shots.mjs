/**
 * Fire's fissures for review (#898): the mountains from the owner's camera of 27 December 2026 and
 * from places the tool finds itself, at night and at noon. A capture for review, not a check.
 *
 *   on Nexus: add capture <commit> <name> -- 'node tools/fire-fissure-shots.mjs "$NEXUS_OUT"'
 *   options:  [--seeds=333581,805284,982014] [--sizes=desktop,phone] [--hours=22.97,12] [--poses=owner,far,near,above]
 *             [--set=id:value,...] [--gfx=3]
 *
 * Poses:
 *   owner   seed 333581 only: the Omega at 284.1, 20.0, 28.9 and the camera at 286.5, 21.5, 20.9, as in his report
 *   far     the mountain with the most traced line, from open ground outside its foot
 *   near    the same mountain's hottest line from 14 m away at the height of a driver's eyes
 *   above   the same mountain from 260 m up, to compare with the map
 *   steep   close on the place where a line lies most along a wall, nearest the owner's camera when the world is his
 *   join    close on a stream running into another
 *   end     close on the end of the hottest fissure segment, where it pinches out
 *
 * The three close views stand the camera 13 m off over the lowest ground round the place, 2.5 m up or level with it.
 * They are for judging the drawing, and a car need not reach them; the car stays parked at `far`.
 *
 * Beside the frames it writes `<seed>-map.png`, a plan of the whole world drawn in the page from the
 * same data the ground reads (height as grey, cracks amber, lava red to yellow by heat, mountains
 * ringed), and report.json with what was traced and where each frame stood.
 *
 * The game is never paused: a system added after the chase camera holds the view while everything
 * runs. The car is placed and left to settle before the first frame, its place is checked, and the
 * first frame after a change of hour is thrown away. A phone frame is a phone page at Medium.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [out = '/tmp/mira-898', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const base = process.env.NEXUS_URL
if (!base) { console.log('fire-fissure-shots: needs a development server in NEXUS_URL'); process.exit(2) }
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const seeds = flag('seeds', '333581,805284').split(',').map(Number)
const sizes = flag('sizes', 'desktop').split(',')
const hours = flag('hours', '22.97,12').split(',').map(Number)
const countOnly = process.argv.includes('--count-only')
// With --count-only another world's shader text can be counted (--planet=alpine): it must not change by a character.
const planet = flag('planet', 'volcanic')
const poses = flag('poses', 'owner,lip,foot,cliff,steep,grand,far,near,above').split(',')
// `--floor=off` draws no fissures at all (the field switch ?fissureFloor=off).
const floorLook = flag('floor', '')
const localHours = process.argv.includes('--local')
// The level a computer draws at: 4 is Cinematic, `--gfx=3` is High. A phone page is always at Medium.
const desktopLevel = Number(flag('gfx', '4'))
const overrides = flag('set', '').split(',').filter(Boolean).map((pair) => pair.split(':'))
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('fire-fissure-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

/** In the page: the poses for this world, the camera hold, and the map. */
async function prepare(seed) {
  const s = window.mira, g = s.game, t = s.terrain, V = g.camera.position.constructor
  const f = t.data.fireFissures, sea = Number(s.params.get('world.lavaAltitude')?.value ?? 0)
  if (!f) throw new Error('this world has no traced fissures')
  const lengthOf = (l) => { let sum = 0; for (let i = 0; i + 4 < l.points.length; i += 4) sum += Math.hypot(l.points[i + 4] - l.points[i], l.points[i + 6] - l.points[i + 2]); return sum }
  const per = f.mountains.map((m, mi) => f.lines.filter((l) => l.mountain === mi).reduce((sum, l) => sum + lengthOf(l), 0))
  const mi = per.indexOf(Math.max(...per)), m = f.mountains[mi]
  const found = { owner: null, grand: null, lip: null, foot: null, far: null, near: null, above: null, steep: null, cliff: null, join: null, end: null }
  {
    // The closest a player comes: on the plain where a great fissure comes down. On the owner's world the one in
    // the middle of his view; elsewhere the hottest. `lip` stands 9 m off its lowest wide place and looks across
    // at it; `foot` stands there and looks up along it. The car is parked behind and to one side, out of the way.
    const aim = seed === 333581 ? [256, 87] : null
    let line = null, score = -Infinity
    f.lines.forEach((l) => {
      if (l.stream) return
      let peak = 0, near = Infinity
      for (let i = 0; i < l.points.length; i += 4) { peak = Math.max(peak, l.points[i + 3]); if (aim) near = Math.min(near, Math.hypot(l.points[i] - aim[0], l.points[i + 2] - aim[1])) }
      const sc = aim ? -near : peak * l.points.length
      if (sc > score) { score = sc; line = l }
    })
    if (line) {
      const q = line.points
      // Its lowest place that is still wide.
      let low = -1
      for (let i = 0; i < q.length; i += 4) if (q[i + 3] > 0.3 && (low < 0 || q[i + 1] < q[low + 1])) low = i
      if (low < 0) low = q.length - 4
      const other = low >= 8 ? low - 8 : Math.min(q.length - 4, low + 8)
      let ox = q[low] - q[other], oz = q[low + 2] - q[other + 2]
      // Away from the wall: the way the ground falls there.
      const gx = t.heightAt(q[low] + 4, q[low + 2]) - t.heightAt(q[low] - 4, q[low + 2]), gz = t.heightAt(q[low], q[low + 2] + 4) - t.heightAt(q[low], q[low + 2] - 4)
      if (Math.hypot(gx, gz) > 0.4) { ox = -gx; oz = -gz }
      const ol = Math.hypot(ox, oz) || 1; ox /= ol; oz /= ol
      const sx = q[low] + ox * 9, sz = q[low + 2] + oz * 9, sy = t.heightAt(sx, sz)
      const car = [sx + ox * 10 - oz * 9, t.heightAt(sx + ox * 10 - oz * 9, sz + oz * 10 + ox * 9), sz + oz * 10 + ox * 9]
      found.lip = { car, yaw: Math.atan2(-ox, -oz), camera: [sx, sy + 1.7, sz], look: [q[low], q[low + 1] + 2, q[low + 2]], fov: 60, subject: [+q[low].toFixed(1), +q[low + 1].toFixed(1), +q[low + 2].toFixed(1)] }
      const up = Math.max(0, low - 4 * Math.min(12, Math.floor(low / 4)))
      found.foot = { car, yaw: Math.atan2(-ox, -oz), camera: [sx - oz * 3, sy + 1.7, sz + ox * 3], look: [q[up], q[up + 1], q[up + 2]], fov: 60 }
    }
  }
  {
    // The eye of tools/fissure-view.ts: the lowest dry ground 170 to 250 m from the grandest mountain, looking at
    // its middle. The planet is small: at 250 m the ground has already bent 54 m down, and the aim goes with it.
    const g = [...f.mountains].sort((a, b) => b.rise - a.rise)[0], R = f.size / (2 * Math.sqrt(Math.PI))
    let best = null
    for (let a = 0; a < 24; a++) for (const r of [170, 210, 250]) {
      const x = g.x + Math.cos(a * Math.PI / 12) * r, z = g.z + Math.sin(a * Math.PI / 12) * r, y = t.heightAt(x, z)
      if (y > 4 && (!best || y < best[1])) best = [x, y, z]
    }
    if (best) {
      const off = Math.hypot(g.x - best[0], g.z - best[2]), ux = (best[0] - g.x) / off, uz = (best[2] - g.z) / off
      found.grand = { car: [best[0] + ux * 9, t.heightAt(best[0] + ux * 9, best[2] + uz * 9), best[2] + uz * 9], yaw: Math.atan2(-ux, -uz), camera: [best[0], best[1] + 2.5, best[2]], look: [g.x, best[1] + (g.y - best[1]) * 0.45 - off * off / (2 * R), g.z], fov: 62 }
    }
  }
  if (seed === 333581) found.owner = { car: [284.1, 20.0, 28.9], yaw: Math.PI - 0.29, camera: [286.5, 21.5, 20.9], look: [284.1 - 2.4 * 12, 21.5 + 14, 28.9 + 8 * 12], fov: 62 }
  if (m && per[mi] > 0) {
    // The side its lines lie on, then out to open ground a car can stand on.
    let cx = 0, cz = 0, hot = null
    for (const l of f.lines) if (l.mountain === mi) for (let i = 0; i < l.points.length; i += 4) {
      cx += l.points[i] - m.x; cz += l.points[i + 2] - m.z
      if (!hot || l.points[i + 3] > hot.heat) hot = { x: l.points[i], y: l.points[i + 1], z: l.points[i + 2], heat: l.points[i + 3], line: l, i }
    }
    const cl = Math.hypot(cx, cz) || 1, dx = cx / cl, dz = cz / cl
    // Level dry ground with a clear sight of the hottest place: searched on a fan round the side the lines lie on,
    // nearest first. A car left on a slope rolls, and a camera behind a shoulder of rock sees nothing.
    const level = (x, z) => { const y = t.heightAt(x, z); return y > sea + 3 && Math.abs(t.heightAt(x + 6, z) - y) < 1.8 && Math.abs(t.heightAt(x - 6, z) - y) < 1.8 && Math.abs(t.heightAt(x, z + 6) - y) < 1.8 && Math.abs(t.heightAt(x, z - 6) - y) < 1.8 }
    const sees = (x, z) => { const y = t.heightAt(x, z) + 2.2; for (let k = 1; k < 24; k++) { const u = k / 24; if (t.heightAt(x + (hot.x - x) * u, z + (hot.z - z) * u) > y + (hot.y + 1.5 - y) * u) return false } return true }
    let spot = null
    for (let r = m.radius * 0.7; !spot && r < m.radius * 3.6; r += 12) for (const turn of [0, 0.25, -0.25, 0.5, -0.5, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6]) {
      const c = Math.cos(turn), sn = Math.sin(turn), ux = dx * c - dz * sn, uz = dx * sn + dz * c
      const x = m.x + ux * r, z = m.z + uz * r
      if (level(x, z) && level(x - ux * 9, z - uz * 9) && sees(x, z)) { spot = { x, z, ux, uz }; break }
    }
    if (spot) {
      const fx = spot.x, fz = spot.z, fy = t.heightAt(fx, fz)
      found.far = { car: [fx - spot.ux * 9, t.heightAt(fx - spot.ux * 9, fz - spot.uz * 9), fz - spot.uz * 9], yaw: Math.atan2(spot.ux, spot.uz), camera: [fx, fy + 2.2, fz], look: [m.x, fy + (m.y - fy) * 0.45, m.z], fov: 55 }
    }
    // Beside the hottest place, across the line from it and a little downhill, looking along the line.
    const p = hot.line.points, j = Math.min(Math.max(hot.i, 4), p.length - 8)
    const ex = p[j + 4] - p[j - 4], ez = p[j + 6] - p[j - 2], el = Math.hypot(ex, ez) || 1
    let best = null
    for (const side of [-1, 1]) for (const back of [-1, 1]) {
      const x = hot.x - ez / el * side * 9 + ex / el * back * 11, z = hot.z + ex / el * side * 9 + ez / el * back * 11, y = t.heightAt(x, z)
      if (!best || y < best.y) best = { x, y, z }
    }
    found.near = { car: [best.x, best.y, best.z], yaw: Math.atan2(-(hot.x - best.x), -(hot.z - best.z)), camera: [best.x, best.y + 1.7, best.z], look: [hot.x, hot.y, hot.z], fov: 60, park: [best.x + (best.x - hot.x) * 0.6, best.z + (best.z - hot.z) * 0.6] }
    found.above = { car: found.far?.car ?? [hot.x, hot.y, hot.z], yaw: found.far?.yaw ?? 0, camera: [m.x + dx * 40, m.y + 260, m.z + dz * 40 + 1], look: [m.x + dx * 40, m.y, m.z + dz * 40], fov: 60 }
  }
  /** A close view of a place on a line: from the lowest ground 13 m round it. */
  const close = (x, y, z) => {
    let best = null
    for (let a = 0; a < 12; a++) {
      const cx = x + 13 * Math.cos(a * Math.PI / 6), cz = z + 13 * Math.sin(a * Math.PI / 6), cy = t.heightAt(cx, cz)
      if (!best || cy < best[1]) best = [cx, cy, cz]
    }
    return { car: found.far?.car ?? [x, y, z], yaw: found.far?.yaw ?? 0, camera: [best[0], Math.max(best[1] + 2.5, y - 4), best[2]], look: [x, y, z], fov: 60, stay: true, subject: [+x.toFixed(1), +y.toFixed(1), +z.toFixed(1)] }
  }
  // Where a line lies most along a wall: steep ground, and the line running across the fall.
  let wall = null
  for (const l of f.lines) for (let i = 4; i + 4 < l.points.length; i += 4) {
    if (l.points[i + 3] < 0.3) continue
    const x = l.points[i], z = l.points[i + 2]
    const gx = (t.heightAt(x + 2, z) - t.heightAt(x - 2, z)) / 4, gz = (t.heightAt(x, z + 2) - t.heightAt(x, z - 2)) / 4, slope = Math.hypot(gx, gz)
    const ex = l.points[i + 4] - l.points[i - 4], ez = l.points[i + 6] - l.points[i - 2], el = Math.hypot(ex, ez) || 1
    const along = slope > 0 ? 1 - Math.abs(ex * gx + ez * gz) / (el * slope) : 0
    const own = found.owner ? Math.hypot(x - found.owner.camera[0], z - found.owner.camera[2]) : 0
    const score = slope * (0.3 + along) - own / 2000
    if (!wall || score > wall.score) wall = { score, x, y: l.points[i + 1], z, slope: +slope.toFixed(2), along: +along.toFixed(2) }
  }
  if (wall) found.steep = { ...close(wall.x, wall.y, wall.z), wall: [wall.slope, wall.along] }
  // On the owner's world the cliff where the field reads a line least well (119, -334, run 1228-033700): `steep` close
  // on that place, and `cliff` the whole line from beyond its foot, to see whether it fades and returns on the way up.
  if (seed === 333581) {
    let near = null
    for (const l of f.lines) for (let i = 0; i < l.points.length; i += 4) {
      const d = Math.hypot(l.points[i] - 120, l.points[i + 2] + 333)
      if (!near || d < near.d) near = { d, l, i }
    }
    if (near && near.d < 20) {
      const q = near.l.points, last = q.length - 4, top = q[1] > q[last + 1] ? 0 : last, foot = last - top
      found.steep = { ...close(q[near.i], q[near.i + 1], q[near.i + 2]), wall: 'the gap place' }
      const ox = q[foot] - q[top], oz = q[foot + 2] - q[top + 2], ol = Math.hypot(ox, oz) || 1
      const cx = q[foot] + ox / ol * 30, cz = q[foot + 2] + oz / ol * 30
      found.cliff = { car: found.far?.car ?? [cx, t.heightAt(cx, cz), cz], yaw: found.far?.yaw ?? 0, camera: [cx, Math.max(t.heightAt(cx, cz), q[foot + 1]) + 3, cz], look: [(q[top] + q[foot]) / 2, (q[top + 1] + q[foot + 1]) / 2, (q[top + 2] + q[foot + 2]) / 2], fov: 60, stay: true, subject: [+q[top + 1].toFixed(1), +q[foot + 1].toFixed(1), +(ol).toFixed(1)] }
    }
  }
  const joined = f.lines.find((l, i) => l.joins >= 0 && f.lines[l.joins].parent !== i) // not the place where one stream changes sheet
  if (joined) { const p = joined.points, i = p.length - 4; found.join = close(p[i], p[i + 1], p[i + 2]) }
  let tip = null
  for (const l of f.lines) if (!l.stream) for (let i = 0; i < l.points.length; i += 4) if (!tip || l.points[i + 3] > tip.heat) tip = { heat: l.points[i + 3], l }
  if (tip) { const p = tip.l.points; found.end = close(p[4], p[5], p[6]) }
  // The view is held by a system that runs after the chase camera, so the game goes on round it.
  window.fissureRig = { pose: null }
  const hold = {
    update() {
      const p = window.fissureRig.pose
      if (!p) return
      g.camera.position.set(...p.camera)
      g.camera.fov = p.fov
      g.camera.updateProjectionMatrix()
      g.camera.up.set(0, 1, 0)
      g.camera.lookAt(...p.look)
      g.camera.updateMatrixWorld(true)
    },
  }
  const at = g.systems.indexOf(s.camera)
  if (at < 0) throw new Error('no chase camera among the systems')
  g.add(hold, g.systems[at + 1])
  window.fissurePlace = (p) => { s.player.teleport(new V(p.car[0], p.car[1] + 0.9, p.car[2]), p.yaw); g.input.external.brakes = true }

  // The plan of the whole world, from the data the ground reads.
  const N = 1024, size = t.data.size, c = document.createElement('canvas')
  c.width = c.height = N
  const ctx = c.getContext('2d'), img = ctx.createImageData(N, N)
  let top = 1
  for (const m2 of f.mountains) top = Math.max(top, m2.y)
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x = -size / 2 + (i + 0.5) * size / N, z = -size / 2 + (j + 0.5) * size / N, h = t.heightAt(x, z)
    const shade = h - t.heightAt(x - 3, z - 3)
    const v = h < 0.5 ? 12 : Math.max(22, Math.min(200, 40 + 90 * h / top + shade * 22))
    img.data.set([v, v, h < 0.5 ? 30 : v, 255], (j * N + i) * 4)
  }
  ctx.putImageData(img, 0, 0)
  const px = (x) => (x + size / 2) * N / size
  ctx.lineCap = 'round'
  for (const l of f.lines) for (let i = 0; i + 4 < l.points.length; i += 4) {
    const heat = (l.points[i + 3] + l.points[i + 7]) / 2
    ctx.strokeStyle = l.kind === 'flow' ? `rgb(255, ${Math.round(40 + 190 * heat)}, ${Math.round(40 * heat)})` : `rgba(255, 150, 30, ${0.35 + 0.65 * heat})`
    ctx.lineWidth = 0.8 + 2.2 * heat
    ctx.beginPath(); ctx.moveTo(px(l.points[i]), px(l.points[i + 2])); ctx.lineTo(px(l.points[i + 4]), px(l.points[i + 6])); ctx.stroke()
  }
  ctx.lineWidth = 1
  f.mountains.forEach((m2, k) => {
    ctx.strokeStyle = per[k] > 0 ? 'rgba(120, 200, 255, 0.55)' : 'rgba(120, 200, 255, 0.22)'
    ctx.beginPath(); ctx.arc(px(m2.x), px(m2.z), m2.radius * N / size, 0, Math.PI * 2); ctx.stroke()
  })
  if (found.owner) { ctx.fillStyle = '#5f5'; ctx.fillRect(px(found.owner.camera[0]) - 3, px(found.owner.camera[2]) - 3, 6, 6) }
  const streams = f.lines.filter((l) => l.stream && !f.lines[l.parent].stream).length
  return {
    poses: found, map: c.toDataURL('image/png').split(',')[1],
    // Is what was traced what the ground has? The loaded flag, and the texel of the texture under the hottest place.
    drawn: await (async () => {
      const rifts = await import('/src/world/terrain/volcanicRifts.ts'), banks = await import('/src/world/terrain/lavaBanks.ts')
      const tex = banks.bankHistoryTexture(), d = tex.image.data, w = tex.image.width
      const unhalf = (v) => { const e = (v >> 10) & 31, m = v & 1023, sg = v & 32768 ? -1 : 1; return sg * (e === 0 ? m * 2 ** -24 : e === 31 ? Infinity : (1 + m / 1024) * 2 ** (e - 15)) }
      let hot = null
      for (const l of f.lines) for (let i = 0; i < l.points.length; i += 4) if (!hot || l.points[i + 3] > hot[2]) hot = [l.points[i], l.points[i + 2], l.points[i + 3]]
      const i = Math.floor((hot[0] + size / 2) / (size / w)) & (w - 1), j = Math.floor((hot[1] + size / 2) / (size / w)) & (w - 1)
      const k = (3 * w * w + j * w + i) * 4
      return { loaded: rifts.currentFireFissures() === f, texture: tex.name, side: w, layers: tex.image.depth, hottest: hot.map((v) => +v.toFixed(2)), texel: [d[k], d[k + 1], d[k + 2], d[k + 3]].map((v) => +unhalf(v).toFixed(2)), field: [...f.field.slice((j * w + i) * 4, (j * w + i) * 4 + 4)].map((v) => +v.toFixed(2)) }
    })(),
    perMountain: f.mountains.map((m2, k) => [Math.round(m2.x), Math.round(m2.z), Math.round(m2.rise), m2.radius, Math.round(per[k])]),
    traced: { size, cell: f.cell, mountains: f.mountains.length, lit: per.filter((v) => v > 0).length, segments: f.lines.length - streams, streams, metres: Math.round(per.reduce((a, b) => a + b, 0)), ms: +(t.data.timings?.fireFissures ?? -1).toFixed(1), subject: m ? [Math.round(m.x), Math.round(m.y), Math.round(m.z), m.radius] : null },
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
try {
  for (const seed of seeds) for (const size of sizes) {
    const phone = size === 'phone', gfx = phone ? 2 : desktopLevel
    const page = await browser.newPage(phone
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
      : { viewport: { width: 1432, height: 746 }, deviceScaleFactor: 1 })
    const row = { seed, size, gfx, frames: [], errors: [] }
    page.on('pageerror', (err) => row.errors.push(`pageerror: ${err.message}`))
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) row.errors.push(`console: ${m.text()}`.slice(0, 300)) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    // Every shader the page hands to the card, by the length of its text: the measure of what the fissures cost
    // in shader text against the lattice they replace (run the same on the older commit with --count-only).
    await page.addInitScript(() => {
      window.shaderTexts = []
      const proto = globalThis.GPUDevice?.prototype
      if (!proto) return
      const make = proto.createShaderModule
      proto.createShaderModule = function (d) {
        if (typeof d?.code === 'string') window.shaderTexts.push({ bytes: d.code.length, stage: d.code.includes('@fragment') ? 'fragment' : d.code.includes('@vertex') ? 'vertex' : 'other', fissures: d.code.includes('Lava bank'), label: String(d.label ?? '') })
        return make.call(this, d)
      }
    })
    try {
      await page.goto(`${base}?autoplay=1&vehicle=omega&planet=${planet}&seed=${seed}&gfx=${gfx}&daydream=0${floorLook ? `&fissureFloor=${floorLook}` : ''}`, { timeout: 180000 })
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick > 30, null, { timeout: 240000 })
      row.profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      row.backend = await page.evaluate(() => window.mira.game.renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2')
      if (phone !== (row.profile === 'mobile')) throw new Error(`the game runs its ${row.profile} profile on a ${size} page`)
      await page.evaluate((overrides) => {
        const s = window.mira
        s.game.quality.setAuto(false)
        for (const [id, v] of [['bots.keepCount', true], ['bots.count', 0], ['daydream.seconds', 0], ['sun.dayLength', 0], ['sun.spatialScale', 0], ['weather.storminess', 0]]) s.params.set(id, v)
        for (const [id, v] of overrides) s.params.set(id, Number(v))
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      }, overrides)
      await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.terrain.ready !== false, null, { timeout: 120000 })
      await ticks(page, 60)
      row.shaders = await page.evaluate(() => {
        const all = window.shaderTexts ?? []
        return { modules: all.length, bytes: all.reduce((sum, m) => sum + m.bytes, 0), largest: [...all].sort((a, b) => b.bytes - a.bytes).slice(0, 8).map((m) => `${m.stage} ${m.bytes}`), list: all.map((m) => `${m.stage} ${m.bytes} ${m.label}`).sort() }
      })
      if (countOnly) throw new Error('counted')
      const made = await page.evaluate(prepare, seed)
      row.traced = made.traced; row.drawn = made.drawn; row.perMountain = made.perMountain
      row.world = await page.evaluate(() => ({ seed: window.mira.terrain.data.seed, look: window.mira.terrain.data.settings.look, size: window.mira.terrain.data.size }))
      if (size === sizes[0]) await writeFile(`${out}/${seed}-map.png`, Buffer.from(made.map, 'base64'))
      for (const name of poses) {
        const pose = made.poses[name]
        if (!pose) continue
        // A fault at one place costs that place's pictures only.
        try {
        await page.evaluate((p) => { window.fissureRig.pose = null; window.fissurePlace(p) }, pose)
        await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true, null, { timeout: 120000 })
        await ticks(page, 150)
        const stood = await page.evaluate(() => { const p = window.mira.player.body.translation(), v = window.mira.player.body.linvel(); return { at: [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)], speed: +Math.hypot(v.x, v.y, v.z).toFixed(2) } })
        const off = Math.hypot(stood.at[0] - pose.car[0], stood.at[2] - pose.car[2])
        // The owner's place is the one that must be exact; elsewhere a car may roll a little down its slope.
        if (name === 'owner' && off > 3) throw new Error(`${name}: the car stands ${off.toFixed(1)} m from where it was placed, at ${stood.at}`)
        await page.evaluate((p) => { window.fissureRig.pose = p }, pose)
        for (const hour of hours) {
          await page.evaluate((hour) => window.mira.params.set('sun.timeOfDay', hour), hour)
          await ticks(page, 150)
          // The hour asked for is the planet's; a place has its own (the lip stood at dusk at "noon"). With --local the
          // planet's hour is moved until the camera's own hour is the one asked for.
          if (localHours) {
            const readLocal = () => page.evaluate(async () => (await import('/src/world/sky/localHour.ts')).localSolarHour.value)
            const local = await readLocal()
            if (!Number.isFinite(local)) throw new Error('--local: the page does not tell the camera\'s hour')
            const moved = ((hour + hour - local) % 24 + 24) % 24
            await page.evaluate((h) => window.mira.params.set('sun.timeOfDay', h), moved)
            await ticks(page, 150)
            row.localHours = [...(row.localHours ?? []), `${name} ${hour}: was ${local.toFixed(2)}, planet hour set to ${moved.toFixed(2)}, now ${(await readLocal()).toFixed(2)}`]
            console.log('local hour', row.localHours.at(-1))
          }
          // The first frame after a change of hour is softer than the rest: thrown away.
          await page.screenshot()
          await ticks(page, 20)
          // (With more than two hours the hour itself is in the name, or 18 h and midnight would share one file.)
          const file = `${seed}-${name}-${hours.length > 2 ? `h${hour}` : hour >= 6 && hour < 18 ? 'noon' : 'night'}-${size}.png`
          await page.screenshot({ path: `${out}/${file}` })
          row.frames.push({ file, pose: name, hour, car: stood.at, speed: stood.speed, camera: pose.camera.map((v) => +v.toFixed(1)), look: pose.look.map((v) => +v.toFixed(1)), ...(pose.wall ? { slopeAndAlong: pose.wall } : {}) })
        }
        } catch (err) { row.errors.push(`${name}: ${err.message}`.slice(0, 500)) }
      }
    } catch (err) { if (err.message !== 'counted') row.errors.push(`capture: ${err.message}`.slice(0, 500)) }
    report.push(row)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
  await browser.close()
}
for (const r of report) {
  console.log(`${r.seed} ${r.size} gfx ${r.gfx} ${r.profile} ${r.backend} world ${JSON.stringify(r.world)} shaders ${JSON.stringify({ ...r.shaders, list: undefined })} traced ${JSON.stringify(r.traced)} drawn ${JSON.stringify(r.drawn)} frames ${r.frames.length} errors ${r.errors.length}`)
  for (const e of r.errors.slice(0, 8)) console.log(`  ${e}`)
}
const failed = report.some((r) => r.errors.length || (!countOnly && !r.frames.length))
console.log(failed ? 'FIRE FISSURE SHOTS: errors, see above' : `FIRE FISSURE SHOTS: clean, ${report.reduce((n, r) => n + r.frames.length, 0)} frames`)
process.exit(failed ? 1 : 0)
