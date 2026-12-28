import { expect, it } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { CREATURE_ASIDE, CREATURE_PLANS, CREATURE_VISIT } from '../../shared/creatureEvents'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { meetReply, meetThrough } from '../../src/world/creatures/meet'
import { lilySteps } from '../../src/world/creatures/mireFauna/waterLife'
import { lilySwim, PERIOD } from '../../src/world/creatures/mireFauna/waterLife/motion'
import type { Pool } from '../../src/world/creatures/mireFauna/waterLife/pool'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { worldSeaKind } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

const home: Pool = { x:0,z:0,dx:1,dz:0,water:0,floor:-3,foot:-3,size:1024,phase:0 }
const start = 1800000000

it('keeps the cloud and the trio in their own lanes, clear of a parked hull through a whole round', () => {
  const car = {id:1,x:1.35,y:.13,z:.35,beam:1.08,hull:2.5}
  let worst = 0, hidden = 0, inside = 0, contacts = 0, samples = 0
  for (const hz of [20,30,60]) for (const cars of [[],[car]]) {
    const swim = lilySwim(0)
    const all = [...swim.shrimp,...swim.fish]
    const last = all.map(() => new Vector3())
    for (let j=0; j<=PERIOD*hz; j++) {
      swim.sample(home,start+j/hz,cars)
      for (let i=0; i<all.length; i++) {
        const a = all[i]
        samples++
        if (!a.visible) hidden++
        if (j) worst = Math.max(worst,Math.hypot(a.x-last[i].x,a.y-last[i].y,a.z-last[i].z))
        last[i].set(a.x,a.y,a.z)
        if (a.y > home.water || a.y < home.floor || Math.hypot(a.x,a.z) > 4.1) inside++
        if (cars.length && Math.hypot(a.x-car.x,a.z-car.z) < car.hull && a.y > car.y-car.beam) inside++
        for (let k=0; k<i; k++) {
          const b = all[k]
          if ((a.x-b.x)**2+(a.y-b.y)**2+(a.z-b.z)**2 < ((a.length+b.length)/2)**2) contacts++
        }
      }
    }
  }
  console.info('Lily pools', {samples,hidden,inside,contacts,worst})
  expect({hidden,inside,contacts}).toEqual({hidden:0,inside:0,contacts:0})
  expect(worst).toBeLessThan(.5)
})

it('gives a late visitor the same wave and bonnet arc, and drops them on a fresh welcome', () => {
  const swim = lilySwim(0)
  const event = {plan:CREATURE_PLANS.mireWater,group:0,who:1,start,end:start+6}
  setCreatureRoom({active:()=>true,speaksFor:()=>false,send(){}})
  try {
    resetCreatureEvents([{...event,member:0,kind:CREATURE_ASIDE,x:0,z:-10},
      {...event,member:1,kind:CREATURE_VISIT,x:32,z:4}])
    for (let i=0;i<=66;i++) swim.sample(home,start+i/30,[])
    const late = lilySwim(0)
    late.sample(home,start+2.2,[])
    expect(late.shrimp).toEqual(swim.shrimp)
    expect(late.fish).toEqual(swim.fish)
    expect(late.fish[1].bonnet).toBe(true)
    // The nose is +X. Positive yaw turns it towards the ripple at negative Z.
    expect(-Math.sin(late.shrimp[0].yaw)).toBeLessThan(-.6)
    resetCreatureEvents([])
    late.sample(home,start+2.2,[])
    expect(late.fish[1].bonnet).toBe(false)
    expect(Math.abs(Math.sin(late.shrimp[0].yaw))).toBeLessThan(.5)
  } finally {
    resetCreatureEvents([])
    setCreatureRoom(undefined)
  }
})

it('opens both public Mire visits beside the animals and freezes their poses on pause', () => {
  const seed = canonicalSeed('swamp')
  const settings = settingsForRecipe(PLANETS.find(p=>p.id==='swamp')!)
  const sampler = new HeightSampler(sharedTerrain(seed,settings)), { data } = sampler
  const camera = new PerspectiveCamera(), scene = new Scene(), up = new Vector3()
  const game = {scene,camera,isPaused:false}
  const surface = () => worldLavaAltitude.value
  const land = {size:data.size, liquidHeightAt:surface, lavaAt:()=>false,
    heightAt:(x:number,z:number)=>sampler.heightAt(x,z), upAt:(x:number,z:number)=>sampler.normalAt(x,z,up).y}
  const kind = worldSeaKind.value
  params.set(worldSeaKind.def.id,1)
  const family = drain(lilySteps({game:game as unknown as Game,sampler,data,liquidHeightAt:surface}))
  try {
    for (const name of ['glow-shrimp','archerfish']) for (const aspect of [1.6,390/844]) {
      const link = meetReply(name,()=>family.whereabouts(name),start,land,aspect)
      if (!link?.position || !link.pose) throw Error('No view of '+name)
      if (name === 'archerfish' && aspect < 1) {
        expect(link.pose.y).toBeGreaterThan(surface())
        const {p,swim} = family.pools[0]
        const blossom = {x:p.x+1.83*p.dx+.58*p.dz, y:p.water+.55, z:p.z+1.83*p.dz-.58*p.dx}
        for (const point of [...swim.fish,blossom]) {
          const {at,up,ahead} = meetThrough(link.pose,point.x,point.y,point.z,aspect,data.size)
          expect(ahead > 0 && at > 0 && at < 1 && up > 0 && up < 1).toBe(true)
        }
      } else expect(link.pose.y).toBeLessThan(surface())
      expect(link.position.y).toBeGreaterThan(surface())
      camera.position.set(link.pose.x,link.pose.y,link.pose.z)
      family.update(1)
      const metres = wrapDistance(link.position.x,link.position.z,link.animal.x,link.animal.z,data.size)
      expect(metres).toBeGreaterThanOrEqual(8-1e-6)
      expect(metres).toBeLessThanOrEqual(15+1e-6)
      console.info(name,aspect,metres,link.position,link.pose)
    }
    const pool = family.pools[0]
    const before = JSON.stringify(pool.swim)
    game.isPaused = true
    family.update(6)
    expect(JSON.stringify(pool.swim)).toBe(before)
  } finally {
    family.dispose()
    params.set(worldSeaKind.def.id,kind)
  }
})
