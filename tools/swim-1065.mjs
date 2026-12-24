// Film the real pod on Archipelago, stepping the room clock by one frame at a
// time. Run with tools/heavy.sh node tools/swim-1065.mjs <output folder>.
// Use --stills for the lagoon sheets, --portraits for the whales and grazers.
// --all-stills collects both sets on one browser job. Add --both to
// check the turtle coat in WebGL 2 as well as WebGPU.
// On a quiet machine, --coat-cost alone times a non-turtle with the
// shared coat and the original plain one on the same WebGPU device.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus, loadavg } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { CHROME_ARGS, openWorld, stageFor } from './creature-stage.mjs'

const out = resolve(process.argv[2]), fps = 30
const sizes = { desktop: [1280,720], phone: [390,844] }
const cost = process.argv.includes('--coat-cost')
function checkLoad(label) {
  const load = loadavg()[0], cores = cpus().length
  console.log(label,'load',load,'on',cores,'cores')
  if (load>=cores) throw Error('Unmeasured because the machine was busy')
  return load
}
if (cost) checkLoad('Before launch')
const both = process.argv.includes('--both') && !cost
if (both) sizes.webgl = sizes.desktop
process.env.MIRA_NO_ROOM_SERVER = '1'
const { createServer } = await import('vite')
const server = await createServer({ root: process.cwd(), server: { port: 0, host: '127.0.0.1', watch: null }, logLevel: 'warn' })
await server.listen()
const base = `http://beta.localhost:${server.httpServer.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: CHROME_ARGS })
setTimeout(() => { console.error('Capture timed out'); process.exit(3) }, 17*60*1000).unref()

// A later page can load a second instance of a module if Vite gives it a
// timestamp. Ask the copy that mounted the family, including its clock.
async function openStage(options,dir) {
  const urls = new Map()
  const page = await openWorld({
    async newPage(config) {
      const p = await browser.newPage(config)
      p.on('request', req => {
        const url = new URL(req.url())
        if (url.pathname.startsWith('/src/world/')) urls.set(url.pathname,url.href)
      })
      return p
    },
  },options)
  await stageFor(page,dir)
  await page.evaluate(async urls=>{
    const S = window.__stage
    S.module = path=>import(urls[path] ?? path)
    S.day = await S.module('/src/world/sky/dayCycle.ts')
    S.mounted = async (path,name)=>{
      const active = (await S.module(path))[name]
      for (let i=0;i<90;i++) {
        const family = active()
        if (family) return family
        await S.frame()
      }
      throw Error(name+' has no family at '+(urls[path] ?? path))
    }
  },Object.fromEntries(urls))
  return page
}

// Use the actual desert pair and Glacial pod. The beluga has no habitat.
// For that study alone, substitute the lab model in the frozen lighting.
async function portraits(name,width,height,planet) {
  const dir = join(out,name), ice = planet === 'ice', phone = name === 'phone'
  await mkdir(dir,{ recursive:true })
  const page = await openStage({ base,planet,seed:373048,gfx:3,width,height },dir)
  try {
    const focus = await page.evaluate(async ice => {
      const S = window.__stage, m = window.mira
      const frame = async () => { await S.frame(); await S.frame() }
      const id = ice ? 'Narwhal 0' : 'Sand grazer'
      const subject = S.find(id)
      if (!subject) throw Error('Missing '+id)
      let at
      const start = 1_798_145_250
      if (ice) {
        const family = await S.mounted('/src/world/creatures/iceFauna/index.ts','activeIceFauna')
        async function crossing() {
          for (let i=0;i<30;i++) {
            const t = start+i*27
            S.day.setDayClock(()=>t)
            await frame()
            const a = family.animals().find(a=>a.name===id)
            if (a?.act==='travel' && S.water(a.x,a.z) > a.y+1) return { t,x:a.x,y:a.y,z:a.z }
          }
        }
        at = await crossing()
      } else {
        const family = await S.mounted('/src/world/creatures/seaFauna/family.ts','activeSeaFamily')
        const { newSwimPose,podPose } = await import('/src/world/creatures/swim/pose.ts')
        const { grazers,sea } = family.plan()
        for (let i=0;i<grazers.path.period;i++) {
          const t = start+i, p = podPose(grazers,sea,0,t,newSwimPose())
          if (p.rest || p.breath || p.y>sea.sea-1 || p.y-S.ground(p.x,p.z)<1) continue
          at = { t,x:p.x,y:p.y,z:p.z }
          break
        }
      }
      if (!at) throw Error('No open water around '+id)
      const { x,y,z,t } = at
      S.view = { eye:[x,y,z+3],look:[x,y,z],side:'water',fov:44 }
      S.place()
      S.day.setDayClock(()=>t+5000)
      await frame()
      S.day.setDayClock(()=>t)
      await frame()
      if (!subject.visible) throw Error('Outside the draw range of '+id)
      // The families still choose a level when paused but leave every joint alone.
      Object.defineProperty(m.game,'isPaused',{value:true,configurable:true})
      S.source = subject
      return { id,at }
    },ice)
    console.log(name,planet,focus)
    for (const kind of ice ? ['narwhal','beluga'] : ['grazer']) {
      if (kind==='beluga') await page.evaluate(async phone=>{
        const S = window.__stage, source = S.source
        const { FaunaBatch } = await import('/src/world/creatures/worldFauna/batch.ts')
        const { randomStream } = await import('/src/world/creatures/worldFauna/sculpt.ts')
        const { buildBeluga } = await import('/src/world/creatures/iceFauna/models/beluga.ts')
        const { iceSkin } = await import('/src/world/creatures/iceFauna/skin.ts')
        const { newWhalePose } = await import('/src/world/creatures/iceFauna/pose.ts')
        const batch = new FaunaBatch(), palette = iceSkin(phone)
        const { root,model } = buildBeluga({mobile:phone,palette,batch,random:randomStream(1)})
        const top = new source.parent.constructor()
        source.parent.visible = false
        top.add(root)
        window.mira.game.scene.add(top)
        source.getWorldPosition(root.position)
        source.getWorldQuaternion(root.quaternion)
        root.name = 'Beluga pose study'
        model.pose({...newWhalePose(),headYaw:.21,strokePhase:1.7,stroke:.65,flipperL:.8,flipperR:.82,melon:.36},0)
        batch.build(top,palette.fur,palette.polished,!phone)
        S.study = { batch,root }
      },phone)
      const stats = []
      for (let i=0;i<6;i++) {
        stats.push(await page.evaluate(async ([kind,i,phone])=>{
          const S = window.__stage, o = S.study?.root ?? S.source
          const level = i<3 ? i : 0
          Object.defineProperty(o.userData,'level',{ get:()=>level,set(){},configurable:true })
          const extent = kind==='narwhal' ? 7.8 : kind==='beluga' ? 5.5 : 3.5
          const d = extent*(phone ? 1.54 : .76)
          const offset = i===3 ? [.57*d,.075*d,.56*d] : i===4 ? [.06*d,.75*d,.08*d] :
            i===5 ? [.72*d,.02*d,.04*d] : [.01*d,.014*d,d]
          S.view = { subject:o.name,offset,aim:0,fov:phone?72:41,side:'water' }
          S.place()
          if (S.study) S.study.batch.sync()
          if (!i) await S.setHour(12)
          for (let j=0;j<5;j++) await S.frame()
          const draw = S.find(o.name+', '+['near','middle','far'][level]+' coat')
          if (!draw?.visible || !o.visible) throw Error('Missing '+o.name+' level '+level)
          return { level, triangles:draw.geometry.index.count/3 }
        },[kind,i,phone]))
        await page.screenshot({ path:join(dir,kind+i+'.jpg'),type:'jpeg',quality:95,timeout:10000 })
      }
      console.log(name,kind,JSON.stringify(stats.slice(0,3)))
      execFileSync('ffmpeg',['-v','error','-y','-i',join(dir,kind+'%d.jpg'),'-vf',
        'scale='+(phone?260:500)+':-1,tile=3x2','-frames:v','1',join(out,name+'-'+kind+'.jpg')],{timeout:30000})
    }
    if (page.faults.length) throw Error(page.faults.join('\\n'))
  } finally {
    await page.close()
  }
}

// Compare only the cost paid by another animal. Freeze the dolphin from
// the side view, keep its skinning and lights and draw its coat alone.
// Both materials are ready before timing. Nothing in the game needs a flag.
async function coatCost(page,shot,name) {
  const loads = []
  await page.exposeFunction('coatLoad',label=>{ loads.push(checkLoad(name+' '+label)) })
  const result = await page.evaluate(async ([shot,phone])=>{
    const S = window.__stage, game = window.mira.game, r = game.renderer
    if (!r.backend.device?.features.has('timestamp-query')) throw Error('No WebGPU clock')
    const { seaSkin } = await S.module('/src/world/creatures/seaFauna/skin.ts')
    await S.swim(shot,0,true,1/30)
    const { id } = await S.still(shot,0)
    const mesh = S.find(id+', near coat'), shared = mesh.material
    if (!shared.colorNode || !shared.normalNode) throw Error('Turtle detail absent from the lagoon')
    const center = S.find(id).getWorldPosition(game.camera.position.clone()).project(game.camera)
    if (!(Math.abs(center.x)<1 && Math.abs(center.y)<1 && Math.abs(center.z)<=1))
      throw Error('Dolphin outside the camera')
    const plain = seaSkin(phone).fur
    game.frame = () => {}
    await r.backend.device.queue.onSubmittedWorkDone()
    const scene = new game.scene.constructor()
    scene.environment = game.scene.environment
    game.scene.traverseVisible(light=>{
      if (!light.isDirectionalLight && !light.isHemisphereLight && !light.isAmbientLight) return
      const copy = light.clone(false)
      light.getWorldPosition(copy.position)
      copy.castShadow = false
      scene.add(copy)
    })
    if (!scene.children.length) throw Error('Missing daylight')
    scene.add(mesh)
    r.shadowMap.enabled = false
    r.setRenderTarget(null)
    r.backend.trackTimestamp = true
    let draws, triangles
    async function time(material) {
      mesh.material = material
      const times = []
      for (let i=0;i<20;i++) {
        r.info.reset()
        r.render(scene,game.camera)
        const ms = await r.resolveTimestampsAsync('render')
        if (i<5) continue
        if (!Number.isFinite(ms) || ms<0) throw Error('Invalid GPU time')
        times.push(ms)
        const stats = r.info.render
        draws ??= stats.drawCalls
        triangles ??= stats.triangles
        if (!draws || triangles<mesh.geometry.index.count/3 || stats.drawCalls!==draws || stats.triangles!==triangles)
          throw Error('Missing coat or unequal workloads')
      }
      const mean = times.reduce((sum,x)=>sum+x,0)/times.length
      if (!(mean>0)) throw Error('No GPU time for this pass')
      return mean
    }
    await time(plain)
    await time(shared)
    // The same plain coat twice measures drift on a shared GPU. Each
    // of the three samples takes every place in the order twice.
    const order = ['ACB','BCA','CBA','ABC','BAC','CAB']
    const rounds = []
    for (const sequence of order) {
      await window.coatLoad('before '+sequence)
      const sample = {}
      for (const arm of sequence) sample[arm] = await time(arm==='B' ? shared : plain)
      await window.coatLoad('after '+sequence)
      const { A,C,B } = sample
      rounds.push({ sequence,control:100*(C/A-1),change:100*(2*B/(A+C)-1) })
    }
    return { id,t:shot.t,rounds,draws,triangles,width:r.domElement.width,height:r.domElement.height }
  },[shot,name==='phone'])
  if (page.faults.length) throw Error(page.faults.join('\n'))
  const { rounds,...scene } = result
  const changes = rounds.map(r=>r.change).sort((a,b)=>a-b)
  const mid = changes.length/2, median = (changes[mid-1]+changes[mid])/2
  const noise = Math.max(...rounds.map(r=>Math.abs(r.control)))
  const steady = changes.filter(x=>Math.sign(x)===Math.sign(median)).length>=rounds.length-1
  const comparison = Math.abs(median)<=noise || !steady
    ? { status:'Unmeasured because the change did not consistently exceed the control' }
    : { status:'Paired comparison',changePercent:median,maxControlPercent:noise,rounds }
  const summary = { ...scene,machine:cpus()[0].model,cores:cpus().length,loads,chrome:browser.version(),
    profile:name==='phone'?'mobile emulation':'desktop',...comparison }
  await writeFile(join(out,name+'-coat.json'),JSON.stringify(summary))
  console.log('Dolphin coat',JSON.stringify(summary))
}

try {
  for (const [name,[width,height]] of Object.entries(sizes)) {
    const all = process.argv.includes('--all-stills')
    if (!cost && name !== 'webgl' && (process.argv.includes('--portraits') || all)) {
      await portraits(name,width,height,'ice')
      await portraits(name,width,height,'desert')
      if (!all) continue
    }
    const dir = join(out,name)
    await mkdir(dir,{ recursive: true })
    const gl = name === 'webgl'
    const page = await openStage({ base,planet:'archipelago',seed:373048,gfx:3,width,height,query:gl?'&webgl=1':'' },dir)
    const backend = await page.evaluate(()=>{
      const b = window.mira.game.renderer.backend
      return b.device ? 'WebGPU' : b.gl instanceof WebGL2RenderingContext ? 'WebGL2' : 'unknown'
    })
    console.log(name,backend)
    if (both && backend !== (gl?'WebGL2':'WebGPU')) throw Error('Unexpected backend '+backend+' on '+name)
    await page.waitForFunction(()=>window.__stage.find('Spinner dolphin 0')?.name,null,{timeout:20000})
    const shots = await page.evaluate(async phone => {
      const S = window.__stage
      const family = await S.mounted('/src/world/creatures/seaFauna/index.ts','activeTropicSea')
      const { newSwimPose, podPose } = await import('/src/world/creatures/swim/pose.ts')
      const { dolphins: pod, sea, turtles } = family.plan()
      const at = (m,t,turtle = false) => podPose(turtle ? turtles[m] : pod,sea,turtle ? 0 : m,t,newSwimPose())
      const period = pod.path.period, start = Math.ceil(259200/period + 1)*period
      const events = pod.events.filter(e => e.kind === 'leap').map(e => {
        const t = start + e.start + e.duration/2
        return { m:e.member, t, pose:at(e.member,t) }
      }).sort((a,b) => b.pose.y - a.pose.y)
      const cruise = [], turns = []
      for (let t = start; t < start + period; t += .2) {
        const pose = at(0,t)
        if (pose.speed < 1 || pose.y > sea.sea - 1 || pose.mood !== 'travelling') continue
        const a = at(0,t-1), b = at(0,t+1)
        if (Math.max(a.y,b.y) > sea.sea-.7 || Math.min(a.speed,b.speed)<1) continue
        const turn = Math.abs(Math.atan2(a.hx*b.hz-a.hz*b.hx,a.hx*b.hx+a.hz*b.hz))
        const row = { m:0,t,pose,turn }
        if (turn < .08) cruise.push(row)
        else if (turn < 1.4) turns.push(row)
      }
      const swim = cruise[Math.floor(cruise.length/2)]
      const turn = turns.sort((a,b)=>b.turn-a.turn)[0]
      if (!swim || !turn || !(events[0]?.pose.air > 0)) throw Error('No complete swim, turn and leap')
      const glides = []
      for (let m=0; m<turtles.length; m++) {
        for (let t=start; t<start+turtles[m].path.period; t+=1) {
          const pose = at(m,t,true)
          if (pose.speed < .45 || pose.rest || pose.breath || pose.y > sea.sea-2) continue
          if ([-2,2].some(dt => at(m,t+dt,true).speed < .4)) continue
          if (pose.y - S.ground(pose.x,pose.z) > 2) glides.push({m,t,pose})
        }
      }
      const glide = glides[Math.floor(glides.length/2)]
      if (!glide) throw Error('No turtle at swimming depth')
      // Force the display clock to the first instant, then feed exactly one
      // positive step per requested frame. Redraws have no elapsed time.
      const update = family.update
      let seconds
      family.update = s => { seconds = s; update(s) }
      for (let i=0; i<30 && !Number.isFinite(seconds); i++) await S.frame()
      if (!Number.isFinite(seconds)) throw Error('Lagoon is not updating')
      family.update = () => update(seconds)
      S.swim = async ({ m,t,pose,kind },delta,first,step) => {
        const turtle = kind === 'turtle'
        const now = t+delta, p = at(m,now,turtle)
        const leap = kind === 'leap', side = kind === 'turn'
        const look = [p.x-.06*p.hx,leap ? Math.max(sea.sea+.28,p.y*.65+sea.sea*.35) : p.y,p.z-.06*p.hz]
        const right = leap ? (phone ? 6 : 5) : side ? (phone ? 4.4 : 2.7) : (phone ? 3.5 : 2.15)
        const up = leap ? sea.sea+1.15 : p.y+(side ? .34 : -.04)
        let eye = [p.x-pose.hz*right+.18*pose.hx,up,p.z+pose.hx*right+.18*pose.hz]
        if (turtle) {
          const forward = phone ? 2.6 : 1.65, across = phone ? 2.8 : 1.66
          eye = [p.x + pose.hx*forward - pose.hz*across, p.y+.94, p.z+pose.hz*forward+pose.hx*across]
        }
        S.view = { eye,look,fov:phone?72:41,side:leap?'air':'water' }
        S.place()
        if (first) {
          S.day.setDayClock(()=>now+5000)
          update(seconds+=1)
        }
        S.day.setDayClock(()=>now)
        update(seconds+=step)
        if (first) await S.setHour(12)
        await S.frame(); await S.frame()
        const o = S.find((turtle ? 'Green sea turtle ' : 'Spinner dolphin ')+m)
        if (!o.visible || Math.abs(o.position.y-p.y)>.06) throw Error('Lost dolphin at '+now+' '+o.position.y+' vs '+p.y)
        return { t:now, speed:p.speed, y:p.y, air:p.air, roll:p.roll, spin:p.spin, level:o.userData.level }
      }
      S.still = async (shot,index) => {
        const turtle = shot.kind === 'turtle'
        const id = (turtle ? 'Green sea turtle ' : 'Spinner dolphin ')+shot.m
        const level = Math.min(index,2), o = S.find(id)
        Object.defineProperty(o.userData,'level',{get:()=>index<3?level:0,set(){},configurable:true})
        const distance = phone ? (turtle ? 2.8 : 3.9) : (turtle ? 1.69 : 2.12)
        const side = [.12,turtle ? .65 : 0,distance]
        const offset = [side,side,side,[distance, .15, .03],[-distance,.18,.06],[.05,turtle?1.7:2.65,.08],
          [distance*.44,.15,distance*.84],side,side,[1,1,phone?11:8]][index]
        const hour = index===7?18:index===8?0:12
        S.view = { subject:id,offset,aim:0,fov:phone?72:41,side:'water' }
        S.place()
        update(seconds+=.001)
        if (!index || index>=7) await S.setHour(hour)
        for (let i=0;i<4;i++) await S.frame()
        const draw = S.find(id+', '+['near','middle','far'][o.userData.level]+' coat')
        if (!draw?.visible) throw Error('Missing '+id+' at '+index)
        const draws = draw.parent.children.filter(m=>m.visible && m.name.startsWith(id+', '))
        return { id,hour,level:o.userData.level,draws:draws.length,
          vertices:draws.reduce((n,m)=>n+m.geometry.attributes.position.count,0),
          triangles:draws.reduce((n,m)=>n+m.geometry.index.count/3,0) }
      }
      return [{...swim,kind:'swim',frames:60},{...turn,kind:'turn',frames:72},{...events[0],kind:'leap',frames:72},{...glide,kind:'turtle',frames:120}]
    },name==='phone')
    if (cost) {
      await coatCost(page,shots[0],name)
      await page.close()
      continue
    }
    console.log(name,JSON.stringify(shots))
    let n=0
    const encode = (pattern,args) => execFileSync('ffmpeg',['-v','error','-y','-framerate',String(fps),'-i',join(dir,pattern),...args],{timeout:60000})
    for (const shot of shots) {
      if (all || both || process.argv.includes('--stills')) continue
      const trace=[]
      for (let i=-fps; i<shot.frames; i++) {
        const state=await page.evaluate(([shot,i,fps])=>window.__stage.swim(shot,(i-(shot.kind==='leap'?23:shot.frames/2))/fps,i===-fps,1/fps),[shot,i,fps])
        if (i<0) continue
        trace.push(state)
        await page.screenshot({ path:join(dir,String(n++).padStart(4,'0')+'.jpg'),type:'jpeg',quality:93,timeout:10000 })
      }
      await writeFile(join(dir,shot.kind+'.json'),JSON.stringify(trace))
      console.log(name,shot.kind,'first',trace[0],'peak air',Math.max(...trace.map(s=>s.air)))
    }
    if (n) {
      encode('%04d.jpg',['-c:v','libx264','-crf','16','-pix_fmt','yuv420p','-movflags','+faststart',join(out,name+'.mp4')])
      encode('%04d.jpg',['-vf',`select='not(mod(n,12))',scale=${name==='phone'?125:320}:-1,tile=${name==='phone'?'9x3':'3x9'}`,'-frames:v','1',join(out,name+'.jpg')])
    }
    for (const shot of gl ? [shots[3]] : [shots[0],shots[3]]) {
      const stats=[]
      await page.evaluate(shot=>window.__stage.swim(shot,0,true,1/30),shot)
      for (let i=0;i<(gl?6:10);i++) {
        stats.push(await page.evaluate(([shot,i])=>window.__stage.still(shot,i),[shot,i]))
        await page.screenshot({ path:join(dir,shot.kind+i+'.jpg'),type:'jpeg',quality:95 })
      }
      console.log(name,shot.kind,JSON.stringify(stats.slice(0,3)))
      encode(shot.kind+'%d.jpg',['-vf',`scale=${name==='phone'?210:534}:-1,tile=${gl?'2x3':name==='phone'?'5x2':'2x5'}`,'-frames:v','1',join(out,name+'-'+shot.kind+'.jpg')])
    }
    await page.close()
    if (page.faults.length) throw Error(page.faults.join('\\n'))
  }
} finally {
  await browser.close()
  await server.close()
}
