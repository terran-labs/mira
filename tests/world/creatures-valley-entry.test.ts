import * as THREE from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import type { Game, System } from '../../src/core/Game'
import { params } from '../../shared/params'
import { qualityProfile } from '../../src/core/quality'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { setWorldVehicles } from '../../src/world/people'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sierraWorld } from './sierraWorlds'

function valley() {
  const { ground, frame, world } = sierraWorld(373048,1)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  camera.position.set(frame.lake.centre.x,3,frame.lake.centre.z)
  const systems = new Set<System>()
  const game = {scene,camera,isPaused:false,worldInView:false,
    add:(s:System)=>systems.add(s),remove:(s:System)=>systems.delete(s)}
  const animals = createAlpineFauna(game as unknown as Game,ground,()=>0,true,world.clear,frame)
  const warm = [...systems].find(s=>s.warmCpuDuringBatch)!
  return {animals,scene,systems,game,warm}
}

it('can find the river and bank residents before their coats and shields are ready',async()=>{
  const {animals,scene,warm} = valley()
  try {
    const ids:string[] = []
    forEachWildlife((_x,_y,_z,_r,_b,id)=>{ if (id) ids.push(id) })
    expect(ids).toContain('alpine-river-otter')
    expect(ids).toContain('sierra-small:2')
    expect(ids).toContain('sierra-beaver-swim')
    const shaders = [...warm.precompileMeshes!()].filter((m):m is THREE.SkinnedMesh=>m instanceof THREE.SkinnedMesh)
    expect(shaders.length).toBeGreaterThan(0)
    expect(scene.getObjectByName('River otter, near coat')).toBeUndefined()
    await warm.warmCpuDuringBatch!(async()=>{})
    for (const name of ['River otter','Young river otter','Beaver on the bank','Swimming beaver']) {
      expect(scene.getObjectByName(name)?.userData.shieldBounds).toBeDefined()
      const skin = scene.getObjectByName(name+', near coat') as THREE.SkinnedMesh
      expect(shaders.some(m=>m.material===skin.material && m.skeleton.bones.length===skin.skeleton.bones.length)).toBe(true)
    }
  } finally { animals.dispose() }
})

it('finishes missed entry work in play and drops unfinished coats on departure',async()=>{
  const a = valley()
  try {
    a.game.worldInView = true
    a.animals.update(1)
    await vi.waitFor(()=>expect(a.scene.getObjectByName('River otter')?.userData.shieldBounds).toBeDefined(),{timeout:20_000})
    a.animals.update(2)
    expect(a.scene.getObjectByName('Swimming beaver, near coat')).toBeInstanceOf(THREE.SkinnedMesh)
  } finally { a.animals.dispose() }
  const b = valley()
  b.animals.dispose()
  await b.warm.warmCpuDuringBatch!(async()=>{})
  expect(b.systems.size).toBe(0)
  expect(b.scene.getObjectByName('Sierra wildlife')).toBeUndefined()
})

it('keeps the same webbed stroke on a late join and across the hour',async()=>{
  let room=1800000000-1/60
  setDayClock(()=>room)
  const a=valley(), b=valley()
  try {
    const sample=({scene,game,animals}:ReturnType<typeof valley>,elapsed:number)=>{
      const root=scene.getObjectByName('Swimming beaver')!
      game.camera.position.copy(root.position)
      game.camera.position.x+=7
      animals.update(elapsed)
      expect(root.visible).toBe(true)
      const paw=root.getObjectByName('Right hind paw')!
      return paw.quaternion.clone()
    }
    for (const v of [a,b]) {
      await v.warm.warmCpuDuringBatch!(async()=>{})
      v.game.worldInView=true
    }
    const before=sample(a,7)
    room+=1/60
    const at=sample(a,7+1/60), joined=sample(b,32)
    room+=1/60
    const after=sample(a,7+2/60)
    expect(joined.angleTo(at)).toBeLessThan(1e-5)
    expect(before.angleTo(at)).toBeLessThan(2*at.angleTo(after)+1e-5)
  } finally {
    a.animals.dispose()
    b.animals.dispose()
    setDayClock(()=>Date.now()/1000)
  }
})

it('keeps the same side of a parked car across profiles, a late join and a camera trip away',async()=>{
  let room=1800000000
  setDayClock(()=>room)
  const previous=qualityProfile.value
  params.set(qualityProfile.def.id,2)
  const a=valley()
  params.set(qualityProfile.def.id,1)
  const b=valley()
  try {
    const watch=async(v:ReturnType<typeof valley>)=>{
      await v.warm.warmCpuDuringBatch!(async()=>{})
      v.game.worldInView=true
      const root=v.scene.getObjectByName('River otter')!
      v.game.camera.position.copy(root.position)
      v.game.camera.position.y+=5
      return root
    }
    const first=await watch(a), next=await watch(b)
    const {x,y,z}=first.position
    const cars=[{id:1,x,y,z,beam:1,nose:2,tail:2},{id:2,x:x+4,y,z:z+2,beam:1,nose:2,tail:2}]
    setWorldVehicles(()=>cars)
    a.animals.update(1)
    const eye=b.game.camera.position.clone()
    for (let frame=1;frame<=120;frame++) {
      room+=.05
      a.animals.update(1+frame*.05)
      if (frame<20) continue
      const away=frame>=40 && frame<100
      b.game.camera.position.copy(eye)
      if (away) b.game.camera.position.x+=600
      cars.reverse()
      b.animals.update(30+frame*.05)
      cars.reverse()
      if (away) continue
      expect(first.visible && next.visible).toBe(true)
      expect(first.position.distanceTo(next.position)).toBeLessThan(1e-5)
    }
  } finally {
    a.animals.dispose()
    b.animals.dispose()
    params.set(qualityProfile.def.id,previous)
    setWorldVehicles(()=>[])
    setDayClock(()=>Date.now()/1000)
  }
})

it.each([false,true])('hides the skinned beaver only inside its lodge, including on pause (blocked %s)',async blocked=>{
  const {animals,game,scene,warm}=valley()
  let room=1800000112
  setDayClock(()=>room)
  try {
    await warm.warmCpuDuringBatch!(async()=>{})
    game.worldInView=true
    const swimmer=scene.getObjectByName('Swimming beaver')!
    const body=swimmer.getObjectByName('Swimming pose')!
    const lodge=animals.freshwater!.lodgeInterior!
    const car={...lodge,id:7,beam:1.37,nose:2.05,tail:2.17}
    const skins:THREE.SkinnedMesh[]=[]
    scene.traverse(m=>{
      if (m instanceof THREE.SkinnedMesh && m.name.startsWith('Swimming beaver, ')) skins.push(m)
    })
    expect(skins.length).toBeGreaterThan(0)
    const wake=swimmer.getObjectByName('Water wake')!
    setWorldVehicles(()=>blocked ? [car] : [])
    for(let i=0;i<=120;i++){
      room+=.05
      game.camera.position.copy(swimmer.position)
      game.camera.position.y+=1
      animals.update(1+i/20)
      expect(skins.some(m=>m.visible)).toBe(body.visible)
      if (blocked) {
        const p=swimmer.position
        expect(body.visible).toBe(true)
        expect(Math.abs(p.x-car.x)>=car.beam || p.z<=car.z-car.nose || p.z>=car.z+car.tail).toBe(true)
      }
    }
    expect(body.visible).toBe(blocked)
    game.isPaused=true
    for (const distance of [1,9,25,1]) {
      game.camera.position.copy(swimmer.position)
      game.camera.position.x+=distance
      animals.update(7)
      expect(skins.some(m=>m.visible)).toBe(blocked)
      if (!blocked) expect(wake.visible).toBe(false)
    }
  } finally {
    animals.dispose()
    setDayClock(()=>Date.now()/1000)
    setWorldVehicles(()=>[])
  }
})
