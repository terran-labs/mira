/**
 * Landmark captures: a world's own design, or any of the nine (`world.monumentVariant`), with
 * the buggy parked beside it for scale. A capture for review, not a blocking check.
 *
 *   tools/heavy.sh node tools/monument-shots.mjs http://127.0.0.1:5397/ /tmp/out [planet:seed:hour:label,...] [-1,0..8] [wide,base]
 *
 * One page per world and seed; the designs are switched live on it, and the script reports
 * how many shader modules and render pipelines each switch made (it should be none). `wide`
 * frames the whole landmark, `base` looks at where it meets the ground. A label starting
 * `dusk` looks toward the sun; anything else stands on the sunlit side. Writes shots.json
 * beside the PNGs.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { placeVehicle } from './lib/place-vehicle.mjs'

const ALL = 'volcanic:1:16:day,desert:1:16:day,alpine:1:16:day,archipelago:1:16:day,ice:1:16:day,obsidian:1:16:day,badlands:1:16:day,moon:1:16:day,swamp:1:16:day'
const [base = 'http://127.0.0.1:5397/', out = '/tmp/mira-monument-9worlds', worldsArg = ALL, variantsArg = '-1', shotsArg = 'wide,base'] = process.argv.slice(2)
const NAMES = ['cleft', 'gnomon', 'oculus', 'tidal-arch', 'spire', 'shard-crown', 'keystone-span', 'astrolabe', 'dolmen-sanctum']
const variants = variantsArg.split(',').map(Number)
const shots = shotsArg.split(',')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('monument-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 90000 })
}

/** Aim the camera for the design now drawn, and say where the buggy goes. Runs in the page. */
const pose = ({ shot, towardSun }) => {
  const s = window.mira, m = s.terrain.data.monument, V = s.game.camera.position.constructor
  const asked = s.params.get('world.monumentVariant')?.value ?? -1
  const design = asked < 0 ? m.kind : asked
  const yaw = Math.atan2(m.dirX, m.dirZ), c = Math.cos(yaw), sn = Math.sin(yaw), k = m.scale
  const world = (lx, lz) => ({ x: m.x + (lx * c + lz * sn) * k, z: m.z + (-lx * sn + lz * c) * k })
  // The landmark's own height sets how far back the camera stands.
  const mesh = s.game.scene.getObjectByName('monument-structure')
  const H = mesh.geometry.boundingBox.max.y / k, d = Math.max(36, Math.min(64, H * 1.15 + 12))
  // The Gnomon's blade lies along the drive axis, so it is looked at from the side.
  const side = design === 1
  // [camera x, height, z], look-at height, buggy [x, z]: local metres, before the mirror below.
  const WIDE = side ? { cam: [d, 3.5, d * 0.42], look: H * 0.42, car: [8, 8] } : { cam: [-0.36 * d, 3.2, d], look: H * 0.42, car: [-4.5, 12] }
  const BASE = side ? { cam: [23, 2.6, 7], look: 3.4 } : { cam: [-11, 2.1, 22], look: 3.2 }
  // Mirror the camera's long axis so it stands on the sunlit side, or faces the sun at dusk.
  let sun = { x: 0, z: 1 }
  s.game.scene.traverse(o => { if (o.isDirectionalLight && o.intensity > 0) sun = { x: o.position.x - o.target.position.x, z: o.position.z - o.target.position.z } })
  const axis = side ? 0 : 2
  const probe = world(axis === 0 ? 1 : 0, axis === 2 ? 1 : 0)
  const lit = (probe.x - m.x) * sun.x + (probe.z - m.z) * sun.z > 0
  const flip = lit === !towardSun ? 1 : -1
  const mirror = p => { const q = [...p]; q[axis === 0 ? 0 : q.length - 1] *= flip; return q }
  const car = world(...mirror(WIDE.car))
  const ground = (x, z) => Math.max(s.terrain.heightAt(x, z), s.terrain.liquidHeightAt?.(x, z) ?? -Infinity)
  const spec = shot === 'base' ? BASE : WIDE
  const [cx, cy, cz] = mirror(spec.cam)
  const cam = world(cx, cz)
  const position = new V(cam.x, Math.max(ground(cam.x, cam.z) + 1.6, m.y + cy * k), cam.z)
  // Rise until no ground between the camera and the landmark's foot stands in the way.
  for (let tries = 0; tries < 60; tries++) {
    let blocked = false
    for (let i = 1; i < 24 && !blocked; i++) {
      const t = i / 24, x = cam.x + (m.x - cam.x) * t, z = cam.z + (m.z - cam.z) * t
      blocked = ground(x, z) + 0.6 > position.y + (m.y + 0.5 - position.y) * t
    }
    if (!blocked) break
    position.y += 0.75
  }
  s.camera.setCinematicPose(position, new V(m.x, m.y + spec.look * k, m.z), 55)
  // A heading is the way the tail points: this parks the buggy nose to the landmark, on its plinth where that is higher.
  const parked = { x: car.x, z: car.z, heading: Math.atan2(car.x - m.x, car.z - m.z), clearance: Math.max(0, m.y + 0.12 * k - ground(car.x, car.z)) + 1.1 }
  return { parked, design, height: +(H * k).toFixed(1), colliders: s.terrain.monument?.colliders?.length, monument: { x: m.x, y: m.y, z: m.z, scale: k, kind: m.kind, seed: m.seed }, camera: { x: position.x, y: position.y, z: position.z } }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
try {
  for (const spec of worldsArg.split(',')) {
    const [planet, seed, hour, label] = spec.split(':')
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=buggy&planet=${planet}&seed=${seed}&gfx=4${variants[0] >= 0 ? `&monumentVariant=${variants[0]}` : ''}`)
    await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
    const start = await page.evaluate(({ hour }) => {
      const s = window.mira
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.timeOfDay', hour); s.params.set('sun.dayLength', 0)
      s.params.set('gfx.quality', 4); s.params.set('weather.storminess', 0)
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      // Count what the GPU is asked to build from here on.
      const device = s.game.renderer.backend?.device
      window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!device }
      if (device) for (const [name, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
        const original = device[name].bind(device)
        device[name] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
      }
      return { variant: s.params.get('world.monumentVariant')?.value, quality: s.params.get('gfx.quality')?.value, backend: s.game.renderer.backend?.constructor?.name }
    }, { hour: Number(hour) })
    console.log(`${planet}:${seed} ${label} start ${JSON.stringify(start)}`)
    // Look at the landmark, then let the start-up's own shader work finish, so what is counted
    // below is what a switch of design builds.
    await placeVehicle(page, (await page.evaluate(pose, { shot: shots[0], towardSun: label.startsWith('dusk') })).parked)
    for (let i = 0, last = -1, quiet = 0; i < 40 && quiet < 3; i++) {
      await ticks(page, 120)
      const now = await page.evaluate(() => window.gpuBuilt.modules + window.gpuBuilt.pipelines)
      quiet = now === last ? quiet + 1 : 0
      last = now
    }
    for (const variant of variants) {
      const before = await page.evaluate(v => { const b = { ...window.gpuBuilt }; window.mira.params.set('world.monumentVariant', v); return b }, variant)
      for (const shot of shots) {
        const placed = await page.evaluate(pose, { shot, towardSun: label.startsWith('dusk') })
        await placeVehicle(page, placed.parked)
        await ticks(page, 330)
        const settled = await page.evaluate(({ camera }) => {
          const p = window.mira.game.camera.position
          return Math.hypot(p.x - camera.x, p.y - camera.y, p.z - camera.z)
        }, placed)
        const file = `${out}/${planet}-seed${seed}-${label}-${NAMES[placed.design]}-${shot}.png`
        await page.screenshot({ path: file })
        const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
        const row = { file, planet, seed, hour, variant, shot, cameraOff: +settled.toFixed(2), newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0), ...placed }
        report.push(row)
        console.log(`${file} height=${placed.height} colliders=${placed.colliders} seed=${placed.monument.seed} cameraOff=${row.cameraOff} modules+${row.newModules} pipelines+${row.newPipelines} errors=${row.errors.length}`)
        for (const e of row.errors) console.log(`  ${e.slice(0, 300)}`)
      }
    }
    await page.close()
  }
} finally {
  await writeFile(`${out}/shots.json`, JSON.stringify(report, null, 1))
  await browser.close()
}
