import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { CREATURE_ACTIVITIES, planCreatures } from '../../src/world/creatures/plan'
import { REACH, legReach, creatureHip, creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { SIERRA_DEER_FAMILY, SIERRA_PAD_KEEP_OUT } from '../../src/world/terrain/sierraFauna/species'

const WATER = 0

// What a player would see as a bug: a deer that never leaves its spot, a hoof that skates or
// hangs off a leg that cannot reach it, a body that jumps, an animal in the lake, or two
// players looking at the same deer in different places.
it.each([1, 373048])('walks the deer family over Sierra seed %i on planted hooves', seed => {
  const terrain = generateTerrain(seed, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const pad = SIERRA_PAD_KEEP_OUT
  const trees = forestOccupancy(terrain)
  const world = {
    seed, ground, water: WATER,
    clear: (x: number, z: number, r: number) => Math.hypot(x - pad.x, z - pad.z) > pad.radius + r && !trees.overlaps(x, z, r),
  }
  const plan = planCreatures(world, [SIERRA_DEER_FAMILY])
  const late = planCreatures(world, [SIERRA_DEER_FAMILY])
  const herd = plan.groups[0]
  expect(herd.stops.length, 'stops').toBeGreaterThanOrEqual(3)
  expect(herd.stops.some(stop => stop.activity === 'drink'), 'a shore stop').toBe(true)

  const dt = 1 / 30, frames = Math.ceil(herd.cycle / dt) + 30
  // Nobody walks through anybody.
  const all = herd.members.map(() => newCreaturePose(4))
  for (let frame = 0; frame < frames; frame += 3) {
    for (const [m] of herd.members.entries()) creaturePose(plan, 0, m, 1_800_000_000 + frame * dt, ground, all[m])
    for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) {
      // Bodies are long and narrow: overlapping means close both along and across the heading.
      const reach = herd.members[a].spec.species.radius * herd.members[a].spec.scale + herd.members[b].spec.species.radius * herd.members[b].spec.scale
      const dx = all[b].x - all[a].x, dz = all[b].z - all[a].z
      const along = Math.abs(dx * all[a].hx + dz * all[a].hz), across = Math.abs(dz * all[a].hx - dx * all[a].hz)
      if (along < .8 * reach && across < .3 * reach) throw Error(`Members ${a} and ${b} overlap, ${along.toFixed(2)} m along and ${across.toFixed(2)} m across, seed ${seed}, frame ${frame}`)
    }
  }
  const start = 1_800_000_000
  const hip = { x: 0, y: 0, z: 0 }
  for (const [m, member] of herd.members.entries()) {
    const scale = member.spec.scale, legs = member.spec.species.legs
    let pose = newCreaturePose(4), old = newCreaturePose(4)
    const again = newCreaturePose(4)
    let farthest = 0, grazed = false, walked = 0
    for (let frame = 0; frame < frames; frame++) {
      const t = start + frame * dt
      const label = `member ${m}, seed ${seed}, frame ${frame}`
      const activity = creaturePose(plan, 0, m, t, ground, pose)
      expect(CREATURE_ACTIVITIES).toContain(activity)
      if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.roll)) throw Error(`Non-finite body, ${label}`)
      if (!(ground(pose.x, pose.z) > WATER)) throw Error(`Body over water, ${label}`)
      if (Math.hypot(pose.x - pad.x, pose.z - pad.z) < pad.radius) throw Error(`On the arrival pad, ${label}`)
      if (trees.overlaps(pose.x, pose.z, .2 * scale)) throw Error(`Walking through a tree, ${label}`)
      farthest = Math.max(farthest, Math.hypot(pose.x - SIERRA_DEER_FAMILY.home.x, pose.z - SIERRA_DEER_FAMILY.home.z))
      if (pose.graze > .9 || pose.drink > .9) grazed = true
      if (frame) {
        const moved = Math.hypot(pose.x - old.x, pose.z - old.z)
        walked += moved
        const fastest = member.spec.species.fast.speed * scale
        if (moved > fastest * dt * 1.3 + 1e-6) throw Error(`Body jumped ${moved} m, ${label}`)
        // The body may climb as fast as the ground does, and no faster.
        if (Math.abs(pose.y - old.y) > .03 + 1.5 * moved) throw Error(`Body height jumped ${pose.y - old.y} over ${moved} m, ${label}`)
        let turn = Math.abs(pose.yaw - old.yaw)
        if (turn > Math.PI) turn = 2 * Math.PI - turn
        if (turn > .2) throw Error(`Body snapped round, ${label}`)
      }
      for (const [i, foot] of pose.feet.entries()) {
        const leg = legs[i], prior = old.feet[i]
        if (!Number.isFinite(foot.x + foot.y + foot.z)) throw Error(`Non-finite hoof, ${label}`)
        if (foot.y < ground(foot.x, foot.z) - 1e-6) throw Error(`Hoof under the ground, ${label}, leg ${i}`)
        if (foot.stance && !(ground(foot.x, foot.z) > WATER)) throw Error(`Hoof in the lake, ${label}, leg ${i}`)
        if (frame && foot.stance && prior.stance) {
          const slid = Math.hypot(foot.x - prior.x, foot.z - prior.z)
          // A planted hoof is the same point or, across one whole swing between frames, a new footfall.
          if (slid !== 0 && slid < .02 * scale) throw Error(`Planted hoof slid ${slid} m, ${label}, leg ${i}`)
        }
        if (frame && Math.hypot(foot.x - prior.x, foot.y - prior.y, foot.z - prior.z) > .5 * scale) {
          throw Error(`Hoof teleported, ${label}, leg ${i}`)
        }
        creatureHip(pose, member, i, hip)
        const reach = Math.hypot(hip.x - foot.x, hip.y - foot.y - leg.ankle * scale, hip.z - foot.z)
        if (reach > legReach(leg) * scale * (REACH + .001)) throw Error(`Leg ${i} overstretched to ${reach / scale}, ${label}`)
      }
      if (frame % 211 === 0) {
        creaturePose(late, 0, m, t, ground, again)
        expect(again, label).toEqual(pose)
      }
      const swap = old; old = pose; pose = swap
    }
    expect(farthest, `member ${m} leaves the meadow`).toBeGreaterThan(8)
    expect(walked, `member ${m} walks`).toBeGreaterThan(30)
    expect(grazed, `member ${m} feeds`).toBe(true)
  }
})
