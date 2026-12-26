import * as T from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { setVehicleDeflector, setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { harness } from '../vehicles2/harness'
import { period, gridStart, courtStart, tossStart, tagRound, chaseSeconds, pace } from '../../src/world/creatures/drylandFauna/lizards/games'
import { court, courtMaterials } from '../../src/world/creatures/drylandFauna/lizards/court'
import { footprints } from '../../src/world/creatures/drylandFauna/lizards/traffic'
import { world } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { wildlifeHorn } from '../../src/world/creatureSounds'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { drain } from '../../src/core/sliced'
import type { Game, System } from '../../src/core/Game'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { square, matchbook, play, schedule, toss, winner } from '../../src/world/creatures/drylandFauna/lizards/games'
import { territories } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { lap, track, newPose, stand, visit, watch } from '../../src/world/creatures/drylandFauna/lizards/motion'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const games=schedule(5)
const site={x:0,y:1,z:0,dx:1,dz:0,seed:5,shore:true}

describe('Desert lizards',()=>{
  it.each([558900,856324,540219])('finds both kinds of court on Desert seed %i',seed=>{
    const data=sharedTerrain(seed,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data), {stillWater}=faunaGround(sampler,0)
    const search=territories({data,sampler,stillWater,liquidHeightAt:stillWater})
    let maxMs=0, slices=0
    for (;;) {
      const start=performance.now(), step=search.next()
      maxMs=Math.max(maxMs,performance.now()-start)
      slices++
      if (!step.done) continue
      const pad=data.layout.spawns[0]
      const sites=step.value.map(home=>{
        let wet=0
        for (let j=0;j<1000;j++) {
          const a=track(lap*j/1000), p=world(home,a.u,a.v)
          if (sampler.heightAt(p.x,p.z)<=stillWater(p.x,p.z)) wet++
        }
        return {x:home.x,z:home.z,metres:Math.hypot(home.x-pad.x,home.z-pad.z),wet:wet/1000}
      })
      console.info('Court survey',JSON.stringify({seed,maxMs,slices,sites}))
      expect(sites).toHaveLength(2)
      expect(sites[0].wet).toBeGreaterThan(0)
      expect(sites[1].wet).toBe(0)
      break
    }
  })

  it.each([0,1])('opens beside court %i with its players ready and distant work deferred',async index=>{
    const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data), {stillWater}=faunaGround(sampler,0)
    const ctx={data,sampler,stillWater,liquidHeightAt:stillWater}
    const site=drain(territories(ctx))[index]
    const before=wildlifeSourceCount(), scene=new T.Scene(), camera=new T.PerspectiveCamera()
    camera.position.set(site.x,site.y+1,site.z)
    let cover!:System
    const game={scene,camera,add:(system:System)=>{cover=system}} as unknown as Game
    setWorldPeople(()=>[{id:1,...site}])
    const system=drain(LIZARDS.create({...ctx,game}))
    try {
      const top=scene.getObjectByName('Desert Lizards')!
      const {groups}=top.userData.fauna
      expect(wildlifeSourceCount()).toBeGreaterThan(before)
      expect(top.getObjectByName('hips')).toBeDefined()
      expect(top.getObjectByName('Lizard Games')).toBeUndefined()
      expect(top.getObjectByName('eyes')).toBeUndefined()
      const warm=[...cover.precompileMeshes!()]
      await cover.warmCpuDuringBatch!(async()=>{})
      expect(groups[index].bodies.done).toBe(true)
      expect(groups[1-index].bodies.done).toBe(false)
      expect(groups[1-index].arena).toBeUndefined()
      for (const mesh of groups[index].arena.warm())
        expect(warm.some(m=>m.material===mesh.material)).toBe(true)
      system.update(.1)
      expect(groups[index].animals[0].root.visible).toBe(true)
    } finally {
      system.dispose()
      setWorldPeople(()=>[])
    }
    expect(wildlifeSourceCount()).toBe(before)
    expect(scene.getObjectByName('Desert Lizards')).toBeUndefined()
  })

  it.each([1,2])('plans both habitats and keeps the feet and tail above water on profile %i',profile=>{
    const settings=settingsForRecipe(PLANETS.find(p=>p.id==='desert')!)
    const data=sharedTerrain(856324,settings), sampler=new HeightSampler(data)
    const {stillWater}=faunaGround(sampler,0)
    const ctx={data,sampler,stillWater,liquidHeightAt:stillWater}
    const sites=drain(territories(ctx))
    expect(sites.map(s=>s.shore)).toEqual([true,false])
    expect(drain(territories(ctx))).toEqual(sites)
    for (const look of [2,4,6]) {
      const other={...data,settings:{...settings,look}}
      expect(LIZARDS.matches(other)).toBe(false)
      expect(drain(territories({...ctx,data:other}))).toEqual([])
    }
    const before=wildlifeSourceCount(), scene=new T.Scene(), camera=new T.PerspectiveCamera()
    camera.position.set(sites[0].x,sites[0].y+1,sites[0].z)
    const prior=qualityProfile.value
    params.set(qualityProfile.def.id,profile)
    let clock=60
    setDayClock(()=>clock)
    const h=drain(LIZARDS.create({...ctx,game:{scene,camera} as Game}))
    try {
      expect(wildlifeSourceCount()).toBeGreaterThan(before)
      scene.updateMatrixWorld(true)
      const top=scene.getObjectByName('Desert Lizards')!
      console.info('Triangles per lizard',top.userData.fauna.groups[0].batch.triangles.map((n:number)=>n/4))
      const courts=top.userData.fauna.groups.map((g:{arena:{warm:()=>Generator<T.Mesh>}})=>[...g.arena.warm()])
      for (const [index,mesh] of courts[0].entries()) {
        expect(mesh.material).toBe(courts[1][index].material)
        if (mesh instanceof T.InstancedMesh) expect(mesh.instanceColor).toBeTruthy()
      }
      const { animals }=top.userData.fauna.groups[0]
      const {root,rig}=animals[0]
      wildlifeHorn(sites[0])
      clock+=.8
      h.update(.8)
      expect(animals.every((a:{p:{speed:number}})=>a.p.speed>0)).toBe(true)
      const height=(name:string)=>root.getObjectByName(name).getWorldPosition(new T.Vector3()).y-root.position.y
      root.visible=true
      for (const phase of [0,Math.PI]) {
        rig.pose({...newPose(),wet:true,rise:1,pitch:1.04,run:1,phase})
        scene.updateMatrixWorld(true)
        const planted=phase ? 'left' : 'right'
        expect(height(planted+' hind paw')).toBeCloseTo(0,3)
        expect(height((phase ? 'right' : 'left')+' hind paw')).toBeGreaterThan(0)
        expect(height('left fore paw')).toBeGreaterThan(height('hips'))
        expect(height('whip 6')).toBeGreaterThan(0)
      }
      top.traverse(o=>{
        expect(o.matrixWorld.elements.every(Number.isFinite)).toBe(true)
        if (o instanceof T.SkinnedMesh) expect(o.geometry.attributes.position.array.every(Number.isFinite)).toBe(true)
      })
    } finally {
      h.dispose()
      setDayClock(()=>Date.now()/1000)
      params.set(qualityProfile.def.id,prior)
    }
    expect(wildlifeSourceCount()).toBe(before)
    expect(scene.children).toHaveLength(0)
  })

  it.each([['Buggy',MiraBuggy],['Omega',Omega]] as const)('never overlaps or pushes a parked %s over a whole game cycle',async (_,Vehicle)=>{
    await initPhysics()
    const bed=harness(), car=new Vehicle(bed.game,bed.terrain,new T.Vector3(0,1,0),0)
    const plan=car.standingPlan()
    const data=sharedTerrain(856324,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data)
    const {stillWater}=faunaGround(sampler,0)
    const ctx={data,sampler,stillWater,liquidHeightAt:stillWater}
    const scene=new T.Scene(), camera=new T.PerspectiveCamera()
    let clock=0, bounces=0
    setDayClock(()=>clock)
    setVehicleDeflector(()=>{ bounces++; return true })
    const system=drain(LIZARDS.create({...ctx,game:{scene,camera} as Game}))
    try {
      const group=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups[0]
      const bank=group.site
      let edge=0
      while(edge<22) {
        const q=world(bank,edge,0)
        if(sampler.heightAt(q.x,q.z)<=ctx.stillWater(q.x,q.z)) break
        edge+=.1
      }
      for(const [u,v,heading] of [[10,3.6,.4],[0,0,1.1],[edge,0,-.74]]) {
        const q=world(bank,u,v)
        const parked={id:1,...plan,...q,heading,y:Math.max(ctx.stillWater(q.x,q.z),sampler.heightAt(q.x,q.z))+.7}
        setWorldVehicles(()=>[parked])
        camera.position.set(q.x,parked.y+2,q.z+4)
        const c=Math.cos(heading),s=Math.sin(heading)
        for (const hz of [20,30,60]) {
          let least=Infinity
          for (let n=0;n<period*hz;n++) {
            clock+=1/hz
            system.update(clock)
            for (const {p} of group.animals) {
              const dx=p.x-q.x,dz=p.z-q.z, z=dx*s+dz*c
              least=Math.min(least,Math.max(Math.abs(dx*c-dz*s)-plan.beam,z-plan.tail,-z-plan.nose))
              if (u===0 && n>hz && p.speed!==0) throw Error('parked guest caused a sprint')
            }
          }
          expect(least).toBeGreaterThan(.55)
          expect(bounces).toBe(0)
        }
      }
    } finally {
      system.dispose()
      setWorldVehicles(()=>[])
      setVehicleDeflector(()=>false)
      setDayClock(()=>Date.now()/1000)
      car.dispose()
      bed.world.free()
    }
  })

  it('runs between activities when visitors park, leave, honk or rush',()=>{
    const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data), {stillWater}=faunaGround(sampler,0)
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    let clock=0
    setDayClock(()=>clock)
    const system=drain(LIZARDS.create({data,sampler,stillWater,liquidHeightAt:stillWater,game:{scene,camera} as Game}))
    try {
      const group=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups[1]
      const home=group.site
      camera.position.set(home.x,home.y+4,home.z+5)
      const car={id:1,...world(home,0,-4.4),y:home.y+.7,beam:1.1,long:2.25,radius:2.5,
        heading:-Math.atan2(home.dz,home.dx)}
      const fast={...car,...world(home,0,-8),vx:17}
      const peaks:Record<string,number>={}
      let cycle=0
      for (const hz of [20,30,60]) for (const at of [courtStart+2,tossStart+2,gridStart+4,12]) {
        for (const action of ['park','leave','horn','rush','interrupt']) {
          const begin=period*++cycle+at
          let vehicles=action==='leave' ? [car] : []
          setWorldVehicles(()=>vehicles)
          const previous=group.animals.map(()=>new T.Vector3())
          const end=action==='horn'||action==='rush' ? chaseSeconds+3.6 : 1.2
          let peak=0
          for(let frame=-hz;frame<=end*hz;frame++){
            clock=begin+frame/hz
            if (!frame) {
              vehicles=action==='park'||action==='interrupt' ? [car] : action==='rush' ? [fast] : []
              if (action==='horn') wildlifeHorn(home)
            }
            if(action==='interrupt' && frame===Math.round(.2*hz)) vehicles=[]
            system.update(clock)
            for (const [i,{root}] of group.animals.entries()) {
              if(frame>=0) peak=Math.max(peak,previous[i].distanceTo(root.position)*hz)
              previous[i].copy(root.position)
            }
          }
          peaks[action]=Math.max(peaks[action]??0,peak)
        }
      }
      console.info('Peak visitor speeds',JSON.stringify(peaks))
      for(const [action,peak] of Object.entries(peaks)) expect(peak,action).toBeLessThanOrEqual(30)
    } finally {
      setWorldVehicles(()=>[])
      system.dispose()
      setDayClock(()=>Date.now()/1000)
    }
  })

  it('knocks a cairn and pins over, leaves them down and resets at the next round',()=>{
    const materials=courtMaterials(false), arena=court(new T.Group(),site,()=>0,false,materials)
    const rocks=arena.group.getObjectByName('Court pebbles') as T.InstancedMesh
    const car=footprints(site,[{id:1,x:1.8,y:1,z:-1,beam:1,long:1.5}],1024)
    function height(u:number,v:number) {
      const a=new T.Matrix4()
      let high=0
      for (let i=0;i<rocks.count;i++) {
        rocks.getMatrixAt(i,a)
        const [x,y,z]=a.elements.slice(12)
        if (Math.hypot(u-x,v-z)<.3) high=Math.max(high,y)
      }
      return high
    }
    try {
      const before=play(games,period-3)
      arena.draw(before,[],true,[],0)
      const standing=[height(2.42,0),height(.91,-2)]
      arena.draw(before,[],true,car,.1)
      arena.draw(before,[],true,[],.75)
      expect(height(2.42,0)).toBeLessThan(standing[0])
      expect(height(.91,-2)).toBeLessThan(standing[1])
      arena.draw(play(games,period),[],true,[],3)
      expect([height(2.42,0),height(.91,-2)]).toEqual(standing)
    } finally {
      arena.dispose()
      materials.dispose()
    }
  })

  it('peeks at a parked car, steps closer, then makes way for fast traffic',()=>{
    const car={id:1,x:7,y:1,z:0,vx:0}, m=play(games,period-3).moves[0], u=m.u
    const calm=visit(site,[car],1024)
    expect(calm.rush).toBe(false)
    watch(m,calm,1,1)
    expect(m.tilt).not.toBe(0)
    expect(m.u).toBeGreaterThan(u)
    expect(visit(site,[{...car,vx:-18}],1024).rush).toBe(true)
    expect(play(games,1.8).moves[0].speed).toBeGreaterThan(4)
  })

  it('rears up over a pool, working alternate feet at the waterline, then lands',()=>{
    const p=newPose(), strikes:number[]=[]
    let dry=false,wet=false
    for (let i=0;i<=145;i++) {
      const t=1+i/60, move=play(games,t).moves[games.seed%4]
      stand(p,site,move,t,x=>x>7 ? -1 : 1,()=>.25,(_,y,__,side)=>{
        expect(y).toBe(.25)
        strikes.push(side)
      })
      expect(Object.values(p).every(n=>typeof n!=='number'||Number.isFinite(n))).toBe(true)
      if (p.wet) {
        expect(p.pitch).toBeGreaterThan(Math.PI/4)
        expect(p.y).toBe(.25)
        wet=true
      } else if (wet) dry=true
    }
    expect(dry).toBe(true)
    expect(strikes.length).toBeGreaterThan(2)
    expect(strikes.every((s,i)=>!i || s!==strikes[i-1])).toBe(true)
  })

  it('huddles and laughs after a chase and hands the pebble to a different runner',()=>{
    const chase=play(games,2), huddle=play(games,chaseSeconds+1.8)
    expect(chase.moves.every(m=>m.speed>0)).toBe(true)
    expect(huddle.joy && huddle.sound>0).toBe(true)
    expect(huddle.moves.every(m=>Math.hypot(m.u,m.v)<1)).toBe(true)
    expect(play(games,tagRound+2).runner).not.toBe(chase.runner)
    expect(play(games,2)).toEqual(chase)
  })

  it('scatters the rack on impact and resets it before the next bowl',()=>{
    const rack=play(games,courtStart+1).pins.slice(1)
    const scattered=Array.from({length:12},(_,i)=>play(games,period*i+courtStart+2.6).pins.slice(1))
      .find(pins=>pins.some(p=>p.hit>=0))!
    // A pin lying flat still occupies the full length of its body.
    for(const [i,a] of scattered.entries()) for(const b of scattered.slice(i+1)) {
      let nearest=Infinity
      for(const x of [-.079,0,.079]) for(const z of [-.079,0,.079]) {
        const du=a.u-b.u+x*a.fall*Math.cos(a.yaw)-z*b.fall*Math.cos(b.yaw)
        const dv=a.v-b.v-x*a.fall*Math.sin(a.yaw)+z*b.fall*Math.sin(b.yaw)
        nearest=Math.min(nearest,Math.hypot(du,dv))
      }
      expect(nearest).toBeGreaterThan(.15)
    }
    expect(scattered.some((p,i)=>p.hit>=0 && p.v!==rack[i].v)).toBe(true)
    expect(play(games,period+courtStart+1).pins.slice(1)).toEqual(rack)
  })

  it('leans into slower turns and changes pitch continuously on a straight bank',()=>{
    expect(pace(0).speed).toBeLessThan(pace(chaseSeconds/16).speed)
    expect(play(games,1+chaseSeconds/4).moves.some(m=>Math.abs(m.lean??0)>.05)).toBe(true)
    const p=newPose(), move=play(games,2).moves[0]
    Object.assign(move,{heading:0,v:0,speed:20})
    for (const hz of [20,30,60]) {
      let pitch=0
      for (let i=0;i<=hz;i++) {
        move.u=i/hz*20-10
        stand(p,site,move,i/hz,x=>Math.abs(x)-2,()=>0)
        expect(Math.abs(p.pitch-pitch)).toBeLessThan(.55)
        pitch=p.pitch
      }
    }
  })

  it('varies rolls by cycle, including a gutter, a strike and a spare',()=>{
    const outcomes=new Set<string>()
    for(let i=0;i<24;i++) {
      const count=(t:number)=>play(games,i*period+courtStart+t).pins.slice(1).filter(p=>!p.removed && p.hit<0).length
      const left=count(3.4)
      if (!left) outcomes.add('strike')
      else if (left===6) outcomes.add('gutter')
      else if (!count(8.4)) outcomes.add('spare')
    }
    expect([...outcomes]).toEqual(expect.arrayContaining(['strike','spare','gutter']))
    const throws=Array.from({length:4},(_,i)=>play(games,tossStart+i*3+2))
    const wide=throws.find(m=>m.miss)!
    expect(wide.joy).toBe(false)
    expect(Math.abs(toss(1.6,wide.side,wide.miss).v-2)).toBeGreaterThan(.27)
    expect(throws.some(m=>m.joy)).toBe(true)
  })

  it('lobs both directions, clearing the board before dropping through the hole',()=>{
    for (const side of [-1,1]) {
      const start=toss(0,side), top=toss(.525,side), end=toss(1.25,side)
      expect(start.u*end.u).toBeLessThan(0)
      expect(top.height).toBeGreaterThan(Math.max(start.height,end.height))
      expect(end.height).toBeLessThan(toss(1.05,side).height)
    }
  })

  it('keeps players clear of occupied squares while placing the next stone',()=>{
    for (let cycle=0;cycle<8;cycle++) {
      const book=games.books[cycle]
      for (let turn=0;turn<book.turns.length;turn++) {
        const time=period*cycle+gridStart+(turn+.63)*1.62
        const player=play(games,time).moves[turn%2]
        if (player.hop>.12) continue
        for (const token of book.turns.slice(0,turn)) {
          const cell=square(token)
          expect(Math.hypot(cell.u-player.u,cell.v-player.v)).toBeGreaterThan(.22)
        }
      }
    }
  })

  it('alternates legal moves until the first winning line or a filled board',()=>{
    expect(winner([1,0,0,0,1,0,0,0,1])).toBe(1)
    expect(winner([0,2,0,0,2,0,0,2,0])).toBe(2)
    for (let seed=0;seed<32;seed++) {
      const {turns,result}=matchbook(seed*173)
      const board=Array(9).fill(0)
      turns.forEach((cell,i)=>{
        expect(winner(board)).toBe(0)
        expect(board[cell]).toBe(0)
        board[cell]=1+i%2
      })
      expect(winner(board)).toBe(result)
      if (!result) expect(turns).toHaveLength(9)
    }
  })
})
