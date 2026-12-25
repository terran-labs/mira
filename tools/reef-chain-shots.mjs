/**
 * Issue 710: the owner's staghorn on Archipelago seed 8526 (root 208.0, -60.0, 651.7), with an
 * Omega driven into it as the owner's was, north along +z with the coral by its right front wheel.
 * A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/reef-chain-shots.mjs http://127.0.0.1:5613/ /tmp/out [after|before|still] [--phone|--desktop] [--webgl] [--kind=staghorn|fan|anemone]
 *
 * `--kind=fan` or `--kind=anemone` films the drawn sea fan or anemone crown nearest the owner's pose
 * instead, the camera 9.5 m east of it. `still` leaves the plant untouched: the Omega parked 40 m
 * away, three frames from the same camera, no clip (for comparing the look of one build with
 * another; it sets no world setting, so it runs on builds without this change).
 *
 * `before` is the same build with `world.plantChain=0`: the soft reef as on beta v26.12.1409, drawn
 * by the sea wake and pressed to the keel. `after` is the jointed springs. Both: the Omega starts
 * 14 m south, already rolling north at about 2 m/s before the first frame (the filming rule: nothing
 * starts on frame one), drives into the coral, holds against it, then backs away. Frames are taken
 * from the owner's own camera (217.6, -57.6, 651.2, looking at his Omega's place), with the game
 * paused for each. Writes frames, a clip (clip-<size>.mp4 at 15 frames a second of game time)
 * and trace-<size>.json: per frame the Omega's position and speed and the coral's spring lean.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5613/', out = '/tmp/mira-710/shots', mode = 'after', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const webgl = flags.includes('--webgl')
await mkdir(out, { recursive: true })
// A hung page must not hold a heavy slot.
setTimeout(() => { console.log('reef-chain-shots: deadline reached, giving up'); process.exit(2) }, 20 * 60 * 1000).unref()

const kind = flags.find(f => f.startsWith('--kind='))?.split('=')[1] ?? 'staghorn'
/** Metres west of the root the Omega's line runs: 0 a straight hit, larger a side swipe, upper stalks only or a near miss. */
const OFFSET = Number(flags.find(f => f.startsWith('--offset='))?.split('=')[1] ?? 1)
/** `--top`: the camera above the plant looking down, to see what a hull covers. `--set=id=value`: a setting for the run. */
const TOP = flags.includes('--top')
const SETS = flags.filter(f => f.startsWith('--set=')).map(f => f.slice(6).split('=')).map(([id, v]) => [id, Number(v)])
const tag = (flags.some(f => f.startsWith('--offset=')) ? `${kind}${OFFSET}` : kind) + (TOP ? '-top' : '') + SETS.map(([id, v]) => `-${id.split('.').pop()}${v}`).join('')
const LAND = ['bush', 'cactus', 'fern', 'paddle', 'rosette']
const KIND_ID = { staghorn: 3, fan: 6, anemone: 9, kelp: -1, seaweed: -1, lantern: -1, bush: -1, cactus: -1, fern: -1, paddle: -1, rosette: -1 }[kind]
if (KIND_ID === undefined) throw new Error(`unknown --kind=${kind}`)
const chain = mode === 'before' ? '~world.plantChain=0' : ''
/** The world to film in, as a world link (`--world=mire.562949`); Archipelago 8526, the owner's, by default. */
const world = flags.find(f => f.startsWith('--world='))?.split('=')[1] ?? 'archipelago.8526'
const url = `${base}?autoplay=1&vehicle=omega&world=${world}${chain}&gfx=4&daydream=0${webgl ? '&webgl=1' : ''}`

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone'
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    // The static server answers no POST (the game's own reports home): not the page's fault.
    page.on('console', m => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(url)
    // Entry done (the veil lifted and the arrival over): a pose set before it is put back at the pad.
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await checkProfile(page, phone, 'reef-chain-shots')
    await endArrival(page)
    await page.evaluate((sets) => {
      const s = window.mira
      s.game.quality.setAuto(false)
      for (const [id, v] of sets) s.params.set(id, v)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13.9)
      s.params.set('weather.storminess', 0)
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    }, SETS)
    const ticks = async n => {
      const from = await page.evaluate(() => window.mira.game.tick)
      await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
    }
    await ticks(480)
    // The owner's staghorn, or the drawn form of the kind nearest his pose on level bed.
    // Kelp: the tall stalk (6 to 14 m) nearest the owner's pose with level bed round it.
    const KELP = !['kelp', 'seaweed', 'lantern', ...LAND].includes(kind) ? null : await page.evaluate(({ kind, land }) => {
      const s = window.mira, t = s.terrain
      let best = null
      // Kelp from its own buckets; seaweed and lantern plumes from the seabed's shafts (seaShaft.ts);
      // bushes and small cacti from the forest (species 2 and 3, five floats a tree); ferns from their
      // stands' instances; succulent paddles and rosettes from the groves' items.
      let list = []
      if (kind === 'kelp') list = (t.seabed?.kelpBuckets ?? []).flat()
      else if (kind === 'seaweed' || kind === 'lantern') list = [...(t.seabed?.shafts?.cells?.values() ?? [])].flat().filter(sh => sh.kind === kind)
      else if (kind === 'bush' || kind === 'cactus') {
        const tr = (t.sampler?.data ?? t.data).trees
        for (let i = 0; i < tr.length; i += 5) {
          const sp = tr[i + 4] | 0, sc = tr[i + 3]
          if (kind === 'bush' ? sp === 2 : sp === 3 && sc < 1) list.push({ x: tr[i], y: tr[i + 1], z: tr[i + 2], height: (kind === 'bush' ? 1.5 : 5.4) * sc })
        }
      } else if (kind === 'fern') {
        const m = new s.game.camera.matrix.constructor()
        for (const st of t.cascadeFerns?.stands ?? []) {
          const mesh = st.meshes[0]
          // A stand's instances sit about its mesh, which stands at the stand's place.
          for (let i = 0; i < mesh.count; i++) { mesh.getMatrixAt(i, m); const e = m.elements; list.push({ x: e[12] + mesh.position.x, y: e[13] + mesh.position.y, z: e[14] + mesh.position.z, height: 2 }) }
        }
      } else {
        for (const it of t.succulents?.items ?? []) if (it.kind === (kind === 'paddle' ? 'paddles' : 'rosettes')) list.push({ x: it.x, y: it.y, z: it.z, height: Math.max(it.colliderHalfH * 2, it.minCanopyClearY ?? 0) })
      }
      const ref = land ? s.player.body.translation() : { x: 207.6, z: 650.8 }
      for (const k of list) {
        if (kind === 'kelp' ? (k.height < 6 || k.height > 14) : !land && k.height < 2.2) continue
        if (land && t.liquidKindAt?.(k.x - 1, k.z - 7)) continue
        let rough = 0
        // Level enough to drive (14 m south to 8 m north of it).
        for (let a = -14; a <= 8; a += 2) rough = Math.max(rough, Math.abs(t.heightAt(k.x - 1, k.z + a) - k.y))
        // Ferns grow on the cascades' sloping banks: a steeper start is still drivable.
        if (rough > (kind === 'fern' ? 3 : 1.5)) continue
        const d = Math.hypot(k.x - ref.x, k.z - ref.z)
        if (!best || d < best.d) best = { d, x: k.x, y: k.y, z: k.z, height: k.height }
      }
      return best
    }, { kind, land: LAND.includes(kind) })
    const ROOT = KELP ?? (kind === 'staghorn' ? { x: 208.0, y: -60.0, z: 651.7 } : await page.evaluate((id) => {
      const s = window.mira, t = s.terrain
      let best = null
      for (const f of (t.benthic?.soft ?? []).flat()) {
        if (f.mesh.userData.reefFlex?.kind !== id || f.slot >= f.mesh.count) continue
        let rough = 0
        for (const [ax, az] of [[0, -14], [-1, -7], [9.5, 0], [-1, 6]]) rough = Math.max(rough, Math.abs(t.heightAt(f.x + ax, f.z + az) - f.y))
        if (rough > 1.2) continue
        const d = Math.hypot(f.x - 207.6, f.z - 650.8)
        if (!best || d < best.d) best = { d, x: f.x, y: f.y, z: f.z, height: f.height }
      }
      return best
    }, KIND_ID))
    if (!ROOT) throw new Error(`no ${kind} on level bed`)
    console.log(`${kind} at ${JSON.stringify(ROOT)}`)
    // Start 16 m east of the root, nose west, and let it settle on the bed before rolling.
    await page.evaluate(root => {
      const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
      window.V3 = V
      // His Omega stood at 207.6, 650.8 with the coral by its right front wheel: the same line, 14 m back.
      // Ferns stand on the cascades' banks: a shorter run, so the Omega is not sliding down one when it starts.
      const x = root.x - root.offset, z = root.z - (root.kind === 'fern' ? 8 : 14)
      s.player.teleport(new V(x, t.heightAt(x, z) + 1.2, z), Math.PI)
      window.trace = []
      window.springLean = () => {
        const springs = t.benthic?.springs
        if (!springs) return null
        let best = null
        for (const e of springs.activeList ?? []) {
          const d = Math.hypot(e.x - root.x, e.z - root.z)
          if (d < 0.5 && (!best || d < best.d)) best = { d, lean: Math.hypot(e.lean.x, e.lean.z) }
        }
        return best ? +best.lean.toFixed(3) : 0
      }
      window.sample = (label) => {
        const p = s.player.body.translation(), v = s.player.body.linvel()
        window.trace.push({ label, tick: s.game.tick, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), speed: +Math.hypot(v.x, v.z).toFixed(2), lean: window.springLean() })
      }
      window.frame = () => {
        if (root.top) { s.camera.setCinematicPose(new V(root.x + 0.5, root.y + 9, root.z - 3.5), new V(root.x - 0.6, root.y, root.z - 2.4), 55); return }
        if (root.kind === 'staghorn') s.camera.setCinematicPose(new V(217.6, -57.6, 651.2), new V(207.6, -58.9, 650.8), 55)
        else if (['kelp', 'seaweed', 'lantern', 'bush', 'cactus', 'fern', 'paddle', 'rosette'].includes(root.kind)) {
          // Above the highest bed between it and the kelp, so a rise does not hide the Omega.
          let top = root.y
          for (let a = 0; a <= 12; a += 1) top = Math.max(top, t.heightAt(root.x + a, root.z - 1))
          s.camera.setCinematicPose(new V(root.x + 12, top + 2.2, root.z - 1), new V(root.x - 1, root.y + root.height * 0.3, root.z - 1), 62)
        }
        else s.camera.setCinematicPose(new V(root.x + 9.6, root.y + 1.3, root.z - 0.5), new V(root.x - 0.4, root.y + 0.1, root.z - 0.9), 55)
      }
      /** Throttle toward `speed` m/s; negative backs up. */
      window.drive = (speed) => {
        clearInterval(window.driver)
        const input = s.game.input.external
        delete input.brakes; input.x = 0
        window.driver = setInterval(() => {
          const v = s.player.body.linvel(), now = Math.hypot(v.x, v.z)
          input.y = speed >= 0 ? Math.max(0, Math.min(1, (speed - now) * 0.6)) : -Math.max(0, Math.min(1, (-speed - now) * 0.6))
        }, 30)
      }
    }, { ...ROOT, kind, offset: OFFSET, top: TOP })
    await ticks(120)
    const at = await page.evaluate(() => { const p = window.mira.player.body.translation(); return [p.x, p.y, p.z] })
    if (Math.hypot(at[0] - (ROOT.x - OFFSET), at[2] - (ROOT.z - (kind === 'fern' ? 8 : 14))) > (kind === 'fern' ? 6 : 3)) throw new Error(`not at the start: ${at}`)
    // Rolling before anything is recorded.
    await page.evaluate(() => window.drive(2))
    await ticks(150)
    const frames = []
    let n = 0
    const shoot = async (label, keep) => {
      await page.evaluate(() => { window.frame(); window.mira.game.pause?.() })
      await page.evaluate(label => window.sample(label), label)
      const path = `${out}/${tag}-${mode}-${size}-${String(n++).padStart(3, '0')}${keep ? `-${label}` : ''}.png`
      await page.screenshot({ path })
      frames.push({ path, label, keep })
      await page.evaluate(() => window.mira.game.resume?.())
    }
    if (mode === 'still') {
      // Untouched: the Omega parked 40 m east, the water and light settled, three frames.
      await page.evaluate(root => {
        const s = window.mira, t = s.terrain
        clearInterval(window.driver); Object.assign(s.game.input.external, { y: 0, brakes: true })
        s.player.teleport(new window.V3(root.x + 40, t.heightAt(root.x + 40, root.z) + 1.2, root.z), Math.PI)
      }, ROOT)
      await ticks(360)
      for (let k = 0; k < 3; k++) { await shoot('still', 'still'); await ticks(30) }
      console.log(`${kind} still ${size}: ${frames.map(f => f.path).join(' ')}; errors ${errors.length}`)
      for (const e of errors.slice(0, 5)) console.log('  ' + e.slice(0, 400))
      await page.close()
      continue
    }
    // In and against it (about 7 s), then back out and leave it (about 6 s): a frame every 4 ticks (15 a second of game time).
    const plan = [['approach', 2, 300, 'contact'], ['hold', 2, 120, 'pressed'], ['back', -2, 150, 'leaving'], ['after', 0, 240, 'recovered']]
    for (const [phase, speed, length, key] of plan) {
      await page.evaluate(sp => sp === 0 ? (clearInterval(window.driver), Object.assign(window.mira.game.input.external, { y: 0, brakes: true })) : window.drive(sp), speed)
      for (let k = 0; k < length; k += 4) {
        await ticks(4)
        await shoot(phase, k + 4 >= length ? key : '')
      }
    }
    const trace = await page.evaluate(() => window.trace)
    await writeFile(`${out}/trace-${tag}-${mode}-${size}.json`, JSON.stringify({ url, mode, size, errors, trace }, null, 1))
    // The clip from every frame, the stills kept by name.
    const list = `${out}/list-${tag}-${mode}-${size}.txt`
    await writeFile(list, frames.map(f => `file '${f.path}'\nduration 0.0667`).join('\n'))
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p', '-r', '15', `${out}/clip-${tag}-${mode}-${size}.mp4`])
    for (const f of frames) if (!f.keep) await rm(f.path)
    await rm(list)
    const leans = trace.map(t => t.lean ?? 0)
    console.log(`${mode} ${size}: ${frames.length} frames, peak lean ${Math.max(...leans)}, last lean ${leans.at(-1)}, furthest z ${Math.max(...trace.map(t => t.z))}, errors ${errors.length}`)
    for (const e of errors.slice(0, 5)) console.log('  ' + e)
    await page.close()
  }
} finally { await browser.close() }
