// Film the real pod on Archipelago, stepping the room clock by one frame at a
// time. Run with tools/heavy.sh node tools/swim-1065.mjs <output folder>.
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { CHROME_ARGS, openWorld, stageFor } from './creature-stage.mjs'

const out = resolve(process.argv[2]), fps = 30
const sizes = { desktop: [1280,720], phone: [390,844] }
process.env.MIRA_NO_ROOM_SERVER = '1'
const { createServer } = await import('vite')
const server = await createServer({ root: process.cwd(), server: { port: 0, host: '127.0.0.1', watch: null }, logLevel: 'warn' })
await server.listen()
const base = `http://beta.localhost:${server.httpServer.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: CHROME_ARGS })
setTimeout(() => { console.error('Capture timed out'); process.exit(3) }, 17*60*1000).unref()
try {
  for (const [name,[width,height]] of Object.entries(sizes)) {
    const dir = join(out,name)
    await mkdir(dir,{ recursive: true })
    const page = await openWorld(browser,{ base,planet:'archipelago',seed:373048,gfx:3,width,height })
    await stageFor(page,dir)
    await page.waitForFunction(()=>window.__stage.find('Spinner dolphin 0')?.name,null,{timeout:20000})
    const shots = await page.evaluate(async phone => {
      const { activeTropicSea } = await import('/src/world/creatures/seaFauna/index.ts')
      const { newSwimPose, podPose } = await import('/src/world/creatures/swim/pose.ts')
      const S = window.__stage, family = activeTropicSea(), { dolphins: pod, sea, turtles } = family.plan()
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
        const distance = phone ? 3.6 : 2.12
        const side = [.12,turtle ? .65 : 0,distance]
        const offset = [side,side,side,[distance, .15, .03],[-distance,.18,.06],[.05,1.6,.08],
          [distance*.44,.15,distance*.84],side,side,[1,1,phone?11:8]][index]
        const hour = index===7?18:index===8?0:12
        S.view = { subject:id,offset,aim:0,fov:phone?72:41,side:'water' }
        S.place()
        update(seconds+=.001)
        await S.setHour(hour)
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
    console.log(name,JSON.stringify(shots))
    let n=0
    const encode = (pattern,args) => execFileSync('ffmpeg',['-v','error','-y','-framerate',String(fps),'-i',join(dir,pattern),...args],{timeout:60000})
    for (const shot of shots) {
      if (process.argv.includes('--stills')) continue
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
    for (const shot of [shots[0],shots[3]]) {
      const stats=[]
      await page.evaluate(shot=>window.__stage.swim(shot,0,true,1/30),shot)
      for (let i=0;i<10;i++) {
        stats.push(await page.evaluate(([shot,i])=>window.__stage.still(shot,i),[shot,i]))
        await page.screenshot({ path:join(dir,shot.kind+i+'.jpg'),type:'jpeg',quality:95 })
      }
      console.log(name,shot.kind,JSON.stringify(stats.slice(0,3)))
      encode(shot.kind+'%d.jpg',['-vf',`scale=${name==='phone'?210:534}:-1,tile=${name==='phone'?'5x2':'2x5'}`,'-frames:v','1',join(out,name+'-'+shot.kind+'.jpg')])
    }
    await page.close()
    if (page.faults.length) throw Error(page.faults.join('\\n'))
  }
} finally {
  await browser.close()
  await server.close()
}
