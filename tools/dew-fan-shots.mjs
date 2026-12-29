/** Fan in the Desert (#1101), a model review in the game before placing the dawn line.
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
    params.set('sun.timeOfDay',10.5)
    params.set('bots.keepCount',true)
    params.set('bots.count',0)
    game.input.external.brakes = true
    const V = game.camera.position.constructor, here = s.player.object.position
    const ground = (x,z) => terrain.heightAt(x,z)
    // A broad, dry patch with a clear approach from the right and the left.
    let site, cost = Infinity
    for (let r=31; r<85; r+=6) for (let a=0; a<6.28; a+=.138) {
      const x=here.x+r*Math.cos(a), z=here.z+r*Math.sin(a), y=ground(x,z)
      if (y < (terrain.liquidHeightAt?.(x,z) ?? 0)+1) continue
      let score = 0
      for (const d of [1,3,6]) for(let j=0; j<8; j++) {
        const h=ground(x+d*Math.cos(j*Math.PI/4),z+d*Math.sin(j*Math.PI/4))
        score += Math.abs(h-y)/d
      }
      if (score<cost) { cost=score; site={x,y,z} }
    }
    if (!site) throw Error('No open sand')
    const { x,y,z }=site
    const group=createFans(game.scene,ground,phone,60,3)
    const canvas=game.renderer.domElement ?? document.querySelector('canvas')
    const hide=()=>{ for(const el of document.body.children) if(!el.contains(canvas)) el.style.visibility='hidden' }
    window.fanTake = ([name,t,dist,az,up,fov,count=1,detail=0]) => {
      hide()
      for(const [i,fan] of group.fans.entries()) {
        fan.root.visible=i<count
        fan.root.userData.level=detail<0 ? undefined : detail
        const path=(time,p)=>{
          p.angle=Math.PI*.48*Math.min(1,Math.max(0,(time-5)/2))
          p.x=x+Math.max(time-7,0)*.32*Math.cos(p.angle)
          p.z=z+(i===0 ? 0 : i===1 ? .92 : -.92)+Math.max(time-7,0)*.32*Math.sin(p.angle)
        }
        const raised=Math.min(1,Math.max(0,1.5-Math.abs(t-3.6)))
        poseFan(fan,ground,path,t,.21+i*.31,raised,.16*Math.sin(t*1.82+i))
      }
      const eye = new V(x+dist*Math.cos(az),y+up,z+dist*Math.sin(az))
      if(detail<0) for(const fan of group.fans) {
        selectFanDetail(fan,eye.distanceTo(fan.root.position),fov)
      }
      group.batch.sync()
      const target=group.fans[0].root.position.clone()
      target.y+=.241
      // The final close view isolates the shell in the same daylight.
      if(name==='shell') {
        const fan=group.fans[0]
        fan.root.updateMatrixWorld(true)
        target.copy(fan.shell.localToWorld(new V(-.16,.53,0)))
        for(const mesh of group.top.children) if(mesh.isSkinnedMesh && mesh.visible) {
          const slot=mesh.skeleton.bones.indexOf(fan.shell)
          const g=mesh.geometry
          const start=g.index.array.findIndex(v=>g.attributes.skinIndex.getX(v)===slot)
          if(start<0) mesh.visible=false
          else g.setDrawRange(start,g.index.count-start)
        }
        if(group.batch.groundMesh) group.batch.groundMesh.visible=false
      }
      const dir=target.clone().sub(eye).normalize()
      s.camera.holdPose({x:eye.x,y:eye.y,z:eye.z,yaw:Math.atan2(-dir.x,-dir.z),pitch:Math.asin(dir.y),fov})
      return {name,t,detail:group.fans[0].root.userData.level,count,eye:eye.toArray(),target:target.toArray()}
    }
    window.fanClear = () => group.dispose()
    return {profile,site,cost,triangles:group.batch.triangles,bones:group.batch.bones}
  },phone)
  console.log(setup)
  const takes = [
    ['standing',1.47,3.3,-1.02,.51,13],
    ['raised',3.82,3.3,-1.12,.51,13],
    ['jewels',1.19,4.5,-.76,.91,17,3],
    ['vehicle',1.14,8,.83,1.53,44,3,phone?1:0],
    ['front',2.52,3.2,.024,.32,14],
    ['side',1.25,3.2,1.57,.33,14],
    ['back',3.31,3.2,3.3,.53,14],
    ['above',3.82,.1,1.57,3.5,14],
    ['middle',1.47,3.3,-1.02,.51,13,1,1],
    ['far',1.47,3.3,-1.02,.51,13,1,2],
    ['turn',6,3.4,1.64,.6,14],
    ['walk',7.73,3.3,2.7,.48,14],
    ['far-side',1.25,3.2,1.57,.33,14,1,2],
    ['far-vehicle',1.14,8,.83,1.53,44,3,2],
    ['far-drift',1.14,8.04,.836,1.53,44,3,2],
    ['range',1.14,18,.83,1.53,80,3,-1],
    ['shell',1.25,3.2,-1.38,.61,8.8],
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
