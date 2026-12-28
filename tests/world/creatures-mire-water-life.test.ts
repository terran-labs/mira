import { expect, it } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { CREATURE_ASIDE, CREATURE_PLANS, CREATURE_VISIT } from '../../shared/creatureEvents'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { buildWaves, waveOffset, wavePhases } from '../../shared/water/waves'
import { wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { meetReply, meetSteps, meetThrough } from '../../src/world/creatures/meet'
import type { MeetSoFar } from '../../src/world/Terrain'
import { lilySteps } from '../../src/world/creatures/mireFauna/waterLife'
import { archerfish } from '../../src/world/creatures/mireFauna/waterLife/archerfish'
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

it('keeps each archerfish just under the moving surface and starts the arc at the waterline', () => {
  const waves = buildWaves({tileSize:home.size, height:.58, length:16, direction:1.15, gravity:9.81, seed:canonicalSeed('swamp')})
  const period = Math.max(...waves.components.map(c => 2*Math.PI/c.omega))
  const phases: number[] = []
  const surface = (x: number,z: number) => home.water+waveOffset(waves,phases,x,z)
  const swim = lilySwim(0,surface)
  const rig = archerfish(), point = new Vector3()
  let shallow = Infinity, deep = -Infinity, lipError = 0, streams = 0
  for (let frame=0; frame<=Math.ceil(period*30); frame++) {
    const t = frame/30
    wavePhases(waves,t,phases)
    swim.sample(home,start+t,[],false)
    for (const a of swim.fish) {
      rig.root.position.set(a.x,a.y,a.z)
      rig.root.rotation.set(a.roll,a.yaw,a.pitch,'YZX')
      rig.root.scale.setScalar(a.length/30)
      rig.pose(a.phase,a.turn,a.act)
      // Check the top of the back and the dorsal fin in the posed skin.
      for (const [x,y] of [[-.4,4.46],[-4.43,5.31]]) {
        rig.bones[0].localToWorld(point.set(x,y,0))
        const depth = surface(point.x,point.z)-point.y
        if (a.time < 0 || a.time > .63) shallow = Math.min(shallow,depth)
        deep = Math.max(deep,depth)
      }
      if (a.time >= 0 && a.time <= .63) {
        rig.bones[1].localToWorld(point.set(9.06,.52,0))
        lipError = Math.max(lipError,Math.abs(surface(point.x,point.z)-point.y))
        streams++
      }
    }
  }
  expect(shallow).toBeGreaterThanOrEqual(0)
  expect(deep).toBeLessThanOrEqual(.1)
  expect(streams).toBeGreaterThan(0)
  expect(lipError).toBeLessThan(.005)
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

it('faces the pond from its first dry bay even when the look ends before the first parking ring', () => {
  const seed = canonicalSeed('swamp'), settings = settingsForRecipe(PLANETS.find(p=>p.id==='swamp')!)
  const sampler = new HeightSampler(sharedTerrain(seed,settings)), { data } = sampler
  const game = {scene:new Scene(),camera:new PerspectiveCamera(),isPaused:false}
  const up = new Vector3(), water = worldLavaAltitude.value
  let wave = 0
  const land = {size:data.size, liquidHeightAt:()=>water+wave, lavaAt:()=>false,
    heightAt:(x:number,z:number)=>sampler.heightAt(x,z), upAt:(x:number,z:number)=>sampler.normalAt(x,z,up).y}
  const kind = worldSeaKind.value
  params.set(worldSeaKind.def.id,1)
  const family = drain(lilySteps({game:game as unknown as Game,sampler,data,liquidHeightAt:land.liquidHeightAt}))
  try {
    for (const name of ['glow-shrimp','archerfish']) for (const aspect of [1.6,390/844]) {
      let fallback: MeetSoFar | undefined
      const ask = () => family.whereabouts(name)
      const steps = meetSteps(name,ask,start,land,aspect,[],0,undefined,one => { fallback = one })
      const began = performance.now()
      steps.next()
      steps.return(undefined)
      const plain = fallback?.start()
      if (!plain?.pose) throw Error('No first view of '+name)
      const ms = performance.now()-began
      const {x,z} = plain.position, aim = ask()!
      const distance = wrapDistance(x,z,aim.x,aim.z,data.size)
      expect(distance).toBeLessThanOrEqual(15+1e-6)
      expect(Math.cos(plain.heading-Math.atan2(x-aim.x,z-aim.z))).toBeGreaterThan(.99)
      expect(plain.pose.y).toBeLessThan(land.liquidHeightAt())
      expect(plain.position).toEqual(meetReply(name,ask,start,land,aspect,[],0)?.position)
      console.info('First bay',name,aspect,{distance,ms})
    }
    const from = (name: string) => family.whereabouts(name)!.y
    const fish = from('archerfish'), shrimp = from('glow-shrimp')
    wave = .5
    expect(from('archerfish')-fish).toBeCloseTo(wave)
    expect(from('glow-shrimp')).toBe(shrimp)
  } finally {
    family.dispose()
    params.set(worldSeaKind.def.id,kind)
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
      expect(link.pose.y).toBeLessThan(surface())
      // Both screen shapes now open under the reflection. A whole
      // swimmer must stay in view, including through grazing and turns.
      const {p,swim} = family.pools[0], pose = link.pose
      for (let i = 0; i < 12; i++) for (const dt of [0, 3]) {
        swim.sample(p, start + PERIOD * i / 12 + dt, [])
        const group = name === 'archerfish' ? swim.fish : swim.shrimp
        const whole = group.some(a => a.visible && [-.5, .5].every(end => {
          const x = a.x + end * a.length * Math.cos(a.yaw), z = a.z - end * a.length * Math.sin(a.yaw)
          const {at,up,ahead} = meetThrough(pose,x,a.y,z,aspect,data.size)
          return ahead > pose.near && at > 0 && at < 1 && up > 0 && up < 1
        }))
        expect(whole, name + ' at turn ' + i + ' plus ' + dt).toBe(true)
      }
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
