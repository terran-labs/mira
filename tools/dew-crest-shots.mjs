/** Fan in the Desert (#1101), the mounted family seen through the game camera.
 * Run with Nexus add capture and its dev server. Only the camera, clock and visiting vehicle
 * are staged here. Geometry, lighting, skinning and IK are the game's. */
import { chromium } from 'playwright-core'
import { writeFile } from 'node:fs/promises'

const { NEXUS_URL: base, NEXUS_OUT: out } = process.env
const mode = process.argv[3] ?? 'walk'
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
  await page.routeWebSocket(/\/ws/, socket => socket.close())
  const worlds=[]
  for (const seed of mode==='grey' ? [8021,558900,7,17] : [8021]) {
  await page.goto(base+'?world=desert.'+seed+'&autoplay=1&vehicle=buggy&gfx=4&daydream=0&room=fan'+Date.now().toString(36),
    {waitUntil:'commit',timeout:120000})
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning,null,{timeout:240000})
  const setup = await page.evaluate(async ([phone,mode]) => {
    const s = window.mira, { game, terrain, params } = s
    const { resolvedQualityProfile } = await import('/src/core/quality.ts')
    const { across,FOOT } = await import('/src/world/creatures/dewCarriers/dune.ts')
    const { daylightWindow, solarCoordinates } = await import('/src/world/sky/skyMath.ts')
    const { currentDeclination,effectiveDayLength } = await import('/src/world/sky/dayCycle.ts')
    const { sunTilt } = await import('/src/world/sky/skyParams.ts')
    const profile = resolvedQualityProfile()
    if (profile !== (phone ? 'mobile' : 'desktop')) throw Error('Unexpected profile '+profile)
    game.quality.setAuto(false)
    params.set('sun.dayLength',0)
    const { sunSpatialScale } = await import('/shared/params.ts')
    const { showroomLights } = await import('/src/vehicles/skins/showroomLights.ts')
    if(mode==='grey' || mode==='map') params.set('sun.spatialScale',0)
    params.set('bots.keepCount',true)
    params.set('bots.count',0)
    params.set('hud.mapNorthUp',true)
    game.input.external.brakes = true
    const V = game.camera.position.constructor
    const ground = (x,z) => terrain.heightAt(x,z)
    const family=terrain.fauna.living.find(f=>f.family.id==='dew-carriers')?.member
    const home=family?.round()
    if(!home) throw Error('Missing family on '+terrain.data.seed+' '+terrain.fauna.ids)
    const [[x,z],[rx,rz],[bx,bz]]=home
    const site={x,z,dx:(bx-x)/FOOT,dz:(bz-z)/FOOT}
    site.hand = Math.sign((rz-z)*site.dx-(rx-x)*site.dz)
    const top=game.scene.getObjectByName('Desert dew carriers')
    const fans=top.children.filter(n=>/^Fan \d+$/.test(n.name))
    const meshes=top.children.filter(n=>n.isSkinnedMesh)
    if(mode==='grey') for(const mesh of meshes) {
      const m=mesh.material
      m.colorNode=null
      m.vertexColors=false
      m.map=null
      m.roughness=.67
      m.color.setHex(0xc8c6c2)
      m.needsUpdate=true
    }
    const sun = {}
    solarCoordinates(x,z,terrain.data.size,sunSpatialScale.value,sunTilt.value,sun)
    const rise=daylightWindow(sun.latitude*180/Math.PI,currentDeclination()).sunrise-sun.longitude*12/Math.PI
    const day=effectiveDayLength(-1)
    const canvas=game.renderer.domElement ?? document.querySelector('canvas')
    const chrome=[...document.body.children].filter(el=>!el.contains(canvas))
    const hide=hidden=>{ for(const el of chrome) el.style.visibility=hidden?'hidden':'' }
    function park(u,v) {
      const pos=across(site,u,v)
      s.player.teleport(new V(pos.x,ground(pos.x,pos.z)+1,pos.z),Math.atan2(site.dx,site.dz))
    }
    if(mode==='map') {
      const { mapWildlife } = await import('/src/ui/minimapLayers.ts')
      const map=s.shell.minimap
      const draw=map.drawWildlife.bind(map)
      map.drawWildlife=(ctx,kind,at,m,fade)=>{
        if(ctx.canvas===map.marks && kind==='dew-carriers') window.realMark={...at,m,fade,width:map.width}
        return draw(ctx,kind,at,m,fade)
      }
      window.mapStats=()=>({
        size:terrain.data.size, enabled:mapWildlife.value, player:s.player.body.translation(),
        origin:[map.drawnX,map.drawnZ],
        marks:map.wildlifeMarks.points.slice(0,map.wildlifeMarks.count).map(p=>[p.kind,p.x,p.z]),
      })
      const key=document.createElement('canvas')
      key.width=700;key.height=104
      key.style.cssText='position:fixed;left:210px;bottom:8px;width:350px;height:52px;z-index:200000;background:#17212bed;border-radius:12px;pointer-events:none'
      const ctx=key.getContext('2d')
      ctx.scale(2,2)
      ctx.textAlign='center'
      ctx.font='11px system-ui'
      for(const [i,kind] of ['yeti','chime','dew-carriers','waft','flamingos'].entries()) {
        const x=i*70+35
        map.drawWildlife(ctx,kind,{x,y:17},map.width/320*map.markScale,1)
        ctx.fillStyle='#fff'
        ctx.fillText(['Yeti','Chime','Dew','Waft','Flamingos'][i],x,41)
      }
      document.body.appendChild(key)
      window.fanKey=key
    }
    // Move the actual buggy body down a repeatable approach. The family
    // sees it through the same vehicle list it sees when somebody drives.
    if (mode==='visit') window.approach = ()=>{
      const vehicle = s.player, body = vehicle.body
      const height = vehicle.restHeight()
      const hull = vehicle.standingPlan()
      let down=23
      park(.3,down)
      body.setBodyType(2,true)
      const state = window.visit = {down, gap:99, samples:0, beam:hull.beam, long:hull.long}
      game.add({fixedUpdate(dt) {
        down=Math.max(-8,down-2*dt)
        const pos=across(site,.3,down)
        body.setNextKinematicTranslation({x:pos.x,y:ground(pos.x,pos.z)+height,z:pos.z})
        state.down=down
      },update() {
        if(Math.abs(down)>hull.long) return
        for (const fan of fans) {
          const p=fan.position
          const lateral=(p.z-z)*site.dx-(p.x-x)*site.dz
          state.gap=Math.min(state.gap,Math.abs(lateral-.3)-hull.beam)
        }
        state.samples++
      }},'Dew carrier approach camera')
    }
    window.fanTake = ([name,t,u,v,up,fov,au=0,av=0]) => {
      hide(mode!=='map')
      if(name!=='pan') params.set('sun.timeOfDay', (rise+24+t*24/day)%24)
      const station=across(site,u,v), aim=across(site,au,av)
      const eye=new V(station.x,ground(station.x,station.z)+up,station.z)
      const target=new V(aim.x,ground(aim.x,aim.z)+.28,aim.z)
      const dir=target.clone().sub(eye).normalize()
      s.camera.holdPose({x:eye.x,y:eye.y,z:eye.z,yaw:Math.atan2(-dir.x,-dir.z),pitch:Math.asin(dir.y),fov})
      if(name==='map') park(-terrain.data.size*.12,terrain.data.size*.11)
      if(name==='parked' || name==='hello' || name==='circle-visit') {
        const point=name==='hello' ? across(site,0,3+s.player.standingPlan().nose)
          : name==='circle-visit' ? across(site,5.8*site.hand,14)
          : across(site,3.2*site.hand,8)
        s.player.body.setBodyType(2,true)
        s.player.teleport(new V(point.x,ground(point.x,point.z)+s.player.restHeight(),point.z),Math.atan2(site.dx,site.dz))
      }
      if(name==='passing') park(.3,23)
      if(name==='search') {
        window.fanKey.remove()
        s.shell.showPanels()
        const input=document.querySelector('.rail-command .wi-search')
        input.value='dew carriers'
        input.dispatchEvent(new Event('input',{bubbles:true}))
      }
      return {name,t,eye:eye.toArray(),target:target.toArray()}
    }
    window.looks=()=>fans.map(f=>{
      const neck=f.getObjectByName('neck'), head=f.getObjectByName('cheeks')
      return [-(neck.rotation.y+head.rotation.y),neck.rotation.z+head.rotation.z,head.getObjectByName('eyes').scale.y]
    })
    window.fanSeen=()=>{
      const c=game.camera, drawing=meshes.filter(m=>m.visible)
      const found=s.shell.guide.find('dew carriers').find(f=>f.live==='dew-carriers')
      const beads=top.getObjectByName('Dew beads')
      const drops=beads?.visible ? beads.geometry.instanceCount : 0
      return {beads:drops,
        sun:showroomLights.sunDir.value.toArray(),light:showroomLights.sunColor.value.toArray(),sky:showroomLights.skyRimColor.value.toArray(),
        looks:window.looks(),visit:window.visit,player:s.player.body.translation(),map:window.realMark,stats:window.mapStats?.(),actual:c.position.toArray(), fov:c.fov, level:game.quality.governor.level,
        draws:drawing.length+Number(!!drops),triangles:drawing.reduce((a,m)=>a+m.geometry.index.count/3,2*drops),
        actors:fans.map(f=>[...f.position.toArray(),f.userData.level,+f.visible]),
        guide:found && [found.name,found.activity?.(),found.x,found.z]}
    }
    return {profile,site,seed:terrain.data.seed,rise,day,count:fans.length}
  },[phone,mode])
  console.log(setup)
  worlds.push(setup)
  // The arrival sequence can still restore the player after the shell opens.
  // Let it finish before staging the buggy beside the other map marks.
  if(mode==='map') {
    const ready=await page.evaluate(()=>window.mira.game.tick)
    await page.waitForFunction(n=>window.mira.game.tick>=n,ready+265,{timeout:120000})
  }
  const moments = [['arrive',-100],['wait',-48],['notch',-6],['rise',0],['lit',20],['file',47]]
  const side = setup.site.hand
  const takes = mode==='look' ? [
    ['turn',34,0,10,1.4,28],
    ['hello',23,0,2.99,1.1,27,0,0],
    ['circle-visit',setup.day*.25,3.4*side,6.35,2.65,37,2.65*side,14],
    ['circle-reverse',setup.day*.25,4*side,21.8,2.25,37,2.7*side,14],
  ] : mode==='spark' ? [
    ['road-6',6,0,18,1.5,43],
    ['road-12',12,0,18,1.5,43],
    ['road-12-side',12,.5,18,1.5,43],
    ['road-20',20,0,18,1.5,43],
    ['beads',11,-.3,2,.52,13],
    ['close-lit',20,0,4,.76,18],
  ] : mode==='visit' ? [
    ['gold',24,-1,4,.85,29],
    ['night',-230,-5.6,16,1.52,23,0,14],
    ['climb',-140,-side,6,2.8,48,4*side,5.5],
    ['turn',34,0,10,1.4,28],
    ['parked',70,-1.5*side,10,6.7,49,3.3*side,8],
    ['passing',24,6*side,8,5.6,45,0,1],
  ] : mode==='dew' ? [
    ...moments.map(([label,t])=>['road-'+label,t,0,18,1.5,43]),
    ...moments.map(([label,t])=>['close-'+label,t,0,4,.76,18]),
    ['beads',11,-.3,2,.52,13],
    ['bend',56,-2*setup.site.hand,5,3.5,40,4.6*setup.site.hand,2.4],
    ['slope',66,-1*setup.site.hand,6,1.84,53,4*setup.site.hand,5.5],
    ['rest',setup.day*.25,-5.6,16,1.26,24,0,14],
  ] : mode==='desktop' ? [
    ['rise',0,0,18,1.5,43],
    ['wet',15,.2,4,.76,20],
    ['bend',56,-2*side,5,3.5,46,4.6*side,2.4],
    ['circle',setup.day*.25,-5.6,16,1.75,28,0,14],
  ] : mode==='grey' ? [
    ['approach-'+seed,-6,0,18,1.5,43],
    ['crest-'+seed,-6,0,13,1.25,21],
    ...(seed===8021 ? [['circle',setup.day*.25,-5.6,16,2.15,24,0,14]] : []),
  ] : mode==='map' ? [
    ['map',-6,-1,11,1,26],
    ['search',setup.day*.25,-5.5,16,1.5,24,0,14],
  ] : [
    ['approach',-6,-1,18,1.6,43],
    ['crest',-6,-.4,12,1.12,22],
    ['first',1,-.4,12,1.12,22],
    ['sparkle',11,-.4,12,1.12,22],
    ['near',12,-1.2,3,.55,17],
    ['turn',34,-.4,12,1.12,22],
    ['file',57,-2*side,5,3.5,42,4*side,3],
    ['slope',67,-side,6,2.4,53,4*side,5.5],
    ['circle',setup.day*.25,-5.6,16,1.52,23,0,14],
    ['night',-230,-5.6,16,1.52,23,0,14],
    ['climb',-140,-side,6,2.8,48,4*side,5.5],
    ['parked',70,-6*side,5,4.2,42,3.3*side,8],
  ]
  if(mode==='cost') {
    const {measureFans}=await import('./dew-cost.mjs')
    await measureFans(page,setup,out)
  } else for (const take of takes) {
    const frame=await page.evaluate(t=>window.fanTake(t),take)
    const tick=await page.evaluate(()=>window.mira.game.tick)
    await page.waitForFunction(n=>window.mira.game.tick>=n,tick+(take[0]==='parked'?1400:report.length?140:265),{timeout:120000})
    if(mode==='look' && take[0]!=='turn') {
      await page.waitForFunction(name=>{
        const looks=window.looks()
        return name==='hello' ? looks[3][1]>.05 && Math.abs(looks[3][0])>.75 && looks[3][2]>.99
          : looks.some(([yaw,pitch,open])=>Math.abs(yaw)>.73 && pitch>.22 && open>.99)
      },take[0],{timeout:22000})
    }
    if(take[0]==='map') {
      for(let i=0;i<2 && !await page.evaluate(()=>window.realMark);i++) {
        await page.evaluate(t=>window.fanTake(t),take)
        const placed=await page.evaluate(()=>window.mira.game.tick)
        await page.waitForFunction(n=>window.mira.game.tick>=n,placed+90,{timeout:120000})
      }
    }
    if (take[0]==='gold') {
      await page.evaluate(()=>{
        let u=-.9
        const run=window.mira.game.add({update(dt){
          u+=Math.min(.05,dt)*.35
          window.panFrame=window.fanTake(['pan',0,u,4,.85,29])
          window.panAt=u
          if (u>1) window.mira.game.remove(run)
        }},'Dew carrier tracking camera')
      })
      for (const i of [0,1,2,3,4]) {
        await page.waitForFunction(v=>window.panAt>=v,-.7+i*.35)
        const pose=await page.evaluate(()=>({...window.panFrame,...window.fanSeen()}))
        const name='phone-pan-'+i
        await page.screenshot({path:out+'/'+name+'.png',clip:{x:168,y:80,width:508,height:230}})
        report.push({...pose,name})
      }
      await page.waitForFunction(()=>window.panAt>1)
      continue
    }
    if (take[0]==='passing') {
      await page.evaluate(()=>window.approach())
      for (const metres of [6,2,0,-4]) {
        await page.waitForFunction(d=>window.visit.down<=d,metres,{timeout:120000})
        const pose=await page.evaluate(()=>window.fanSeen())
        const label='phone-buggy-'+(metres<0?'past':metres)
        await page.screenshot({path:out+'/'+label+'.png'})
        report.push({...frame,name:label,...pose})
        console.log(label,pose.visit)
      }
      continue
    }
    const pose=await page.evaluate(()=>window.fanSeen())
    const name=(phone?'phone-':'desktop-')+take[0]
    const png=await page.screenshot({path:out+'/'+name+'.png'})
    if(mode==='spark' && name.startsWith('phone-road-')) {
      const { default:sharp }=await import('sharp')
      await sharp(png).extract({left:555,top:320,width:578,height:168}).png().toFile(out+'/'+name+'-crop.png')
    }
    report.push({...frame,...pose})
    if(take[0]==='hello') {
      const start=await page.evaluate(()=>window.mira.game.tick)
      await page.waitForFunction(n=>window.mira.game.tick>=n,start+24)
      const held=await page.evaluate(()=>window.fanSeen())
      await page.screenshot({path:out+'/'+name+'-held.png'})
      report.push({...frame,...held,name:'hello-held'})
    }
    console.log(name,pose.triangles,pose.guide,pose.beads)
    if (pose.stats) console.log('Map',pose.stats,pose.map)
  }
  await writeFile(out+'/frames.json',JSON.stringify({worlds,report,errors},null,2))
  }
  if(mode==='visit' && (!report.at(-1).visit.samples || report.at(-1).visit.gap<.38)) throw Error('Incomplete passing space')
  if(mode==='map' && !report[0].map) throw Error('Dew carriers did not draw on the live map')
  if (errors.length || report.some(p=>!p.draws || !p.guide)) throw Error('Missing family, Search result or browser error '+errors.join('\n'))
} finally { await browser.close() }
