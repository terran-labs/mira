/**
 * World arch (#993) review frames: each look of the monolith standing on a world, with a buggy
 * parked on its forecourt for scale. A capture for review, not a blocking check.
 *
 *   node tools/dev/world-arch/monolith-shots.mjs <out dir|-> [planet:seed,...] [desktop,phone] [0,1,2] [label:hour,...] [real|own] [destination,...]
 *
 * Uses the runner's NEXUS_URL when present. At real sites change the look on
 * the game's arch so the sign, colliders and view belong to the same gateway.
 * Only the isolated 'own' option builds a separate arch, facing the sun.
 * A failed world prints FAILED and the job goes on to the next, exiting 3 at the end.
 * The camera poses are shared by all looks:
 *   middle    30 m from the gateway
 *   near      from the deck, just before the threshold
 *   inside    alongside the inner rim, looking out through the opening
 *   wide      the whole monument with sky over it, eye at driver height
 *   outer, approach, inner    from 197, 150 and 124 m down the approach
 *   far       from 650 m through a long lens: the far level of detail
 *   sign      the glyph row and plate, from the forecourt
 *   foot      where a pier meets the deck and the ground
 *   ledge     under the highest run-off edge, for streaks
 *   close     three quarters on from about 20 m: how deep the bands are and how they sit on the deck
 * The label `card` takes wide and close only, one pair a ring, for choosing between the looks. With
 * destinations named, each light is taken once looking into each of them, and the name says which.
 * The far and approach eyes are found by testing sight lines over the ground (a far take with
 * none is skipped, not saved); a near camera with ground in the way is raised until it sees. The
 * hour `auto` is the one at which the sun stands about ten degrees up, `sunny` the one at which it
 * stands well up, each before the arch's front if it can. With `sunny` the far world is by day too.
 *
 * A take FAILS (its file is named -FAILED and the job exits 3) when the monument's bounds do not
 * project inside a wide, approach or far frame, when hiding the arch changes no draw call, or
 * when the wide frame does not hold the buggy standing level on the deck.
 * The world wraps: before each frame the arch is moved to the image of its site nearest the
 * camera. The HUD and every other DOM layer are hidden. The buggy is given four seconds to rest
 * before the first frame of a look. Writes shots.json beside the PNGs.
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [outArg = '/tmp/world-arch-monolith', worldsArg = 'alpine:373048,desert:558900,ice:526290', sizesArg = 'desktop,phone', looksArg = '0,1,2', hoursArg, siteArg = 'real', intoArg = ''] = process.argv.slice(2)
// NEXUS_OUT, when set, is where the frames go; pass `-` for the first argument then.
const out = process.env.NEXUS_OUT || outArg
const SIZES = { desktop: { width: 1440, height: 900, scale: 1 }, phone: { width: 412, height: 915, scale: 2 } }
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
// 17.3 and 18.6 were both night on Alpine (24 December), so the low-sun hour is found from the sun itself.
const HOURS = (hoursArg ?? 'day:14,golden:auto,night:19').split(',').map(h => { const [label, hour] = h.split(':'); return [label, hour === 'auto' || hour === 'sunny' ? hour : Number(hour)] })
const comparison = ['outer', 'approach', 'inner', 'middle', 'near', 'inside']
const SHOTS = {
  day: ['wide', ...comparison, 'foot'], golden: ['wide', 'approach', 'sign'],
  night: ['wide', ...comparison], study: ['wide', 'approach', 'near', 'inside', 'sign', 'foot'],
  card: ['wide', 'close'],
}
/** The worlds to look into, by recipe; an empty name is the one the arch shows of itself. */
const INTO = intoArg.split(',')
const FRAMED = new Set(['wide', 'outer', 'approach', 'inner', 'far'])
const LOOK_NAMES = ['oculus', 'eclipse', 'helix']
const looks = looksArg.split(',').map(Number)
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('monolith-shots: deadline reached, giving up'); stopServer(); process.exit(2) }, 55 * 60 * 1000).unref()

// A runner that already serves the game hands its address in NEXUS_URL: no server is started then.
const given = process.env.NEXUS_URL
const port = 5600 + Math.floor(Math.random() * 300)
const base = given ? (given.endsWith('/') ? given : `${given}/`) : `http://127.0.0.1:${port}/`
// Vite's own entry, not npx, so the recorded process id is the server itself.
const server = given ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore' })
const serverPid = server?.pid
function stopServer() { try { if (serverPid) process.kill(serverPid) } catch { /* already gone */ } }
for (let i = 0; ; i++) {
  try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
  if (i > 120) { console.log('monolith-shots: the dev server did not start'); stopServer(); process.exit(2) }
  await new Promise(r => setTimeout(r, 500))
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/**
 * Runs in the page: this world's sun (`far` false), or the one the picture in the opening is lit by: its
 * height above the horizon in degrees, and how far it stands before the arch's front (1) or behind it (-1).
 * The scene's directional light is not asked: after dark that is the moon. Null when it cannot be read.
 */
const sunNow = far => {
  const s = window.mira, view = s.worldArch?.view, at = far ? view?.uSun?.value : window.__miraTerminator?.sun
  const [x, y, z] = far ? [at?.x, at?.y, at?.z] : at ?? []
  if (!Number.isFinite(x + y + z)) return null
  const { nx, nz } = window.archSite, flat = Math.hypot(x, z) || 1
  return { deg: Math.atan2(y, flat) * 180 / Math.PI, front: (x * nx + z * nz) / flat }
}
/** How high the sun may stand, degrees: by day it shows the stone's form, low it rakes across it. */
const SUN_UP = { day: [25, 55], auto: [6, 14] }

/** The hour that puts a sun in the band asked for and, of those, most before the arch's front. Leaves the clock there. */
async function hourWith(page, far, [low, high]) {
  const set = async hour => {
    await page.evaluate(({ far, hour }) => {
      const s = window.mira, arch = s.worldArch
      if (far) { arch.options.hour = () => hour; arch.farSun = null; arch.sunLook = 0 } else s.params.set('sun.timeOfDay', hour)
    }, { far, hour })
    // The far sky, light and haze come together some fifteen frames after the sun is handed in.
    await ticks(page, far ? 40 : 8)
    return page.evaluate(sunNow, far)
  }
  let best = null
  for (let hour = 0; hour < 24; hour += 0.5) {
    const sun = await set(hour)
    if (!sun) return null
    const off = Math.max(low - sun.deg, sun.deg - high, 0), front = far ? 0 : sun.front
    if (!best || off < best.off || (off === best.off && front > best.front)) best = { hour, off, front }
  }
  return { hour: best.hour, ...(await set(best.hour)), off: best.off }
}

/** Runs in the page: choose a site, once per page. */
const chooseSite = async ({ wet, own }) => {
  const s = window.mira
  window.archMod = await import('/src/world/arch/archMesh.ts')
  window.archGlyphs = await import('/src/world/arch/archGlyphs.ts')
  window.archMonuments = await import('/src/world/terrain/MonumentSystem.ts')
  const H = window.archH = (await import('/src/world/arch/contract.ts')).ARCH_OPENING_HEIGHT
  const h = (x, z) => s.terrain.heightAt(x, z)
  const liquid = (x, z) => s.terrain.liquidHeightAt?.(x, z) ?? -Infinity
  const start = s.player.position ?? s.game.camera.position
  let best = null
  // The world's own site, in its own pose: the opening's centre and the way its front faces.
  const real = own ? null : (s.terrain.worldArchSite?.() ?? null)
  if (real) {
    const n = real.pose.n, len = Math.hypot(n[0], n[2]) || 1
    best = { x: real.pose.p[0], z: real.pose.p[2], y: real.pose.p[1] - H / 2, nx: n[0] / len, nz: n[2] / len, wet: real.wet, real: true }
  }
  // Otherwise a place found here, kept near the start so it is well inside the wrap tile.
  for (let r = 60; r <= 420 && !best; r += 30) {
    for (let a = 0; a < 24 && !best; a++) {
      const x = start.x + Math.cos(a * 0.2618) * r, z = start.z + Math.sin(a * 0.2618) * r
      const y = h(x, z), sea = liquid(x, z)
      if (!Number.isFinite(y)) continue
      if (wet) {
        if (!(sea - y > 1.5 && sea - y < 4)) continue
        // A shore 25 to 80 m away in some direction: the arch faces it.
        for (let d = 0; d < 16 && !best; d++) {
          const nx = Math.sin(d * 0.3927), nz = Math.cos(d * 0.3927)
          for (let t = 25; t <= 80; t += 5) {
            if (h(x + nx * t, z + nz * t) > liquid(x + nx * t, z + nz * t) + 0.6) { best = { x, z, y: sea + 1, nx, nz, wet: true, real: false }; break }
          }
        }
      } else {
        if (sea > y - 1.5) continue
        let lo = y, hi = y
        for (let k = 0; k < 24; k++) {
          const q = h(x + Math.cos(k * 0.5236) * (k < 12 ? 22 : 45), z + Math.sin(k * 0.5236) * (k < 12 ? 22 : 45))
          lo = Math.min(lo, q); hi = Math.max(hi, q)
        }
        if (hi - lo < 3) best = { x, z, y: hi + 0.3, nx: 0, nz: 1, wet: false, real: false }
      }
    }
  }
  if (!best) throw new Error('no site found')
  best.wrap = s.terrain.wrapSize ?? 0
  window.archSite = best
  window.archColliders = []
  const tick = () => { window.archBuilt?.update(1 / 60); requestAnimationFrame(tick) }
  if (own) requestAnimationFrame(tick)
  return best
}

/** Runs in the page: build the look at the site with its colliders and park the buggy on the forecourt. */
const stand = ({ look, worldLook, name }) => {
  const s = window.mira, site = window.archSite, H = window.archH, V = s.game.camera.position.constructor
  let sun = { x: 0, z: 1 }
  s.game.scene.traverse(o => { if (o.isDirectionalLight && o.intensity > 0) sun = { x: o.position.x - o.target.position.x, z: o.position.z - o.target.position.z } })
  const len = Math.hypot(sun.x, sun.z) || 1
  // A place found here is turned so its front takes the sun. The world's own site keeps its pose.
  if (!site.real && !site.wet) { site.nx = sun.x / len; site.nz = sun.z / len }
  const frontLit = (sun.x * site.nx + sun.z * site.nz) / len > 0
  const yaw = Math.atan2(site.nx, site.nz)
  // Local (right, n) to world: +z is n, +x is the right of a driver coming in.
  const world = (lx, lz) => ({ x: site.x + lx * Math.cos(yaw) + lz * Math.sin(yaw), z: site.z - lx * Math.sin(yaw) + lz * Math.cos(yaw) })
  const ground = (lx, lz) => { const p = world(lx, lz); return s.terrain.heightAt(p.x, p.z) - site.y }
  let built, buildMs = null
  if (site.real) {
    built = s.worldArch?.arch
    if (!built || !built.group.parent) throw new Error('No live gateway at the site')
  } else {
    const before = window.archBuilt
    const material = before?.material
    before?.dispose()
    for (const c of window.archColliders) if (c.isValid()) s.game.world.removeCollider(c, true)
    window.archColliders = []
    const t0 = performance.now()
    built = window.archMod.buildArch(look, {
      look: worldLook, designation: window.archGlyphs.archDesignation(name, 98), wet: site.wet, ground,
      groundDrop: Math.max(0, -ground(0, 0)),
    }, material)
    buildMs = +(performance.now() - t0).toFixed(1)
    built.seat(site.x, site.y + H / 2, site.z, yaw)
    built.setDestinationIndex(3)
    s.game.scene.add(built.group)
    // The same boxes the game gives it, so the buggy stands on the deck.
    const origin = { x: site.x, y: site.y + H / 2, z: site.z, scale: 1 }
    for (const spec of built.colliders) window.archColliders.push(s.game.world.createCollider(window.archMonuments.monumentColliderDesc(spec, origin, yaw).desc))
  }
  window.archBuilt = built
  window.archWorld = world
  window.archYaw = yaw
  window.archImage = { x: 0, z: 0 }
  // The buggy on the forecourt, left of the approach line and clear of the floor plates, nose to the door.
  // Near the forecourt's front left corner, so the wide camera sees it over the deck's edge.
  const car = world(-12.5, 12)
  s.player.teleport(new V(car.x, site.y + 1.1, car.z), yaw + Math.PI)
  // How far the ground falls away under the deck: what the plinth has to make up.
  let low = 0
  for (const [lx, lz] of [[-16, 15], [16, 15], [-16, -7], [16, -7], [0, 15], [0, -7]]) low = Math.min(low, ground(lx, lz))
  return { site, yaw, buildMs, vertices: built.lods.map(m => m.geometry.attributes.position.count), destination: s.worldArch?.destination()?.recipe, triangles: built.triangles, top: built.top, height: +(built.top + H / 2).toFixed(1), terraces: built.terraces, colliders: built.colliders.length, frontLit, deckAboveLowestGround: +(-low).toFixed(1) }
}

/** Runs in the page: aim the camera for a shot and choose the detail level for its distance. */
const aim = ({ shot }) => {
  const s = window.mira, site = window.archSite, built = window.archBuilt, V = s.game.camera.position.constructor
  const cam3 = s.game.camera
  // The three rings share one camera, including where the deck is above the grass.
  const Ht = 30, aspect = cam3.aspect || 1.6
  // How far back a lens must stand to hold the whole height with sky over it, and the whole width.
  const fit = fov => { const t = Math.tan(fov * Math.PI / 360); return Math.max((0.72 * Ht) / t, 21 / (t * aspect)) }
  const dWide = fit(50)
  const ledgeY = Ht - 1
  // A tall screen: the ring in the upper two thirds, seen from over any dune that hides its foot.
  const tall = aspect < 1
  const spec = {
    wide: { cam: [-0.28 * dWide, 'eye', 0.96 * dWide], at: [0, Ht * 0.48 - (tall ? dWide * 0.105 : 0), 0], fov: 50 },
    outer: { cam: [0, 'eye', 197], at: [0, Ht * 0.46, 0], fov: 50 },
    approach: { cam: [0, 'eye', 150], at: [0, Ht * 0.46, 0], fov: 50 },
    inner: { cam: [0, 'eye', 124], at: [0, Ht * 0.46, 0], fov: 50 },
    far: { cam: [-70, 'eye', 650], at: [0, Ht * 0.5, 0], fov: 18 },
    middle: { cam: [-5, 1.65, 29.6], at: [0, 11, 0], fov: aspect < 1 ? 109 : 67 },
    // From the right: the buggy stands at the left foot, clear of the lens. A tall screen holds the near half.
    close: tall ? { cam: [15, 2.2, 19], at: [9.5, 12, 0], fov: 84 } : { cam: [14, 2.2, 17], at: [3, 12.5, 0], fov: 70 },
    near: { cam: [-6.8, 1.6, 8], at: [-8, 3.8, 0], fov: 78 },
    inside: { cam: [8.2, 1.6, 1.4], at: [10.2, 1.9, -0.3], fov: 76 },
    sign: { cam: [-10, 1.65, 9], at: [-13, 1.1, 2], fov: 50 },
    foot: { cam: [-22, 1.5, 10], at: [-12.5, 1.2, 2.5], fov: 53 },
    ledge: { cam: [-13, ledgeY - 1, 15], at: [-5, ledgeY - 1.5, 2], fov: 46 },
  }[shot]
  const surface = (x, z) => Math.max(s.terrain.heightAt(x, z), s.terrain.liquidHeightAt?.(x, z) ?? -Infinity)
  // Whether the ground leaves a straight line clear from an eye to a point.
  const sight = (cx, cy, cz, tx, ty, tz) => {
    for (let k = 1; k < 60; k++) {
      const f = (k / 60) * 0.97
      if (surface(cx + (tx - cx) * f, cz + (tz - cz) * f) > cy + (ty - cy) * f - 0.5) return false
    }
    return true
  }
  // The first eye, 1.6 m above the ground, that sees the monument from foot to top: distances
  // in order, and at each the bearings in order (degrees off the approach line, front half).
  const search = (distances, bearings) => {
    for (const d of distances) for (const bearing of bearings) {
      const r = bearing * Math.PI / 180, p = window.archWorld(Math.sin(r) * d, Math.cos(r) * d)
      const ey = surface(p.x, p.z) + 1.6
      if (sight(p.x, ey, p.z, site.x, site.y + 3, site.z) && sight(p.x, ey, p.z, site.x, site.y + Ht, site.z)) return { x: p.x, y: ey, z: p.z, bearing, d }
    }
    return null
  }
  const sweep = step => { const out = [0]; for (let a = step; a <= 80; a += step) out.push(-a, a); return out }
  let c, y, t = window.archWorld(spec.at[0], spec.at[2]), raised = 0, bearing = null
  const targetY = site.y + spec.at[1]
  const found = shot === 'far' ? search([650, 600, 550, 500, 450, 400], sweep(10))
    : ['outer', 'approach', 'inner'].includes(shot) ? search([spec.cam[2]], [0, -5, 5, -12, 12, -20, 20, -30, 30]) : null
  // No clear sight line: no frame. A raised camera is not a sight line (the first far takes were the inside of a cliff).
  if (shot === 'far' && !found) return { skip: true }
  if (found) {
    c = { x: found.x, z: found.z }; y = found.y; bearing = found.bearing
    t = { x: site.x, z: site.z }
  } else {
    let [side, , ahead] = spec.cam
    if (shot === 'wide') {
      // Nothing built may stand between the eye and the ring: a phone's eye is far enough back for a space base to.
      const open = degrees => {
        const r = degrees * Math.PI / 180, eye = window.archWorld(Math.sin(r) * dWide, Math.cos(r) * dWide), ey = Math.max(surface(eye.x, eye.z), site.y) + 1.6
        return [[0, 3], [0, Ht - 2], [-15, 10], [15, 10]].every(([across, up]) => {
          const to = window.archWorld(across, 0), dx = to.x - eye.x, dy = site.y + up - ey, dz = to.z - eye.z, d = Math.hypot(dx, dy, dz)
          return !s.game.world.castRay({ origin: { x: eye.x, y: ey, z: eye.z }, dir: { x: dx / d, y: dy / d, z: dz / d } }, Math.max(1, d - 26), true, 8)
        })
      }
      bearing = [-16, 16, -28, 28, 0, -40, 40, -52, 52].find(open) ?? null
      if (bearing !== null) { side = Math.sin(bearing * Math.PI / 180) * dWide; ahead = Math.cos(bearing * Math.PI / 180) * dWide }
    }
    c = window.archWorld(side, ahead)
    // Driver's eye height, and for the wide frame never below the deck, so the buggy on it is not hidden by its edge.
    y = spec.cam[1] === 'eye' ? Math.max(surface(c.x, c.z) + 1.6, shot === 'wide' ? site.y + 1.6 : -Infinity) : Math.max(surface(c.x, c.z) + 1.2, site.y + spec.cam[1])
    // A near camera is raised until no ground stands between it and what it looks at.
    const foot = tall && shot === 'wide' ? [[-16, 8], [0, 14], [16, 8]].map(([across, ahead]) => window.archWorld(across, ahead)) : []
    for (; raised < 60; raised += 2) if ((foot.length > 0 || sight(c.x, y + raised, c.z, t.x, targetY, t.z)) && foot.every(f => sight(c.x, y + raised, c.z, f.x, site.y + 1, f.z))) break
    y += raised
  }
  s.camera.setCinematicPose(new V(c.x, y, c.z), new V(t.x, targetY, t.z), spec.fov)
  const distance = Math.hypot(c.x - site.x, c.z - site.z)
  for (let i = 0; i < 3; i++) built.selectLod(distance)
  return { wanted: [c.x, y, c.z].map(v => +v.toFixed(1)), raised, bearing, distance: +distance.toFixed(1), fov: spec.fov }
}

/**
 * Runs in the page, once the camera has settled: move the arch to the image of its site nearest
 * the camera, then say where the camera is, whether the monument's bounds project inside the
 * frame, and whether the arch is being drawn at all.
 */
const check = async () => {
  const s = window.mira, site = window.archSite, H = window.archH, built = window.archBuilt
  const cam = s.game.camera, V = cam.position.constructor
  const size = site.wrap
  if (size > 0) {
    const ix = Math.round((cam.position.x - site.x) / size) * size, iz = Math.round((cam.position.z - site.z) / size) * size
    if (ix !== window.archImage.x || iz !== window.archImage.z) {
      window.archImage = { x: ix, z: iz }
      built.group.position.set(site.x + ix, site.y + H / 2, site.z + iz)
      built.group.updateMatrix()
      built.group.updateMatrixWorld(true)
    }
  }
  const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  await frame()
  cam.updateMatrixWorld(true)
  const Ht = built.top + H / 2
  let inside = true, behind = false, maxX = 0, maxY = 0
  for (const lx of [-17, 17]) for (const ly of [0, Ht]) for (const lz of [-4, 4]) {
    const p = window.archWorld(lx, lz)
    const v = new V(p.x + window.archImage.x, site.y + ly, p.z + window.archImage.z).project(cam)
    if (!(v.z < 1)) behind = true
    maxX = Math.max(maxX, Math.abs(v.x)); maxY = Math.max(maxY, Math.abs(v.y))
    if (!(Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 && v.z < 1)) inside = false
  }
  const info = s.game.renderer.info
  await frame(); const shown = info.render.drawCalls
  built.group.visible = false; await frame(); const hidden = info.render.drawCalls
  built.group.visible = true; await frame()
  const level = built.lods.findIndex(m => m.visible)
  const body = s.player.body, q = body?.rotation?.(), at = body?.translation?.()
  const car = at ? new V(at.x + window.archImage.x, at.y, at.z + window.archImage.z).project(cam) : null
  return {
    camera: [cam.position.x, cam.position.y, cam.position.z].map(v => +v.toFixed(1)), image: window.archImage,
    quality: s.params.get('gfx.quality').value, bases: s.params.get('world.spaceBases').value,
    seedInGame: s.params.get('world.seed').value, sunHour: s.params.get('sun.timeOfDay').value,
    pictureVisible: !!s.worldArch?.view?.apertureMesh?.visible,
    inside, behind, reach: [+maxX.toFixed(2), +maxY.toFixed(2)], draws: shown - hidden, level,
    buggyInFrame: car ? Math.abs(car.x) <= 0.95 && Math.abs(car.y) <= 0.95 && car.z < 1 : null,
    buggyUp: q ? +(1 - 2 * (q.x * q.x + q.z * q.z)).toFixed(3) : null,
    buggyAboveFoot: at ? +(at.y - site.y).toFixed(2) : null,
  }
}

// Chrome: a running one over CHROME_CDP (a DevTools address), else the binary at CHROME_PATH,
// else the installed Chrome channel.
const chromeArgs = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
const browser = process.env.CHROME_CDP
  ? await chromium.connectOverCDP(process.env.CHROME_CDP)
  : await chromium.launch({ headless: true, args: chromeArgs, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }) })
const report = []
let failed = 0
const WORLD_LOOK = { volcanic: 0, desert: 1, alpine: 2, archipelago: 3, ice: 4, obsidian: 5, badlands: 6, moon: 7, swamp: 8, ares: 9 }
const WORLD_NAME = { alpine: 'Velmora', ares: 'Mars', archipelago: 'Ostrathe IV', ice: 'Caldune', swamp: 'Nymara', volcanic: 'Kalraith', moon: 'Selune', desert: 'Zanthe', obsidian: 'Morvane', badlands: 'Torrith' }
try {
  for (const spec of worldsArg.split(',')) {
    const [planet, seed] = spec.split(':')
    for (const sizeName of sizesArg.split(',')) {
      const size = SIZES[sizeName]
      // A phone frame is a phone page: src/core/device.ts tells a phone by its user agent, not its size.
      const page = await browser.newPage({
        viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale,
        ...(sizeName === 'phone' ? { isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } : {}),
      })
      try {
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.goto(`${base}?autoplay=1&vehicle=buggy&planet=${planet}&seed=${seed}&gfx=4`)
      await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 240000 })
      const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      const wanted = sizeName === 'phone' ? 'mobile' : profile
      if (profile !== wanted) throw new Error(`${planet} ${sizeName}: the page runs the ${profile} profile, not mobile; its frames would be mislabelled`)
      console.log(`${planet}:${seed} ${sizeName} profile ${profile}`)
      await page.evaluate(() => {
        const s = window.mira
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('weather.storminess', 0)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
        const device = s.game.renderer.backend?.device
        window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!device }
        if (device) for (const [name, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
          const original = device[name].bind(device)
          device[name] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
        }
      })
      // Let the page finish its own first builds, so what follows is counted apart from them.
      await ticks(page, 240)
      if (siteArg !== 'own') {
        // The address sets no registry value: the arch is turned on in the page, as the room's only
        // player, and the world then reports its site (as tools/dev/world-arch/first-drive.mjs does).
        const on = await page.evaluate(() => {
          const m = window.mira
          window.archOnBefore = { ...window.gpuBuilt }
          let error = null
          try {
            m.params.set('world.spaceBases', 2)
            m.params.set('world.arch', true)
          } catch (e) { error = String(e) }
          return { arch: m.params.get?.('world.arch')?.value ?? null, error }
        })
        try {
          await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.terrain.worldArchSite?.() && !!window.mira.worldArch.view, null, { timeout: 120000 })
        } catch {
          throw new Error(`no arch site, or no ring on it, 120 s after world.arch was set: ${JSON.stringify(on)}`)
        }
        await ticks(page, 180)
        const cost = await page.evaluate(() => ({ modules: window.gpuBuilt.modules - window.archOnBefore.modules, pipelines: window.gpuBuilt.pipelines - window.archOnBefore.pipelines }))
        // What the game built while its own arch and the cleared ground first appeared, in view and uncovered.
        console.log(`ARCH-ON ${planet} ${sizeName} world.arch=${on.arch} pipelines=${cost.pipelines} modules=${cost.modules}`)
      }
      const site = await page.evaluate(chooseSite, { wet: planet === 'archipelago', own: siteArg === 'own' })
      console.log(`SITE ${planet}:${seed} ${sizeName} ${JSON.stringify(site)}`)
      for (const [label, wantedHour] of HOURS) {
        let hour = wantedHour
        if (typeof hour === 'string') {
          const found = await hourWith(page, false, hour === 'sunny' ? SUN_UP.day : SUN_UP.auto)
          if (!found || found.deg < 2) throw new Error(`no hour with the sun up for ${label}: ${JSON.stringify(found)}`)
          hour = found.hour
          console.log(`HOUR ${planet} ${label} hour=${hour} sunHeight=${found.deg.toFixed(1)} front=${found.front.toFixed(2)}${found.off > 0 ? ' (the nearest there is)' : ''}`)
        }
        await page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), hour)
        await ticks(page, 60)
        for (const into of INTO) for (const look of looks) {
          const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
          const standing = { look, worldLook: WORLD_LOOK[planet], name: WORLD_NAME[planet] ?? planet }
          if (site.real) {
            await page.evaluate(index => window.mira.params.set('arch.look', index), look)
            await ticks(page, 30)
          } else {
            await page.evaluate(stand, standing)
            await ticks(page, 30)
          }
          // Twice: on the first pass of a page the game's own arrival can still move the buggy back.
          const placed = await page.evaluate(stand, standing)
          await page.evaluate(aim, { shot: 'wide', look })
          // Four seconds for the buggy to come to rest before any frame of this look.
          await ticks(page, 240)
          // The world asked for, from the forecourt: its picture is only made with a vehicle near.
          if (into && look === looks[0]) {
            for (let i = 0; i < 12 && await page.evaluate(() => window.mira.worldArch.destination?.()?.recipe) !== into; i++) {
              await page.evaluate(() => window.mira.worldArch.step(1))
              await ticks(page, 30)
            }
            await page.waitForFunction(into => window.mira.worldArch.destination?.()?.recipe === into && window.mira.worldArch.pictureSite?.() !== null, into, { timeout: 60000 })
            await ticks(page, 180)
          }
          // Once a light, with the opening in view: only then is its sun followed.
          if (wantedHour === 'sunny' && site.real && look === looks[0]) {
            const far = await hourWith(page, true, SUN_UP.day)
            console.log(`FAR-HOUR ${planet} ${label} ${far ? `hour=${far.hour} sunHeight=${far.deg.toFixed(1)}` : 'unread: the picture keeps its own hour'}`)
          }
          const rest = await page.evaluate(() => { const v = window.mira.player.velocity ?? window.mira.player.body?.linvel?.(); return v ? Math.hypot(v.x, v.y, v.z) : null })
          for (const shot of SHOTS[label] ?? ['wide', 'sign']) {
            const aimed = await page.evaluate(aim, { shot, look })
            if (aimed.skip) { console.log(`SKIP ${planet} ${sizeName} ${label} ${LOOK_NAMES[look]} ${shot}: no eye from 400 to 650 m in the front half sees the monument from foot to top`); continue }
            await ticks(page, 40)
            // Once for the wrap image, once more after the arch may have moved.
            await page.evaluate(check)
            await ticks(page, 50)
            const seen = await page.evaluate(check)
            // The wide frame must also hold the buggy, standing level on the deck.
            const buggyOk = shot !== 'wide' || (seen.buggyInFrame === true && seen.buggyUp > 0.97 && seen.buggyAboveFoot > 0.2 && seen.buggyAboveFoot < 1.3)
            const matched = siteArg === 'own' || (seen.seedInGame === Number(seed) && seen.bases === 2)
            const ok = matched && seen.draws > 0 && (!FRAMED.has(shot) || seen.inside) && buggyOk
            const file = `${out}/${planet}-${sizeName}-${label}${into && `-into-${into}`}-${LOOK_NAMES[look]}-${shot}${ok ? '' : '-FAILED'}.png`
            await page.screenshot({ path: file })
            if (!ok) failed++
            report.push({ file, planet, seed, size: sizeName, label, into, hour, look, shot, ok, ...aimed, ...seen })
            console.log(`SHOT ${file} ok=${ok} inside=${seen.inside} draws=${seen.draws} level=${seen.level} distance=${aimed.distance} raised=${aimed.raised} bearing=${aimed.bearing} wanted=${aimed.wanted.join(',')} camera=${seen.camera.join(',')} image=${seen.image.x},${seen.image.z} reach=${seen.reach.join(',')} buggyInFrame=${seen.buggyInFrame} buggyUp=${seen.buggyUp} buggyAboveFoot=${seen.buggyAboveFoot}`)
          }
          // What the cheap switches build, from the forecourt.
          await page.evaluate(aim, { shot: 'sign', look })
          const stats = await page.evaluate(async () => {
            const a = window.archBuilt
            const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            await frame()
            const built0 = { ...window.gpuBuilt }
            const destination = a.material.uniforms.destination.value.y
            a.setDestinationIndex(6, 0.5); a.pulsePlate(1); await frame()
            a.selectLod(300); await frame(); a.selectLod(900); await frame(); a.selectLod(10); await frame()
            a.setDestinationIndex(destination)
            return { switchModules: window.gpuBuilt.modules - built0.modules, switchPipelines: window.gpuBuilt.pipelines - built0.pipelines }
          })
          const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
          const row = { planet, seed, size: sizeName, label, hour, look: LOOK_NAMES[look], ...placed, buggySpeedAtFirstFrame: rest, ...stats, buildModules: after.modules - before.modules, buildPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0) }
          report.push(row)
          console.log(`RESULT ${planet} ${sizeName} ${label} ${LOOK_NAMES[look]} triangles=${placed.triangles.join('/')} buildMs=${placed.buildMs} colliders=${placed.colliders} topAboveOpeningCentre=${placed.top.toFixed(1)} heightAboveDeck=${placed.height} frontLit=${placed.frontLit} deckAboveLowestGround=${placed.deckAboveLowestGround} terraces=${placed.terraces} switchPipelines=${stats.switchPipelines} switchModules=${stats.switchModules} buildPipelines=${row.buildPipelines} buggySpeed=${rest} errors=${row.errors.length}`)
          for (const e of row.errors) console.log(`  ${e.slice(0, 300)}`)
        }
      }
      } catch (e) {
        // One world failing does not end the job: say so, go on, exit 3 at the end.
        failed++
        console.log(`FAILED ${planet} ${sizeName} ${String(e?.message ?? e).split('\n')[0].slice(0, 400)}`)
      } finally {
        await page.close().catch(() => {})
      }
    }
  }
} finally {
  await writeFile(`${out}/shots.json`, JSON.stringify(report, null, 1))
  await browser.close()
  stopServer()
}
console.log(`monolith-shots: ${failed} failed takes`)
if (failed > 0) process.exit(3)
