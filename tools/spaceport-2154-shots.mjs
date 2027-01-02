/**
 * Matched desktop + phone portrait WebGPU verification for issue #2154
 * (`/spaceport` short jump link drops directly into a Cyber Behemoth beside a launching Mars Starship).
 *
 * Captures two shots per viewport (desktop 1440x900 and phone portrait 390x844 @ 2x):
 *   1. `spaceport-<view>-arrival.png` right after landing settle (~T-10 s, Cyber Behemoth facing standing Starship)
 *   2. `spaceport-<view>-launch.png` right at Raptor ignition / liftoff (~T+2 s, glowing plume & rising Starship)
 *
 * Usage (via Nexus capture queue):
 *   node tools/spaceport-2154-shots.mjs "$NEXUS_OUT" --url="$NEXUS_URL"
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira2154', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const baseUrl = flag('url', process.env.NEXUS_URL || '')

if (!baseUrl) {
  console.error('spaceport-2154-shots: --url or NEXUS_URL is required')
  process.exit(2)
}

const VIEW = {
  desktop: { width: 1440, height: 900, dpr: 1, mobile: false, gfx: 3 },
  phone: { width: 390, height: 844, dpr: 2, mobile: true, gfx: 2 },
}

setTimeout(() => {
  console.error('spaceport-2154-shots: deadline reached, giving up')
  process.exit(2)
}, 12 * 60 * 1000).unref()

await mkdir(out, { recursive: true })

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

async function waitTicks(page, count) {
  const from = await page.evaluate(() => window.mira?.game?.tick ?? 0)
  await page.waitForFunction(
    ({ target }) => (window.mira?.game?.tick ?? 0) >= target,
    { target: from + count },
    { timeout: 120000 },
  )
}

async function readTelemetry(page) {
  return page.evaluate(() => {
    const m = window.mira
    const p = m?.planets?.currentPlanet?.()
    const vehicle = m?.player
    const pos = vehicle?.body?.translation?.()
    const vel = vehicle?.body?.linvel?.()
    const rot = vehicle?.body?.rotation?.()
    const port = m?.terrain?.data?.riftTraffic?.port
    const size = m?.terrain?.wrapSize ?? m?.terrain?.size ?? 2048
    const wrapDelta = (a, b) => {
      const d = b - a
      return d - Math.round(d / size) * size
    }
    const distPort = pos && port ? Math.hypot(wrapDelta(port.x, pos.x), wrapDelta(port.z, pos.z)) : null
    const fx = rot ? -2 * (rot.w * rot.y + rot.x * rot.z) : null
    const fz = rot ? -(1 - 2 * (rot.x * rot.x + rot.y * rot.y)) : null
    return {
      href: location.href,
      boot: document.documentElement.dataset.boot ?? null,
      playing: Boolean(m?.shell?.playing),
      transitioning: Boolean(m?.shell?.transitioning),
      lobbyOpen: Boolean(document.querySelector('.mira-shell:not(.playing)')),
      planet: p?.id ?? null,
      seed: m?.params?.get?.('world.seed')?.value ?? null,
      vehicle: vehicle?.kind ?? null,
      config: vehicle?.config ?? null,
      backend: m?.game?.backend ?? null,
      tick: m?.game?.tick ?? 0,
      speed: vel ? +Math.hypot(vel.x, vel.z).toFixed(3) : null,
      verticalSpeed: vel ? +vel.y.toFixed(3) : null,
      position: pos ? { x: +pos.x.toFixed(2), y: +pos.y.toFixed(2), z: +pos.z.toFixed(2) } : null,
      headingDeg: fx !== null && fz !== null ? +(((Math.atan2(-fx, -fz) * 180 / Math.PI) % 360 + 360) % 360).toFixed(1) : null,
      distToPortCentre: distPort !== null ? +distPort.toFixed(1) : null,
      hasSpaceportPlan: Boolean(port),
    }
  })
}

const report = []
try {
  for (const [view, cfg] of Object.entries(VIEW)) {
    const context = await browser.newContext({
      viewport: { width: cfg.width, height: cfg.height },
      deviceScaleFactor: cfg.dpr,
      isMobile: cfg.mobile,
      hasTouch: cfg.mobile,
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })

    const targetUrl = new URL(`/spaceport?gfx=${cfg.gfx}`, baseUrl).href
    await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 180000 })
    await page.waitForFunction(
      () => Boolean(window.mira?.shell?.playing && !window.mira.shell.transitioning && (window.mira.game?.tick ?? 0) > 15),
      null,
      { timeout: 240000 },
    )
    // Hold brakes so the Cyber Behemoth stays planted on the viewing apron during the launch countdown.
    await page.evaluate(() => {
      window.mira.game.quality.setAuto(false)
      window.mira.game.input.external.brakes = true
    })

    // Preroll ~3.5 s so the materialize beam finishes and the Behemoth settles firmly on all 4 tires (~T-9.5 s).
    await waitTicks(page, 210)
    const arrivalState = await readTelemetry(page)
    const arrivalFile = `spaceport-${view}-arrival.png`
    await page.screenshot({ path: `${out}/${arrivalFile}` })
    const arrivalRow = { phase: 'arrival', view, file: arrivalFile, ...arrivalState, errors: errors.splice(0) }
    report.push(arrivalRow)
    console.log(JSON.stringify(arrivalRow))

    // Wait ~10.5 seconds into Raptor ignition & liftoff for Shot 2 (~T+1..2 s roaring climb above the Behemoth).
    await page.waitForTimeout(10500)
    const launchState = await readTelemetry(page)
    const launchFile = `spaceport-${view}-launch.png`
    await page.screenshot({ path: `${out}/${launchFile}` })
    const launchRow = { phase: 'launch', view, file: launchFile, ...launchState, errors: errors.splice(0) }
    report.push(launchRow)
    console.log(JSON.stringify(launchRow))

    await context.close()
    // Allow room WebSocket disconnect to settle so the next viewport also opens cleanly.
    await new Promise(resolve => setTimeout(resolve, 2500))
  }
} finally {
  await browser.close()
}

await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2))

const bad = []
for (const row of report) {
  if (row.errors.length > 0) bad.push(`${row.view}/${row.phase}: errors=${row.errors.join('; ')}`)
  if (!row.playing || row.lobbyOpen) bad.push(`${row.view}/${row.phase}: expected direct play without lobby`)
  if (row.planet !== 'ares') bad.push(`${row.view}/${row.phase}: expected planet ares, got ${row.planet}`)
  if (row.vehicle !== 'cyber' || row.config !== 1) {
    bad.push(`${row.view}/${row.phase}: expected Cyber Behemoth (cyber config 1), got ${row.vehicle} config ${row.config}`)
  }
  if (!row.hasSpaceportPlan) bad.push(`${row.view}/${row.phase}: missing Rift spaceport plan`)
  if (row.distToPortCentre === null || row.distToPortCentre > 78) {
    bad.push(`${row.view}/${row.phase}: expected vehicle on Spaceport apron (<= 78 m from centre), got ${row.distToPortCentre}`)
  }
  if (row.speed === null || row.speed > 1.0) {
    bad.push(`${row.view}/${row.phase}: vehicle not settled on apron (speed=${row.speed})`)
  }
}

console.log(`spaceport-2154-shots: ${report.length} shots, ${bad.length} failures`)
if (bad.length > 0) {
  console.error(bad.join('\n'))
  process.exit(1)
}
process.exit(0)
