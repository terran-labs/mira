import { beforeAll, describe, expect, it, vi } from 'vitest'
import { MeshStandardNodeMaterial, PerspectiveCamera, Scene } from 'three/webgpu'
import * as builder from '../meshBuilder'
import { makeTown } from './index'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../../core/physics'
import { LEVIATHAN_CHASSIS } from '../../../vehicles/cyber/Cyber'
import { settingsForRecipe } from '../../planetMap'
import { planetById } from '../../planetRecipes'
import { generateTerrain } from '../../terrain/generate'
import { HeightSampler, sealSeam } from '../../terrain/sampler'
import { applyRealHoleOpenings } from '../../terrain/caves/realHoles'
import { auditStructureClearance, type SpaceBasePlan } from '../grammar'
import { attachSpaceBaseCollider, buildGlassBuffer, OPAQUE_ARCH_ROLES, SPACE_BASE_PARTS } from '../meshBuilder'
import { resolveRoads } from '../roadLanding'
import { harness } from '../../../../tests/vehicles2/harness'
import { followRoute, resample, type P } from '../../../../tests/world/spaceBaseDriver'
import { buildColonySolidBuffer } from './paint'
import { surveyPlots } from './plots'
import { buildTown } from './masses'
import { colonyRoads, roadSampler, townRoutes, roadY, type Ground } from './roads'

const recipe = planetById('ares')!
const gravity = Number(recipe.values['world.gravity'])
const origin = { x: 0, y: 0, z: 0 }
const hub: P = [0,roadY,0]

beforeAll(initPhysics)

// Include the actual ground beyond the toe. Rotate its original triangles into
// the local frame so this test can't seal a gap by laying a flat floor under it.
function site(seed: number) {
  const data = generateTerrain(seed,settingsForRecipe(recipe))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data)
  const [cx,cz,yaw,level] = seed === 102488
    ? [-588,-736,Math.atan2(144,52),18.06] : [-904,356,2.8,24]
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const ground: Ground = (x,z) => sampler.heightAt(cx+c*x+s*z,cz+c*z-s*x)-level
  const verts: number[] = [], faces: number[] = []
  const half = Math.ceil(212/data.cell), stride = 2*half+1
  for (let j=-half;j<=half;j++) for (let i=-half;i<=half;i++) {
    const x = i*data.cell, z = j*data.cell, k = verts.length/3
    verts.push(c*x-s*z,sampler.heightAt(cx+x,cz+z)-level,c*z+s*x)
    if (i<half && j<half) faces.push(k,k+stride,k+1,k+1,k+stride,k+stride+1)
  }
  function attach(world: RAPIER.World) {
    world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(verts),new Uint32Array(faces))
      .setCollisionGroups(groups(GROUP_TERRAIN,GROUP_ALL)))
  }
  const normalAt = (x: number, z: number, out: { x:number, y:number, z:number }) => {
    sampler.normalAt(cx+c*x+s*z,cz+c*z-s*x,out)
    const nx = out.x
    out.x = c*nx-s*out.z
    out.z = s*nx+c*out.z
    return out
  }
  const town = {x:cx,z:cz,y:level,yaw}
  return { ground, attach, normalAt, sampler, town, plots:surveyPlots(town,sampler) }
}

function routes(plan: SpaceBasePlan, ground: Ground) {
  const roads = resolveRoads(plan.primitives,1)
  const ramps = plan.primitives.flatMap((p,i) => {
    if (p.kind!=='ramp') return []
    expect(p.halfWidth).toBeGreaterThanOrEqual(7)
    return [roads.get(i)!]
  })
  const approaches = ramps.slice(0,3).map(r => {
    const [x,,z] = r.points[0]
    const scale = 1+7/Math.hypot(x,z)
    const start: P = [x*scale,ground(x*scale,z*scale),z*scale]
    return [start,...r.points,hub]
  })
  if (ramps[3]) {
    const lookout = plan.primitives.find(p => p.kind==='deck' && p.y>roadY)
    if (lookout?.kind!=='deck') throw new Error('The spiral needs a turnaround')
    approaches.push([hub,...ramps[3].points,[lookout.x,lookout.y,lookout.z]])
  }
  return approaches
}

function checkTracks(world: RAPIER.World, route: P[], ground: Ground) {
  const path = resample(route,0.2)
  for (let i=0;i<path.length;i++) {
    const [x,y,z] = path[i]
    const a = path[Math.max(0,i-1)], b = path[Math.min(path.length-1,i+1)]
    const dx = b[0]-a[0], dz = b[2]-a[2]
    for (const side of [-1,1]) {
      const k = side*LEVIATHAN_CHASSIS.wheel.x/Math.hypot(dx,dz)
      const u = x+k*dz, v = z-k*dx
      // Before the road starts, follow the terrain on either side of the centreline.
      const offRoad = route[0]!==hub && Math.hypot(x,z)>Math.hypot(route[1][0],route[1][2])
      const surface = offRoad ? ground(u,v) : Math.max(y,ground(u,v))
      const ray = new RAPIER.Ray({x:u,y:surface+1,z:v},{x:0,y:-1,z:0})
      // A zero width query exactly on a shared triangle edge can miss both
      // faces. Check the contact patch one centimetre to either side as well.
      const hit = [0,0.01,-0.01].some(offset => {
        ray.origin.x = u+offset
        ray.origin.z = v+offset
        return world.castRay(ray,1.3,true) !== null
      })
      if (!hit) throw new Error(`No wheel support at ${u}, ${surface}, ${v}`)
    }
  }
}

for (const seed of [102488,558900]) describe('Rift '+seed, () => {
  let terrain: ReturnType<typeof site>
  beforeAll(() => { terrain = site(seed) })
  const look = 'Spoke town'
  const run = seed===102488 ? 152 : 96
  it.each([1,2,3])('drops an unfinished town after level %i when the player leaves', async count => {
    const world = new RAPIER.World({x:0,y:gravity,z:0})
    const game = { scene:new Scene(), camera:new PerspectiveCamera(), world }
    const materials = { solid:new MeshStandardNodeMaterial(), glass:new MeshStandardNodeMaterial() }
    const stop = vi.fn()
    // Keep the painter in flight through cancellation, even on a fast machine.
    vi.stubGlobal('Worker',class { postMessage() {} terminate = stop })
    const glass = vi.spyOn(builder,'buildGlassBuffer')
    const disposed = vi.fn()
    try {
      const part = await makeTown({ game, ground:terrain.sampler, plan:{town:terrain.town}, materials }, () => {
        if (glass.mock.calls.length<count) return false
        for (const result of glass.mock.results) {
          if (result.type==='return') result.value?.addEventListener('dispose',disposed)
        }
        return true
      })
      expect(part).toBeUndefined()
      expect(stop).toHaveBeenCalledTimes(1)
      expect(disposed).toHaveBeenCalledTimes(count)
      expect(world.colliders.len()).toBe(0)
      expect(game.scene.children).toHaveLength(0)
    } finally {
      glass.mockRestore()
      vi.unstubAllGlobals()
      materials.solid.dispose()
      materials.glass.dispose()
      world.free()
    }
  })

  it('removes a partially attached town when the player leaves during collision setup', async () => {
    const world = new RAPIER.World({x:0,y:gravity,z:0})
    const game = { scene:new Scene(), camera:new PerspectiveCamera(), world }
    const materials = { solid:new MeshStandardNodeMaterial(), glass:new MeshStandardNodeMaterial() }
    try {
      const part = await makeTown({game, ground:terrain.sampler, plan:{town:terrain.town}, materials},
        () => world.colliders.len() > 1)
      expect(part).toBeUndefined()
      expect(world.colliders.len()).toBe(0)
      expect(game.scene.children).toHaveLength(0)
    } finally {
      materials.solid.dispose()
      materials.glass.dispose()
      world.free()
    }
  })

  it(look+' has finite indexed meshes within the settlement budget', () => {

    for (const lod of ['near','middle','far'] as const) {
      const built = buildTown(terrain.ground,terrain.plots,lod,run)
      const buffers = [buildColonySolidBuffer(built),buildGlassBuffer(built)!]
      if (built.garden) buffers.push(built.garden)
      const paint = buffers[0].getAttribute('aPaint')
      // A whole facade that glows like a lamp obliterates its windows at dusk.
      let start = 0
      for (const role of OPAQUE_ARCH_ROLES) {
        const end = start+built.meshes[role].positions.length/3
        if (role==='shell' || role==='accent') {
          const limit = role==='accent' ? end-6*built.spillQuads : end
          for (let i=start;i<limit;i++) {
            const part = SPACE_BASE_PARTS[Math.round(255*paint.getW(i))]
            if (part.surface[2]!==0) throw new Error('Self-lit cladding on '+role)
          }
        }
        start = end
      }
      let triangles = 0, draws = 0
      for (const buffer of buffers) {
        const position = buffer.getAttribute('position')
        for (const attribute of Object.values(buffer.attributes)) expect(attribute.array.every(Number.isFinite)).toBe(true)
        const index = buffer.getIndex()!
        expect(index.array.every(i => i<position.count)).toBe(true)
        triangles += index.count/3
        draws += Math.max(1,buffer.groups.length)
        buffer.dispose()
      }
      expect(triangles).toBe(built.triangleCount)
      expect(triangles).toBeLessThanOrEqual(lod === 'near' ? 145000 : lod === 'middle' ? 50000 : 40000)
      expect(draws).toBe(lod==='near' ? 3 : 2)
    }
  })

  it(look+' carries the Leviathan from every approach to the hub and up any lookout', () => {
    const built = buildTown(terrain.ground,terrain.plots,'near',run,true)
    expect(auditStructureClearance(built.plan)).toEqual([])
    expect(built.collider.vertices.every(Number.isFinite)).toBe(true)
    const paths = routes(built.plan,terrain.ground)
    expect(paths.length).toBe(4)
    for (const path of paths) for (const route of [path,[...path].reverse()]) {
      const h = harness(gravity,false)
      try {
        Object.assign(h.terrain,{ heightAt: terrain.ground, normalAt: terrain.normalAt })
        terrain.attach(h.world)
        attachSpaceBaseCollider(h.world,built,origin,0)
        h.world.step()
        if (route===path) checkTracks(h.world,path,terrain.ground)
        const error = followRoute(h,route,look,'cyber',3,gravity)
        expect.soft(error,look+' from '+route[0]+' to '+route.at(-1)).toBeNull()
      } finally { h.world.free() }
    }
  })
})

it('keeps truck wheels on their own spiral turn across the world seam', () => {
  const town = {x:1012,y:18,z:-1012,yaw:1.234}
  const ground = {heightAt: () => town.y}
  const height = roadSampler(town,ground,2048,colonyRoads(()=>0))
  const routes = townRoutes(town,ground)
  for (const path of Object.values(routes)) for (const {x,y,z} of path) {
    expect(height(x-2048,z+2048,y)).toBeCloseTo(Math.max(town.y,y),4)
  }
  expect(height(town.x+410,town.z)).toBeUndefined()
})

it('leaves out an entire home over a steep interior vertex', () => {
  const town = {...origin,yaw:0}
  const data = {cell:4,size:2048}
  const flat = surveyPlots(town,{data,heightAt:()=>0})
  const home = flat.find(l=>l.use==='house')!
  const u = Math.round(home.x/data.cell)*data.cell, v = Math.round(home.z/data.cell)*data.cell
  const occupied = (rise: number) => surveyPlots(town,{data,
    heightAt:(x,z)=>rise*Math.max(0,1-(Math.abs(x-u)+Math.abs(z-v))/data.cell),
  }).some(l=>l.x===home.x && l.z===home.z)
  expect(occupied(3)).toBe(true)
  expect(occupied(3.1)).toBe(false)
})

it('carries the downhill end of a house entrance into the sand', () => {
  const town = {x:0, y:0, z:0, yaw:0}
  const heightAt = (_x: number, z: number) => (94-z)*0.2
  const plots = surveyPlots(town,{heightAt,data:{cell:4,size:2048}})
  const home = plots.find(l => l.row===1 && l.index===3)!
  const built = buildTown(heightAt,[home],'middle')
  const deck = built.meshes.deck.positions
  // The entrance faces the avenue. At the downhill end even the
  // outermost corner must have a wall extending into the slope.
  let bottom = Infinity
  for (let i=0;i<deck.length;i+=3) {
    if (deck[i]>10 && deck[i]<11 && deck[i+2]>99 && deck[i+2]<100)
      bottom = Math.min(bottom,deck[i+1]-heightAt(deck[i],deck[i+2]))
  }
  expect(bottom).toBeLessThanOrEqual(0)
})
