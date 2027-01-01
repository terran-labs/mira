/** #1992 internal shape comparison. The same cameras are used with the
 * finished loam. Run as a single Nexus capture, no on-disk game assets. */
import { chromium } from 'playwright-core'
import { writeFile, mkdir } from 'node:fs/promises'
import { browserEnv } from './lib/safe-env.mjs'

const finish = 'matte' // Set to 'loam' after integrating the material branch.
const out = process.env.NEXUS_OUT
if (!process.env.NEXUS_URL || !out) throw Error('Needs a Nexus capture server and output directory')
await mkdir(out, { recursive: true })

// Each wide or seat shot is x,z,forwardX,forwardZ. Root shots are x,z,
// trunkX,trunkZ. No search that could change the angle with the finish.
const cameras = [
  { seed: 151831, mix: 'forest', wide: [-296,-104,1,0], seat: [554,-46,-.707,-.707] },
  { seed: 151831, mix: 'garden', wide: [44,169,-.966,-.259], seat: [586,-114,.707,-.707] },
  { seed: 151831, mix: 'swell', wide: [-311,19,.966,-.259], seat: [-294,-124,1,0] },
  { seed: 397952, mix: 'forest', wide: [-524,526,.5,-.866], seat: [-692,639,.5,-.866], foot: [71.902,163.467,75.302,169.356] },
  { seed: 397952, mix: 'garden', wide: [-666,634,.5,-.866], seat: [456,-455,-.966,.259], foot: [-588.318,463.381,-582.429,459.981] },
  { seed: 397952, mix: 'swell', wide: [-709,594,.5,-.866], seat: [-771,179,.966,-.259], foot: [427.539,-606.964,433.428,-603.564] },
]

function prepare({ seed, mix }) {
  const s = window.mira, t = s.terrain, g = s.game, d = t.data, V = g.camera.position.constructor
  if (d.seed !== seed || !d.fireSoil || d.settings.study1992 !== mix) throw Error('Wrong seed or missing soil field for ' + mix)
  const hit = d.fireSoil.reduce((n, v) => n + (v >= .5), 0)
  if (!hit) throw Error('Empty soil field')
  const canopy = t.fireFlora?.sites ?? []
  const ready = { seed, mix, hit, trees: canopy.length, backend: g.renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL', generation: d.timings }
  const canvas = g.renderer.domElement
  for (const el of document.body.querySelectorAll('*')) if (el !== canvas && !el.contains(canvas)) el.style.visibility = 'hidden'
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
    let pose = null
    if (view === 'above') {
      pose = { eye: [24,780,-232], aim: [24,0,-338], fov: 68 }
    } else if (view === 'foot') {
      const tree = canopy.find(a => Math.hypot(a.x-u,a.z-w) < .15)
      pose = { eye: [x,h(x,z)+1.55,z], aim: [u,h(u,w)+.64,w], fov: 43,
        trunk: tree ? [tree.kind,tree.x,tree.z] : null, range: Math.hypot(x-u,z-w) }
    } else if (!seat) {
      const y = h(x,z)+1.85
      const pitch = Math.max(-.16,Math.min(.14,(h(x+50*u,z+50*w)-y+1.25)/50))
      pose = { eye: [x,y,z], aim: [x+24*u,y+24*pitch,z+24*w], fov: 63 }
    }
    // Leave the car close enough for the scene's near plants to be present,
    // and behind a fixed camera. The cockpit uses the game's own seat.
    if (view !== 'dusk') {
      let dx = u, dz = w
      if (view === 'foot') { dx = (u-x)/6.8; dz = (w-z)/6.8 }
      const px = seat ? x : x - 10*dx, pz = seat ? z : z - 10*dz
      s.player.teleport(new V(px, h(px,pz)+.9, pz),Math.atan2(-dx,-dz))
    }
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

const report = []
const browser = await chromium.launch({ channel:'chrome', headless:true, env:browserEnv(),
  args:['--enable-unsafe-webgpu','--use-angle=metal','--ignore-gpu-blocklist'] })
try {
  for (const c of cameras) {
    const { seed, mix, wide, seat, foot } = c
    const page = await browser.newPage({ viewport:{width:1536,height:864},deviceScaleFactor:1 })
    const row = { seed,mix,finish,frames:[],errors:[] }
    report.push(row)
    page.on('pageerror', e => row.errors.push(e.message.slice(0,240)))
    page.on('console', m => {
      if (m.type() === 'error' && !/WebSocket|status of 405/.test(m.text()) && row.errors.length < 12) row.errors.push(m.text().slice(0,240))
    })
    try {
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      const q = new URLSearchParams({ autoplay:'1', planet:'volcanic', seed:String(seed), vehicle:'buggy', gfx:'4', daydream:'0', study1992:mix, finish1992:finish })
      await page.goto(process.env.NEXUS_URL+'?'+q,{timeout:180000})
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick>30,null,{timeout:240000})
      await page.evaluate(() => {
        const s = window.mira
        s.game.quality.setAuto(false)
        for (const [k,v] of [['bots.keepCount',true],['bots.count',0],['daydream.seconds',0],['sun.dayLength',0],['sun.spatialScale',0],['sun.timeOfDay',10.6],['weather.storminess',0]]) s.params.set(k,v)
      })
      await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.terrain.ready !== false && window.mira.terrain.fireFlora?.sites?.length > 0,null,{timeout:120000})
      row.world = await page.evaluate(prepare,c)
      console.log('World',seed,mix,row.world.backend,row.world.hit,row.world.trees)
      const shots = [['seat',seat,10.6],foot ? ['foot',foot,10.6] : ['above',wide,10.6],['wide',wide,10.6],['dusk',wide,18.45]]
      for (const [view,coords,hour] of shots) {
        const pose = await page.evaluate(({view,coords,hour}) => {
          window.mira.params.set('sun.timeOfDay',hour)
          return window.country.place(view,coords)
        }, {view,coords,hour})
        await ticks(page, view === 'dusk' ? 110 : 180)
        await page.waitForFunction(() => !window.mira.player.object.userData.materializing && !window.mira.shell.transitioning,null,{timeout:90000})
        await page.screenshot()
        await ticks(page,65)
        const read = await page.evaluate(async () => {
          const { game:g,player } = window.mira, p=player.body.translation()
          const trace = window.country.trace.filter(q=>q[0] >= g.time-1.05)
          const hour = (await import('/src/world/sky/localHour.ts')).localSolarHour.value
          return { local:hour,eye:g.camera.position.toArray(),fov:g.camera.fov,car:[p.x,p.y,p.z],trace }
        })
        const file = [seed,mix,view].join('-')+'.png'
        await page.screenshot({path:out+'/'+file})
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
