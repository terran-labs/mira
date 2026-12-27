import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { wrapDistance } from '../../shared/wrap'
import { ChimePart } from '../../src/audio/song/chimeStage'
import { qualityProfile } from '../../src/core/quality'
import { drain } from '../../src/core/sliced'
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
  const at = drain(glassBankSteps({data,sampler,clear,plants,arrival,liquidHeightAt},herd))
  expect(at).toBeDefined()
  if (!at) return
  const singer = singerPlace(data)!
  const elapsed = performance.now()-start
  const gap = wrapDistance(at.x,at.z,singer.x,singer.z,data.size)
  const shore = at.shore
  const pack = planEmberlings(at,seed), frames = birdFrames(pack)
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
  console.info('Fire bank',at,'survey ms',elapsed,'singer',singer.x,singer.z,'singer metres',gap,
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

it('plays only a room-approved lift, including on late join, and rejoins the same round', () => {
  const pack = planEmberlings(bank,seed), live = birdFrames(pack), joined = birdFrames(pack)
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

it.each([1,2])('defers skins and keeps wings sorted across water through all three shapes on profile %i', profile => {
  const scene = new T.Scene(), camera = new T.PerspectiveCamera()
  const game = {scene,camera,isPaused:false}
  const ctx = {game,sampler:{heightAt:land},liquidHeightAt:()=>-10,data:{seed,size:2048}} as unknown as WorldFaunaContext
  const original = qualityProfile.value, water = trackedAcrossWater().size, before = wildlifeSourceCount()
  qualityProfile.value = profile
  const start = performance.now()
  const family = atBank(ctx,bank)
  try {
    const opening = performance.now()-start
    expect(family.skins.bodies.done).toBe(false)
    expect(scene.children).toHaveLength(0)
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
    family.update(1)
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
    expect(films).toHaveLength(ROOSTS.length*3)
    expect(films.every(m=>trackedAcrossWater().get(m)==='above')).toBe(true)
    game.isPaused = true
    const held = JSON.stringify(family.frames)
    camera.position.set(0,2,22)
    family.update(2)
    expect(JSON.stringify(family.frames)).toBe(held)
    console.info(JSON.stringify({profile,opening,later:costs.reduce((a,b)=>a+b,0),slices:costs.length,max:Math.max(...costs),metrics}))
  } finally {
    family.dispose()
    qualityProfile.value = original
  }
  expect(wildlifeSourceCount()).toBe(before)
  expect(trackedAcrossWater().size).toBe(water)
  expect(scene.children).toHaveLength(0)
})
