import { expect, test } from 'vitest'
import { BoxGeometry, Mesh, Scene, Vector3 } from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { roomSeconds, scores, djTime, pulse } from '../../src/audio/geckoJam'
import { socialSteps } from '../../src/world/terrain/mireFlora/geckoDance'
import { type Circle } from '../../src/world/terrain/mireFlora/geckoSites'
import { Invitation, createTidalVenue } from '../../src/world/terrain/mireFlora/tidalVenue'
import { voice } from '../../src/world/terrain/mireFlora/tidalShapes'
import { springCourse } from '../../src/world/terrain/mireFlora/tidalSpring'
import { mossHz } from '../../src/world/terrain/mireFlora/tidalLight'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'

test('a flashing driver or dancing rider invites a local reply, but a steady lamp does not',()=>{
  const cue=new Invitation()
  expect(cue.update(1,true,true,false,0,false)).toBe(false)
  cue.update(2,true,false,false,0,false)
  expect(cue.update(3,true,true,false,0,false)).toBe(true)
  expect(cue.strength(3.5)).toBeGreaterThan(0)
  expect(cue.update(7,true,true,false,0,false)).toBe(false)
  expect(cue.update(8,true,true,true,0,false)).toBe(true)
  cue.update(11,true,true,false,1,false)
  expect(cue.update(11.5,true,true,false,-1,false)).toBe(true)
  expect(cue.update(14,false,true,false,0,true)).toBe(false)
  expect(cue.strength(14)).toBe(0)
  expect(cue.update(16,true,true,false,0,true)).toBe(true)
})

test('even the quickest set leaves broad cave lighting within the swell limit',()=>{
  for (const score of scores) expect(mossHz(score.bpm)).toBeLessThanOrEqual(3)
})

test('the runnel never climbs over a lip on its way to the sea',()=>{
  const path=springCourse((x,z)=>z>10 ? -3 : Math.sin(.3*x+z)*.36,-.9)
  expect(path.at(-1)!.y).toBeCloseTo(-.9)
  for (let i=1;i<path.length;i++) expect(path[i].y).toBeLessThan(path[i-1].y)
})

test('the cave waits for both shader variants, switches rock and withdraws every translucent draw',async()=>{
  const scene=new Scene()
  const rock=new Mesh(new BoxGeometry(30,12,34).translate(0,3,0))
  const site={x:0,y:1,z:0,kind:'cave',ground:(_:number,z:number)=>z<9?1:-1,
    tidal:{centreX:0,centreZ:0,dirX:0,dirZ:-1,tidalHall:{floorY:.875,sea:0}}} as Circle
  let warmed:()=>void=()=>{}, changed:(m:Mesh)=>void=()=>{}
  let stopped=false
  const game={scene,input:{state:{x:0,w:0}},warmHiddenMeshes(meshes:Mesh[],done:()=>void){
    expect(meshes.every(m=>!m.visible)).toBe(true)
    warmed=done
    return ()=>{}
  }} as unknown as Game
  const venue=createTidalVenue(site,game,{watchInterior(_,fit){
    changed=fit
    fit(rock)
    return ()=>{stopped=true}
  }},1,socialSteps())
  const seen = trackedAcrossWater()
  const count=seen.size
  try {
    await venue.cover(async()=>{})
    expect(venue.ready).toBe(false)
    expect(scene.children.length).toBeGreaterThan(0)
    const first=[...scene.children]
    for (const obj of first) {
      const mesh=obj as Mesh
      for (const attr of Object.values(mesh.geometry.attributes)) expect(attr.array.every(Number.isFinite)).toBe(true)
      if (!Array.isArray(mesh.material) && mesh.material.transparent) {
        expect(seen.get(mesh)).toBe('above')
        // A ceiling pipe alone can hide a missing organ on the left bank.
        const {position,response}=mesh.geometry.attributes
        const heights=[]
        for (let i=0;i<response.count;i++) if (response.getX(i)===voice.bass) heights.push(position.getY(i))
        expect(heights.some(y=>y<=0)).toBe(true)
        expect(heights.some(y=>y>site.y)).toBe(true)
      }
    }
    expect(seen.size).toBeGreaterThan(count)
    warmed()
    const t=roomSeconds(89), centre=new Vector3(0,1,0)
    venue.beforeFrame()
    let placed=0
    venue.play(1/60,centre,centre,4,1,djTime(t),pulse(t,false),t,18,()=>{},(_,matrix)=>{
      expect(matrix.elements.every(Number.isFinite)).toBe(true)
      placed++
      return undefined
    })
    expect(placed).toBe(18)
    expect(scene.children.some(o=>o.visible)).toBe(true)
    changed(rock.clone())
    await venue.cover(async()=>{})
    warmed()
    expect(first.some(m=>seen.has(m) || m.parent)).toBe(false)
  } finally {
    venue.dispose()
    rock.geometry.dispose()
    for (const material of [rock.material].flat()) material.dispose()
  }
  expect(stopped).toBe(true)
  expect(scene.children).toHaveLength(0)
  expect(seen.size).toBe(count)
})
