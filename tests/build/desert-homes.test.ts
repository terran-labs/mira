import { Mesh, PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, it } from 'vitest'
import type { Game } from '../../src/core/Game'
import { createCast, reshapeCast } from '../../src/world/creatures/cast'
import { FLAMINGOS } from '../../src/world/creatures/drylandFauna/flamingos'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { homeGround } from './homeGround'
import { sharedTerrain } from '../world/sharedTerrain'

// This includes generating the Desert and mounting a second flock for a player who joins after the edit.
it('takes the flamingos off a blocked shore at once and returns the same flock on undo',()=>{
  const {made}=homeGround(sharedTerrain(558900,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!)))
  const scene=new Scene(),game={scene,camera:new PerspectiveCamera()} as Game
  const keep=new Keepsakes()
  const context=(blocks?:{x:number;z:number}[])=>{
    const data=blocks ? {...made,made} : made
    const sampler=new HeightSampler(data),{stillWater}=faunaGround(sampler,0)
    const clear=(x:number,z:number,r:number)=>!blocks?.some(p=>Math.hypot(p.x-x,p.z-z)<r+1)
    return {game,data,sampler,stillWater,liquidHeightAt:stillWater,clear,asMade:{clear:()=>true}}
  }
  let cast=createCast(context(),[FLAMINGOS],keep)!
  const meshes=()=>{
    const result:Mesh[]=[]
    scene.traverse(o=>{ if(o instanceof Mesh) result.push(o) })
    return result
  }
  try {
    const first=meshes()
    const row=()=>cast.whereabouts('flamingos',0)
    const perch=row()!
    expect(reshapeCast(cast,context([]),()=>true,keep)).toBe(cast)
    cast=reshapeCast(cast,context([perch]),()=>false,keep)!
    expect(row()).toBeUndefined()
    cast.update(1)
    expect(row()?.x).not.toBe(perch.x)
    const joined=createCast(context([perch]),[FLAMINGOS])!
    try {
      expect(joined.whereabouts('flamingos',0)?.x).toBe(row()?.x)
    } finally { joined.dispose() }
    cast=reshapeCast(cast,context([]),()=>false,keep)!
    cast.update(2)
    expect(row()?.x).toBe(perch.x)
    const after=meshes()
    expect(after.length).toBe(first.length)
    expect(first.every(mesh=>after.includes(mesh))).toBe(true)
  } finally {
    cast.dispose()
    keep.dispose()
  }
}, 60_000)
