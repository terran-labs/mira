import { expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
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
  return {ctx,home}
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
      for(let k=0;k<=(stand?0:Math.ceil(walker.duration*8));k++) {
        const p=walker.at(k/8,stand)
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
