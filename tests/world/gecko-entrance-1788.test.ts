import { beforeAll, afterEach, it, expect } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { buildTidalStone } from '../../src/world/terrain/caves/tidalClub'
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
