import { Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import type { Game } from '../../src/core/Game'
import { createCast, reshapeCast } from '../../src/world/creatures/cast'
import { FLAMINGOS } from '../../src/world/creatures/drylandFauna/flamingos'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import type { Courts } from '../../src/world/creatures/drylandFauna/lizards/home'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from '../world/sharedTerrain'

it('keeps the Desert rigs and boards when a builder blocks the pool and a ride, then removes the obstacles',async()=>{
  const made=sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!),{sealed:true})
  const scene=new Scene(),game={scene,camera:new PerspectiveCamera()} as Game
  const keep=new Keepsakes()
  const context=(blocks?:{x:number;z:number}[])=>{
    const data=blocks ? {...made,made} : made
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const clear=(x:number,z:number,r:number)=>!blocks?.some(p=>Math.hypot(p.x-x,p.z-z)<r+1)
    return {game,data,sampler,stillWater,liquidHeightAt:stillWater,clear,asMade:{clear:()=>true}}
  }
  let cast=createCast(context(),[FLAMINGOS,LIZARDS],keep)!
  const meshes=()=>{
    const result:Mesh[]=[]
    scene.traverse(o=>{ if(o instanceof Mesh) result.push(o) })
    return result
  }
  try {
    const first=meshes()
    const row=()=>cast.whereabouts('flamingos',0)
    const perch=row()!
    const courts=scene.getObjectByName('Desert Lizards')!.userData.fauna as Courts
    const [home,run]=[...courts.slides][0]
    const landing=run.plants[0].landing
    expect(reshapeCast(cast,context([]),()=>true,keep)).toBe(cast)
    expect(courts.slides.get(home)).toBe(run)
    cast=reshapeCast(cast,context([perch,landing]),()=>false,keep)!
    // No search on the stroke's own frame.
    expect(courts.slides.get(home)).toBe(run)
    expect(row()?.x).toBe(perch.x)
    await vi.waitFor(()=>{
      expect(row()?.x).not.toBe(perch.x)
      expect(courts.slides.get(home)).not.toBe(run)
      expect(courts.fans.some(f=>Math.hypot(f.landing.x-landing.x,f.landing.z-landing.z)<1)).toBe(false)
    },{timeout:3000})
    cast=reshapeCast(cast,context([]),()=>false,keep)!
    await vi.waitFor(()=>{
      expect(courts.slides.get(home)).toEqual(run)
      expect(row()?.x).toBe(perch.x)
    },{timeout:3000})
    const after=meshes()
    expect(after.length).toBe(first.length)
    expect(first.every(mesh=>after.includes(mesh))).toBe(true)
  } finally {
    cast.dispose()
    keep.dispose()
  }
},10000)
