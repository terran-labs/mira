import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { buildDesertFloraLayout } from '../../src/world/terrain/biomeFlora/desertLayout'
import { PlantSpace } from '../../src/world/terrain/plantSpace'
import { LIZARDS } from '../../src/world/creatures/drylandFauna/lizards'
import { world, type Site } from '../../src/world/creatures/drylandFauna/lizards/habitat'
import type { Slide } from '../../src/world/creatures/drylandFauna/lizards/grove'
import { grounded, paddleGeometry } from '../../src/world/creatures/drylandFauna/lizards/paddles'
import { sharedTerrain } from './sharedTerrain'

type CoverLayer={
  spec:{motes?:boolean;growsOnRock?:boolean}
  activeCount:number;activeSlots:Int32Array;slotOrigin:Float32Array;slotParam:Float32Array
}

// A stone came through the broad end of the fallen blade in the public
// Desert. In the same world a tuft grew through the moving board.
it('keeps stones off the whole dry blade and clears the start, turns and foot of the run',()=>{
  applyPlanet('desert',558900)
  snapSeaLevel()
  const data=sharedTerrain(558900,currentTerrainSettings())
  const camera=new T.PerspectiveCamera(),scene=new T.Scene(),sampler=new HeightSampler(data)
  const h=(x:number,z:number)=>sampler.heightAt(x,z)
  const {stillWater}=faunaGround(sampler,0)
  const space=new PlantSpace(data.size)
  buildDesertFloraLayout(data,sampler,stillWater,undefined,{space})
  const cover=new GroundCover(scene,sampler,camera,()=>1,null,undefined,false)
  cover.sliceMs=Infinity
  cover.setLevel(3)
  camera.position.set(341.44,17.07,-141.34)
  cover.update()
  const lizards=drain(LIZARDS.create({game:{scene,camera} as Game,data,sampler,stillWater,
    liquidHeightAt:stillWater,desertPlants:space}))
  const geometry=paddleGeometry(0)
  try {
    const {slides}=scene.getObjectByName('Desert Lizards')!.userData.fauna as {slides:Map<Site,Slide>}
    const {layers}=cover as unknown as {layers:CoverLayer[]}
    function coverAt(x:number,z:number) {
      camera.position.set(x,h(x,z)+2,z)
      cover.update()
      return layers.filter(l=>!l.spec.motes).flatMap(l=>
        Array.from(l.activeSlots.subarray(0,l.activeCount),s=>({
          x:l.slotOrigin[3*s],z:l.slotOrigin[3*s+2],
          r:l.spec.growsOnRock ? .39*l.slotParam[4*s+1] : .25,
        })))
    }
    let neighbours=0,blades=0,lip=0,run=0,foot=0
    for(const [site,slide] of slides) {
      const {x,z}=world(site,slide.foot.u,slide.foot.v)
      const a=Math.atan2(site.dz,site.dx)+slide.uphill,c=Math.cos(a),s=Math.sin(a)
      const nearby=coverAt(x,z)
      neighbours+=nearby.length
      for(const q of nearby) {
        const u=c*(q.x-x)+s*(q.z-z),v=c*(q.z-z)-s*(q.x-x)
        const outside=Math.max(0,Math.abs(v)-3.5)
        if (Math.hypot(outside,u-slide.length)<q.r+.86) lip++
        if (Math.hypot(outside,u)<q.r+.86) foot++
        if (u>=0 && u<=slide.length && outside<q.r) run++
      }
    }
    const v=new T.Vector3(),attr=geometry.getAttribute('position')
    for(const fan of [...slides.values()].flatMap(slide=>slide.plants)) {
      const {x,z}=fan.landing
      const p=grounded(x,z,fan.direction,fan.length,h)
      const rotation=new T.Quaternion().setFromEuler(new T.Euler(p.roll,-p.bearing,p.pitch,'YZX'))
      for(const q of coverAt(x,z)) {
        if(Math.hypot(q.x-x,q.z-z)>fan.length+q.r) continue
        // Check the rendered outline on its actual slope, including the
        // curled tip. The interior grid catches stones inside the outline.
        for(let i=0;i<attr.count;i++) {
          v.fromBufferAttribute(attr,i).multiplyScalar(fan.length).applyQuaternion(rotation)
          if(Math.hypot(q.x-x-v.x,q.z-z-v.z)<q.r) {blades++;break}
        }
      }
    }
    expect(neighbours).toBeGreaterThan(0)
    expect({blades,lip,run,foot}).toEqual({blades:0,lip:0,run:0,foot:0})
  } finally {
    geometry.dispose()
    lizards.dispose()
    cover.dispose()
    applyPlanet('volcanic',1)
    snapSeaLevel()
  }
})
