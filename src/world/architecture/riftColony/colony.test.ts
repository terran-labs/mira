import { beforeAll, expect, it } from 'vitest'
import { MeshStandardNodeMaterial, PerspectiveCamera, Scene } from 'three/webgpu'
import { createWorld, initPhysics, RAPIER } from '../../../core/physics'
import type { HeightSampler } from '../../terrain/sampler'
import { canonical, portSite } from '../../spaceport/site'
import { attachDeck, deck, roadSampler } from './deck'
import { makeTown } from './index'
import { edge, straight, surveyLaunch, townRoutes } from './roads'

beforeAll(initPhysics)

const town={x:-916,y:10,z:-724,yaw:0,axis:{x:.8,z:.6}}
const ground={data:{seed:1,size:2048},heightAt:()=>10} as unknown as HeightSampler
const pad={x:-730,y:10,z:-724}
const launch=surveyLaunch(town,ground,[],pad)
const roads=townRoutes(town,ground,96,launch)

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
    expect(built.geometry.getIndex()!.count/3).toBeLessThan(97383)
    for(const attribute of Object.values(built.geometry.attributes))expect(attribute.array.every(Number.isFinite)).toBe(true)
  } finally {
    built.geometry.dispose()
    world.free()
  }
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

it('drops a partially mounted road when the player changes worlds',async()=>{
  const world=createWorld(9.81)
  const solid=new MeshStandardNodeMaterial()
  const game={world,camera:new PerspectiveCamera(),scene:new Scene()}
  const plan={town,townPad:pad,launch,port:pad,solar:pad,points:[],rocks:[],townStop:0,portStop:0}
  try {
    let calls=0
    const part=await makeTown({game,ground,plan,materials:{solid,glass:solid}},()=>++calls===2)
    expect(part).toBeUndefined()
    expect(world.colliders.len()).toBe(0)
    expect(game.scene.children).toHaveLength(0)
  } finally {world.free();solid.dispose()}
})
