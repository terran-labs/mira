/** Nexus capture lane. A fresh browser context per entry. Nothing
 * writes a vehicle pose or velocity. The only driving inputs are a held W
 * or full touch axis, plus ordinary steering through the bank. */
import { PHONE, checkProfile } from './lib/phone-page.mjs'
import { installShaderProbe } from './lib/shader-probe.mjs'
import { chromium } from 'playwright-core'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const out = process.env.NEXUS_OUT
const base = process.env.NEXUS_URL
if (!out || !base) throw Error('Run in the Nexus capture queue')
const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const summary = []
const lines = process.argv.slice(2)
let failures = 0

async function run(line) {
  const race = line === 'race' || line === 'race-phone'
  const phone = line === 'phone' || line === 'race-phone'
  const page = await browser.newPage(phone ? { ...PHONE, viewport: race ? { width:844, height:390 } : PHONE.viewport }
    : { viewport: { width:1600, height:900 }, deviceScaleFactor:1 })
  if (race) await page.addInitScript(installShaderProbe)
  const errors = [], gpu = [], frames = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    if (m.text().startsWith('[meet]')) console.log(line, m.text())
    if (m.type() === 'error') errors.push(m.text())
    if (m.type() === 'warning' && /GPUValidation|uncaptured|GPUDevice|validation error|shader error/i.test(m.text())) gpu.push(m.text())
  })
  await page.addInitScript(() => {
    window.__phase = 'loading'
    window.deviceErrors = []
    if (!globalThis.GPUAdapter) return
    if (window.__shaderProbe) for (const name of ['createShaderModule','createRenderPipeline','createRenderPipelineAsync','createComputePipeline','createComputePipelineAsync']) {
      const create = GPUDevice.prototype[name]
      GPUDevice.prototype[name] = function (descriptor, ...args) {
        const result = create.call(this, descriptor, ...args)
        window.__shaderProbe.native(name, descriptor.label, result)
        return result
      }
    }
    const old = GPUAdapter.prototype.requestDevice
    GPUAdapter.prototype.requestDevice = async function (...args) {
      const d = await old.apply(this, args)
      d.addEventListener('uncapturederror', e => window.deviceErrors.push(e.error.message))
      d.lost.then(e => window.deviceErrors.push(e.reason))
      return d
    }
  })
  try {
    const url = new URL(base)
    const name = race ? 'perilune' : line === 'loop' || line === 'link' || phone ? 'perilune' : 'perilune-' + line
    url.search = new URLSearchParams({ autoplay: 1, capture: 1, planet: 'moon', vehicle: 'buggy',
      seed: race ? 23956 : 42, meet: name, gfx: phone ? 2 : 4, daydream: 0, time: 10, room: 'perilune' + Date.now() })
    if (race) {
      url.pathname = '/lunar-raceway'
      url.search = new URLSearchParams({ capture:1, gfx:phone ? 2 : 4, daydream:0 })
    }
    await page.goto(url.href)
    if (race) {
      await page.waitForFunction(() => window.mira?.game?.renderer?._pipelines, null, {timeout:90000})
      await page.evaluate(() => window.__shaderProbe.attach())
    }
    await page.waitForFunction(() => window.mira?.game.tick > 30 && window.mira?.player?.object.visible &&
      !window.mira.shell.transitioning && !window.mira.materialize.isMaterializing(window.mira.player), null, { timeout: 150000 })
    await checkProfile(page,phone,line)
    // Entry hands unused gear effects to a background queue. Retain
    // every request, including those that finish after the cover lifts.
    if (race) await page.waitForFunction(() => !window.mira.game.leftForLater?.busy,
      null, { timeout:90000 })
    const setup = await page.evaluate(async ({ phone, line, race }) => {
      window.__phase = 'capture setup'
      const s = window.mira, g = s.game
      if (race && (!s.shell.playing || s.player.kind !== 'buggy')) throw Error('Raceway did not autoplay in Buggy')
      if (!race) s.shell.play()
      document.activeElement?.blur()
      const b = s.terrain.spaceBases
      const site = b.lunarSite
      if (!site) throw Error('No Perilune site ' + JSON.stringify([s.terrain.data.settings.look,s.terrain.data.seed,s.terrain.data.settings.spaceBases]))
      const device = g.renderer.backend?.device
      if (!device || g.backend !== 'webgpu') throw Error('Expected WebGPU')
      const adapter = await navigator.gpu.requestAdapter()
      const info = adapter.info
      if (/swiftshader|llvmpipe/i.test(info.description + info.architecture) || info.isFallbackAdapter) throw Error('Software renderer')
      for (const [id, value] of Object.entries({ 'gfx.auto': false, 'gfx.quality': phone ? 2 : 4,
        'bots.count': 0, 'daydream.seconds': 0, 'sun.dayLength': 0, 'sun.spatialScale': 0,
        'sun.timeOfDay': 10, 'hud.mode': 2, 'camera.mode': line === 'bank' ? 1 : 0 })) s.params.set(id, value)
      s.bots.setCapture({ count: 0 })
      await s.capture.begin({ seed: 1534, epochMs: race ? 1_800_000_000_000 : Date.now() })
      const entry = b.entries.find(e => e.plan.perilune)
      b.lodTriangleCounts(b.entries.indexOf(entry))
      const levels = entry.solidMeshes.map((m, lod) => ({ lod, triangles: m.geometry.index.count/3,
        vertices: m.geometry.attributes.position.count, draws: m.geometry.groups.length || 1, material: m.material.name }))
      // Count calls for this camera separately from the shadow passes.
      window.deckDraws = []
      entry.solidMeshes.forEach((mesh,lod) => {
        const draw = mesh.onBeforeRender
        mesh.onBeforeRender = function (...args) {
          if (args[2] === g.camera) window.deckDraws.push(lod)
          draw.apply(this,args)
        }
      })
      const p = s.player
      const c = Math.cos(site.yaw), sn = Math.sin(site.yaw)
      const size = s.terrain.data.size
      const delta = x => x - size*Math.round(x/size)
      const local = t => {
        const x = delta(t.x-site.x), z = delta(t.z-site.z)
        return {x:c*x-sn*z, z:sn*x+c*z}
      }
      const trace = window.trace = []
      const sample = () => {
        const t = p.body.translation(), v = p.body.linvel(), q = p.body.rotation(), lens = g.camera.quaternion
        return { tick: g.tick, ...local(t), y:t.y-site.y,
          speed: Math.hypot(v.x,v.y,v.z), vy:v.y, up: 1-2*(q.x*q.x+q.z*q.z), bank: 2*(q.x*q.y+q.z*q.w),
          wheels: p.wheelsGrounded, loop: p.onLoop, sequence: p.teleportSeq, throttle:p.input.y, steer:p.input.x,
          cameraUp: 1-2*(lens.x*lens.x+lens.z*lens.z) }
      }
      g.add({ postPhysics() { trace.push(sample()) } }, 'Perilune observations')
      window.sample = sample
      window.view = (eye, target, fov) => {
        if (!eye) { s.camera.holdPose(undefined); return }
        const [x,y,z] = eye, dx = x-target[0], dz = z-target[2]
        s.camera.holdPose({ x:c*x+sn*z+site.x, y:y+site.y, z:c*z-sn*x+site.z, yaw:site.yaw+Math.atan2(dx,dz),
          pitch:Math.atan2(target[1]-y,Math.hypot(dx,dz)), fov, near:0.15 })
      }
      for (let i = 0; i < 45; i++) s.capture.step(60)
      return { human:local(s.terrain.data.spaceBases[0]), level:g.quality.governor.level, yaw:site.yaw, backend:g.backend, adapter:[info.vendor, info.architecture, info.description], seed:s.terrain.data.seed,
        gravity:g.world.gravity.y, site:[site.x,site.y,site.z], levels, first:trace.slice(0,50), initial: sample() }
    }, { phone, line, race })
    console.log(line, JSON.stringify({ ...setup, first:setup.first.length }))
    if (setup.initial.wheels < 2 || (!race && Math.abs(setup.initial.y) > 2)) throw Error('Entry missed the road')
    async function shot(id, eye, target, fov) {
      const { png, at, width, height, draws } = await page.evaluate(async ({eye,target,fov}) => {
        const c = window.mira.capture
        if (eye) window.view(eye, target, fov)
        for (let i=0; i<4; i++) c.step(0)
        window.deckDraws.length = 0
        if (!c.step(0, { grab:true })) throw Error('Frame was not drawn')
        const frame = await c.frame()
        const canvas = document.createElement('canvas')
        const { width, height } = frame
        canvas.width = width
        canvas.height = height
        canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(frame.pixels),width,height),0,0)
        if (eye) window.view()
        return { png:canvas.toDataURL('image/png').split(',')[1], width, height, draws:window.deckDraws, at:window.sample() }
      }, {eye,target,fov})
      await writeFile(join(out, id+'.png'), Buffer.from(png, 'base64'))
      frames.push({id,at,width,height,draws})
    }
    if (race) {
      if (setup.level !== (phone ? 2 : 4) || Math.abs(setup.gravity+9.81) > .001 || Math.abs(setup.initial.z-348) > 3 || Math.abs(setup.initial.x-216) > 4) throw Error('Unexpected entrance, gravity or quality')
      // The first readback creates the recorder's own compute pipelines.
      // Prime the recorder before taking a single measured frame.
      const preparation = await page.evaluate(async () => {
        const { capture, game } = window.mira
        capture.step(0,{ grab:true })
        await capture.frame()
        await game.renderer.backend.device.queue.onSubmittedWorkDone()
        const rows = window.__shaderProbe.snapshot().rows
        window.__phase = 'perilune'
        return rows
      })
      const {x,z} = setup.human
      const midX = (Math.max(350,x)+Math.min(-430,x))/2
      const midZ = (Math.max(585,z)+Math.min(-420,z))/2
      const high = Math.max(855, Math.abs(z-midZ)*1.84)
      await shot('overview', [midX, high, midZ+1], [midX,0,midZ], 65)
      await shot('gate',[168,-29,386],[216,-64,344],55)
      await shot('sweeper', [293,14,-57], [270,.8,-78], 46)
      await shot('sliders', [246,24,110], [216,-2,78], 54)
      await shot('gap', [-248,22,38], [-210,2,55], 54)
      const data = await page.evaluate(async () => {
        const { game, capture } = window.mira
        window.trace.length=0
        game.input.external.y = .65
        for (let i=0; i<180 && window.sample().z>226; i++) capture.step(80)
        game.input.external.y = 0
        await game.renderer.backend.device.queue.onSubmittedWorkDone()
        return {trace:window.trace, final:window.sample()}
      })
      await shot('drive')
      const checks = await page.evaluate(async () => {
        await window.mira.game.renderer.backend.device.queue.onSubmittedWorkDone()
        return { builds:window.__shaderProbe.snapshot().rows, device:window.deviceErrors }
      })
      gpu.push(...checks.device)
      const entered = data.final.z < 260 && data.final.y > setup.initial.y+1 &&
        data.trace.some(p => p.z < 270 && p.wheels >= 2) && data.trace.every(p => p.sequence === setup.initial.sequence)
      const builds = checks.builds.filter(row => row.request.phase === 'perilune' ||
        row.finish?.phase === 'perilune' || row.nativeFinish?.phase === 'perilune')
      const report = {line, setup, frames, errors, gpu, entered, ...data, preparation, builds}
      await writeFile(join(out,line+'.json'), JSON.stringify(report))
      console.log(JSON.stringify({line,level:setup.level,entered,initial:setup.initial,final:data.final,
        errors,gpu,preparation:preparation.length,builds:builds.length,first:builds.slice(0,2),frames:frames.map(f=>f.id)}))
      if (!entered || errors.length || gpu.length || builds.length || preparation.some(row => /perilune/i.test(row.what))) failures++
      await page.evaluate(() => window.mira.capture.end())
      return
    }
    if (line === 'loop') {
      await shot('hero', [-218,158,201], [21,-56,-3], 46)
      await shot('profile', [204,52,68], [16,12,0], 44)
      await shot('runways', [-190,62,174], [-56,-9,-10], 45)
      await shot('orbital', [182,352,-153], [54,-114,0], 64)
      await shot('apron', [-102,18,200], [-52,0,-10], 49)
      await shot('east', [142,30,-112], [12,25,0], 53)
      await shot('approach')
    }
    if (phone) await shot('phone')
    const start = await page.evaluate(() => { window.trace.length=0; return window.sample() })
    const fired = new Set()
    const jump = ['low','medium','steep'].includes(line)
    const throttle = 1
    if (!phone) await page.keyboard.down('w')
    const centre = (line === 'link' ? 30.05 : start.x) + 120
    let linked = false
    const once = async (id, ...args) => {
      if (fired.has(id)) return
      fired.add(id)
      await shot(id, ...args)
    }
    let inverted = false, cleared = false, airborne = false, landedAt
    for (let i=0; i<850; i++) {
      const a = await page.evaluate(({phone, line, centre, linked}) => {
        const s = window.mira, input = s.game.input.external
        const p = window.sample()
        if (phone) input.y = 1
        if (linked || line === 'bank' && (p.z < -200 || p.x > centre)) {
          const dx = p.x-centre, dz = p.z+208
          const velocity = s.player.body.linvel()
          const yaw = s.terrain.spaceBases.lunarSite.yaw
          const c = Math.cos(yaw), sn = Math.sin(yaw)
          const v = { x:c*velocity.x-sn*velocity.z, z:sn*velocity.x+c*velocity.z }
          const radius = Math.hypot(dx,dz), radial = (dx*v.x+dz*v.z)/radius
          const exiting = dx > 0 && dz > 0
          const turn = .173 + .035*(radius-120) + .08*radial
          let steer = exiting ? .035*(dx-120)+.08*v.x : turn
          if (linked) {
            // A driver can line up on the straight before turning in.
            steer = dz > 18 && dx < 0 ? (-116-dx)*.04-v.x*.035
              : exiting ? .02*(dx-120)+.035*v.x : .23+.027*(radius-124)+.045*radial
          }
          input.x = Math.min(1,Math.max(-1,steer))
        }
        s.capture.step(linked ? 60 : 80)
        return window.sample()
      }, { phone, line, centre, linked })
      if (a.y < (linked || line === 'bank' ? -21 : line === 'medium' ? -11 : line === 'low' ? -6 : -2) || a.sequence !== start.sequence) break
      if (jump) {
        if ((line === 'low' ? a.z < -38 : a.z > 50) && !a.wheels) airborne = true
        if (airborne && a.vy < 1 && !a.wheels) {
          const eye = line === 'steep' ? [a.x-13,a.y+10,a.z-11]
            : line === 'medium' ? [a.x+14,a.y+1,a.z-6] : [a.x-10,a.y+3,a.z+7]
          await once(line, eye, [a.x,a.y-1,a.z-1], 46)
          await once(line+'-wide', [a.x-23,a.y+18,a.z+28],[a.x,a.y-7,a.z], 47)
        }
        if (airborne && a.wheels && !landedAt) {
          landedAt = a.tick
          await once(line+'-touch')
        }
        if (landedAt && a.tick >= landedAt+50) {
          cleared = Math.abs(a.x-start.x)<13 && Math.abs(a.z) < 208 && a.up > .85 && a.y > (line === 'medium' ? -11 : line === 'low' ? -6 : -1)
          break
        }
      } else if (linked) {
        if (a.x>centre && a.wheels) await once('link-apex', [a.x-11,a.y+5,a.z+17], [a.x+2,a.y,a.z], 52)
        if ((a.x>centre+60 && a.z > -195) || a.z < -375 || a.y > 56) {
          cleared = fired.has('link-apex') && a.wheels>0 && Math.abs(a.x-centre-120)<42 && a.up>.94
          break
        }
      } else if (line === 'bank') {
        if (Math.abs(a.bank) > .73 && a.wheels) {
          await once('bank')
          await once('bank-wide', [a.x-18,a.y+8,a.z+26], [a.x+5,a.y,a.z-6], 49)
        }
        if (a.x>centre && a.wheels) await once('bank-apex')
        if ((a.x>centre+30 && a.z > -197) || a.z < -355) {
          cleared = fired.has('bank-apex') && a.wheels>0 && Math.abs(a.x-centre-120)<22 && a.up>.94
          break
        }
      } else {
        if (a.loop && a.up < -.93 && a.wheels >= 2 && a.y > 99 && Math.abs(a.z)<10) {
          inverted = true
          if (line !== 'link') await once(phone ? 'phone-crown' : 'chase')
          if (line === 'loop') {
            await once('crown',[a.x+10,a.y-4,a.z-5],[a.x,a.y,a.z+1],36)
            await once('crown-wide',[a.x+22,a.y-6,a.z-7],[a.x,a.y-6,a.z],41)
          }
        }
        if (a.z < -100 && !a.loop) break
        if (inverted && a.up>.98 && a.z < -55 && a.wheels >= 2 && !a.loop && Math.abs(a.x-30)<16) {
          if (line === 'link') { linked = true; continue }
          cleared = true
          if (!phone) await once('exit')
          break
        }
      }
    }
    if (!phone) await page.keyboard.up('w')
    const data = await page.evaluate(async () => {
      const s=window.mira
      s.game.input.external.x = s.game.input.external.y = 0
      await s.game.renderer.backend.device.queue.onSubmittedWorkDone()
      return {trace:window.trace,deviceErrors:window.deviceErrors}
    })
    const trace = data.trace
    gpu.push(...data.deviceErrors)
    const on = trace.findIndex(p => p.loop)
    const section = on < 0 ? trace : trace.slice(on)
    const top = section.reduce((a,p) => !a || p.y>a.y ? p : a, null)
    const fullPower = trace.filter(p => p.throttle === throttle).length
    const report = {line, cleared, inverted, throttle, fullPower, errors, gpu, frames, setup, samples:trace.length, entry:section[0], top,
      final:trace.at(-1), grounded:section.filter(p=>p.wheels>0).length, section:section.length,
      allFour:section.filter(p=>p.wheels===4).length, peak:Math.max(...trace.map(p=>p.y)),
      sequences:[...new Set(trace.map(p=>p.sequence))], firstSecond:trace.slice(0,50) }
    await writeFile(join(out,line+'.json'), JSON.stringify({...report, trace}))
    summary.push(report)
    console.log(JSON.stringify({ ...report,setup:undefined,frames:frames.map(f=>f.id), firstSecond:undefined }))
    if (!cleared || fullPower !== trace.length || !trace.length || errors.length || gpu.length || report.sequences.length !== 1) failures++
    await page.evaluate(() => window.mira.capture.end())
  } catch (e) {
    failures++
    console.log(line, String(e), errors.slice(0,4), gpu.slice(0,4))
  } finally { await page.close() }
}

try {
  for (const line of lines.length ? lines : ['loop','bank','low','medium','steep','phone','link']) await run(line)
  await writeFile(join(out,'report.json'),JSON.stringify(summary))
} finally { await browser.close() }
if (failures) process.exitCode=1
