#!/usr/bin/env node
// Frames of every spring mouth and open channel in a list of worlds, and one contact sheet of them
// (#819). A look is judged from these frames; nothing here is a release check.
//
//   node tools/spring-mouth-shots.mjs <page url> <out dir> [alpine:894493,4 ice:1 archipelago:8526 ...]
//
// The page must already be served (on Nexus the capture job does that and passes $NEXUS_URL).
// SIZES=desktop,phone picks the sizes; HOURS=10,22 adds times of day; LEGACY=1 shows saved worlds.
// EXTRA=shadows=0 adds link switches to the page's address (to tell a shadow's edge from a material's).
import { mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(resolve(process.cwd(), 'package.json'))
const { chromium } = require('playwright-core')

const [url, outArg, ...worldArgs] = process.argv.slice(2)
if (!url || !outArg) {
  console.error('usage: node tools/spring-mouth-shots.mjs <page url> <out dir> [type:seed,seed ...]')
  process.exit(2)
}
const out = resolve(outArg)
mkdirSync(out, { recursive: true })
const base = url.replace(/[?#].*$/, '')
const worlds = (worldArgs.length ? worldArgs : ['alpine:894493,4,7', 'ice:1,7,3', 'archipelago:8526,7,3'])
  .flatMap(arg => { const [type, seeds] = arg.split(':'); return seeds.split(',').map(seed => ({ type, seed: Number(seed) })) })
const sizes = (process.env.SIZES ?? 'desktop,phone').split(',')
// LEGACY=1 opens the worlds as saved before #819 (springRevision 0): the old mouths, unmoved ground.
const legacy = process.env.LEGACY === '1'
const hours = (process.env.HOURS ?? '10').split(',').map(Number)
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Mobile Safari/537.36'
// The grey patch right of the arch above the cascade (#875, Alpine 894493): the issue's camera,
// aimed at the ground where the patch was reported (the aim's height is read from the terrain).
const PATCH_875 = { eye: [165, 77, -577], ground: [150, -586], player: [300, 200, -400] }
// Where the owner stood on 23 December in the same world. The mouth he photographed may have moved
// with the new survey, so the aim is the nearest outlet's mouth, found on the page.
const OWNER = { eye: [-241.6, 25.6, -721.2], nearest: true, player: [-400, 200, -900] }

const messages = [], frames = []
const ticks = async (page, n) => {
  const tick = await page.evaluate(() => mira.game.tick)
  await page.waitForFunction(t => mira.game.tick >= t, tick + n, { timeout: 120_000 })
}

const browser = await chromium.launch({
  channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})
try {
  for (const { type, seed } of worlds) for (const size of sizes) {
    const phone = size === 'phone', gfx = phone ? 2 : 3
    const page = await browser.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 932 }, deviceScaleFactor: 1,
      isMobile: phone, hasTouch: phone, ...(phone ? { userAgent: PHONE_UA } : {}),
    })
    const tag = `${legacy ? 'saved-' : ''}${type}-${seed}-${size}`
    page.on('pageerror', e => messages.push({ tag, kind: 'pageerror', text: String(e.stack || e.message).slice(0, 600) }))
    page.on('console', m => {
      if (m.type() === 'error' || /GPUValidationError|Destroyed texture/i.test(m.text())) messages.push({ tag, kind: m.type(), text: m.text().slice(0, 600) })
    })
    // SHADERS=vIceRoofShade: the size of every shader module the page compiles whose source holds
    // that text (a varying's name picks one material), for a cost a frame cannot show.
    if (process.env.SHADERS) await page.addInitScript(mark => {
      window.__shaders = []
      const make = GPUDevice.prototype.createShaderModule
      GPUDevice.prototype.createShaderModule = function (d) {
        if (d?.code?.includes(mark)) window.__shaders.push(`${/@fragment/.test(d.code) ? 'fragment' : 'vertex'} ${d.code.length} chars, ${d.code.split('\n').length} lines${/enable f16/.test(d.code) ? ', f16' : ''}`)
        return make.call(this, d)
      }
    }, process.env.SHADERS)
    console.log('opening', tag)
    await page.goto(`${base}?world=${type}.${seed}~terrain.springRevision=${legacy ? 0 : 1}&autoplay=1&vehicle=buggy&bots=0&daydream=0&gfx=${gfx}&room=springs${Date.now()}${process.env.EXTRA ? '&' + process.env.EXTRA : ''}`,
      { waitUntil: 'domcontentloaded', timeout: 120_000 })
    await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 180_000 })
    await page.addStyleTag({ content: 'body *:not(canvas):not(:has(canvas)), .shell-minimap, .shell-minimap * {visibility:hidden !important;}' })
    const shots = await page.evaluate(({ gfx, legacy, open, owner, patch }) => {
      const { game, params, terrain } = mira
      game.quality.setAuto(false); game.quality.setLevel(gfx); game.input.external.brakes = true
      params.set('gfx.quality', gfx)
      params.set('sun.dayLength', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      const d = terrain.data, shots = []
      if ((d.settings.springRevision ?? 0) !== (legacy ? 0 : 1)) throw Error('wrong spring revision')
      const outlets = d.caverns.filter(c => c.kind === 'spring-outlet')
      for (const [i, c] of outlets.entries()) {
        const at = (s, h, t = 0) => [c.x + c.dirX * s - c.dirZ * t, c.y + h, c.z + c.dirZ * s + c.dirX * t]
        const r = c.springSurvey
        const label = r ? `jointing ${r.jointing.toFixed(2)}, slot ${r.slotLeft.toFixed(1)}/${r.slotRight.toFixed(1)} m, cleft ${r.jointTop.toFixed(1)} m` : ''
        // Stand off down the stream, a little to one side, looking into the mouth; then walk up to it
        // at a driver's eye height from the other bank.
        shots.push({ name: `mouth${i}`, label, eye: at(c.portal - 30, 6, 5), aim: at(c.portal + 2, 4), player: at(-60, 90, 30) })
        shots.push({ name: `near${i}`, label: 'from the bank', eye: at(c.portal - 13, 2.6, -7), aim: at(c.portal + 4, 3.5, 1), player: at(-60, 90, 30) })
        // Nearly straight down on the mouth, stream toward the bottom of the frame: the check that
        // every other pose is aimed at it, and the plan view of what is bare around it.
        shots.push({ name: `top${i}`, label: 'from above', eye: at(c.portal - 8, 55), aim: at(c.portal, 0), player: at(-60, 90, 30) })
        // The mouth frame again from eyes stepping sideways: a surface fighting another for depth
        // changes its pattern from frame to frame, a real edge only shifts.
        if (i === 0) for (let k = 1; k <= 4; k++) shots.push({ name: `strip${k}`, label: `mouth 0, eye ${k * 0.4} m aside`, eye: at(c.portal - 30, 6, 5 + k * 0.4), aim: at(c.portal + 2, 4), player: at(-60, 90, 30) })
        if (i === 0) shots.push({ name: `inside${i}`, label: 'looking out', eye: at(c.length - 2, 2.4), aim: at(c.portal - 4, 2.2), player: at(-60, 90, 30) })
        // Standing in the mouth and looking down at the floor inside: what a driver sees of a pool
        // on the way in, which the far mouth frame shows as a sliver.
        if (i === 0) shots.push({ name: `pool${i}`, label: 'from the mouth, looking down at the floor', eye: at(c.portal + 1, 2.8), aim: at(c.portal + 9, 0), player: at(-60, 90, 30) })
        // OPEN=1: the roof lifted off (the hill and the cave's rock hidden for the frame) and the floor
        // seen from above the tunnel, for what lies on a pool no pose under the roof shows whole.
        if (open && i === 0) shots.push({ name: `open${i}`, label: 'roof hidden, from above', open: true, eye: at((c.portal + c.length) / 2 + 9, 13), aim: at((c.portal + c.length) / 2 - 3, 0), player: at(-60, 90, 30) })
      }
      // A spring whose hill could not carry a roof leaves by an open channel.
      let n = 0
      for (const r of d.lava.rivers) {
        if (!r.source || r.points.length < 9) continue
        if (outlets.some(c => Math.hypot(c.centreX - r.source.x, c.centreZ - r.source.z) < c.clearRadius)) continue
        const head = r.points[0], toe = r.points[8]
        const dx = toe.x - head.x, dz = toe.z - head.z, span = Math.hypot(dx, dz)
        if (span < 1) continue
        const at = (s, h, t) => [head.x + (dx * s - dz * t) / span, head.y + h, head.z + (dz * s + dx * t) / span]
        shots.push({ name: `channel${n++}`, label: 'open channel', eye: at(30, 14, 10), aim: at(3, 1, 0), player: at(60, 90, 30) })
        if (n >= 2) break
      }
      if (owner && outlets.length) {
        const mouth = c => [c.x + c.dirX * c.portal, c.y + 3, c.z + c.dirZ * c.portal]
        const far = c => Math.hypot(mouth(c)[0] - owner.eye[0], mouth(c)[2] - owner.eye[2])
        const c = outlets.reduce((a, b) => (far(b) < far(a) ? b : a))
        shots.push({ name: 'owner', label: `where the owner stood, mouth ${far(c).toFixed(0)} m away`, eye: owner.eye, aim: mouth(c), player: owner.player })
      }
      if (patch) {
        const [x, z] = patch.ground
        shots.push({ name: 'issue875', label: 'issue 875 camera', eye: patch.eye, aim: [x, terrain.heightAt(x, z) + 1, z], player: patch.player })
      }
      // No eye under the hill: a camera inside the ground films the back of it.
      for (const shot of shots) {
        if (shot.name.startsWith('inside') || shot.name.startsWith('pool') || shot.open) continue
        const floor = terrain.heightAt(shot.eye[0], shot.eye[2]) + 1.8
        if (shot.eye[1] < floor) { shot.label += `, eye raised ${(floor - shot.eye[1]).toFixed(1)} m`; shot.eye[1] = floor }
      }
      return shots
    }, { gfx, legacy, open: process.env.OPEN === '1', owner: type === 'alpine' && seed === 894493 ? OWNER : null, patch: type === 'alpine' && seed === 894493 ? PATCH_875 : null })
    await ticks(page, 120)
    // SHOTS=near1,inside0 films only the named poses (a diagnosis seldom needs the whole set).
    const only = process.env.SHOTS?.split(',')
    for (const shot of shots) for (const hour of hours) {
      if (only && !only.includes(shot.name)) continue
      await page.evaluate(({ shot, hour }) => {
        const { game, camera, player, params } = mira, V = game.camera.position.constructor
        const eye = new V(...shot.eye), aim = new V(...(shot.aim ?? shot.player)), pos = new V(...shot.player)
        // Park the vehicle out of frame and hold it there; only the camera is placed.
        player.teleport(pos, 1.28)
        player.body.setBodyType(1, true); player.body.setTranslation(pos, true)
        game.camera.lookAt = function () {
          this.position.copy(eye)
          if (shot.angles) { this.rotation.set(...shot.angles, 0); this.getWorldDirection(aim); aim.add(eye) }
          Object.getPrototypeOf(this).lookAt.call(this, aim)
        }
        camera.setCinematicPose(eye, aim, 80)
        game.camera.position.copy(eye); game.camera.lookAt(aim); game.camera.fov = 80
        camera.cinematic.look.copy(camera.cinematic.target)
        params.set('sun.timeOfDay', hour)
      }, { shot, hour })
      await ticks(page, 25)
      await page.evaluate(h => { const { shell, params } = mira; params.set('sun.timeOfDay', (h * 2 - shell.skyEnvironment().hour + 24) % 24) }, hour)
      await ticks(page, 60)
      if (shot.open) {
        await page.evaluate(() => {
          window.__roof = []
          mira.game.scene.traverse(o => { if (o.isMesh && o.visible && /^(terrain|cave-rock)$/.test(o.material?.name ?? '')) { o.visible = false; window.__roof.push(o) } })
        })
        await ticks(page, 12)
      }
      const file = `${tag}-${shot.name}${hours.length > 1 ? `-h${hour}` : ''}.png`
      await page.screenshot({ path: resolve(out, file), timeout: 30_000 })
      frames.push({ file, type, seed, size, name: shot.name, hour, label: shot.label })
      console.log('captured', file, shot.label)
      if (shot.open) await page.evaluate(() => { for (const o of window.__roof) o.visible = true })
      // PROBE=alpine:near1 reads what the cave's two terrain-material meshes feed that material along
      // a row and a column of this frame's pixels (PROBE_ROW, PROBE_COL; default 600 and 160): which
      // mesh is in front, its insetFrame there (normal, share of the atlas, own occlusion), its height
      // over the terrain, and what the atlas itself holds at that spot. A seam between two meshes on
      // one material is a difference in these numbers.
      if ((process.env.PROBE ?? '').split(',').some(m => m === shot.name || m === `${type}:${shot.name}`)) {
        const rows = await page.evaluate(async ({ index, row, col }) => {
          // The page's own modules (the dev server hands back the instances the game runs): the
          // cave sky access the materials read, and how the atlas packs cavity and occlusion.
          const sky = await import('/src/world/terrain/caves/skyAccessNodes.ts').catch(e => ({ error: String(e) }))
          const cav = await import('/src/world/terrain/cavity.ts').catch(() => null)
          const { game, terrain } = mira, cam = game.camera, V = cam.position.constructor
          const entry = terrain.caverns.entries.filter(e => e.placement.kind === 'spring-outlet')[index]
          const level = entry?.near ?? entry?.far
          if (!level) return ['no cavern level built']
          const meshes = [level.ground, ...level.rock.children].filter(m => m.isMesh && m.geometry.getAttribute('insetFrame'))
          const field = terrain.clip?.field, atlas = field?.atlas.image, cell = terrain.data.cell
          const atlasAt = (x, z) => {
            if (!atlas?.data) return null
            const n = atlas.width, ix = ((Math.round(x / cell + n / 2) % n) + n) % n, iz = ((Math.round(z / cell + n / 2) % n) + n) % n
            const k = (iz * n + ix) * 4, w = atlas.data[k + 3], bits = w % (1024 * 1024)
            const ox = (bits % 1024) * 2 / 1023 - 1, oz = Math.floor(bits / 1024) * 2 / 1023 - 1, oy = Math.max(0, 1 - Math.abs(ox) - Math.abs(oz)), l = Math.hypot(ox, oy, oz)
            const U = cav?.CAVITY_UNPACK, code = Math.floor(atlas.data[k + 1]), hi = U ? Math.floor(code / U.levels) : 0
            const baked = U ? { ao: +((code - hi * U.levels) * U.aoStep + cav.AO_LEAST).toFixed(3), cavity: +(hi * U.cavityStep - 1).toFixed(3) } : null
            return { cell: [ix, iz], baked, h: +atlas.data[k].toFixed(2), g: +atlas.data[k + 1].toFixed(3), b: +atlas.data[k + 2].toFixed(3), n: [ox / l, oy / l, oz / l].map(v => +v.toFixed(3)), sink: Math.floor(w / 2 ** 22) }
          }
          const hit = (px, py) => {
            // The pixel's ray from the camera's world axes and its field of view. Unprojecting through
            // the camera's stored inverse projection gave one direction for every pixel here.
            const nx = px / innerWidth * 2 - 1, ny = 1 - py / innerHeight * 2, t = Math.tan(cam.fov * Math.PI / 360)
            const e = cam.matrixWorld.elements, o = eye.clone()
            const d = new V(e[0], e[1], e[2]).normalize().multiplyScalar(nx * t * innerWidth / innerHeight)
              .add(new V(e[4], e[5], e[6]).normalize().multiplyScalar(ny * t)).add(fwd).normalize()
            let best = null
            for (const m of meshes) {
              const g = m.geometry, P = g.getAttribute('position').array, F = g.getAttribute('insetFrame').array, I = g.getIndex().array
              // The outer rock hangs from the rock mesh at a zero offset of its own: the cave's place is its parent's.
              const place = m.parent?.isMesh ? m.parent.position : m.position
              const ox = o.x - place.x, oy = o.y - place.y, oz = o.z - place.z
              for (let t = 0; t < I.length; t += 3) {
                const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3
                const e1x = P[b] - P[a], e1y = P[b + 1] - P[a + 1], e1z = P[b + 2] - P[a + 2], e2x = P[c] - P[a], e2y = P[c + 1] - P[a + 1], e2z = P[c + 2] - P[a + 2]
                const hx = d.y * e2z - d.z * e2y, hy = d.z * e2x - d.x * e2z, hz = d.x * e2y - d.y * e2x, det = e1x * hx + e1y * hy + e1z * hz
                if (Math.abs(det) < 1e-9) continue
                const sx = ox - P[a], sy = oy - P[a + 1], sz = oz - P[a + 2], u = (sx * hx + sy * hy + sz * hz) / det
                if (u < 0 || u > 1) continue
                const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x, v = (d.x * qx + d.y * qy + d.z * qz) / det
                if (v < 0 || u + v > 1) continue
                const dist = (e2x * qx + e2y * qy + e2z * qz) / det
                if (dist < 0.05 || best && dist >= best.dist) continue
                const f = i => F[I[t] * 4 + i] * (1 - u - v) + F[I[t + 1] * 4 + i] * u + F[I[t + 2] * 4 + i] * v
                // The share and the occlusion are packed per vertex: take each corner apart, as the shader does not.
                const packed = [0, 1, 2].map(j => F[I[t + j] * 4 + 3]), wt = [1 - u - v, u, v]
                const share = packed.reduce((sum, w, j) => sum + (w - 2 * Math.floor(w / 2)) * wt[j], 0)
                const own = packed.reduce((sum, w, j) => sum + Math.floor(w / 2) / 255 * wt[j], 0)
                best = { dist, mesh: m.name, x: o.x + d.x * dist, y: o.y + d.y * dist, z: o.z + d.z * dist, n: [f(0), f(1), f(2)], share, own, mixedW: f(3) }
              }
            }
            return best
          }
          const eye = new V().setFromMatrixPosition(cam.matrixWorld), fwd = new V(); cam.getWorldDirection(fwd)
          const out = [`eye ${eye.toArray().map(v => v.toFixed(1))} (position ${cam.position.toArray().map(v => v.toFixed(1))}) forward ${fwd.toArray().map(v => v.toFixed(2))}`, `meshes ${meshes.map(m => `${m.name} ${m.geometry.getIndex().count / 3} tris`).join(', ')}; atlas ${atlas?.width}; cell ${cell}`]
          // What the TERRAIN material's own branch of the cave sky access sees (skyAccessNodes.ts,
          // the sampleNative branch): each grid's passage weight and crown where the point is inside
          // its plan, the atlas's height there (the carved floor under a hill skin), and the access
          // that follows. skyAccessHere above is the other branch, the one every other material takes.
          const nativeAt = (x, z) => {
            if (!atlas?.data) return NaN
            const n = atlas.width, ax = x / cell + n / 2, az = z / cell + n / 2, ix = Math.floor(ax), iz = Math.floor(az), fx = ax - ix, fz = az - iz
            const r = (i, j) => atlas.data[((((iz + j) % n) + n) % n * n + (((ix + i) % n) + n) % n) * 4]
            return fx + fz <= 1 ? r(0, 0) * (1 - fx - fz) + r(1, 0) * fx + r(0, 1) * fz : r(1, 1) * (fx + fz - 1) + r(1, 0) * (1 - fz) + r(0, 1) * (1 - fx)
          }
          let grids = [], gridNote = ''
          try {
            const acc = await import('/src/world/terrain/caves/skyAccess.ts'), P = await import('/src/world/terrain/caves/skyAccessParams.ts')
            grids = acc.buildAccessGrids(terrain.data).map(g => ({ g, P }))
          } catch (e) { gridNote = ` | grids unread: ${String(e).slice(0, 120)}` }
          const terrainAccess = (x, y, z) => {
            const native = nativeAt(x, z), parts = []
            for (const [k, { g, P }] of grids.entries()) {
              const dx = x - g.x, dz = z - g.z, fi = (dx * g.dirX + dz * g.dirZ - g.s0) / P.ACCESS_CELL, fj = (-dx * g.dirZ + dz * g.dirX - g.t0) / P.ACCESS_CELL
              if (fi < 0 || fj < 0 || fi > g.ns - 1 || fj > g.nt - 1) continue
              const passage = g.terrain ? P.sampleGrid(g, g.terrain.passage, fi, fj) : 1
              const roof = g.baseY + (g.terrain ? P.sampleGrid(g, g.terrain.crown, fi, fj) / Math.max(passage, 0.5) : P.sampleGrid(g, g.roof, fi, fj) - P.ROOF_SKIN)
              const d = P.gridDistanceAt(g, x, y, z, native)
              const access = P.skyAccess(d, Math.max(P.caveFalloff.value, 1e-3), Math.min(1, Math.max(0, P.caveFloor.value)))
              parts.push(`grid ${k} cell ${fi.toFixed(2)},${fj.toFixed(2)} passage ${passage.toFixed(3)} roof ${roof.toFixed(2)} (point ${(y - roof).toFixed(2)}, native ${(native - roof).toFixed(2)} from it) distance ${d.toFixed(2)} access ${access.toFixed(3)}`)
            }
            return `terrain branch: native ${native.toFixed(2)}; ${parts.join('; ') || 'in no grid'}${gridNote}`
          }
          const pixels = []
          for (let x = 40; x <= 720; x += 40) pixels.push([x, row])
          for (let y = col === 0 ? 1e9 : 300; y <= 520; y += 10) pixels.push([col, y])
          let seam = null, last = null
          for (const [px, py] of pixels) {
            const h = hit(px, py)
            if (!h) { out.push(`px ${px},${py} | no inset mesh (the clipmap or sky)`); continue }
            // The first pixel of the row where the outer rock replaces the ground skin: the seam.
            if (py === row && !seam && last?.mesh !== h.mesh && /outer/.test(h.mesh)) seam = h
            if (py === row) last = h
            const l = Math.hypot(...h.n), over = h.y - terrain.heightAt(h.x, h.z), a = atlasAt(h.x, h.z)
            out.push(`px ${px},${py} | ${h.mesh} | at ${h.x.toFixed(2)},${h.y.toFixed(2)},${h.z.toFixed(2)} | over terrain ${over.toFixed(2)} m | normal ${h.n.map(v => (v / l).toFixed(3)).join(',')} | share ${h.share.toFixed(2)} own ao ${h.own.toFixed(2)} | sky access ${sky.skyAccessHere ? sky.skyAccessHere(h.x, h.y, h.z).toFixed(3) : sky.error ?? 'unread'} (slots ${sky.skyAccessSlotsInUse?.()}) | ${terrainAccess(h.x, h.y, h.z)} | atlas ${JSON.stringify(a)}`)
          }
          // The outer rock's vertices within 2 m of that seam point, for why it lies under the hill
          // there. The mesh keeps none of what placed a vertex, so these are worked out again from
          // its FINAL place: the hill before the cave was cut (the placement's own patch), the field's
          // hill share there with the ground taken as that hill (the builder smooths the ground
          // first, so this is close, not exact), the tuck that share implies (cavernVolume.ts: 0.14 m
          // times smoothstep(0.62, 0.98, share), along the hill's normal), and the atlas's sink level
          // under the vertex (0: the clipmap keeps the cell; more: it is holed and the skin draws it).
          if (seam) try {
            const S = await import('/src/world/terrain/caves/cavernShape.ts'), c = entry.placement, half = terrain.data.size / 2
            const rock = meshes.find(m => m.name === seam.mesh), place = rock.parent?.isMesh ? rock.parent.position : rock.position
            const Pn = rock.geometry.getAttribute('position').array, Fn = rock.geometry.getAttribute('insetFrame').array, local = { s: 0, t: 0 }, sample = { value: 0, skin: 0 }, near = []
            // The bank rule of cavernVolume.ts for a surveyed spring, worked from the final vertex:
            // `bank` strips the hill's cover below the lip; `exposed` is what is left of it, by the
            // rule as it was and as it is with the cut yielding near the hill's surface. `aligned`
            // here is the mesh's FINAL normal against the terrain's, so it is the blended one.
            const lerp = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k) }
            const tn = [0, 0, 0]
            const bankAt = (v, i, original) => {
              const endS = S.tunnelEndS?.(c) ?? c.length, sc = Math.min(Math.max(local.s, -c.apron), endS), floorY = S.floorAt(c, sc)
              const e = 0.5, hx = terrain.heightAt(v.x + e, v.z) - terrain.heightAt(v.x - e, v.z), hz = terrain.heightAt(v.x, v.z + e) - terrain.heightAt(v.x, v.z - e)
              tn[0] = -hx; tn[1] = 2 * e; tn[2] = -hz
              const tl = Math.hypot(...tn), fl = Math.hypot(Fn[i * 4], Fn[i * 4 + 1], Fn[i * 4 + 2]) || 1
              const aligned = (Fn[i * 4] * tn[0] + Fn[i * 4 + 1] * tn[1] + Fn[i * 4 + 2] * tn[2]) / (tl * fl)
              const bank = lerp(-4, -1, local.s) * lerp(6.1, 4.55, v.y - floorY), under = original - v.y
              const face = lerp(0.35, 0.92, aligned) * lerp(1.05, 0.1, under), w = Fn[i * 4 + 3]
              return `over floor ${(v.y - floorY).toFixed(2)} | bank ${bank.toFixed(3)} | final normal on hill ${aligned.toFixed(3)} | exposed was ${(face * (1 - bank)).toFixed(3)}, now ${(face * (1 - bank * lerp(0.15, 0.6, under))).toFixed(3)} | mesh share ${(w - 2 * Math.floor(w / 2)).toFixed(2)} normal ${[0, 1, 2].map(k => (Fn[i * 4 + k] / fl).toFixed(2))}`
            }
            const step = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k) }
            for (let i = 0; i < Pn.length; i += 3) {
              const x = Pn[i] + place.x, y = Pn[i + 1] + place.y, z = Pn[i + 2] + place.z, d = Math.hypot(x - seam.x, y - seam.y, z - seam.z)
              if (d < 2) near.push({ x, y, z, d, i: i / 3 })
            }
            near.sort((a, b) => a.d - b.d)
            out.push(`seam at ${seam.x.toFixed(2)},${seam.y.toFixed(2)},${seam.z.toFixed(2)}: ${near.length} outer rock vertices within 2 m (nearest 30 listed); realHole ${c.realHole}`)
            for (const v of near.slice(0, 30)) {
              S.toLocal(c, v.x, v.z, local)
              const original = S.samplePatch(c.ground, c.ground.heights, cell, half, v.x, v.z, true)
              const skin = S.rockField(c, local.s, local.t, v.y, original, sample).skin
              out.push(`rock vertex ${v.d.toFixed(2)} m off | at ${v.x.toFixed(2)},${v.y.toFixed(2)},${v.z.toFixed(2)} | s ${local.s.toFixed(2)} t ${local.t.toFixed(2)} | hill before the cut ${original.toFixed(2)}, vertex ${(original - v.y).toFixed(2)} m under it | hill share ${skin.toFixed(3)} | implied tuck ${(skin > 0.62 ? 0.14 * step(0.62, 0.98, skin) : 0).toFixed(3)} m | drawn terrain ${terrain.heightAt(v.x, v.z).toFixed(2)} | ${bankAt(v, v.i, original)} | atlas sink ${atlasAt(v.x, v.z)?.sink} cell ${atlasAt(v.x, v.z)?.cell}`)
            }
          } catch (e) { out.push(`seam vertices unread: ${String(e.stack || e).slice(0, 300)}`) }
          else out.push('no seam on the probe row: no pixel where the outer rock follows the ground skin')
          return out
        }, { index: Number(shot.name.match(/\d+$/)?.[0] ?? 0), row: Number(process.env.PROBE_ROW ?? 600), col: Number(process.env.PROBE_COL ?? 160) })
        for (const line of rows) console.log('probe', `${tag}-${shot.name}`, line)
      }
      // DIAG=1: the same view with one kind of mesh hidden at a time, to tell which mesh draws what.
      if (process.env.DIAG === '1' && shot.name.startsWith('mouth')) {
        // Every water and ice material in the scene is hidden by itself as well, by name.
        const liquids = await page.evaluate(() => {
          const names = new Set()
          mira.game.scene.traverse(o => { if (o.isMesh && o.visible && /ice|river|still|water|sea|fall|spray|foam|mist/i.test(o.material?.name ?? '')) names.add(o.material.name) })
          return [...names]
        })
        for (const part of ['rock', 'outer', 'ground', ...liquids.map(n => 'liquid:' + n)]) {
          const names = await page.evaluate(part => {
            const { terrain, game } = mira, hidden = [], seen = []
            const hide = o => { if (o && o.visible) { o.visible = false; hidden.push(o) } }
            if (part === 'rock' || part === 'ground' || part === 'outer') for (const e of terrain.caverns.entries) {
              if (e.placement.kind !== 'spring-outlet') continue
              for (const lvl of [e.near, e.far]) {
                if (!lvl) continue
                // 'outer' is the part of the rock that wears the terrain's material.
                if (part === 'outer') for (const child of lvl.rock.children) { hide(child); seen.push(child.name) }
                else { hide(lvl[part]); seen.push(lvl[part]?.name) }
              }
            }
            if (part.startsWith('liquid:')) game.scene.traverse(o => { if (o.isMesh && o.material?.name === part.slice(7)) { seen.push(o.name || o.material.name); hide(o) } })
            window.__diagHidden = hidden
            return [...new Set(seen)]
          }, part)
          await ticks(page, 20)
          const diag = `${tag}-${shot.name}-no-${part.replace(/[^a-z0-9]+/gi, '-')}.png`
          await page.screenshot({ path: resolve(out, diag), timeout: 30_000 })
          console.log('captured', diag, JSON.stringify(names))
          await page.evaluate(() => { for (const o of window.__diagHidden) o.visible = true })
        }
        await ticks(page, 10)
      }
      // DIAG=2: every visible mesh within 70 m of the first mouth's aim, listed and hidden one at a
      // time, for a surface no name search finds. MOUTH picks which mouth frame (default mouth1).
      // MOUTH may list several, and name a world's own: MOUTH=alpine:near1,ice:inside0.
      if (process.env.DIAG === '2' && (process.env.MOUTH ?? 'mouth1').split(',').some(m => m === shot.name || m === `${type}:${shot.name}`)) {
        const near = await page.evaluate(aim => {
          const { game } = mira, V = game.camera.position.constructor, at = new V(...aim), centre = new V(), list = []
          window.__diagNear = []
          game.scene.traverse(o => {
            if (!o.isMesh && !o.isPoints && !o.isLine) return
            for (let p = o; p; p = p.parent) if (!p.visible) return
            const g = o.geometry
            if (!g) return
            if (!g.boundingSphere) g.computeBoundingSphere()
            centre.copy(g.boundingSphere.center).applyMatrix4(o.matrixWorld)
            const d = centre.distanceTo(at) - g.boundingSphere.radius
            if (!(d < 70) || o.isInstancedMesh && d < -400) return
            window.__diagNear.push(o)
            // What the mesh feeds its material: two meshes that share one and still look different
            // differ here (an attribute one lacks, or per-object data such as a spring's ice bounds).
            const attrs = Object.entries(g.attributes).map(([k, a]) => `${k}${a.itemSize}`).join(',')
            const data = Object.entries(o.userData).filter(([, v]) => v?.isVector4 || typeof v === 'number')
              .map(([k, v]) => `${k}=${v.isVector4 ? v.toArray().map(n => +n.toFixed(2)).join('/') : v}`).join(' ')
            list.push(`${o.name || '(unnamed)'} | ${o.material?.name || '(no material name)'} | ${o.type} | order ${o.renderOrder} | ${Math.round(d)} m | parent ${o.parent?.name || o.parent?.type} | ${attrs}${data ? ' | ' + data : ''}`)
          })
          return list
        }, shot.aim)
        for (const [i, line] of near.entries()) {
          await page.evaluate(i => { window.__diagNear[i].visible = false }, i)
          await ticks(page, 12)
          const diag = `${tag}-${shot.name}-hide-${String(i).padStart(2, '0')}.png`
          await page.screenshot({ path: resolve(out, diag), timeout: 30_000 })
          console.log('hidden', diag, line)
          await page.evaluate(i => { window.__diagNear[i].visible = true }, i)
        }
        await ticks(page, 10)
      }
    }
    if (process.env.SHADERS) for (const line of [...new Set(await page.evaluate(() => window.__shaders ?? ['no WebGPU shader hook']))]) console.log('shader', tag, process.env.SHADERS, line)
    await page.close()
  }
  // Two sheets per size, a row for each world so siblings sit side by side: the mouths from down
  // the stream, and the same mouths from the bank and from inside.
  for (const size of sizes) for (const kind of ['sheet', 'close']) {
    const near = f => f.name.startsWith('inside') || f.name.startsWith('near')
    const mine = frames.filter(f => f.size === size && near(f) === (kind === 'close'))
    if (!mine.length) continue
    const cell = size === 'phone' ? { w: 195, h: 422 } : { w: 480, h: 311 }
    const rows = worlds.map(w => mine.filter(f => f.type === w.type && f.seed === w.seed))
    const html = `<body style="margin:0;background:#111;color:#ddd;font:12px sans-serif">${rows.map(row => `<div style="display:flex">${row.map(f =>
      `<figure style="margin:2px;width:${cell.w}px"><img src="file://${resolve(out, f.file)}" style="width:${cell.w}px;height:${cell.h}px;display:block"><figcaption>${f.type} ${f.seed} ${f.name}${hours.length > 1 ? ` ${f.hour}h` : ''}<br>${f.label}</figcaption></figure>`).join('')}</div>`).join('')}</body>`
    const sheetPage = resolve(out, `${kind}-${legacy ? 'saved-' : ''}${size}.html`)
    writeFileSync(sheetPage, html)
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
    await page.goto('file://' + sheetPage)
    await page.screenshot({ path: resolve(out, `${kind}-${legacy ? 'saved-' : ''}${size}.png`), fullPage: true })
    await page.close()
  }
} finally {
  await browser.close()
  writeFileSync(resolve(out, `spring-mouth-shots${legacy ? '-saved' : ''}.json`), JSON.stringify({ frames, messages }, null, 2))
  console.log('frames', frames.length, 'messages', messages.length)
  for (const m of messages.slice(0, 20)) console.log(m.tag, m.kind, m.text.slice(0, 200))
}
