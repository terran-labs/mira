/** Fan in the Desert (#1101), crest and resting circle composition.
 * Run with Nexus add capture and its dev server. Only the camera and blocking
 * are staged here. Geometry, lighting, skinning and IK are the game's. */
import { chromium } from 'playwright-core'
import { writeFile } from 'node:fs/promises'

const { NEXUS_URL: base, NEXUS_OUT: out } = process.env
const phone = process.argv[2] !== 'desktop'
const browser = await chromium.launch({channel:'chrome',headless:true,
  args:['--enable-unsafe-webgpu','--use-angle=metal','--ignore-gpu-blocklist']})
const report = [], errors = []
try {
  const page = await browser.newPage({
    viewport:phone ? { width:844,height:390 } : {width:1400,height:810},
    deviceScaleFactor:phone ? 2 : 1,isMobile:phone,hasTouch:phone,
    ...(phone ? {userAgent:'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'} : {}),
  })
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
  page.on('console', m => { if (m.type()==='error') console.log(m.text().slice(0,350)) })
  if (phone) await page.addInitScript(() => localStorage.setItem('mira.graphics.profile','1'))
  await page.goto(base+'?world=desert.8021&autoplay=1&vehicle=buggy&gfx=4&daydream=0&room=fan'+Date.now().toString(36),
    {waitUntil:'commit',timeout:120000})
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning,null,{timeout:240000})
  const setup = await page.evaluate(async phone => {
    const s = window.mira, { game, terrain, params } = s
    const { createFans, selectFanDetail } = await import('/src/world/creatures/dewCarriers/index.ts')
    const { poseFan } = await import('/src/world/creatures/dewCarriers/motion.ts')
    const { resolvedQualityProfile } = await import('/src/core/quality.ts')
    const profile = resolvedQualityProfile()
    if (profile !== (phone ? 'mobile' : 'desktop')) throw Error('Unexpected profile '+profile)
    game.quality.setAuto(false)
    params.set('sun.dayLength',0)
    params.set('sun.spatialScale',0)

    params.set('bots.keepCount',true)
    params.set('bots.count',0)
    game.input.external.brakes = true
    const V = game.camera.position.constructor
    const ground = (x,z) => terrain.heightAt(x,z)
    const { drain } = await import('/src/core/sliced.ts')
    const { dunes,across,FOOT,COUNT } = await import('/src/world/creatures/dewCarriers/dune.ts')
    const { procession } = await import('/src/world/creatures/dewCarriers/trail.ts')
    const { FAN_SCALE } = await import('/src/world/creatures/dewCarriers/body.ts')
    const { daylightWindow } = await import('/src/world/sky/skyMath.ts')
    const { currentDeclination } = await import('/src/world/sky/dayCycle.ts')
    const { sunTilt } = await import('/src/world/sky/skyParams.ts')
    const { data,sampler }=terrain
    const sites=drain(dunes({data,sampler,clear:terrain.faunaMade,liquidHeightAt:(x,z)=>terrain.liquidHeightAt(x,z)}))
    if(!sites.length) throw Error('No crest on '+data.seed)
    const site=sites[0], tracks=procession(site,data.seed)
    const group=createFans(game.scene,ground,phone,data.seed,COUNT)
    group.top.traverse(mesh=>{
      if(!mesh.isSkinnedMesh) return
      const m=mesh.material
      m.colorNode=null
      m.vertexColors=false
      m.map=null
      m.roughness=.67
      m.color.setHex(0xc8c6c2)
      m.needsUpdate=true
    })
    const rise=daylightWindow(sunTilt.value,currentDeclination()).sunrise
    const canvas=game.renderer.domElement ?? document.querySelector('canvas')
    const hide=()=>{ for(const el of document.body.children) if(!el.contains(canvas)) el.style.visibility='hidden' }
    window.fanTake = ([name,day,u,v,up,fov]) => {
      hide()
      params.set('sun.timeOfDay',day ? 10.5 : rise-.19)
      const station=across(site,u,v), aim=across(site,0,day?FOOT:0)
      const eye=new V(station.x,ground(station.x,station.z)+up,station.z)
      const target=new V(aim.x,ground(aim.x,aim.z)+.28,aim.z)
      for(const [i,fan] of group.fans.entries()) {
        const track=tracks[i]
        fan.frame.scale.setScalar(FAN_SCALE*track.scale)
        const path=(_time,p)=>track.place(day?track.rest:track.crest,+!day,+day,p)
        poseFan(fan,ground,path,23,track.phase,day?0:1,.18*Math.sin(i))
        selectFanDetail(fan,eye.distanceTo(fan.root.position),fov)
      }
      group.batch.sync()
      const dir=target.clone().sub(eye).normalize()
      s.camera.holdPose({x:eye.x,y:eye.y,z:eye.z,yaw:Math.atan2(-dir.x,-dir.z),pitch:Math.asin(dir.y),fov})
      return { name,eye:eye.toArray(),target:target.toArray(),locations:group.fans.map(f=>f.root.position.toArray()) }
    }
    window.fanClear = () => { group.dispose() }
    return {profile,sites,seed:data.seed,rise,triangles:group.batch.triangles}
  },phone)
  console.log(setup)
  const takes = [
    ['crest',false,-.4,12,1.12,22],
    ['approach',false,-1,18,1.8,43],
    ['crest-low',false,1.3,8.4,.62,28],
    ['circle',true,-5.6,16,1.52,23],
  ]
  for (const take of takes) {
    const frame=await page.evaluate(t=>window.fanTake(t),take)
    const tick=await page.evaluate(()=>window.mira.game.tick)
    await page.waitForFunction(n=>window.mira.game.tick>=n,tick+(report.length?125:260),{timeout:120000})
    const pose=await page.evaluate(()=>{
      const c=window.mira.game.camera
      return {actual:c.position.toArray(),fov:c.fov,level:window.mira.game.quality.governor.level}
    })
    const name=(phone?'phone-':'desktop-')+take[0]
    await page.screenshot({path:out+'/'+name+'.png'})
    report.push({...frame,...pose})
    console.log(name,pose)
  }
  await page.evaluate(()=>window.fanClear())
  await writeFile(out+'/frames.json',JSON.stringify({setup,report,errors},null,2))
  if (errors.length) throw Error(errors.join('\n'))
} finally { await browser.close() }
