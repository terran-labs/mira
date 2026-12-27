import { afterEach, expect, it } from 'vitest'
import { Group, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { createIceFauna, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { PolarDraw } from '../../src/world/creatures/iceFauna/smallLife/draw'
import { SmallSwim } from '../../src/world/creatures/iceFauna/smallLife/motion'
import { MARGIN, planNursery, type Nursery } from '../../src/world/creatures/iceFauna/smallLife/nursery'
import { creatureFinds } from '../../src/world/guide/worldIndex'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { setSeaLeads } from '../../src/world/terrain/seaIce'
import { iceTopAt, leadEdgeAt } from '../../src/world/terrain/seaLeads'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { forEachWildlife } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'

const now = 1_800_000_000
const home: Nursery = { x:1023,z:20,size:2048,seed:83,radius:7,sea:0,depth:6 }
afterEach(() => {
  setCreatureRoom(undefined)
  resetCreatureEvents()
  setDayClock(() => Date.now()/1000)
  setSeaLeads(false,()=>Infinity,null)
  applyPlanet('volcanic',1)
  snapSeaLevel()
})

function glacial(seed: number) {
  applyPlanet('ice',seed)
  snapSeaLevel()
  const data = sharedTerrain(seed,currentTerrainSettings()), sampler = new HeightSampler(data)
  const keeper = new LeadKeeper()
  keeper.sync(data,1,true)
  const leads = keeper.plan
  const world = iceWorldOf(data,sampler,leads.sea,undefined,leads)
  const arrival = materializationPointOf(sampler)
  const pod = planNarwhals(world,leads,data.cell)
  return {data,sampler,keeper,leads,pod,arrival}
}

it('keeps the whole swim in liquid water above the real shelf, clear of whale lanes', () => {
  for (const seed of [526290,1,373048]) {
    const {data,keeper,leads,pod,arrival} = glacial(seed)
    if (!leads.count) continue
    const h = planNursery(data,leads,arrival,pod)!
    expect(h, 'Glacial '+seed).toBeTruthy()
    expect(planNursery(data,leads,arrival,pod)).toEqual(h)
    expect(planNursery(data,leads,arrival,pod,h)).not.toEqual(h)
    expect(planNursery(data,null,arrival,pod)).toBeNull()
    const life = new SmallSwim(h)
    let gap = Infinity
    for (let s=0; s<96; s++) {
      life.place(now+s*.45,[],null)
      for (const a of [...life.school,...life.angels]) {
        gap = Math.min(gap,leads.sea-a.y,a.y-iceTopAt(data,keeper.tops!,a.x,a.z))
      }
    }
    expect(gap).toBeGreaterThan(.3)
    console.info('Glacial lead',seed,arrival.x,arrival.z,h,'least clearance',gap)
  }
})

it('waits for the room before visiting the lights and gives a late visitor the same positions', () => {
  const vehicle = {id:3,x:-1025,y:-1.7,z:24,heading:0,nose:2,radius:2}
  const sent: CreatureEvent[] = []
  setCreatureRoom({active:()=>true,speaksFor:id=>id===3,send:e=>sent.push(e)})
  const first = new SmallSwim(home)
  first.place(now,[vehicle],null)
  first.place(now+2,[vehicle],null)
  expect(sent.length).toBeGreaterThan(0)
  const plain = new SmallSwim(home)
  plain.place(now+15,[vehicle],null)
  const restore = () => resetCreatureEvents(sent.map(e => decodeCreatureEvent(encodeCreatureEvent(e))!))
  restore()
  first.place(now+15,[vehicle],null)
  const late = new SmallSwim(home)
  restore()
  late.place(now+15,[vehicle],null)
  expect(first.angels).toEqual(late.angels)
  const distance = (s: SmallSwim) => s.angels.reduce((d,a)=>d+Math.hypot(a.x-home.x,a.z-home.z),0)
  expect(distance(first)).toBeLessThan(distance(plain))
  for (const a of first.angels) expect(wrapDistance(a.x,a.z,vehicle.x,vehicle.z,home.size)).toBeGreaterThan(3)
})

it.each([0,2])('parts without jumping and closes behind a vehicle crossing %i m off centre at the world seam', offset => {
  const a = new SmallSwim(home), b = new SmallSwim(home)
  const visitor = {id:9,x:-1025,y:-2,z:20+offset,radius:2,vx:5}
  let gap = Infinity, open = false, jump = 0
  for (let n=-180; n<=180; n++) {
    visitor.x = -1025+n/12
    const t = now+n/60
    const previous = a.school.map(f => [f.x,f.y,f.z])
    a.place(t,[visitor],null)
    for (const [i,f] of a.school.entries()) {
      const [x,y,z] = previous[i]
      if (n > -180) jump = Math.max(jump, Math.hypot(f.x-x,f.y-y,f.z-z)/f.length)
      if (!f.visible) throw new Error('A fish disappeared beside one vehicle')
      gap = Math.min(gap,Math.hypot(wrapDistance(f.x,f.z,visitor.x,visitor.z,home.size),f.y-visitor.y))
      if (Math.abs(f.z-20)>3) open = true
    }
  }
  expect(gap).toBeGreaterThan(3)
  expect(jump).toBeLessThan(1) // No fish travels its own length in one frame.
  expect(open).toBe(true)
  b.place(now+3,[],null)
  expect(a.school).toEqual(b.school)
})

it.each([526290,1,373048])('swims around a parked hull even between frames on Glacial %i', seed => {
  const {data,leads,pod,arrival} = glacial(seed)
  const h = planNursery(data,leads,arrival,pod)!
  const free = new SmallSwim(h)
  free.place(now+2,[],null)
  // Park a hovercraft in the middle, then directly across four paths.
  const centre = {x:h.x,y:h.sea-1.95,z:h.z}
  for (const {x,y,z} of [centre,free.angels[1],free.angels[12],free.school[2],free.school[28]]) {
    const boat = { id:3,x,y,z,radius:1.4671,long:2.0375,nose:2.0375,heading:Math.atan2(x-h.x,z-h.z) }
    const life = new SmallSwim(h)
    const swimmers = [...life.angels,...life.school]
    const last = swimmers.map(()=>new Vector3())
    const p = new Vector3(), step = new Vector3()
    let least = Infinity, jump = 0
    for (let frame=0; frame<45*60; frame++) {
      life.place(now+frame/60,[boat],null)
      for (const [i,a] of swimmers.entries()) {
        if (!a.visible) throw new Error('A swimmer disappeared beside a parked hull')
        p.set(wrapDelta(boat.x,a.x,h.size),a.y-boat.y,wrapDelta(boat.z,a.z,h.size))
        if (frame) {
          // Both ends can be clear while the segment crosses the hull.
          step.subVectors(p,last[i])
          jump = Math.max(jump,step.length()/a.length)
          const u = Math.max(0,Math.min(1,-last[i].dot(step)/(step.lengthSq() || 1)))
          least = Math.min(least,step.multiplyScalar(u).add(last[i]).length())
        }
        last[i].copy(p)
      }
    }
    expect(least).toBeGreaterThan(Math.hypot(boat.long,boat.radius)+MARGIN)
    expect(jump).toBeLessThan(1)
  }
})

it('keeps both skins attached while the nearest members exchange places and detail', () => {
  const life = new SmallSwim(home)
  const eye = new Vector3(), group = new Group()
  for (const species of ['angel','cod'] as const) {
    const groupOf = species === 'angel' ? life.angels : life.school
    const draw = new PolarDraw(species,groupOf.length,group)
    try {
      drain(draw.build())
      for (let j=0; j<90; j++) {
        life.place(now+j/30,[],null)
        eye.set(home.x+10*Math.sin(j*.12),-2,home.z+2)
        draw.sync(groupOf,eye,home.size,1/30,1)
        group.updateMatrixWorld(true)
        for (const mesh of draw.meshes) {
          if (mesh.material.transparent) expect(waterSortOf(mesh)).toBe('tracked')
          const g = mesh.geometry, idx = g.index!.array
          const end = g.drawRange.count
          let least = Infinity, most = 0
          const v = new Vector3()
          for (let i=0; i<end; i+=113) {
            const k = idx[i]
            const d = mesh.getVertexPosition(k,v).distanceTo(eye)
            least = Math.min(least,d)
            most = Math.max(most,d)
          }
          expect(Number.isFinite(least)).toBe(true)
          expect(most).toBeLessThan(25)
        }
      }
    } finally { draw.dispose() }
  }
  expect(group.children).toHaveLength(0)
})

it('keeps Search working out of view, freezes through pause and removes both entries when the lead closes', () => {
  const {data,sampler,leads} = glacial(526290)
  const state = {scene:new Scene(),camera:new PerspectiveCamera(),isPaused:false}
  let clock = now
  setDayClock(()=>clock)
  setSeaLeads(true,(x,z)=>leadEdgeAt(leads,x,z),null,leads)
  const fauna = createIceFauna({game:state as unknown as Game,data,sampler})
  const found = () => creatureFinds([forEachWildlife],{x:0,z:0},data.size)
    .filter(f=>f.live==='sea-angels'||f.live==='silver-cod')
  try {
    state.camera.position.y = 10000
    fauna.update(1)
    const before = found()
    expect(before.map(f=>f.name).sort()).toEqual(['Sea angel','Silver cod'])
    state.isPaused = true
    clock += 30
    fauna.update(2)
    expect(found()).toEqual(before)
    setSeaLeads(false,()=>Infinity,null)
    expect(found()).toHaveLength(0)
  } finally { fauna.dispose() }
  expect(found()).toHaveLength(0)
})
