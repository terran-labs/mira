import { beforeAll, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics, type RAPIER } from '../../src/core/physics'
import { MiraBuggy, tyreGeometry } from '../../src/vehicles/MiraBuggy'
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
      clear.dispose()
      expect(world.colliders.len()).toBe(before)
      expect(slabObstacles(data)).toBeUndefined()
      world.free()
    }
  })

  function drive(side:number,speed:number,deckOnly=false) {
    const {game,terrain,world,step}=harness()
    const clear=slabSolids({game,data:{} as TerrainData},[site])
    const {ramp}=slabPlan(site)
    const z=side*.68
    // Aim a tyre at the shoulder. A centred bonnet straddles it,
    // putting the other tyre on the opposite side of the channel.
    const start=new Vector3(5.9,1.1,z+side*tyreGeometry(1).x)
    const car=new MiraBuggy(game,terrain,start,Math.PI/2)
    const input=game.input.state
    try {
      const solids:RAPIER.Collider[]=[]
      world.forEachCollider(c=>{ if (!c.parent()) solids.push(c) })
      // For the reference, expose the original deck on exactly the same
      // approaches. Leave the inclined channel, car and driver alone.
      if (deckOnly) for (const v of [-.68,.68]) {
        const shoulder=solids.find(c=>c.containsPoint({x:3.27,y:.25,z:v}))
        if (!shoulder) throw new Error('The drawn stone has no solid shoulder')
        shoulder.setEnabled(false)
      }
      const rock=solids.find(c=>c.isEnabled() && c.containsPoint({x:deckOnly ? 3 : 3.27,y:.25,z}))
      if (!rock) throw new Error('Missing contact surface')
      if (!deckOnly) for (const p of rock.vertices().filter((_,i)=>i%3===2))
        expect(side*p).toBeGreaterThanOrEqual(ramp.width/2-.00001)
      step(car,Math.ceil(1.6/FIXED_DT))
      const initial=car.body.translation().y
      let hit=false, high=initial, closest=Infinity, approach=0
      const advance=()=>{
        step(car)
        const p=car.body.translation()
        closest=Math.min(closest,p.x)
        high=Math.max(high,p.y)
      }
      // Set the approach speed once. From first contact the only
      // controls are the driver's brake, then reverse.
      car.body.setLinvel({x:-speed,y:0,z:0},true)
      for (let i=0;!hit && i<2/FIXED_DT;i++) {
        approach=-car.body.linvel().x
        advance()
        // The tread can stop the Buggy before the skid touches.
        for (const {grounded,point} of car.getWheelEffects()) {
          if (!grounded || point.y<=0) continue
          const surface=rock.projectPoint(point,false)
          if (surface && point.distanceTo(surface.point)<.005) hit=true
        }
        for (let j=0;j<car.body.numColliders();j++) {
          const part=car.body.collider(j)
          if (!part.isSensor() && rock.contactCollider(part,.005)) hit=true
        }
      }
      input.brakes=true
      for (let i=0;i<.8/FIXED_DT;i++) advance()
      const stopped=car.body.translation().x
      input.brakes=false
      input.y=-.6
      for (let i=0;i<1.6/FIXED_DT;i++) advance()
      const finish=car.body.translation().x
      const label=JSON.stringify({deckOnly,side,speed,approach,hit,rise:high-initial,closest,stopped,finish})
      console.info('Buggy at the ramp',label)
      expect(hit,'Buggy must reach the intended shoulder '+label).toBe(true)
      expect(closest,label).toBeGreaterThan(ramp.foot.u)
      expect(finish,label).toBeGreaterThan(stopped+1)
      expect(car.omniTireContacts,label).toBe(0)
      const q=new Quaternion().copy(car.body.rotation())
      for (const wheel of car.getWaterWheels()) {
        const hub=new Vector3(wheel.x,wheel.y,wheel.z).applyQuaternion(q)
        expect(finish+hub.x-Math.hypot(wheel.radius,wheel.width/2),label).toBeGreaterThan(ramp.foot.u)
      }
      return {rise:high-initial,label}
    } finally {
      car.dispose()
      clear.dispose()
      world.free()
    }
  }

  it.each([[1,2],[-1,2],[1,6],[-1,6]])(
    'lets a Buggy back away from shoulder %i after approaching at %i m/s',(side,speed)=>{
      // At walking pace the car should simply stop. At speed it pitches
      // against the bare deck too. Allow the stone at most 2 cm more.
      const limit=speed===2 ? .15 : drive(side,speed,true).rise+.02
      const {rise,label}=drive(side,speed)
      expect(rise,label).toBeLessThanOrEqual(limit)
    })
})
