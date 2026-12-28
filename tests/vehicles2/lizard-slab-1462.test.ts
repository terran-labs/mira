import { beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics, type RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { TerrainData } from '../../src/world/terrain/generate'
import { drain } from '../../src/core/sliced'
import { sandSheet, sandstoneSteps, slabObstacles, slabSolids } from '../../src/world/creatures/drylandFauna/lizards/slab'
import { slabPlan } from '../../src/world/creatures/drylandFauna/lizards/slabPlan'
import { harness } from './harness'

beforeAll(async () => { await initPhysics() })

const site={x:0,y:0,z:0,dx:1,dz:0,seed:907400,shore:true}

describe('Sandstone beside the lizards’ pond',()=>{
  it('keeps the apron of sand at the foot when the pond is high above sea level',()=>{
    const shape=(y:number)=>{
      const home={...site,y,rampY:y-.25}
      const sheet=sandSheet()
      const data={size:20,cell:1,resolution:21,volcanic:new Float32Array(21*21)} as TerrainData
      const mesh=drain(sandstoneSteps(home,slabPlan(home),(x,z)=>y-x/16+z/32,true,false,sheet,data))
      mesh.dispose()
      expect(sheet.indices.length).toBeGreaterThan(0)
      return sheet.positions
    }
    const low=shape(0), high=shape(20)
    let gap=0
    for(let i=1;i<low.length;i+=3) gap=Math.max(gap,Math.abs(low[i]-high[i]))
    expect(gap).toBeLessThan(.001)
  })

  it('stops a Buggy or supports it above the stone from all four sides',()=>{
    const data={} as TerrainData
    const other={} as TerrainData
    const {game,terrain,world,step}=harness()
    const rocks:RAPIER.Collider[]=[]
    const before=world.colliders.len()
    const clear=slabSolids({data,game},[site])
    world.forEachCollider(c=>{ if (c.translation().y===site.y) rocks.push(c) })
    try {
      expect(slabObstacles(data)?.length).toBeGreaterThan(0)
      expect(slabObstacles(other)).toBeUndefined()
      expect(rocks.length).toBeGreaterThan(0)
      for (const speed of [2,18]) for (const heading of [0,Math.PI/2,Math.PI,-Math.PI/2]) {
        const x=Math.sin(heading), z=Math.cos(heading)
        const radius=speed===2 ? 5.8 : 13
        const car=new MiraBuggy(game,terrain,new Vector3(x*radius,1.1,z*radius),heading)
        try {
          step(car,Math.ceil(1.6/FIXED_DT))
          let closest=Infinity, touched=false
          car.body.setLinvel({x:-speed*x,y:0,z:-speed*z},true)
          for (let i=0;i<3/FIXED_DT;i++) {
            const pos=car.body.translation()
            const d=pos.x*x+pos.z*z
            game.input.state.y=!touched && speed===2 ? .12 : 0
            closest=Math.min(closest,d)
            step(car)
            if (car.omniTireContacts && d<5.6) touched=true
            if (rocks.some(r=>r.containsPoint(car.body.translation()))) throw new Error('Buggy centre entered the slab')
            if (!touched) for (let j=0;j<car.body.numColliders();j++) {
              const part=car.body.collider(j)
              if (part.isSensor()) continue
              if (rocks.some(r=>r.contactCollider(part,.015))) touched=true
            }
          }
          // A run that stopped short proves nothing.
          const label=JSON.stringify({speed,heading,closest})
          expect(touched,label).toBe(true)
          for (let j=0;j<car.body.numColliders();j++) {
            const part=car.body.collider(j)
            if (part.isSensor()) continue
            for (const rock of rocks) expect(rock.contactCollider(part,0)?.distance ?? 0,label).toBeGreaterThan(-.035)
          }
        } finally {
          game.input.state.y=0
          car.dispose()
        }
      }
    } finally {
      clear()
      expect(world.colliders.len()).toBe(before)
      expect(slabObstacles(data)).toBeUndefined()
      world.free()
    }
  })
})
