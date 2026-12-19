import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { CREATURE_ACTIVITIES, planCreatures } from '../../src/world/creatures/plan'
import { REACH, legReach, creatureHip, creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { SIERRA_PAD_KEEP_OUT } from '../../src/world/terrain/sierraFauna/species'
import { SIERRA_SMALL_GROUPS, lookout, sitUp, swimHome, swimmingBeaverGroup } from '../../src/world/terrain/sierraFauna/speciesSmall'

const WATER = 0

// What a player would see as a bug in Alpine's small animals (#762): one that stands on its
// spot forever, a paw that skates or a leg that cannot reach it, a body or paw that jumps, an
// animal in the lake or on the arrival pad, or two players seeing it in different places.
// Small feet step fast, so the clock is sampled finely enough to see every swing.
it.each([1, 373048])('moves the cottontails, chipmunk and bank beaver over Sierra seed %i on planted paws', seed => {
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
  const plan = planCreatures(world, SIERRA_SMALL_GROUPS)
  const late = planCreatures(world, SIERRA_SMALL_GROUPS)
  const start = 1_800_000_000, dt = 1 / 120
  const hip = { x: 0, y: 0, z: 0 }
  for (const [g, group] of plan.groups.entries()) {
    const spec = SIERRA_SMALL_GROUPS[g]
    expect(group.stops.length, `group ${spec.id} has somewhere to go, seed ${seed}`).toBeGreaterThanOrEqual(3)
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
        const label = `group ${spec.id} member ${m}, seed ${seed}, frame ${frame}`
        const activity = creaturePose(plan, g, m, t, ground, pose)
        expect(CREATURE_ACTIVITIES).toContain(activity)
        if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.roll)) throw Error(`Non-finite body, ${label}`)
        if (!(ground(pose.x, pose.z) > WATER)) throw Error(`Body over water, ${label}`)
        if (Math.hypot(pose.x - pad.x, pose.z - pad.z) < pad.radius) throw Error(`On the arrival pad, ${label}`)
        if (trees.overlaps(pose.x, pose.z, .5 * species.radius * scale)) throw Error(`Inside a tree, ${label}`)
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
it.each([1, 373048])('swims the beaver round its lake loop on Sierra seed %i', seed => {
  const terrain = generateTerrain(seed, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const lane = swimHome(ground)
  expect(lane, `a lane on seed ${seed}`).toBeDefined()
  if (!lane) return
  const spec = swimmingBeaverGroup(lane)
  const plan = planCreatures({ seed, ground, water: WATER }, [spec])
  const late = planCreatures({ seed, ground, water: WATER }, [spec])
  const group = plan.groups[0], member = group.members[0], species = member.spec.species
  expect(member.legs.length, 'a planned loop').toBeGreaterThan(0)
  const surface = () => WATER
  const dt = 1 / 30, frames = Math.ceil(group.cycle / dt) + 30, start = 1_800_000_000
  let pose = newCreaturePose(0), old = newCreaturePose(0)
  const again = newCreaturePose(0)
  let walked = 0, stood = false
  for (let frame = 0; frame < frames; frame++) {
    const t = start + frame * dt, label = `seed ${seed}, frame ${frame}`
    creaturePose(plan, 0, 0, t, surface, pose)
    if (!Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)) throw Error(`Non-finite swimmer, ${label}`)
    if (Math.abs(pose.y - WATER) > .05) throw Error(`Swimmer left the surface by ${pose.y - WATER} m, ${label}`)
    // Nose, middle and tail all over water.
    for (const along of [-species.radius, 0, species.radius]) {
      if (!(ground(pose.x + along * pose.hx, pose.z + along * pose.hz) < WATER)) throw Error(`Swimmer on the bank, ${label}`)
    }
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
