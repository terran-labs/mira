/**
 * Where roads end, framed for review (#1009): the turnout an outer road arrives at, the summit
 * place, the monument's road from its junction and from the air, and what a player sees of the
 * monument and of the road from the arrival pad. A capture, not a check.
 *
 *   node tools/road-arrival-shots.mjs /tmp/out [links] [shots] [--desktop|--phone] [--webgl|--webgpu]
 *     [--set=id=value,id=value] [--tag=name] [--level=N] [--at=x,z] [--toward=x,z] [--pose=shot:ex,ey,ez,lx,ly,lz]
 *
 * `links` is a list of world links as the game takes them after `?world=`, joined with `+` (a
 * link has commas of its own). Default: one of each kind on seed 349433. An Alpine link must
 * carry `~terrain.alpineRevision=2,v=1`, the world players get today: a bare `alpine.349433` opens
 * the Alpine ground of before Sierra, a different landscape (raise the v when
 * shared/worldLinkVersion.ts gains a row). --set appends world settings to every link.
 * `shots` is a comma list of names from SHOTS (default all); a shot the world has no place for
 * is skipped with a line saying so.
 *
 * The pad shots stand 10 m out from the first arrival pad, so the parked vehicle is behind the
 * camera, a driver's 2 m over the ground. `pad-monument` looks level along the bearing to the
 * monument, so the horizon runs across the frame and the monument is in it if it can be seen at
 * all (its row gives the distance and how far round the planet that is: the placer keeps the
 * monument over the horizon from the first pad where it can). `pad-road` looks along the road
 * nearest the pad, in the direction that leads toward the monument's road. --toward=x,z aims
 * both level at that point instead: tools/monument-road-sites.ts prints, for every world, the
 * nearest stretch of the monument's road that can be seen from the pad as such a value.
 *
 * The camera aims a far look target at where the round planet draws it (ChaseCamera.ts), so
 * every pose here gives the flat point and none corrects for the curve itself. A target several
 * hundred metres off is drawn well below the level, which is why the pad shots look level at a
 * near point on the bearing and the road's air shot stands over the road's middle.
 *
 * --at=x,z frames the turnout nearest that point in the arrival shots, in place of the one
 * farthest from the pads. The surveyed Alpine valley's arrival court is --at=186,92.8, on a link
 * of the ground before Sierra with the Ascent on, such as `alpine.373048`: it has no turnout of
 * the roads' own, so the outer end of the road marked 'arrival' stands for one there.
 *
 * `spring` frames the hot spring nearest --at (the first one without it) and `monument` the monument,
 * each from the side with the clearest view of it over the ground.
 *
 * Each frame's line prints its pose as a ready --pose value. --pose pins a shot's eye and the
 * point it looks at, so the same ground can be framed on two builds whose roads differ (the
 * classic straight approach against the routed road: take the classic frame, copy its pose, give
 * it to the other run). It applies to every link of the run, so give one link with it.
 *
 * Every take names its renderer and its quality level (desktop 4, phone 2, or --level=N) and refuses a
 * frame drawn by another, so a pair taken on different days or builds matches. Each row records both.
 *
 * Serves this checkout itself and stops it when done; where NEXUS_URL is set (a capture job on
 * Nexus, which serves the checkout already) it uses that server and starts none. Writes a report
 * beside the PNGs.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const KINDS = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'swamp', 'ares']
const args = process.argv.slice(2)
const flags = args.filter(a => a.startsWith('--'))
const [out = '/tmp/road-arrival-shots', list = KINDS.map(kind => kind === 'alpine' ? 'alpine.349433~terrain.alpineRevision=2,v=1' : `${kind}.349433`).join('+'), shotList = 'all'] = args.filter(a => !a.startsWith('--'))
const value = name => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu']
const extra = value('set') ?? ''
const tag = value('tag') ?? ''
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36'
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
const LEVEL = value('level') ? { desktop: +value('level'), phone: +value('level') } : { desktop: 4, phone: 2 }
const SHOTS = ['arrival', 'arrival-air', 'summit', 'summit-air', 'monument-junction', 'monument-road', 'pad-monument', 'pad-road', 'spring', 'monument']
const names = shotList === 'all' ? SHOTS : shotList.split(',')
for (const n of names) if (!SHOTS.includes(n)) { console.log(`unknown shot ${n}; known: ${SHOTS.join(', ')}`); process.exit(1) }
const at = value('at')?.split(',').map(Number) ?? null
if (at && (at.length !== 2 || at.some(n => !Number.isFinite(n)))) { console.log('--at wants x,z'); process.exit(1) }
const toward = value('toward')?.split(',').map(Number) ?? null
if (toward && (toward.length !== 2 || toward.some(n => !Number.isFinite(n)))) { console.log('--toward wants x,z'); process.exit(1) }
const pins = {}
for (const f of flags.filter(f => f.startsWith('--pose='))) {
  const [name, numbers = ''] = f.slice(7).split(':')
  const v = numbers.split(',').map(Number)
  if (!SHOTS.includes(name) || v.length !== 6 || v.some(n => !Number.isFinite(n))) { console.log('--pose wants shot:ex,ey,ez,lx,ly,lz'); process.exit(1) }
  pins[name] = v
}
// The whole job is bounded: a hung page must not hold a capture slot.
setTimeout(() => { console.log('road-arrival-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

let server = null
let base = process.env.NEXUS_URL
if (!base) {
  const { createServer } = await import('vite')
  server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn' })
  await server.listen()
  base = `http://127.0.0.1:${server.httpServer.address().port}/`
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** Runs in the page: the pose for one shot, or a string saying why the world has none. */
const pose = ({ name, pin, at, toward }) => {
  const s = window.mira, t = s.terrain, data = t.data, V = s.game.camera.position.constructor
  const set = (eye, look, fov) => {
    s.camera.setCinematicPose(new V(eye[0], eye[1], eye[2]), new V(look[0], look[1], look[2]), fov)
    s.game.input.external.brakes = true
    return { pose: [...eye, ...look].map(v => +v.toFixed(1)).join(',') }
  }
  if (pin) return set(pin.slice(0, 3), pin.slice(3), name.endsWith('-air') || name === 'monument-road' ? 60 : 62)
  /** The point `back` metres along a road from one of its ends, walking inward. */
  const inward = (pts, fromEnd, back) => {
    let i = fromEnd ? pts.length - 1 : 0, gone = 0
    const step = fromEnd ? -1 : 1
    while (pts[i + step] && gone < back) { gone += Math.hypot(pts[i + step].x - pts[i].x, pts[i + step].z - pts[i].z); i += step }
    return pts[i]
  }
  /** The road that ends nearest a place, and which of its ends. */
  const roadTo = place => {
    let best = null
    for (const road of data.roads) {
      if (road.closed || road.points.length < 12) continue
      for (const fromEnd of [false, true]) {
        const p = fromEnd ? road.points[road.points.length - 1] : road.points[0]
        const d = Math.hypot(p.x - place.x, p.z - place.z)
        if (d <= place.radius + 12 && (!best || d < best.d)) best = { road, fromEnd, d }
      }
    }
    return best
  }
  /** From the road, a little above a driver's eye, or from the air behind the last of the road. */
  const frame = (place, found, air) => {
    const p = inward(found.road.points, found.fromEnd, air ? 60 : 40)
    const l = Math.hypot(place.x - p.x, place.z - p.z) || 1, dx = (place.x - p.x) / l, dz = (place.z - p.z) / l
    if (air) return set([place.x - dx * 90, place.y + 62, place.z - dz * 90], [place.x, place.y, place.z], 60)
    return set([p.x, Math.max(t.heightAt(p.x, p.z), p.y) + 3.4, p.z], [place.x, place.y + 1.2, place.z], 62)
  }
  if (name === 'arrival' || name === 'arrival-air') {
    // The turnout farthest from every arrival pad that a road ends at.
    const pads = data.layout.spawns
    const far = place => Math.min(...pads.map(pad => Math.hypot(pad.x - place.x, pad.z - place.z)))
    const near = place => Math.hypot(place.x - at[0], place.z - at[1])
    // The surveyed valley's arrival court has no turnout of the roads' own (the Ascent levels its
    // 22 m apron there): the outer end of the road marked 'arrival' stands for it.
    const courts = data.roads.filter(road => road.arrives === 'arrival')
      .map(road => ({ place: { x: road.points[0].x, y: road.points[0].y, z: road.points[0].z, radius: 22 }, found: { road, fromEnd: false } }))
    const places = [...(data.roadTurnouts ?? []).map(place => ({ place, found: roadTo(place) })).filter(c => c.found), ...courts]
      .sort((a, b) => at ? near(a.place) - near(b.place) : far(b.place) - far(a.place))
    if (!places.length) return `no turnout with a road ending at it (${(data.roadTurnouts ?? []).length} turnouts on this world)`
    return { ...frame(places[0].place, places[0].found, name === 'arrival-air'), place: places[0].place }
  }
  if (name === 'summit' || name === 'summit-air') {
    const summit = data.roadSummit
    if (!summit) return 'no summit place on this world'
    // A classic top has no built place: the end of the climb stands for it.
    const climb = data.roads.find(road => road.kind === 'volcano')
    const classic = summit.where === 'classic' && climb
    const place = classic ? { ...climb.points[climb.points.length - 1], radius: 9.5 } : summit
    const found = classic ? { road: climb, fromEnd: true } : roadTo(place)
    if (!found) return 'no road ends at the summit place'
    return { ...frame(place, found, name === 'summit-air'), place: { x: place.x, y: place.y, z: place.z, radius: place.radius, where: summit.where } }
  }
  if (name === 'spring' || name === 'monument') {
    const springs = data.lava.pools.filter(p => p.hotSpring).sort((a, b) => at ? Math.hypot(a.x - at[0], a.z - at[1]) - Math.hypot(b.x - at[0], b.z - at[1]) : 0)
    const place = name === 'spring' ? springs[0] : data.monument
    if (!place) return `no ${name === 'spring' ? 'hot spring' : 'monument'} on this world`
    const [back, up, aim] = name === 'spring' ? [30, 13, 1] : [95, 34, 10]
    const y = t.heightAt(place.x, place.z)
    let best = null
    for (let i = 0; i < 16; i++) {
      const dx = Math.cos(i * Math.PI / 8), dz = Math.sin(i * Math.PI / 8)
      let clear = Infinity
      for (let s = 0.3; s <= 1.15; s += 0.05) clear = Math.min(clear, y + aim + (up - aim) * s - t.heightAt(place.x + dx * back * s, place.z + dz * back * s))
      if (!best || clear > best.clear) best = { dx, dz, clear }
    }
    return { ...set([place.x + best.dx * back, y + up, place.z + best.dz * back], [place.x, y + aim, place.z], 60), clear: +best.clear.toFixed(1), place: { x: place.x, y, z: place.z } }
  }
  // The monument's road, where the world has one.
  const index = data.monumentRoad ? data.monumentRoad.road : -1
  const road = data.roads[index]
  if (name === 'pad-monument' || name === 'pad-road') {
    const pad = data.layout.spawns[0], m = data.monument, size = data.size
    if (!pad) return 'no arrival pad on this world'
    if (!m) return 'no monument on this world'
    // The nearest copy of a point on the wrapping world, as an offset from the pad.
    const wrap = v => v - size * Math.floor(v / size + 0.5)
    const curve = s.params.get('world.curve')?.value ?? 0.75
    const R = curve > 0 ? size / (2 * Math.sqrt(Math.PI) * curve) : Infinity
    /** 10 m out from the pad toward a point, a driver's eye over the ground. */
    const stand = (tx, tz) => {
      const dx = wrap(tx - pad.x), dz = wrap(tz - pad.z), d = Math.hypot(dx, dz) || 1
      const x = pad.x + dx / d * 10, z = pad.z + dz / d * 10
      return [x, t.heightAt(x, z) + 2, z]
    }
    /** Level along the bearing to a point: the horizon across the frame. */
    const level = (tx, tz) => {
      const eye = stand(tx, tz)
      const dx = wrap(tx - eye[0]), dz = wrap(tz - eye[2]), d = Math.hypot(dx, dz) || 1
      return { eye, look: [eye[0] + dx / d * 80, eye[1], eye[2] + dz / d * 80], distance: d }
    }
    if (toward) {
      const aim = level(toward[0], toward[1])
      return { ...set(aim.eye, aim.look, 62), toward: toward.join(','), distance: Math.round(aim.distance) }
    }
    if (name === 'pad-monument') {
      const aim = level(m.x, m.z)
      return { ...set(aim.eye, aim.look, 62), distance: Math.round(aim.distance), roundThePlanetDeg: Number.isFinite(R) ? Math.round(aim.distance / R * 180 / Math.PI) : 0, monument: { x: Math.round(m.x), y: Math.round(m.y), z: Math.round(m.z) } }
    }
    // The road nearest the pad, and the way along it that leads toward the monument's road.
    const goal = road ? road.points[0] : m
    let best = null
    for (const r of data.roads) {
      for (let i = 0; i < r.points.length; i++) {
        const d = Math.hypot(wrap(r.points[i].x - pad.x), wrap(r.points[i].z - pad.z))
        if (!best || d < best.d) best = { r, i, d }
      }
    }
    if (!best) return 'no road on this world'
    const along = step => {
      let i = best.i, gone = 0
      const pts = best.r.points
      while (pts[i + step] && gone < 70) { gone += Math.hypot(pts[i + step].x - pts[i].x, pts[i + step].z - pts[i].z); i += step }
      return { p: pts[i], gone, toGoal: Math.hypot(wrap(pts[i].x - goal.x), wrap(pts[i].z - goal.z)) }
    }
    const ways = [along(1), along(-1)].filter(w => w.gone >= 30).sort((a, b) => a.toGoal - b.toGoal)
    if (!ways.length) return `the road nearest the pad (${Math.round(best.d)} m away) is too short to look along`
    const eye = stand(ways[0].p.x, ways[0].p.z)
    return { ...set(eye, [ways[0].p.x, ways[0].p.y + 1, ways[0].p.z], 62), roadFromPadM: Math.round(best.d), roadKind: best.r.kind, monumentRoad: road ? 'laid' : 'none' }
  }
  if (!road) return data.monument ? 'the monument stands without a road' : 'no monument on this world'
  const pts = road.points, origin = pts[0], end = pts[pts.length - 1], mid = pts[pts.length >> 1]
  if (name === 'monument-junction') {
    // A driver on the far side of the road it leaves, about to turn onto it.
    const p = inward(pts, false, 24)
    const l = Math.hypot(p.x - origin.x, p.z - origin.z) || 1, dx = (p.x - origin.x) / l, dz = (p.z - origin.z) / l
    const ex = origin.x - dx * 12, ez = origin.z - dz * 12
    return { ...set([ex, t.heightAt(ex, ez) + 2.4, ez], [origin.x + dx * 14, origin.y + 0.6, origin.z + dz * 14], 62), length: (pts.length - 1) * 4 }
  }
  // The whole road from the air: from over its middle, a little back toward the junction, so
  // neither end is far enough round the planet to drop out of sight.
  const dist = Math.hypot(end.x - origin.x, end.z - origin.z) || 1, dx = (end.x - origin.x) / dist, dz = (end.z - origin.z) / dist
  const back = Math.max(30, dist * 0.25), up = Math.max(70, dist * 0.7)
  return { ...set([mid.x - dx * back, Math.max(origin.y, mid.y, end.y) + up, mid.z - dz * back], [mid.x, mid.y, mid.z], 60), length: (pts.length - 1) * 4 }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const link of list.split('+')) for (const backend of backends) for (const size of sizes) {
    const world = extra ? `${link}${link.includes('~') ? ',' : '~'}${extra}` : link
    const label = link.split('~')[0].replace('.', '-')
    const page = await browser.newPage({ viewport: VIEW[size], deviceScaleFactor: size === 'phone' ? 2 : 1, isMobile: size === 'phone', hasTouch: size === 'phone', ...(size === 'phone' ? { userAgent: PHONE_UA } : {}) })
    const errors = []
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
    page.on('console', m => { if (m.type() === 'error') { errors.push(m.text()); console.error(m.text()) } })
    try {
      await page.goto(`${base}?world=${world}&autoplay=1&vehicle=jet&daydream=0&gfx=${LEVEL[size]}&room=arrivals-${label}-${size}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
      const actual = await page.evaluate(() => window.mira.game.backend)
      if (actual !== backend) throw new Error(`asked for ${backend}, the game drew with ${actual}`)
      // A phone take off the phone's quality profile is a desktop frame at phone size: refuse it.
      const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      if (size === 'phone' && profile !== 'mobile') throw new Error(`phone take resolved the '${profile}' quality profile, not 'mobile'`)
      await page.evaluate(() => {
        const { params, game } = window.mira
        game.quality.setAuto(false)
        params.set('sun.dayLength', 0)
        params.set('sun.spatialScale', 0)
        params.set('bots.keepCount', true); params.set('bots.count', 0)
        params.set('sun.timeOfDay', 13)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      })
      for (const name of names) {
        const posed = await page.evaluate(pose, { name, pin: pins[name] ?? null, at, toward })
        if (typeof posed === 'string') { console.log(`${world} ${name}: skipped, ${posed}`); report.push({ world, shot: name, skipped: posed }); continue }
        // The camera eases to its pose, the ground refines round it and the exposure settles.
        await ticks(page, 240)
        const level = await page.evaluate(() => window.mira.game.quality.governor.level)
        if (level !== LEVEL[size]) throw new Error(`asked for quality level ${LEVEL[size]}, the game is at ${level}`)
        const file = `${label}-${name}-${size}-${actual}${tag ? '-' + tag : ''}.png`
        await page.screenshot({ path: `${out}/${file}` })
        const row = { file, world, backend: actual, level, size, profile, ...posed, pin: `--pose=${name}:${posed.pose}`, errors: errors.splice(0) }
        report.push(row)
        console.log(JSON.stringify(row))
      }
    } catch (error) {
      console.log(`${world} ${size} ${backend}: FAILED, ${String(error).split('\n')[0]}`)
      report.push({ world, size, backend, failed: String(error) })
      process.exitCode = 1
    }
    await page.close()
  }
} finally {
  await browser.close()
  await server?.close()
}
await writeFile(`${out}/report${tag ? '-' + tag : ''}.json`, JSON.stringify(report, null, 1))
