/**
 * Glacial cast (#863): penguins, seals and foxes on the ice.
 *
 * Bugs these catch: an animal with a non-finite pose; one standing inside the ground or floating
 * above it; two players seeing a different animal at the same clock; anything moving while the game
 * is paused (#796); a family left registered after a world change; the cast mounting on a world that
 * is not Glacial.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { params, worldLavaAltitude } from '../../shared/params'
import { wrapDistance } from '../../shared/wrap'
import { faunaRange } from '../../shared/faunaParams'
import { seaLevel, setSeaClock, snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { waterSortOf } from '../../src/world/water/acrossSurface'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { leadPlanOf, nearestLead } from '../../src/world/terrain/seaLeads'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { forEachWildlife, wildlifeCompanyAt, wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { ICE_FAMILY, createIceFauna, iceWorldOf, isGlacial } from '../../src/world/creatures/iceFauna'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { buildPenguin, buildSeal, type FoxPose, type IceBuilder } from '../../src/world/creatures/iceFauna/models'
import { iceSkin } from '../../src/world/creatures/iceFauna/skin'
import { FoxCompany } from '../../src/world/creatures/iceFauna/foxCompany'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { reyRunSpeed, reyWalkSpeed } from '../../src/vehicles/rey/params'
import { COMPANY, creatureTripReach, type CreatureEvent } from '../../shared/creatureEvents'
import { FoxPassage } from '../../src/world/creatures/iceFauna/foxPassage'
import { crossingPenguinAt, planLeadCrossings, type LeadCrossing } from '../../src/world/creatures/iceFauna/leadPenguins'
import { FOXES, PENGUIN_FILES, PENGUIN_FILE_MOST, PENGUIN_WALK, SEALS, planIce, type IcePlan, type IceWorld } from '../../src/world/creatures/iceFauna/plan'
import { foxAt, newBody, newFoxPose, newPenguinPose, newSealPose, penguinAt, sealAt, type IceBody } from '../../src/world/creatures/iceFauna/pose'
import { sharedTerrain } from './sharedTerrain'

const SEEDS = [373048, 1, 4242, 90210]

function glacial(seed: number) {
  applyPlanet('ice', seed)
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const world = iceWorldOf(data, sampler, seaLevel())
  return { data, sampler, world }
}

const plans = new Map<number, { plan: IcePlan; world: IceWorld }>()
function iceOf(seed: number) {
  let got = plans.get(seed)
  if (!got) {
    const { world } = glacial(seed)
    got = { plan: planIce(world), world }
    plans.set(seed, got)
  }
  return got
}

afterEach(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
  setDayClock(() => Date.now() / 1000)
})

const finite = (b: IceBody, pose: object): boolean =>
  [b.x, b.y, b.z, b.yaw, b.pitch, b.roll, ...Object.values(pose)].every(v => typeof v !== 'number' || Number.isFinite(v))

/** Every animal of a plan at time t, as [body, pose] pairs. */
function everyone(plan: IcePlan, world: IceWorld, t: number): [IceBody, object][] {
  const out: [IceBody, object][] = []
  for (const file of plan.files) for (let m = 0; m < file.members.length; m++) {
    const b = newBody(), p = newPenguinPose(); penguinAt(file, m, world, t, b, p); out.push([b, p])
  }
  plan.seals.forEach((s, i) => { const b = newBody(), p = newSealPose(); sealAt(s, i, world, t, b, p); out.push([b, p]) })
  for (const r of plan.foxes) for (const w of [0, 1] as const) { const b = newBody(), p = newFoxPose(); foxAt(r, plan.files[r.file], w, world, t, b, p); out.push([b, p]) }
  return out
}

// Replay the biggest change at 60 Hz. A real movement divides into small
// steps, while a cut still travels the whole distance inside one of them.
function continuous<T>(name: string, start: number, end: number, at: (t: number) => T, distance: (a: T, b: T) => number) {
  function peak(from: number, steps: number, hz: number) {
    let last = at(from), step = 0, time = from
    for (let i = 1; i <= steps; i++) {
      const now = at(from + i / hz), d = distance(last, now)
      if (d > step) { step = d; time = from + (i - 1) / hz }
      last = now
    }
    return { step, time }
  }
  const frame = peak(start, Math.ceil((end - start) * 60), 60)
  const part = peak(frame.time, 16, 960)
  expect.soft(part.step / frame.step, name + ' at ' + frame.time).toBeLessThan(.5)
}

function animal<P>(build: IceBuilder<P>, pose: P) {
  const top = new THREE.Group(), batch = new FaunaBatch(), palette = materials(false)
  const { root, model } = build({ random: () => .5, mobile: false, batch, palette })
  const body = newBody(), head = model.nose.parent!
  top.add(root)
  batch.build(top, palette.fur, palette.polished, false)
  batch.sync()
  function show(t: number) {
    root.position.set(body.x, body.y + model.stand, body.z)
    root.rotation.set(body.roll, body.yaw, body.pitch, 'YZX')
    model.pose(pose, t)
    root.updateMatrixWorld(true)
    return head.getWorldQuaternion(new THREE.Quaternion())
  }
  return { top, root, body, pose, show, dispose() { batch.dispose(); palette.dispose() } }
}

const angle = (a: THREE.Quaternion, b: THREE.Quaternion) => a.angleTo(b)
const flat: IceWorld = { seed: 1, size: 2048, ground: () => 0, ice: 0 }

it('keeps both companions on foot through greeting, play, rest and the walk home, including a late arrival', () => {
  const {plan} = iceOf(526290)
  const round = plan.foxes[0], file = plan.files[round.file]
  const t0 = file.walkUp + file.dither + file.cascade + file.walkBack - file.offset + file.period
  const b = newBody(), p = newFoxPose()
  foxAt(round,file,0,flat,t0,b,p)
  const rey = {id:1,onFoot:true,x:b.x+5,y:1,z:b.z,waving:false,resting:false,vx:0}
  const records: CreatureEvent[] = []
  const pair = new FoxCompany()
  const adapter = {active:()=>true,speaksFor:()=>true,send:(e:CreatureEvent)=>{ records.push(e); receiveCreatureEvent(e) }}
  try {
    setCreatureRoom(adapter)
    for (let i=0;i<40;i++) pair.update(round,file,flat,t0+i/10,.1,rey)
    expect(records).toHaveLength(0)
    setCreatureRoom({...adapter,companions:()=>true})
    pair.update(round,file,flat,t0,.1,{...rey,x:b.x+10})
    expect(pair.inviting).toBe(false)
    pair.update(round,file,flat,t0,.1,{...rey,x:b.x+2})
    expect(pair.inviting).toBe(true)
    let curled = false, bowed = false, walked = false
    const last = [newBody(),newBody()]
    for (let i=0;i<1000;i++) {
      const t = t0+i/10
      rey.waving = i>=58 && i<76
      rey.vx = i>=80 && i<130 ? 1.5 : 0
      rey.x += rey.vx*.1
      rey.resting = i>=135
      rey.onFoot = i<210
      pair.update(round,file,flat,t,.1,rey)
      for (const w of [0,1] as const) {
        if (!pair.sample(w,flat,t,b,p)) foxAt(round,file,w,flat,t,b,p)
        else {
          curled ||= rey.resting && p.curl > .9
          bowed ||= p.playBow > .5
          walked ||= rey.vx > 0 && p.gait > 0
        }
        expect(Number.isFinite(b.x+b.y+b.z+b.yaw+p.stride)).toBe(true)
        if (i) expect(Math.hypot(b.x-last[w].x,b.z-last[w].z)).toBeLessThan(1)
        Object.assign(last[w],b)
      }
      if (i === 180) {
        const late = new FoxCompany()
        late.update(round,file,flat,t,0)
        const body = newBody(), pose = newFoxPose()
        expect(late.sample(1,flat,t,body,pose)).toBe(true)
        expect([body,pose]).toEqual([b,p])
      }
    }
    expect([bowed,walked,curled]).toEqual([true,true,true])
    expect(records.at(-1)?.cue).toBe(COMPANY.goodbye)
    expect(pair.sample(0,flat,t0+100,b,p)).toBe(false)
  } finally { setCreatureRoom(undefined); resetCreatureEvents() }
})

it.each([reyWalkSpeed.value, reyRunSpeed.value])('stays with Rey at %s m/s and settles when Rey stops', speed => {
  const { plan } = iceOf(526290)
  const round = plan.foxes[0], file = plan.files[round.file]
  const start = file.walkUp + file.dither + file.cascade + file.walkBack - file.offset + file.period
  const body = newBody(), pose = newFoxPose()
  foxAt(round,file,0,flat,start,body,pose)
  const rey = { id: 1, onFoot: true, x: body.x+3, y: 1, z: body.z, waving: true, resting: false, vx: 0, heading: -Math.PI/2 }
  const pair = new FoxCompany()
  const cues: number[] = []
  try {
    setCreatureRoom({ active: () => true, speaksFor: () => true, companions: () => true, send: e => {
      expect(Math.hypot(e.x/4-rey.x,e.z/4-rey.z)).toBeLessThanOrEqual(creatureTripReach(e,rey.vx))
      cues.push(e.cue!)
      receiveCreatureEvent(e)
    } })
    for (let i=0; i<=140; i++) {
      const t = start+i/10
      rey.waving = i < 10
      rey.vx = i >= 40 && i < 90 ? speed : 0
      rey.resting = i >= 90
      rey.x += rey.vx/10
      pair.update(round,file,flat,t,.1,rey)
      if (i !== 89 && i !== 140) continue
      for (const which of [0,1] as const) {
        expect(pair.sample(which,flat,t,body,pose)).toBe(true)
        expect(Math.hypot(body.x-rey.x,body.z-rey.z)).toBeLessThan(5)
        if (rey.resting) expect(pose.curl).toBeGreaterThan(.9)
      }
    }
    expect(cues).toContain(COMPANY.follow)
    expect(cues).not.toContain(COMPANY.goodbye)
  } finally { setCreatureRoom(undefined); resetCreatureEvents() }
})

it('walks into and out of a greeting even when a parked truck diverts the home route', () => {
  const { plan } = iceOf(526290)
  const round = plan.foxes[0], file = plan.files[round.file]
  const start = file.walkUp + file.dither + file.cascade + file.walkBack - file.offset + file.period
  const body = newBody(), pose = newFoxPose()
  foxAt(round,file,0,flat,start,body,pose)
  const parked = { id: 1, x: body.x, y: .5, z: body.z, beam: 1, long: 2 }
  for (const which of [0, 1] as const) {
    const way = new FoxPassage()
    way.update(round,file,flat,[{ ...parked, vehicle: 'rey' }])
    const actual = newBody()
    way.sample(file,which,flat,start,actual,newFoxPose())
    foxAt(round,file,which,flat,start,body,pose)
    expect(actual).toEqual(body)
    way.update(round,file,flat,[parked])
    way.sample(file,which,flat,start+1,body,pose)
    for (let i=1; i<=90; i++) {
      const t = start+1+i/30, { x, z } = body
      if (i <= 60) {
        foxAt(round,file,which,flat,t,body,pose)
        way.follow(which,flat,t,body,pose)
      } else way.sample(file,which,flat,t,body,pose)
      expect(Math.hypot(body.x-x,body.z-z)).toBeLessThan(.35)
    }
  }
})

// Parking on a landing used to put both foxes in the chassis. A visitor
// arriving during the detour must see the same tracks and the same dive.
it('walks round the wheels, plants each step and commits to a clear leap before takeoff', () => {
  const { plan } = iceOf(526290)
  const round = plan.foxes[0], file = plan.files[round.file]
  const start = file.walkUp + file.dither + file.cascade + file.walkBack - file.offset
  const body = newBody(), pose = newFoxPose()
  let landing = start
  do {
    landing += .1
    foxAt(round,file,0,flat,landing,body,pose)
  } while (body.act !== 'dig' && landing < start + file.period)
  expect(body.act).toBe('dig')
  const car = { id: 3, x: body.x, z: body.z, y: .4, beam: 1, long: 2, radius: 2, heading: 0 }
  const by = new FoxPassage(), leaving = new FoxPassage()
  const other = newBody(), look = newFoxPose()
  let lifted = false, landed = false, closest = Infinity, longest = 0, slip = 0
  for (let t=start; t<landing+round.stay+round.trot; t+=1/30) {
    const x = body.x, z = body.z, act = body.act, stride = pose.stride
    by.update(round,file,flat,[car])
    by.sample(file,0,flat,t,body,pose)
    const d = Math.hypot(body.x-x,body.z-z)
    if (t > start) longest = Math.max(longest,d)
    if (t > start && act === 'trot' && body.act === 'trot') slip = Math.max(slip,Math.abs(d-(pose.stride-stride)*.55))
    closest = Math.min(closest, Math.hypot(Math.max(0, Math.abs(body.x-car.x)-car.beam),
      Math.max(0, Math.abs(body.z-car.z)-car.long)))
    const previous = { ...other }
    leaving.update(round,file,flat,lifted ? [] : [car])
    leaving.sample(file,0,flat,t,other,look)
    if (t > start) longest = Math.max(longest,Math.hypot(other.x-previous.x,other.y-previous.y,other.z-previous.z))
    if (body.act === 'leap' || body.act === 'dig') {
      expect(other).toEqual(body)
      lifted = true
      landed ||= body.act === 'dig'
    }
    if (body.act !== act) {
      const late = new FoxPassage()
      late.update(round,file,flat,[{...car,x:car.x+flat.size}])
      const arrived = newBody(), onArrival = newFoxPose()
      late.sample(file,0,flat,t,arrived,onArrival)
      expect(arrived).toEqual(body)
      expect(onArrival).toEqual(pose)
    }
  }
  expect(landed).toBe(true)
  expect(closest).toBeGreaterThan(.45)
  expect(longest).toBeLessThan(.5)
  expect(slip).toBeLessThan(.005)
})

it('waits on the same clear prints for a late observer when two cars block the chase', () => {
  const { plan } = iceOf(526290)
  const round = plan.foxes[0], file = plan.files[round.file]
  const t = file.walkUp + file.dither + file.cascade + file.walkBack - file.offset + 2*round.trot + round.stay
  const both = [newBody(), newBody()]
  foxAt(round,file,0,flat,t+.5,both[0],newFoxPose())
  foxAt(round,file,1,flat,t+.5,both[1],newFoxPose())
  const cars = [-3,3].map((dx,id) => ({id, beam:1, long:2, x:(both[0].x+both[1].x)/2+dx, y:.4, z:(both[0].z+both[1].z)/2}))
  const first = new FoxPassage(), later = new FoxPassage()
  first.update(round,file,flat,cars)
  later.update(round,file,flat,cars.slice().reverse())
  for (const i of [0,1] as const) {
    const a = newBody(), b = newBody()
    first.sample(file,i,flat,t,a,newFoxPose())
    expect(a.act).toBe('wait')
    for (const car of cars) expect(Math.hypot(a.x-car.x,a.z-car.z)).toBeGreaterThan(Math.hypot(car.beam,car.long))
    later.sample(file,i,flat,t+3,b,newFoxPose())
    expect(b).toEqual(a)
    both[i] = a
  }
  expect(Math.hypot(both[0].x-both[1].x,both[0].z-both[1].z)).toBeGreaterThan(.45)
})

function crossing(members: LeadCrossing['members']): LeadCrossing {
  return {
    members, mx: 0, mz: 0, nx: 1, nz: 0, ux: 0, uz: 1, r: 12, sea: 0,
    walk: 48, dither: 10, cascade: 32, walkOff: 48, mill: 22, half: 160, offset: 0,
  }
}

it('a penguin keeps looking over the edge as it leans into a slide or a dive', () => {
  const bird = animal(buildPenguin, newPenguinPose()), { body, pose, show } = bird
  const file = iceOf(373048).plan.files[0], lead = crossing(file.members)
  for (const m of [0, 1]) {
    const delay = file.members[m].follow
    const slide = file.walkUp + file.dither - file.offset
    continuous('slide', slide - .5, slide + delay + 1, t => {
      penguinAt(file, m, flat, t, body, pose)
      return show(t)
    }, angle)
    const dive = lead.walk + lead.dither
    continuous('dive', dive - .5, dive + delay + 1, t => {
      crossingPenguinAt(lead, m, flat, t, body, pose)
      return show(t)
    }, angle)
    // At home it preens in some rounds and not in others, from its last step to its next first one.
    for (let round = 0; round < 6; round++) {
      const next = (2 * round + 1) * lead.half
      continuous('home', next - lead.mill - 20, next + 1, t => {
        crossingPenguinAt(lead, m, flat, t, body, pose)
        return show(t)
      }, angle)
    }
  }
  bird.dispose()
})

it('a penguin folds its flippers and finishes its step without a jump at the ice edge', () => {
  const bird = animal(buildPenguin, newPenguinPose()), { root, body, pose, show } = bird
  const file = iceOf(373048).plan.files[0], lead = crossing(file.members), member = file.members[1]
  const blade = root.getObjectByName('flipperR')!.getObjectByName('blade')!
  const foot = root.getObjectByName('footR')!
  // Follow the blade tip and the toe relative to the bird, so travel cannot hide a cut.
  function sample(t: number, water: boolean) {
    if (water) crossingPenguinAt(lead, 1, flat, t, body, pose)
    else penguinAt(file, 1, flat, t, body, pose)
    show(t)
    return {
      tip: root.worldToLocal(blade.localToWorld(new THREE.Vector3(-.065, -.02, .10))),
      toe: root.worldToLocal(foot.localToWorld(new THREE.Vector3(.13, -.068, 0))),
    }
  }
  const huddle = (file.up.length - member.back + member.gap) / PENGUIN_WALK - file.offset
  const slide = file.walkUp + file.dither - file.offset
  const wait = slide + file.cascade
  const dive = lead.walk + lead.dither
  for (const [name, start, end, water] of [
    ['huddle', huddle - .3, huddle + 2.3, false],
    ['slide', slide + member.follow - .3, slide + member.follow + .8, false],
    ['shake', wait - .3, wait + member.gap / PENGUIN_WALK + .3, false],
    ['queue', 0, dive, true],
    ['crossing', dive, dive + lead.cascade + .5, true],
  ] as const) {
    continuous(name, start, end, t => sample(t, water),
      (a, b) => Math.max(a.tip.distanceTo(b.tip), a.toe.distanceTo(b.toe)))
  }
  bird.dispose()
})

it('the bank does not tip the penguin’s face, leave a foot hanging or push the bird over backwards', () => {
  const bird = animal(buildPenguin, newPenguinPose())
  const trunk = bird.root.getObjectByName('body')!, up = new THREE.Vector3(0, 1, 0)
  const file = iceOf(373048).plan.files[0], first = file.members[0]
  const skin = bird.top.children.find((o): o is THREE.SkinnedMesh => o instanceof THREE.SkinnedMesh && o.visible && o.name.endsWith(' coat'))!
  const { skinIndex } = skin.geometry.attributes, p = new THREE.Vector3()
  const plant = (t: number, world: IceWorld) => {
    penguinAt(file, 0, world, t, bird.body, bird.pose)
    return bird.show(t)
  }
  // At the change of feet both soles are down. Also check the deliberate tilt while peering.
  const step = (first.gap + 10 * .16 * first.scale) / PENGUIN_WALK - file.offset
  const glide = file.walkUp + file.dither + first.follow + 1.25 - file.offset
  for (const t of [step, file.walkUp + 3 - file.offset, glide]) {
    const level = plant(t, flat)
    for (const [sx, sz] of [[.17,0],[-.17,0],[0,.17],[0,-.17],[.55,0],[0,-.55]]) {
      const ground = (x: number, z: number) => sx * x + sz * z
      const tilt = plant(t, { ...flat, ground }).angleTo(level)
      // On a steep descent the raised bill can reach the neck's stop.
      if (t !== glide || Math.hypot(sx, sz) <= .17) expect.soft(tilt).toBeLessThan(Math.PI / 180)
      const spine = up.clone().transformDirection(trunk.matrixWorld)
      if (t === glide) {
        // With the bib down, the spine runs along the slope.
        const normal = new THREE.Vector3(-sx, 1, -sz).normalize()
        expect.soft(Math.abs(spine.dot(normal))).toBeLessThan(Math.sin(Math.PI / 180))
      }
      if (t !== step) continue
      expect.soft(spine.angleTo(up)).toBeLessThan(11 * Math.PI / 180)
      expect.soft(spine.x * sx + spine.z * sz).toBeGreaterThan(0)
      const at = skinPlacer(skin, new THREE.Matrix4())
      for (const foot of ['footL', 'footR']) {
        let low = Infinity
        for (let i = 0; i < skinIndex.count; i++) {
          if (skin.skeleton.bones[skinIndex.getX(i)].name !== foot) continue
          at(i, p)
          low = Math.min(low, p.y - ground(p.x, p.z))
        }
        expect.soft(Math.abs(low), foot).toBeLessThan(.01)
      }
    }
  }
  bird.dispose()
})

it('a seal settles its chin between hitches and opens its eyes without a cut', () => {
  const seal = animal(buildSeal, newSealPose()), eyes = seal.root.getObjectByName('eyes')!
  const member = iceOf(373048).plan.seals[0]
  const face = (t: number) => {
    sealAt(member, 0, flat, t, seal.body, seal.pose)
    return seal.show(t)
  }
  const start = -member.offset
  continuous('gather and rest', start, start + 7, face, angle)
  continuous('restart and settle', start + 7, start + 14.5, face, angle)
  continuous('doze', start + 13, start + 14 + .15 * (member.period - 14), t => {
    face(t)
    return eyes.scale.y
  }, (a,b) => Math.abs(a-b))
  seal.dispose()
})

describe('the Glacial cast belongs on Glacial', () => {
  it('faces open water from both resting places and leaves a blocked shore alone', () => {
    const leads = leadPlanOf([-40, 0, 40, 0, 12], 3, flat.size, 0)
    const ice = { ...flat, leads, ground: (x: number, z: number) => Math.abs(x) <= 40 && Math.abs(z) < 12 ? -10 : 0 }
    const seal = planIce(ice).seals.find(s => s.haulOut)!
    expect(seal).toBeDefined()
    for (const [point, heading] of [[seal.a, seal.ha], [seal.b, seal.hb]]) {
      expect(ice.ground(...point)).toBe(0)
      expect(ice.ground(point[0] + 11*heading[0], point[1] + 11*heading[1])).toBeLessThan(0)
    }
    const blocked = planIce({ ...ice, clear: (_x, z) => Math.abs(z) > 15 })
    expect(blocked.seals.some(s => s.haulOut)).toBe(false)
    const crossings = planLeadCrossings(ice, leads)
    expect(crossings).toHaveLength(1)
    // The penguins have the only crossing, including its image over the seam.
    for (const crossing of crossings) crossing.mx += ice.size
    expect(planIce(ice, crossings).seals.some(s => s.haulOut)).toBe(false)
  })

  it('keeps the gathering place dry when a crack misses the centreline and there is no scenery callback', () => {
    const { world, plan } = iceOf(373048)
    const [x, z] = plan.files[0].home
    const leads = leadPlanOf([x + 3, z, x + 3, z, .5], 0, world.size, world.ice)
    const next = planIce({ ...world, leads })
    expect(next.files.length).toBeGreaterThan(0)
    const near = { x: 0, z: 0, hx: 0, hz: 0, edge: 0, open: 0 }
    for (const f of next.files) {
      expect(nearestLead(leads, f.home[0], f.home[1], f.members[f.members.length - 1].gap, near)).toBeNull()
    }
  })

  it('keeps the whole penguin file off a resident’s home between stops', () => {
    const { world, plan } = iceOf(373048)
    const file = plan.files[0]
    for (const route of [file.up, file.slide, file.back]) {
      const mid = 3 * Math.floor(route.pts.length / 6)
      const x = route.pts[mid], z = route.pts[mid + 2]
      const clear = (px: number, pz: number, r: number) => Math.hypot(px - x, pz - z) >= 2 + r
      const replanned = planIce({ ...world, clear })
      expect(replanned.files.length).toBeGreaterThan(0)
      for (const f of replanned.files) for (const { pts } of [f.up, f.slide, f.back]) {
        for (let i = 0; i < pts.length; i += 3) expect(clear(pts[i], pts[i + 2], .3)).toBe(true)
      }
    }
  })

  it.each(['volcanic', 'archipelago', 'alpine', 'moon'] as const)('%s does not mount it', planet => {
    applyPlanet(planet, 373048)
    const data = sharedTerrain(373048, currentTerrainSettings())
    expect(isGlacial(data)).toBe(false)
    expect(ICE_FAMILY.matches(data)).toBe(false)
  })

  it('a sliding penguin keeps its bib against the bank instead of rolling onto its back', async () => {
    const { FaunaBatch } = await import('../../src/world/creatures/worldFauna/batch')
    const { materials } = await import('../../src/world/creatures/worldFauna/sculpt')
    const batch = new FaunaBatch(), top = new THREE.Group(), palette = materials(false)
    const { root, model } = buildPenguin({ random: () => 0.5, mobile: false, palette, batch })
    top.add(root)
    batch.build(top, palette.fur, palette.polished, false)
    batch.sync()
    const skin = top.children.find((node): node is THREE.SkinnedMesh =>
      node.visible && node instanceof THREE.SkinnedMesh && node.material === palette.fur)!
    // Follow two opposing points on the coat at the waist, picked with the bird upright.
    const a = new THREE.Vector3(), b = new THREE.Vector3(), { position } = skin.geometry.attributes
    const at = (i: number, v: THREE.Vector3) => skin.applyBoneTransform(i, v.fromBufferAttribute(position, i))
    root.updateMatrixWorld(true)
    const waist = (side: number) => {
      let best = -Infinity, index = -1
      for (let i = 0; i < position.count; i++) {
        at(i, a)
        const score = side*a.x - Math.hypot(a.y, a.z)
        if (score > best) { best = score; index = i }
      }
      return index
    }
    const bib = waist(1), back = waist(-1), normal = new THREE.Vector3()
    const body = newBody(), pose = newPenguinPose()
    let least = Infinity, where = ''
    for (const seed of SEEDS) {
      const { plan, world } = iceOf(seed)
      for (const file of plan.files) for (let m = 0; m < file.members.length; m++) {
        const start = file.walkUp + file.dither - file.offset
        let sampled = false
        for (let dt = file.members[m].follow; dt < file.cascade; dt += .1) {
          penguinAt(file, m, world, start + dt, body, pose)
          if (body.act !== 'slide') continue
          sampled = true
          root.rotation.set(body.roll, body.yaw, body.pitch, 'YZX')
          model.pose(pose, start + dt)
          root.updateMatrixWorld(true)
          const { x, z } = body
          const g = world.ground
          normal.set(g(x-.4,z) - g(x+.4,z), .8, g(x,z-.4) - g(x,z+.4)).normalize()
          const above = at(back, b).sub(at(bib, a)).dot(normal)
          if (above < least) {
            least = above
            where = `seed ${seed}, bird ${m}, ${dt.toFixed(2)} s at ${x.toFixed(1)}, ${z.toFixed(1)}`
          }
        }
        expect(sampled).toBe(true)
      }
    }
    batch.dispose()
    palette.dispose()
    expect(Number.isFinite(least)).toBe(true)
    expect(least, where).toBeGreaterThan(0)
  })

  it.each(SEEDS)('seed %i has penguins, and every animal it plans is finite and on the ground through a whole cycle', seed => {
    const { plan, world } = iceOf(seed)
    expect(plan.files.length).toBeGreaterThan(0)
    const longest = Math.max(...plan.files.map(f => f.period), ...plan.seals.map(s => s.period * 2), ...plan.foxes.map(r => plan.files[r.file].period))
    for (let t = 0; t < longest; t += 1.3) {
      for (const [b, p] of everyone(plan, world, 1_800_000_000 + t)) {
        expect(finite(b, p)).toBe(true)
        const ground = world.ground(b.x, b.z)
        // On the ground: never inside it, and only a fox's leap lifts anyone off it.
        expect(b.y).toBeGreaterThanOrEqual(ground - 1e-6)
        expect(b.y - ground).toBeLessThan(b.act === 'leap' ? 1.5 : 0.1)
      }
    }
  })
})

describe('nobody jumps', () => {
  // A hand-over between phases that starts somewhere else is a visible teleport. Nothing here moves
  // faster than a fox at play, so ten metres a second is a teleport.
  it.each(SEEDS)('seed %i: every animal moves continuously through a whole cycle', seed => {
    const { plan, world } = iceOf(seed)
    const longest = Math.max(...plan.files.map(f => f.period), ...plan.seals.map(s => s.period * 2))
    const step = 0.05
    let prev = everyone(plan, world, 1_800_000_000)
    for (let t = step; t < longest; t += step) {
      const now = everyone(plan, world, 1_800_000_000 + t)
      for (let i = 0; i < now.length; i++) {
        const [a] = prev[i], [b] = now[i]
        expect(Math.hypot(b.x - a.x, b.z - a.z), `animal ${i} at ${t.toFixed(2)} s (${a.act} to ${b.act})`).toBeLessThan(10 * step)
      }
      // A fox goes where it looks: after each leap it used to walk back to its stop tail first, and into a chase it was
      // pulled backwards and sideways. Its feet cover the ground it covers, and at a trot it never creeps.
      for (let i = now.length - 2 * plan.foxes.length; i < now.length; i++) {
        const [a, was] = prev[i] as [IceBody, FoxPose], [b, pose] = now[i] as [IceBody, FoxPose], where = `fox ${i} at ${t.toFixed(2)} s (${b.act})`
        const dx = b.x - a.x, dz = b.z - a.z, ahead = dx * Math.cos(b.yaw) - dz * Math.sin(b.yaw), aside = Math.abs(dx * Math.sin(b.yaw) + dz * Math.cos(b.yaw))
        expect(ahead, `${where} goes backwards`).toBeGreaterThan(-.5 * step)
        // Behind the penguins it keeps beside the line they walk, at their slow pace, also round a corner and until it sets off on its own.
        if (a.act !== 'trail' && b.act !== 'trail') expect(aside, `${where} goes sideways`).toBeLessThan(ahead / 3 + .1 * step)
        const stride = b.act === 'trot' ? .55 : b.act === 'play' ? .587 : 0 // metres, models/fox.ts
        if (a.act !== b.act || !stride) continue
        expect((pose.stride - was.stride) * stride, `${where} slides`).toBeCloseTo(ahead, 2)
        if (b.act === 'trot') expect(ahead, `${where} creeps`).toBeGreaterThan(.6 * step)
      }
      prev = now
    }
  })
})

describe('everyone agrees', () => {
  it.each(SEEDS)('seed %i: two plans built apart give the same animals at the same clock', seed => {
    const a = iceOf(seed)
    const { world } = glacial(seed)
    const b = planIce(world)
    for (const t of [1_800_000_000, 1_800_000_123.4, 1_800_003_600]) {
      expect(everyone(b, world, t)).toEqual(everyone(a.plan, a.world, t))
    }
  })
})

describe('the mounted family', () => {
  it.each([false, true])('headlights keep a penguin’s black hood and pupils dark from the first frame (mobile %s)', mobile => {
    const batch = new FaunaBatch(), top = new THREE.Group(), palette = iceSkin(mobile)
    try {
      const { root } = buildPenguin({ random: () => .5, mobile, palette, batch })
      top.add(root)
      batch.build(top, palette.fur, palette.polished, false)
      // The headlight shader reads this mark at warmup. Cloning a material can lose it.
      const warm = new Set(Array.from(batch.warmMeshes(new THREE.PerspectiveCamera()), mesh => mesh.material))
      for (const material of [palette.fur, palette.polished]) {
        expect(warm.has(material), material.name).toBe(true)
        expect(material).toHaveProperty('lampsAsPainted', true)
      }
    } finally { batch.dispose(); palette.dispose() }
  })

  it('a penguin on its belly lies on the ice, as one on its feet stands on it', () => {
    // The bug: a sliding penguin hovered 16 cm up, since it tips over about its middle.
    const batch = new FaunaBatch(), top = new THREE.Group(), palette = materials(false)
    const { root, model } = buildPenguin({ random: () => 0.5, mobile: false, palette, batch })
    top.add(root)
    batch.build(top, palette.fur, palette.polished, false)
    batch.sync()
    const skin = top.children.find((node): node is THREE.SkinnedMesh =>
      node.visible && node instanceof THREE.SkinnedMesh && node.material === palette.fur)!
    const v = new THREE.Vector3(), worldFrame = new THREE.Matrix4()
    for (const prone of [0, 0.5, 1]) {
      model.pose({ ...newPenguinPose(), prone, headPitch: -0.35 * prone }, 0)
      root.updateMatrixWorld(true)
      let lowest = Infinity
      const at = skinPlacer(skin, worldFrame)
      for (let i = 0; i < skin.geometry.attributes.position.count; i++) lowest = Math.min(lowest, at(i, v).y + model.stand)
      expect(Math.abs(lowest), `prone ${prone}`).toBeLessThan(0.03)
    }
    batch.dispose()
    palette.dispose()
  })

  it('has a body for every animal a replanned world can hold, and takes its warm-up with it on dispose', () => {
    // The bugs (#1019): a lead that opens or a sea that settles replans the ice, and a plan with more
    // penguins, seals or foxes than the first one showed only the first plan's count; and every world
    // build left a warm-up system behind in the game, one more for each visit to Glacial.
    const { data, sampler } = glacial(373048)
    const systems: unknown[] = []
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const game = {
      scene, camera, isPaused: false,
      add: (s: unknown) => { systems.push(s); return s },
      remove: (s: unknown) => { const i = systems.indexOf(s); if (i >= 0) systems.splice(i, 1) },
    } as unknown as Game
    for (let visit = 0; visit < 3; visit++) {
      const fauna = createIceFauna({ data, game, sampler })
      const names = fauna.animals().map(a => a.name)
      const count = (prefix: string) => names.filter(n => n.startsWith(prefix)).length
      expect(count('Penguin ')).toBe(PENGUIN_FILES * PENGUIN_FILE_MOST)
      expect(count('Weddell seal ')).toBe(SEALS)
      expect(count('Arctic fox ')).toBe(FOXES * 2)
      fauna.dispose()
    }
    expect(systems).toEqual([])
  })

  it('rides the ice up while the sea glides to a new level, and leaves the land animals on the land', () => {
    // The bug (#1019): the plan is for where the sea is going, so for the glide's second and a half
    // every animal on the ice stood metres over it or under it, and then the ice caught up.
    const { data, sampler } = glacial(373048)
    let sea = 0, day = 0, seconds = 0
    setSeaClock(() => sea)
    setDayClock(() => day)
    const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), isPaused: false } as unknown as Game
    const before = seaLevel()
    params.set(worldLavaAltitude.def.id, before + 2)
    const fauna = createIceFauna({ data, game, sampler })
    // The same twelve moments of the animals' day, once with the sea part way and once with it at rest.
    const round = () => Array.from({ length: 12 }, (_, i) => { day = 1_800_000_000 + i * 41; fauna.update(++seconds); return fauna.animals() })
    try {
      sea = 0.6
      const during = seaLevel()
      expect(during).toBeGreaterThan(before + 0.4)
      expect(during).toBeLessThan(before + 1.8)
      const gliding = round()
      sea = 10
      const settled = round()
      let onIce = 0, onLand = 0
      settled.forEach((all, i) => all.forEach((a, k) => {
        if (a.x === 0 && a.z === 0) return // no such animal in this plan
        const was = gliding[i][k], land = sampler.heightAt(a.x, a.z), rose = a.y - was.y
        expect(was.x).toBe(a.x)
        if (land < before) { onIce++; expect(rose, a.name).toBeCloseTo(before + 2 - during, 5) }
        else if (land > before + 2) { onLand++; expect(rose, a.name).toBeCloseTo(0, 5) }
      }))
      expect(onIce).toBeGreaterThan(0)
      expect(onLand).toBeGreaterThan(0)
    } finally { fauna.dispose(); setSeaClock() }
  })

  it('holds still while paused, keeps within its triangle budgets and leaves nothing registered on dispose', () => {
    const { data, sampler } = glacial(373048)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const precompile: { precompileMeshes(): Iterable<THREE.Mesh> }[] = []
    const state = { scene, camera, isPaused: false, add(system: typeof precompile[number]) { precompile.push(system) } }
    const game = state as unknown as Game
    let now = 1_800_000_000
    setDayClock(() => now)
    const before = wildlifeSourceCount()
    const fauna = createIceFauna({ data, game, sampler })
    try {
      // A lead may open after entry. Its transparent trail must draw under water
      // from below and be ready before the player first sees the seal.
      const track = scene.getObjectByName('Seal trail')!
      expect(waterSortOf(track)).toBe('before')
      expect(precompile.flatMap(system => [...system.precompileMeshes()])).toContain(track)
      const plan = fauna.plan()
      // Stand the camera by the first file's home so its birds are drawn.
      const [hx, hz] = plan.files[0].home
      camera.position.set(hx, sampler.heightAt(hx, hz) + 3, hz)
      camera.updateMatrixWorld(true)
      let seconds = 0
      for (let i = 0; i < 30; i++) { seconds += 0.1; now += 0.1; fauna.update(seconds) }
      expect(wildlifeSourceCount()).toBe(before + 1)
      // The bug (#1194): Daydream drives a visitor off from under the eyes of an animal that looks at them.
      const shown = fauna.animals().filter(animal => animal.shown)
      expect(shown.length).toBeGreaterThan(0)
      for (const animal of shown) expect(wildlifeCompanyAt(animal.x + 10, animal.z, data.size), animal.name).toBe(true)
      // Whoever is asked where one is gets the place it is drawn at, not another animal's.
      for (const [animal, name] of [['penguin', 'Penguin 0.0'], ['seal', 'Weddell seal 0'], ['arctic-fox', 'Arctic fox 0.0']]) {
        const drawn = fauna.animals().find(a => a.name === name)!, at = fauna.whereabouts(animal, now)!
        expect(wrapDistance(at.x, at.z, drawn.x, drawn.z, data.size), animal).toBeLessThan(.2)
        expect(Math.hypot(at.hx, at.hz), animal).toBeCloseTo(1, 5)
      }
      for (const nobody of ['narwhal', 'yeti']) expect(fauna.whereabouts(nobody, now), `no ${nobody} here`).toBeUndefined()
      const snapshot = (): number[] => { const all: number[] = []; scene.updateMatrixWorld(true); scene.traverse(o => all.push(...o.matrixWorld.elements)); return all }
      state.isPaused = true
      const held = snapshot()
      for (let i = 0; i < 20; i++) { seconds += 0.1; now += 0.1; fauna.update(seconds) }
      expect(snapshot()).toEqual(held)
      // Search must find the same animals when every mesh is culled.
      // Count the plan, excluding unused slots reserved for a bigger file.
      camera.position.y = 10000
      fauna.update(seconds)
      expect(fauna.animals().some(a => a.shown)).toBe(false)
      const found: Record<string, number> = {}
      forEachWildlife((x, y, z, _radius, _buffer, id) => {
        expect(Number.isFinite(x + y + z)).toBe(true)
        if (id) found[id] = (found[id] ?? 0) + 1
      })
      expect(found.penguins).toBe(plan.files.reduce((n, f) => n + f.members.length, 0))
      expect(found['weddell-seals']).toBe(plan.seals.length)
      expect(found['arctic-foxes']).toBe(2 * plan.foxes.length)
      expect(found.narwhals).toBeUndefined()
      const reach = faunaRange.value
      try {
        params.set(faunaRange.def.id, 0)
        fauna.update(seconds)
        const hidden: string[] = []
        forEachWildlife((_x, _y, _z, _radius, _buffer, id) => { if (id && found[id]) hidden.push(id) })
        expect(hidden).toEqual([])
      } finally { params.set(faunaRange.def.id, reach) }
      // Budgets for the whole family at each level, from each model's own limit (creatures-model-ice):
      // 43 penguins (27 on the slopes at most, 2 lead files of 8), 4 narwhals, 3 belugas, 4 seals, 2 foxes.
      const PENGUIN = [2500, 1000, 300], NARWHAL = [9000, 4000, 1200], BELUGA = [9000, 3000, 1200], SEAL = [8000, 3500, 1200], FOX = [6000, 2500, 400]
      const levels = fauna.triangles()
      for (let l = 0; l < 3; l++) expect(levels[l], `level ${l}`).toBeLessThanOrEqual(43 * PENGUIN[l] + 4 * NARWHAL[l] + 3 * BELUGA[l] + 4 * SEAL[l] + 2 * FOX[l])
    } finally { fauna.dispose() }
    expect(wildlifeSourceCount()).toBe(before)
    expect(scene.children.filter(o => o.name === 'Glacial fauna').length).toBe(0)
  })
})
