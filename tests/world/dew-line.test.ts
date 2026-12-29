import { PerspectiveCamera, Scene } from 'three/webgpu'
import { expect, it } from 'vitest'
import { params, sunSpatialScale } from '../../shared/params'
import type { Game, System } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { createCast } from '../../src/world/creatures/cast'
import { ARRIVE, dawnTimes, LEAVE } from '../../src/world/creatures/dewCarriers/day'
import { DEW_CARRIERS } from '../../src/world/creatures/dewCarriers/desert'
import { COUNT, dunes, FOOT } from '../../src/world/creatures/dewCarriers/dune'
import { walkingLine } from '../../src/world/creatures/dewCarriers/walk'
import { Waypoint } from '../../src/world/guide/waypoint'
import { creatureFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { dayNow } from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunDayLength, sunTilt, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const site = { x:10,z:0,dx:1,dz:0 }
const ground = (x: number) => 3-.16*(x-10)
const build = () => walkingLine(site,263,1024,ground)
const sun = (since: number) => ({ since,rate:1,hour:since/30 })

it('puts late arrivals on the same part of the climb, crest, file and circle',()=>{
  const walk = build()
  for (const seconds of [-210,-158,-134,-106,-14,1,36,51,76,94,150]) {
    walk.update(seconds,sun(seconds),.05,[])
    const joined = build()
    joined.update(seconds,sun(seconds),-1,[])
    const places = (group: typeof walk) => group.line.map(({x,z,angle,raised,scale,rest})=>[x,z,angle,raised,scale,rest])
    expect(places(joined)).toEqual(places(walk))
    if (seconds===-14) for (const m of walk.line) {
      expect(m.x).toBeCloseTo(site.x)
      expect(m.raised).toBe(1)
    }
    if (seconds===150) for (const m of walk.line) {
      const dx = site.x+FOOT-m.x, dz = site.z-m.z
      expect(dx*Math.cos(m.angle)+dz*Math.sin(m.angle)).toBeGreaterThan(0)
      expect(m.raised).toBe(0)
    }
  }
})

it('stays at rest until night, rises before climbing and leaves the crest on foot',()=>{
  const walk = build(), clock = sun(0)
  for (const day of [60,420,720,10800]) for (const share of [.28,.62,.92]) {
    const rise = 12*(1-share)
    dawnTimes(24-rise,rise,share,day,clock)
    walk.update(123,clock,-1,[])
    expect(walk.activity()).toBe('Resting')
    for (const m of walk.line) expect(Math.abs(m.x-site.x-FOOT)).toBeLessThan(2)
    dawnTimes(rise,rise,share,day,clock)
    walk.update(234,clock,-1,[])
    expect(walk.line.every(m=>m.raised===1)).toBe(true)
  }
  for (const share of [0,1]) {
    dawnTimes(0,0,share,720,clock)
    walk.update(456,clock,-1,[])
    expect(walk.activity()).toBe('Resting')
  }
  for (const t of [-ARRIVE-86,-ARRIVE,-1,LEAVE,LEAVE+35]) {
    walk.update(t+600,sun(t),-1,[])
    expect(walk.line.every(m=>m.rest===0)).toBe(true)
    if (t>=-ARRIVE && t<=LEAVE) for (const m of walk.line) expect(m.x).toBeCloseTo(site.x)
  }
  expect(walk.line.every(m=>m.x>site.x)).toBe(true)
})

it('walks round a parked hull in both directions without crowding out another carrier',()=>{
  const walk = build()
  const car = { id:1, x:site.x+8,y:ground(site.x+8),z:3.2,radius:2 }
  let minGap = Infinity, minRoom = Infinity, maxStep = 0
  const before = walk.line.map(()=>({x:0,z:0}))
  const first = -20*(ARRIVE+100)
  for (let n=first; n<=(LEAVE+100)*20; n++) {
    walk.update(n/20+400,sun(n/20),n===first?-1:.05,[car])
    for (const [i,m] of walk.line.entries()) {
      if (n>first) maxStep = Math.max(maxStep,Math.hypot(m.x-before[i].x,m.z-before[i].z))
      before[i].x=m.x
      before[i].z=m.z
      minRoom = Math.min(minRoom,Math.hypot(m.x-car.x,m.z-car.z)-car.radius)
      for (let j=0;j<i;j++) {
        const other=walk.line[j]
        minGap=Math.min(minGap,Math.hypot(m.x-other.x,m.z-other.z))
      }
    }
  }
  console.log({ minGap,minRoom,maxStep })
  expect(minRoom).toBeGreaterThan(.38)
  expect(minGap).toBeGreaterThan(.54)
  expect(maxStep).toBeLessThan(.05)
})

it('opens a lane for an approaching driver and returns without losing a neighbour',()=>{
  const walk = build()
  const car = { id:1,x:site.x+24,y:0,z:.3,radius:2,beam:1.1,long:1.8,vx:-2,vz:0 }
  let gap = Infinity, room = Infinity, glance = 0
  for (let n=0;n<=600;n++) {
    car.x = site.x+24-n/15
    car.y = ground(car.x)+1
    walk.update(n/30,sun(n/30-14),n===0?-1:1/30,[car])
    for (const [i,m] of walk.line.entries()) {
      if (Math.abs(m.x-car.x)<car.long) room=Math.min(room,Math.abs(m.z-car.z)-car.beam)
      if (i) gap=Math.min(gap,walk.line[i-1].z-m.z)
      glance=Math.max(glance,Math.abs(m.look))
    }
  }
  console.log({gap,room,glance})
  expect(gap).toBeGreaterThan(.54)
  expect(room).toBeGreaterThan(.38)
  expect(glance).toBeGreaterThan(0)
})

it('lets the closest carriers take turns watching a visitor without moving the shell',()=>{
  const walk = build()
  const car = {id:1,x:site.x+5,y:3,z:.2,radius:2}
  for (const since of [0,65,180]) {
    const other = build()
    other.update(99,sun(since),-1,[])
    car.x = since===0 ? site.x+5 : site.x+(since===65 ? 8 : FOOT)
    car.z = since===0 ? .2 : since===65 ? 0 : -4.9
    let observers = 0
    const seen = new Set<number>()
    for (let t=0;t<10;t+=.25) {
      walk.update(99+t,sun(since),-1,[car])
      let looking = 0
      for (const [i,m] of walk.line.entries()) {
        if (m.lift>.9) {
          looking++
          seen.add(i)
          const x=car.x-m.x,z=car.z-m.z
          expect((z*Math.cos(m.angle)-x*Math.sin(m.angle))*m.look).toBeGreaterThanOrEqual(0)
          expect(m.raised).toBe(other.line[i].raised)
        }
      }
      observers = Math.max(looking,observers)
    }
    expect(observers).toBeGreaterThan(0)
    expect(seen.size).toBeLessThanOrEqual(2)
  }
})

it('keeps the outer feet on the ridge while making room at the crest',()=>{
  const ridge = {x:504,z:-552,dx:-1,dz:0,hand:-1}
  const floor = (_x:number,z:number)=>-3*Math.max(0,Math.abs(z-ridge.z)-4)
  const walk = walkingLine(ridge,8021,2048,floor)
  const car = { id:1,x:480,y:1,z:-552.3,beam:1.37,long:2.2,vx:2,vz:0 }
  let low = 0, gap = Infinity, room = Infinity
  for (let n=0;n<=600;n++) {
    car.x=480+n/15
    walk.update(n/30,sun(0),n===0?-1:1/30,[car])
    for (const [i,m] of walk.line.entries()) {
      low = Math.min(low,floor(m.x,m.z))
      if (i) gap = Math.min(gap,walk.line[i-1].z-m.z)
      if (Math.abs(m.x-car.x)<car.long) room = Math.min(room,Math.abs(m.z-car.z)-car.beam)
    }
  }
  expect(low).toBeGreaterThanOrEqual(0)
  expect(gap).toBeGreaterThan(.54)
  expect(room).toBeGreaterThan(.38)
})

it('keeps one real carrier on the Desert map and in Search even with the camera far away',()=>{
  const data = sharedTerrain(8021,settingsForRecipe(PLANETS.find(p=>p.id==='desert')!))
  const sampler = new HeightSampler(data), { stillWater } = faunaGround(sampler,0)
  const systems: System[] = []
  const game = { scene:new Scene(),camera:new PerspectiveCamera(),add(s: System) { systems.push(s) } } as unknown as Game
  const ctx = { data,sampler,game,stillWater,liquidHeightAt:stillWater }
  const choices = drain(dunes(ctx))
  console.log({ crest:choices[0], choices:choices.length })
  expect(choices.length).toBeGreaterThan(0)
  const cast = createCast(ctx,[DEW_CARRIERS])!
  const from = {x:0,y:0,z:0}
  const members = () => {
    const spots: number[][] = []
    forEachWildlife((x,_y,z,_r,_b,id)=>{ if (id==='dew-carriers') spots.push([x,z]) })
    return spots
  }
  const restore = [sunDayLength,sunSpatialScale,sunTilt,sunTimeOfDay,sunDayEpoch].map(p=>[p.def.id,p.value] as const)
  try {
    const [body,dew] = systems.flatMap(s=>[...s.farGroups?.() ?? []])
    const [x,z] = members()[COUNT>>1]
    const far = { x:x+data.size/2,y:0,z }
    const near = { x:x+data.size,y:0,z }
    game.camera.position.set(far.x,far.y,far.z)
    expect(body.unseenFrom([far])).toBe(true)
    expect(body.unseenFrom([far,near])).toBe(false)
    // On the equator sunrise is at six in every season. A dry landing
    // must still request the shader so a parked driver sees the dew form.
    for (const p of [sunDayLength,sunSpatialScale,sunTilt]) params.set(p.def.id,0)
    params.set('sun.timeOfDay',18)
    expect(dew.unseenFrom([near])).toBe(true)
    expect(dew.from([near])).toBeLessThan(Number.MAX_VALUE)
    params.set('sun.timeOfDay',6)
    expect(dew.unseenFrom([far])).toBe(true)
    expect(dew.unseenFrom([near])).toBe(false)
    let ready!: () => void
    body.leave((_meshes,done)=>{ ready = done; return ()=>{} })
    const all = creatureFinds([forEachWildlife],from,data.size)
    const found = searchFinds(all,'dew carriers',from,data.size)
    expect(found).toHaveLength(1)
    const point = new Waypoint(()=>{})
    point.toggle(found[0],data.size)
    for (const t of [0,1]) {
      cast.update(t)
      const points = members(), marks: number[][] = []
      forEachWildlifeMark(p=>{ if (p.kind==='dew-carriers') marks.push([p.x,p.z]) })
      expect(points.length).toBe(COUNT)
      expect(marks).toEqual([points[COUNT>>1]])
      point.update(.05,from,data.size)
      expect([point.at.x,point.at.z]).toEqual(marks[0])
    }
    ready()
    game.camera.position.set(x,sampler.heightAt(x,z)+1,z)
    cast.update(2)
    expect(game.scene.getObjectByName('Fan 4')!.visible).toBe(true)
    // A clock change while loading can move dawn within the preparation
    // window. It must not cancel the request while the shells are dry.
    params.set('sun.timeOfDay',18)
    dew.leave((_meshes,done)=>{ ready = done; return ()=>{} })
    params.set('sun.dayLength',60)
    params.set('sun.timeOfDay',22)
    params.set('sun.dayEpoch',dayNow())
    expect(dew.unseenFrom([near])).toBe(false)
    cast.update(3)
    expect(dew.ready).toBe(false)
    const drops = game.scene.getObjectByName('Dew beads')!
    expect(drops.visible).toBe(false)
    ready()
    params.set('sun.dayLength',0)
    params.set('sun.timeOfDay',6)
    cast.update(4)
    expect(drops.visible).toBe(true)
  } finally {
    cast.dispose()
    for (const [id,value] of restore) params.set(id,value)
  }
  expect(members()).toEqual([])
},30_000)
