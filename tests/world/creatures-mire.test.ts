import { afterEach, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { faunaRange, faunaShield } from '../../shared/faunaParams'
import { onZorbPulse } from '../../src/vehicles/zorb'
import { drain } from '../../src/core/sliced'
import type { Game, System } from '../../src/core/Game'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { Arrival } from '../../src/world/creatures/arrival'
import * as curve from '../../src/world/curve'
import { MIRE_CAST, type MireFamily } from '../../src/world/creatures/mireFauna'
import { frogPads, planMire, rippleRest } from '../../src/world/creatures/mireFauna/bank'
import { loafShift } from '../../src/world/creatures/mireFauna/models/capybara'
import { capybaraRound } from '../../src/world/creatures/mireFauna/capybaraRound'
import { ROUND } from '../../src/world/creatures/mireFauna/motion'
import { disturbanceListeners, DISTURBANCE_LASER, emitDisturbance } from '../../src/world/disturbance'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sunDayLength, sunSpatialScale, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { createGrove, MIRE_LOD } from '../../src/world/terrain/mireFlora/grove'
import { lobeGrove } from '../../src/world/terrain/mireFlora/lobeGrove'
import { mirePlants } from '../../src/world/terrain/mireFlora/planting'
import { LodField } from '../../src/world/lod/lodTransitions'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { worldSeaKind } from '../../src/world/terrain/settings'
import { springCavePoolSurfaceAt } from '../../src/world/terrain/springCaveLayout'
import { waterRiverLines } from '../../src/world/water/falls'
import { orderFor, trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { forEachWildlife, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { wrapCoord } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'
import { wildlifeHorn } from '../../src/world/creatureSounds'

const mire = PLANETS.find(p => p.id === 'swamp')!
const settings = settingsForRecipe(mire)
const saved = [qualityProfile,qualityLevel,worldSeaKind,faunaRange,faunaShield,sunDayLength,sunSpatialScale,sunTimeOfDay]
  .map(p => [p.def.id,p.value] as const)
afterEach(() => {
  setDayClock(() => Date.now()/1000)
  for (const [id,value] of saved) params.set(id,value)
})

function build(sampler: HeightSampler, mobile: boolean, liquidHeightAt: (x:number,z:number)=>number = () => 0) {
  params.set(qualityLevel.def.id,mobile ? 2 : 4)
  params.set(qualityProfile.def.id,mobile ? 1 : 2)
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  camera.position.set(mobile ? 32 : -76,5,mobile ? -36 : 93)
  const warm = new Set<System>()
  const game = {scene,camera,isPaused:false,add:(s: System) => warm.add(s),remove:(s: System) => warm.delete(s)}
  const family = drain(MIRE_CAST.create({sampler,data:sampler.data,game:game as unknown as Game,liquidHeightAt}))
  return {family,scene,camera,game,warm}
}

// Compare local bones, even when the second camera can't see the animal.
// A camera wrap or a change of mesh must not change what it is doing.
function bones(family: MireFamily) {
  const result: number[] = []
  for (const root of family.roots) root.traverse(node => {
    node.updateMatrix()
    result.push(...node.matrix.elements)
  })
  return result
}
const registrations = () => [wildlifeSourceCount(),wildlifeMarkSourceCount(),disturbanceListeners()]

it('a horn perks the capybara ears and lifts a heron wing without changing either route', () => {
  params.set(worldSeaKind.def.id,1)
  const {family} = build(new HeightSampler(sharedTerrain(373048,settings)), true)
  try {
    const start = 1800000000 - family.plan!.offset + 8
    let now = start + 1.4
    setDayClock(() => now)
    family.update(1)
    const capy = family.roots[0], bird = family.roots.find(r => r.name === 'Wading heron')!
    const ear = capy.getObjectByName('left ear')!
    const wing = bird.getObjectByProperty('name', 'mantle')!.children.find(o => o.name.startsWith('shoulder'))!
    const rest = [ear.quaternion.clone(), wing.quaternion.clone()]
    const places = [capy.position.clone(), bird.position.clone()]
    now = start
    family.update(2)
    wildlifeHorn(capy.position)
    wildlifeHorn(bird.position)
    family.update(3)
    now = start + 1.4
    family.update(4)
    expect(capy.position).toEqual(places[0])
    expect(bird.position).toEqual(places[1])
    expect(ear.quaternion.equals(rest[0])).toBe(false)
    expect(wing.quaternion.equals(rest[1])).toBe(false)
  } finally { family.dispose() }
})

it.each([373048,1,4242,90210])('keeps the Mire family in step on safe ground through a full round, seed %i',seed => {
  params.set(worldSeaKind.def.id,1)
  const sampler = new HeightSampler(sharedTerrain(seed,settings))
  const {data} = sampler
  const occupied = structuralOccupancy(data)
  expect(MIRE_CAST.matches(data)).toBe(true)
  expect(MIRE_CAST.matches({settings:{...settings,look:0}})).toBe(false)
  const before = registrations()
  let now = 1800000000
  setDayClock(() => now)
  let water = 0, samples = 0
  const phone = build(sampler,true,() => { samples++; return water })
  const desktop = build(sampler,false)
  const {family,scene,camera,game} = phone
  try {
    const {plan,roots} = family
    expect(plan,'no safe bank').toBeDefined()
    expect(plan!.frogs.map(p => p.kind)).toEqual(expect.arrayContaining(['lantern','crown']))
    expect(desktop.family.plan).toEqual(plan)
    expect(roots.length).toBeGreaterThan(0)
    const warmed = [...phone.warm].flatMap(w => [...w.precompileMeshes!()])
    const draws = scene.getObjectsByProperty('isSkinnedMesh',true) as T.SkinnedMesh[]
    // A separate frog batch must still compile under the loading cover.
    const ready = new Set(warmed.flatMap(mesh => mesh instanceof T.Mesh ? [mesh.material] : []))
    for (const draw of draws) expect(ready.has(draw.material)).toBe(true)
    const last = roots.map(() => new T.Vector3())
    const turn = roots.map(() => new T.Quaternion())
    const back = roots[1].getObjectByName('perch')!
    const foot = new T.Vector3(), seat = new T.Vector3()
    let passenger = false, swimming = false, maxDraws = 0
    const start = now-plan!.offset
    for (let j=0;j<=ROUND*8;j++) {
      const t = j/8
      now = start+t
      camera.position.copy(roots[0].position).add(new T.Vector3(0,1,1))
      family.update(t+1)
      if (j%37===0) {
        desktop.family.update(t+1)
        expect(bones(desktop.family)).toEqual(bones(family))
        // A link opens beside her: it has to name the place and the way she is drawn (#1065).
        const link = family.whereabouts!('capybara',now)!, {x,z} = roots[0].position, yaw = roots[0].rotation.y
        expect(Math.hypot(link.x-x,link.z-z),'the link opens beside nobody at '+t).toBeLessThan(.01)
        expect(link.hx*Math.cos(yaw)-link.hz*Math.sin(yaw),'the link has her facing elsewhere at '+t).toBeGreaterThan(.999)
      }
      scene.updateMatrixWorld(true)
      const light = scene.getObjectByName('Mire frog shade and glow')!
      maxDraws = Math.max(maxDraws,draws.filter(m => m.visible && m.name!=='Wildlife warm-up').length+Number(light.visible))
      for (let i=0; i<roots.length; i++) {
        const root = roots[i], {x,y,z} = root.position
        const ground = sampler.heightAt(x,z)
        root.traverse(node => {
          if (!node.matrixWorld.elements.every(Number.isFinite)) throw Error('Nonfinite '+root.name+' '+node.name+' at '+t)
        })
        if (occupied.overlaps(x,z,.15) || lavaSurfaceAt(data.lava,x,z,-Infinity) >= ground ||
          y < ground || plan!.water-ground > .7) throw Error(root.name+' outside habitat at '+t+' on '+[x,y,z,ground])
        // Allow the speed of a short flight, but no step to another location
        // or instant reversal at a change of activity or the loop boundary.
        if (j && (last[i].distanceTo(root.position)>1 || turn[i].angleTo(root.quaternion)>.55))
          throw Error(root.name+' jumped at '+t+' from '+last[i].toArray()+' to '+[x,y,z])
        last[i].copy(root.position)
        turn[i].copy(root.quaternion)
        if (i===0 && y<plan!.water) swimming = true
      }
      roots[3].localToWorld(foot.set(-.044,-.568,0))
      if (foot.distanceTo(back.getWorldPosition(seat))<.002) passenger = true
    }
    expect(swimming).toBe(true)
    expect(passenger,'heron never made contact with the perch').toBe(true)
    expect(maxDraws).toBeGreaterThan(0)
    expect(maxDraws).toBeLessThanOrEqual(12)
    console.info('Mire',seed,'triangles',family.triangles,'peak phone draws',maxDraws)
    const held = bones(family)
    const calls = samples, afloat = roots[0].position.y
    water += .035
    now += 17
    family.update(ROUND+1)
    expect(bones(family)).toEqual(held)
    game.isPaused = true
    family.update(ROUND+18)
    expect(bones(family)).toEqual(held)
    expect(samples).toBe(calls)
    // Keep the room clock on the same frame to isolate the water alone.
    game.isPaused = false
    now -= 17
    family.update(ROUND+19)
    expect(roots[0].position.y).toBeGreaterThan(afloat)
    const resumed = bones(family)
    water -= .06
    family.update(ROUND+19)
    expect(bones(family)).toEqual(resumed)
  } finally {
    for (const run of [phone,desktop]) {
      run.family.dispose()
      expect(run.warm.size).toBe(0)
      expect(run.scene.children).toHaveLength(0)
    }
    expect(registrations()).toEqual(before)
  }
})

it('gives both visitors the same occupied Ripple Pads on the public Mire', () => {
  params.set(worldSeaKind.def.id,1)
  const data = sharedTerrain(canonicalSeed('swamp'),settings,{sealed:true})
  const sampler = new HeightSampler(data), normal = new T.Vector3()
  const ground = (x: number,z: number) => sampler.heightAt(x,z)
  const rivers = waterRiverLines(data,sampler,0)
  const seated = data.settings.riverSeating && !data.settings.waterwaysV2
  const water = (x: number,z: number) => springCavePoolSurfaceAt(data.caves ?? [],x,z,
    lavaSurfaceAt(data.lava,x,z,0,rivers,seated ? ground(x,z) : undefined))
  const grottos = buildGrottoLayout(data,ground,(x,z)=>1-sampler.normalAt(x,z,normal).y,
    water,(x,z)=>ground(x,z)<=water(x,z),1,0,.5)
  function visit(mobile: boolean) {
    params.set(qualityProfile.def.id,mobile ? 1 : 2)
    params.set(qualityLevel.def.id,mobile ? 2 : 3)
    const grove = createGrove(new T.Scene(),sampler,water,grottos)!
    try {
      const cups = grove.cups!.items
      const ctx = {data,sampler,game:{} as Game,liquidHeightAt:water,grove:{waterAt:water,grottos}}
      const { bank } = planMire(ctx)!
      // A late visitor can find a driver's spring already bent.
      if (mobile) for (const cup of cups) cup.leaves[2].tilt.setFromAxisAngle(new T.Vector3(0,0,1),.25)
      const choose = frogPads(ctx,bank)
      const places = choose(cups).slice(0,3)
      expect(places.length).toBeGreaterThan(0)
      expect(new Set(places).size).toBe(places.length)
      const seats = places.map(i => {
        expect(cups[i].p.kind).toBe('ripple')
        return [0,1].map(end => rippleRest(cups[i],end,new T.Vector3()))
      })
      // A rebuilt grove can keep the same stems with one landing underwater.
      const wet = seats[0][1].clone()
      wet.x = wrapCoord(wet.x,data.size)
      wet.z = wrapCoord(wet.z,data.size)
      ctx.grove.waterAt = (x,z) => Math.hypot(x-wet.x,z-wet.z)<.01 ? wet.y+.01 : water(x,z)
      expect(choose([...cups])).not.toContain(places[0])
      return seats
    } finally {
      grove.dispose()
    }
  }
  expect(visit(true)).toEqual(visit(false))
})

// Crowd all nine into drawing range, with the pads on the next image of
// the bank. A pulse used to flash and sound a whole world from its frog.
it.each([false,true])('keeps the bank frogs, limits draws and wraps the pad shield (mobile %s)', mobile => {
  params.set(qualityProfile.def.id,mobile ? 1 : 2)
  params.set(qualityLevel.def.id,mobile ? 2 : 3)
  for (const p of [worldSeaKind,faunaShield,faunaRange]) params.set(p.def.id,1)
  setDayClock(() => 1800000000)
  const sampler = new HeightSampler(sharedTerrain(373048,settings)), {data} = sampler
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const game = {scene,camera,isPaused:false} as unknown as Game
  let pads: ReturnType<typeof lobeGrove> | undefined
  const tilt = new T.Quaternion()
  const ctx = { game,sampler,data,arrival:new Arrival(data,sampler),liquidHeightAt:()=>0,
    garden:{layout:()=>[],tend(){},lantern(){}},
    grove:{grottos:[],waterAt:()=>pads ? -Infinity : 0,cups:()=>pads?.items,tiltAt:()=>tilt} }
  const plan = planMire(ctx)!, {x,z} = plan.bank, y = plan.water
  plan.frogs = [
    {kind:'crown',x:x-4,y,z:z-4,yaw:0,scale:1},
    {kind:'lantern',x:x-4,y,z:z+4,yaw:0,scale:1},
  ]
  camera.position.set(x,y+2,z)
  const owners = vi.spyOn(curve,'setCurveOwner')
  const family = drain(MIRE_CAST.create(ctx))
  const light = scene.getObjectByName('Mire frog shade and glow') as T.InstancedMesh
  const pivots = new Map(owners.mock.calls)
  owners.mockRestore()
  const drawn = () => family.roots.filter(r=>r.name.startsWith('Tree frog') && r.visible)
  const count = () => {
    let n = 0
    forEachWildlife((_x,_y,_z,_r,_b,id) => { if (id==='mire-frog') n++ })
    return n
  }
  const sound = new T.Vector3()
  const off = onZorbPulse((_ball,centre)=>sound.copy(centre))
  const material = new T.MeshBasicMaterial()
  try {
    expect(count()).toBe(6)
    const bank = drawn().map(r=>r.position.clone())
    expect(bank).toHaveLength(6)
    // A vehicle leans the plant. At the same room time the frogs must
    // turn with their leaves about the stem, even without a pad in view.
    const facing = drawn().map(r=>r.quaternion.clone())
    tilt.setFromAxisAngle(new T.Vector3(1,0,0),.24)
    family.update(.5)
    drawn().forEach((root,i)=>{
      const stem = plan.frogs[Math.floor(i/3)]
      const carried = bank[i].clone().sub(stem).applyQuaternion(tilt).add(stem)
      expect(root.position.distanceTo(carried)).toBeLessThan(.0001)
      expect(root.quaternion.angleTo(facing[i].premultiply(tilt))).toBeLessThan(.0001)
    })
    tilt.identity()
    pads = lobeGrove(scene,[-5,0,5].map(d=>({kind:'ripple',x:x+data.size+3,y,z:z-data.size+d,
      radius:4,yaw:0,scale:.83})),data.size,material,{field:new LodField(MIRE_LOD,1),masked:false})
    family.update(1)
    expect(count()).toBe(9)
    expect(drawn()).toHaveLength(6)
    expect(family.roots.filter(r=>/^Tree frog (lantern|crown)/.test(r.name)).map(r=>r.position)).toEqual(bank)
    const rider = family.roots.find(r=>r.name==='Tree frog ripple 1')!
    const at = rider.getWorldPosition(new T.Vector3())
    camera.position.copy(at).y++
    family.update(2)
    expect(rider.visible).toBe(true)
    // Detached coats and eyes at every distance must bend with their
    // own blade, including across the seam. Bank frogs keep their bend.
    const origins = new Set<T.Object3D>()
    for (const root of family.roots.filter(r=>r.name.startsWith('Tree frog'))) {
      const meshes = root.parent!.children.filter(m=>m instanceof T.SkinnedMesh && m.name.startsWith(root.name+','))
      expect(meshes.length).toBeGreaterThan(0)
      const pivot = pivots.get(meshes[0])
      for (const mesh of meshes) expect(pivots.get(mesh)).toBe(pivot)
      if (root.name.includes('ripple')) {
        expect(pivot?.userData.rigidCurveRoot).toBe(true)
        expect(pivot!.getWorldPosition(new T.Vector3()).distanceTo(root.getWorldPosition(new T.Vector3()))).toBeLessThan(5)
        origins.add(pivot!)
      } else expect(pivot).toBeUndefined()
    }
    expect(origins.size).toBe(3)
    emitDisturbance(at.x,at.y,at.z,.1,9,DISTURBANCE_LASER)
    family.update(2.02)
    const flash = scene.getObjectByName('creature-zorb-shield')!
    expect(flash.visible).toBe(true)
    expect(flash.position.distanceTo(at)).toBeLessThan(rider.userData.shieldBounds.radius)
    expect(sound).toEqual(flash.position)
    // A distant caller used to be culled before its neighbours' leaves
    // were in sight. Watch the actual far coats and the shared halo draw.
    for (const p of [sunDayLength,sunSpatialScale,sunTimeOfDay]) params.set(p.def.id,0)
    // Sorting before water always passes a generic transparency audit
    // but lets the pond paint over the glow for a driver on the bank.
    expect(trackedAcrossWater().get(light)).toBe('above')
    expect(light.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
    expect(orderFor(light.renderOrder,true)).toBeLessThan(WATER_RENDER_ORDER)
    const powers = light.geometry.attributes.frogLight
    const callers = new Set<string>()
    const start = 1800000000-family.plan!.offset
    let clock = start
    setDayClock(()=>clock)
    camera.position.copy(at).y += 30
    for (let j=0;j<120;j++) {
      clock = start+j/8
      family.update(3+j/8)
      const speaking = drawn().filter(r=>r.getObjectByName('throat')!.userData.voice>0)
      expect(speaking.length).toBeLessThanOrEqual(1)
      if (!speaking.length) continue
      const singer = speaking[0]
      const coat = scene.getObjectByName(singer.name+', far coat')!
      expect(coat.visible).toBe(true)
      expect(coat.userData.frog).toBe(singer.getObjectByName('throat')!.userData)
      expect(light.visible).toBe(true)
      expect(light.count).toBe(1)
      expect(powers.getX(0)).toBeGreaterThan(0)
      if (singer.name.includes('ripple')) callers.add(singer.name)
    }
    expect(callers.size).toBeGreaterThan(1)
    params.set(sunTimeOfDay.def.id,12)
    for (let j=0;j<120;j++) {
      clock = start+j/8
      family.update(18+j/8)
      expect(light.visible).toBe(false)
    }
    pads.dispose()
    pads = undefined
    family.update(34)
    expect(count()).toBe(6)
    expect(rider.visible).toBe(false)
    expect(flash.visible).toBe(false)
  } finally {
    off()
    family.dispose()
    expect(trackedAcrossWater().has(light)).toBe(false)
    pads?.dispose()
    material.dispose()
  }
})

// Frogs once planned their plants by the sea alone while the grove used each lake's own level.
// One plant judged differently moves every plant after it, so on half of all worlds the frogs
// sat in the air 40 to 215 m from any leaf. Seeds 13 and 16 are two of those.
it.each([13,16])('seats every frog on a plant that grows, on its own side of the seam, seed %i',seed => {
  const sampler = new HeightSampler(sharedTerrain(seed,settings)), {data} = sampler
  const waterAt = (x: number, z: number) => lavaSurfaceAt(data.lava,x,z,0)
  const grottos = [{x:40,z:-60,style:0,species:0,plants:[],index:0}]
  const grown = new Set(mirePlants(sampler,waterAt,grottos).plants.map(p => p.kind+wrapCoord(p.x,data.size).toFixed(3)+','+wrapCoord(p.z,data.size).toFixed(3)))
  const {frogs,bank} = planMire({sampler,data,game:{} as Game,liquidHeightAt:waterAt,grove:{waterAt,grottos}})!
  expect(frogs.length).toBeGreaterThan(0)
  for (const p of frogs) {
    expect(grown.has(p.kind+wrapCoord(p.x,data.size).toFixed(3)+','+wrapCoord(p.z,data.size).toFixed(3)),p.kind).toBe(true)
    expect(Math.max(Math.abs(p.x-bank.x),Math.abs(p.z-bank.z))).toBeLessThanOrEqual(data.size/2)
  }
})

// In sight of the start (#863) the mother and calf are on open ground, where a wrong step shows: a paw over or under the turf, the
// calf walking through its mother, or a jump where the round starts again.
it.each(['first','second'])('grazes the mother and calf on even ground near the start, the third still at the bank, on the %s start with a lawn',nth => {
  params.set(worldSeaKind.def.id,1)
  // Which starts have a lawn ahead is the ground's and the base's to say, so the test looks for them.
  let left = nth === 'first' ? 1 : 2
  const seed = [373048,4242,2,13,41,77,349433,894493].find(s => {
    const sampler = new HeightSampler(sharedTerrain(s,settings)), {data} = sampler
    return planMire({sampler,data,arrival:new Arrival(data,sampler),game:{} as Game,liquidHeightAt:() => 0})?.lawn && --left === 0
  })
  if (seed === undefined) throw Error('no start with a lawn ahead')
  const sampler = new HeightSampler(sharedTerrain(seed,settings)), {data} = sampler, scene = new T.Scene(), camera = new T.PerspectiveCamera()
  let now = 1800000000
  setDayClock(() => now)
  const arrival = new Arrival(data,sampler)
  const family = drain(MIRE_CAST.create({sampler,data,arrival,game:{scene,camera,isPaused:false} as unknown as Game,liquidHeightAt:() => 0}))
  try {
    const {bank,lawn,offset} = family.plan!, [mother,host,calf] = family.roots
    expect(lawn,'a lawn in the first view').toBeDefined()
    expect(arrival.taken?.family).toBe('capybaras')
    const pair = [mother,calf], last = pair.map(() => new T.Vector3()), turn = pair.map(() => new T.Quaternion())
    const legs = pair.map(root => ['fore L','fore R','hind L','hind R'].map(name => root.getObjectByName(name+' foot')!))
    const prints = pair.map(() => legs[0].map(() => new T.Vector3())), paw = new T.Vector3(), quiet = [0,0]
    // As she lies down and gets up all four paws tuck along the turf, 4.5 cm eased over two and a half seconds. The fastest eighth of a
    // second of that, and a tenth more for a slope, is the most a paw that carries her may move. A walking step moves it many times as far.
    const tuck = 1.1*loafShift(true,1)*1.5/2.5/8
    for (let j=0;j<=ROUND*8;j++) {
      // Sample a complete walking outing. Flight phases have their own gallop checks.
      now = 1800000000-offset+j/8
      camera.position.copy(mother.position)
      family.update(j/8+1)
      scene.updateMatrixWorld(true)
      pair.forEach((root,i) => {
        let down = 0, still = 0
        legs[i].forEach((foot,k) => {
          // A foot's joint lies at its sole (solveLimb in creatures/rig.ts).
          foot.getWorldPosition(paw)
          const gap = paw.y-sampler.heightAt(paw.x,paw.z)
          expect(gap,root.name+' paw under the turf at '+j/8).toBeGreaterThan(-.01)
          expect(gap,root.name+' paw in the air at '+j/8).toBeLessThan(.1)
          if (gap < .01) down++
          if (j && prints[i][k].distanceTo(paw) < tuck) still++
          prints[i][k].copy(paw)
        })
        // A walk lifts two paws at most, and whatever carries the body stays on its print: no paw slides over the turf.
        expect(down,root.name+' paws on the ground at '+j/8).toBeGreaterThanOrEqual(2)
        if (j) expect(still,root.name+' planted paws at '+j/8).toBeGreaterThanOrEqual(1)
        if (down === 4) quiet[i]++
        if (j && (last[i].distanceTo(root.position) > .1 || turn[i].angleTo(root.quaternion) > .2)) throw Error(root.name+' jumped at '+j/8)
        last[i].copy(root.position)
        turn[i].copy(root.quaternion)
      })
      // Half of each body's length: they can turn on the spot side by side.
      expect(Math.hypot(mother.position.x-calf.position.x,mother.position.z-calf.position.z)).toBeGreaterThan(1.25)
      expect(Math.hypot(host.position.x-bank.x,host.position.z-bank.z)).toBeLessThan(8)
    }
    // They graze and lie on all fours for most of the round.
    for (const n of quiet) expect(n).toBeGreaterThan(ROUND*8*.6)
  } finally { family.dispose() }
})

// Where the ground in the first view is too steep for them, the wading heron stands there instead (#863). A bird in the air over a
// slope, or sunk in it to the knee, is what would show.
it.each([90210,41])('stands the wading heron on the rise near the start, everybody else still at the bank, seed %i',seed => {
  params.set(worldSeaKind.def.id,1)
  const sampler = new HeightSampler(sharedTerrain(seed,settings)), {data} = sampler, scene = new T.Scene(), camera = new T.PerspectiveCamera()
  let now = 1800000000
  setDayClock(() => now)
  // In front of the base the capybaras find a lawn here. Without one, whatever the ground of the day, she has to stand well.
  const arrival = new Arrival(data,sampler), settle = arrival.settle.bind(arrival)
  arrival.settle = (who,ask,plan,spots) => who === 'capybaras' ? undefined : settle(who,ask,plan,spots)
  const family = drain(MIRE_CAST.create({sampler,data,arrival,game:{scene,camera,isPaused:false} as unknown as Game,liquidHeightAt:() => 0}))
  try {
    const {bank,lawn,rise,water} = family.plan!, wader = family.roots[4]
    expect(lawn).toBeUndefined()
    expect(rise,'a rise in the first view').toBeDefined()
    expect(arrival.taken?.family).toBe('great blue heron')
    const last = new T.Vector3(), sole = new T.Vector3(), feet = ['left','right'].map(side => wader.getObjectByName(side+' leg foot')!)
    for (let j=0;j<=ROUND*8;j++) {
      now = 1800000000+j/8
      camera.position.copy(wader.position)
      family.update(j/8+1)
      scene.updateMatrixWorld(true)
      // It steps, and rests on one leg: one foot always carries it, and neither goes into the ground.
      const gaps = feet.map(foot => {
        foot.getWorldPosition(sole)
        const ground = sampler.heightAt(sole.x,sole.z)
        expect(ground).toBeGreaterThan(water+1)
        return sole.y-ground
      })
      expect(Math.min(...gaps),'the lower foot at '+j/8).toBeGreaterThan(-.01)
      expect(Math.min(...gaps),'the lower foot at '+j/8).toBeLessThan(.01)
      if (j && last.distanceTo(wader.position) > .15) throw Error('jumped at '+j/8)
      last.copy(wader.position)
      for (const root of family.roots.slice(0,3)) expect(Math.hypot(root.position.x-bank.x,root.position.z-bank.z)).toBeLessThan(9)
    }
  } finally { family.dispose() }
})

it('keeps the rare dash inside the cleared bank and lawn, including the turn back into a walk', () => {
  params.set(worldSeaKind.def.id,1)
  const sampler = new HeightSampler(sharedTerrain(755146,settings)), {data} = sampler
  const occupied = structuralOccupancy(data)
  const ctx = {sampler,data,game:{} as Game,liquidHeightAt:()=>0,arrival:new Arrival(data,sampler)}
  const plan = planMire(ctx)!
  const at = new T.Vector3(), last = at.clone(), dir = new T.Vector3(), before = dir.clone()
  for (const i of [0,1,2]) {
    const route = capybaraRound(plan,i)
    let peak = 0, bursts = 0, frames = 0
    const hz = 60
    for (let n=0;n<=2*ROUND*hz;n++) {
      const running = route.run>0
      const yaw = route.place(1800000000+n/hz,at)
      dir.set(Math.cos(yaw),0,-Math.sin(yaw))
      const speed = last.distanceTo(at)*hz
      if (n && !(speed<6 && before.angleTo(dir)<.08)) throw Error('jump at '+n/hz)
      if (route.run) {
        if (!running) bursts++
        frames++
        peak = Math.max(peak,speed)
        for (const along of [-.45,0,.45]) {
          if (occupied.overlaps(at.x+along*dir.x,at.z+along*dir.z,.32)) throw Error('solid in gallop at '+n/hz)
        }
      }
      last.copy(at)
      before.copy(dir)
    }
    expect(bursts).toBe(1)
    expect(frames/hz).toBeGreaterThan(.8)
    expect(frames/hz).toBeLessThan(ROUND*.03)
    expect(peak).toBeGreaterThan(2)
  }
})
