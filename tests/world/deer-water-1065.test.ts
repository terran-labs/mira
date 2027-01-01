import * as THREE from 'three/webgpu'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { muleDeer } from '../../src/world/creatures/worldFauna/deer'
import { deerLip } from '../../src/world/creatures/worldFauna/deerSkeleton'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { applyCreatureLegs, applyCreaturePose, trunkHeight } from '../../src/world/creatures/rig'
import { expect, it } from 'vitest'
import { bodiesOverlap, planCreatures } from '../../src/world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { SIERRA_DEER_FAMILY, homeIn, identityFaunaFrame } from '../../src/world/creatures/worldFauna/species'
import { SIERRA_SEEDS } from './sierraWorlds'
import { deerWorld } from './deerWorld'

function checkPassingRoom(plan: ReturnType<typeof planCreatures>, ground: (x: number, z: number) => number) {
  const herd = plan.groups[0]
  // When the fawn crossed a waiting buck's path their bodies passed through each other.
  // Replay the whole round, including the first and last strides of each walk.
  const fawn = newCreaturePose(4), buck = newCreaturePose(4)
  const radius = herd.members.map(m => .8 * m.spec.species.radius * m.spec.scale)
  for (let tick = 0; tick < herd.cycle * 60; tick++) {
    const t = tick / 60
    creaturePose(plan, 0, 1, t, ground, fawn)
    creaturePose(plan, 0, 2, t, ground, buck)
    if (bodiesOverlap(fawn.x, fawn.z, fawn.hx, fawn.hz, radius[1], buck.x, buck.z, buck.hx, buck.hz, radius[2])) {
      throw Error(`Buck stands in the fawn's way at ${t} s`)
    }
  }
}

it('gives the fawn room when the buck would wait across its path', async () => {
  const { world, ground, frame } = await deerWorld(894493)
  checkPassingRoom(planCreatures(world, [homeIn(frame, SIERRA_DEER_FAMILY)]), ground)
})

// A family can appear to drink from dry grass, stand in the lake or jump between disconnected paths.
it.each(SIERRA_SEEDS)('drinks over water on planted hooves in a current Sierra world, seed %i', async seed => {
  const { world, ground, frame, water, open } = await deerWorld(seed)
  // A copied group must keep its reach when placed in the world.
  const plan = planCreatures(world, [homeIn(frame, { ...SIERRA_DEER_FAMILY })])
  const herd = plan.groups[0]
  checkPassingRoom(plan, ground)
  const stop = herd.stops.findIndex(s => s.activity === 'drink')
  expect(stop, 'a reachable bank').toBeGreaterThanOrEqual(0)
  const time = Math.max(...herd.members.map(m => {
    const { legs } = m, n = legs.length
    const arrival = legs.findIndex(l => l.to === stop)
    // The two routes leave the same bank for different stops. Both must
    // still join the unmodified walks, as well as one another at the water.
    for (const i of [arrival, arrival + 1, arrival + 2]) {
      const a = legs[(i + n - 1) % n].path, b = legs[i % n].path
      expect(Math.hypot(a.x[a.n-1] - b.x[0], a.z[a.n-1] - b.z[0]), 'broken walk at the bank').toBeLessThan(1e-6)
    }
    const leg = legs[arrival]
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
      animate(time, { feed: pose.drink, drink: pose.drink, waterY: water, alert: 0, turn: 0, pace: 0, stride: 0, rest: 0 })
      applyCreatureLegs(rig, member, pose)
      const lip = root.getObjectByName('Poll')!.localToWorld(deerLip(kind))
      const depth = water - ground(lip.x, lip.z)
      expect(depth, kind + ' water under muzzle').toBeGreaterThan(0)
      if (!i) {
        expect(depth).toBeGreaterThanOrEqual(.05)
        expect(depth).toBeLessThanOrEqual(.4)
      }
      expect(Math.abs(lip.y - water), kind + ' lip at surface').toBeLessThan(.005)
      for (const [j, leg] of rig.legs.entries()) {
        const p = leg.foot.getWorldPosition(new THREE.Vector3()), foot = pose.feet[j]
        expect(p.y, kind + ' dry sole').toBeGreaterThan(water)
        expect(Math.hypot(p.x - foot.x, p.z - foot.z), kind + ' planted hoof').toBeLessThan(1e-6)
        // A rigid sole may rest on the high edge of a rise.
        const clearance = p.y - ground(p.x, p.z)
        expect(clearance, kind + ' sunk hoof').toBeGreaterThanOrEqual(-1e-6)
        expect(clearance, kind + ' floating hoof').toBeLessThanOrEqual(.005)
      }
      // The longer grazing reach must clear trunks and solid rocks, even when
      // the body and all four footprints would have room at the stop.
      const bite = newCreaturePose(4)
      for (const leg of member.legs) {
        if (herd.stops[leg.to].activity !== 'graze') continue
        const then = leg.start + leg.pre + leg.move + leg.post + 3 - herd.phase
        creaturePose(plan, 0, i, then, ground, bite)
        if (!bite.graze) continue
        applyCreaturePose(rig, member, bite)
        animate(then, { feed: bite.graze, alert: 0, turn: 0, pace: 0, stride: 0, rest: 0 })
        const muzzle = root.getObjectByName('Poll')!.localToWorld(deerLip(kind))
        expect(open(muzzle.x, muzzle.z, .05 * member.spec.scale), kind + ' muzzle inside an obstacle').toBe(true)
      }
    }
  } finally { batch.dispose(); palette.dispose() }
})

// Without a suitable bank the deer must browse, in the same stance as on grass, without a detour.
it('grazes on the original round when the shore is too shallow to drink from', () => {
  const world = { seed: 5, water: 0, ground: (_x: number, z: number) => .04 * (z + 18) }
  const family = homeIn(identityFaunaFrame(), SIERRA_DEER_FAMILY)
  const old = planCreatures(world, [{ ...family, shallows: undefined }]).groups[0]
  const plan = planCreatures(world, [family]), herd = plan.groups[0]
  const stop = old.stops.findIndex(s => s.activity === 'drink')
  expect(stop).toBeGreaterThanOrEqual(0)
  expect(herd.stops).toEqual(old.stops.map(s => s.activity === 'drink' ? { ...s, activity: 'graze' } : s))
  for (const [i, member] of herd.members.entries()) {
    const leg = member.legs.find(l => l.to === stop)!
    const grass = member.legs.find(l => l.to !== stop && herd.stops[l.to].activity === 'graze')!
    expect(leg.path.ahead).toEqual(grass.path.ahead)
    expect(leg.path.ahead).toBeDefined()
    const pose = newCreaturePose(4)
    const time = leg.start + leg.pre + leg.move + leg.post + 3 - herd.phase
    creaturePose(plan, 0, i, time, world.ground, pose)
    expect(pose.graze).toBe(1)
    expect(pose.drink).toBe(0)
  }
})
