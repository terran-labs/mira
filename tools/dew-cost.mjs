/** Matched WebGPU frame samples using the same timestamps as quality-frame-cost.
 * Nexus desktop GPU even when the viewport and presets are the phone's. */
import { writeFile } from 'node:fs/promises'
import { cpus, loadavg } from 'node:os'

export async function measureFans(page,setup,out) {
  await page.evaluate(()=>{
    const { game,params }=window.mira
    game.quality.manualChange=(_level,apply)=>apply()
    params.set('gfx.frameCap',0)
    params.set('weather.storminess',0)
  })
  const rows=[]
  const file=out+'/cost.json'
  for(const level of [0,1,2,3,4,5]) {
    await page.evaluate(l=>window.mira.game.quality.setLevel(l),level)
    await page.waitForFunction(l=>window.mira.game.quality.governor.level===l && !document.querySelector('.quality-change-veil'),level,{timeout:90000})
    for(const take of [['near',10,0,4,.76,52],['far',10,0,18,1.5,72]]) {
      const before=loadavg()[0]
      const data=await page.evaluate(async take=>{
        const {game,terrain}=window.mira
        const family=terrain.fauna.living.find(f=>f.family.id==='dew-carriers').member
        const top=game.scene.getObjectByName('Desert dew carriers')
        const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve))
        window.fanTake(take)
        for(let i=0;i<75;i++) await frame()
        const pose=window.fanSeen()
        if(pose.actors.length!==7 || pose.actors.some(a=>!a[4])) throw Error('Incomplete line '+JSON.stringify(pose))
        const b=game.renderer.backend, {device}=b
        const drain=()=>device.queue.onSubmittedWorkDone()
        const pool=device.features.has('timestamp-query') ? device.createQuerySet({type:'timestamp',count:256}) : null
        const buf=pool && device.createBuffer({size:2048,usage:GPUBufferUsage.QUERY_RESOLVE|GPUBufferUsage.COPY_SRC})
        const read=pool && device.createBuffer({size:2048,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ})
        const original=game.frame, init=b.initTimestampQuery, update=family.update
        let slots=0, active=0
        const stamp=(...args)=>{
          if(slots>=256) throw Error('Timestamp capacity exceeded')
          args.at(-1).timestampWrites={querySet:pool,beginningOfPassWriteIndex:slots++,endOfPassWriteIndex:slots++}
        }
        const samples={on:[],off:[]}
        game.frame=()=>{}
        try {
          await drain()
          for(const show of [true,false,false,true]) {
            top.visible=show
            family.update=show ? seconds=>{
              const t=performance.now()
              update(seconds)
              active+=performance.now()-t
            } : ()=>{}
            for(let n=-8;n<64;n++) {
              await frame()
              slots=active=0
              const timed=pool && n>=0 && n%4===3
              b.initTimestampQuery=timed ? stamp : init
              const begin=performance.now()
              original.call(game)
              const submit=performance.now()
              await drain()
              const done=performance.now()
              if(n<0) continue
              const list=show ? samples.on : samples.off
              if(!timed) list.push({script:submit-begin,full:done-begin,update:active})
              else if(slots) {
                const enc=device.createCommandEncoder()
                enc.resolveQuerySet(pool,0,slots,buf,0)
                enc.copyBufferToBuffer(buf,0,read,0,slots*8)
                device.queue.submit([enc.finish()])
                await read.mapAsync(GPUMapMode.READ,0,slots*8)
                const s=new BigUint64Array(read.getMappedRange(0,slots*8))
                let first=s[0],last=s[1]
                for(let j=2;j<slots;j+=2) {
                  if(s[j]<first) first=s[j]
                  if(s[j+1]>last) last=s[j+1]
                }
                if(first>0n && last>first) list.push({gpu:Number(last-first)/1e6})
                read.unmap()
              }
            }
          }
        } finally {
          family.update=update
          top.visible=true
          game.frame=original
          b.initTimestampQuery=init
          pool?.destroy()
          read?.destroy()
          buf?.destroy()
        }
        return {pose,samples}
      },take)
      function stats(list) {
        const values=k=>list.map(s=>s[k]).filter(Number.isFinite).sort((a,b)=>a-b)
        const pct=(k,p=.5)=>{const v=values(k);return v.length?+v[Math.ceil(p*v.length)-1].toFixed(3):null}
        return {n:values('full').length,gpuSamples:values('gpu').length,p50:pct('full'),p95:pct('full',.95),
          script:pct('script'),gpu:pct('gpu'),update:pct('update')}
      }
      const summary={level,view:take[0],before,after:loadavg()[0],on:stats(data.samples.on),off:stats(data.samples.off)}
      console.log(JSON.stringify(summary))
      rows.push({...summary,...data})
      await writeFile(file,JSON.stringify({setup,cpu:cpus()[0].model,rows}))
    }
  }
}
