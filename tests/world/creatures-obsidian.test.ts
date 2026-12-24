import { describe, expect, it } from 'vitest'
import { settingsForRecipe } from '../../src/world/planetMap'
import { PLANETS } from '../../src/world/planetRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { newCreaturePose, creatureHip, legReach, REACH } from '../../src/world/creatures/pose'
import {
  EMBERLING_HIP, EMBERLING_LATE, EMBERLING_PACK, LAVA_FREEBOARD, LAVA_MARGIN, emberWorld, emberlingHome,
} from '../../src/world/creatures/obsidianFauna/species'
import { emberlingPose, newEmberlingFrame, planEmberlings } from '../../src/world/creatures/obsidianFauna/pack'
import { sharedTerrain } from './sharedTerrain'

// What a player would see as a bug: an Emberling in the lava or under the glass, a foot that
// skates, a body that jumps, the little one left behind for good, sleepers lying inside each
// other, or two players looking at the same Emberling in different places.
const SEEDS = [373048, 1, 4242, 90210]
const SEA = 0
const obsidian = PLANETS.find(recipe => recipe.id === 'obsidian')!

function world(seed: number) {
  const terrain = sharedTerrain(seed, settingsForRecipe(obsidian))
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const liquid = (x: number, z: number) => lavaSurfaceAt(terrain.lava, x, z, -Infinity)
  const pad = terrain.layout.spawns[0]
  const keepOut = (x: number, z: number, r: number) => Math.hypot(x - pad.x, z - pad.z) > 26 + r
  const make = () => emberWorld(seed, ground, liquid, SEA, keepOut)
  const lavaWithin = (x: number, z: number, reach: number) => {
    for (let a = 0; a < 12; a++) for (const r of [0, reach * .5, reach]) {
      const px = x + Math.cos(a * Math.PI / 6) * r, pz = z + Math.sin(a * Math.PI / 6) * r
      if (!(ground(px, pz) > Math.max(SEA, liquid(px, pz)) + LAVA_FREEBOARD * .5)) return true
    }
    return false
  }
  return { terrain, ground, pad, make, lavaWithin }
}

describe.each(SEEDS)('the Emberling pack on the old Obsidian look, seed %i', seed => {
  const { ground, pad, make, lavaWithin } = world(seed)
  const home = emberlingHome(seed, pad, make())
  it('finds dry glass to live on, outside the arrival pad', () => {
    expect(home, 'a home').toBeDefined()
    expect(Math.hypot(home!.x - pad.x, home!.z - pad.z)).toBeGreaterThan(26)
    expect(lavaWithin(home!.x, home!.z, LAVA_MARGIN)).toBe(false)
  })
  if (!home) return
  const pack = planEmberlings(make(), home), late = planEmberlings(make(), home)
  const group = pack.plan.groups[0]
  const dt = 1 / 30, start = 1_800_000_000, frames = Math.ceil(group.cycle / dt) + 30

  it('travels a round and naps in a pile', () => {
    expect(group.stops.length, 'stops').toBeGreaterThanOrEqual(3)
    expect(group.members.length).toBe(EMBERLING_PACK.length)
    for (const member of group.members) expect(member.legs.length, 'legs of the round').toBe(group.stops.length)
  })

  it('keeps every route point off the lava margin', () => {
    for (const member of group.members) for (const leg of member.legs) {
      for (let i = 0; i < leg.path.n; i += 3) {
        if (lavaWithin(leg.path.x[i], leg.path.z[i], LAVA_MARGIN * .9)) throw Error(`Route point ${leg.path.x[i].toFixed(1)},${leg.path.z[i].toFixed(1)} is within the lava margin, seed ${seed}`)
      }
    }
    for (const naps of pack.naps) for (const nap of naps) for (const path of [nap.trip.out.path, nap.trip.back.path]) {
      for (let i = 0; i < path.n; i += 3) if (lavaWithin(path.x[i], path.z[i], LAVA_MARGIN * .9)) throw Error(`Nap walk within the lava margin, seed ${seed}`)
    }
  })

  it('poses every member finite, on the ground, on planted feet, the same for two clients', () => {
    const hip = { x: 0, y: 0, z: 0 }
    for (const [m, member] of group.members.entries()) {
      const scale = member.spec.scale, legs = member.spec.species.legs
      let pose = newCreaturePose(2), old = newCreaturePose(2)
      const again = newCreaturePose(2), frame = newEmberlingFrame(), frameAgain = newEmberlingFrame()
      let walked = 0, napped = false, bathed = false
      for (let f = 0; f < frames; f++) {
        const t = start + f * dt, label = `member ${m}, seed ${seed}, frame ${f}`
        emberlingPose(pack, m, t, ground, pose, frame)
        emberlingPose(late, m, t, ground, again, frameAgain)
        if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.roll)) throw Error(`Non-finite body, ${label}`)
        for (const value of Object.values(frame.look)) if (!Number.isFinite(value)) throw Error(`Non-finite look, ${label}`)
        if (pose.x !== again.x || pose.y !== again.y || pose.z !== again.z || pose.yaw !== again.yaw) throw Error(`Two clients disagree, ${label}`)
        for (const key of Object.keys(frame.look) as (keyof typeof frame.look)[]) if (frame.look[key] !== frameAgain.look[key]) throw Error(`Two clients disagree on ${key}, ${label}`)
        if (lavaWithin(pose.x, pose.z, LAVA_MARGIN * .8)) throw Error(`Within the lava margin, ${label}`)
        // The hip line never goes under the glass, and no foot is ever below it.
        const floor = ground(pose.x, pose.z)
        // `pose.y` is the body's origin under its hips; the hip line itself rides EMBERLING_HIP above it.
        const hipLine = pose.y + EMBERLING_HIP * scale - floor
        if (!(hipLine > .08 * scale)) throw Error(`Hip line ${hipLine.toFixed(3)} m above the ground, ${label}`)
        for (const [i, foot] of pose.feet.entries()) {
          if (!Number.isFinite(foot.x + foot.y + foot.z)) throw Error(`Non-finite foot, ${label}`)
          if (foot.y < ground(foot.x, foot.z) - .02) throw Error(`Foot under the ground, ${label}`)
          // No leg is asked to reach further than its bones.
          creatureHip(pose, member, i, hip)
          const span = Math.hypot(hip.x - foot.x, hip.y - foot.y - legs[i].ankle * scale, hip.z - foot.z)
          if (span > legReach(legs[i]) * scale * REACH + .012) throw Error(`Leg overreaches by ${(span - legReach(legs[i]) * scale).toFixed(3)}, ${label}`)
          // A planted foot is one fixed point until it lifts.
          const was = old.feet[i]
          if (f && foot.stance && was.stance && Math.hypot(foot.x - was.x, foot.z - was.z) > .02 * scale && Math.hypot(foot.x - was.x, foot.z - was.z) < .2) throw Error(`A planted foot slid ${Math.hypot(foot.x - was.x, foot.z - was.z).toFixed(3)} m, ${label}`)
        }
        if (f) {
          const moved = Math.hypot(pose.x - old.x, pose.z - old.z)
          walked += moved
          if (moved > 4 * dt * member.spec.species.fast.speed * scale + .02) throw Error(`Body jumped ${moved.toFixed(2)} m in a frame, ${label}`)
        }
        if (frame.nap > .9) napped = true
        if (frame.bath > .5) bathed = true
        const swap = old; old = pose; pose = swap
      }
      expect(walked, `member ${m} walks its round`).toBeGreaterThan(10)
      const rests = group.stops.some(stop => stop.activity === 'rest'), grazes = group.stops.some(stop => stop.activity === 'graze')
      if (rests && (m === 0 || pack.naps[m].length)) expect(napped, `member ${m} naps`).toBe(true)
      if (grazes) expect(bathed, `member ${m} dust bathes`).toBe(true)
    }
  })

  it('never leaves the late one far behind, and sleepers do not lie inside each other', () => {
    const poses = group.members.map(() => newCreaturePose(2)), states = group.members.map(() => newEmberlingFrame())
    const lateSpec = EMBERLING_PACK[EMBERLING_LATE]
    // Its start is late by `lag` at the leader's fastest, plus the file it queues behind.
    const leash = lateSpec.lag * group.members[0].spec.species.fast.speed + 8
    for (let f = 0; f < frames; f += 2) {
      const t = start + f * dt
      for (const [m] of group.members.entries()) emberlingPose(pack, m, t, ground, poses[m], states[m])
      const gap = Math.hypot(poses[EMBERLING_LATE].x - poses[0].x, poses[EMBERLING_LATE].z - poses[0].z)
      if (gap > leash) throw Error(`The late one is ${gap.toFixed(1)} m from the leader (leash ${leash.toFixed(1)}), seed ${seed}, frame ${f}`)
      for (let a = 0; a < poses.length; a++) for (let b = a + 1; b < poses.length; b++) {
        if (states[a].nap < .98 || states[b].nap < .98) continue
        // A sleeper is a loaf about half a metre long: two may touch, not overlap.
        const apart = Math.hypot(poses[a].x - poses[b].x, poses[a].z - poses[b].z)
        const need = .25 * (group.members[a].spec.scale + group.members[b].spec.scale) - .04
        if (apart < need) throw Error(`Sleepers ${a} and ${b} lie ${apart.toFixed(2)} m apart (need ${need.toFixed(2)}), seed ${seed}, frame ${f}`)
      }
    }
  })
})
