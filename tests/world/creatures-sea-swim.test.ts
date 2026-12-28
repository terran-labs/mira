/**
 * Swim core (#863): what must stay true of every pod, school and bottom dweller, on a small
 * made-up sea so the file runs in a moment. The real seas are held by the cast's own tests.
 */
import { describe, expect, it } from 'vitest'
import { planDwellers, planPod, planSchools, type DwellerOptions, type PodOptions, type SchoolOptions, type SwimSea } from '../../src/world/creatures/swim/plan'
import { dwellerPose, newSwimPose, partAround, podCentreAt, podPassAt, podPose, schoolFishPose, SURFACE_CLEAR, TURN_WAVE } from '../../src/world/creatures/swim/pose'
import { BowRide, BOW_RIDE, Facing, Visit, VISIT, crowding, lookBearing } from '../../src/world/creatures/swim/behave'
import type { WorldPerson } from '../../src/world/people'

const SIZE = 2048
/** A round sea 700 m across in a wrapping tile, 34 m deep in the middle, with a shoal and dry land round it. */
function bowl(seed: number, level = 12): SwimSea {
  const depth = (x: number, z: number): number => {
    const wx = x - Math.round(x / SIZE) * SIZE, wz = z - Math.round(z / SIZE) * SIZE
    const r = Math.sqrt(wx * wx + wz * wz)
    const d = 34 - r * 0.048
    // A shoal: a bank standing to within two metres of the surface.
    const bx = wx - 120, bz = wz + 60
    const bank = Math.max(0, 1 - (bx * bx + bz * bz) / 900) * 40
    return Math.max(0, Math.min(d, d - bank + 2 * (bank > 0 ? 1 : 0)))
  }
  return {
    seed, size: SIZE, sea: level, oceanDepthAt: depth,
    sites: [
      { x: -260, z: 40, y: level - 20, kind: 'reef' }, { x: 240, z: 210, y: level - 18, kind: 'kelp' },
      { x: 60, z: -300, y: level - 16, kind: 'reef' }, { x: -90, z: 280, y: level - 19, kind: 'vent' },
    ],
  }
}
const dry = (seed: number): SwimSea => ({ seed, size: SIZE, sea: 0, oceanDepthAt: () => 0, sites: [] })

const POD: PodOptions = { stream: 0, members: 7, minDepth: 6, cruise: 4.5, mill: 1.3, stops: 4, breathEvery: 22, breathFor: 2.4, cruiseDepth: 2.6, leaps: 1.5, spyHops: 0.6 }
const SCHOOL: SchoolOptions = { stream: 0, schools: 4, fish: 40, minDepth: 5, above: 1.5, radius: 14, speed: 0.9, long: 2.2, wide: 1.6, tall: 1, prefer: ['reef', 'kelp'] }
const DWELL: DwellerOptions = { stream: 0, count: 5, minDepth: 5, maxDepth: 22, range: 9, speed: 0.35, cycle: 240, apart: 12, prefer: ['reef'] }
const SEEDS = [373048, 1, 4242, 90210]

describe('swim core: pods', () => {
  it.each(SEEDS)('seed %i: every pose is finite, in liquid water, between bed and surface except a planned leap or look', seed => {
    const sea = bowl(seed), plan = planPod(sea, POD)
    expect(plan.members.length).toBe(POD.members)
    expect(plan.path.period).toBeGreaterThan(60)
    const pose = newSwimPose()
    let leaps = 0, breaths = 0
    for (let m = 0; m < plan.members.length; m++) {
      for (let t = 0; t < plan.path.period * 1.1; t += 1.31) {
        podPose(plan, sea, m, 1000 + t, pose)
        for (const v of [pose.x, pose.y, pose.z, pose.yaw, pose.pitch, pose.roll, pose.speed, pose.spin]) expect(Number.isFinite(v)).toBe(true)
        const depth = sea.oceanDepthAt(pose.x, pose.z)
        expect(depth).toBeGreaterThan(0)
        expect(pose.y).toBeGreaterThanOrEqual(sea.sea - depth)
        if (pose.air > 0 || pose.upright > 0) { leaps++; expect(pose.y).toBeLessThan(sea.sea + 4) }
        else expect(pose.y).toBeLessThanOrEqual(sea.sea - SURFACE_CLEAR + 1e-9)
        if (pose.breath > 0.9) breaths++
      }
    }
    expect(leaps).toBeGreaterThan(0)
    expect(breaths).toBeGreaterThan(0)
  })

  it('two plans built apart give the same pose at the same second', () => {
    const a = planPod(bowl(4242), POD), b = planPod(bowl(4242), POD)
    const pa = newSwimPose(), pb = newSwimPose()
    for (let t = 5; t < 4000; t += 97.3) for (let m = 0; m < POD.members; m++) {
      expect(podPose(a, bowl(4242), m, t, pa)).toEqual(podPose(b, bowl(4242), m, t, pb))
    }
  })

  it('asking about one second twice changes nothing (a paused game holds its pose)', () => {
    const sea = bowl(1), plan = planPod(sea, POD)
    const first = { ...podPose(plan, sea, 2, 777.25, newSwimPose()) }
    podPose(plan, sea, 2, 900, newSwimPose())
    expect(podPose(plan, sea, 2, 777.25, newSwimPose())).toEqual(first)
  })

  it.each(SEEDS)('seed %i: no two members of a pod ever share the same water', seed => {
    // The first frames of the lagoon had one dolphin's beak through another's belly.
    const sea = bowl(seed), plan = planPod(sea, POD)
    const poses = plan.members.map(() => newSwimPose())
    let closest = Infinity, when = 0
    for (let t = 0; t < plan.path.period; t += 0.5) {
      for (let m = 0; m < poses.length; m++) podPose(plan, sea, m, t, poses[m])
      for (let a = 0; a < poses.length; a++) for (let b = a + 1; b < poses.length; b++) {
        const d = Math.hypot(poses[a].x - poses[b].x, poses[a].y - poses[b].y, poses[a].z - poses[b].z)
        if (d < closest) { closest = d; when = t }
      }
    }
    // Body centres stay further apart than a body is wide (about half a metre for a two metre animal).
    expect(closest, `closest at t=${when}`).toBeGreaterThan(0.8)
  })

  it('nobody teleports: a tenth of a second moves a member a small step, across the circuit seam too', () => {
    const sea = bowl(90210), plan = planPod(sea, POD)
    const pose = newSwimPose()
    for (let m = 0; m < plan.members.length; m++) {
      let px = NaN, py = NaN, pz = NaN
      for (let t = plan.path.period - 30; t < plan.path.period + 120; t += 0.1) {
        podPose(plan, sea, m, t, pose)
        if (Number.isFinite(px)) expect(Math.hypot(pose.x - px, pose.y - py, pose.z - pz)).toBeLessThan(2.5)
        px = pose.x; py = pose.y; pz = pose.z
      }
    }
  })

  it('breathing partners surface together and the strand of seaweed changes hands', () => {
    const sea = bowl(373048), plan = planPod(sea, POD)
    const groups = new Set(plan.members.map(m => m.group))
    expect(groups.size).toBeGreaterThan(1)
    for (const m of plan.members) expect(plan.members.filter(o => o.group === m.group).every(o => o.breathLag === m.breathLag)).toBe(true)
    let passes = 0
    for (let t = 0; t < plan.path.period; t += 1) {
      const pass = podPassAt(plan, t)
      if (pass) { passes++; expect(pass.from).not.toBe(pass.to) }
    }
    expect(passes).toBeGreaterThan(0)
  })

  it('a sea with no water has no pod, and asking after one is harmless', () => {
    const plan = planPod(dry(7), POD)
    expect(plan.members.length).toBe(0)
    const pose = newSwimPose()
    expect(podPose(plan, dry(7), 0, 10, pose)).toBe(pose)
    expect(planSchools(dry(7), SCHOOL).schools.length).toBe(0)
    expect(planDwellers(dry(7), DWELL).dwellers.length).toBe(0)
  })
})

describe('swim core: schools', () => {
  it.each(SEEDS)('seed %i: every fish is finite, over water, between bed and surface, near its school', seed => {
    const sea = bowl(seed), plan = planSchools(sea, SCHOOL)
    expect(plan.schools.length).toBeGreaterThan(0)
    const pose = newSwimPose()
    for (const school of plan.schools) {
      expect(school.fish.length).toBe(SCHOOL.fish)
      for (let t = 0; t < school.path.period * 1.2; t += 2.9) {
        let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
        for (let f = 0; f < school.fish.length; f++) {
          schoolFishPose(school, sea.sea, f, 500 + t, pose)
          for (const v of [pose.x, pose.y, pose.z, pose.yaw, pose.pitch, pose.roll]) expect(Number.isFinite(v)).toBe(true)
          const depth = sea.oceanDepthAt(pose.x, pose.z)
          expect(depth).toBeGreaterThan(0)
          expect(pose.y).toBeGreaterThan(sea.sea - depth)
          expect(pose.y).toBeLessThan(sea.sea)
          minX = Math.min(minX, pose.x); maxX = Math.max(maxX, pose.x); minZ = Math.min(minZ, pose.z); maxZ = Math.max(maxZ, pose.z)
        }
        // A loose shape, not a scatter: the whole school fits a box a few body-shapes across.
        expect(Math.hypot(maxX - minX, maxZ - minZ)).toBeLessThan(4 * (SCHOOL.long + SCHOOL.wide) + 6)
      }
    }
  })

  it('a school parts round a hull and is whole again once it has gone', () => {
    const sea = bowl(1), school = planSchools(sea, SCHOOL).schools[0]
    const pose = newSwimPose()
    schoolFishPose(school, sea.sea, 3, 60, pose)
    const hull = { x: pose.x + 0.2, y: pose.y, z: pose.z, radius: 2 }
    for (let f = 0; f < school.fish.length; f++) {
      schoolFishPose(school, sea.sea, f, 60, pose)
      const p = { x: pose.x, y: pose.y, z: pose.z }
      const was = Math.hypot(p.x - hull.x, p.y - hull.y, p.z - hull.z)
      partAround(p, [hull], 1.5)
      const now = Math.hypot(p.x - hull.x, p.y - hull.y, p.z - hull.z)
      expect(now).toBeGreaterThanOrEqual(was - 1e-9)
      if (was < hull.radius) expect(now).toBeGreaterThan(hull.radius)
      if (was >= hull.radius + 1.5) expect(p).toEqual({ x: pose.x, y: pose.y, z: pose.z })
      // Gone: nothing remembers the hull.
      const q = { x: pose.x, y: pose.y, z: pose.z }
      partAround(q, [], 1.5)
      expect(q).toEqual({ x: pose.x, y: pose.y, z: pose.z })
    }
  })

  it('a turn passes back through the school faster than the fish swim: fish further back turn a moment later', () => {
    const sea = bowl(4242), school = planSchools(sea, SCHOOL).schools[0]
    const lead = school.fish.reduce((best, f, i) => f.back < school.fish[best].back ? i : best, 0)
    const tail = school.fish.reduce((best, f, i) => f.back > school.fish[best].back ? i : best, 0)
    const a = newSwimPose(), b = newSwimPose()
    const lag = (school.fish[tail].back - school.fish[lead].back) / (TURN_WAVE * school.speed)
    let agree = 0, n = 0
    for (let t = 20; t < school.path.period; t += 3.1) {
      schoolFishPose(school, sea.sea, lead, t, a)
      schoolFishPose(school, sea.sea, tail, t + lag, b)
      if (a.hx * b.hx + a.hz * b.hz > 0.8) agree++
      n++
    }
    expect(agree / n).toBeGreaterThan(0.9)
  })
})

describe('swim core: bottom dwellers', () => {
  it.each(SEEDS)('seed %i: at home on the bed, out and back, never out of the water', seed => {
    const sea = bowl(seed), plan = planDwellers(sea, DWELL)
    expect(plan.dwellers.length).toBeGreaterThan(0)
    const pose = newSwimPose()
    for (const d of plan.dwellers) {
      let home = 0, out = 0
      for (let t = 0; t < d.cycle * 2; t += 0.9) {
        dwellerPose(d, sea, 0.5, t, pose)
        for (const v of [pose.x, pose.y, pose.z, pose.yaw, pose.pitch]) expect(Number.isFinite(v)).toBe(true)
        const depth = sea.oceanDepthAt(pose.x, pose.z)
        expect(depth).toBeGreaterThan(0)
        expect(pose.y).toBeGreaterThanOrEqual(sea.sea - depth)
        expect(pose.y).toBeLessThan(sea.sea)
        if (pose.mood === 'home') {
          home++
          expect(pose.x).toBe(d.x); expect(pose.z).toBe(d.z)
          expect(pose.away).toBe(0)
        } else out++
      }
      expect(home).toBeGreaterThan(0)
      expect(out).toBeGreaterThan(0)
    }
  })
})

describe('swim core: behaviour toward people', () => {
  const boat = (id: number, x: number, z: number, vx: number, vz: number, y = 12): WorldPerson => ({ id, x, y, z, vx, vy: 0, vz, radius: 2.5 })

  it('a pod joins a steady hull at the surface, rides a while, leaves, and rests', () => {
    const sea = bowl(1), plan = planPod(sea, POD)
    const ride = new BowRide(plan.seed)
    const c = { x: 0, z: 0 }
    let peak = 0, rodeAt = -1, leftAt = -1
    for (let t = 0; t < 140; t += 0.1) {
      podCentreAt(plan, t, c)
      // A hovercraft keeping station thirty metres off the pod, going steadily.
      ride.update(0.1, sea, c.x, c.z, [boat(5, c.x + 30, c.z, 6, 0)])
      peak = Math.max(peak, ride.weight)
      if (ride.rider === 5 && rodeAt < 0) rodeAt = t
      if (rodeAt >= 0 && ride.rider < 0 && leftAt < 0) leftAt = t
    }
    expect(peak).toBe(1)
    expect(rodeAt).toBeGreaterThanOrEqual(BOW_RIDE.steady - 0.2)
    expect(leftAt - rodeAt).toBeGreaterThanOrEqual(BOW_RIDE.rideMin - 0.2)
    expect(leftAt - rodeAt).toBeLessThanOrEqual(BOW_RIDE.rideMax + 0.2)
  })

  it('riders sit ahead of the bow, clear of the hull, in the water', () => {
    const sea = bowl(1), plan = planPod(sea, POD)
    const ride = new BowRide(plan.seed)
    const hull = boat(5, 20, 10, 6, 0)
    for (let i = 0; i < 200; i++) ride.update(0.1, sea, 0, 0, [hull])
    expect(ride.weight).toBe(1)
    const pose = newSwimPose()
    for (let m = 0; m < plan.members.length; m++) {
      podPose(plan, sea, m, 40, pose)
      pose.air = 0
      ride.apply(pose, sea, m, plan.members.length)
      expect(pose.x - hull.x).toBeGreaterThan(hull.radius!)
      expect(pose.y).toBeLessThan(sea.sea)
      expect(pose.y).toBeGreaterThan(sea.sea - sea.oceanDepthAt(pose.x, pose.z))
      expect(pose.hx).toBeCloseTo(1, 5)
    }
  })

  it('no pod rides a parked hull, a racing one, or one in the air; and nothing changes while no time passes', () => {
    const sea = bowl(1)
    for (const hull of [boat(1, 20, 0, 0, 0), boat(1, 20, 0, 40, 0), boat(1, 20, 0, 6, 0, 30)]) {
      const ride = new BowRide(9)
      for (let i = 0; i < 300; i++) ride.update(0.1, sea, 0, 0, [hull])
      expect(ride.weight).toBe(0)
      expect(ride.rider).toBe(-1)
    }
    const ride = new BowRide(9)
    for (let i = 0; i < 300; i++) ride.update(0, sea, 0, 0, [boat(1, 20, 0, 6, 0)])
    expect(ride.weight).toBe(0)
    const visit = new Visit(9, 0.5)
    for (let i = 0; i < 300; i++) visit.update(0, sea, 0, 0, [boat(1, 10, 0, 0, 0, 8)])
    expect(visit.weight).toBe(0)
  })

  it('a patient visitor gets a slow close pass that keeps its distance; an impatient one gets none', () => {
    const sea = bowl(1)
    const guest = boat(3, 10, 5, 0, 0, 6)
    const visit = new Visit(11, 0.5)
    for (let i = 0; i < 300; i++) visit.update(0.1, sea, 0, 0, [guest])
    expect(visit.guest).toBe(3)
    expect(visit.weight).toBe(1)
    const pose = newSwimPose()
    for (let t = 0; t < VISIT.lap; t += 1.3) {
      pose.x = 0; pose.y = 4; pose.z = 0
      visit.apply(pose, sea, t)
      const d = Math.hypot(pose.x - guest.x, pose.z - guest.z)
      expect(d).toBeGreaterThan(guest.radius! + VISIT.standOff)
      expect(d).toBeLessThan(guest.radius! + VISIT.standOff + 1.5)
      expect(pose.y).toBeLessThan(sea.sea)
    }
    const hurried = new Visit(11, 0.5)
    for (let i = 0; i < 300; i++) hurried.update(0.1, sea, 0, 0, [boat(3, 10, 5, 5, 0, 6)])
    expect(hurried.weight).toBe(0)
  })

  // A circle that crossed a shoal used to throw the animal back to its planned path in one frame
  // and onto the circle in another: 21 m in a frame for a turtle 18 m from a guest by a beach.
  it('a visit near a shelving shore never moves the animal faster than a brisk swim', () => {
    // The bed rises to the east: 2 m deep at x = 0, dry from x = 5.7.
    const sea: SwimSea = { seed: 1, size: SIZE, sea: 0, oceanDepthAt: x => Math.max(0, 2 - 0.35 * x), sites: [] }
    const dt = 1 / 60, brisk = 6 * dt
    // One guest parked where the circle would cross the beach, one drifting in toward it from deep water.
    for (const drift of [0, 0.3]) {
      const visit = new Visit(1234, 0.6), guest = boat(1, drift ? -8 : 0, 0, drift, 0, 2)
      guest.y = -0.5
      const pose = newSwimPose()
      let was: number[] | undefined, most = 0
      for (let i = 0; i < 60 * 60; i++) {
        guest.x += drift * dt
        pose.x = -12 + (drift ? -8 : 0); pose.y = -1.5; pose.z = 0
        visit.update(dt, sea, pose.x, pose.z, [guest])
        visit.apply(pose, sea, i * dt)
        if (was) expect(Math.hypot(pose.x - was[0], pose.y - was[1], pose.z - was[2])).toBeLessThan(brisk)
        was = [pose.x, pose.y, pose.z]
        most = Math.max(most, visit.weight)
      }
      // Parked on the shelf it is never visited; drifting in from the deep it is, until the room runs out.
      if (drift) { expect(most).toBeGreaterThan(0.5); expect(visit.weight).toBe(0) } else expect(most).toBe(0)
    }
  })

  // A dolphin standing up to look faced the nearest hull, worked out afresh each frame: a second
  // hull coming nearer than the first spun it round in one frame.
  it('a standing dolphin turns to a nearer hull at a brisk roll, never in one frame', () => {
    const dt = 1 / 60, rate = 2.2, facing = new Facing()
    const parked = boat(1, 30, 0, 0, 0), passing = boat(2, -70, 8, 12, 0)
    let was = NaN, snap = 0, wanted = NaN
    for (let i = 0; i < 600; i++) {
      passing.x += passing.vx! * dt
      const bearing = lookBearing(0, 0, SIZE, [parked, passing], 80, 0, 50)
      // What it is asked to face does jump when the passing hull becomes the nearer.
      if (!Number.isNaN(wanted)) snap = Math.max(snap, Math.abs(Math.atan2(Math.sin(bearing - wanted), Math.cos(bearing - wanted))))
      wanted = bearing
      const now = facing.toward(bearing, rate, dt)
      if (!Number.isNaN(was)) expect(Math.abs(now - was)).toBeLessThanOrEqual(rate * dt + 1e-9)
      was = now
    }
    expect(snap).toBeGreaterThan(1)
    // No time, no turn; and after a reset the next look starts on its target.
    expect(facing.toward(was + 1, rate, 0)).toBe(was)
    facing.reset()
    expect(facing.toward(0.5, rate, dt)).toBe(0.5)
  })

  it('crowding rises as a body closes in and is nothing far away', () => {
    expect(crowding(0, 0, SIZE, [boat(1, 50, 0, 0, 0)], 2, 8)).toBe(0)
    expect(crowding(0, 0, SIZE, [boat(1, 3, 0, 0, 0)], 2, 8)).toBe(1)
    const mid = crowding(0, 0, SIZE, [boat(1, 7.5, 0, 0, 0)], 2, 8)
    expect(mid).toBeGreaterThan(0); expect(mid).toBeLessThan(1)
  })
})
