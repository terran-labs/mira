import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { wrapDistance } from '../../shared/wrap'
import { ChimePart } from '../../src/audio/song/chimeStage'
import { qualityProfile } from '../../src/core/quality'
import { plateClearings, singerClearings, singerPlace } from '../../src/world/chime/sites'
import { Arrival } from '../../src/world/creatures/arrival'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { atBank, FIRE_GLASS_BIRDS } from '../../src/world/creatures/obsidianFauna/fireBirds'
import { birdFrames } from '../../src/world/creatures/obsidianFauna/birdBodies'
import { birdEncounter, sampleBirds } from '../../src/world/creatures/obsidianFauna/birdEncounter'
import { glassBankSteps, onBank, perchOf, ROOSTS, type GlassBank } from '../../src/world/creatures/obsidianFauna/glassBank'
import { GLASSWING_SPEED, GRIP_OFFSET } from '../../src/world/creatures/obsidianFauna/glassFlight'
import { planEmberlings } from '../../src/world/creatures/obsidianFauna/pack'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { settingsForRecipe } from '../../src/world/planetMap'
import { setVehicleDeflector, type WorldPerson } from '../../src/world/people'
import { PLANETS } from '../../src/world/planetRecipes'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { fireBaseGround } from '../../src/world/terrain/fireFlora/layout'
import { volcanicSoilShareAt } from '../../src/world/terrain/surface'
import { planVolcanic } from '../../src/world/creatures/volcanicFauna/plan'
import { obsidianCountry } from '../../src/world/terrain/regionalGeology'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { firePlants } from './firePlants'
import { sharedTerrain } from './sharedTerrain'

const seed = 982014
const bank = { x:0,z:0,hx:1,hz:0,phase:0,warmth:1,shore:12 }
const land = (x:number,z:number) => .03*x+.01*z

it('lets only Fire mount the birds and leaves open glass around all three perches on public Fire', () => {
  const suited = PLANETS.filter(p=>FIRE_GLASS_BIRDS.matches({settings:settingsForRecipe(p)}))
  expect(suited.map(p=>p.id)).toEqual(['volcanic'])
  const data = sharedTerrain(seed,settingsForRecipe(suited[0]),{sealed:true}), sampler = new HeightSampler(data)
  const forest = forestOccupancy(data)
  const clear = (x:number,z:number,r:number) => !forest.overlaps(x,z,r)
  const plants = firePlants(sampler,0), arrival = new Arrival(data,sampler,clear,plants)
  const {liquid:liquidHeightAt} = fireBaseGround(sampler)
  const ground = (x:number,z:number) => sampler.heightAt(x,z)
  const herd = planVolcanic(data,ground,0,clear,arrival,plants)
  const start = performance.now()
  const survey = glassBankSteps({data,sampler,clear,plants,arrival,liquidHeightAt},herd)
  let longest = 0, steps = 0, slowest = 0
  const next = () => {
    const then = performance.now(), step = survey.next()
    const elapsed = performance.now()-then
    steps++
    if (elapsed>longest) { longest = elapsed; slowest = steps }
    return step
  }
  let result = next()
  while (!result.done) result = next()
  const at = result.value
  expect(at).toBeDefined()
  if (!at) return
  const singer = singerPlace(data)!
  const elapsed = performance.now()-start
  const gap = wrapDistance(at.x,at.z,singer.x,singer.z,data.size)
  const shore = at.shore
  const pack = planEmberlings(at,seed), frames = birdFrames(pack,at)
  let exposed = 0, nearest = Infinity
  const check = (x:number,z:number) => {
    exposed = Math.max(exposed,1-volcanicSoilShareAt(sampler,x,z))
    nearest = Math.min(nearest,ground(x,z)-liquidHeightAt(x,z))
  }
  for (const i of ROOSTS.keys()) {
    const p = perchOf(at,i)
    for (const s of [-.13,0,.13]) check(p.x-s*at.hz,p.z+s*at.hx)
  }
  // Check each planted foot, including the turn and both ends of an aside.
  for (let k=0;k<96*8;k++) {
    sampleBirds(at,pack,data.size,k/8,ground,frames)
    for (const {body} of frames.walkers) for (const foot of body.feet) if (foot.stance>0) {
      for (const d of [-1.55,0,1.55]) check(foot.x+d*at.hx,foot.z+d*at.hz)
    }
  }
  console.info('Fire bank',at,'survey ms',elapsed,'steps',steps,'longest ms',longest,'at step',slowest,'singer',singer.x,singer.z,'singer metres',gap,
    'lava metres',shore,'max exposed glass',exposed,'lowest dry margin',nearest)
  expect(nearest).toBeGreaterThan(0)
  // The terrain shader draws fractures only above this exposed share.
  expect(exposed).toBeLessThan(.48)
  expect(shore).toBeDefined()
  // At the warm end of the walk the birds face a bank close enough to share the picture.
  expect(shore!-3.55).toBeLessThan(20)
  crossing('public',at,data.size,ground,(x,z) =>
    ground(x,z)>liquidHeightAt(x,z)+.2 && volcanicSoilShareAt(sampler,x,z)>=.58)
  // Outside the published earshot the scene cannot play. Leave room for the moving caller too.
  expect(wrapDistance(at.x,at.z,singer.x,singer.z,data.size)).toBeLessThan(190)
  for (const p of [at,...ROOSTS.map((_,i)=>perchOf(at,i))]) {
    expect(obsidianCountry(data.settings.look,p.x,p.z,data.size)).toBeGreaterThan(.55)
    expect(sampler.heightAt(p.x,p.z)).toBeGreaterThan(liquidHeightAt(p.x,p.z))
    for (const d of [...plateClearings(data),...singerClearings(data)]) {
      expect(wrapDistance(p.x,p.z,d.x,d.z,data.size)).toBeGreaterThan(d.radius+2)
    }
  }
})

// Measure the root animated by each model, including the reach of a
// perched Glasswing's feet. A small Emberling has its own slower gait.
function travel(hz:number) {
  const tally = () => ({steps:0,peak:0,rate:0,violations:0})
  const walkers = tally(), flyers = tally()
  const last = Array.from({length:8},()=>({x:0,y:0,z:0}))
  function record(i:number,x:number,y:number,z:number,limit:number,reset:boolean) {
    const old = last[i]
    if (!reset) {
      const stats = i<5 ? walkers : flyers
      const step = Math.hypot(x-old.x,y-old.y,z-old.z)
      stats.steps++
      stats.peak = Math.max(stats.peak,step)
      stats.rate = Math.max(stats.rate,step*hz)
      if (!(step<=limit/hz+1e-9)) stats.violations++
    }
    old.x=x; old.y=y; old.z=z
  }
  function measure(f:ReturnType<typeof birdFrames>,reset:boolean) {
    f.walkers.forEach(({body,member},i)=>record(i,body.x,body.y,body.z,member.spec.species.fast.speed*member.spec.scale,reset))
    f.wings.forEach((p,i)=>{
      const g = GRIP_OFFSET*p.pose.grip
      record(f.walkers.length+i,p.x+g*p.hx,p.y,p.z+g*p.hz,GLASSWING_SPEED,reset)
    })
  }
  function report(name:string) {
    console.info('Travel',name,JSON.stringify({hz,walkers,flyers}))
    expect(walkers.violations+flyers.violations).toBe(0)
  }
  return {measure,report}
}

it('hands a sidestep back to the Emberling’s own feet as a turn begins or a walk ends', () => {
  const pack = planEmberlings(bank,seed), frames = birdFrames(pack,bank)
  const leg = pack.groups[0].members[0].legs[2], dt = 1/60
  const car = {id:8,x:5,y:0,z:0,radius:1,vx:-5,vz:0}
  // The droop of each toe in radians, as the rig reads it from the swing.
  const toes = () => frames.walkers[0].body.feet.map(f=>.55*Math.sin(Math.PI*f.swing))
  let worst = 0, droop = 0
  for (const at of [leg.turn!.start,leg.start+leg.pre+leg.move+leg.post]) {
    // Meet the change of stride on either foot, including mid swing.
    for (let k=1;k<15;k++) {
      const pass = birdEncounter(bank,0,2048)(at-k/10,[car])!
      expect(pass).toBeDefined()
      const feet = (t:number) => {
        sampleBirds(bank,pack,2048,t,land,frames,pass)
        const {body} = frames.walkers[0]
        for (const f of body.feet) expect(f.y).toBeGreaterThanOrEqual(land(f.x,f.z)-1e-6)
        return body.feet.map(f=>new T.Vector3(f.x-body.x,f.y-body.y,f.z-body.z))
      }
      const before = feet(at-dt/2), hung = toes()
      feet(at+dt/2).forEach((p,i)=>{ worst=Math.max(worst,p.distanceTo(before[i])) })
      toes().forEach((a,i)=>{ droop=Math.max(droop,Math.abs(a-hung[i])) })
    }
  }
  expect(worst).toBeLessThan(.025)
  // A toe swings through .16 a frame in the middle of an ordinary stride. At the border it was .55 (#1303).
  expect(droop).toBeLessThan(.16)
})

it('keeps feet clear and flies over a vehicle parked on the walk, the perch or the orbit', () => {
  const plan = planEmberlings(bank,seed), frames = birdFrames(plan,bank)
  let crossings = 0, samples = 0
  const meter = travel(24)
  for (const [x,z] of [[2,0],[3.5,1],[.5,-2],[-1.25,0],[-1.9,-4.25],[-1.25,11.2]]) {
    const car = {id:8,x,y:land(x,z)+.8,z,radius:2.2,beam:1,long:1.95,vx:0,vz:0}
    const parked = [car]
    const pass = birdEncounter(bank,0,2048)(18,[{...car,x:5,z:0,vx:-5}])
    for (let k=0;k<96*24;k++) {
      const t = k/24
      sampleBirds(bank,plan,2048,t,land,frames,pass,undefined,parked)
      meter.measure(frames,k===0)
      for (const {body} of frames.walkers) {
        samples++
        if (Math.hypot(body.x-x,body.z-z)<car.radius+.42 ||
            body.feet.some(f=>Math.hypot(f.x-x,f.z-z)<car.radius)) crossings++
      }
      for (const wing of frames.wings) {
        samples++
        if (Math.hypot(wing.x-x,wing.z-z)<car.radius+1 && (!wing.airborne || wing.y<car.y+car.radius+1)) crossings++
      }
    }
  }
  meter.report('parked, including rest and hop')
  console.info('Parked vehicle replay', {crossings,samples})
  expect(crossings).toBe(0)
})

it('rejects a waiting spot on a hot fracture even when the vehicle leaves it clear', () => {
  const plan = planEmberlings(bank,seed), frames = birdFrames(plan,bank)
  const cars = [{id:1,x:2,y:.8,z:0,radius:2.2}]
  const flat = () => 0
  sampleBirds(bank,plan,2048,18,flat,frames,undefined,undefined,cars)
  const fissure = frames.walkers[0].body.x
  const cool = (x:number) => Math.abs(x-fissure)>.28
  const live = birdFrames(plan,bank)
  for (let k=0;k<=120;k++) {
    sampleBirds(bank,plan,2048,18+k/60,flat,live,undefined,undefined,cars,cool)
    for (const {body} of live.walkers) {
      expect(cool(body.x) && body.feet.every(f=>cool(f.x))).toBe(true)
      expect(Math.hypot(body.x-2,body.z)).toBeGreaterThan(cars[0].radius+.42)
    }
  }
})

it('chooses the same open lane for overlapping vehicles in either local order', () => {
  const plan = planEmberlings(bank,seed), first = birdFrames(plan,bank), second = birdFrames(plan,bank)
  const a = {id:1,x:0,y:0,z:4.3,radius:4}
  const b = {id:2,x:0,y:0,z:-.9,radius:1}
  const flat = () => 0
  for (let k=0;k<=120;k++) {
    const t = 18+k/60
    sampleBirds(bank,plan,2048,t,flat,first,undefined,undefined,[a,b])
    sampleBirds(bank,plan,2048,t,flat,second,undefined,undefined,[b,a])
    const coordinates = (group:typeof first) => group.walkers.map(({body})=>[body.x,body.z])
    if (!k) console.info('Two vehicle leader positions',coordinates(first)[0],coordinates(second)[0])
    expect(coordinates(first)).toEqual(coordinates(second))
    for (const w of first.walkers) for (const car of [a,b]) {
      expect(Math.hypot(w.body.x-car.x,w.body.z-car.z)).toBeGreaterThan(car.radius+.42)
    }
    a.z -= .002
    b.z += .002
  }
})

type Point = {x:number;y:number;z:number}

function positions(f:ReturnType<typeof birdFrames>):Point[] {
  return [...f.walkers.map(w=>w.body), ...f.wings, ...f.walkers.flatMap(w=>w.body.feet)]
}

function difference(a:Point,b:Point) {
  return Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)
}

// Closest approach over the entire relative segment. For a flyer, clip the
// interval to the part below roof clearance before checking the plan view.
function swept(a: Point,b: Point,from: WorldPerson,to: WorldPerson,r:number,roof=Infinity) {
  const x = a.x-from.x, z = a.z-from.z
  const dx = b.x-to.x-x, dz = b.z-to.z-z
  const start = a.y-from.y, end = b.y-to.y
  if (start>=roof && end>=roof) return false
  const low = start>=roof ? (roof-start)/(end-start) : 0
  const high = end>=roof ? (roof-start)/(end-start) : 1
  const u = Math.max(low,Math.min(high,-(x*dx+z*dz)/(dx*dx+dz*dz || 1)))
  return Math.hypot(x+dx*u,z+dz*u)<r
}

it('keeps the full path clear through drift, braking and departure under a perch', () => {
  const plan = planEmberlings(bank,seed), flat = () => 0
  for (const scenario of ['drift','brake','perch']) {
    const frames = birdFrames(plan,bank)
    const car = {id:1,x:scenario==='brake' ? 11 : scenario==='perch' ? -1.25 : 2,
      y:.8,z:scenario==='perch' ? -8 : scenario==='drift' ? -1.2 : .2,radius:2.2,vx:0,vz:0}
    const from = {...car}, cars = [car]
    let samples = 0, crossings = 0, groundStep = 0, flightStep = 0
    const points = [...frames.walkers.map(w=>w.body),...frames.wings]
    const last = points.map(()=>({x:0,y:0,z:0}))
    const feet = frames.walkers.flatMap(w=>w.body.feet)
    const prints = feet.map(()=>({x:0,y:0,z:0}))
    let footCrossings = 0, comparisons = 0, stopped = 0, mismatch = 0
    const hz = 60, meter = travel(hz)
    // Start after landing and finish before the next ordinary flight.
    for (let k=0;k<=20*hz;k++) {
      const elapsed = k/hz
      const speed = elapsed<7.5 ? 1.02 : elapsed<8 ? .98 : elapsed<11 ? 0 : elapsed<11.5 ? -.98 : -1.02
      car.vx = scenario==='brake' ? -speed : 0
      car.vz = scenario==='drift' ? elapsed<8 ? .3 : elapsed<12 ? 0 : -.3 : scenario==='perch' ? speed : 0
      if (scenario==='drift') car.z = -1.2+.3*Math.min(elapsed,8,20-elapsed)
      else if (k) { car.x+=car.vx/hz; car.z+=car.vz/hz }
      sampleBirds(bank,plan,2048,17+elapsed,flat,frames,undefined,undefined,cars)
      meter.measure(frames,k===0)
      // Recreate the entire family at each instant. A new arrival has no
      // trajectory samples, including through all four seconds of the stop.
      const fresh = birdFrames(plan,bank)
      sampleBirds(bank,plan,2048,17+elapsed,flat,fresh,undefined,undefined,cars)
      const arrivals = positions(fresh)
      for (let i=0;i<arrivals.length;i++) {
        const a = arrivals[i], b = i<points.length ? points[i] : feet[i-points.length]
        const gap = difference(a,b)
        if (gap>0 && !mismatch) console.info('First lag',scenario,k,i,car.x,car.z,a.x,a.z,b.x,b.z)
        mismatch = Math.max(mismatch,gap)
        comparisons++
      }
      if (scenario==='drift' && elapsed>=8 && elapsed<=12) {
        stopped++
        if (elapsed===8) console.info('At rest, car and both leaders',car.z,points[0].x,points[0].z,arrivals[0].x,arrivals[0].z)
      }
      for (let i=0;i<points.length;i++) {
        const a = last[i], b = points[i]
        if (k) {
          const step = Math.hypot(a.x-b.x,a.y-b.y,a.z-b.z)
          const flying = i>=frames.walkers.length
          if (flying) flightStep = Math.max(flightStep,step)
          else groundStep = Math.max(groundStep,step)
          samples++
          if (swept(a,b,from,car,car.radius+(flying ? 1 : .42),flying ? car.radius+1 : Infinity)) crossings++
        }
        a.x=b.x; a.y=b.y; a.z=b.z
      }
      for (let i=0;i<feet.length;i++) {
        if (k && swept(prints[i],feet[i],from,car,car.radius)) footCrossings++
        const {x,y,z} = feet[i]
        prints[i].x=x; prints[i].y=y; prints[i].z=z
      }
      Object.assign(from,car)
    }
    console.info('Late arrivals',scenario,{comparisons,mismatch,stopped})
    console.info('Swept vehicle paths',scenario,{hz,crossings,samples,footCrossings,footSamples:feet.length*20*hz,groundStep,flightStep})
    meter.report(scenario)
    expect(mismatch).toBe(0)
    expect(crossings).toBe(0)
    expect(footCrossings).toBe(0)
  }
})

it.each([-1,1])('walks out of an unexpected parked overlap on side %i', side => {
  const hz = 60, meter = travel(hz), plan = planEmberlings(bank,seed)
  const frames = birdFrames(plan,bank), flat = ()=>0
  sampleBirds(bank,plan,2048,17,flat,frames)
  meter.measure(frames,true)
  const leader = frames.walkers[0].body
  const car = {id:1,x:leader.x+side,y:.8,z:leader.z,vx:0,vz:0,radius:2.2}
  const parked = [car], before = {...car}
  const last = frames.walkers.map(({body})=>({x:body.x,y:body.y,z:body.z}))
  let inward = 0, reentered = 0, inside = 0, clearedAt = 0
  for (let k=1;k<=8*hz;k++) {
    sampleBirds(bank,plan,2048,17+k/hz,flat,frames,undefined,undefined,parked)
    meter.measure(frames,false)
    inside=0
    frames.walkers.forEach(({body},i)=>{
      const a=last[i], x=a.x-car.x, z=a.z-car.z
      const margin = car.radius+.42
      if (Math.hypot(x,z)<margin) {
        // The closest point of an escape step must be its start.
        if (x*(body.x-a.x)+z*(body.z-a.z)<-1e-9) inward++
      } else if (swept(a,body,before,car,margin)) reentered++
      if (Math.hypot(body.x-car.x,body.z-car.z)<margin ||
          body.feet.some(p=>Math.hypot(p.x-car.x,p.z-car.z)<car.radius)) inside++
      a.x=body.x; a.y=body.y; a.z=body.z
    })
    if (!inside && !clearedAt) clearedAt=k/hz
  }
  const joined = birdFrames(plan,bank)
  sampleBirds(bank,plan,2048,25,flat,joined,undefined,undefined,parked)
  const final = positions(frames)
  const mismatch = Math.max(...positions(joined).map((p,i)=>difference(p,final[i])))
  console.info('Overlap',side,{inward,reentered,inside,clearedAt,leader:Math.hypot(leader.x-car.x,leader.z-car.z),mismatch})
  meter.report('escape '+side)
  expect(car).toEqual(before)
  expect(mismatch).toBe(0)
  expect({inward,reentered,inside}).toEqual({inward:0,reentered:0,inside:0})
})

it.each(['along','across','widest','landing','night'])('stays cool and clear through %s', scenario => {
  // A hot lip on the warm side and a fissure behind the dust bath.
  crossing(scenario,bank,2048,()=>0,(x,z)=>x<5.5 && !(x< -3 && z>.7))
})

function crossing(scenario:string, site:GlassBank, size:number, ground:typeof land,
  cool:(x:number,z:number)=>boolean) {
  const hz = 60, meter = travel(hz), plan = planEmberlings(site,seed)
  const frames = birdFrames(plan,site)
  const car = {id:1,x:2,y:.8,z:0,vx:0,vz:0,vy:0,radius:2.2}
  const other = {...car,id:2,x:2,z:.85,radius:1.6}
  const cars = scenario==='widest' ? [car,other] : [car]
  const from = cars.map(c=>({...c}))
  const all = positions(frames)
  const last = all.map(()=>({x:0,y:0,z:0}))
  let hot = 0, crossings = 0, samples = 0, naps = 0
  const along = scenario==='along'
  let mismatch = 0, atStop = 0, onReturn = 0, comparisons = 0
  // Continue past the original crossing until the vehicle has left the bank.
  for (let k=0;k<=(along ? 32 : 20)*hz;k++) {
    const t = k/hz, d = Math.min(8,t,20-t)
    const v = t<8 ? 1 : t<12 ? 0 : -1
    if (scenario==='along') { car.x=.85-2.4+.6*d; car.vx=.6*v }
    if (scenario==='across' || scenario==='night') { car.x=.85; car.z=-2.4+.6*d; car.vz=.6*v }
    if (scenario==='widest') {
      car.z=-1.3
      other.radius=1.6+.15*d
      if (k%2===0) { cars.reverse(); from.reverse() }
    }
    if (scenario==='landing') { car.x=2.7; car.y=.8+(8-d)*1.5; car.vy=-1.5*v }
    if (scenario==='public') {
      const p = onBank(site,.85,-2.4+.6*d)
      car.x=p.x; car.z=p.z; car.y=ground(p.x,p.z)+.8
      car.vx=-site.hz*.6*v; car.vz=site.hx*.6*v
    }
    const phase = scenario==='night' || scenario==='public' ? 30 : 17
    sampleBirds(site,plan,size,phase-site.phase+t,ground,frames,undefined,undefined,cars,cool)
    meter.measure(frames,k===0)
    const joined = birdFrames(plan,site)
    sampleBirds(site,plan,size,phase-site.phase+t,ground,joined,undefined,undefined,cars,cool)
    const seen = positions(joined)
    for (const w of frames.walkers) if (w.frame.nap>.99) naps++
    for (let i=0;i<all.length;i++) {
      const p = all[i], wing = i>=5 && i<8, a=last[i]
      const gap = difference(p,seen[i])
      if (t>=8 && t<=12) atStop = Math.max(atStop,gap)
      if (t>12) onReturn = Math.max(onReturn,gap)
      mismatch = Math.max(mismatch,gap)
      comparisons++
      if (!wing && !cool(p.x,p.z)) hot++
      if (k) for (let j=0;j<cars.length;j++) {
        const c = cars[j], r = Math.max(from[j].radius,c.radius)
        if (Math.min(c.y,from[j].y)>r+1) continue
        samples++
        if (swept(a,p,from[j],c,r+(wing ? 1 : i<5 ? .42 : 0),wing ? r+1 : Infinity)) {
          if (!crossings) console.info('First crossing',scenario,k,i,c.id,a.x,a.z,p.x,p.z)
          crossings++
        }
      }
      a.x=p.x; a.y=p.y; a.z=p.z
    }
    cars.forEach((c,i)=>Object.assign(from[i],c))
  }
  console.info('Vehicle sweep',scenario,{crossings,samples,hot,naps})
  meter.report(scenario)
  console.info('Late arrivals',scenario,JSON.stringify({comparisons,mismatch,atStop,onReturn}))
  expect(mismatch).toBe(0)
  if (scenario==='night') expect(naps).toBeGreaterThan(0)
  expect(hot).toBe(0)
  expect(crossings).toBe(0)
}

it('plays only a room-approved lift, including on late join, and rejoins the same round', () => {
  const pack = planEmberlings(bank,seed), live = birdFrames(pack,bank), joined = birdFrames(pack,bank)
  const car = {id:7,x:6,y:1,z:1,vx:-5,vz:0}
  let sent: CreatureEvent | undefined
  setCreatureRoom({active:()=>true,speaksFor:id=>id===car.id,send:e=>{sent=e}})
  try {
    const local = birdEncounter(bank,0,2048)
    expect(local(20,[car])).toBeUndefined()
    const agreed = decodeCreatureEvent(encodeCreatureEvent(sent!))!
    expect(agreed).toBeTruthy()
    receiveCreatureEvent(agreed)
    const pass = local(agreed.start,[])
    expect(pass).toEqual(agreed)
    const t = agreed.start+2
    sampleBirds(bank,pack,2048,t,land,live,pass)
    expect(live.wings.every(f=>f.y>3 && f.pose.spread>.9)).toBe(true)
    resetCreatureEvents([agreed])
    const remote = birdEncounter(bank,0,2048)
    sampleBirds(bank,pack,2048,t,land,joined,remote(t,[]))
    expect(joined).toEqual(live)
    sampleBirds(bank,pack,2048,agreed.end,land,live,local(agreed.end,[]))
    sampleBirds(bank,pack,2048,agreed.end,land,joined)
    expect(joined).toEqual(live)
    const song = new ChimePart(seed,0)
    song.z = 50
    song.cue = {breathAt:18,noteAt:19,endAt:22,plate:0,gain:1}
    sampleBirds(bank,pack,2048,20,land,joined,undefined,song)
    sampleBirds(bank,pack,2048,20,land,live)
    expect(joined.walkers[1].frame.look.headYaw).not.toEqual(live.walkers[1].frame.look.headYaw)
    expect(joined.walkers[0]).toEqual(live.walkers[0])
    expect(joined.wings[0].pose.tilt).not.toEqual(live.wings[0].pose.tilt)
  } finally {
    setCreatureRoom(undefined)
    resetCreatureEvents()
  }
})

it('rebuilds a flock halfway through a lift without consuming the room record', () => {
  const car = {id:7,x:6,y:1,z:1,vx:-5,vz:0}
  const agreed = birdEncounter(bank,0,2048)(20,[car])!
  setCreatureRoom({active:()=>true,speaksFor:()=>false,send:()=>{}})
  try {
    resetCreatureEvents([agreed])
    const first = birdEncounter(bank,0,2048)
    expect(first(21,[])).toBe(agreed)
    const rebuilt = birdEncounter(bank,0,2048)
    expect(rebuilt(23,[])).toBe(agreed)
    expect(first(23,[])).toBe(agreed)
    expect(rebuilt(agreed.end,[])).toBeUndefined()
  } finally { setCreatureRoom(undefined); resetCreatureEvents() }
})

it('drops the private lift when a reconnect brings a fresh welcome', () => {
  let online = false
  setCreatureRoom({active:()=>online,speaksFor:()=>true,send:()=>{}})
  try {
    const flight = birdEncounter(bank,0,2048)
    const car = {id:7,x:6,y:1,z:1,vx:-5,vz:0}
    expect(flight(20,[car])).toBeTruthy()
    online = true
    resetCreatureEvents()
    expect(flight(21,[])).toBeUndefined()
    online = false
    expect(flight(22,[])).toBeUndefined()
    expect(flight(22,[car])).toBeTruthy()
    resetCreatureEvents()
    expect(flight(23,[])).toBeUndefined()
  } finally { setCreatureRoom(undefined); resetCreatureEvents() }
})

it.each([1,2])('defers skins and keeps wings sorted across water through all three shapes on profile %i', profile => {
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  type Cover = { precompileMeshes(): Iterable<T.Mesh> }
  let warm: Cover | undefined
  let requests = 0, apply: (()=>void) | undefined
  const quality = {isUltraCapturing:false,preparePostChange(_label:string,fn:()=>void){ requests++; apply=fn }}
  const game = {scene,camera,quality,isPaused:false,worldInView:false,isApplyingQuality:false,add(c:Cover){ warm=c },remove(c:Cover){ if (warm===c) warm=undefined }}
  const ctx = {game,sampler:{heightAt:land},liquidHeightAt:()=>-10,data:{seed,size:2048}} as unknown as WorldFaunaContext
  const original = qualityProfile.value, water = trackedAcrossWater().size, before = wildlifeSourceCount()
  qualityProfile.value = profile
  const start = performance.now()
  const family = atBank(ctx,bank)
  try {
    const opening = performance.now()-start
    expect(family.skins.bodies.done).toBe(false)
    expect(family.skins.top.visible).toBe(false)
    const pane = [...warm!.precompileMeshes()].find((m):m is T.SkinnedMesh=>
      m instanceof T.SkinnedMesh && !Array.isArray(m.material) && m.material.transparent)!
    expect(pane.parent).toBe(family.skins.top)
    expect(trackedAcrossWater().get(pane)).toBe('above')
    expect(family.whereabouts('emberling',0)).toBeTruthy()
    expect(family.whereabouts('glasswing',0)).toBeTruthy()
    const marks = new Set<string>()
    forEachWildlifeMark(m=>marks.add(m.kind))
    expect(marks.has('emberling') && marks.has('glasswing')).toBe(true)
    const costs:number[] = [], steps = family.skins.bodies.steps()
    let built = false
    while (!built) {
      const t = performance.now()
      built = !!steps.next().done
      costs.push(performance.now()-t)
    }
    game.worldInView = true
    family.update(0)
    family.update(.1)
    expect(requests).toBe(1)
    apply!() // A transition applied the change without a covered draw.
    quality.isUltraCapturing = true
    family.update(.2)
    expect(requests).toBe(1)
    quality.isUltraCapturing = false
    family.update(.3)
    expect(requests).toBe(2)
    game.isApplyingQuality = true
    apply!()
    family.update(.4)
    expect(family.skins.top.visible).toBe(false)
    Reflect.apply(pane.onAfterRender,pane,[])
    game.isApplyingQuality = false
    family.update(1)
    expect(requests).toBe(2)
    expect(family.skins.top.visible).toBe(true)
    const meshes = family.skins.top.children.filter((m):m is T.SkinnedMesh=>
      m instanceof T.SkinnedMesh && /^(Emberling|Glasswing) /.test(m.name))
    const metrics = ['Emberling','Glasswing'].map(name => ['near','middle','far'].map(level => {
      const active = meshes.filter(m=>m.name.startsWith(name+' 1, '+level))
      const used = new Set<number>()
      let triangles = 0, bent = false
      for (const m of active) {
        const {skinIndex,skinWeight} = m.geometry.attributes
        triangles += m.geometry.index!.count/3
        for (let i=0;i<skinIndex.count;i++) {
          if (skinWeight.getY(i)>0) bent = true
          for (let j=0;j<4;j++) if (skinWeight.getComponent(i,j)>0) used.add(skinIndex.getComponent(i,j))
        }
      }
      expect(bent,name+' '+level).toBe(true)
      return {name,level,triangles,bones:used.size,slots:active[0].skeleton.bones.length,draws:active.length}
    }))
    const films = meshes.filter(m=>!Array.isArray(m.material) && m.material.transparent)
    expect(films.every(m=>m.material===pane.material && m.skeleton.bones.length===pane.skeleton.bones.length &&
      m.bindMode===pane.bindMode && m.castShadow===pane.castShadow)).toBe(true)
    expect(films).toHaveLength(ROOSTS.length*3)
    expect(films.every(m=>trackedAcrossWater().get(m)==='above')).toBe(true)
    game.isPaused = true
    const held = JSON.stringify(family.frames)
    camera.position.set(0,2,22)
    family.update(2)
    expect(JSON.stringify(family.frames)).toBe(held)
    const draw = (t:number,speed:number,fly:boolean) => {
      sampleBirds(bank,planEmberlings(bank,seed),2048,t,land,family.frames)
      const p = fly ? family.frames.wings[0] : family.frames.walkers[0].body
      family.skins.draw(t,.02,t,[{id:7,x:p.x+.1,y:p.y,z:p.z,vx:-speed,vz:0,radius:.6}])
    }
    let bounces = 0
    const flash = () => scene.children.some(c=>c.name==='creature-zorb-shield' && c.visible)
    game.isPaused = false
    setVehicleDeflector(()=>{ bounces++; return true })
    try {
      draw(8,6,true)
      draw(17,0,false)
      draw(18,.35,false)
      expect(bounces).toBe(0)
      draw(19,6,false)
      expect(bounces).toBe(1)
      expect(flash()).toBe(true)
      game.isPaused = true
      family.update(20)
      expect(flash()).toBe(true)
      ctx.liquidHeightAt = ()=>10
      family.update(21)
      expect(flash()).toBe(false)
    } finally { setVehicleDeflector(()=>false) }
    console.info(JSON.stringify({profile,opening,later:costs.reduce((a,b)=>a+b,0),slices:costs.length,max:Math.max(...costs),metrics}))
  } finally {
    family.dispose()
    qualityProfile.value = original
  }
  expect(warm).toBeUndefined()
  expect(wildlifeSourceCount()).toBe(before)
  expect(trackedAcrossWater().size).toBe(water)
  expect(scene.children).toHaveLength(0)
})

// A brush stroke in build mode makes them again (#542). Each one put the graphics cover over the game for a third of a second.
it('asks for no cover when they are made again in the coat that was drawn', () => {
  const scene = new T.Scene(), camera = new T.PerspectiveCamera(), keep = new Keepsakes()
  type Cover = { precompileMeshes(): Iterable<T.Mesh> }
  let warm: Cover | undefined, requests = 0
  const quality = {isUltraCapturing:false,preparePostChange(){ requests++ }}
  const game = {scene,camera,quality,isPaused:false,worldInView:true,isApplyingQuality:false,add(c:Cover){ warm=c },remove(){}}
  const ctx = {game,sampler:{heightAt:land},liquidHeightAt:()=>-10,data:{seed,size:2048}} as unknown as WorldFaunaContext
  const make = () => {
    const family = keep.make('fire-glass-birds',()=>atBank(ctx,bank))
    family.skins.bodies.now()
    family.update(0)
    return family
  }
  const first = make()
  expect(requests,'never drawn: they wait for a cover').toBe(1)
  expect(first.skins.top.visible).toBe(false)
  // The glass is a skin; the shade on the ground is see-through too.
  const pane = [...warm!.precompileMeshes()].find(m=>m instanceof T.SkinnedMesh && !Array.isArray(m.material) && m.material.transparent)!
  Reflect.apply(pane.onAfterRender,pane,[])
  first.update(.1)
  expect(first.skins.top.visible).toBe(true)
  first.dispose()
  const again = make()
  expect(requests).toBe(1)
  expect(again.skins.top.visible).toBe(true)
  again.dispose()
  keep.dispose()
})
