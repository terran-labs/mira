import { beforeAll, expect, it, vi } from 'vitest'
import { MeshStandardNodeMaterial, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { harness } from '../../../../tests/vehicles2/harness'
import { followRoute, type P } from '../../../../tests/world/spaceBaseDriver'
import { lookout } from '../../riftTraffic/tour'
import { portCollision } from '../../spaceport/collision'
import { createWorld, initPhysics, RAPIER } from '../../../core/physics'
import type { HeightSampler } from '../../terrain/sampler'
import { canonical, portSite } from '../../spaceport/site'
import { planetRadius } from '../../curve'
import { attachDeck, deck, lowRailHeight, roadSampler } from './deck'
import { homeSites } from './district'
import { makeTown } from './index'
import { edge, halfWidth, straight, surveyLaunch, townRoutes } from './roads'

beforeAll(initPhysics)

const town={x:-916,y:10,z:-724,yaw:0,axis:{x:.8,z:.6}}
const ground={data:{seed:1,size:2048},heightAt:()=>10} as unknown as HeightSampler
const pad={x:-730,y:10,z:-724}
const launch=surveyLaunch(town,ground,[],pad)
const roads=townRoutes(town,ground,96,launch)

it('keeps the spiral edge light and blue falloff when the deck changes detail',()=>{
  function profile(level:boolean|'landing'){
    const {geometry}=deck(town,roads,level)
    const position=geometry.getAttribute('position'),paint=geometry.getAttribute('aPaint')
    // Compare the colours and material on the same cross section, even
    // though the distant mesh skips stations along the curve.
    const samples=new Set<string>()
    const a=edge(roads.climb[1],0),b=edge(roads.climb[1],halfWidth)
    const origin=new Vector3(a.x-town.x,a.y-town.y,a.z-town.z)
    const axis=new Vector3(b.x-a.x,b.y-a.y,b.z-a.z)
    const reach=axis.length()
    axis.normalize()
    const point=new Vector3()
    for(let i=0;i<position.count;i++){
      point.fromBufferAttribute(position,i).sub(origin)
      const offset=point.dot(axis)
      if(offset<1 || offset>reach+.001 || point.addScaledVector(axis,-offset).lengthSq()>1e-6)continue
      samples.add([offset.toFixed(3),...paint.array.slice(i*4,i*4+4)].join(','))
    }
    geometry.dispose()
    return samples
  }
  const close=profile(false)
  expect(close.size).toBeGreaterThan(3)
  expect(profile('landing')).toEqual(close)
  expect(profile(true)).toEqual(close)
})

it('keeps the distant launch lane within one rail height of the curved road',()=>{
  const {geometry}=deck(town,roads,'landing')
  const position=geometry.getAttribute('position')
  const origin=roads.climb.at(-76)!
  const radius=planetRadius(ground.data.size)
  const {forward}=launch
  // At full roundness a long chord can drop below both visible rails.
  // Check the actual station spacing along the outer edge to the pad.
  const stations=new Set<number>()
  for(let i=0;i<position.count;i++){
    const x=position.getX(i)+town.x-origin.x,z=position.getZ(i)+town.z-origin.z
    const along=x*forward.x+z*forward.z
    if(along<-.001 || along>straight+.001)continue
    if(Math.abs(position.getY(i)+town.y-origin.y)>.001)continue
    if(Math.abs(x*origin.out.x+z*origin.out.z-halfWidth)<.001)stations.add(along)
  }
  geometry.dispose()
  const samples=[...stations].sort((a,b)=>a-b)
  expect(samples[0]).toBeCloseTo(0)
  expect(samples.at(-1)).toBeCloseTo(straight)
  const span=Math.max(...samples.slice(1).map((x,i)=>x-samples[i]))
  expect((radius+origin.y)*(1-Math.cos(span/(2*radius)))).toBeLessThan(lowRailHeight)
})

it('keeps home foundations off a bending approach across the world seam',()=>{
  const point=(i:number,r:number,y:number)=>new Vector3(Math.cos(i*Math.PI/64)*r,y,Math.sin(i*Math.PI/64)*r)
  const site={...town,x:1010,z:0}
  const {p}=homeSites(site,ground,point)[0]
  // The lane passes through a preferred plot between the two samples.
  const points=[-40,40].map(d=>({x:site.x+p.x-2048,z:p.z+d}))
  const plots=homeSites(site,{heightAt:()=>10,data:{size:2048,riftTraffic:{points}}},point)
  expect(plots.length).toBeGreaterThan(0)
  for(const house of plots){
    const dz=Math.max(0,Math.abs(house.p.z-p.z)-40)
    expect(Math.hypot(house.p.x-p.x,dz)).toBeGreaterThanOrEqual(house.r+4)
  }
})

it('keeps both wheel tracks on the same lap across the world seam and through the return loop',()=>{
  const world=createWorld(9.81)
  const built=deck(town,roads)
  try {
    const [floor]=attachDeck(world,town,built)
    world.step()
    const sample=roadSampler(town,ground,2048,built.floor)
    let gap=0
    for(const line of [roads.entry,roads.right,roads.left,roads.runout,roads.climb,roads.loop]){
      for(let i=1;i<line.length;i++){
        for(const w of [-5,-1,1,5]){
          const p=edge(line[i],w),q=edge(line[i-1],w)
          const x=(p.x+q.x)/2,z=(p.z+q.z)/2,level=(p.y+q.y)/2
          const y=sample(x+2048,z-2048,level)
          if(y===undefined)throw Error('Missing road at '+[x,level,z])
          // The approaches disappear into the terrain at their toes.
          if(y<=10)continue
          const ray=new RAPIER.Ray({x,y:y+1,z},{x:0,y:-1,z:0})
          const hit=floor.castRay(ray,2,true)
          gap=Math.max(gap,Math.abs(1-hit))
        }
      }
    }
    expect(gap).toBeLessThan(.002)
    const index=built.geometry.getIndex()!
    const count=built.geometry.getAttribute('position').count
    expect(index.array.every(i=>i<count)).toBe(true)
    expect(index.count/3).toBeLessThan(97383)
    for(const attribute of Object.values(built.geometry.attributes))expect(attribute.array.every(Number.isFinite)).toBe(true)
  } finally {
    built.geometry.dispose()
    world.free()
  }
})

it('lets the camera see across the low straight rail without a hidden collider',()=>{
  const world=createWorld(9.81)
  const built=deck(town,roads)
  try {
    const [,rail]=attachDeck(world,town,built)
    world.step()
    const s=roads.climb[roads.climb.length-30]
    const across=(above:number)=>new RAPIER.Ray({x:s.x,y:s.y+above,z:s.z},{x:s.out.x,y:0,z:s.out.z})
    expect(rail.castRay(across(.2),12,true)).toBeCloseTo(9,2)
    expect(rail.castRay(across(1.2),12,true)).toBeLessThan(0)
  }finally{built.geometry.dispose();world.free()}
})

it('puts the end, both boarding mounts and the parking bay on the launch deck',()=>{
  const {forward,origin,end}=launch
  const port=portSite(origin,0,2048,pad,300,{x:-forward.x,z:-forward.z})
  const built=deck(town,roads)
  try{
    const sample=roadSampler(town,ground,2048,built.floor)
    for(const [i,mount] of port.mounts.entries()){
      const p=canonical(port,mount)
      expect(sample(p.x,p.z,p.y)).toBeCloseTo(p.y)
      expect(sample(launch.mounts[i].x,launch.mounts[i].z,p.y)).toBeCloseTo(p.y)
      expect((launch.mounts[i].x-p.x)/2048).toBeCloseTo(Math.round((launch.mounts[i].x-p.x)/2048))
      expect((launch.mounts[i].z-p.z)/2048).toBeCloseTo(Math.round((launch.mounts[i].z-p.z)/2048))
    }
    expect(sample(launch.parking.x,launch.parking.z,end.y)).toBeCloseTo(end.y)
    for(let d=0;d<=straight;d+=2){
      expect(sample(end.x-d*forward.x,end.z-d*forward.z,end.y)).toBeCloseTo(end.y)
    }
  }finally{built.geometry.dispose()}
})

it('lets the Leviathan enter the hub and turn around between the two launch towers',()=>{
  const gravity=9.81
  const site={...town,x:0,y:0,z:0}
  const ground={heightAt:()=>0}
  const map=townRoutes(site,ground)
  const built=deck(site,map)
  const end=map.climb[map.climb.length-1]
  const axis={x:-end.out.z,z:end.out.x}
  const origin={x:end.x+64*axis.x,y:end.y,z:end.z+64*axis.z}
  const port=portSite(origin,Math.atan2(-axis.x,-axis.z),2048,pad,300,{x:-axis.x,z:-axis.z})
  // Start and finish on the straight so both runs cross both apron seams.
  const through=lookout(map).points
    .filter(p=>p.y===end.y && (p.x-end.x)*axis.x+(p.z-end.z)*axis.z>=-40)
    .map(({x,z}):P=>[x,end.y,z])
  const approaches=[map.entry,map.right,map.runout].map(line=>
    line.map(({x,y,z}):P=>[x,Math.max(0,y),z]))
  try {
    for(const path of [through,...approaches])for(const route of [path,[...path].reverse()]){
      const h=harness(gravity)
      try {
        attachDeck(h.world,site,built)
        portCollision(h.world,port).update(0)
        h.world.step()
        expect(followRoute(h,route,'Rift','cyber',3,gravity)).toBeNull()
      } finally { h.world.free() }
    }
  } finally { built.geometry.dispose() }
})

it.each([2,3])('drops the road when the player leaves at construction step %i',async step=>{
  const world=createWorld(9.81)
  const solid=new MeshStandardNodeMaterial()
  const game={world,camera:new PerspectiveCamera(),scene:new Scene()}
  const plan={town,townPad:pad,launch,port:pad,solar:pad,points:[],rocks:[],townStop:0,portStop:0}
  try {
    let calls=0
    const part=await makeTown({game,ground,plan,materials:{solid,glass:solid}},()=>++calls===step)
    expect(part).toBeUndefined()
    expect(world.colliders.len()).toBe(0)
    expect(game.scene.children).toHaveLength(0)
  } finally {world.free();solid.dispose()}
})

it.each([[0,0],[441,100],[736,100]])('keeps the roof solid and covers a return at %i m moving %i m/s',async(distance,speed)=>{
  const world=createWorld(9.81)
  const solid=new MeshStandardNodeMaterial()
  const scene=new Scene(),camera=new PerspectiveCamera()
  const game={world,camera,scene,worldInView:false,warmHiddenMeshes:()=>()=>{},
    pendingResumes:function*(){if(saved)yield {p:[town.x+distance,30,town.z],v:[-speed,0,0]}}}
  const plan={town,townPad:pad,launch,port:pad,solar:pad,points:[],rocks:[],townStop:0,portStop:0}
  const canyon={...ground,data:{...ground.data,riftStart:{x:town.x+440,z:town.z}}} as unknown as HeightSampler
  let saved=false
  const part=await makeTown({game,ground:canyon,plan,materials:{solid,glass:solid}})
  if(!part)throw Error('Missing town')
  try{
    await part.warm()
    part.draw()
    expect(part.meshes().every(m=>m.material===solid)).toBe(true)
    world.step()
    const hit=world.castRay(new RAPIER.Ray({x:town.x+2,y:town.y+106,z:town.z+2},{x:0,y:1,z:0}),8,true)
    expect(hit).not.toBeNull()
    saved=true
    await part.warm()
    camera.position.set(town.x,40,town.z)
    part.draw()
    expect(scene.getObjectByName('Lantern grove')?.visible).toBe(true)
  }finally{part.dispose();solid.dispose();world.free()}
  expect(scene.children).toHaveLength(0)
})

it('keeps the planted terraces and glass hidden until ready even if the leaf worker fails',async()=>{
  const world=createWorld(9.81),solid=new MeshStandardNodeMaterial()
  const scene=new Scene(),camera=new PerspectiveCamera()
  camera.position.set(town.x,40,town.z)
  let reveal:(()=>void)|undefined,withdrawn=false
  // The dive still owns input. Waiting for controls here would miss
  // the first available window for hidden shaders on a fast arrival.
  const game={world,camera,scene,worldInView:false,input:{suspended:true} as import('../../../core/Game').Game['input'],
    warmHiddenMeshes:(_meshes:unknown,ready?:()=>void)=>{
      reveal=ready
      return ()=>{withdrawn=true}
    }}
  const plan={town,townPad:pad,launch,port:pad,solar:pad,points:[],rocks:[],townStop:0,portStop:0}
  const canyon={...ground,data:{...ground.data,riftStart:{x:town.x+440,z:town.z}}} as unknown as HeightSampler
  const part=await makeTown({game,ground:canyon,plan,materials:{solid,glass:solid}})
  if(!part)throw Error('Missing town')
  vi.stubGlobal('Worker',undefined)
  try{
    await part.warm()
    part.draw()
    expect(scene.getObjectByName('Lantern glass')).toBeUndefined()
    game.worldInView=true
    part.draw()
    await vi.waitFor(()=>expect(reveal).toBeDefined())
    part.draw()
    expect(scene.getObjectByName('Lantern glass')?.visible).toBe(false)
    expect(scene.getObjectByName('Lantern galleries')?.visible).toBe(false)
    reveal!()
    part.draw()
    expect(scene.getObjectByName('Lantern glass')?.visible).toBe(true)
    expect(scene.getObjectByName('Lantern galleries')?.visible).toBe(true)
    expect(scene.getObjectByName('Lantern terraces')?.visible).toBe(false)
  }finally{vi.unstubAllGlobals();part.dispose();solid.dispose();world.free()}
  expect(withdrawn).toBe(true)
  expect(scene.children).toHaveLength(0)
})
