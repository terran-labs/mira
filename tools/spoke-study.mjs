// Run with a Nexus dev server. The three cameras and times are shared between designs.
import { chromium } from 'playwright-core'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const { NEXUS_OUT:dir, NEXUS_QUEUE_JOB:job, NEXUS_URL, CHROME }=process.env
if(!job)throw Error('Use the Nexus capture queue')
const lantern=process.argv[2]==='lantern'
const quick=process.argv[2]==='quick'
const browser=await chromium.launch({executablePath:CHROME,channel:CHROME?undefined:'chrome',headless:true,args:['--enable-unsafe-webgpu','--use-angle=metal','--ignore-gpu-blocklist']})
const records=[], errors=[]
try{
  const width=quick||lantern||process.argv[2]==='scout'?1200:3200
  const page=await browser.newPage({viewport:{width,height:width*9/16},deviceScaleFactor:1})
  page.on('pageerror',e=>errors.push(e.message))
  page.on('console',m=>{if(/GPUValidationError|GPUDevice lost|\[water\]|ShaderModule.*invalid/i.test(m.text()))errors.push(m.text().slice(0,250))})
  await page.goto(new URL(NEXUS_URL).origin+'/?planet=ares&seed=805110&capture=1&bots=0&daydream=0&autoplay=1&vehicle=buggy&gfx=3',{timeout:155000,waitUntil:'domcontentloaded'})
  await page.waitForFunction(()=>window.mira?.shell?.playing&&!mira.shell.transitioning&&mira.player?.object?.visible&&!mira.materialize.isMaterializing(mira.player)&&!mira.materialize.isHeld(mira.player),null,{timeout:175000})
  console.log('SITE',await page.evaluate(async()=>{
    const {game,params,terrain,player}=mira
    const {town}=terrain.data.riftTraffic
    if(terrain.data.seed!==805110||game.backend!=='webgpu')throw Error('unexpected world or renderer')
    game.quality.setAuto(false)
    game.quality.setLevel(3)
    game.input.external.brakes=true
    params.set('sun.dayLength',0)
    params.set('sun.spatialScale',0)
    const old=game.scene.getObjectByName('Spoke town')
    old.visible=false
    // The production convoy follows the old spiral, which is absent here.
    game.scene.getObjectByName('Rift road traffic').visible=false
    const V=game.camera.position.constructor
    player.teleport(new V(town.x,town.y+16,town.z),town.yaw)
    const lib=await import('/tools/spoke-model.js')
    window.study={lib,wait:async n=>{for(let i=0;i<n;i++)await new Promise(requestAnimationFrame)}}
    const draw=game.captureDraw.bind(game)
    game.captureDraw=function(ms){
      const f=study.camera
      game.camera.fov=f.fov
      game.camera.position.copy(f.eye)
      game.camera.lookAt(f.target)
      game.camera.updateProjectionMatrix()
      game.camera.updateMatrixWorld()
      f.apply()
      draw(ms)
    }
    return {town,backend:game.backend,buggy:player.name}
  }))
  for(const design of lantern?[0]:[0,1,2]) {
    const cost=await page.evaluate(async design=>{
      const {lib}=study
      study.model?.dispose()
      const low=lib.createStudy(mira,design,true)
      const model=study.model=lib.createStudy(mira,design,false)
      low.dispose()
      model.mount()
      return {low:low.stats,high:model.stats}
    },design)
    console.log('BUDGET',design,JSON.stringify(cost))
    for(const shot of lantern?['hill','sunset','ridge','road','climb']:quick?['hill']:['hill','road','climb']){
      const tag='ABC'[design]+'-'+shot
      const {data,...frame}=await page.evaluate(async({shot,quick,lantern})=>{
        const {game:g,params,camera,shell}=mira
        const set=time=>study.camera=study.lib.pose(mira,study.model,shot,time)
        const {eye,target,fov,hour,car}=set(0)
        camera.clearCinematicPose()
        g.camera.position.copy(eye)
        camera.setCinematicPose(eye,target,fov)
        params.set('sun.timeOfDay',hour)
        await study.wait(24)
        await g.beginCapture({seed:'spokes',epochMs:1800000000000})
        try{
          for(let i=0;i<30;i++){
            const t=(i-29)/60
            const f=set(t)
            if(shot==='climb'){
              camera.clearCinematicPose()
              g.camera.position.copy(f.eye)
              camera.setCinematicPose(f.eye,f.target,fov)
            }
            if(!g.stepFrame(1000/60,{grab:i===29}))throw Error('study frame lost')
          }
          const f=await g.captureFrame('rgba'), canvas=new OffscreenCanvas(f.width,f.height)
          for(let i=3;i<f.pixels.length;i+=4)f.pixels[i]=255
          canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.pixels),f.width,f.height),0,0)
          const print=new OffscreenCanvas(f.width/(quick||lantern?1:2),f.height/(quick||lantern?1:2))
          const ctx=print.getContext('2d')
          ctx.imageSmoothingQuality='high'
          ctx.drawImage(canvas,0,0,print.width,print.height)
          const buf=new Uint8Array(await (await print.convertToBlob({type:'image/jpeg',quality:quick?.9:.975})).arrayBuffer())
          let data=''
          for(let i=0;i<buf.length;i+=32768)data+=String.fromCharCode(...buf.subarray(i,i+32768))
          return {data:btoa(data),actual:g.camera.position.toArray(),direction:g.camera.getWorldDirection(eye.clone()).toArray(),
            level:g.quality.governor.level,eye:eye.toArray(),car:car.toArray(),fov:g.camera.fov,sun:shell.skyEnvironment().sunDirection.y,hour:shell.skyEnvironment().hour,captureWidth:f.width,width:print.width,height:print.height,far:g.camera.far}
        }finally{g.endCapture()}
      },{shot,quick,lantern})
      writeFileSync(resolve(dir,tag+'.jpg'),Buffer.from(data,'base64'))
      records.push({tag,cost,...frame})
      console.log(tag,JSON.stringify(frame))
      writeFileSync(resolve(dir,'study.json'),JSON.stringify({records,errors},null,2))
    }
  }
  if(errors.length)throw Error(JSON.stringify(errors.slice(0,3)))
}finally{await browser.close()}
