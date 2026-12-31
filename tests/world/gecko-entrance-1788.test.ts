import { boulders, formations, TIDAL_TOTEMS, GECKO_SIGNS } from '../../src/world/terrain/caves/tidalProps'
import { raveRays } from '../../src/world/terrain/mireFlora/tidalLight'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { drain } from '../../src/core/sliced'
import { circleSteps } from '../../src/world/terrain/mireFlora/geckoSites'
import { geckoResident } from '../../src/world/terrain/mireFlora/geckoWildlife'
import { walkableFloor, placeShield } from '../../src/world/terrain/mireFlora/tidalClearance'
import { clubCast, raveSkin } from '../../src/world/terrain/mireFlora/tidalCrowd'
import { tidalSeats } from '../../src/world/terrain/mireFlora/tidalSeats'
import { createCreatureShieldState, createShieldBounce, stepCreatureShield } from '../../src/world/creatures/shield'
import { beforeAll, afterEach, it, expect } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { buildTidalStone, isSafeDriveLane } from '../../src/world/terrain/caves/tidalClub'
import { toWorld } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterEach(() => { applyPlanet('volcanic',1); snapSeaLevel() })

it.each([false,true])('closes every stone with opposing paired edges, collision=%s', collision => {
  const {vertices,indices} = buildTidalStone(true,collision)
  const size = vertices.length/3, edges = new Set<number>()
  const a = new Vector3(), b = new Vector3(), c = new Vector3()
  for (let i=0;i<indices.length;i+=3) {
    a.fromArray(vertices,3*indices[i])
    b.fromArray(vertices,3*indices[i+1])
    c.fromArray(vertices,3*indices[i+2])
    if (!(b.sub(a).cross(c.sub(a)).lengthSq()>1e-12)) throw Error('Collapsed face '+i)
    for (let j=0;j<3;j++) {
      const key = indices[i+j]*size+indices[i+(j+1)%3]
      if (edges.has(key)) throw Error('Repeated oriented edge '+key)
      edges.add(key)
    }
  }
  for (const key of edges) {
    if (!edges.has(key%size*size+Math.floor(key/size))) throw Error('Open edge '+key)
  }
})

it('keeps each boulder, column, sign and booth convex with outward contact faces',()=>{
  const {vertices,indices}=buildTidalStone(true,true)
  // Isolate connected components by shared vertices. An inward face or a
  // concavity puts at least one vertex in front of a supporting plane.
  const parent=Int32Array.from({length:vertices.length/3},(_,i)=>i)
  function root(i:number) {
    while(parent[i]!==i) i=parent[i]=parent[parent[i]]
    return i
  }
  for(let i=0;i<indices.length;i+=3){
    const a=root(indices[i])
    parent[root(indices[i+1])]=a
    parent[root(indices[i+2])]=a
  }
  const parts=new Map<number,{points:Set<number>;faces:number[]}>()
  for(let i=0;i<indices.length;i+=3){
    const id=root(indices[i])
    if(!parts.has(id)) parts.set(id,{points:new Set(),faces:[]})
    const part=parts.get(id)!
    part.faces.push(i)
    for(let k=0;k<3;k++) part.points.add(indices[i+k])
  }
  const point=(i:number)=>new Vector3().fromArray(vertices,3*i)
  const delta=new Vector3()
  const remaining=[...boulders.map(([x,z])=>({x,z})),...formations,...TIDAL_TOTEMS,...GECKO_SIGNS,{x:0,z:-5.1}]
  for(const part of parts.values()){
    let volume=0
    const points=Array.from(part.points,point)
    // The connected shoreline and two arched gate ribs also have closed
    // outward winding, but their slopes may curve inwards.
    const centre=points.reduce((sum,p)=>sum.add(p),new Vector3()).divideScalar(points.length)
    const match=remaining.findIndex(p=>Math.hypot(p.x-centre.x,p.z-centre.z)<.2)
    const obstacle=match>=0
    for(const i of part.faces){
      const a=point(indices[i]),b=point(indices[i+1]),c=point(indices[i+2])
      const normal=b.sub(a).cross(c.sub(a))
      volume+=a.dot(normal)
      if(!obstacle) continue
      normal.normalize()
      for(const p of points) if(delta.subVectors(p,a).dot(normal)>1e-4)
        throw Error('Inward or concave contact at '+a.toArray())
    }
    expect(volume).toBeGreaterThan(0)
    if(obstacle) remaining.splice(match,1)
  }
  expect(remaining).toEqual([])
})

it.each([755146,517214,7])('sweeps a buggy from the beach and a boat through the river on Mire %i',seed=>{
  applyPlanet('swamp',seed)
  snapSeaLevel()
  const data = sharedTerrain(seed,currentTerrainSettings(),{sealed:true})
  const cave = data.caverns!.find(c=>c.tidalHall)!
  const h = cave.tidalHall!, sea = seaLevel(), terrain = new HeightSampler(data)
  const {collider} = buildCavernVolume(data,cave,1)
  const world = createWorld(9.81)
  const at = (x:number,z:number)=>toWorld(cave,h.s-z,h.t+x,{x:0,z:0})
  const yaw = Math.atan2(-cave.dirX,-cave.dirZ)
  const rot = {x:0,y:Math.sin(yaw/2),z:0,w:Math.cos(yaw/2)}
  try {
    createTerrainColliders(world,data)
    world.createCollider(RAPIER.ColliderDesc.trimesh(collider.vertices,collider.indices,RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setTranslation(cave.centreX,0,cave.centreZ))
    world.step()
    const car = new RAPIER.Cuboid(1,.7,1.75), boat = new RAPIER.Cuboid(3.2,1.3,1.9)
    let last = 0
    for (let z=h.s+4;z>=5;z-=.35) {
      let floor = 0
      for (const dx of [-.85,.85]) for (const dz of [-1.25,1.25]) {
        const p = at(7.3+dx,z+dz)
        const hit = world.castRay(new RAPIER.Ray({...p,y:sea+2.2},{x:0,y:-1,z:0}),3,true)
        if (!hit || hit.timeOfImpact>1.79) throw Error('Wet wheel at '+z)
        floor += (2.2-hit.timeOfImpact)/4
      }
      if (last) expect(Math.abs(last-floor)).toBeLessThan(.17)
      last=floor
      expect(world.intersectionWithShape({...at(7.3,z),y:sea+floor+1.05},rot,car),'chassis '+z).toBeNull()
      if (z<15) continue
      for (const x of [-6,-3,0]) {
        const p = at(x,z)
        expect(terrain.heightAt(p.x,p.z)).toBeLessThan(sea-.6)
      }
      expect(world.intersectionWithShape({...at(-3,z),y:sea+.5},rot,boat),'channel '+z).toBeNull()
    }
  } finally { world.free() }
})

it('protects the submitted pose, including the moving crowd and parented riders',()=>{
  applyPlanet('swamp',755146)
  snapSeaLevel()
  const data=sharedTerrain(755146,currentTerrainSettings(),{sealed:true})
  const [site]=drain(circleSteps(new HeightSampler(data),()=>seaLevel()))
  const floor=walkableFloor(site), sea=seaLevel()-site.y
  const skin=raveSkin(), seats=tidalSeats([],sea)
  const cast=drain(clubCast(true,false,[],sea,skin,755146,floor.constrain))
  const frame=new Matrix4().makeRotationY(.71).setPosition(site.x,site.y,site.z)
  const pose=new Matrix4(), shield=geckoResident(0,0,0)
  const start=seats.map(()=>new Vector3()), expected=new Vector3()
  const last=seats.map(()=>new Vector3())
  const sample=new Vector3()
  const moved=new Set<number>()
  let rider=false
  for (let tick=0;tick<384;tick++) {
    cast.update(tick*.25,[],frame,{x:12,z:16})
    for(let i=0;i<cast.bodies.count;i++){
      cast.bodies.getMatrixAt(i,pose)
      const p=placeShield(shield,pose,frame)
      expected.setFromMatrixPosition(pose)
      if (seats[i].parent>=0) rider=true
      else if (!seats[i].climb) {
        if (!tick) last[i].copy(expected)
        for (let j=1;j<=8;j++) {
          sample.lerpVectors(last[i],expected,j/8)
          if (isSafeDriveLane(sample.x,sample.z) || !floor.clear(sample.x,sample.z)) throw Error('Obstacle crossed by seat '+i+' at '+tick)
        }
        last[i].copy(expected)
      }
      if (p.distanceTo(expected.applyMatrix4(frame))>1e-5) throw Error('Stale field')
      if (seats[i].kind==='roam') {
        if (!tick) start[i].copy(p)
        if (p.distanceTo(start[i])>1) moved.add(i)
      }
      if (!i) {
        const out=createShieldBounce()
        expect(stepCreatureShield(createCreatureShieldState(),{x:p.x,y:p.y,z:p.z,radius:shield.bounds.radius,naturalEscape:false},
          [{id:1,x:p.x+1,y:p.y,z:p.z,radius:1,vx:-3,vz:0}],tick+1,1,out)).toBe(true)
        expect(out.vx).toBeGreaterThan(0)
      }
    }
  }
  expect(rider).toBe(true)
  expect(moved.size).toBe(seats.slice(0,cast.bodies.count).filter(s=>s.kind==='roam').length)
  skin.material.dispose()
  for (const m of [cast.bodies,...cast.wardrobe.meshes]) { m.dispose(); m.geometry.dispose() }
})

it.each([3,6])('shares normalized moving rays across the shaft and both receivers (%i)',count=>{
  const rig=raveRays(count)
  rig.focus([{point:new Vector3(3,8,-2),normal:new Vector3(0,-1,0)}],-1.38)
  rig.sweep(0,1)
  const first=rig.data[1].clone()
  rig.sweep(1,1)
  expect(rig.data[1].equals(first)).toBe(false)
  for(let i=0;i<count;i++){
    const dir=rig.data[3*i+1]
    expect(Math.hypot(dir.x,dir.y,dir.z)).toBeCloseTo(1,6)
    expect(dir.w).toBeGreaterThan(0)
    expect(rig.data[3*i+2].w).toBeGreaterThan(0)
  }
})
