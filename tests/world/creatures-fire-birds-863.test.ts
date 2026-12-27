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
import { glassBankSteps, perchOf, ROOSTS } from '../../src/world/creatures/obsidianFauna/glassBank'
import { planEmberlings } from '../../src/world/creatures/obsidianFauna/pack'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { settingsForRecipe } from '../../src/world/planetMap'
import { setVehicleDeflector } from '../../src/world/people'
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

it('keeps feet clear and flies over a vehicle parked on the walk, the perch or the orbit', () => {
  const plan = planEmberlings(bank,seed), frames = birdFrames(plan,bank)
  let crossings = 0, samples = 0
  for (const [x,z] of [[2,0],[3.5,1],[.5,-2],[-1.25,0],[-1.9,-4.25],[-1.25,11.2]]) {
    const car = {id:8,x,y:land(x,z)+.8,z,radius:2.2,beam:1,long:1.95,vx:0,vz:0}
    const parked = [car]
    const pass = birdEncounter(bank,0,2048)(18,[{...car,x:5,z:0,vx:-5}])
    for (let k=0;k<96*24;k++) {
      const t = k/24
      sampleBirds(bank,plan,2048,t,land,frames,pass,undefined,parked)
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
  console.info('Parked vehicle replay', {crossings,samples})
  expect(crossings).toBe(0)
})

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
  const game = {scene,camera,isPaused:false,add(c:Cover){ warm=c },remove(c:Cover){ if (warm===c) warm=undefined }}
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
    family.update(0)
    expect(family.skins.top.visible).toBe(false)
    Reflect.apply(pane.onAfterRender,pane,[])
    family.update(1)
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
