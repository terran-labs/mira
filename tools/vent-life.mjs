/** High, Archipelago 8526. Capture stills at a fixed simulation step.
 * node tools/vent-life.mjs OUTPUT [desktop,phone] [12,0] [reef,shrimp,school]
 * No staging or material overrides. The camera and the shared water clock are the only moving inputs.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { createServer } from 'vite'

const [out, profiles = 'desktop,phone', hours = '12,0', shots = 'reef,shrimp,school,worm,shrimp1,school1,worm1,shrimp2,school2,worm2'] = process.argv.slice(2)
const deadline = setTimeout(() => { process.exitCode = 2; void browser.close() }, 14 * 60 * 1000)
deadline.unref()
await mkdir(out, { recursive: true })
const server = await createServer({ server: { port: 0, host: '127.0.0.1', allowedHosts: ['beta.localhost'] }, logLevel: 'error' })
await server.listen()
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })

async function install(phone) {
  const { terrain, game, camera, params } = window.mira
  const { setWaterClock } = await import('/src/world/water/seaWaves.ts')
  const { buildVentEcosystemLayout } = await import('/src/world/terrain/ventFauna.ts')
  const { resolvedQualityProfile } = await import('/src/core/quality.ts')
  if (resolvedQualityProfile() !== (phone ? 'mobile' : 'desktop')) throw Error('Wrong profile')
  const sea = terrain.seabed
  const site = [...terrain.thermalVentSites()].filter(v => v.height > 3.25).sort((a,b) => b.y - a.y)[0]
  if (!site) throw Error('No vent')
  const { creatures, worms } = buildVentEcosystemLayout([site], site, sea.sampler, 0, phone)
  const shrimp = creatures[0], fish = creatures[5] // outer lane, clear of the rest of the school
  const V = game.camera.position.constructor
  const axis = a => new V(Math.cos(a), 0, Math.sin(a))
  const center = new V(site.x, site.y, site.z)
  const pivot = new V(shrimp.cx, shrimp.cy, shrimp.cz)
  const front = shrimp.phase
  let clock = 0
  setWaterClock(() => clock)
  const canvas = game.renderer.domElement
  for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  const fauna = sea.ventFauna
  const { FIELD_CAPACITY } = await import('/src/world/terrain/ventField.ts')
  // Count the actual indexed skins in the three prebuilt field slots.
  const counts = {}
  for (const [name, field] of [['aCritSurf', fauna.swimmers], ['aWormPart', fauna.worms]]) {
    const g = field.geometry, part = g.attributes[name]
    for (const slot of [FIELD_CAPACITY, 0, FIELD_CAPACITY + 1]) {
      let first = 0
      while (first < g.index.count && part.getW(g.index.getX(first)) !== slot) first++
      const stats = {}
      for (let i = first; i < g.index.count; i++) {
        const vertex = g.index.getX(i)
        if (part.getW(vertex) !== slot) break
        const kind = field === fauna.worms ? 'worm' : part.getX(vertex) ? 'minnow' : 'shrimp'
        const skin = stats[kind] ??= { vertices: new Set(), indices: 0 }
        skin.vertices.add(vertex)
        skin.indices++
      }
      for (const [kind, skin] of Object.entries(stats)) {
        ;(counts[kind] ??= []).push({ vertices: skin.vertices.size, triangles: skin.indices / 3 })
      }
    }
  }
  const select = fauna.detail.bind(fauna)
  let forced
  fauna.detail = (eye, mobile, force) => {
    select(eye, mobile, force)
    if (forced == null) return
    // Inspect one site at the specified level. The rest keep the normal distance choice.
    const target = fauna.field.find(v => Math.hypot(v.x - site.x, v.z - site.z) < .1)
    if (target) {
      if (!forced) for (const site of fauna.field) if (!site.detail) site.detail = 1
      target.detail = forced
      fauna.swimmers.select(fauna.field, mobile)
      fauna.worms.select(fauna.field, mobile)
    }
  }
  window.frameVent = (name, offset, hour) => {
    const shot = name.replace(/[012]$/, '')
    forced = shot === 'reef' ? null : shot === name ? 0 : Number(name.at(-1))
    params.set('sun.timeOfDay', hour)
    clock = (shot === 'reef' ? 17 : 6) + offset
    let aim = center.clone().add(new V(0, site.height * .58, 0))
    let eye = aim.clone().addScaledVector(axis(front + .66), 10)
    let fov = phone ? 76 : 35
    if (shot === 'shrimp') {
      const launch = (Math.PI / 2 - shrimp.g + 2 * Math.PI) / (Math.floor(shrimp.speed * 30) * Math.PI * 2 / 256)
      clock = launch - .9 + offset
      aim = pivot.clone().addScaledVector(axis(front), shrimp.radius)
      eye = aim.clone().addScaledVector(axis(front + .87), phone ? 2.25 : 1.65)
      eye.y += .19
      fov = phone ? 60 : 32
    } else if (shot === 'worm') {
      const worm = [...worms].sort((a,b) => b.height - a.height)[0]
      const bearing = Math.atan2(worm.z - site.z, worm.x - site.x)
      aim = new V(worm.x, worm.y + worm.height * .57, worm.z)
      eye = aim.clone().addScaledVector(axis(bearing), 2.95)
      fov = phone ? 49 : 53
    } else if (shot === 'school') {
      const t = clock * Math.PI * 2 / 256
      const a = fish.phase + Math.sign(fish.speed) * 15 * t + .33 * Math.sin(t * 9 + fish.b)
      aim = new V(fish.cx, fish.cy + fish.bobAmp * Math.sin(t * 31 + fish.g), fish.cz)
        .addScaledVector(axis(a), fish.radius + .09 * Math.sin(t * 22 + fish.g))
      eye = aim.clone().addScaledVector(axis(a + .3 * Math.sign(fish.speed)), phone ? 3.1 : 2.42)
      eye.y -= .09
      fov = phone ? 65 : 34
    }
    camera.setCinematicPose(eye, aim, fov)
    // Start at the requested pose in the player's wrapped copy. Easing from
    // the previous shot gave a different crop at each level of detail.
    const pose = camera.cinematic
    game.camera.position.copy(pose.position)
    pose.look.copy(pose.target)
    game.camera.fov = fov
    game.camera.updateProjectionMatrix()
    return { eye, aim, clock, visible: sea.ventFauna.creatureMesh.visible, level: game.quality.governor.level }
  }
  window.frameVent('reef', -1, 12)
  return { site, shrimp, fish, counts, backend: game.backend }
}

const ticks = async (page, n) => {
  const stop = await page.evaluate(n => window.limit = window.tick + n, n)
  await page.waitForFunction(k => window.tick >= k, stop, { timeout: 120000 })
}
try {
  for (const profile of profiles.split(',')) {
    const phone = profile === 'phone'
    const page = await browser.newPage({ isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1,
      viewport: phone ? {width:390,height:844} : {width:1280,height:720},
      ...(phone ? {userAgent:'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'} : {}) })
    const errors = new Set()
    page.on('pageerror', e => errors.add(e.message))
    page.on('console', m => {
      if (/WebSocket connection/.test(m.text())) return
      if (m.type() === 'error' || /GPUValidationError|Error while parsing|invalid shader/i.test(m.text())) errors.add(m.text().slice(0,450))
    })
    await page.addInitScript(() => {
      let virtual = performance.now(), last = -1
      performance.now = () => virtual
      const raf = requestAnimationFrame.bind(window)
      window.limit = Infinity
      window.tick = 0
      window.requestAnimationFrame = fn => raf(t => {
        if (last !== t && window.tick < window.limit) { virtual += 1000 / 60; window.tick++ }
        last = t
        fn(virtual)
      })
    })
    await page.goto(`http://beta.localhost:${server.httpServer.address().port}/?planet=archipelago&seed=8526&autoplay=1&vehicle=buggy&daydream=0&room=vents-${Date.now().toString(36)}`)
    try {
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 210000 })
      await page.evaluate(() => {
        const { game, params } = window.mira
        game.quality.setAuto(false)
        game.quality.setLevel(3)
        params.set('sun.dayLength', 0)
        params.set('sun.spatialScale', 0)
        params.set('bots.keepCount', true)
        params.set('bots.count', 0)
      })
      await page.waitForFunction(() => window.mira.game.quality.governor.level === 3 && !document.querySelector('.quality-change-veil'), null, {timeout:120000})
      console.log(profile, JSON.stringify(await page.evaluate(install, phone)))
      await ticks(page, 90)
      for (const hour of hours.split(',')) for (const shot of shots.split(',')) {
        if (+hour === 0 && /[12]$/.test(shot)) continue
        const name = `${profile}-${hour}-${shot}`
        const cue = offset => page.evaluate(([shot, t, h]) => window.frameVent(shot, t, h), [shot, offset, +hour])
        await cue(-.92)
        await ticks(page, 22)
        for (let f = -8; f <= 0; f++) {
          const frame = await cue(f / 15)
          await ticks(page, 4)
          if (f < 0) continue
          if (!frame.visible || frame.level !== 3) throw Error(JSON.stringify(frame))
          frame.camera = await page.evaluate(() => window.mira.game.camera.position.toArray())
          console.log(name, JSON.stringify(frame), errors.size)
          await writeFile(`${out}/${name}.json`, JSON.stringify(frame))
          await page.screenshot({path: `${out}/${name}.jpg`, type:'jpeg', quality:94})
        }
      }
    } finally {
      console.log('errors', [...errors].slice(0,6))
      await page.close()
    }
  }
} finally {
  await browser.close()
  await server.close()
}
