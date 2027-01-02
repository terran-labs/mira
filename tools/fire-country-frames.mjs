/** #1999. Matched game views of the two study seeds, with the real volcanic pack. */
import { chromium } from 'playwright-core'
import { writeFile, mkdir } from 'node:fs/promises'
import { browserEnv } from './lib/safe-env.mjs'

const out = process.env.NEXUS_OUT
if (!process.env.NEXUS_URL || !out) throw Error('Needs a Nexus capture server and output directory')
await mkdir(out, { recursive: true })

// The camera rows hold x, z, unit heading and optional vertical pitch (rise per metre).
// Seat follows the Buggy cockpit. The road views stand on the outer paved shoulder.
const cameras = [
  {
    seed: 982014,
    grove: [-163, 564, 0, 1],
    carpet: [-163, 549, 0, 1, -.10],
    seat: [-594.8988116, -496.6246243, -0.7071068, 0.7071068],
    beach: [964.9832739, -827.2084483, -0.9991622, -0.040925],
    ridge: [-72, 472, 0.0854739, -0.9963404],
    ford: [275.41134428, 439.47278839, 0.98320347, 0.18251286, -0.17],
    edge: [-570.51005507, 464.84057018, 0.83146961, -0.55557023, -0.15882282],
    bank: [296.22786011, 740.42903575, -0.99468762, 0.10293946, 0.08169812],
    volcano: [126.90257572, -614.03242861, 0.62490903, -0.78069757, -0.27],
  },
  {
    seed: 255104,
    seat: [346.2940802, 122.0188896, -0.7071068, -0.7071068],
    beach: [-615.2458345, -753.0477615, -0.5771172, -0.8166613],
    ridge: [-768, -472, 0.9908314, 0.135104],
    ford: [365.77212866, 840.73774649, 0.19157669, 0.98147765, -0.17],
    edge: [388.7969836, 854.6773115, 0, -1],
    bank: [581.34507263, -968.23329127, -0.82969989, 0.55820972, 0.08619594],
    volcano: [279.52449498, -449.71068967, 0.87116206, 0.49099559, -0.23],
  },
]

async function prepare({ seed, look }) {
  const s = window.mira, t = s.terrain, g = s.game, d = t.data, V = g.camera.position.constructor
  if (d.seed !== seed || !(d.fireSoil instanceof Uint8Array) || !d.fireCountry ||
      !d.settings.landlocked || d.settings.look !== 0 || d.settings.study1999 !== 'forest') throw Error('Wrong seed or missing Forest Islands soil')
  const { fireLook } = await import('/src/world/terrain/fireLook.ts')
  if (fireLook() !== look) throw Error('Wrong forest floor for ' + look)
  const hit = d.fireSoil.reduce((n, v) => n + (v >= 141), 0)
  if (!hit) throw Error('Empty soil field')
  const canopy = t.fireFlora?.sites ?? []
  const hash = (sum, n) => Math.imul(sum ^ Math.round(n * 1000), 16777619)
  const relief = d.heights.reduce(hash, 0)
  const grove = canopy.reduce((sum, p) => hash(hash(hash(sum, p.x), p.z), p.scale), 0)
  const trees = canopy.filter(p => p.kind === 'fern' || p.kind === 'araucaria').length
  const ready = { seed, look, hit, relief, grove, trees, backend: g.renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL', generation: d.timings }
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
    const seat = view === 'seat' || view === 'grove'
    s.params.set('camera.mode', seat ? 1 : 0)
    const [x,z,u,w,slope] = coords
    const h = (x,z) => t.heightAt(x,z)
    const y = h(x,z)+1.65
    const pitch = slope ?? { beach:-.09, ford:-.17, ridge:.04, edge:-.16 }[view]
    const pose = seat ? null : {
      eye:[x,y,z], aim:[x+24*u,y+24*pitch,z+24*w], fov:view==='edge'?48:63
    }
    const offset = view === 'carpet' ? 15 : seat ? 0 : -10
    const px = x+offset*u, pz = z+offset*w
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

// Limit a retake without moving any of the matched cameras.
const select = (key, values) => {
  const pick = process.env[key]
  if (!pick) return values
  const selected = values.filter(v => pick.split(',').includes(String(v)))
  if (!selected.length) throw Error('No match for ' + key)
  return selected
}
const floorStudy = process.env.FIRE_FLOOR === '1'
const views = select('FIRE_VIEWS', floorStudy ? ['grove','carpet'] : ['seat','beach','ridge','ford','edge','bank','volcano'])
const hours = select('FIRE_HOURS', floorStudy ? [12,17.6] : [12,8])
const looks = select('FIRE_LOOKS', floorStudy ? ['B'] : ['A','B','C'])
const seeds = select('FIRE_SEEDS', floorStudy ? [982014] : cameras.map(c => c.seed))
const profiles = floorStudy ? [['desktop',4],['mobile',2],['desktop',2]] : [['desktop',4]]
const sameWorld = new Map()

// Measure just the cost of drawing the distant forms on the same planted
// slope. Do not change the detail preset or replant between readings.
async function cost(page) {
  return page.evaluate(async () => {
    const { game, terrain } = window.mira
    const batches = terrain.cover.layers.filter(l => l.spec.fireFloor)
      .flatMap(l => l.batches.map(b => b.far).filter(Boolean))
    if (!batches.some(b => b.drawn)) throw Error('No distant clumps to measure')
    const rows = []
    const next = () => new Promise(resolve => requestAnimationFrame(resolve))
    try {
      for (const far of [true,false,false,true,true,false]) {
        for (const b of batches) b.setLayerVisible(far)
        const frames = [], triangles = []
        let draws = game.draws, warm = 15
        const start = performance.now()
        while (frames.length < 60) {
          await next()
          if (performance.now() - start > 45000) throw Error('No presented frames in cost probe')
          if (game.draws === draws) continue
          draws = game.draws
          if (warm-- > 0) continue
          if (batches.some(b => b.shown !== far)) throw Error('Lost the far plant setting')
          frames.push(game.performance.frameMs)
          triangles.push(game.performance.triangles)
        }
        const median = a => a.sort((a,b) => a-b)[Math.floor(a.length/2)]
        rows.push({ far, frames:frames.length, medianMs:median(frames), triangles:median(triangles) })
      }
    } finally {
      for (const b of batches) b.setLayerVisible(true)
    }
    return rows
  })
}
const report = []
const browser = await chromium.launch({ channel:'chrome', headless:true, env:browserEnv(),
  args:['--enable-unsafe-webgpu','--use-angle=metal','--ignore-gpu-blocklist'] })
try {
  for (const c of cameras) for (const look of looks) for (const [profile,level] of profiles) {
    const { seed } = c
    if (!seeds.includes(seed)) continue
    const page = await browser.newPage(profile === 'mobile' ? {
      viewport:{width:844,height:390}, deviceScaleFactor:2, isMobile:true, hasTouch:true,
      userAgent:'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
    } : { viewport:{width:1536,height:864},deviceScaleFactor:1 })
    const row = { seed,look,profile,level,frames:[],errors:[] }
    report.push(row)
    page.on('pageerror', e => row.errors.push(e.message.slice(0,240)))
    page.on('console', m => {
      if (m.type() === 'error' && !/WebSocket|status of 405/.test(m.text()) && row.errors.length < 12) row.errors.push(m.text().slice(0,240))
    })
    try {
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.addInitScript(p => localStorage.setItem('mira.graphics.profile', p === 'mobile' ? '1' : '2'), profile)
      const q = new URLSearchParams({ autoplay:'1', planet:'volcanic', seed:String(seed), vehicle:'buggy', gfx:String(level), daydream:'0', study1999:'forest', fireLook:look, pbrRocks:"1" })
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
      row.world = await page.evaluate(prepare,{seed,look})
      const actual = await page.evaluate(async () => {
        const { resolvedQualityProfile, qualityLevel } = await import('/src/core/quality.ts')
        return [resolvedQualityProfile(), qualityLevel.value]
      })
      if (actual[0] !== profile || actual[1] !== level) throw Error('Unexpected graphics settings '+actual)
      console.log('World',seed,look,row.world.backend,row.world.hit,row.world.trees)
      const { hit, relief, grove, trees } = row.world
      const signature = [hit, relief, grove, trees].join('/')
      if (sameWorld.has(seed) && signature !== sameWorld.get(seed)) throw Error('The trees or terrain changed across looks')
      sameWorld.set(seed, signature)
      for (const view of views) for (const hour of hours) {
        const pose = await page.evaluate(({view,coords,hour}) => {
          window.mira.params.set('sun.timeOfDay',hour)
          return window.country.place(view,coords)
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
          const { game:g,player,terrain } = window.mira, p=player.body.translation()
          const trace = window.country.trace.filter(q=>q[0] >= g.time-1.05)
          const hour = (await import('/src/world/sky/localHour.ts')).localSolarHour.value
          const overlay = Array.from(document.body.querySelectorAll('*')).some(el=>el!==g.renderer.domElement &&
            getComputedStyle(el).visibility==='visible' && el.getClientRects().length)
          const blend = window.__miraTerrainPbrState().blend
          const plants = terrain.cover.layers.filter(l => l.undergrowth).map(l => ({
            planted: l.planted, drawn: l.drawn, settled: l.settled,
            counts:l.drawnByShape,
            triangles:l.allBatches.reduce((n,b) => n+b.drawn*(b.shape.index?.count ?? b.shape.attributes.position.count)/3,0),
            distant:l.batches.reduce((n,b) => n+(b.far?.drawn ?? 0),0),
          }))
          return { plants,local:hour,eye:g.camera.position.toArray(),fov:g.camera.fov,car:[p.x,p.y,p.z],trace,overlay,blend }
        })
        const file = [seed,look,view,hour,...(floorStudy ? [profile,level] : [])].join('-')+'.png'
        await page.screenshot({path:out+'/'+file})
        if (read.plants.length !== 2 || read.overlay || !Number.isFinite(read.local) || Math.abs(hour-read.local)>.08 ||
            read.blend!==1 || !read.trace.length || (pose && Math.hypot(...read.eye.map((v,i)=>v-pose.eye[i]))>.1)) {
          row.errors.push('Frame failed checks '+file)
          process.exitCode=1
        }
        row.frames.push({file,view,hour,pose,...read})
        if (floorStudy && level===2 && view==='carpet' && hour===12) row.cost = await cost(page)
        console.log('Frame',file,read.local,'speed',Math.max(...read.trace.map(p=>p[1])).toFixed(2))
      }
      if (row.errors.length) process.exitCode = 1
    } catch (e) {
      row.failure = e.message.slice(0,360)
      console.error('Capture failed',seed,look,row.failure)
      process.exitCode=1
    } finally {
      await writeFile(out+'/study.json',JSON.stringify(report,null,2))
      await page.close()
    }
  }
} finally {
  await browser.close()
}
const total = report.reduce((n,r)=>n+r.frames.length,0)
console.log('Frames recorded',total)
if (total !== seeds.length * looks.length * views.length * hours.length * profiles.length) process.exitCode = 1
