import { afterEach, expect, it } from 'vitest'
import { Group, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { CREATURE_PLANS, CREATURE_VISIT, decodeCreatureEvent, encodeCreatureEvent, toQuarters, type CreatureEvent } from '../../shared/creatureEvents'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { createIceFauna, iceWorldOf } from '../../src/world/creatures/iceFauna'
import { planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { smallLife } from '../../src/world/creatures/iceFauna/smallLife'
import { PolarDraw } from '../../src/world/creatures/iceFauna/smallLife/draw'
import { SmallSwim } from '../../src/world/creatures/iceFauna/smallLife/motion'
import { ANGELS, CLUSTERS, COD, MARGIN, planNursery, type Nursery } from '../../src/world/creatures/iceFauna/smallLife/nursery'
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
  resetCreatureEvents([])
  first.place(now+15,[vehicle],null)
  expect(first.angels).toEqual(plain.angels)
})

it('keeps the same lamp visit as a late joiner when the beluga lane replans', () => {
  const {data,leads,sampler,pod} = glacial(526290)
  const h = planNursery(data,leads,undefined,pod)!
  let family: {x:number; z:number} | null = null
  const client = () => smallLife({data,sampler,game:{} as Game},new Group(),()=>leads,()=>pod,()=>family,()=>undefined)
  const first = client(), late = client()
  const record: CreatureEvent = { plan:CREATURE_PLANS.seaAngels,kind:CREATURE_VISIT,group:0,member:0,
    who:3,start:now,end:now+32,x:toQuarters(h.x),z:toQuarters(h.z) }
  const positions = (life: typeof first, t: number) => {
    const points: number[][] = []
    life.visit(t,(x,y,z)=>points.push([x,y,z]))
    return points
  }
  setCreatureRoom({active:()=>true,speaksFor:()=>false,send:()=>{}})
  try {
    resetCreatureEvents([record])
    positions(first,now+4)
    family = {x:h.x+100,z:h.z}
    const midway = positions(first,now+15)
    resetCreatureEvents([record]) // A late visitor receives the same record on arrival.
    expect(positions(late,now+15)).toEqual(midway)
    const [x,,z] = midway[0]
    expect(wrapDistance(x,z,h.x,h.z,h.size)).toBeLessThan(1)
    resetCreatureEvents([]) // A new welcome can use the same adapter and clock.
    const empty = positions(first,now+15)
    expect(empty).not.toEqual(midway)
    expect(positions(late,now+15)).toEqual(empty)
  } finally { first.dispose(); late.dispose() }
})

it.each([0,2])('parts without jumping and closes behind a vehicle crossing %i m off centre at the world seam', offset => {
  const a = new SmallSwim(home), b = new SmallSwim(home)
  const visitor = {id:9,x:-1025,y:-2,z:20+offset,radius:2,vx:5}
  let gap = Infinity, open = false, jump = 0
  // Include the entire approach and return, even from beyond sight.
  const frames = 20*60
  for (let n=-frames; n<=frames; n++) {
    visitor.x = -1025+n/12
    const t = now+n/60
    const previous = a.school.map(f => [f.x,f.y,f.z])
    a.place(t,[visitor],null)
    for (const [i,f] of a.school.entries()) {
      const [x,y,z] = previous[i]
      if (n > -frames) jump = Math.max(jump, Math.hypot(f.x-x,f.y-y,f.z-z))
      if (!f.visible) throw new Error('A fish disappeared beside one vehicle')
      gap = Math.min(gap,Math.hypot(wrapDistance(f.x,f.z,visitor.x,visitor.z,home.size),f.y-visitor.y))
      if (Math.abs(f.z-20)>3) open = true
    }
  }
  expect(gap).toBeGreaterThan(3)
  expect(jump).toBeLessThanOrEqual(codSpeed/60)
  expect(open).toBe(true)
  b.place(now+frames/60,[],null)
  expect(a.school).toEqual(b.school)
})

const hull = { id:3,radius:1.4671,long:2.0375,nose:2.0375 }

it('agrees at the stern after a late arrival, a quarter second stall or a seek', () => {
  setCreatureRoom({active:()=>true,speaksFor:()=>false,send:()=>{}})
  const {x,z} = home
  const visitor = (frame: number) => ({...hull,x:x+.04*frame/60,y:-1.95,z:z-1.7,vx:.04,heading:0})
  const records = Array.from({length:CLUSTERS},(_,group)=>({
    plan:CREATURE_PLANS.seaAngels,kind:CREATURE_VISIT,member:0,group,who:hull.id,
    start:now-10,end:now+22,x:toQuarters(x),z:toQuarters(z-1.7-hull.nose-2.3),
  }))
  for (const list of [[],records]) {
    resetCreatureEvents(list)
    const positions = (start: number, step: number) => {
      const swim = new SmallSwim(home)
      for (let i=start; i<=8; i+=step) swim.place(now+i/60,[visitor(i)],null)
      return [...swim.angels,...swim.school]
    }
    const direct = positions(8,1)
    expect(positions(-60,1)).toEqual(direct)
    expect(positions(-60,2)).toEqual(direct)
    expect(positions(-7,15)).toEqual(direct)
    expect(positions(-292,300)).toEqual(direct)
  }
})

type Path = (s: number) => {x:number; y:number; z:number; heading:number; vx?:number; vy?:number; vz?:number}

// Differentiate the original undisturbed paths. A detour may not make a
// swimmer faster. For angels include the steepest part of the eight second
// lamp visit and the shorter stroke, both cubic fades with peak slope 1.5.
const angelSpeed = Math.hypot(
  .083*(.65+.145*(ANGELS-1)) + .44*.36 + 1.5/8*(7.2+Math.hypot(2.65,.68)+.44),
  .55*.36 + .16*2*Math.PI*(.17/.61)*1.5,
)
// Centre of the ellipse, rotation of the outer rank and the tail beat.
const rankRadius = Math.hypot(.74*2+.24*.5+.065+.09,.72+.23*.5+.055+.036*4)
const codSpeed = Math.hypot(3.65*.22 + 3.65/2.42*.22*rankRadius + .39*.065, .075*.39+.11*.44)

function replayHull(h: Nursery, seconds: number, path: Path, start = now) {
  const life = new SmallSwim(h)
  const swimmers = [...life.angels,...life.school]
  const last = swimmers.map(()=>new Vector3())
  const p = new Vector3(), step = new Vector3(), travel = new Vector3()
  let least = Infinity, fastest = 0, previous = path(0), lastTime = start
  for (let frame=0; frame<seconds*60; frame++) {
    const boat = { ...hull,...path(frame/60) }
    travel.set(wrapDelta(previous.x,boat.x,h.size),boat.y-previous.y,wrapDelta(previous.z,boat.z,h.size))
    const t = start+frame/60
    life.place(t,[boat],null)
    for (const [i,a] of swimmers.entries()) {
      if (!a.visible) throw new Error('A swimmer disappeared beside the hull')
      p.set(wrapDelta(boat.x,a.x,h.size),a.y-boat.y,wrapDelta(boat.z,a.z,h.size))
      if (frame) {
        // Both ends can be clear while the segment crosses the hull.
        step.subVectors(p,last[i])
        const u = Math.max(0,Math.min(1,-last[i].dot(step)/(step.lengthSq() || 1)))
        least = Math.min(least,step.multiplyScalar(u).add(last[i]).length())
        const cap = i < life.angels.length ? angelSpeed : codSpeed
        const distance = step.subVectors(p,last[i]).add(travel).length()
        fastest = Math.max(fastest,distance/(cap*(t-lastTime)))
      }
      last[i].copy(p)
    }
    previous = boat
    lastTime = t
  }
  expect(least).toBeGreaterThan(Math.hypot(hull.long,hull.radius)+MARGIN)
  expect(fastest).toBeLessThanOrEqual(1)
}

it.each([526290,1,373048])('swims around a parked hull even between frames on Glacial %i', seed => {
  const {data,leads,pod,arrival} = glacial(seed)
  const h = planNursery(data,leads,arrival,pod)!
  const free = new SmallSwim(h)
  free.place(now+2,[],null)
  // Park a hovercraft in the middle, then directly across four paths.
  const centre = {x:h.x,y:h.sea-1.95,z:h.z}
  for (const {x,y,z} of [centre,free.angels[1],free.angels[12],free.school[2],free.school[28]]) {
    replayHull(h,45,()=>({x,y,z,heading:Math.atan2(x-h.x,z-h.z)}))
  }
})

it('stays on a continuous route as the bow drifts past the centre and brakes', () => {
  const {x,z} = home, y = -1.95
  // Back over the old change of bearing, then drift across it sideways and astern.
  replayHull(home,12,t=>({x,y,z:z-.02*Math.max(0,10-t)**2/10,vz:.04*Math.max(0,10-t)/10,heading:0}))
  for (const offset of [0,1.7]) {
    replayHull(home,14,t=>({x:x-.22+.04*Math.min(t,11),y,z:z-offset,vx:t<11?.04:0,heading:0}))
  }
  for (const heading of [0,Math.PI/2,-Math.PI/2]) {
    replayHull(home,12,t=>({x:x-.125*Math.max(0,8-t)**2,y,z,vx:.25*Math.max(0,8-t),heading}))
  }
})

it('stays within swimming speed when a small course correction cuts across a cod', () => {
  // Reproduce the former lane crossing near the tight end of the ellipse.
  const tau = 2*Math.PI, u = Math.round(now*.22/tau)*tau + Math.PI/2
  const start = (u - (home.seed%97)*.071 + .54)/.22
  const angle = 13.5*Math.PI*(3-Math.sqrt(5))
  const radius = .45*(home.radius-hull.long-1-MARGIN-.45)
  const x = home.x+radius*Math.cos(angle), z = home.z+radius*Math.sin(angle)
  for (const [vx,short] of [[.04,.02],[.6,.10]]) {
    const path = (t: number) => ({ x:x-short+t*vx,z,y:-1.95,heading:-Math.PI/2,vx,vz:t ? .001 : -.001 })
    replayHull(home,2/60,path,start)
    const first = new SmallSwim(home), late = new SmallSwim(home)
    first.place(start,[{ ...hull,...path(0) }],null)
    const boat = { ...hull,...path(1/60) }
    first.place(start+1/60,[boat],null)
    late.place(start+1/60,[boat],null)
    expect(first.school).toEqual(late.school)
    expect(first.angels).toEqual(late.angels)
  }
})

it('keeps pace as a craft arrives diagonally, comes down beside the fish and leaves', () => {
  const {x,z} = home, y = -1.95
  const v = .5*Math.SQRT1_2
  replayHull(home,48,t=>({x:x+v*(t-24),y,z:z+v*(t-24),vx:v,vz:v,heading:0}))
  replayHull(home,18,t=>({x:x+.125*Math.max(0,t-4)**2,y,z,vx:.25*Math.max(0,t-4),heading:-Math.PI/2}))
  for (const up of [false,true]) replayHull(home,14,t=>{
    const u = Math.max(0,Math.min(1,(t-3)/8))
    const lift = u*u*(3-2*u)
    return {x:x+1,y:y+10*(up ? lift : 1-lift),z:z+.5,vy:(up ? 1 : -1)*7.5*u*(1-u),heading:0}
  })
})

it('keeps both skins attached while the nearest members exchange places and detail', () => {
  const life = new SmallSwim(home)
  const eye = new Vector3(), group = new Group()
  for (const species of ['angel','cod'] as const) {
    const groupOf = species === 'angel' ? life.angels : life.school
    const draw = new PolarDraw(species,groupOf.length,group)
    try {
      drain(draw.build())
      const capacity = draw.meshes.reduce((n,m)=>n+m.geometry.index!.count/3,0)
      expect(draw.triangles(0)+draw.triangles(1)+draw.triangles(2)).toBe(capacity)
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
    const residents = () => fauna.animals().filter(a=>/^(Sea angel|Silver cod) /.test(a.name))
    const all = residents()
    expect(all.filter(a=>a.name.startsWith('Sea angel '))).toHaveLength(CLUSTERS*ANGELS)
    expect(all.filter(a=>a.name.startsWith('Silver cod '))).toHaveLength(COD)
    expect(all.some(a=>a.shown)).toBe(false)
    state.camera.position.set(all[0].x,all[0].y,all[0].z)
    state.camera.updateMatrixWorld(true)
    state.isPaused = true
    clock += 30
    fauna.update(2)
    expect(found()).toEqual(before)
    expect(residents().every(a=>a.shown)).toBe(true)
    setSeaLeads(false,()=>Infinity,null)
    expect(found()).toHaveLength(0)
    expect(residents()).toEqual([])
  } finally { fauna.dispose() }
  expect(found()).toHaveLength(0)
})
