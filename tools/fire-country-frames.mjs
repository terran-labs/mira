/** #1999. Matched game views of the two study seeds, with the real volcanic pack. */
import { chromium } from 'playwright-core'
import { writeFile, mkdir } from 'node:fs/promises'
import { browserEnv } from './lib/safe-env.mjs'

const out = process.env.NEXUS_OUT
if (!process.env.NEXUS_URL || !out) throw Error('Needs a Nexus capture server and output directory')
await mkdir(out, { recursive: true })

// Each row is x, z and the horizontal unit vector. The buggy uses its own cockpit.
const cameras = [
  {
    "seed": 982014,
    "seat": [-594.8988116, -496.6246243, -0.7071068, 0.7071068],
    "beach": [964.9832739, -827.2084483, -0.9991622, -0.040925],
    "ridge": [-72, 472, 0.0854739, -0.9963404],
    "ford": [274.8741143, 439.6273328, 0.9832035, 0.1825129],
    "edge": [311.661311, 648.771855, 0.64278761, 0.76604444],
    "backup": [299.431658, 434.44577, 0.34202014, 0.93969262]
  },
  {
    "seed": 255104,
    "seat": [346.2940802, 122.0188896, -0.7071068, -0.7071068],
    "beach": [-615.2458345, -753.0477615, -0.5771172, -0.8166613],
    "ridge": [-768, -472, 0.9908314, 0.135104],
    "ford": [365.6763403, 840.2470077, 0.1915767, 0.9814776],
    "edge": [388.7969836, 854.6773115, 0, -1]
  }
]

function prepare({ seed, mix }) {
  const s = window.mira, t = s.terrain, g = s.game, d = t.data, V = g.camera.position.constructor
  if (d.seed !== seed || !(d.fireSoil instanceof Uint8Array) || !d.fireCountry ||
      !d.settings.landlocked || d.settings.look !== 0 || d.settings.study1999 !== mix) throw Error('Wrong seed or missing soil field for ' + mix)
  const hit = d.fireSoil.reduce((n, v) => n + (v >= 141), 0)
  if (!hit) throw Error('Empty soil field')
  const canopy = t.fireFlora?.sites ?? []
  const ready = { seed, mix, hit, trees: canopy.length, backend: g.renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL', generation: d.timings }
  const canvas = g.renderer.domElement
  const style = document.createElement('style')
  style.textContent = 'body * {visibility:hidden !important} canvas[data-study] {visibility:visible !important}'
  canvas.dataset.study = 'yes'
  document.head.append(style)
  const pack = window.__miraTerrainPbrState()
  const { width, height, layers, wireBytes, packId } = pack.stats
  if (packId !== 'volcanic' || !pack.active || !pack.stats.ready || pack.blend !== 1 ||
      width !== height || layers !== 8 || wireBytes !== ({1024:946506,512:329204})[width])
    throw Error('Wrong terrain pack '+JSON.stringify(pack.stats))
  ready.pack = pack.stats
  Object.assign(g.input.external, { brakes: true, x: 0, y: 0 })
  const state = window.country = { pose: null, trace: [] }
  const at = g.systems.indexOf(s.camera)
  if (at < 0) throw Error('Camera system missing')
  g.add({
    update() {
      const p = state.pose
      if (p) {
        g.camera.position.set(...p.eye)
        g.camera.fov = p.fov
        g.camera.up.set(0,1,0)
        g.camera.lookAt(...p.aim)
        g.camera.updateProjectionMatrix()
        g.camera.updateMatrixWorld(true)
      }
      const v = s.player.body.linvel()
      state.trace.push([g.time, Math.hypot(v.x,v.y,v.z), v.y, g.input.external.y ?? 0])
      if (state.trace.length > 300) state.trace.shift()
    },
  }, g.systems[at + 1])
  state.place = (view, coords) => {
    state.trace.length = 0
    const seat = view === 'seat'
    s.params.set('camera.mode', seat ? 1 : 0)
    const [x,z,u,w] = coords
    const h = (x,z) => t.heightAt(x,z)
    const y = h(x,z)+1.65
    const pitch = { beach:-.09, ford:-.17, ridge:.04, edge:-.16 }[view]
    const pose = seat ? null : {
      eye:[x,y,z], aim:[x+24*u,y+24*pitch,z+24*w], fov:view==='edge'?48:63
    }
    const px = seat ? x : x-10*u, pz = seat ? z : z-10*w
    s.player.teleport(new V(px, h(px,pz)+.9, pz),Math.atan2(-u,-w))
    state.pose = pose
    Object.assign(g.input.external, { brakes: true, x: 0, y: 0 })
    return pose
  }
  return ready
}

async function ticks(page, n) {
  const tick = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(t => window.mira.game.tick >= t, tick + n, { timeout: 120000 })
}

const edgeOnly = process.argv.includes('--edge-only')
const report = []
const browser = await chromium.launch({ channel:'chrome', headless:true, env:browserEnv(),
  args:['--enable-unsafe-webgpu','--use-angle=metal','--ignore-gpu-blocklist'] })
try {
  for (const c of cameras) for (const mix of ['forest','garden','swell']) {
    const { seed } = c
    if (edgeOnly && !c.backup) continue
    const page = await browser.newPage({ viewport:{width:1536,height:864},deviceScaleFactor:1 })
    const row = { seed,mix,frames:[],errors:[] }
    report.push(row)
    page.on('pageerror', e => row.errors.push(e.message.slice(0,240)))
    page.on('console', m => {
      if (m.type() === 'error' && !/WebSocket|status of 405/.test(m.text()) && row.errors.length < 12) row.errors.push(m.text().slice(0,240))
    })
    try {
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      const q = new URLSearchParams({ autoplay:'1', planet:'volcanic', seed:String(seed), vehicle:'buggy', gfx:'4', daydream:'0', study1999:mix, pbrRocks:"1" })
      await page.goto(process.env.NEXUS_URL+'?'+q,{timeout:180000})
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick>30,null,{timeout:240000})
      await page.evaluate(() => {
        const s = window.mira
        s.game.quality.setAuto(false)
        for (const [k,v] of [['bots.keepCount',true],['bots.count',0],['daydream.seconds',0],['sun.dayLength',0],['sun.spatialScale',0],['sun.timeOfDay',12],['weather.storminess',0]]) s.params.set(k,v)
      })
      await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.terrain.ready !== false && window.mira.terrain.fireFlora?.sites?.length > 0,null,{timeout:120000})
      await page.waitForFunction(() => {
        const p = window.__miraTerrainPbrState?.()
        return p?.stats.failed || (p?.stats.ready && p.blend === 1)
      },null,{timeout:120000})
      row.world = await page.evaluate(prepare,{seed,mix})
      console.log('World',seed,mix,row.world.backend,row.world.hit,row.world.trees)
      const views = edgeOnly ? ['edge','backup'] : ['seat','beach','ridge','ford','edge']
      for (const view of views) for (const hour of [12,8]) {
        const pose = await page.evaluate(({view,coords,hour}) => {
          window.mira.params.set('sun.timeOfDay',hour)
          return window.country.place(view === "backup" ? "edge" : view,coords)
        }, {view,coords:c[view],hour})
        await ticks(page,150)
        await page.waitForFunction(() => !window.mira.player.object.userData.materializing && !window.mira.shell.transitioning,null,{timeout:90000})
        const local = await page.evaluate(async () => (await import('/src/world/sky/localHour.ts')).localSolarHour.value)
        if (Math.abs(local-hour)>.03) {
          await page.evaluate(h => window.mira.params.set('sun.timeOfDay',h),(hour*2-local+24)%24)
          await ticks(page,120)
        }
        await page.screenshot()
        await ticks(page,65)
        const read = await page.evaluate(async () => {
          const { game:g,player } = window.mira, p=player.body.translation()
          const trace = window.country.trace.filter(q=>q[0] >= g.time-1.05)
          const hour = (await import('/src/world/sky/localHour.ts')).localSolarHour.value
          const overlay = Array.from(document.body.querySelectorAll('*')).some(el=>el!==g.renderer.domElement &&
            getComputedStyle(el).visibility==='visible' && el.getClientRects().length)
          const blend = window.__miraTerrainPbrState().blend
          return { local:hour,eye:g.camera.position.toArray(),fov:g.camera.fov,car:[p.x,p.y,p.z],trace,overlay,blend }
        })
        const file = [seed,mix,view,hour].join('-')+'.png'
        await page.screenshot({path:out+'/'+file})
        if (read.overlay || !Number.isFinite(read.local) || Math.abs(hour-read.local)>.08 ||
            read.blend!==1 || !read.trace.length || (pose && Math.hypot(...read.eye.map((v,i)=>v-pose.eye[i]))>.1)) {
          row.errors.push('Frame failed checks '+file)
          process.exitCode=1
        }
        row.frames.push({file,view,hour,pose,...read})
        console.log('Frame',file,read.local,'speed',Math.max(...read.trace.map(p=>p[1])).toFixed(2))
      }
    } catch (e) {
      row.failure = e.message.slice(0,360)
      console.error('Capture failed',seed,mix,row.failure)
      process.exitCode=1
    } finally {
      await writeFile(out+'/study.json',JSON.stringify(report,null,2))
      await page.close()
    }
  }
} finally {
  await browser.close()
}
console.log('Frames recorded',report.reduce((n,r)=>n+r.frames.length,0))
