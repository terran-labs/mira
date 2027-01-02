import { expect, it, vi } from 'vitest'
import { roomSeconds } from '../../src/core/clock'
import type { System } from '../../src/core/Game'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { setWorldPeople } from '../../src/world/people'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { creatureFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { meetReply, meetThrough } from '../../src/world/creatures/meet'
import { harvestmanSteps } from '../../src/world/creatures/harvestman'
import { crossingClock, openingPlaces } from '../../src/world/creatures/harvestman/day'
import { coatSteps } from '../../src/world/creatures/harvestman/coat'
import { Mesh, PerspectiveCamera, Scene, MeshStandardMaterial, SkinnedMesh, Vector3, type BufferGeometry, type Material, type Object3D } from 'three/webgpu'
import { wrapDistance } from '../../shared/wrap'
import { animalGround } from '../../tools/lib/plantGround'
import { drain } from '../../src/core/sliced'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel, seaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { worldGrottoDensity, worldGrottoSeed, worldGrottos, buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { canopySpace } from '../../src/world/terrain/plantOrder'
import { mirePlants,mireWater } from '../../src/world/terrain/mireFlora/planting'
import { nearEnclosurePlan } from '../../src/world/terrain/caves/enclosurePlan'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { Arrival } from '../../src/world/creatures/arrival'
import { laidBedSteps } from '../../src/world/creatures/waft/plant'
import { poolSteps } from '../../src/world/creatures/mireFauna/manateeSite'
import { lilyPools } from '../../src/world/creatures/mireFauna/waterLife/pool'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { along, crossingSteps, INSIDE } from '../../src/world/creatures/harvestman/site'
import { crossingFloor } from '../../src/world/creatures/harvestman/floor'
import { coat } from '../../src/world/creatures/harvestman/coat'
import { walkingStudy } from '../../src/world/creatures/harvestman/walk'
import { sharedTerrain } from './sharedTerrain'
import { openGround } from '../build/homeGround'

function bank(seed:number) {
  applyPlanet('swamp',seed,{nameSeed:1,resetWorld:true,fresh:true})
  snapSeaLevel()
  const data=openGround(sharedTerrain(seed,currentTerrainSettings()))
  const sampler=new HeightSampler(data), liquid=mireWater(sampler), normal=new Vector3()
  const height=(x:number,z:number)=>sampler.heightAt(x,z)
  const wet=(x:number,z:number)=>height(x,z)<=liquid(x,z)
  const grottos=buildGrottoLayout(data,height,(x,z)=>1-sampler.normalAt(x,z,normal).y,liquid,wet,
    Math.round(worldGrottos.value),worldGrottoSeed.value,worldGrottoDensity.value,canopySpace(data,seaLevel(),{sampler,liquid,wet}))
  const grove={waterAt:liquid,...mirePlants(sampler,liquid,grottos),grottos}
  const clear=animalGround(data),arrival=new Arrival(data,sampler,clear)
  const ctx={data,sampler,arrival,clear,liquidHeightAt:liquid,grove,asMade:{grove},
    game:{} as WorldFaunaContext['game'],garden:{layout:()=>grottos,tend(){},lantern(){},plantGarden:()=>true}} as WorldFaunaContext
  const garden=drain(laidBedSteps(ctx)),pool=drain(poolSteps(ctx,garden)),lilies=drain(lilyPools(ctx))
  const home=drain(crossingSteps(ctx,{garden,pool,lilies}))
  if (!home) throw Error('No dry harvestman bank beside the Mire')
  return {ctx,home,others:{garden,pool,lilies}}
}

it.each([562949,373048])('keeps every skin clear of the spire, roots, ground and walls on Mire %i',seed=>{
  const {ctx,home}=bank(seed), {sampler,data}=ctx
  const surface=crossingFloor(home,sampler)
  const solid=structuralOccupancy(data)
  const range=wrapDistance(home.x,home.z,home.parking.x,home.parking.z,data.size)
  expect(range).toBeGreaterThanOrEqual(8-1e-6)
  expect(range).toBeLessThanOrEqual(15+1e-6)
  expect(home.seats).toHaveLength(3)
  expect(home.crest).toBeGreaterThanOrEqual(.2)
  expect(home.crest).toBeLessThanOrEqual(.25)
  expect(home.clearance).toBeGreaterThan(0)
  expect(nearEnclosurePlan(data,home.x,home.z,8)).toBe(false)
  const v=new Vector3(), tree=home.tree
  let tested=0, worst=Infinity, wall=Infinity, reach=0, tap=0, miss=0, low=''
  for (const [index,seat] of home.seats.entries()) {
    const stand=index!==0
    const walker=walkingStudy(4,surface.forSeat(seat),undefined,stand?'seat':'path')
    const mesh=coat(walker,0)
    const c=seat.scale*Math.cos(seat.facing),s=seat.scale*Math.sin(seat.facing)
    let blocked=0
    try {
      const frames=stand?0:Math.ceil(walker.duration*8)
      for(let k=0;k<=frames+4;k++) {
        const p=walker.at(k>frames?0:k/8,stand,Math.max(0,(k-frames)/4))
        miss=Math.max(miss,walker.residual)
        blocked+=walker.blockedLegs
        const centre=along(home,seat.x+p.x*c,seat.z+p.x*s)
        expect(ctx.clear!(centre.x,centre.z,1.91*seat.scale)).toBe(true)
        expect(solid.overlaps(centre.x,centre.z,1.91*seat.scale)).toBe(false)
        if(!stand)for(const j of walker.probes) {
          const f=p.feet[j]
          if(Math.abs(f.z-INSIDE)<.08 && Math.abs(f.x)<.18) tap++
        }
        for(let j=0;j<mesh.geometry.attributes.position.count;j++){
          mesh.getVertexPosition(j,v).applyMatrix4(mesh.matrixWorld)
          const x=seat.x+c*v.x-s*v.z,z=seat.z+s*v.x+c*v.z,y=v.y*seat.scale
          const gap=y-surface.floor(x,z)
          if(gap<worst){ worst=gap; low=[index,k/8,j,x,z,y].join(',') }
          reach=Math.max(reach,Math.hypot(v.x-p.x,v.z-p.z))
          // Maximal trunk radius including its raised ribs and bent axis.
          const t=Math.min(1,Math.max(0,((y+surface.offset-tree.y)/tree.scale+.18)/6.9))
          const trunk=tree.scale*(1.19*(.48+.77*(1-t)**6+.45*t**5)+.55*Math.sin(t*Math.PI))
          const dx=home.x-tree.x+x*home.dx-z*home.dz,dz=home.z-tree.z+x*home.dz+z*home.dx
          wall=Math.min(wall,Math.hypot(dx,dz)-trunk)
          tested++
        }
      }
      console.log('CONTACT',JSON.stringify({seed,index,blocked,worst,low,wall,reach,miss,tap}))
    } finally {
      mesh.skeleton.dispose()
      mesh.geometry.dispose()
      mesh.material.dispose()
    }
  }
  console.log('SOLID',JSON.stringify({seed,tested,worst,low,wall,reach,miss,tap}))
  expect(wall).toBeGreaterThan(0)
  expect(reach).toBeLessThan(1.91)
  expect(miss).toBeLessThan(1e-5)
  expect(worst).toBeGreaterThan(-1e-5)
  expect(tap).toBeGreaterThan(0)
})

it('answers a parked visitor twice with the smallest body and never walks into a parked hull',()=>{
  const {ctx,home}=bank(562949)
  const floor=crossingFloor(home,ctx.sampler)
  const walker=walkingStudy(4,floor.forSeat(home.seats[0]),undefined,'path')
  const clock=()=>crossingClock(home,floor.offset,ctx.data.size,walker)
  const a=clock(), b=clock()
  const guest={id:1,...home.parking,y:floor.offset}
  const origin=1800000000-home.tree.yaw*4
  const start=origin-1800000000%a.round
  const replies:number[]=[]
  let previous=[0,0,0]
  for(let k=0;k<9*30;k++){
    const t=start+k/30, state=a.tick(t,[],[guest])
    for(let i=0;i<3;i++) if(state.dips[i]>.5 && previous[i]<=.5) replies.push(i)
    previous=[...state.dips]
    if(k===199) expect(b.tick(t,[],[guest])).toEqual(state)
  }
  expect(replies).toEqual([0,1,2,2])
  const saved={...guest,x:home.x,z:home.z,hull:2.6}
  const places=openingPlaces(home,floor.offset,ctx.data.size,[saved])
  for(const {seat,walk,absent} of places) {
    expect(absent).toBeFalsy()
    expect(walk).toBe(false)
    expect(a.gap(seat.x,seat.z,seat.scale,[saved])).toBeGreaterThan(0)
    expect(ctx.clear!(along(home,seat.x,seat.z).x,along(home,seat.x,seat.z).z,1.91*seat.scale)).toBe(true)
  }
  const moving=clock()
  expect(moving.tick(start+1.75,[{...guest,vx:2}],[guest]).dips[0]).toBe(0)
  expect(moving.tick(start+1.8,[{...guest,driving:true}],[guest]).dips[0]).toBe(0)
  const block={...guest,id:2,...along(home,2.75,0),hull:1.8}
  let closest=Infinity,step=0,last=-2.88,waited=false
  for(let k=270;k<a.round*60;k++){
    const cars=k<a.round*30?[block]:[]
    const frame=a.tick(start+k/30,cars,[guest])
    const pose=walker.at(frame.time,false,frame.dips[0])
    closest=Math.min(closest,a.gap(pose.x,pose.z,1,cars))
    step=Math.max(step,Math.abs(last-pose.x))
    last=pose.x
    if(frame.waiting)waited=true
  }
  console.log('PARK',JSON.stringify({closest,step,waited,replies}))
  expect(closest).toBeGreaterThan(0)
  expect(waited).toBe(true)
  expect(step).toBeLessThan(.025)
})

it('links to all three at noon, lists them in Search, and holds their feet in a pause',()=>{
  const {ctx,home,others}=bank(562949)
  const {sampler,data:{size}}=ctx, scene=new Scene(),camera=new PerspectiveCamera()
  const heightAt=(x:number,z:number)=>sampler.heightAt(x,z)
  const {x,z}=home.parking
  camera.position.set(x,heightAt(x,z)+2,z)
  const game={scene,camera,isPaused:false,worldInView:false}
  Object.assign(ctx.game,game)
  let now=1800000000
  setDayClock(()=>now)
  setWorldPeople(()=>[{id:1,x,y:camera.position.y,z}])
  const cast=drain(harvestmanSteps(ctx,others))
  try {
    if(!('family' in cast) || !cast.family) throw Error('Missing harvestmen')
    const ask=(t:number)=>cast.whereabouts!('harvestman',t)
    expect(ask(now)?.about?.().hour).toBe(12)
    const normal=new Vector3()
    const ground={heightAt,liquidHeightAt:ctx.liquidHeightAt,clear:ctx.clear,size,lavaAt:()=>false,
      upAt:(a:number,b:number)=>sampler.normalAt(a,b,normal).y}
    for(const aspect of [1.6,390/844]){
      const visit=meetReply('harvestman',ask,now,ground,aspect)
      if(!visit?.position) throw Error('No dry meeting')
      expect(visit.pose).toBeDefined()
      // As the cover lifts the game asks again with the parked vehicle.
      // Frame actual bodies, since an aim between them can be empty.
      const start=meetReply('harvestman',ask,now,ground,aspect,[],0,visit.position)
      if(!start?.position || !start.pose) throw Error('Lost the lens after parking')
      expect(wrapDistance(start.position.x,start.position.z,home.x,home.z,size)).toBeLessThan(ask(now)!.within!)
      for(const pt of [along(home,-2.88,0),along(home,2.88,0),...home.seats.slice(1).map(s=>along(home,s.x,s.z))]){
        const screen=meetThrough(start.pose,pt.x,heightAt(pt.x,pt.z)+.65,pt.z,aspect,size)
        expect(screen.ahead).toBeGreaterThan(0)
        expect(Math.abs(screen.at-.5)).toBeLessThan(.47)
        expect(Math.abs(screen.up-.5)).toBeLessThan(.35)
      }
      console.log('ARRIVAL',JSON.stringify({aspect,car:visit.position,eye:visit.pose}))
    }
    const list=creatureFinds([forEachWildlife],home,size)
    expect(searchFinds(list,'harvestman',home,size)).toHaveLength(1)
    expect(cast.bodies!.done).toBe(false)
    cast.bodies!.now()
    const warm=scene.getObjectByName('Wildlife warm-up')
    if (!(warm instanceof SkinnedMesh)) throw Error('No skin prepared for opening')
    for (const {skins} of cast.family) for (const part of skins) {
      expect(part.skeleton.bones.length).toEqual(warm.skeleton.bones.length)
      expect(part.material).toBe(warm.material)
      expect(part.receiveShadow).toBe(warm.receiveShadow)
      expect(Object.keys(part.geometry.attributes)).toEqual(Object.keys(warm.geometry.attributes))
    }
    const walker=cast.family[0].walk
    const collect=()=>walker.limbs.flatMap(l=>l.foot.matrixWorld.toArray())
    cast.update(1)
    const first=collect()
    Object.assign(ctx.game,{isPaused:true})
    now+=11
    cast.update(12)
    expect(collect()).toEqual(first)
    Object.assign(ctx.game,{isPaused:false})
    cast.update(13)
    expect(collect()).not.toEqual(first)
    const {actor,skins}=cast.family[0]
    const down=collect()
    for (const distance of [60,25,9]) {
      camera.position.set(actor.x,actor.y+distance,actor.z)
      cast.update(13)
      expect(skins.filter(mesh=>mesh.visible)).toHaveLength(1)
      expect(skins[0].visible).toBe(distance<=25)
      expect(collect()).toEqual(down)
    }
    const material=new MeshStandardMaterial()
    const counts=cast.family[0].skins.map(part=>part.geometry.index!.count/3)
    const phone=([0,1,2] as const).map(level=>{
      const part=drain(coatSteps(walkingStudy(),level,material,true))
      const n=part.geometry.index!.count/3
      part.geometry.dispose()
      part.skeleton.dispose()
      return n
    })
    material.dispose()
    console.log('BUDGET',JSON.stringify({counts,phone}))
    // Near stays through 25 m. Include all eight collars, bends and toe tips.
    expect(phone[0]).toBeLessThanOrEqual(6500)
    expect(counts[0]).toBeLessThanOrEqual(14000)
  } finally {
    cast.dispose()
    setWorldPeople(()=>[])
    setDayClock(roomSeconds)
  }
})

// What a player would notice: a world that opens a third of a second later for animals nobody can see
// from the pad, or animals that stand there undressed or jump into view once somebody is beside them.
it('asks for their skin after an ordinary landing, and under the cover when the start can see them',()=>{
  const {ctx,home,others}=bank(562949)
  const scene=new Scene(),camera=new PerspectiveCamera(),systems:System[]=[]
  const queued:Mesh[]=[]
  const game=Object.assign(ctx.game,{scene,camera,isPaused:false,worldInView:false,landingSettled:false,backend:'webgpu',
    add:(s:System)=>{systems.push(s)},remove(){},
    warmHiddenMeshes:(m:Mesh[])=>{queued.push(...m);return ()=>{}}})
  const at=(p:{x:number;z:number})=>new Vector3(p.x,ctx.sampler.heightAt(p.x,p.z)+3,p.z)
  const stand=(p:{x:number;z:number})=>camera.position.copy(at(p))
  function live() {
    const cast=drain(harvestmanSteps(ctx,others))
    if(!('family' in cast) || !cast.family) throw Error('Missing harvestmen')
    return cast
  }
  const pad=ctx.data.layout.spawns[0]
  setDayClock(()=>1800000000)
  setWorldPeople(()=>[])
  stand(pad)
  let cast=live()
  const saddles=(all:Iterable<Object3D>)=>[...all].filter(m=>m instanceof Mesh && (m.material as Material).name==='Harvestman saddle')
  const shown=()=>scene.getObjectByName('Mire harvestmen')!.visible
  try {
    const system=systems[0], group=[...system.farGroups!()][0]
    expect(system.precompileLongestMeshes).toBeUndefined()
    // The entry takes what it leaves out of its covered draws.
    expect(group.unseenFrom([at(pad)])).toBe(true)
    let built=()=>{}
    const left=group.leave((_meshes,ready)=>{built=ready;return ()=>{}})
    expect(saddles(system.precompileMeshes!()).every(m=>left.includes(m as Mesh))).toBe(true)
    let withdrawn=0
    for(let i=0;i<2;i++) system.queueLateShaders!((meshes,_ready,reach,afterLanding)=>{
      expect(saddles(meshes)).toHaveLength(meshes.length)
      expect(afterLanding).toBe(true)
      expect(reach!(camera.position,meshes[0])).toBeGreaterThan(reach!(new Vector3(home.x+90,0,home.z),meshes[0]))
      return ()=>{withdrawn++}
    })
    // A change of level behind its veil prepares them too.
    expect(saddles(system.precompileQualityMeshes!()).length).toBeGreaterThan(0)
    Object.assign(game,{worldInView:true})
    cast.bodies!.now()
    stand(home.parking)
    const fault=vi.spyOn(console,'error').mockImplementation(()=>{})
    cast.update(1)
    expect(shown()).toBe(false)
    expect(fault).toHaveBeenCalledOnce()
    fault.mockRestore()
    built()
    const skin=saddles(left)[0] as Mesh<BufferGeometry,MeshStandardMaterial>
    const fade=cast.arrival!
    expect(skin.material).toBe(cast.family[0].skins[0].material)
    const seen:number[]=[]
    for(let t=1;t<2;t+=.1){ cast.update(t); expect(shown()).toBe(true); seen.push(fade.value) }
    expect(seen[0]).toBe(0)
    expect(seen.at(-1)).toBe(1)
    expect(seen).toEqual([...seen].sort((a,b)=>a-b))
    // Left before the skin has come: both requests go, and a late answer wakes nobody.
    group.leave((_meshes,ready)=>{built=ready;return ()=>{withdrawn++}})
    cast.dispose()
    expect(withdrawn).toBe(2)
    built()
    cast.update(3)
    // A saved vehicle beside them: everything is there before the cover lifts, and nothing fades.
    Object.assign(game,{worldInView:false})
    systems.length=0
    cast=live()
    const near=[...systems[0].farGroups!()][0]
    expect(near.unseenFrom([at(home.parking)])).toBe(false)
    expect(saddles(systems[0].precompileMeshes!()).length).toBeGreaterThan(0)
    cast.bodies!.now()
    Object.assign(game,{worldInView:true})
    cast.update(4)
    expect(shown()).toBe(true)
    expect(cast.arrival!.value).toBe(1)
    expect(queued).toEqual([])
    cast.dispose()
    // A bank chosen again in play has no entry to ask for it.
    cast=live()
    expect(saddles(queued).length).toBeGreaterThan(0)
  } finally {
    cast.dispose()
    setDayClock(roomSeconds)
  }
})
