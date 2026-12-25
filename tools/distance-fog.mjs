/**
 * Compare the two Kalraith reports and a moving Buggy, on one rendering profile per run.
 * tools/heavy.sh node tools/distance-fog.mjs /tmp/fog-before desktop webgpu lite /path/to/baseline
 * tools/heavy.sh node tools/distance-fog.mjs /tmp/fog-after desktop webgpu lite
 * Repeat with phone, webgl, and full. Pass a built checkout or a frozen snapshot.
 * Set MIRA_FOG_TIMING=1 only in a reserved quiet window. Each run uses a fresh browser.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { resolveCaptureTeleport } from './capture-landmarks.mjs'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [out, profile = 'desktop', backend = 'webgpu', tier = 'lite', root = process.cwd(), only] = process.argv.slice(2)
if (!out || !['desktop', 'phone'].includes(profile) || !['webgpu', 'webgl'].includes(backend) || !['lite', 'full'].includes(tier)) {
  throw new Error('Expected OUTPUT [desktop|phone] [webgpu|webgl] [lite|full] [checkout]')
}
const phone = profile === 'phone'
const timing = process.env.MIRA_FOG_TIMING === '1'
const viewport = phone ? { width: 390, height: 844 } : { width: 2865, height: 1491 }
const directory = resolve(out)
const shared = {
  'world.nameSeed': 678769740,
  'terrain.lodRadius': 64, 'terrain.lodMaxStep': 32,
  'gfx.vehicleShading': 2, 'gfx.shadowQuality': 1,
  'terrain.marsPebbleReach': 40, 'terrain.marsPebbleShare': 0.7, 'terrain.marsPebbleBudget': 1200,
  'sky.aurora': 0.6, 'weather.fogDensity': 0.00012, 'weather.fogCoast': 0, 'weather.fogValley': 0,
  'lava.particleBudget': 1600, 'water.seabedLife': 0.75, 'vehicle.detailNear': 70,
  'post.temporal': false, 'post.ao': 0, 'post.gi': 0, 'post.cloudHighRes': false,
  'post.cloudUpsample': 1, 'post.cloudDetailFootprint': 1, 'post.cloudLightTaps': 2,
  'post.underwaterFocusScale': 0.25, 'post.volumetricFog': 0, 'post.volumetricFogSteps': 0,
  'post.froxelSlices': 0, 'post.volumetricFogScale': 0.25,
  'thunder.chargeDetail': 0.85, 'light.groundPools': 0,
  'cover.density': 0.8, 'cover.reach': 0.8, 'cover.nightLife': 0.75,
  'water.surfacingDetail': 0.75, 'weather.dustDevilCount': 3,
  'sun.dayLength': 0, 'weather.cloudSpeed': 0, 'weather.storminess': 0, 'bots.count': 0,
}
const jet = { name: 'jet', vehicle: 'jet', position: [24.6, 64.9, 939.9], eye: [25.5, 78.1, 925.4], yaw: 0.05, pitch: -2.59, hour: 8.93, cameraDistance: 16.138 }
const cyber = { name: 'cyber', vehicle: 'cyber', position: [-117.9, 18.9, 23.6], eye: [-120.9, 20.6, 37.3], yaw: -0.22, pitch: 0.02, hour: 13.88, cameraDistance: 11.394 }
const poses = [
  jet, cyber,
  { name: 'buggy-near', vehicle: 'buggy', hour: 13.88, distance: 24 },
  { name: 'buggy-mid-lod', vehicle: 'buggy', hour: 13.88, distance: 105, remoteLook: true },
  { name: 'buggy-distant', vehicle: 'buggy', hour: 13.88, distance: 260 },
  { name: 'buggy-far-lod', vehicle: 'buggy', hour: 13.88, distance: 370, remoteLook: true },
  { name: 'buggy-lava-distant', vehicle: 'buggy', hour: 13.88, distance: 260, lava: true },
]
const selected = only ? poses.filter(shot => only.split(',').includes(shot.name)) : poses
if (!selected.length) throw new Error('No requested pose matches the capture list')
const report = { profile, backend, tier, root, viewport, runs: [] }

async function ticks(page, count) {
  const until = await page.evaluate(n => window.mira.game.tick + n, count)
  await page.waitForFunction(tick => window.mira.game.tick >= tick, until, { timeout: 60_000 })
}

function place({ shot, start }) {
  const { camera: director, player, game, params, terrain } = window.mira
  const view = game.camera
  const eye = view.position.clone()
  const target = view.position.clone()
  const turn = view.quaternion.clone()
  const heading = shot.position
    ? Math.atan2(shot.eye[0] - shot.position[0], shot.eye[2] - shot.position[2])
    : start.heading
  const origin = target.clone().set(start.x, start.y, start.z)
  player.teleport(origin, heading)
  if (shot.remoteLook) {
    // Exercise the same visual LOD callbacks used for bots/peers without changing driving input.
    player.visualDetailList = player.visualDetailList.map(detail =>
      (distance, _local, level) => detail(distance, true, level))
  }
  Object.assign(game.input.external, { x: 0, y: 0, brakes: true })
  const fov = shot.distance > 100 ? 38 : (params.get('camera.fov')?.value ?? 80)
  if (shot.eye) {
    eye.fromArray(shot.eye)
    turn.setFromEuler(view.rotation.clone().set(shot.pitch, shot.yaw, 0))
    // The chase pitch can pass vertical. Keep the recorded sight line and the camera's
    // world-up convention, as the depth-isolation capture does.
    target.set(0, 0, -1).applyQuaternion(turn).add(eye)
    view.position.copy(eye)
    view.lookAt(target)
    turn.copy(view.quaternion)
  } else {
    // Track the real moving Buggy from a fixed distance and look towards its trail.
    const updateTrackingPose = () => {
      const center = player.body.translation()
      target.set(center.x, center.y + 0.7, center.z)
      eye.copy(target)
      eye.x += Math.cos(heading + 0.25) * shot.distance
      eye.z -= Math.sin(heading + 0.25) * shot.distance
      eye.y += 4 + shot.distance * 0.24
      // Keep the inspection camera and its ray above the terrain. This avoids shooting
      // through the volcano rim or showing the underside of the road from inside the hill.
      for (let sample = 1; sample <= 10; sample++) {
        const fraction = sample / 10
        const x = target.x + (eye.x - target.x) * fraction
        const z = target.z + (eye.z - target.z) * fraction
        const ground = terrain.heightAt(x, z)
        const clearance = 0.5 + fraction * fraction * (8 + shot.distance * 0.05)
        eye.y = Math.max(eye.y, target.y + (ground + clearance - target.y) / fraction)
      }
      view.position.copy(eye)
      view.lookAt(target)
      turn.copy(view.quaternion)
    }
    updateTrackingPose()
    window.trackFogBuggy = updateTrackingPose
  }
  const update = director.update
  director.update = function (...args) {
    update.apply(this, args)
    window.trackFogBuggy?.()
    view.position.copy(eye)
    view.quaternion.copy(turn)
    view.fov = fov
    view.updateProjectionMatrix()
    view.updateMatrixWorld(true)
  }
  const canvas = game.renderer.domElement
  for (const element of document.body.querySelectorAll('*')) {
    if (element !== canvas && !element.contains(canvas)) element.style.visibility = 'hidden'
  }
  return { fov, eye: eye.toArray(), rotation: turn.toArray(), heading }
}

await mkdir(directory, { recursive: true })
const deadline = setTimeout(() => { throw new Error('Distance fog capture exceeded 30 minutes') }, 30 * 60_000)
deadline.unref()
const app = await serveStable({ dir: resolve(root), port: 0, channel: 'beta' })
let browser
try {
  browser = await chromium.launch({
    channel: 'chrome', headless: true,
    args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
  })
  for (const shot of selected) {
    const label = [shot.name, profile, backend, tier].join('-')
    const run = { label, shot, errors: [], frames: [] }
    report.runs.push(run)
    const context = await browser.newContext({
      ...(phone ? PHONE : { viewport, deviceScaleFactor: 2 }),
      ...(shot.distance ? { recordVideo: { dir: directory } } : {}),
    })
    try {
      await context.routeWebSocket(/\/ws(?:[/?]|$)/, socket => socket.close())
      const page = await context.newPage()
      const video = page.video()
      page.on('pageerror', error => run.errors.push(error.message))
      page.on('console', message => {
        if (message.type() === 'error' && !/status of 405/.test(message.text())) run.errors.push(message.text())
      })
      const query = new URLSearchParams({ autoplay: '1', world: 'volcanic.982014', vehicle: shot.vehicle, gfx: '3', daydream: '0' })
      if (backend === 'webgl') query.set('webgl', '1')
      await page.goto('http://beta.localhost:' + app.server.address().port + '/?' + query)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180_000 })
      await checkProfile(page, phone, 'distance-fog')
      await endArrival(page)
      if (timing) {
        await page.waitForFunction(() => Number.isFinite(window.miraStartup?.firstPlayableFrameMs), null, { timeout: 60_000 })
        const entry = await page.evaluate(() => {
          const s = window.miraStartup
          return {
            firstPlayableFrameMs: s.firstPlayableFrameMs,
            entryPrecompileMs: s.entryPrecompileMs,
            playRequestMs: s.playRequestMs,
            pipelines: s.pipelines,
            deviceLost: s.deviceLost ?? null,
          }
        })
        run.entry = entry
      }
      run.settings = await page.evaluate(({ backend, tier, overrides, phone }) => {
        const { game, params } = window.mira
        const actual = game.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl'
        if (actual !== backend) throw new Error('Requested ' + backend + ', got ' + actual)
        game.quality.setAuto(false)
        Object.defineProperties(game.quality, {
          postTier: { configurable: true, get: () => tier },
          postBudget: { configurable: true, get: () => 1 },
        })
        const unknown = Object.keys(overrides).filter(id => !params.get(id))
        params.applySnapshot(overrides, 'preset')
        if (!phone) game.renderer.setPixelRatio(1.8)
        return { backend: actual, unknown, pixelRatio: game.renderer.getPixelRatio() }
      }, { backend, tier, phone, overrides: { ...shared, 'sun.timeOfDay': shot.hour, 'camera.distance': shot.cameraDistance ?? 16 } })
      await ticks(page, 150)
      await page.waitForFunction(() => !window.mira.shell.transitioning && window.mira.terrain.ready, null, { timeout: 120_000 })
      const start = shot.position
        ? { x: shot.position[0], y: shot.position[1], z: shot.position[2] }
        : await page.evaluate(({ source, lava }) => {
            const resolveStart = (0, eval)('(' + source + ')')
            return resolveStart(window.mira.terrain, { landmark: lava ? 'lava lake' : 'dune' })
          }, { source: resolveCaptureTeleport.toString(), lava: shot.lava })
      run.pose = await page.evaluate(place, { shot, start })
      await ticks(page, 80)
      if (timing) {
        run.frameCost = await page.evaluate(() => new Promise(resolve => {
          const renderer = window.mira.game.renderer
          const gpuTimer = renderer.hasFeature('timestamp-query')
          renderer.backend.trackTimestamp = gpuTimer
          const intervals = []
          const draws = []
          const gpu = []
          let last
          let resolving = false
          const sample = now => {
            if (last !== undefined) {
              intervals.push(now - last)
              draws.push(window.mira.game.performance.drawCalls)
            }
            if (gpuTimer && !resolving) {
              resolving = true
              renderer.resolveTimestampsAsync().then(ms => {
                if (Number.isFinite(ms) && ms > 0) gpu.push(ms)
              }).catch(() => {}).finally(() => { resolving = false })
            }
            last = now
            if (intervals.length < 150) requestAnimationFrame(sample)
            else {
              intervals.sort((a, b) => a - b)
              draws.sort((a, b) => a - b)
              gpu.sort((a, b) => a - b)
              resolve({
                medianFrameMs: intervals[75], p95FrameMs: intervals[142], medianDrawCalls: draws[75],
                medianGpuMs: gpu[Math.floor(gpu.length / 2)] ?? null, gpuSamples: gpu.length,
              })
            }
          }
          requestAnimationFrame(sample)
        }))
      }
      if (shot.distance) {
        await page.evaluate(() => Object.assign(window.mira.game.input.external, { y: 1, brakes: false }))
      }
      for (const step of shot.distance ? [60, 60, 60] : [1]) {
        await ticks(page, step)
        const frame = await page.evaluate(() => {
          const { player, game, terrain } = window.mira
          const speed = player.body.linvel()
          const vehicle = player.body.translation()
          const surfaces = []
          player.object.traverseVisible(node => {
            if (node.isMesh) surfaces.push({ name: node.name, material: node.material.name, instanced: Boolean(node.isInstancedMesh) })
          })
          return { tick: game.tick, time: game.time, tier: game.drawnPostTier, vehicle, speed: Math.hypot(speed.x, speed.y, speed.z),
            liquid: terrain.liquidKindAt(vehicle.x, vehicle.z), eye: game.camera.position.toArray(), surfaces }
        })
        if (frame.tier !== tier) throw new Error('Requested ' + tier + ' post graph, drew ' + frame.tier)
        frame.file = label + '-' + (run.frames.length + 1) + '.png'
        await page.screenshot({ path: resolve(directory, frame.file), timeout: 60_000 })
        run.frames.push(frame)
      }
      await context.close()
      if (video) {
        run.video = label + '.webm'
        await video.saveAs(resolve(directory, run.video))
        await video.delete()
      }
    } finally {
      await context.close()
    }
    console.log(JSON.stringify(run))
  }
} finally {
  clearTimeout(deadline)
  await browser?.close()
  await app.close()
  await writeFile(resolve(directory, [profile, backend, tier, 'report.json'].join('-')), JSON.stringify(report, null, 2))
}
if (report.runs.some(run => run.errors.length)) process.exitCode = 1
