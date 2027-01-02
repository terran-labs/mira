/**
 * Desktop WebGPU capture for issue #2122:
 *   1. Close-up of Rey holding and firing the compact sci-fi Nerf laser blaster with a cyan Plasma Tag beam exiting the nozzle.
 *   2. Front-quarter view showing Rey's razor-slim bladed target silhouette.
 *   3. Side-profile view showing one-handed extended arm, tucked left off-hand, and counterweight tail.
 *   4. Plasma Thunder amber energy-drum close-up with charge glow at the nozzle.
 *
 * Usage on Nexus:
 *   MIRA_URL=$NEXUS_URL node tests/vehicles2/rey-laser-blaster-2122-capture.mjs "$NEXUS_OUT"
 */
import '../../tools/lib/legacy-env.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const base = (process.env.MIRA_URL ?? process.env.NEXUS_URL ?? '').replace(/\/+$/, '') + '/'
if (!base || base === '/') throw new Error('Set MIRA_URL or NEXUS_URL')
const out = process.argv[2] ?? process.env.NEXUS_OUT ?? '/tmp/rey-blaster-2122'
await mkdir(out, { recursive: true })

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

const errors = []
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await context.routeWebSocket(/\/ws(?:\?|$)/, socket => socket.close())
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', m => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`)
  })

  await page.goto(`${base}?planet=alpine&seed=7&vehicle=rey&autoplay=1&room=rey-blaster-${Date.now()}`)
  await page.waitForFunction(
    () => window.mira?.shell?.playing && window.miraNet?.gear && window.mira.player?.kind === 'rey' && window.mira.game.tick > 90,
    null,
    { timeout: 180000 },
  )

  // Set crisp daylight lighting, hide HUD chrome, and settle Rey on flat open ground.
  await page.evaluate(() => {
    document.exitPointerLock?.()
    const s = window.mira
    const p = s.params
    p.set('gfx.auto', false)
    p.set('gfx.level', 2)
    p.set('bots.count', 0)
    p.set('daydream.seconds', 0)
    p.set('sun.dayLength', 0)
    p.set('sun.timeOfDay', 10.5)
    for (const n of document.body.children) {
      if (n.tagName !== 'CANVAS' && n.tagName !== 'SCRIPT') n.style.visibility = 'hidden'
    }
    const rey = s.player
    rey.input.x = rey.input.y = rey.input.z = rey.input.w = 0
    rey.input.special = false
    rey.input.brakes = false
    rey.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    rey.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    window.miraNet.gear.select('beam')
  })

  // Preroll >= 1.2 s so Rey is settled cleanly on foot with cape relaxed.
  await page.waitForTimeout(1400)

  const shootAndFrame = async (name, mode, eyeLocal, lookLocal, fireMode = 'beam') => {
    const diag = await page.evaluate(
      async ({ mode, eyeLocal, lookLocal, fireMode }) => {
        const s = window.mira
        const n = window.miraNet
        const rey = s.player
        s.game.input.external.fire = false
        n.bigRed.cancel()
        n.gear.select(mode)

        rey.object.updateMatrixWorld(true)
        const basePos = rey.object.position.clone()
        const q = rey.object.quaternion.clone()
        const fwd = basePos.clone().set(0, 0, -1).applyQuaternion(q).normalize()
        const right = basePos.clone().set(1, 0, 0).applyQuaternion(q).normalize()
        const up = basePos.clone().set(0, 1, 0).applyQuaternion(q).normalize()
        const aimDir = fwd.clone().addScaledVector(up, 0.04).normalize()

        const toWorld = ([rx, ry, rz]) =>
          basePos.clone().addScaledVector(right, rx).addScaledVector(up, ry).addScaledVector(fwd, rz)
        window.__camEye = toWorld(eyeLocal)
        window.__camLook = toWorld(lookLocal)
        if (!window.__camHold) {
          window.__camHold = s.game.add({
            update() {
              s.game.camera.position.copy(window.__camEye)
              s.game.camera.lookAt(window.__camLook)
              s.game.camera.updateMatrixWorld()
            },
          })
        }

        const waitFrames = count =>
          new Promise(resolve => {
            let left = count
            const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step))
            requestAnimationFrame(step)
          })

        if (fireMode === 'redCharge') {
          // Hold fire on Plasma Thunder so the glowing amber drum + nozzle charge funnel engage live.
          s.game.input.external.fire = true
          await waitFrames(30)
        } else {
          // Fire once to enter & settle the full one-handed bladed stance, then fire fresh right before capture.
          n.fire([aimDir.x, aimDir.y, aimDir.z])
          await waitFrames(18)
          n.fire([aimDir.x, aimDir.y, aimDir.z])
          await waitFrames(2)
        }

        const muzzle = basePos.clone()
        const hasMuzzle = rey.getBlasterMuzzleWorld(muzzle)
        const leftPalm = rey.rig.leftArm.wrist.getWorldPosition(basePos.clone())
        const blasterObj = rey.rig.object.getObjectByName('rey-blaster')
        const grappleObj = rey.rig.object.getObjectByName('rey-grapple')
        const blasterWorld = blasterObj ? blasterObj.getWorldPosition(basePos.clone()) : null
        const outDiag = {
          mode,
          hasMuzzle,
          blasterVisible: Boolean(blasterObj?.visible),
          grappleVisible: Boolean(grappleObj?.visible),
          stanceWeight: Number(rey.rig.blasterStanceWeight.toFixed(3)),
          bladeDeg: Number((((rey.rig.pelvis.rotation.y + rey.rig.torso.rotation.y) * 180) / Math.PI).toFixed(1)),
          leftHandGap: blasterWorld ? Number(leftPalm.distanceTo(blasterWorld).toFixed(3)) : null,
          muzzleOffsetAhead: Number(muzzle.clone().sub(basePos).dot(fwd).toFixed(3)),
          activeShots: n.lasers.count,
        }
        return outDiag
      },
      { mode, eyeLocal, lookLocal, fireMode },
    )
    await page.screenshot({ path: `${out}/${name}.png` })
    await page.evaluate(() => { window.mira.game.input.external.fire = false })
    return { name, ...diag }
  }

  const results = []
  // 1. Close-up of Rey holding & firing the compact Nerf blaster with cyan beam exiting nozzle.
  results.push(await shootAndFrame('rey-blaster-closeup', 'beam', [0.78, 0.50, 1.32], [0.08, 0.36, 0.42], 'beam'))
  // 2. Front-quarter view emphasizing Rey's slim bladed target profile.
  results.push(await shootAndFrame('rey-blaster-bladed-front', 'beam', [0.72, 0.22, 2.75], [0.02, 0.06, 0.20], 'beam'))
  // 3. Side-profile view showing extended right arm, tucked left off-hand, and counterweight tail.
  results.push(await shootAndFrame('rey-blaster-bladed-side', 'beam', [2.25, 0.24, 1.15], [0.02, 0.08, 0.22], 'beam'))
  // 4. Plasma Thunder fiery amber energy-drum & nozzle charge close-up.
  results.push(await shootAndFrame('rey-blaster-thunder-amber', 'red', [0.82, 0.48, 1.36], [0.08, 0.36, 0.42], 'redCharge'))

  await writeFile(`${out}/capture-report.json`, JSON.stringify({ results, errors }, null, 2))
  console.log(JSON.stringify({ results, errors }, null, 2))
  if (errors.length) process.exit(1)
  for (const r of results) {
    if (!r.blasterVisible || r.grappleVisible || r.stanceWeight < 0.8) {
      throw new Error(`Unexpected capture state for ${r.name}: ${JSON.stringify(r)}`)
    }
  }
  console.log('REY BLASTER 2122 CAPTURE OK')
} finally {
  await browser.close()
}
