import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { drain } from '../../src/core/sliced'
import { CREATURE_ACTIVITIES, planCreatures, type CreatureMember } from '../../src/world/creatures/plan'
import { REACH, legReach, creatureHip, creaturePose, newCreaturePose, settlePose, standPose } from '../../src/world/creatures/pose'
import { applyCreatureLegs, applyCreaturePose, trunkHeight, type CreatureRig } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { beaverBody, chipmunk, cottontail } from '../../src/world/creatures/worldFauna/small'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { lookout, SIERRA_CHIPMUNK, SIERRA_COTTONTAILS, sitUp, smallGroupsIn, swimHome, swimmingBeaverGroup } from '../../src/world/creatures/worldFauna/speciesSmall'
import { worldFaunaCover } from '../../src/world/creatures/worldFauna/cover'
import { WATER, sierraWorld } from './sierraWorlds'

it.each([false,true])('keeps the swimming beaver’s leafy twig across its muzzle at every distance, phone %s', mobile => {
  const top = new THREE.Group(), root = new THREE.Group()
  root.name = 'swimmer'
  top.add(root)
  const batch = new FaunaBatch(), palette = materials(mobile)
  try {
    drain(beaverBody({ mobile, batch, palette, random:randomStream(373048) },root,true))
    batch.build(top,palette.fur,palette.polished,false)
    for (const level of ['near','middle','far']) {
      const mesh = top.getObjectByName('swimmer, '+level+' coat') as THREE.SkinnedMesh
      const { position, color } = mesh.geometry.attributes
      let stem = false, leaves = false
      for (let i=0; i<position.count; i++) {
        if (position.getX(i) < .38) continue
        if (position.getZ(i) < -.2) stem = true
        if (position.getZ(i) > .2 && color.getY(i) > color.getX(i)) leaves = true
      }
      expect({stem,leaves},level).toEqual({stem:true,leaves:true})
    }
  } finally { batch.dispose(); palette.dispose() }
})

it.each([false,true])('keeps the hind soles on the ground as the small animals sit up and greet a visitor, phone %s', mobile => {
  for (const kind of ['cottontail','kit','chipmunk'] as const) {
    const spec = kind === 'chipmunk' ? SIERRA_CHIPMUNK.members[0] : SIERRA_COTTONTAILS.members[Number(kind === 'kit')]
    const member: CreatureMember = { spec, legs:[], x:0, z:0, hx:1, hz:0, seed:373048 }
    const { legs } = spec.species
    const top = new THREE.Group(), root = new THREE.Group()
    root.name = kind
    root.scale.setScalar(spec.scale)
    top.add(root)
    const batch = new FaunaBatch(), palette = materials(mobile)
    try {
      const ctx = { mobile, batch, palette, random:randomStream(member.seed) }
      const body = kind === 'chipmunk' ? chipmunk(ctx,root,legs,trunkHeight(member))
        : cottontail(ctx,root,kind === 'kit',legs,trunkHeight(member))
      batch.build(top,palette.fur,palette.polished,false)
      const flat = () => 0, pose = newCreaturePose(legs.length), point = new THREE.Vector3()
      // Compare the quiet upright pose with the spring and twist or tail wag
      // at the same moment. Both should keep the weight on the hind soles.
      for (const [alert,play] of [[0,0],[.5,0],[1,0],[1,1]]) {
        standPose(member,member,flat,pose)
        settlePose(member,flat,pose)
        const look = { alert, play, turn:0, pace:0, stride:0, feed:0, rest:0 }
        body.posture(pose,member,look)
        applyCreaturePose(body.rig,member,pose)
        body.animate(.5,look)
        applyCreatureLegs(body.rig,member,pose)
        top.updateMatrixWorld(true)
        // Test the visible skin. A planted bone alone can hide a floating or missing paw.
        for (const level of ['near','middle','far']) {
          const mesh = top.getObjectByName(kind + ', ' + level + ' coat') as THREE.SkinnedMesh
          const at = skinPlacer(mesh,new THREE.Matrix4())
          const { skinIndex, skinWeight } = mesh.geometry.attributes
          // A brush that turns with the seated pelvis would pass through the ground.
          if (kind === 'chipmunk') {
            let bottom = Infinity
            for (let i=0; i<skinIndex.count; i++) bottom = Math.min(bottom,at(i,point).y)
            expect(bottom,level+' seated coat').toBeGreaterThan(-legs[0].ankle*spec.scale)
          }
          legs.forEach((leg,j) => {
            if (leg.fore) return
            const foot = body.rig.legs[j].foot
            let lowest = Infinity
            for (let i=0; i<skinIndex.count; i++) {
              if (mesh.skeleton.bones[skinIndex.getX(i)] === foot && skinWeight.getX(i) > .5)
                lowest = Math.min(lowest,at(i,point).y)
            }
            expect(Math.abs(lowest),kind+' '+level+' '+foot.name).toBeLessThan(leg.ankle*spec.scale/2)
          })
        }
      }
    } finally { batch.dispose(); palette.dispose() }
  }
})

// What a player would see as a bug in Alpine's small animals (#762): one that stands on its
// spot forever, a paw that skates or a leg that cannot reach it, a body or paw that jumps, an
// animal in the lake or on the arrival pad, or two players seeing it in different places.
// Small feet step fast, so the clock is sampled finely enough to see every swing.
// One seed at both revisions, then two more where the turned basin moves the lake and the homes
// (sierraWorlds.ts); the deer family walks every seed in creatures-motion.test.ts.
const WORLDS: [number, number][] = [[373048, 0], [373048, 1], [1, 1], [4242, 1]]
it.each(WORLDS)('moves the cottontails, chipmunk and bank beaver over Sierra seed %i, revision %i, on planted paws', (seed, revision) => {
  const { ground, frame, pad, trees, inRock, world, sampler } = sierraWorld(seed, revision)
  const groups = smallGroupsIn(frame)
  const plan = planCreatures(world, groups)
  const late = planCreatures(world, groups)
  // Favouring short grass never costs a group its round, and two players still agree on it.
  const cover = worldFaunaCover(sampler)
  expect(cover, 'a Sierra meadow to read').toBeDefined()
  const covered = planCreatures({ ...world, cover }, groups)
  expect(planCreatures({ ...world, cover }, groups), 'the same covered plan twice').toEqual(covered)
  for (const [g, group] of covered.groups.entries()) {
    expect(group.stops.length, `group ${groups[g].id} keeps a round in cover, seed ${seed} revision ${revision}`).toBeGreaterThanOrEqual(3)
    for (const member of group.members) expect(member.legs.length).toBeGreaterThan(0)
  }
  const start = 1_800_000_000, dt = 1 / 120
  const hip = { x: 0, y: 0, z: 0 }
  for (const [g, group] of plan.groups.entries()) {
    const spec = groups[g]
    expect(group.stops.length, `group ${spec.id} has somewhere to go, seed ${seed} revision ${revision}`).toBeGreaterThanOrEqual(3)
    if (spec.drinks) expect(group.stops.some(stop => stop.activity === 'drink'), `group ${spec.id} reaches the water's edge`).toBe(true)
    const frames = Math.ceil(group.cycle / dt) + 60
    for (const [m, member] of group.members.entries()) {
      expect(member.legs.length, `group ${spec.id} member ${m} has a round`).toBeGreaterThan(0)
      const species = member.spec.species, scale = member.spec.scale, legs = species.legs
      const surge = Math.max(species.walk.bound?.surge ?? 0, species.fast.bound?.surge ?? 0)
      const fastest = species.fast.speed * scale * (1 + surge)
      let pose = newCreaturePose(legs.length), old = newCreaturePose(legs.length)
      const again = newCreaturePose(legs.length)
      let walked = 0, stood = false, farthest = 0, rose = false
      const sitting = newCreaturePose(legs.length), hipBefore = { x: 0, y: 0, z: 0 }
      let x0 = 0, z0 = 0
      for (let frame = 0; frame < frames; frame++) {
        const t = start + frame * dt
        const label = `group ${spec.id} member ${m}, seed ${seed} revision ${revision}, frame ${frame}`
        const activity = creaturePose(plan, g, m, t, ground, pose)
        expect(CREATURE_ACTIVITIES).toContain(activity)
        if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.roll)) throw Error(`Non-finite body, ${label}`)
        if (!(ground(pose.x, pose.z) > WATER)) throw Error(`Body over water, ${label}`)
        if (Math.hypot(pose.x - pad.x, pose.z - pad.z) < pad.radius) throw Error(`On the arrival pad, ${label}`)
        if (trees.overlaps(pose.x, pose.z, .5 * species.radius * scale)) throw Error(`Inside a tree, ${label}`)
        if (inRock(pose.x, pose.z, .5 * species.radius * scale)) throw Error(`Inside a rock, ${label}`)
        if (!pose.moving) stood = true
        if (!frame) { x0 = pose.x; z0 = pose.z }
        farthest = Math.max(farthest, Math.hypot(pose.x - x0, pose.z - z0))
        if (frame) {
          const moved = Math.hypot(pose.x - old.x, pose.z - old.z)
          walked += moved
          if (moved > fastest * dt * 1.5 + 1e-6) throw Error(`Body jumped ${moved} m, ${label}`)
          if (Math.abs(pose.y - old.y) > .03 * scale + 1.5 * moved) throw Error(`Body height jumped ${pose.y - old.y} over ${moved} m, ${label}`)
          let turn = Math.abs(pose.yaw - old.yaw)
          if (turn > Math.PI) turn = 2 * Math.PI - turn
          // No tighter than the planner's tightest fallback turn (a quarter of the species' radius),
          // and slowly on the spot.
          if (turn > .05 + moved / (.25 * species.turnRadius * scale)) throw Error(`Body snapped round ${turn} rad over ${moved} m, ${label}`)
        }
        for (const [i, foot] of pose.feet.entries()) {
          const leg = legs[i], prior = old.feet[i]
          if (!Number.isFinite(foot.x + foot.y + foot.z)) throw Error(`Non-finite paw, ${label}`)
          if (foot.y < ground(foot.x, foot.z) - 1e-6) throw Error(`Paw under the ground, ${label}, leg ${i}`)
          if (foot.stance && !(ground(foot.x, foot.z) > WATER)) throw Error(`Paw in the lake, ${label}, leg ${i}`)
          if (frame && foot.stance && prior.stance) {
            const slid = Math.hypot(foot.x - prior.x, foot.z - prior.z)
            // A planted paw is the same point or, across one whole swing between frames, a new footfall.
            if (slid !== 0 && slid < .2 * species.walk.stride * scale) throw Error(`Planted paw slid ${slid} m, ${label}, leg ${i}`)
          }
          if (frame && Math.hypot(foot.x - prior.x, foot.y - prior.y, foot.z - prior.z) > 2 * species.fast.stride * scale) {
            throw Error(`Paw teleported, ${label}, leg ${i}`)
          }
          creatureHip(pose, member, i, hip)
          const reach = Math.hypot(hip.x - foot.x, hip.y - foot.y - leg.ankle * scale, hip.z - foot.z)
          if (reach > legReach(leg) * scale * (REACH + .001)) throw Error(`Leg ${i} overstretched to ${reach / scale}, ${label}`)
        }
        if (frame % 997 === 0) {
          creaturePose(late, g, m, t, ground, again)
          expect(again, label).toEqual(pose)
        }
        if (!pose.moving && frame % 30 === 0) {
          // Rearing up to look moves the front of the animal only: the hind feet stay planted
          // exactly where they were and the hind hips stay put over them.
          if (spec.id === 2 && lookout(t, member.seed, pose.since, pose.until) > .95) rose = true
          sitting.feet = pose.feet.map(foot => ({ ...foot }))
          Object.assign(sitting, { ...pose, feet: sitting.feet })
          sitUp(sitting, member, 1.2, 1, [.3, .26])
          for (const [i, leg] of legs.entries()) {
            if (leg.fore) continue
            const a = sitting.feet[i], b = pose.feet[i]
            if (a.x !== b.x || a.y !== b.y || a.z !== b.z || !a.stance) throw Error(`Sitting up lifted hind foot ${i}, ${label}`)
            creatureHip(pose, member, i, hipBefore)
            creatureHip(sitting, member, i, hip)
            if (Math.hypot(hip.x - hipBefore.x, hip.y - hipBefore.y, hip.z - hipBefore.z) > 1e-6) throw Error(`Sitting up moved hind hip ${i}, ${label}`)
          }
          if (!Number.isFinite(sitting.x + sitting.y + sitting.z + sitting.pitch)) throw Error(`Non-finite sit, ${label}`)
        }
        const swap = old; old = pose; pose = swap
      }
      // It goes somewhere and stops there: neither a statue nor a treadmill.
      expect(stood, `group ${spec.id} member ${m} pauses`).toBe(true)
      // In tall grass a cottontail is seen when it sits up; it does so on its own as it lingers.
      if (spec.id === 2) expect(rose, `cottontail ${m} sits up on its own`).toBe(true)
      expect(farthest, `group ${spec.id} member ${m} leaves its spot`).toBeGreaterThan(4 * species.radius * scale)
      expect(walked, `group ${spec.id} member ${m} travels`).toBeGreaterThan(group.stops.length * 2 * species.radius * scale)
    }
  }
})

// The swimming beaver: always on open water, never up the bank, never a jump, and the same
// for every player. It may dive out of sight when crowded, but where it is comes from the clock.
it.each(WORLDS)('swims the beaver round its lake loop on Sierra seed %i, revision %i', (seed, revision) => {
  const { ground, frame, trees, inRock } = sierraWorld(seed, revision)
  const lane = swimHome(ground, frame)
  expect(lane, `a lane on seed ${seed} revision ${revision}`).toBeDefined()
  if (!lane) return
  const spec = swimmingBeaverGroup(lane)
  // As the mount plans it: round every trunk and solid rock, islets and boulders included.
  const swimWorld = { seed, ground, water: WATER, clear: (x: number, z: number, r: number) => !trees.overlaps(x, z, r) && !inRock(x, z, r) }
  const plan = planCreatures(swimWorld, [spec])
  const late = planCreatures(swimWorld, [spec])
  const group = plan.groups[0], member = group.members[0], species = member.spec.species
  expect(member.legs.length, 'a planned loop').toBeGreaterThan(0)
  const surface = () => WATER
  const dt = 1 / 30, frames = Math.ceil(group.cycle / dt) + 30, start = 1_800_000_000
  let pose = newCreaturePose(0), old = newCreaturePose(0)
  const again = newCreaturePose(0)
  let walked = 0, stood = false
  for (let frame = 0; frame < frames; frame++) {
    const t = start + frame * dt, label = `seed ${seed} revision ${revision}, frame ${frame}`
    creaturePose(plan, 0, 0, t, surface, pose)
    if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)) throw Error(`Non-finite swimmer, ${label}`)
    if (Math.abs(pose.y - WATER) > .05) throw Error(`Swimmer left the surface by ${pose.y - WATER} m, ${label}`)
    // Nose, middle and tail all over water.
    for (const along of [-species.radius, 0, species.radius]) {
      if (!(ground(pose.x + along * pose.hx, pose.z + along * pose.hz) < WATER)) throw Error(`Swimmer on the bank, ${label}`)
    }
    if (inRock(pose.x, pose.z, .5 * species.radius)) throw Error(`Swimmer inside a rock, ${label}`)
    if (!pose.moving) stood = true
    if (frame) {
      const moved = Math.hypot(pose.x - old.x, pose.z - old.z)
      walked += moved
      if (moved > species.fast.speed * dt * 1.5 + 1e-6) throw Error(`Swimmer jumped ${moved} m, ${label}`)
      let turn = Math.abs(pose.yaw - old.yaw)
      if (turn > Math.PI) turn = 2 * Math.PI - turn
      if (turn > .05 + moved / (.25 * species.turnRadius)) throw Error(`Swimmer snapped round ${turn} rad, ${label}`)
    }
    if (frame % 211 === 0) {
      creaturePose(late, 0, 0, t, surface, again)
      expect(again, label).toEqual(pose)
    }
    const swap = old; old = pose; pose = swap
  }
  expect(stood, 'the swimmer pauses').toBe(true)
  expect(walked, 'the swimmer travels').toBeGreaterThan(4 * species.radius)
})

// Seen while the Yetis were brought to the beta (24 December 2026): a rule made for bodies that bend turned the elbows of
// a cottontail, a chipmunk and a beaver round, by up to 19 cm, whenever they sat up with their paws above their shoulders.
it("bends the small animals' elbows back and their knees forward, also as they sit up with their paws lifted", () => {
  const { ground, frame, world } = sierraWorld(...WORLDS[0])
  const plan = planCreatures(world, smallGroupsIn(frame)), way = new THREE.Vector3(), knee = new THREE.Vector3()
  let lifted = 0
  for (const [g, group] of plan.groups.entries()) for (const [m, member] of group.members.entries()) {
    const { legs } = member.spec.species, pose = newCreaturePose(legs.length), root = new THREE.Group()
    const bone = () => { const node = new THREE.Object3D(); root.add(node); return node }
    const rig: CreatureRig = { root, trunk: bone(), fold: [.6, .3], legs: legs.map(() => ({ upper: bone(), lower: bone(), cannon: bone(), foot: bone() })) }
    for (let t = 0; t < group.cycle; t += 1 / 20) {
      creaturePose(plan, g, m, 1_800_000_000 + t, ground, pose)
      // Up and down again and again while it stands, as far as the cottontail goes (small.ts).
      const up = pose.moving ? 0 : .5 - .5 * Math.cos(1.3 * t)
      sitUp(pose, member, .85 * up, up, [1.1 * legs[0].footX, 1.25 * legs[0].hipY])
      applyCreaturePose(rig, member, pose)
      for (const [i, { upper, lower, cannon }] of rig.legs.entries()) {
        way.subVectors(cannon.position, upper.position)
        if (way.y > 0) lifted++
        way.normalize()
        knee.subVectors(lower.position, upper.position).addScaledVector(way, -knee.dot(way))
        const back = legs[i].fore ? -knee.x : knee.x
        if (back < -1e-6) throw Error(`leg ${i} of member ${m}, group ${g}, bends ${(-back * 100).toFixed(2)} cm the wrong way at ${t.toFixed(2)} s`)
      }
    }
  }
  expect(lifted, 'some paw was lifted above its shoulder').toBeGreaterThan(0)
})
