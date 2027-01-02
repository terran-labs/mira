/**
 * Matched WebGPU showcase captures of the integrated 5-lane #2086 Mars Metropolis on Mars (Rift).
 *
 * Usage on Nexus (via `nexus-queue.py add --here capture`):
 *   node tools/mars-metropolis-showcase-2086.mjs "$NEXUS_URL" "$NEXUS_OUT"
 *
 * Captures 7 crisp desktop WebGPU frames (1440x900, High quality, seed 643482):
 *  1. 01-skyline-sunrise.png              (sun.timeOfDay = 6.2)
 *  2. 02-skyline-day.png                  (sun.timeOfDay = 12.5)
 *  3. 03-skyline-sunset.png               (sun.timeOfDay = 18.6)
 *  4. 04-skyline-night.png                (sun.timeOfDay = 23.0)
 *  5. 05-gateway-arch-road.png            (Calatrava over-road gateway arch & clear roadway)
 *  6. 06-spaceport-mechazilla-elevator.png (Grounded Starbase apron, Mechazilla drive-on elevator & CAA/QD arms)
 *  7. 07-spaceport-hls-lift.png           (Parked Mars HLS Cargo Starship & exterior flank lift)
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { browserEnv } from './lib/safe-env.mjs'

const [origin = process.env.NEXUS_URL, out = process.env.NEXUS_OUT || '.runtime/mars-2086-showcase', seedArg = '643482'] = process.argv.slice(2)
if (!origin) {
  console.error('usage: node tools/mars-metropolis-showcase-2086.mjs <origin> <out-dir> [seed]')
  process.exit(2)
}

const seed = Number(seedArg) || 643482
const VIEW = { width: 1440, height: 900 }
const LEVEL = 4

setTimeout(() => {
  console.error('mars-metropolis-showcase-2086: deadline reached')
  process.exit(2)
}, 20 * 60 * 1000).unref()

await mkdir(out, { recursive: true })

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120_000 })
}

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  env: browserEnv(),
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

const report = []
const errors = []

try {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: 1 })
  page.on('pageerror', e => { errors.push(`pageerror: ${e.message}`); console.error('pageerror:', e.message) })
  page.on('console', m => {
    if (m.type() === 'error') {
      errors.push(`console.error: ${m.text()}`)
      console.error('console.error:', m.text())
    }
  })

  const room = `mars2086-${seed}-${Date.now().toString(36)}`
  const worldCode = `ares.${seed}~bots.count=0,sun.dayLength=0,sun.timeOfDay=12.5`
  const url = `${origin}?world=${encodeURIComponent(worldCode)}&autoplay=1&vehicle=buggy&daydream=0&gfx=${LEVEL}&room=${room}`
  console.log('Loading:', url)
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 })
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240_000 })

  // Wait until the Mars Metropolis and Grounded Spaceport finish building and standing.
  await page.waitForFunction(() => {
    const m = window.mira
    if (!m?.terrain || !m.game?.scene) return false
    const status = m.terrain.colonyStatus?.()
    const hasCity = !!m.game.scene.getObjectByName('Spoketown Citadel Metropolis')
    const hasPort = !!m.game.scene.getObjectByName('Arrival towers')
    return status === 'ready' && hasCity && hasPort
  }, null, { timeout: 180_000 })

  await page.evaluate(level => {
    const { params, game } = window.mira
    game.quality.setAuto(false)
    game.quality.setLevel(level)
    game.input.external.brakes = true
    params.set('sun.dayLength', 0)
    params.set('bots.count', 0)
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) {
      if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    }
  }, LEVEL)

  // Compute exact landmark camera poses directly from the live Rift terrain & scene graph.
  const poses = await page.evaluate(() => {
    const { terrain, game } = window.mira
    const traffic = terrain.data.riftTraffic
    const size = terrain.data.size
    const wrapDelta = (a, b) => {
      let d = b - a
      if (d > size * 0.5) d -= size
      if (d < -size * 0.5) d += size
      return d
    }
    const town = traffic.town
    const townY = terrain.heightAt(town.x, town.z)
    const port = traffic.port
    const portY = terrain.heightAt(port.x, port.z)
    const solar = traffic.solar ?? town
    const portYaw = Math.atan2(wrapDelta(solar.x, port.x), wrapDelta(solar.z, port.z))

    // Hero elevated skyline pose overlooking Conservatory, Solar Ring Spire, Helical Towers, Maglev & Arcologies.
    const yaw = town.yaw ?? 0
    const skyDx = Math.cos(yaw - 0.55)
    const skyDz = Math.sin(yaw - 0.55)
    const skyEyeX = town.x + skyDx * 330
    const skyEyeZ = town.z + skyDz * 330
    const skyEyeY = Math.max(townY + 135, terrain.heightAt(skyEyeX, skyEyeZ) + 75)

    // Find a clear road point approaching the Metropolis to frame an over-road Calatrava gateway arch.
    const roads = terrain.data.roads ?? []
    let bestArchEye = { x: town.x + Math.cos(yaw) * 165, y: townY + 12, z: town.z + Math.sin(yaw) * 165 }
    let bestArchTarget = { x: town.x, y: townY + 26, z: town.z }
    let bestDistScore = Infinity
    for (const road of roads) {
      const pts = road.points ?? []
      for (let i = 2; i < pts.length - 2; i++) {
        const p = pts[i]
        const dx = wrapDelta(town.x, p.x)
        const dz = wrapDelta(town.z, p.z)
        const r = Math.hypot(dx, dz)
        if (r < 110 || r > 235) continue
        const score = Math.abs(r - 155)
        if (score < bestDistScore) {
          bestDistScore = score
          const pPrev = pts[i - 2]
          const pNext = pts[i + 2]
          let tx = wrapDelta(pPrev.x, pNext.x)
          let tz = wrapDelta(pPrev.z, pNext.z)
          const tl = Math.hypot(tx, tz) || 1
          tx /= tl; tz /= tl
          // Orient along the road pointing toward the city hub.
          if (tx * (-dx) + tz * (-dz) < 0) { tx = -tx; tz = -tz }
          const ex = p.x - tx * 34
          const ez = p.z - tz * 34
          const ey = terrain.heightAt(ex, ez) + 7.5
          const tarX = p.x + tx * 24
          const tarZ = p.z + tz * 24
          const tarY = terrain.heightAt(tarX, tarZ) + 12.0
          bestArchEye = { x: ex, y: ey, z: ez }
          bestArchTarget = { x: tarX, y: tarY, z: tarZ }
        }
      }
    }

    // Spaceport local-to-world transform matching createSpaceport (port.rotation.y = portYaw).
    const c = Math.cos(portYaw), s = Math.sin(portYaw)
    const portWorld = (lx, ly, lz) => [
      port.x + c * lx + s * lz,
      portY + ly,
      port.z - s * lx + c * lz,
    ]

    // Mechazilla tower + drive-on vehicle elevator + CAA/QD arms hero shot.
    const mechEye = portWorld(-72, 22, 46)
    const mechTarget = portWorld(-24, 34, 2)

    // Parked Mars HLS Cargo Starship (local x=0, z=-44, lift facing +Z) + exterior flank winch lift hero shot.
    const hlsEye = portWorld(24, 14, -6)
    const hlsTarget = portWorld(0, 18, -44)

    // Inspect scene stats right after load.
    let cityPresent = !!game.scene.getObjectByName('Spoketown Citadel Metropolis')
    let portPresent = !!game.scene.getObjectByName('Arrival towers')

    return {
      backend: game.backend,
      level: game.quality.governor.level,
      cityPresent,
      portPresent,
      skyline: {
        eye: [skyEyeX, skyEyeY, skyEyeZ],
        target: [town.x, townY + 34, town.z],
        fov: 58,
      },
      gatewayArch: {
        eye: [bestArchEye.x, bestArchEye.y, bestArchEye.z],
        target: [bestArchTarget.x, bestArchTarget.y, bestArchTarget.z],
        fov: 64,
      },
      mechazilla: {
        eye: mechEye,
        target: mechTarget,
        fov: 56,
      },
      hlsLift: {
        eye: hlsEye,
        target: hlsTarget,
        fov: 54,
      },
    }
  })

  const shots = [
    { file: '01-skyline-sunrise.png', pose: poses.skyline, timeOfDay: 6.2 },
    { file: '02-skyline-day.png', pose: poses.skyline, timeOfDay: 12.5 },
    { file: '03-skyline-sunset.png', pose: poses.skyline, timeOfDay: 18.6 },
    { file: '04-skyline-night.png', pose: poses.skyline, timeOfDay: 23.0 },
    { file: '05-gateway-arch-road.png', pose: poses.gatewayArch, timeOfDay: 10.5 },
    { file: '06-spaceport-mechazilla-elevator.png', pose: poses.mechazilla, timeOfDay: 15.0 },
    { file: '07-spaceport-hls-lift.png', pose: poses.hlsLift, timeOfDay: 16.5 },
  ]

  for (const shot of shots) {
    const applied = await page.evaluate(({ pose, timeOfDay }) => {
      const s = window.mira
      const V = s.game.camera.position.constructor
      s.params.set('sun.timeOfDay', timeOfDay)
      const ey = Math.max(pose.eye[1], s.terrain.heightAt(pose.eye[0], pose.eye[2]) + 3.0)
      s.camera.setCinematicPose(new V(pose.eye[0], ey, pose.eye[2]), new V(...pose.target), pose.fov)
      return { eye: [pose.eye[0], ey, pose.eye[2]].map(v => +v.toFixed(1)), target: pose.target.map(v => +v.toFixed(1)), timeOfDay }
    }, shot)

    // Let LOD transitions, sky atmosphere, and instanced maglev/elevator frames settle cleanly.
    await ticks(page, 45)

    const metrics = await page.evaluate(() => {
      const { game } = window.mira
      let visibleDraws = 0
      let visibleTris = 0
      const city = game.scene.getObjectByName('Spoketown Citadel Metropolis')
      let cityDraws = 0
      let cityTris = 0
      const countTree = (root, onMesh) => {
        root?.traverseVisible(o => {
          if (!o.isMesh) return
          const g = o.geometry
          const base = (g?.index ? g.index.count : g?.attributes?.position?.count ?? 0) / 3
          const tris = o.isInstancedMesh ? base * o.count : base
          onMesh(tris)
        })
      }
      countTree(game.scene, tris => { visibleDraws++; visibleTris += tris })
      countTree(city, tris => { cityDraws++; cityTris += tris })
      return {
        backend: game.backend,
        level: game.quality.governor.level,
        visibleDraws,
        visibleTris: Math.round(visibleTris),
        cityDraws,
        cityTris: Math.round(cityTris),
      }
    })

    await page.screenshot({ path: `${out}/${shot.file}` })
    const row = { file: shot.file, ...applied, ...metrics }
    report.push(row)
    console.log('SHOT:', JSON.stringify(row))
  }

  await page.close()
} finally {
  await browser.close()
}

await writeFile(`${out}/showcase-report.json`, JSON.stringify({ seed, view: VIEW, level: LEVEL, report, errors }, null, 2))
console.log(`mars-metropolis-showcase-2086: captured ${report.length} frames, errors=${errors.length}`)
if (report.length < 7 || errors.length > 0) {
  process.exitCode = 1
}
