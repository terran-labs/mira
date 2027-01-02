import * as T from 'three/webgpu'
import { animalShader } from '../lib/animalShader'
import { wrapDistance } from '../../shared/wrap'
import { sunSpatialScale } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { flashSwitches } from '../../src/core/flashSwitches'
import { setVehicleDeflector, setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { harness } from '../vehicles2/harness'
import { period, gridStart, courtStart, circuitStart, runStart, chaseSeconds, restStart, pace } from '../../src/world/creatures/drylandFauna/lizards/games'
import { hammockSteps } from '../../src/world/creatures/drylandFauna/lizards/hammocks'
import { court, courtMaterials } from '../../src/world/creatures/drylandFauna/lizards/court'
import { revs, footprints, inspect, makeRoom, stride, visitor, topSpeed } from '../../src/world/creatures/drylandFauna/lizards/traffic'
import { world } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { wildlifeHorn } from '../../src/world/creatureSounds'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'
import { sunDayLength } from '../../src/world/sky/dayParams'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { drain } from '../../src/core/sliced'
import type { Game, System } from '../../src/core/Game'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { slabObstacles } from '../../src/world/creatures/drylandFauna/lizards/slab'
import { meetThrough, meetView } from '../../src/world/creatures/meet'
import { slabPlan } from '../../src/world/creatures/drylandFauna/lizards/slabPlan'
import { square, matchbook, winner, contact, turnSeconds } from '../../src/world/creatures/drylandFauna/lizards/board'
import { play, schedule, warmUp } from '../../src/world/creatures/drylandFauna/lizards/games'
import { paddleStands } from '../../src/world/creatures/drylandFauna/lizards/grove'
import { territories } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import { angleDiff, lap, track, newPose, stand, type Move } from '../../src/world/creatures/drylandFauna/lizards/motion'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { hash2 } from '../../src/world/terrain/noise'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'
import { LONG_SWEEPS } from '../longSweeps'

// A steering or pickup check must not accidentally watch a sleeping family.
beforeEach(()=>{
  const hour=sunTimeOfDay.value,day=sunDayLength.value,scale=sunSpatialScale.value
  sunSpatialScale.value=0
  sunTimeOfDay.value=9
  sunDayLength.value=0
  return ()=>{ sunDayLength.value=day; sunTimeOfDay.value=hour; sunSpatialScale.value=scale }
})

const games=schedule(5)
const site={x:0,y:1,z:0,dx:1,dz:0,seed:5,shore:true}

describe('Desert lizards',()=>{
  it('updates the weave when a sleeper settles or leaves, and holds it when paused',()=>{
    const slings=drain(hammockSteps(games.rock,false,true))
    const position=slings.geometry.getAttribute('position') as T.BufferAttribute
    try {
      const empty=position.version
      slings.settle([1,0,0,1])
      const asleep=position.version
      expect(asleep).toBeGreaterThan(empty)
      slings.settle([1,0,0,1])
      expect(position.version).toBe(asleep)
      slings.settle()
      expect(position.version).toBeGreaterThan(asleep)
    } finally { slings.geometry.dispose() }
  })

  it.each([false,true])('keeps the drawn knots under load at the foot holds, mobile %s',mobile=>{
    const sling=drain(hammockSteps(games.rock,true,mobile))
    const pos=sling.geometry.getAttribute('position')
    const point=new T.Vector3(), target=new T.Vector3()
    try {
      for(const side of [-1,1]) {
        const grips={leftPull:Number(side<0),rightPull:Number(side>0)}
        sling.settle(undefined,games.rock.beds.map(()=>({grips})))
        for(const {cord} of games.rock.beds) for(let i=1;i<cord.count;i++) {
          const k=cord.strand(side,i/cord.count)
          target.set(k.u,k.h-k.give,k.v)
          const back=.0125*Math.sin(cord.pitch)
          target.x-=back*Math.cos(cord.heading)
          target.z-=back*Math.sin(cord.heading)
          target.y+=.0125*Math.cos(cord.pitch)
          let miss=Infinity
          for(let n=0;n<pos.count;n++) miss=Math.min(miss,point.fromBufferAttribute(pos,n).distanceToSquared(target))
          expect(Math.sqrt(miss)).toBeLessThan(.001)
        }
      }
    } finally { sling.geometry.dispose() }
  })

  it('settles four separate beds at night, wakes with a stretch and seeks shade in a fixed noon',()=>{
    const previous=[sunTimeOfDay.value,sunDayLength.value]
    const home=schedule(site.seed,site,1024)
    try {
      sunDayLength.value=0
      sunTimeOfDay.value=0
      for (const t of [10,runStart+2,courtStart+2,1746090423]) {
        const night=play(home,t)
        expect(night.beds).toEqual([1,1,1,1])
        for(const [i,m] of night.moves.entries()) {
          const bed=home.rock.beds[i]
          expect([m.u,m.v,m.h,m.curl]).toEqual([bed.u,bed.v,bed.h-bed.sag+.009,1])
        }
        expect(home.canSurf(Math.floor(t/period))).toBe(false)
      }
      for (const hour of [9,11,12,13]) {
        sunTimeOfDay.value=hour
        const day=play(home,50)
        expect(new Set(day.moves.map(m=>m.u+','+m.v)).size).toBe(4)
        const lit=day.moves.filter(m=>home.rock.lit(m,day.light))
        if (hour===12) {
          expect(lit.length).toBeGreaterThanOrEqual(2)
          for (const side of [-1,1]) expect(lit.some(m=>m.u>0 && side*m.v>0)).toBe(true)
        } else expect(lit.length).toBe(Math.min(4,home.rock.spots.filter(p=>home.rock.lit(p,day.light)).length))
        expect(day.beds).toEqual([0,0,0,0])
      }
      sunDayLength.value=1200
      const anchor=1200*1500000
      const local=home.sun(anchor)
      const dawn=anchor-local.up
      const early=play(home,dawn+2)
      expect(early.moves.some(m=>m.stretch && m.stretch>.7)).toBe(true)
      expect(play(home,dawn+23).beds).toEqual([0,0,0,0])
    } finally {
      sunDayLength.value=previous[1]
      sunTimeOfDay.value=previous[0]
    }
  })

  it.each([558900,856324,540219])('finds a pond for every home on Desert seed %i',seed=>{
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
      const {fans}=drain(paddleStands({data,sampler,stillWater,liquidHeightAt:stillWater},step.value))
      const nearest=(points:readonly {x:number;z:number}[])=>Math.min(...points.map(p=>wrapDistance(p.x,p.z,pad.x,pad.z,data.size)))
      console.info('Court survey',JSON.stringify({seed,maxMs,slices,sites,nearestFan:nearest(fans),nearestCourt:nearest(sites)}))
      expect(sites.length).toBeGreaterThan(0)
      for(const pond of sites) expect(pond.wet).toBeGreaterThan(0)
      break
    }
  })

  it.each([9,22])('has a lizard already on its rock or in bed when the cover opens at %i h',async hour=>{
    sunTimeOfDay.value=hour
    const data=sharedTerrain(907400,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    camera.position.set(0,1000,0)
    let cover!:System
    const game={scene,camera,worldInView:false,add:(s:System)=>{cover=s}} as unknown as Game
    const clock=period*4+122
    setDayClock(()=>clock)
    const system=drain(LIZARDS.create({data,sampler,stillWater,liquidHeightAt:stillWater,game}))
    try {
      const spot=system.whereabouts?.('desert-lizard',clock)
      if (!spot) throw Error('Family missing on the owner’s pond')
      await cover.warmCpuDuringBatch!(async()=>{})
      system.update(1)
      const home=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups[0]
      expect(home.bodies.done).toBe(true)
      expect(home.animals.some(({root}:{root:T.Group})=>root.visible &&
        root.position.distanceTo(new T.Vector3(spot.x,spot.y,spot.z))<.01)).toBe(true)
      if(hour===22) for(const {p} of home.animals) expect(p.curl).toBe(1)
      expect(system.whereabouts?.('desert-lizard:4',clock)).toBeUndefined()
    } finally { system.dispose(); setDayClock(()=>Date.now()/1000) }
  })

  // Seed 2 has the high ridge behind the opposite home from the two public worlds.
  it.each([[907400,1],[558900,1],[2,0]])('opens the same unobstructed bunks at 22 regardless of the surf schedule on %i',async(seed,bank)=>{
    const data=sharedTerrain(seed,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const before=flashSwitches.meet
    flashSwitches.meet='desert-lizard'
    vi.stubGlobal('location',new URL('https://mira.cc/?meet=desert-lizard&time=22'))
    try {
      for (const clock of [period*4+10,period*4+122]) {
        setDayClock(()=>clock)
        sunTimeOfDay.value=9
        const scene=new T.Scene(),camera=new T.PerspectiveCamera()
        let cover!:System
        const game={scene,camera,worldInView:false,add:(s:System)=>{cover=s}} as unknown as Game
        const system=drain(LIZARDS.create({data,sampler,stillWater,liquidHeightAt:stillWater,game}))
        try {
          await cover.warmCpuDuringBatch!(async()=>{})
          sunTimeOfDay.value=22
          system.update(clock)
          const homes=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups
          const open=homes.find((g:{site:{slot:number}})=>g.site.slot===bank)
          expect(open.bodies.done).toBe(true)
          const subject=system.whereabouts?.('desert-lizard',clock)
          const original=subject?.about?.().view
          expect(original?.entry).toEqual(open.site.approach)
          if (!original || !subject || seed===2) continue
          const bodies=[subject,...(subject.herd??[])]
          const ground={heightAt:sampler.heightAt.bind(sampler),liquidHeightAt:stillWater,
            lavaAt:()=>false,upAt:()=>1,size:data.size}
          const {site}=open, {beds}=slabPlan(site)
          for (const aspect of [390/844,1080/2090,.4]) {
            camera.aspect=aspect
            const view=system.whereabouts!('desert-lizard',clock)!.about!().view!
            const before=meetView(original,bodies,ground,aspect)?.pose
            const eye=meetView(view,bodies,ground,aspect)?.pose
            if (!before || !eye) throw Error('Missing night view')
            const spans=(pose:NonNullable<typeof eye>)=>beds.map(b=>b.anchors.map(a=>{
              const p=world(site,a.u,a.v)
              return meetThrough(pose,p.x,site.y+a.h,p.z,aspect,data.size)
            }))
            const prior=spans(before),after=spans(eye)
            const width=(ends:typeof prior[number])=>Math.abs(ends[0].at-ends[1].at)
            const whole=(ends:typeof prior[number])=>ends.every(p=>p.ahead>0 && p.at>0 && p.at<1 && p.up>0 && p.up<1)
            const count=after.filter(whole).length
            expect([2,4]).toContain(count)
            after.forEach((ends,i)=>{
              if (!whole(ends)) {
                expect(ends.every(p=>p.at<0)||ends.every(p=>p.at>1)).toBe(true)
                return
              }
              if (count===2) {
                expect(beds[i].v*site.approach.side).toBeGreaterThan(0)
                expect(width(ends)).toBeGreaterThan(width(prior[i]))
              } else if (whole(prior[i])) expect(width(ends)).toBeGreaterThanOrEqual(width(prior[i]))
            })
          }
        } finally { system.dispose() }
      }
    } finally {
      vi.unstubAllGlobals()
      flashSwitches.meet=before
      setDayClock(()=>Date.now()/1000)
    }
  })

  it('opens with every sleeper in its own hammock when the link sets night after warmup',async()=>{
    let clock=period*4+122
    setDayClock(()=>clock)
    try {
      for (const seed of [907400,558900]) {
        const data=sharedTerrain(seed,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
        const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
        const scene=new T.Scene(),camera=new T.PerspectiveCamera()
        let cover!:System
        const entry={scene,camera,worldInView:false,add:(s:System)=>{cover=s}}
        const system=drain(LIZARDS.create({data,sampler,stillWater,liquidHeightAt:stillWater,game:entry as unknown as Game}))
        try {
          const homes=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups
          expect(homes).toHaveLength(2)
          for (const home of homes) {
            const {site,animals,games}=home
            camera.position.set(site.x,site.y+2,site.z)
            entry.worldInView=false
            sunTimeOfDay.value=12
            await cover.warmCpuDuringBatch!(async()=>{})
            system.update(clock+=1/60)
            sunTimeOfDay.value=22
            // The last hour change can also be the last thing the cover does.
            if (site.slot===0) system.update(clock+=1/60)
            entry.worldInView=true
            system.update(clock+=1/60)
            expect(animals).toHaveLength(4)
            for (const {self,root} of animals) {
              const bed=games.rock.beds[self.id], {x,z}=world(site,bed.u,bed.v)
              const centre=new T.Vector3(x,site.y+bed.h-bed.sag,z)
              expect(root.visible).toBe(true)
              expect(root.position.distanceTo(centre),seed+' home '+site.slot+' '+self.coat.name).toBeLessThan(.05)
            }
          }
        } finally { system.dispose() }
      }
    } finally { setDayClock(()=>Date.now()/1000) }
  })

  it('walks to the holds and climbs when the sky slider jumps from noon to night in view',()=>{
    const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const scene=new T.Scene(),camera=new T.PerspectiveCamera()
    const entry={scene,camera,worldInView:true}
    let clock=period*4+122
    setDayClock(()=>clock)
    const system=drain(LIZARDS.create({data,sampler,stillWater,liquidHeightAt:stillWater,game:entry as unknown as Game}))
    try {
      const homes=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups
      expect(homes).toHaveLength(2)
      for(const {site,animals,games} of homes) {
        camera.position.set(site.x,site.y+2,site.z)
        sunTimeOfDay.value=12
        clock=(Math.floor(clock/period)+1)*period+122
        system.update(clock)
        const last=animals.map(({root}:{root:T.Group})=>root.position.clone())
        const climbed=new Set<number>()
        let biggest=0
        sunTimeOfDay.value=22
        for(let frame=1;frame<=30*24;frame++) {
          system.update(clock+=1/30)
          for (const {root,self,drawn} of animals) {
            if (!root.visible) throw Error('Lost a sleeper during the climb')
            const prev=last[self.id]
            biggest=Math.max(biggest,prev.distanceTo(root.position))
            prev.copy(root.position)
            if(drawn.stage==='climb') climbed.add(self.id)
          }
        }
        console.info('Bedtime on deck',site.slot,'largest step at 30 Hz',biggest,'climbers',climbed.size)
        expect(biggest).toBeLessThanOrEqual(topSpeed/30+.001)
        expect(climbed.size).toBe(4)
        for(const {self,root} of animals) {
          const bed=games.rock.beds[self.id], {x,z}=world(site,bed.u,bed.v)
          expect(root.position.distanceTo(new T.Vector3(x,site.y+bed.h-bed.sag,z))).toBeLessThan(.05)
        }
      }
    } finally {system.dispose();setDayClock(()=>Date.now()/1000)}
  })

  it('prepares distant lizards once and brings their rock and colliders in together',async()=>{
    await initPhysics()
    const data=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const before=flashSwitches.meet
    const programs=[
      'Paddle fan','Paddle fan veins','Loose sand at the lip of a leaf track',
      'Lizard sandstone ledge','Lizard hammock weave','Lizard court pieces','Lizard court sand and scratches',
      'Basilisk scales','Basilisk cornea',
    ]
    const names=(meshes:T.Mesh[])=>meshes.map(m=>(m.material as T.Material).name)
    try {
      for (const visit of ['late','far','desert-lizard','lizard-surf','reload','camera','near reload','near camera','serial WebGL']) {
        flashSwitches.meet=visit==='desert-lizard' || visit==='lizard-surf' ? visit : undefined
        const {world}=harness(9.81,false)
        const scene=new T.Scene(),camera=new T.PerspectiveCamera(70,1)
        const pad=data.layout.spawns[0]
        camera.position.set(pad.x,100,pad.z)
        const car={id:1,x:pad.x,y:100,z:pad.z,radius:2}
        setWorldPeople(()=>[car])
        let cover!:System,springs=false
        const pending:{meshes:T.Mesh[];ready:()=>void}[]=[]
        const entry={world,scene,camera,worldInView:false,isPaused:false,add:(s:System)=>{cover=s},
          backend:visit==='serial WebGL'?'webgl':'webgpu',renderer:{backend:{}},
          warmHiddenMeshes(meshes:T.Mesh[],ready:()=>void) {
            pending.push({meshes,ready})
            return ()=>{pending.pop()}
          }}
        const system=drain(LIZARDS.create({data,sampler,stillWater,liquidHeightAt:stillWater,game:entry as unknown as Game,
          desertSprings:()=>{springs=true;return ()=>{springs=false}}}))
        try {
          const top=scene.getObjectByName('Desert Lizards')!
          const {groups}=top.userData.fauna, {site}=groups[0]
          // The car or eye can move after planning but before the cover draws.
          // At 70 degrees the court is visible at 145 m. At 199 m it only gets queue priority.
          if (visit==='reload') Object.assign(car,{x:site.x+199,y:site.y,z:site.z})
          if (visit==='camera') camera.position.set(site.x,site.y+2,site.z+199)
          if (visit==='near reload') Object.assign(car,{x:site.x+145,y:site.y,z:site.z})
          if (visit==='near camera') camera.position.set(site.x,site.y+2,site.z+145)
          const covered=[...cover.precompileMeshes!()]
          await cover.warmCpuDuringBatch!(async()=>{})
          system.update(.01)
          expect(pending).toHaveLength(0)
          if (visit!=='far') cover.queueLateShaders!((meshes,ready,reach)=>{
            // A stationary visit at the public pad must keep the first second quiet.
            expect(reach!(camera.position,meshes[0])).toBeGreaterThan(0)
            return entry.warmHiddenMeshes(meshes,ready!)
          })
          const deferred=visit==='late' || visit==='reload' || visit==='camera'
          if (visit!=='far' && !deferred) {
            expect(pending).toHaveLength(0)
            expect(names(covered),visit).toEqual(expect.arrayContaining(programs))
            expect(world.colliders.len()).toBeGreaterThan(0)
            expect(springs).toBe(true)
            if (visit!=='serial WebGL') expect(groups[0].bodies.done || groups[1].bodies.done,visit).toBe(true)
            continue
          }
          function hidden() {
            const drawn:T.Mesh[]=[]
            scene.traverseVisible(o=>{if(o instanceof T.Mesh) drawn.push(o)})
            expect(names(drawn)).toEqual([])
            expect(slabObstacles(data)).toBeUndefined()
            expect(world.colliders.len()).toBe(0)
            expect(springs).toBe(false)
          }
          expect(names(covered)).toEqual([])
          expect(groups[0].bodies.done).toBe(false)
          hidden()
          expect(pending).toHaveLength(deferred ? 1 : 0)
          entry.worldInView=true
          system.update(.02)
          expect(pending).toHaveLength(1)
          expect(names(pending[0].meshes)).toEqual(expect.arrayContaining(programs))
          // Finish the models first. Driving there cannot bypass the GPU queue.
          const staged=pending[0].meshes.map(animalShader)
          expect(pending[0].meshes.some(m=>m.name==='creature-zorb-shield')).toBe(true)
          for (const g of groups) g.bodies.now()
          const finished=new Set<string>()
          const pieces=new Set<string>()
          top.traverse(o=>{
            if (!(o instanceof T.Mesh) || pending[0].meshes.includes(o)) return
            const name=(o.material as T.Material).name
            if (!programs.includes(name)) return
            expect(staged,o.name).toContainEqual(animalShader(o))
            if (name==='Lizard court pieces' && o instanceof T.InstancedMesh) {
              pieces.add(o.name)
              for (const key of ['lodFade','courtRoughness'])
                expect(o.geometry.getAttribute(key).count,o.name).toBeGreaterThanOrEqual(o.instanceMatrix.count)
            }
            finished.add(name)
          })
          expect(finished).toContain('Basilisk scales')
          expect(finished).toContain('Lizard sandstone ledge')
          expect(pieces).toContain('Dry twigs')
          expect(pieces).toContain('Court pebbles')
          camera.position.set(site.x,site.y+2,site.z+8)
          Object.assign(car,{x:site.x,y:site.y,z:site.z+8})
          system.update(.04)
          hidden()
          car.z=site.z
          pending[0].ready()
          system.update(.06)
          hidden()
          car.z+=8
          system.update(.08)
          expect(groups[0].arena.group.visible && top.visible).toBe(true)
          expect(slabObstacles(data)?.length).toBeGreaterThan(0)
          expect(world.colliders.len()).toBeGreaterThan(0)
          expect(springs).toBe(true)
          const rock=pending[0].meshes.find(m=>(m.material as T.Material).name==='Lizard sandstone ledge')!
          const surface=[...groups[0].arena.warm()].find(m=>m.visible && m.material===rock.material)!
          const fade=()=>surface.geometry.getAttribute('lodFade').getX(0)
          expect(fade()).toBeGreaterThan(0)
          expect(fade()).toBeLessThan(1)
          for (let i=1;i<=20;i++) system.update(.08+i/10)
          expect(fade()).toBe(1)
          expect(pending).toHaveLength(1)
        } finally {
          system.dispose()
          expect(pending).toHaveLength(0)
          expect(world.colliders.len()).toBe(0)
          expect(springs).toBe(false)
          world.free()
        }
      }
    } finally { flashSwitches.meet=before; setWorldPeople(()=>[]) }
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
    expect(sites.every(s=>s.shore)).toBe(true)
    expect(new Set(sites.map(s=>s.slot)).size).toBe(sites.length)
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
      const sizes=animals.map((a:{root:T.Group})=>a.root.scale.x)
      expect(new Set(sizes).size).toBe(4)
      for (const {root,bounds,self} of animals) {
        expect(root.scale.x).toBe(self.coat.size)
        expect(bounds.rx/root.scale.x).toBeCloseTo(animals[0].bounds.rx/sizes[0])
      }
      const batch=top.userData.fauna.groups[0].batch
      console.info('Lizard batch',JSON.stringify({profile,bones:batch.bones,triangles:batch.triangles}))
      wildlifeHorn(sites[0])
      clock+=.8
      h.update(.8)
      expect(animals[0].p.tilt).toBeGreaterThan(.16)
      const height=(name:string)=>root.getObjectByName(name).getWorldPosition(new T.Vector3()).y-root.position.y
      root.visible=true
      // The steps need different silhouettes even with the same clock
      // for breathing. No head bob can substitute for moving the hips.
      function outline(t:number) {
        const p=newPose()
        stand(p,site,warmUp(games.rest(50,0),t,0),0,()=>1,()=>-1)
        rig.pose(p)
        scene.updateMatrixWorld(true)
        const toe=root.getObjectByName('left fore paw')!.getWorldPosition(new T.Vector3())
        root.worldToLocal(toe)
        return {head:height('head'),hips:height('hips'),paw:toe.x}
      }
      const low=outline(-1), long=outline(2), tall=outline(6), high=outline(11.5)
      expect(long.paw).toBeGreaterThan(low.paw)
      expect(long.hips).toBeGreaterThan(long.head)
      expect(tall.head).toBeGreaterThan(2*low.head)
      expect(high.hips).toBeGreaterThan(low.hips)
      expect(high.head).toBeGreaterThan(low.head)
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
      for(const [posIdx,[u,v,heading]] of [[10,3.6,.4],[0,0,1.1],[edge,0,-.74]].entries()) {
        const q=world(bank,u,v)
        const parked={id:1,...plan,...q,heading,y:Math.max(ctx.stillWater(q.x,q.z),sampler.heightAt(q.x,q.z))+.7}
        setWorldVehicles(()=>[parked])
        camera.position.set(q.x,parked.y+2,q.z+4)
        const c=Math.cos(heading),s=Math.sin(heading)
        // Check all three positions at the coarsest step (20 Hz, largest per-tick travel), plus 30 and 60 Hz at the water-edge spot.
        const rates = LONG_SWEEPS || posIdx === 2 ? [20,30,60] : [20]
        for (const hz of rates) {
          let least=Infinity
          for (let n=0;n<period*hz;n++) {
            clock+=1/hz
            system.update(clock)
            for (const {p} of group.animals) {
              const dx=p.x-q.x,dz=p.z-q.z, z=dx*s+dz*c
              least=Math.min(least,Math.max(Math.abs(dx*c-dz*s)-plan.beam,z-plan.tail,-z-plan.nose))
              if (p.speed>topSpeed) throw Error('parked guest caused a sprint')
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

  // One ordinary visit on each world. Both observers see the same room
  // time but have their own local-first vehicle order. A fresh family
  // joins in the middle of the follow with no earlier samples.
  it.each([558900,856324])('shares a five minute visit on Desert %i',async seed=>{
    await initPhysics()
    const bed=harness(), buggy=new MiraBuggy(bed.game,bed.terrain,new T.Vector3(0,1,0),0)
    const shape=buggy.standingPlan()
    const data=sharedTerrain(seed,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
    const sampler=new HeightSampler(data), {stillWater}=faunaGround(sampler,0)
    const ctx={data,sampler,stillWater,liquidHeightAt:stillWater}
    // Visit the family at home, while its neighbours are on the dune.
    const sites=drain(territories(ctx))
    const {slides}=drain(paddleStands(ctx,sites))
    const home=sites.find(s=>!slides.has(s))??sites[1]
    const hz=20, dt=1/hz
    let clock=0
    setDayClock(()=>clock)
    function car(id:number,u:number,v:number,speed=0) {
      const p=world(home,u,v)
      return {id,...shape,...p,y:sampler.heightAt(p.x,p.z)+.65,heading:-Math.atan2(home.dz,home.dx),
        // Coast the last metre. Holding the throttle at walking
        // speed would deliberately invite an extra pond run.
        vx:speed*home.dz,vz:-speed*home.dx,driving:speed>1}
    }
    const witness=car(2,-18,8)
    let driver=car(1,5.8,5), flipped=false
    const list=()=>flipped ? [witness,driver] : [driver,witness]
    setWorldPeople(list)
    setWorldVehicles(list)
    function observer() {
      const scene=new T.Scene(),camera=new T.PerspectiveCamera()
      camera.position.set(home.x,home.y+2,home.z+5)
      const game={scene,camera,isPaused:false}
      const system=drain(LIZARDS.create({...ctx,game:game as Game}))
      const group=scene.getObjectByName('Desert Lizards')!.userData.fauna.groups[home.slot??0]
      const animals:{p:ReturnType<typeof newPose>,root:T.Group}[]=group.animals
      return {system,animals,game}
    }
    const first=observer()
    flipped=true
    let second=observer()
    const points=first.animals.map(a=>a.root.position.clone())
    let intervals=0,cores=0,brush=0,fast=0,peak=0,disagree=0,group=0,following=0,rest=0
    const together=new Set<string>()
    try {
      for (let k=1;k<=300*hz;k++) {
        clock=k/hz
        const old=driver
        // Ease away from the marker, pass the court, park beside it and leave.
        const depart=clock>50, travel=depart ? 23 : 8, seconds=depart ? 12 : 8
        const f=Math.min(1,Math.max(0,(clock-(depart ? 50 : 8))/seconds))
        const speed=travel*6*f*(1-f)/seconds
        driver=car(1,5.8,(depart ? -3 : 5)-travel*f*f*(3-2*f),speed)
        flipped=false
        first.system.update(clock)
        flipped=true
        if (k===11*hz) { second.system.dispose(); second=observer() }
        second.system.update(clock)
        const friends:number[]=[]
        for (const [i,{root,p}] of first.animals.entries()) {
          const point=root.position,prev=points[i]
          const step=prev.distanceTo(point)
          peak=Math.max(peak,step)
          if (step>topSpeed*dt+.5) fast++
          if (clock>=12 && (point.distanceTo(second.animals[i].root.position)>1e-5 ||
            Math.abs(Math.sin((p.yaw-second.animals[i].p.yaw)/2))>1e-5)) disagree++
          // Relative sweep through each moving rectangle, including
          // both wheels. Ignore height, so even an overpass would count.
          for (const current of [driver,witness]) {
            const prior=current===driver ? old : witness
            const x=prev.x-prior.x,z=prev.z-prior.z
            const dx=point.x-current.x-x,dz=point.z-current.z-z
            const u=x*home.dx+z*home.dz,v=z*home.dx-x*home.dz
            const du=dx*home.dx+dz*home.dz,dv=dz*home.dx-dx*home.dz
            // The maximum of the four signed face distances is
            // piecewise linear. Its minimum is an end or a crossing.
            const a=[u-shape.beam,-u-shape.beam,v-shape.tail,-v-shape.nose]
            const b=[du,-du,dv,-dv]
            const gap=(f:number)=>Math.max(a[0]+b[0]*f,a[1]+b[1]*f,a[2]+b[2]*f,a[3]+b[3]*f)
            let min=Math.min(gap(0),gap(1))
            for(let r=0;r<4;r++) for(let j=0;j<r;j++) {
              const t=(a[j]-a[r])/(b[r]-b[j])
              if(t>0 && t<1) min=Math.min(min,gap(t))
            }
            if(min<.18*root.scale.x) cores++
            brush=Math.max(brush,.56*root.scale.x-min)
            intervals++
          }
          if (root.userData.visiting===driver.id && Math.hypot(p.x-driver.x,p.z-driver.z)<5) {
            friends.push(i)
            if (speed>.6 && (point.x-prev.x)*home.dz-(point.z-prev.z)*home.dx>.3*dt) following++
          }
          prev.copy(point)
        }
        if (friends.length>1) { group++; together.add(friends.join('+')) }
        if (clock>30 && clock<36 && !friends.length) rest++
      }
      console.info('Shared visit',JSON.stringify({seed,hz,intervals,cores,brush,peak,fast,disagree,
        together:[...together],group,following,rest,beam:shape.beam,nose:shape.nose,tail:shape.tail}))
      expect({cores,fast,disagree}).toEqual({cores:0,fast:0,disagree:0})
      expect(brush).toBeLessThanOrEqual(.25)
      expect(group).toBeGreaterThan(0)
      expect(following).toBeGreaterThan(0)
      expect(rest).toBeGreaterThan(0)
      first.game.isPaused=true
      clock+=1
      first.system.update(clock)
      first.animals.forEach(({root},i)=>expect(root.position).toEqual(points[i]))
    } finally {
      first.system.dispose()
      second.system.dispose()
      setWorldPeople(()=>[])
      setWorldVehicles(()=>[])
      setDayClock(()=>Date.now()/1000)
      buggy.dispose()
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
      const car={id:1,...world(home,0,-7.8),y:home.y+.7,beam:1.1,long:2.25,radius:2.5,
        heading:-Math.atan2(home.dz,home.dx)}
      const fast={...car,...world(home,0,-8),vx:17}
      const peaks:Record<string,number>={}
      let cycle=0
      for (const hz of [20,30,60]) for (const at of [courtStart+2,runStart+2,gridStart+4,12]) {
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

  it('topples the stacked stones with a roll and rebuilds only while a lizard is there',()=>{
    const materials=courtMaterials(false), arena=court(new T.Group(),site,()=>0,false,materials)
    const rocks=arena.group.getObjectByName('Court pebbles') as T.InstancedMesh
    const players=games.pack.map(()=>({root:new T.Group(),rig:{jaw:new T.Group()}}))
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
      const start=Array.from({length:12},(_,i)=>2*period*i+courtStart)
        .find(t=>play(games,t+8.9).pins[1].hit>=0)!
      arena.draw(play(games,start),players,false,[],start)
      const standing=height(.91,-2)
      arena.draw(play(games,start+8.9),players,false,[],start+8.9)
      expect(height(.91,-2)).toBeLessThan(standing)
      const m=play(games,start+12.3)
      expect(m.rebuild?.target).toBe(1)
      const carrier=m.moves[m.rebuild!.carrier]
      expect(Math.hypot(carrier.u-.91,carrier.v+2)).toBeLessThan(1.1)
      arena.draw(play(games,start+39),players,false,[],start+39)
      expect(height(.91,-2)).toBeCloseTo(standing)
    } finally {
      arena.dispose()
      materials.dispose()
    }
  })

  it('answers a sustained rev or a pull away once, never a tap, a pause or an absent car',()=>{
    const go=revs()
    const p={id:1,x:6,y:2,z:0,driving:true,vx:0}
    const sample=(t:number)=>go(t,footprints(site,[p],1024),[p],[p])
    expect(sample(0)).toBe(false)
    expect(sample(.4)).toBe(false)
    expect(sample(.4)).toBe(false)
    p.driving=false
    expect(sample(.7)).toBe(false)
    p.driving=true
    for (const t of [.8,1.2,1.55]) expect(sample(t)).toBe(false)
    expect(sample(1.61)).toBe(true)
    p.vx=5
    expect(sample(1.8)).toBe(false)
    p.vx=0
    expect(sample(45)).toBe(false)
    p.vx=4.5
    expect(sample(45.4)).toBe(true)
    p.x=35
    for(let i=0;i<20;i++) expect(sample(90+i*.1)).toBe(false)
  })

  it('chooses the same guest for a tied pair seen in opposite orders',()=>{
    const people=[{id:2,x:7,y:1,z:0},{id:1,x:-7,y:1,z:0}]
    const guest=()=>visitor(footprints(site,people,1024),people)?.id
    expect(guest()).toBe(1)
    people.reverse()
    expect(guest()).toBe(1)
  })

  it('keeps the scout on the same path after a reconnect as a second driver pulls closer',()=>{
    const secondCourt={...site,slot:1 as const}
    const dt=.05, shape={beam:1,long:2,y:1,z:0}
    let peak=0, error=0, turn=0
    function observer(reverse:boolean) {
      const plan=schedule(secondCourt.seed,secondCourt)
      let previous:Move|undefined
      return (frame:number)=>{
        // At ten seconds the second driver draws level, then stops just closer.
        const people=[{...shape,id:2,x:-10},
          {...shape,id:1,x:10-.5*Math.min(.6,frame*dt),vx:frame<12 ? -.5 : 0}]
        if (reverse) people.reverse()
        const hulls=footprints(secondCourt,people,1024),guest=visitor(hulls,people)!
        const match=play(plan,10+frame*dt), scout=match.curious[0]
        const visiting=inspect(plan,match,guest,scout,()=>true)
        if (frame===-20 || frame===40) expect(visiting).toBe(true)
        const move=match.moves[scout]
        makeRoom(move,hulls)
        if (previous) {
          // Check the destination itself before stride can hide a jump.
          peak=Math.max(peak,Math.hypot(move.u-previous.u,move.v-previous.v))
          stride(move,previous,dt,hulls,()=>0)
          peak=Math.max(peak,Math.hypot(move.u-previous.u,move.v-previous.v))
        }
        previous=move
        return {id:guest.id,move}
      }
    }
    const local=observer(false), fresh=observer(true)
    for (let frame=-20;frame<=40;frame++) {
      const a=local(frame)
      expect(a.id).toBe(frame<0 ? 2 : 1)
      if (frame<0) continue
      const b=fresh(frame)
      expect(b.id).toBe(a.id)
      if (frame*dt>=1) {
        error=Math.max(error,Math.hypot(a.move.u-b.move.u,a.move.v-b.move.v))
        turn=Math.max(turn,Math.abs(angleDiff(a.move.heading-b.move.heading)))
      }
    }
    console.info('Contested visit',JSON.stringify({dt,peak,error,turn}))
    expect(peak).toBeLessThanOrEqual(topSpeed*dt+1e-8)
    expect(error).toBeLessThan(1e-5)
    expect(turn).toBeLessThan(1e-5)
  })

  it('keeps its identity after a seek and changes company beyond the court',()=>{
    const roster=games.pack.map(a=>({coat:a.coat.name,size:a.coat.size,rock:a.rock,friend:a.friend,
      curiosity:a.curiosity,water:a.water,creativity:a.creativity,boldness:a.boldness}))
    console.info('Lizard roster',JSON.stringify(roster))
    expect(schedule(5).pack).toEqual(games.pack)
    expect(new Set(roster.map(r=>r.coat)).size).toBe(4)
    const starts=Array.from({length:8},(_,i)=>play(games,period*i+runStart+2))
    const companions=starts.map(m=>m.cast.map(i=>roster[i].coat))
    expect(new Set(companions.map(c=>c.join())).size).toBeGreaterThan(1)
    expect(play(games,runStart+2)).toEqual(starts[0])
    expect(starts.every(m=>m.moves.filter(a=>a.stage==='run').length<4)).toBe(true)
  })

  // A long scatter at the first home reached the sunny shoulder.
  // At the second, the path from a repaired sling crossed the bowler.
  it.each([[907400,0,0],[558900,1,15]] as const)('keeps the players clear of their neighbours during bowling on %i',(seed,slot,cycle)=>{
    const family=hash2(1389,1-slot,seed)
    const plan=schedule(family,{...site,seed:family,slot},undefined,slot===0 ? [] : undefined)
    let nearest=Infinity, carried=false
    for (let frame=0;frame<(restStart-courtStart)*30;frame++) {
      const m=play(plan,cycle*period+courtStart+frame/30)
      carried ||= !!m.rebuild
      for (const i of m.cast) for (const [j,q] of m.moves.entries()) {
        if (m.cast.includes(j)) continue
        const p=m.moves[i]
        nearest=Math.min(nearest,Math.hypot(p.u-q.u,p.v-q.v))
      }
    }
    expect(carried).toBe(true)
    expect(nearest).toBeGreaterThan(.22)
  })

  it.each([558900,907400])('keeps returning swimmers and the two players clear beside the game on %i',seed=>{
    const family=hash2(1389,0,seed)
    const plan=schedule(family,{...site,seed:family,slot:1},undefined,undefined,hash2(1389,1,seed))
    let closest=Infinity, overlap='', finds=0
    for(let cycle=0;cycle<16;cycle++) {
      const start=cycle*period
      for(let frame=-120;frame<(restStart+7-courtStart)*10;frame++) {
        const at=courtStart+frame/10, m=play(plan,start+at)
        if (m.fetch.some(Boolean)) finds++
        for (const [i,a] of m.moves.entries()) for(let j=0;j<i;j++) {
          const b=m.moves[j], y=(p:typeof a)=>p.h??plan.rock.topAt(p.u,p.v)??0
          const gap=Math.hypot(a.u-b.u,a.v-b.v,y(a)-y(b))
          if(gap>=closest) continue
          closest=gap
          overlap=JSON.stringify({cycle,at,i,j,a:[a.u,a.v,a.stage],b:[b.u,b.v,b.stage]})
        }
      }
    }
    expect(finds).toBeGreaterThan(0)
    expect(closest,overlap).toBeGreaterThan(.22)
  })

  it('keeps the second walker clear while the first crosses the ramp lip',()=>{
    const home=schedule(site.seed,site,1024)
    const {head,foot,width}=home.rock.ramp
    let shared=false, nearest=Infinity
    for (const start of [circuitStart,runStart]) for(let frame=-240;frame<480;frame++) {
      const onRamp=play(home,start+frame/20).moves.filter(p=>
        p.stage==='walk' && p.u>=head.u-.25 && p.u<=foot.u && Math.abs(p.v)<width/2)
      for(let i=1;i<onRamp.length;i++) {
        shared=true
        const a=onRamp[i-1],b=onRamp[i]
        nearest=Math.min(nearest,Math.hypot(a.u-b.u,a.v-b.v))
      }
    }
    expect(shared).toBe(true)
    expect(nearest).toBeGreaterThan(.22)
  })

  it('settles back on the rock before stretching even with a Buggy at the rim',()=>{
    const seed=hash2(1389,1,907400)
    const plan=schedule(seed,{...site,seed},1024,[],seed)
    const car={id:1,x:2.15,y:1,z:-5.85,beam:1,long:2}
    const guest=visitor(footprints(site,[car],1024),[car])!
    const m=play(plan,period+runStart-28)
    const rust=m.runner
    expect(m.curious).toContain(rust)
    const seat=m.moves[rust]
    const resting={...seat}
    expect(inspect(plan,m,guest,rust,()=>true)).toBe(false)
    expect(seat).toEqual(resting)
    expect(seat.rest).toBe(1)
  })

  it('rests between outings and always warms up before sprinting',()=>{
    let lying=0
    for (let t=0;t<period;t+=.5) lying+=play(games,t).moves.filter(m=>m.stage==='lie').length*.5
    expect(lying/(4*period)).toBeGreaterThan(.5)
    const who=play(games,runStart).runner
    const stages:string[]=[]
    for (let t=runStart-30;t<runStart+chaseSeconds+20;t+=.1) {
      const phase=play(games,t).moves[who].stage
      if (phase && stages.at(-1)!==phase) stages.push(phase)
    }
    expect(stages.slice(0,6)).toEqual(['lie','stretch','look','push','walk','run'])
    expect(stages.slice(-2)).toEqual(['cool','lie'])
    console.info('Rest and run',lying/(4*period),stages)
  })

  it('rears up over a pool, working alternate feet at the waterline, then lands',()=>{
    const p=newPose(), strikes:number[]=[]
    const begin=runStart
    let dry=false,wet=false
    for (let i=0;i<=chaseSeconds*60;i++) {
      const t=begin+i/60, match=play(games,t), move=match.moves[match.runner]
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

  it('scatters the rack on impact and resets it before the next bowl',()=>{
    const rack=play(games,courtStart-1).pins.slice(1)
    const scattered=Array.from({length:12},(_,i)=>play(games,period*i+courtStart+2.6).pins.slice(1))
      .find(pins=>pins.some(p=>p.hit>=0))!
    // A fallen stack still occupies the full length of its body.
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
    expect(play(games,period*2+courtStart-1).pins.slice(1)).toEqual(rack)
  })

  it('leans into slower turns and changes pitch continuously on a straight bank',()=>{
    expect(pace(0).speed).toBeLessThan(pace(chaseSeconds/16).speed)
    expect(play(games,runStart+chaseSeconds/4).moves.some(m=>Math.abs(m.lean??0)>.05)).toBe(true)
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
    for(let i=0;i<48;i+=2) {
      const count=(t:number)=>play(games,i*period+courtStart+t).pins.slice(1).filter(p=>!p.removed && p.hit<0).length
      const left=count(3.4)
      if (!left) outcomes.add('strike')
      else if (left===6) outcomes.add('gutter')
      else if (!count(8.4)) outcomes.add('spare')
    }
    expect([...outcomes]).toEqual(expect.arrayContaining(['strike','spare','gutter']))
  })

  it('keeps players clear of occupied squares while placing the next stone',()=>{
    for (let cycle=0;cycle<8;cycle++) {
      const book=games.books[cycle]
      for (let turn=0;turn<book.turns.length;turn++) {
        const time=period*(2*cycle+1)+gridStart+turn*turnSeconds+contact
        const move=play(games,time)
        const player=move.moves[move.cast[turn%2]]
        const cell=square(book.turns[turn])
        const reach=.338*games.pack[move.cast[turn%2]].coat.size
        expect(player.u+Math.cos(player.heading)*reach).toBeCloseTo(cell.u,4)
        expect(player.v+Math.sin(player.heading)*reach).toBeCloseTo(cell.v,4)
        for (const token of book.turns.slice(0,turn)) {
          const cell=square(token)
          expect(Math.hypot(cell.u-player.u,cell.v-player.v)).toBeGreaterThan(.22)
        }
      }
    }
  })

  it('lays down crossed twigs and pale stones at contact and leaves the result until the tail sweeps',()=>{
    const materials=courtMaterials(false), arena=court(new T.Group(),site,()=>0,false,materials)
    const stones=arena.group.getObjectByName('Court pebbles') as T.InstancedMesh
    const twigs=arena.group.getObjectByName('Dry twigs') as T.InstancedMesh
    const players=games.pack.map(()=>{
      const jaw=new T.Group()
      jaw.position.set(3,site.y+games.rock.deck+.2,0)
      return {root:new T.Group(),rig:{jaw}}
    })
    const matrix=new T.Matrix4()
    function view(t:number) {
      const m=play(games,t+period)
      arena.draw(m,players,false,[],t)
      const seen:number[]=[]
      for (const mesh of [stones,twigs]) for (let i=0;i<mesh.count;i++) {
        mesh.getMatrixAt(i,matrix)
        const x=matrix.elements[12],z=matrix.elements[14],h=matrix.elements[13]-games.rock.deck
        if (Math.abs(x)>.55 || Math.abs(z)>.55 || h<0 || h>.07) continue
        const cell=4+Math.round(x/.4)+3*Math.round(z/.4)
        const centre=square(cell)
        if (Math.hypot(x-centre.u,z-centre.v)<.08) seen[cell]=mesh===twigs ? 1 : 2
      }
      return Array.from({length:9},(_,i)=>seen[i]??0)
    }
    try {
      const book=games.books[0],board=Array(9).fill(0)
      for (const [i,cell] of book.turns.entries()) {
        const t=gridStart+i*turnSeconds+contact
        expect(view(t-.04)).toEqual(board)
        board[cell]=1+i%2
        expect(view(t+.35)).toEqual(board)
      }
      expect(view(restStart-2.1)).toEqual(board)
      expect(view(restStart+.1)).toEqual(Array(9).fill(0))
      console.info('Game on sand',JSON.stringify({book,board,players:play(games,period+gridStart).cast}))
    } finally { arena.dispose(); materials.dispose() }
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
