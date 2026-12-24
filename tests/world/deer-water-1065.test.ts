import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { muleDeer } from '../../src/world/creatures/worldFauna/deer'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { expect, it } from 'vitest'
import { planCreatures } from '../../src/world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { SIERRA_DEER_FAMILY, homeIn, identityFaunaFrame } from '../../src/world/creatures/worldFauna/species'
import { SIERRA_WORLDS, WATER, sierraWorld } from './sierraWorlds'

// The old stop passed every walkability check while all 24 muzzles were over land.
// Measure the actual lip on the posed head, independently of the planner's reach.
it.each(SIERRA_WORLDS)('drinks over water on planted hooves, Sierra seed %i, revision %i', (seed, revision) => {
  const { ground, frame, pad, trees, inRock } = sierraWorld(seed, revision)
  const world = {
    seed, ground, water: WATER,
    clear: (x: number, z: number, r: number) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + r
      && !trees.overlaps(x, z, r) && !inRock(x, z, r + .45),
  }
  const plan = planCreatures(world, [homeIn(frame, SIERRA_DEER_FAMILY)])
  const herd = plan.groups[0]
  const stop = herd.stops.findIndex(s => s.activity === 'drink')
  expect(stop, 'a reachable bank').toBeGreaterThanOrEqual(0)
  const time = Math.max(...herd.members.map(m => {
    const leg = m.legs.find(l => l.to === stop)!
    return leg.start + leg.pre + leg.move + leg.post
  })) + 3 - herd.phase
  const palette = materials(true), batch = new FaunaBatch(), top = new THREE.Group()
  const leader = newCreaturePose(4)
  try {
    for (const [i, member] of herd.members.entries()) {
      const pose = i ? newCreaturePose(4) : leader
      const kind = ['doe', 'fawn', 'buck'][i]
      creaturePose(plan, 0, i, time, ground, pose)
      expect(pose.drink, kind).toBe(1)
      if (i) {
        const dx = pose.x - leader.x, dz = pose.z - leader.z
        expect(Math.abs(dx * leader.hz - dz * leader.hx), kind + ' beside the doe')
          .toBeGreaterThan(Math.abs(dx * leader.hx + dz * leader.hz))
      }
      const root = joint(top, kind)
      root.scale.setScalar(member.spec.scale)
      const { rig, animate } = muleDeer({ batch, mobile: true, palette, random: randomStream(member.seed) },
        root, kind, member.spec.species.legs, trunkHeight(member), ground)
      applyCreaturePose(rig, member, pose)
      animate(time, { feed: pose.drink, drink: pose.drink, waterY: WATER, alert: 0, turn: 0, pace: 0, stride: 0, rest: 0 })
      applyCreatureLegs(rig, member, pose)
      const lip = root.getObjectByName('Poll')!.localToWorld(new THREE.Vector3(i === 1 ? .245 : .28, -.13, 0))
      const depth = WATER - ground(lip.x, lip.z)
      expect(depth, kind + ' water under muzzle').toBeGreaterThan(0)
      if (!i) {
        expect(depth).toBeGreaterThanOrEqual(.05)
        expect(depth).toBeLessThanOrEqual(.4)
      }
      expect(Math.abs(lip.y - WATER), kind + ' lip at surface').toBeLessThan(.005)
      for (const [j, leg] of rig.legs.entries()) {
        const p = leg.foot.getWorldPosition(new THREE.Vector3()), foot = pose.feet[j]
        expect(p.y, kind + ' dry sole').toBeGreaterThan(WATER)
        expect(p.distanceTo(new THREE.Vector3(foot.x, ground(foot.x, foot.z), foot.z))).toBeLessThan(1e-6)
      }
    }
  } finally { batch.dispose(); palette.dispose() }
})

it('grazes on the original round when the shore is too shallow to drink from', () => {
  const world = { seed: 5, water: 0, ground: (_x: number, z: number) => .04 * (z + 18) }
  const family = homeIn(identityFaunaFrame(), SIERRA_DEER_FAMILY)
  const old = planCreatures(world, [{ ...family, shallows: false }]).groups[0]
  const plan = planCreatures(world, [family]), herd = plan.groups[0]
  const stop = old.stops.findIndex(s => s.activity === 'drink')
  expect(stop).toBeGreaterThanOrEqual(0)
  expect(herd.stops).toEqual(old.stops.map(s => s.activity === 'drink' ? { ...s, activity: 'graze' } : s))
  for (const [i, member] of herd.members.entries()) {
    const leg = member.legs.find(l => l.to === stop)!
    expect(leg.path.ahead).toBeUndefined()
    const pose = newCreaturePose(4)
    const time = leg.start + leg.pre + leg.move + leg.post + 3 - herd.phase
    creaturePose(plan, 0, i, time, world.ground, pose)
    expect(pose.graze).toBe(1)
    expect(pose.drink).toBe(0)
  }
})
