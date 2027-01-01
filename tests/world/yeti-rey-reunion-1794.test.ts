import { expect, it, onTestFinished } from 'vitest'
import * as T from 'three/webgpu'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { ReySocial } from '../../src/vehicles/rey/social'
import { CUSHION_TOP, deliveries, type HearthDelivery } from '../../src/world/npcContact'
import { registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { DRUM, drumSite } from '../../src/world/yetiCamp/drumSite'
import { greetingHands } from '../../src/world/creatures/glacialFauna/highFive'
import { CampHello } from '../../src/world/creatures/glacialFauna/reunion'
import { CushionWalk } from '../../src/world/creatures/glacialFauna/cushionWalk'
import { Residents } from '../../src/world/creatures/glacialFauna/residents'
import { solsticeCushion } from '../../src/world/creatures/glacialFauna/solsticeCushion'
import { coatRadius } from '../../src/world/creatures/glacialFauna/yetiCrowd'
import { misses } from '../../src/world/creatures/glacialFauna/yetiForage'
import { harpStayAt } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { yetiLookAtRest } from '../../src/world/creatures/glacialFauna/yeti'
import { yetiMotion } from '../../src/world/creatures/glacialFauna/yetiPose'
import { yetiSkeleton } from '../../src/world/creatures/glacialFauna/yetiSkeleton'
import { YETI_FAMILY } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { harpWorld } from './harpWorld'

const pose = { dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0 }
function friend() {
  const root = new T.Group()
  const build = { tall: 1, girth: 1, head: 1, eye: 1, arm: 1, shag: .057, stoop: .25, grey: 0 }
  const b = yetiSkeleton(root, [], 1.05, build, 1)
  const rig = { root, trunk: b.trunk, legs: b.limbs, fold: [0, .48] as const }
  return { b, root, motion: yetiMotion(rig, b, build) }
}

it('turns the chest and face, opens the smile and raises a waving palm at every seat and in the sling', () => {
  const hello = new CampHello()
  hello.update(2, true, 10, 2)
  const angles = new Set<number>()
  for (let i = 0; i <= YETI_FAMILY.length; i++) {
    const { b, motion } = friend()
    const look = yetiLookAtRest()
    look.turn = hello.face(i, look, .96)
    motion.animate(2, look)
    hello.wave(i, b, look.welcome!)
    expect(b.jaw.rotation.z).toBeLessThan(0)
    for (const joint of [b.chest, b.skull]) {
      const gaze = new T.Vector3(1, 0, 0).applyQuaternion(joint.getWorldQuaternion(new T.Quaternion()))
      expect(gaze.z).toBeLessThan(-.1)
    }
    const arm = b.arms[i % 2 ? 0 : 1]
    angles.add(arm.lower.rotation.x)
    expect(arm.foot.getWorldPosition(new T.Vector3()).y).toBeGreaterThan(arm.upper.getWorldPosition(new T.Vector3()).y)
  }
  expect(angles.size).toBeGreaterThan(2)
})

it.each([false, true])('walks up, embraces, lifts and lands smoothly with skipHighFive = %s', skipHighFive => {
  const scene = new T.Scene(), group = new T.Group(), rig = new ReyRig(), social = new ReySocial()
  const { b, motion, root } = friend()
  scene.add(group, rig.object)
  group.add(root)
  rig.object.position.set(0, .92, 2)
  root.position.z = -1.24
  root.rotation.y = -Math.PI / 2
  scene.userData.playerVehicleCache = { active: { rig } }
  const hands = greetingHands(scene, group, [b])
  const off = registerWildlifeSource(visit => visit(0, 0, -1.24, 1, 2, 'glacial-yeti', 'a Yeti family', true, 14))
  onTestFinished(() => { off(); hands.dispose(); rig.dispose() })
  const p = rig.object.position, look = yetiLookAtRest()
  let peak = 0, held = 0, last = 0, clap = false, landed = false
  social.startGreeting(skipHighFive ? { skipHighFive } : undefined)
  for (let i = 0; i < 480; i++) {
    const sc = social.step(pose.dt, true, false, 0, p.y, p.z, 0, -1, rig.object.quaternion, scene, 0)
    p.z += sc.velZ * pose.dt
    rig.update({ ...pose, speed: Math.abs(sc.velZ), forwardSpeed: -sc.velZ,
      greet: sc.greetWeight, socialClock: sc.socialClock })
    motion.animate(i * pose.dt, look)
    hands.update()
    const state = social.snapshot
    clap ||= hands.sparks.visible
    if (skipHighFive) expect(state.clapped || clap).toBe(false)
    if (state.lift) expect(clap).toBe(!skipHighFive)
    if (state.lift >= .41) held += pose.dt
    peak = Math.max(peak, state.lift)
    const y = rig.pelvis.position.y
    if (i) expect(Math.abs(y - last), 'frame ' + i + ' at ' + state.contactSeconds).toBeLessThan(.06)
    last = y
    if (peak && !state.hug && !state.lift) { landed = true; break }
    for (const part of [rig.leftLeg.ankle, rig.rightArm.wrist, b.arms[0].foot, b.arms[1].foot]) {
      part.updateWorldMatrix(true, false)
      if (!part.matrixWorld.elements.every(Number.isFinite)) throw Error('Invalid limb transform')
    }
  }
  expect(peak).toBeGreaterThanOrEqual(.35)
  expect(peak).toBeLessThanOrEqual(.48)
  expect(held).toBeGreaterThan(1.1)
  expect(held).toBeLessThan(1.4)
  expect(landed).toBe(true)
})

it('makes closed, smoothly shaded wool without textures', () => {
  const wool = solsticeCushion()
  onTestFinished(wool.dispose)
  const { geometry, material } = wool.mesh
  expect(material.map).toBeNull()
  expect(material.flatShading).toBe(false)
  const { position, normal } = geometry.attributes
  expect(position.array.every(Number.isFinite)).toBe(true)
  for (let i = 0; i < normal.count; i++) {
    const length = new T.Vector3().fromBufferAttribute(normal, i).length()
    if (!(Math.abs(length - 1) < .001)) throw Error('Bad wool normal')
  }
  const edges = new Map<number, number>(), index = geometry.index!.array
  for (let i = 0; i < index.length; i++) {
    const a = index[i], b = index[i % 3 === 2 ? i - 2 : i + 1]
    const key = Math.min(a, b) * position.count + Math.max(a, b)
    edges.set(key, (edges.get(key) ?? 0) + 1)
  }
  expect(new Set(edges.values())).toEqual(new Set([2]))
})

it.each([false, true])('delivers to the hearth with walkers already in the aisle = %s', crowded => {
  const { data, plans, sampler } = harpWorld(526290)
  const site = plans.gathering!, { hearth: h, approach: a } = site
  const family = new Residents(plans, sampler, data.size)
  const group = plans.yetiPlan.groups[0], start = group.cycle + plans.campRest!.arrive - group.phase + 8
  const scene = new T.Scene(), walk = new CushionWalk(scene, new T.Group(), site, family.yeti, plans.harp?.player.index)
  onTestFinished(() => walk.dispose())
  const seat = new T.Vector3(h.x + 2.95 * a.x, 0, h.z + 2.95 * a.z)
  seat.y = sampler.heightAt(seat.x, seat.z)
  const request: HearthDelivery = { seat, stage: 'requested' }
  const stages = new Set<string>()
  const guest = { id: 17, vehicle: 'rey' as const, x: h.x + 10 * a.x, y: h.y + .92, z: h.z + 10 * a.z,
    long: .36, beam: .36, radius: 1.25 }
  const people = crowded ? [guest] : []
  const invite = crowded ? 400 : 20
  let high = 0
  for (let i = 0; i < invite + 460; i++) {
    const t = start + i / 20
    if (i === invite) {
      if (crowded) expect(family.yeti.some(one => one.greeting)).toBe(true)
      deliveries.set(scene, request)
    }
    family.watch(people, t, .05)
    for (const one of family.yeti) family.advance(one, t, t, people, people)
    walk.update(t, 0, 0)
    stages.add(request.stage)
    const loft = walk.mesh.position.y - seat.y
    if (walk.mesh.visible) high = Math.max(high, loft)
    if (request.stage === 'carry' && loft > .85) {
      const carrier = family.yeti.find(one => one.greeting?.delivering)!.pose
      const clearance = Math.hypot(walk.mesh.position.x - carrier.x, walk.mesh.position.z - carrier.z)
      // The rim must clear the waist and its woven sash.
      expect(clearance - .71).toBeGreaterThan(.43)
    }
    if (request.stage === 'clear') break
  }
  expect(high).toBeGreaterThan(.65)
  expect(stages).toEqual(new Set(['requested', 'carry', 'lower', 'placed', 'clear']))
  expect(walk.mesh.position.distanceTo(seat)).toBeLessThan(.01)
})

it('offers the cushion from inside the circle and seats the gift bearer beside the guest', () => {
  const { data, plans, sampler } = harpWorld(2026)
  const site = plans.gathering!, { hearth: h, approach: a } = site
  const family = new Residents(plans, sampler, data.size)
  const scene = new T.Scene(), walk = new CushionWalk(scene, new T.Group(), site, family.yeti, plans.harp!.player.index)
  onTestFinished(() => walk.dispose())
  // Replay the off-centre seat in the vacant harp aisle.
  const social = new ReySocial()
  const group = plans.yetiPlan.groups[0]
  let start = group.cycle + plans.campRest!.arrive - group.phase
  while (start < 2 * group.cycle && !harpStayAt(group, plans.harp!, start)) start++
  const lap = new T.Vector3()
  let lowered = false, still = 0
  const advance = (i: number) => {
    const t = start + 5 + i / 24
    family.watch([], t, 1 / 24)
    for (const one of family.yeti) family.advance(one, t, t, [], [])
    walk.update(t, 0, 0)
  }
  for (let i = -24; i < 0; i++) advance(i)
  social.startHearth({ ...site, seatAngle: .52 })
  social.step(1 / 24, true, false, h.x + a.x*8, h.y + .92, h.z + a.z*8, -a.x, -a.z,
    new T.Quaternion(), scene, data.size, (x, z) => sampler.heightAt(x, z))
  const request = deliveries.get(scene)!, { seat } = request
  expect((seat.x-h.x)*a.z - (seat.z-h.z)*a.x).toBeCloseTo(1.466, 3)
  expect((seat.x-h.x)*a.x + (seat.z-h.z)*a.z).toBeCloseTo(2.56, 3)
  for (let i = 0; i < 480; i++) {
    advance(i)
    if (request.stage === 'lower') {
      const p = family.yeti.find(one => one.greeting?.delivering && !one.greeting.presenting)!.pose
      expect((seat.x - p.x)*a.x + (seat.z - p.z)*a.z).toBeGreaterThan(0)
      expect(p.hx*a.x + p.hz*a.z).toBeGreaterThan(0)
      lowered = true
    }
    if (request.stage !== 'clear') continue
    const p = family.yeti.find(one => one.greeting?.presenting)!.pose
    if (!still && p.rest < 1) continue
    if (!still) lap.copy(walk.gift.position)
    still++
    expect(walk.gift.visible && !p.moving && p.rest === 1).toBe(true)
    expect(Math.hypot(p.x - seat.x, p.z - seat.z)).toBeLessThan(3)
    expect(walk.gift.position.distanceTo(lap)).toBeLessThan(.001)
  }
  expect(lowered).toBe(true)
  expect(still).toBeGreaterThan(120)
  expect(walk.mesh.position.distanceTo(seat)).toBeLessThan(.0001)
})

// The two off-centre arrivals in the solstice film rotate the greeting pair
// into the aisle just as Rey asks for a seat. Replay with either harp player.
for (const seed of [2026, 526290, 1, 2, 5, 13, 17, 22, 28, 58, 91, 373048]) {
  const extra = seed !== 2026 && seed !== 526290
  it.runIf(!extra || LONG_SWEEPS)(sweepName(extra, `delivers while the family greets Rey from the side on ${seed}`), () => {
    const { data, sampler, plans } = harpWorld(seed)
    const site = plans.gathering!, { hearth: h, approach: a } = site
    const group = plans.yetiPlan.groups[0], dt = 1 / 24
    const ground = (x: number, z: number) => sampler.heightAt(x, z)
    const drum = drumSite(site, ground)
    let start = group.cycle + plans.campRest!.arrive - group.phase
    expect(plans.harp).toBeDefined()
    if (plans.harp) {
      const { player, x, z } = plans.harp
      const drummer = site.seats[DRUM.player]
      expect(Math.hypot(x - drum.x, z - drum.z)).toBeGreaterThanOrEqual(1.8)
      expect(Math.hypot(x - drum.x, z - drum.z)).toBeLessThanOrEqual(2.4)
      for (const { i, path } of plans.hall!.trip.lanes) {
        expect(misses(path, plans.harp, coatRadius(i) + 1.4), 'hall visitor ' + i).toBe(true)
      }
      expect(Math.hypot(player.x - drummer.x, player.z - drummer.z)).toBeGreaterThan(coatRadius(DRUM.player) + coatRadius(player.index))
      const dusk = start
      while (start < dusk + group.cycle && !harpStayAt(group, plans.harp, start)) start++
      expect(harpStayAt(group, plans.harp, start)).toBeDefined()
    }
    for (const [u, v, wait] of [[3.6, 7.6, 36], [3.4, 7.2, 16]]) {
      const family = new Residents(plans, sampler, data.size)
      const scene = new T.Scene(), social = new ReySocial(), rotation = new T.Quaternion()
      const walk = new CushionWalk(scene, new T.Group(), site, family.yeti, plans.harp?.player.index)
      const off = registerWildlifeSource(visit => {
        for (const { index, pose: p } of family.yeti)
          visit(p.x, p.y, p.z, coatRadius(index), 6.5, 'glacial-yeti', 'a Yeti family', true, 14)
      })
      const x = h.x + a.z*u + a.x*v, z = h.z - a.x*u + a.z*v
      const people = [{ id: 17, vehicle: 'rey' as const, x, y: ground(x, z) + .92, z, long: .36, beam: .36, radius: 1.25 }]
      const stages = new Set<string>()
      let travelled = 0
      let closest = Infinity
      try {
        for (let i = -18; i < wait + 24 / dt; i++) {
          const t = start + 4 + (i + 18) * dt, guests = i < 0 ? [] : people
          if (i === wait) social.startHearth(site)
          if (i >= wait) social.step(dt, true, false, x, people[0].y, z, -a.x, -a.z, rotation, scene, data.size, ground)
          family.watch(guests, t, dt)
          for (const one of family.yeti) family.advance(one, t, t, guests, guests)
          walk.update(t, 0, 0)
          const request = deliveries.get(scene)
          if (!request) continue
          const friend = family.yeti.find(one => one.greeting?.presenting)
          if (friend && walk.gift.visible) {
            const home = site.seats[friend.index]
            travelled = Math.max(travelled, Math.hypot(friend.pose.x - home.x, friend.pose.z - home.z))
            if (request.stage === 'carry' && walk.mesh.visible) {
              const box = walk.gift.position, wool = walk.mesh.position
              // Subtract the half diagonal of the wrapped parcel at this scale.
              closest = Math.min(closest, Math.hypot(box.x - wool.x, box.z - wool.z) - Math.hypot(.39, .29) * walk.gift.scale.x)
            }
          }
          stages.add(request.stage)
          if (request.stage === 'clear' || request.stage === 'unavailable') break
        }
        expect([...stages], `arrival at ${u}, ${v}`).toEqual(['carry', 'lower', 'placed', 'clear'])
        expect(walk.mesh.visible).toBe(true)
        expect(walk.mesh.position.distanceTo(social.cushion!)).toBeLessThan(.01)
        expect(walk.gift.visible).toBe(true)
        expect(walk.gift.material.map).toBeNull()
        expect(travelled).toBeGreaterThan(.6)
        expect(closest, 'clearance for the cushion rim').toBeGreaterThan(.71)
        expect(walk.gift.position.distanceTo(walk.mesh.position)).toBeGreaterThan(1.1)
      } finally {
        off()
        walk.dispose()
      }
    }
  })
}

it('keeps a cushion at the seat even when no walker can leave the family', () => {
  const scene = new T.Scene(), social = new ReySocial(), rotation = new T.Quaternion()
  const site = { hearth: { x: 0, y: 0, z: 0 }, approach: { x: 0, z: 1 }, parking: { x: 0, z: 12 },
    seed: 1, phase: 0, stop: 0, seats: [] }
  const walk = new CushionWalk(scene, new T.Group(), site, [])
  onTestFinished(() => walk.dispose())
  social.startHearth(site)
  for (let i = 0; i < 90; i++) {
    social.step(.05, true, false, 0, .92, 2.95, 0, -1, rotation, scene, 0)
    walk.update(i * .05, 0, 0)
  }
  expect(social.snapshot.cushion).toBe('unavailable')
  expect(social.snapshot.mode).toBe('hearth-sit')
  expect(walk.mesh.visible).toBe(true)
  expect(walk.mesh.position.distanceTo(social.cushion!)).toBeLessThan(.01)
})

it('rests the suit on the centre tuft with crossed boots, open knees and the hem above the wool', () => {
  const rig = new ReyRig(), cushion = new T.Vector3(.07, 0, -.11)
  onTestFinished(() => rig.dispose())
  rig.object.position.y = .92
  const wind = { x: 4.5, y: .4, z: 5 }
  for (let i = 0; i < 180; i++) rig.update({ ...pose, hearth: Math.min(1, i / 60), cushion, wind })
  const pos = (part: T.Object3D) => part.getWorldPosition(new T.Vector3())
  expect(pos(rig.pelvis).y - .149).toBeCloseTo(CUSHION_TOP, 2)
  expect(pos(rig.pelvis).x).toBeCloseTo(cushion.x, 5)
  expect(pos(rig.pelvis).z).toBeCloseTo(cushion.z, 5)
  expect(pos(rig.leftLeg.knee).x).toBeLessThan(-.2)
  expect(pos(rig.rightLeg.knee).x).toBeGreaterThan(.2)
  expect(pos(rig.leftLeg.ankle).x).toBeGreaterThan(pos(rig.rightLeg.ankle).x)
  const cape = rig.object.getObjectByName('rey-drape') as T.Mesh
  const p = cape.geometry.attributes.position
  let hem = Infinity
  for (let i = 0; i < 27 * 18; i++) {
    const v = cape.localToWorld(new T.Vector3().fromBufferAttribute(p, i))
    expect(v.y).toBeGreaterThan(Math.hypot(v.x - cushion.x, v.z - cushion.z) < .55 ? .38 : .01)
    if (i >= 27 * 17) hem = Math.min(hem, v.y)
  }
  expect(hem).toBeLessThan(CUSHION_TOP + .14)
})
