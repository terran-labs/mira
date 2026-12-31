import { expect, test } from 'vitest'
import { BoxGeometry, BufferAttribute, InstancedMesh, Mesh, Scene, Vector3 } from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { roomSeconds, scores, djTime, pulse } from '../../src/audio/geckoJam'
import { socialSteps } from '../../src/world/terrain/mireFlora/geckoDance'
import { type Circle } from '../../src/world/terrain/mireFlora/geckoSites'
import { Invitation, createTidalVenue } from '../../src/world/terrain/mireFlora/tidalVenue'
import { climbingLane } from '../../src/world/terrain/mireFlora/tidalGarden'
import { drain } from '../../src/core/sliced'
import { attachments, bounce } from '../../src/world/terrain/mireFlora/tidalRock'
import { bank } from '../../src/world/terrain/mireFlora/tidalTravertine'
import { Tissue, voice } from '../../src/world/terrain/mireFlora/tidalShapes'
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

test('dancers, roots and the spring land on drawn rock and disappear when it is missing',()=>{
  const site={x:2,y:1,z:4,tidal:{centreX:2,centreZ:4,dirX:-.6,dirZ:-.8}} as Circle
  const shell = new Mesh(new BoxGeometry(30,12,34).translate(0,3,0).rotateY(Math.atan2(.6,.8)))
  const {walls,roof,perches,source}=drain(attachments(site,shell))
  expect(source?.point.z).toBeCloseTo(-17)
  expect(walls.length && roof.length && perches.length).toBeGreaterThan(0)
  for (const patch of [...walls,...roof,...perches]) {
    const p = patch.point.clone().addScaledVector(patch.normal,.24)
    p.z += .21
    expect(patch.project(p)).toBe(true)
    if (patch.normal.y<-.5) expect(p.y).toBeCloseTo(8)
    else expect(Math.abs(p.x)).toBeCloseTo(15)
    expect(p.dot(patch.normal)).toBeLessThan(0)
  }
  shell.geometry.translate(0,-40,0)
  expect(drain(attachments(site,shell))).toEqual({walls:[],roof:[],mouthRoof:[],perches:[],source:undefined,waterfall:undefined})
  shell.geometry.dispose()
  for (const material of [shell.material].flat()) material.dispose()
})

test('only interior stone near the garden picks up light and it clears on departure',()=>{
  const site={x:0,y:1,z:0,tidal:{centreX:0,centreZ:0,dirX:0,dirZ:-1}} as Circle
  const rock=new Mesh(new BoxGeometry(30,12,34,8,8,8).translate(0,3,0))
  const data=new BufferAttribute(new Float32Array(rock.geometry.attributes.position.count*4),4)
  rock.geometry.setAttribute('cavernData',data)
  data.setX(0,1)
  data.setZ(1,.8)
  const original=data.array.slice()
  const light=drain(bounce(site,rock,drain(attachments(site,rock))))!
  expect(data.array).toEqual(original)
  light(true)
  expect(data.getZ(0)).toBe(0)
  expect(data.getZ(1)).toBeCloseTo(.8)
  expect(data.array.some(x=>x<0)).toBe(true)
  light(false)
  expect(data.array).toEqual(original)
  rock.geometry.dispose()
  for (const material of [rock.material].flat()) material.dispose()
})

test('an overhanging bracket cannot descend into the wall dancer’s lane',()=>{
  const perch={point:new Vector3(-12,2,0),normal:new Vector3(1,0,0)}
  expect(climbingLane(new Vector3(-11,4,0),[perch])).toBe(true)
  expect(climbingLane(new Vector3(11,4,0),[perch])).toBe(false)
})

test('the stream stays supported until it reaches the tide even on a steep shore',()=>{
  const out=new Tissue(true)
  const rows=[7,8,9,10,11,12].map((z,i)=>({
    p:new Vector3(0,.1-i*.15,z),across:new Vector3(1,0,0),width:.54,
  }))
  bank(out,()=>-2,rows,1,-1)
  const geometry=drain(out.geometry())
  const pos=geometry.attributes.position
  for (const {p} of rows.slice(1)) {
    let top=-Infinity
    for (let i=0;i<pos.count;i++) if (pos.getZ(i)===p.z) top=Math.max(top,pos.getY(i))
    expect(top).toBeGreaterThanOrEqual(p.y)
  }
  geometry.dispose()
})

test('the cave waits for both shader variants, switches rock and withdraws every translucent draw',async()=>{
  const scene=new Scene()
  const rock=new Mesh(new BoxGeometry(30,12,34).translate(0,3,0))
  const site={x:0,y:1,z:0,kind:'cave',ground:(_:number,z:number)=>z<9?1:-1,
    tidal:{centreX:0,centreZ:0,dirX:0,dirZ:-1,tidalHall:{floorY:.875,sea:0}}} as Circle
  let warmed:()=>void=()=>{}, changed:(m:Mesh)=>void=()=>{}
  let stopped=false, fallWarms=0
  const game={scene,input:{state:{x:0,w:0}},warmHiddenMeshes(meshes:Mesh[],done:()=>void){
    expect(meshes.every(m=>!m.visible)).toBe(true)
    const drops=meshes.find(m=>m.geometry.hasAttribute('fallBallistics'))
    if (drops) {
      expect(drops.material).toMatchObject({curved:true})
      fallWarms++
    }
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
    expect(fallWarms).toBe(1)
    expect(scene.children.length).toBeGreaterThan(0)
    const first=[...scene.children]
    const batches=first.filter(m=>m instanceof InstancedMesh)
    expect(batches.length).toBeGreaterThan(0)
    const retired=new Set<InstancedMesh>()
    for(const m of batches) m.addEventListener('dispose',()=>retired.add(m))
    for (const obj of first) {
      const mesh=obj as Mesh
      for (const attr of Object.values(mesh.geometry.attributes)) expect(attr.array.every(Number.isFinite)).toBe(true)
      if (!Array.isArray(mesh.material) && mesh.material.transparent) {
        expect(seen.get(mesh)).toBe('above')
        // A ceiling pipe alone can hide a missing organ on the left bank.
        const {position,response}=mesh.geometry.attributes
        if (mesh.name==='Gecko spring falls') {
          expect(mesh.geometry.attributes.fallBallistics.count).toBe(position.count)
          continue
        }
        if (mesh.name==='waterfall-mist') {
          expect(mesh.geometry.attributes.mistOrigin.count).toBeGreaterThan(0)
          continue
        }
        const heights=[]
        let lowest=Infinity
        for (let i=0;i<response.count;i++) {
          if (response.getX(i)===voice.bass) heights.push(position.getY(i))
          lowest=Math.min(lowest,position.getY(i)-.18*Math.abs(response.getY(i)))
        }
        expect(lowest+site.y).toBeGreaterThanOrEqual(site.tidal!.tidalHall!.sea)
        expect(heights.some(y=>y<=0)).toBe(true)
        expect(heights.some(y=>y>site.y)).toBe(true)
      }
    }
    expect(first.some(m=>m.name==='Gecko spring falls')).toBe(true)
    expect(first.some(m=>m.name==='waterfall-mist')).toBe(true)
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
    // Only the venue geometry is refitted. The warmed water meshes live
    // until disposal so streaming a detailed rock cannot rebuild shaders.
    for (const m of first) {
      if (m.name==='Gecko spring falls' || m.name==='waterfall-mist') {
        expect(m.parent).toBe(scene)
        expect(seen.get(m)).toBe('above')
      } else {
        expect(seen.has(m) || !!m.parent).toBe(false)
      }
    }
    expect(retired.size).toBe(batches.length)
    expect(fallWarms).toBe(1)
  } finally {
    venue.dispose()
    rock.geometry.dispose()
    for (const material of [rock.material].flat()) material.dispose()
  }
  expect(stopped).toBe(true)
  expect(scene.children).toHaveLength(0)
  expect(seen.size).toBe(count)
})
