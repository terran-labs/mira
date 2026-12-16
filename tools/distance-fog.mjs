/**
 * Compare the two Kalraith reports and a moving Buggy, on one rendering profile per run.
 * For owner poses, pass the built client root and "jet,cyber" as the last argument.
 * For Buggy pairs, pass the built e0374fdae checkout first and select the same cases on both runs.
 * Set MIRA_FOG_MATCH to the baseline's completed report JSON when passing the candidate root.
 * Select "buggy-lava-distant" alone to pair lava independently of the dry body controls.
 * Repeat with phone, webgl, and full once the corresponding capture is authorized.
 * Set MIRA_FOG_TIMING=1 only in a reserved quiet window. Each run uses a fresh browser.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { resolveCaptureTeleport } from './capture-landmarks.mjs'
import { serveStable } from './serve-stable.mjs'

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
  { name: 'buggy-near', vehicle: 'buggy', hour: 13.88, distance: 24, intent: 'dry-body' },
  { name: 'buggy-mid-lod', vehicle: 'buggy', hour: 13.88, distance: 105, remoteLook: true, intent: 'dry-body' },
  { name: 'buggy-distant', vehicle: 'buggy', hour: 13.88, distance: 260, intent: 'dry-body' },
  { name: 'buggy-far-lod', vehicle: 'buggy', hour: 13.88, distance: 285, remoteLook: true, intent: 'dry-body' },
  { name: 'buggy-lava-distant', vehicle: 'buggy', hour: 13.88, distance: 150, lava: true, intent: 'lava-effects' },
]
const selected = only ? poses.filter(shot => only.split(',').includes(shot.name)) : poses
if (!selected.length) throw new Error('No requested pose matches the capture list')
const motionProtocol = 3
const cases = selected.map(({ name, intent }) => ({ name, intent }))
const reference = process.env.MIRA_FOG_MATCH ? JSON.parse(await readFile(process.env.MIRA_FOG_MATCH, 'utf8')) : null
if (reference && (!reference.complete || reference.motionProtocol !== motionProtocol ||
    reference.profile !== profile || reference.backend !== backend || reference.tier !== tier ||
    JSON.stringify(reference.cases) !== JSON.stringify(cases))) {
  throw new Error('Reference must be a completed capture with the same cases, motion protocol, profile, backend and post tier')
}
const report = { profile, backend, tier, root, viewport, motionProtocol, cases, runs: [] }
if (selected.some(shot => shot.distance)) {
  const base = 'e0374fdae200b9d89303f9782117a6e788c2f70d'
  report.revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  report.clientIndexSha256 = createHash('sha256').update(await readFile(resolve(root, 'dist/index.html'))).digest('hex')
  if ((!reference && report.revision !== base) || (reference && (reference.revision !== base || report.revision === base))) {
    throw new Error('Buggy motion requires the exact e0374fdae product base first and its report via MIRA_FOG_MATCH for the candidate')
  }
}

async function ticks(page, count) {
  const until = await page.evaluate(n => window.mira.game.tick + n, count)
  await page.waitForFunction(tick => window.mira.game.tick >= tick, until, { timeout: 60_000 })
}

// Capture the visible contribution of one draw group, even on WebGL 2 where the
// diagnostic scene depth is not exposed as a resolved WebGPU texture.
function contribution(visible, hidden, restored, unchanged, width) {
  if ([hidden, restored, unchanged].some(image => image.length !== visible.length) || visible.length % (3 * width)) {
    throw new Error('Visibility control screenshot dimensions differ')
  }
  let pixels = 0, minX = width, minY = Infinity, maxX = -1, maxY = -1, sumX = 0, sumY = 0
  let negativePixels = 0
  for (let i = 0; i < visible.length; i += 3) {
    const difference = other => Math.max(Math.abs(visible[i] - other[i]),
      Math.abs(visible[i + 1] - other[i + 1]), Math.abs(visible[i + 2] - other[i + 2]))
    const delta = difference(hidden), drift = Math.max(difference(restored), difference(unchanged))
    if (drift >= 8) negativePixels++
    if (delta < 8 || delta <= 2 * drift) continue
    const x = (i / 3) % width, y = Math.floor(i / 3 / width)
    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
    sumX += x; sumY += y; pixels++
  }
  return { pixels, negativePixels, width: maxX < 0 ? 0 : maxX - minX + 1, height: maxY < 0 ? 0 : maxY - minY + 1,
    centroid: pixels ? [sumX / pixels, sumY / pixels] : null }
}

function place({ shot, start }) {
  const { camera: director, player, game, params, terrain } = window.mira
  const view = game.camera
  const eye = view.position.clone()
  const target = view.position.clone()
  const turn = view.quaternion.clone()
  let heading = shot.position
    ? Math.atan2(shot.eye[0] - shot.position[0], shot.eye[2] - shot.position[2])
    : start[0].heading
  if (shot.position) player.teleport(target.clone().set(start.x, start.y, start.z), heading)
  if (shot.remoteLook) {
    // Exercise the same visual LOD callbacks used for bots/peers without changing driving input.
    player.visualDetailList = player.visualDetailList.map(detail =>
      (distance, _local, level) => detail(distance, true, level))
  }
  Object.assign(game.input.external, { x: 0, y: 0, brakes: true })
  const fov = shot.distance > 100 ? 22 : (params.get('camera.fov')?.value ?? 80)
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
    const stats = game.scene?.userData?.vehicleEffects
    if (stats === null || typeof stats !== 'object') throw new Error('Vehicle effects scene stats unavailable')
    const matches = game.systems.filter(system => system?.stats === stats)
    if (matches.length !== 1) {
      throw new Error(`Expected one registered vehicle effects system for the scene stats, found ${matches.length}`)
    }
    const [effects] = matches
    const batches = { alpha: [effects.dust], additive: [effects.fire, effects.embers, effects.crustSparks] }
    if (Object.values(batches).flat().some(batch =>
      typeof batch?.mesh?.geometry?.getAttribute !== 'function' || !batch.beyond || !Number.isFinite(batch.clock?.value))) {
      throw new Error('Registered vehicle effects system is missing usable capture batches')
    }
    const radius = terrain.size / (2 * Math.sqrt(Math.PI) * Number(params.get('world.curve')?.value))
    const body = target.clone(), plume = target.clone()
    let aheadX, aheadZ
    const sourceHeight = (x, z) => Math.max(terrain.heightAt(x, z), terrain.liquidHeightAt(x, z) ?? -Infinity)
    const bent = (point, from) => {
      const dx = point.x - from.x, dz = point.z - from.z, distance = Math.hypot(dx, dz)
      if (!Number.isFinite(radius) || distance < 1e-6) return point.clone()
      const arc = distance / radius, r = radius + point.y, scale = r * Math.sin(arc) / distance
      return point.clone().set(from.x + dx * scale, r * Math.cos(arc) - radius, from.z + dz * scale)
    }
    const sight = (from, point) => {
      const end = bent(point, from)
      const distance = Math.hypot(point.x - from.x, point.z - from.z)
      let margin = Infinity, obstruction = null
      for (let i = 1, steps = Math.ceil(distance); i < steps; i++) {
        const x = from.x + (point.x - from.x) * i / steps, z = from.z + (point.z - from.z) * i / steps
        const ground = bent(point.clone().set(x, sourceHeight(x, z), z), from)
        const t = Math.hypot(ground.x - from.x, ground.z - from.z) / Math.hypot(end.x - from.x, end.z - from.z)
        if (t >= 1) break
        const gap = from.y + (end.y - from.y) * t - ground.y
        if (gap < margin) { margin = gap; obstruction = [x, z] }
      }
      return { margin, obstruction }
    }
    const setTargets = (x, y, z) => {
      body.set(x, y + 0.7, z)
      plume.set(x - aheadX * 5, Math.max(y, sourceHeight(x - aheadX * 5, z - aheadZ * 5)) + 2.5, z - aheadZ * 5)
    }
    const candidate = (angle, height, x, y, z) => {
      setTargets(x, y, z)
      eye.set(x + Math.cos(angle) * shot.distance, y + height, z + Math.sin(angle) * shot.distance)
      const aim = bent(body, eye)
      return {
        pitch: Math.atan2(Math.abs(eye.y - aim.y), Math.hypot(aim.x - eye.x, aim.z - eye.z)) * 180 / Math.PI,
        eyeClearance: eye.y - sourceHeight(eye.x, eye.z),
        body: sight(eye, body), plume: sight(eye, plume),
      }
    }
    const clearance = check => Math.min(check.eyeClearance - 1, check.body.margin, check.plume.margin,
      (12 - check.pitch) * shot.distance * Math.PI / 180)
    const floor = (x, z) => shot.lava ? terrain.liquidHeightAt(x, z) : terrain.heightAt(x, z)
    let choice, best
    // Choose one azimuth and height for the whole run. Evaluate it along the intended
    // driving corridor, then validate the actual track again at each captured frame.
    search: for (const site of start) {
      heading = site.heading
      aheadX = -Math.sin(heading); aheadZ = -Math.cos(heading)
      for (const height of [3, 6, 10, 15, 22]) {
        for (let i = 0; i < 32; i++) {
          const angle = heading + i * Math.PI / 16
          let limiting
          for (const d of [0, 15, 35, 55]) {
            const x = site.x + aheadX * d, z = site.z + aheadZ * d
            const y = floor(x, z)
            const liquid = terrain.liquidKindAt(x, z)
            if (!Number.isFinite(y) || (shot.lava ? liquid !== 'lava' : liquid !== null)) {
              limiting = { score: -1e6, at: [x, z], liquid }
              break
            }
            const check = candidate(angle, height, x, y + 0.4, z)
            const score = clearance(check)
            if (!limiting || score < limiting.score) limiting = { score, at: [x, z], ...check }
          }
          if (!best || limiting.score > best.score) best = { site, angle, height, ...limiting }
          if (limiting.score > 0) { choice = { site, angle, height }; break search }
        }
      }
    }
    if (!choice) throw new Error(`${shot.name}: no shallow body and plume corridor at ${shot.distance} m: ${JSON.stringify({ best })}`)
    player.teleport(target.clone().set(choice.site.x, choice.site.y, choice.site.z), heading)
    window.fogCorridor = choice

    let height = choice.height
    const trajectory = []
    const updateTrackingPose = () => {
      const center = player.body.translation()
      if (shot.lava) {
        // The preflight uses surface + 0.4 m. The chassis floats and pitches on
        // the moving liquid at a different height. Keep the planned azimuth and
        // distance, and use the nearest clear lift when the live path changes.
        const checkAt = lift => candidate(choice.angle, lift, center.x, center.y, center.z)
        let check = checkAt(height)
        if (clearance(check) <= 0) {
          const prior = { height, ...check }
          // Keep a clear camera steady between frames. If its current pitch
          // stops fitting, also consider lower positions in the planned band.
          const lifts = Array.from({ length: 39 }, (_, i) => 3 + i * 0.5)
            .sort((a, b) => Math.abs(a - height) - Math.abs(b - height) || a - b)
          const next = lifts.find(lift => lift !== height && clearance(checkAt(lift)) > 0)
          if (next === undefined) {
            window.fogTrackFailure = { tick: game.tick, center, nominalDistance: shot.distance, prior }
            return
          }
          height = next
          check = checkAt(height)
        }
        trajectory.push([game.tick, center.x, center.y, center.z, height, check.pitch, check.body.margin, check.plume.margin])
      } else {
        setTargets(center.x, center.y, center.z)
        eye.set(center.x + Math.cos(choice.angle) * shot.distance, center.y + height, center.z + Math.sin(choice.angle) * shot.distance)
      }
      target.copy(bent(body, eye))
      view.position.copy(eye)
      view.lookAt(target)
      turn.copy(view.quaternion)
    }
    updateTrackingPose()
    window.trackFogBuggy = updateTrackingPose
    window.fogDrawGroup = mode => {
      window.restoreFogDraw?.()
      const objects = mode === 'body' ? [player.object] : (batches[mode] ?? []).flatMap(batch => [batch.mesh, batch.beyond])
      const states = objects.map(object => [object, object.visible])
      for (const [object] of states) object.visible = false
      window.restoreFogDraw = () => { for (const [object, visible] of states) object.visible = visible }
      game.redrawPaused()
    }
    window.fogSample = () => {
      const { canvas, scene } = game.diagnosticRenderSize()
      const center = player.body.translation()
      const paths = candidate(choice.angle, height, center.x, center.y, center.z)
      const phase = Object.fromEntries(Object.entries(batches).map(([name, group]) => [name, group.map(batch => {
        const settings = batch.mesh.geometry.getAttribute('fxSettings')
        const clock = batch.clock.value
        const active = []
        for (let i = 0; i < batch.mesh.geometry.instanceCount; i++) {
          const birth = settings.getX(i), life = settings.getY(i)
          if (clock >= birth && clock < birth + life && settings.getZ(i) > 0) {
            const origin = batch.mesh.geometry.getAttribute('fxOrigin')
            const velocity = batch.mesh.geometry.getAttribute('fxVelocity')
            const tint = batch.mesh.geometry.getAttribute('fxTint')
            active.push([clock - birth, life, settings.getZ(i), settings.getW(i),
              ...[origin, velocity, tint].flatMap(attr => [attr.getX(i), attr.getY(i), attr.getZ(i)])].map(n => Math.round(n * 100) / 100))
          }
        }
        return { clock, active }
      })]))
      const surface = shot.lava ? [body, plume].map(p => [
        terrain.liquidHeightAt(p.x, p.z), terrain.liquidVerticalSpeedAt(p.x, p.z),
      ]) : []
      return { ...paths, range: eye.distanceTo(bent(body, eye)), flatRange: eye.distanceTo(body), rotation: view.quaternion.toArray(),
        canvas: [canvas?.width, canvas?.height], buffer: [scene?.width, scene?.height],
        camera: [view.fov, view.near, view.far], phase, surface, time: game.time,
        trajectory: trajectory.splice(0) }
    }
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

async function stopAtTick(page, tick) {
  await page.evaluate(target => {
    const { game } = window.mira
    if (window.fogTrackFailure) throw new Error(`No clear shallow lava camera path: ${JSON.stringify(window.fogTrackFailure)}`)
    if (game.tick >= target) throw new Error(`Capture tick ${target} already passed at ${game.tick}`)
    if (!window.fogFixedClock) {
      if (typeof game.step !== 'function') throw new Error('Fixed capture clock unavailable: game.step is missing')
      const step = game.step.bind(game)
      game.step = now => {
        // Give each logical frame one normal 20 ms physics tick. Pause after the
        // selected frame has drawn so visibility controls use the same inputs.
        game.last = now - 20.01
        game.accumulator = 0
        step(now)
        if (window.fogTrackFailure || game.tick >= window.fogUntilTick) game.pause()
      }
      window.fogFixedClock = true
    }
    window.fogUntilTick = target
    game.resume()
  }, tick)
  await page.waitForFunction(target => window.mira.game.isPaused &&
    (window.fogTrackFailure || window.mira.game.tick === target), tick, { timeout: 120_000 })
  await page.evaluate(() => {
    if (window.fogTrackFailure) throw new Error(`No clear shallow lava camera path: ${JSON.stringify(window.fogTrackFailure)}`)
  })
}

function hasLiveEffect(mode, phase, lava) {
  return phase[mode].some(batch => batch.active.some(record =>
    mode !== 'alpha' || !lava || (record[10] === 0.05 && record[11] === 0.04 && record[12] === 0.04)))
}

function effectCoverage(shot, mode, samples, label, paired) {
  const live = samples.filter(mask => mask.live)
  const resolved = live.filter(mask => mask.scenePixels >= 6)
  const moves = resolved.length >= 2 && resolved.some(mask => Math.hypot(
    mask.centroid[0] - resolved[0].centroid[0], mask.centroid[1] - resolved[0].centroid[1]) >= 2)
  if (shot.intent === 'dry-body') {
    return { status: moves ? 'incidental-motion' : 'uncovered', liveSamples: live.length, resolvedSamples: resolved.length }
  }
  if (!paired && !moves) {
    throw new Error(`${label}: ${mode} did not show live resolved motion at two samples: ${JSON.stringify(samples)}`)
  }
  return { status: moves ? 'visible-motion' : 'below-visibility-or-motion-threshold',
    liveSamples: live.length, resolvedSamples: resolved.length }
}

async function checkDraws(page, shot, { buffer, phase }) {
  const width = Math.min(viewport.width, 240), height = Math.min(viewport.height, 240)
  const clip = { x: Math.floor((viewport.width - width) / 2), y: Math.floor((viewport.height - height) / 2), width, height }
  const pixels = async () => sharp(await page.screenshot({ clip, timeout: 60_000 }))
    .removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true })
  const results = {}
  for (const mode of ['body', 'alpha', ...(shot.lava ? ['additive'] : [])]) {
    if (mode !== 'body' && !hasLiveEffect(mode, phase, Boolean(shot.lava))) {
      results[mode] = { live: false, scenePixels: 0, sceneSpan: 0, centroid: null }
      continue
    }
    const { data, info } = await pixels()
    // A redraw with all draws enabled measures the noise the hide control must beat.
    await page.evaluate(() => window.fogDrawGroup('restore'))
    const unchanged = await pixels()
    let hidden
    try {
      await page.evaluate(group => window.fogDrawGroup(group), mode)
      hidden = await pixels()
    } finally {
      await page.evaluate(() => window.fogDrawGroup('restore'))
    }
    const restored = await pixels()
    const mask = contribution(data, hidden.data, restored.data, unchanged.data, info.width)
    const scaleX = buffer[0] / (viewport.width * info.width / width)
    const scaleY = buffer[1] / (viewport.height * info.height / height)
    results[mode] = { ...mask, live: true, scenePixels: mask.pixels * scaleX * scaleY,
      sceneSpan: Math.max(mask.width * scaleX, mask.height * scaleY) }
  }
  return results
}

function compareFrame(label, actual, expected) {
  const equal = (name, a, b) => {
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${label}: ${name} differs from reference`)
  }
  const close = (name, a, b, tolerance) => {
    if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > tolerance) {
      throw new Error(`${label}: ${name} ${a} vs ${b}, tolerance ${tolerance}`)
    }
  }
  equal('simulation tick, liquid, graph and visible LOD', [actual.tick, actual.liquid, actual.tier, actual.surfaces], [expected.tick, expected.liquid, expected.tier, expected.surfaces])
  equal('camera projection and buffers', [actual.shallow.camera, actual.shallow.canvas, actual.shallow.buffer], [expected.shallow.camera, expected.shallow.canvas, expected.shallow.buffer])
  for (let i = 0; i < 3; i++) close(`camera eye axis ${i}`, actual.eye[i], expected.eye[i], 0.15)
  for (let i = 0; i < 4; i++) close(`camera quaternion ${i}`, actual.shallow.rotation[i], expected.shallow.rotation[i], 0.001)
  const bodyAngle = Math.abs(actual.orientation.reduce((sum, n, i) => sum + n * expected.orientation[i], 0))
  close('body orientation quaternion dot', bodyAngle, 1, 0.001)
  close('body range in metres', actual.shallow.range, expected.shallow.range, 0.15)
  close('simulation time', actual.shallow.time, expected.shallow.time, 0.001)
  equal('lava trajectory sample count', actual.shallow.trajectory.length, expected.shallow.trajectory.length)
  actual.shallow.trajectory.forEach(([tick, x, y, z, height], i) => {
    const sample = expected.shallow.trajectory[i]
    equal('lava trajectory tick and camera lift', [tick, height], [sample[0], sample[4]])
    for (const [axis, position] of [x, y, z].entries()) close(`lava trajectory tick ${tick} body axis ${axis}`, position, sample[axis + 1], 0.15)
  })
  actual.shallow.surface.forEach(([height, speed], i) => {
    close(`lava surface probe ${i} height`, height, expected.shallow.surface[i][0], 0.05)
    close(`lava surface probe ${i} vertical speed`, speed, expected.shallow.surface[i][1], 0.05)
  })
  for (const [name, group] of Object.entries(actual.shallow.phase)) {
    group.forEach((batch, i) => {
      const match = expected.shallow.phase[name][i]
      close(`${name} batch ${i} clock`, batch.clock, match.clock, 0.02)
      equal(`${name} batch ${i} live count`, batch.active.length, match.active.length)
      batch.active.forEach((record, j) => record.forEach((value, k) =>
        close(`${name} batch ${i} particle ${j} field ${k}`, value, match.active[j][k], k === 0 ? 0.02 : 0.08)))
    })
  }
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
    const matched = reference?.runs.find(entry => entry.label === label && !entry.errors.length)
    if (reference && !matched) throw new Error(`${label}: no matching reference run`)
    report.runs.push(run)
    const context = await browser.newContext({
      viewport, deviceScaleFactor: 2, isMobile: phone, hasTouch: phone,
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
      }, { backend, tier, phone, overrides: { ...shared, 'sun.timeOfDay': shot.hour, 'camera.distance': shot.cameraDistance ?? 16,
        // 285 m still reaches far LOD with the normal 4× threshold and 15% hysteresis.
        ...(shot.distance ? { 'vehicle.detailNear': 60, 'gfx.frameCap': 0 } : {}) } })
      if (reference && (run.settings.unknown.length || JSON.stringify(run.settings) !== JSON.stringify(matched.settings))) {
        throw new Error(`${label}: render settings differ from reference: ${JSON.stringify(run.settings)}`)
      }
      if (shot.distance && run.settings.unknown.length) {
        throw new Error(`${label}: missing motion overrides: ${run.settings.unknown.join(', ')}`)
      }
      await ticks(page, 150)
      await page.waitForFunction(() => !window.mira.shell.transitioning && window.mira.terrain.ready, null, { timeout: 120_000 })
      const start = shot.position
        ? { x: shot.position[0], y: shot.position[1], z: shot.position[2] }
        : await page.evaluate(({ source, lava }) => {
            const resolveStart = (0, eval)('(' + source + ')')
            const { terrain } = window.mira
            if (lava) {
              // The caldera walls were the obstruction. Drive tangentially in the lava sea,
              // where the normal vehicle contact effects can be seen along a low sightline.
              return Array.from({ length: 16 }, (_, i) => {
                const angle = i * Math.PI / 8
                const x = Math.cos(angle) * terrain.size * 0.42, z = Math.sin(angle) * terrain.size * 0.42
                return { x, y: terrain.liquidHeightAt(x, z) + 0.4, z, heading: Math.atan2(x, z) + Math.PI / 2 }
              }).filter(p => terrain.liquidKindAt(p.x, p.z) === 'lava' && terrain.heightAt(p.x, p.z) < p.y - 1)
            }
            const dune = resolveStart(terrain, { landmark: 'dune' })
            const low = []
            for (let i = 0; i < 16; i++) {
              const angle = i * Math.PI / 8
              const x = Math.cos(angle) * terrain.size * 0.29, z = Math.sin(angle) * terrain.size * 0.29
              const y = terrain.heightAt(x, z)
              if (terrain.liquidKindAt(x, z) === null) low.push({ x, y: y + 0.4, z, heading: Math.atan2(x, z) + Math.PI / 2 })
            }
            return [dune, ...low]
          }, { source: resolveCaptureTeleport.toString(), lava: shot.lava })
      if (shot.distance) {
        if (!start.length) throw new Error(`${label}: no exposed lava sea starting sites`)
        const current = await page.evaluate(() => window.mira.game.tick)
        run.startTick = matched?.startTick ?? Math.ceil((current + 80) / 100) * 100
        await stopAtTick(page, run.startTick)
      }
      run.pose = await page.evaluate(place, { shot, start })
      if (shot.distance) {
        run.corridor = await page.evaluate(() => window.fogCorridor)
        if (matched && JSON.stringify(run.corridor) !== JSON.stringify(matched.corridor)) {
          throw new Error(`${label}: selected corridor differs from reference: ${JSON.stringify(run.corridor)}`)
        }
        await stopAtTick(page, run.startTick + 80)
      } else await ticks(page, 80)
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
      for (const step of shot.distance ? [60, 120, 180] : [1]) {
        if (shot.distance) await stopAtTick(page, run.startTick + 80 + step)
        else await ticks(page, step)
        const frame = await page.evaluate(() => {
          const { player, game, terrain } = window.mira
          const speed = player.body.linvel()
          const vehicle = player.body.translation()
          const surfaces = []
          player.object.traverseVisible(node => {
            if (node.isMesh) surfaces.push({ name: node.name, material: node.material.name, instanced: Boolean(node.isInstancedMesh) })
          })
          return { tick: game.tick, time: game.time, tier: game.drawnPostTier, vehicle, orientation: player.object.quaternion.toArray(), speed: Math.hypot(speed.x, speed.y, speed.z),
            liquid: terrain.liquidKindAt(vehicle.x, vehicle.z), eye: game.camera.position.toArray(), surfaces }
        })
        if (frame.tier !== tier) throw new Error('Requested ' + tier + ' post graph, drew ' + frame.tier)
        if (shot.distance) {
          frame.shallow = await page.evaluate(() => window.fogSample())
          const view = frame.shallow
          if (view.pitch > 12 || view.eyeClearance < 1 || view.body.margin <= 0 || view.plume.margin <= 0 ||
              !view.canvas.every(n => n > 0) || !view.buffer.every(n => n > 0)) {
            throw new Error(`${label} tick ${frame.tick}: obstructed shallow view or missing scene buffer: ${JSON.stringify({
              pitch: view.pitch, eyeClearance: view.eyeClearance, body: view.body, plume: view.plume,
              eye: frame.eye, range: view.range, canvas: view.canvas, buffer: view.buffer,
            })}`)
          }
          if ((shot.lava ? frame.liquid !== 'lava' : frame.liquid !== null) || frame.speed < 1) {
            throw new Error(`${label} tick ${frame.tick}: expected a moving Buggy on ${shot.lava ? 'lava' : 'dry ground'}, got ${frame.liquid} at ${frame.speed.toFixed(2)} m/s`)
          }
          const lod = frame.surfaces.some(surface => surface.name === 'Mid tyres') ? 'mid'
            : frame.surfaces.some(surface => surface.name === 'Smooth tyres and chrome rings') ? 'near' : 'far'
          const expectedLod = shot.name === 'buggy-far-lod' ? 'far' : shot.remoteLook ? 'mid' : 'near'
          if (!frame.surfaces.some(surface => surface.name === 'Merged static surfaces') || lod !== expectedLod) {
            throw new Error(`${label} tick ${frame.tick}: expected ${expectedLod} body, found ${lod}: ${JSON.stringify(frame.surfaces)}`)
          }
          if (matched) compareFrame(`${label} tick ${frame.tick}`, frame, matched.frames[run.frames.length])
          // Restore every draw before saving the normal frame.
          frame.visibility = await checkDraws(page, shot, view)
          const body = frame.visibility.body
          body.meetsThreshold = body.scenePixels >= 12 && body.sceneSpan >= 8
          if (!matched && !body.meetsThreshold) {
            throw new Error(`${label} tick ${frame.tick}: body contribution too small: ${JSON.stringify(body)} (range ${view.range.toFixed(2)} m)`)
          }
          if (matched) for (const [mode, measurement] of Object.entries(frame.visibility)) {
            measurement.deltaScenePixels = measurement.scenePixels - matched.frames[run.frames.length].visibility[mode].scenePixels
          }
        }
        frame.file = label + '-' + (run.frames.length + 1) + '.png'
        await page.screenshot({ path: resolve(directory, frame.file), timeout: 60_000 })
        run.frames.push(frame)
      }
      if (shot.distance) {
        const first = run.frames[0].vehicle, last = run.frames.at(-1).vehicle
        if (Math.hypot(last.x - first.x, last.z - first.z) < 2) throw new Error(`${label}: less than 2 m of visible motion`)
        run.bodyVisible = run.frames.every(frame => frame.visibility.body.meetsThreshold)
        run.effectCoverage = {}
        for (const mode of ['alpha', ...(shot.lava ? ['additive'] : [])]) {
          const samples = run.frames.map(frame => frame.visibility[mode])
          run.effectCoverage[mode] = effectCoverage(shot, mode, samples, label, Boolean(matched))
        }
      }
      await context.close()
      if (video) {
        run.video = label + '.webm'
        run.videoContainsControls = Boolean(shot.distance)
        await video.saveAs(resolve(directory, run.video))
        await video.delete()
      }
    } finally {
      await context.close()
    }
    console.log(JSON.stringify(run))
  }
  report.complete = report.runs.every(run => run.errors.length === 0)
  if (reference) report.matched = process.env.MIRA_FOG_MATCH
} finally {
  clearTimeout(deadline)
  await browser?.close()
  await app.close()
  await writeFile(resolve(directory, [profile, backend, tier, 'report.json'].join('-')), JSON.stringify(report, null, 2))
}
if (report.runs.some(run => run.errors.length)) process.exitCode = 1
