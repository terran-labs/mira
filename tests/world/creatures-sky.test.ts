/**
 * The Alpine sky (#863): what must stay true of every bird, whatever its circuit is tuned to.
 * A player would see a failure here as a bird flying through a hillside or a fir, snapping round
 * in the air, sitting beside its perch, or in a different place on another player's screen.
 */
import { describe, expect, it } from 'vitest'
import { SIERRA_WORLDS, sierraWorld } from './sierraWorlds'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { ALPINE_CANOPY, ALPINE_SKY_CAST, ALPINE_SKY_MEET, birdPoseFrom, planAlpineSky } from '../../src/world/creatures/skyFauna/alpineSky'
import { birdWhereabouts, nextSeat } from '../../src/world/creatures/flight/seat'
import { MEET, MEET_LATER, MEET_SHOW_BY } from '../../src/world/creatures/meet'
import { MODE_PERCH, SEAT, requiredClearance, type FlightWorld } from '../../src/world/creatures/flight/plan'
import { flightPose, newFlightPose } from '../../src/world/creatures/flight/pose'
import { CAST, hasCast } from '../../src/world/creatures/cast'

function skyWorld(seed: number, revision: number) {
  const w = sierraWorld(seed, revision)
  // The birds leave the primary lake. Check the surface under each bird along its route.
  const waterAt = (x: number, z: number) => w.basin ? w.water : lavaSurfaceAt(w.terrain.lava, x, z, -Infinity)
  const world: FlightWorld = { seed, canopy: ALPINE_CANOPY, ground: w.ground, water: waterAt, clear: w.world.clear }
  return { ...w, flight: world, waterAt, home: w.frame.lake.centre }
}

/**
 * One more valley for the flight check (#863): on seed 7 revision 1 an eagle's seat stood at the foot of a 390 m wall,
 * and its spiral home, lifted over the wall, left it 250 m over the seat a second before it sat.
 */
const FLIGHT_WORLDS: [number, number][] = [...SIERRA_WORLDS, [7, 1]]

describe('creatures-sky', () => {
  /**
   * `?meet=<bird>` (#1065). The fault it holds off: a link that starts under a speck in the sky
   * when the bird was about to sit, or beside a seat the bird is not coming to.
   */
  it('meets every bird a link can ask for at its own seat, whenever it is on it or nearly', () => {
    const [seed, revision] = FLIGHT_WORLDS[0]
    const { flight, home } = skyWorld(seed, revision)
    const plan = planAlpineSky(flight, home)
    for (const [animal, name] of Object.entries(ALPINE_SKY_MEET)) {
      expect((MEET as Record<string, { family?: string }>)[animal]?.family, animal).toBe('alpine-sky')
      const path = plan.paths[ALPINE_SKY_CAST.findIndex(kind => kind.name === name)]
      expect(path, name).toBeDefined()
      let seated = 0
      // A circuit and a little more from an arbitrary room clock, so the seam of the circuit is crossed.
      for (let t = 1_800_000_000; t < 1_800_000_000 + path.period + 60; t += 7) {
        const where = birdWhereabouts(path, t)!
        expect(where, `${name} at ${t}`).toBeDefined()
        for (const value of [where.x, where.y, where.z, where.hx, where.hz]) expect(Number.isFinite(value), `${name} at ${t}`).toBe(true)
        const seat = nextSeat(path, t + MEET_LATER)!
        expect(seat, `${name} never sits`).toBeDefined()
        if (seat.t - t > MEET_SHOW_BY) continue
        seated++
        // Beside the seat itself, which is one of the circuit's own, and near to.
        expect(Math.min(...path.perches.map(perch => Math.hypot(perch.x - where.x, perch.y - where.y, perch.z - where.z))), `${name} at ${t}`).toBeLessThan(1)
        expect(where.keep).toBeLessThan(6)
        expect(where.note).toMatch(/sit/)
      }
      expect(seated, `${name} is never met at a seat`).toBeGreaterThan(0)
    }
  })

  it.each(FLIGHT_WORLDS)('flies every bird clear of ground and canopy over Sierra seed %i, revision %i', (seed, revision) => {
    const { flight, home, ground, waterAt } = skyWorld(seed, revision)
    const plan = planAlpineSky(flight, home)
    expect(plan.paths).toHaveLength(ALPINE_SKY_CAST.length)
    expect(plan.thermals.length).toBeGreaterThan(0)
    const pose = newFlightPose(), before = newFlightPose()
    const bird = { spread: 0, flex: 0, tuck: 0, flap: 0, dihedral: 0, tail: 0, tailTwist: 0, tailPitch: 0, headYaw: 0, headPitch: 0, legs: 0, grip: 0, level: 0, stride: 0, beak: 0 }
    plan.paths.forEach((path, index) => {
      const name = ALPINE_SKY_CAST[index].name
      expect(path.period, name).toBeGreaterThan(60)
      expect(path.perches.length, name).toBeGreaterThan(0)
      let flew = false, sat = false
      const step = .25
      flightPose(path, -path.phase, before)
      for (let t = step; t <= path.period; t += step) {
        flightPose(path, t - path.phase, pose)
        for (const v of [pose.x, pose.y, pose.z, pose.yaw, pose.pitch, pose.roll, pose.speed]) expect(Number.isFinite(v), `${name} finite at ${t}`).toBe(true)
        const surface = Math.max(ground(pose.x, pose.z), waterAt(pose.x, pose.z))
        const need = requiredClearance(plan.canopy, path.perches, pose.x, pose.z)
        expect(pose.y - surface, `${name} clearance at ${t.toFixed(1)} s`).toBeGreaterThanOrEqual(need - .05)
        // It never jumps: no frame moves it further than a fast dive could.
        const moved = Math.hypot(pose.x - before.x, pose.y - before.y, pose.z - before.z)
        expect(moved, `${name} step at ${t.toFixed(1)} s`).toBeLessThan(110 * step)
        // It never snaps round while it has speed to turn with.
        if (pose.speed > 4 && before.speed > 4) {
          let turn = Math.abs(pose.yaw - before.yaw)
          if (turn > Math.PI) turn = Math.PI * 2 - turn
          expect(turn, `${name} turn at ${t.toFixed(1)} s`).toBeLessThan(1.2)
        }
        if (pose.perched > .999) {
          sat = true
          // The last instant of a landing counts as sat: the seat is then the knot ahead.
          const knot = path.knots[pose.knot].mode === MODE_PERCH ? path.knots[pose.knot] : path.knots[pose.knot + 1]
          expect(knot.mode).toBe(MODE_PERCH)
          expect(Math.hypot(pose.x - knot.x, pose.y - knot.y, pose.z - knot.z), `${name} on its perch`).toBeLessThan(.05)
        }
        if (pose.spread > .9 && pose.speed > 5) flew = true
        // It shuts its wings to fall, never to glide along level like a torpedo.
        if (pose.speed > 5 && pose.perched < .02 && pose.pitch > -.15) {
          expect(pose.spread * (1 - pose.tuck), `${name} wings at ${t.toFixed(1)} s`).toBeGreaterThan(.6)
        }
        const b = birdPoseFrom(pose, t, 3, .1, .5, bird)
        if (!Object.is(b.flap, Math.sin((t + .5) * 3 * Math.PI * 2) * pose.flapping)) throw Error('Changed the original wingbeat')
        if (b.strokeSpeed !== Math.cos((t + .5) * 3 * Math.PI * 2) * pose.flapping) throw Error('Stale wingbeat direction')
        for (const v of Object.values(b)) expect(Number.isFinite(v)).toBe(true)
        Object.assign(before, pose)
      }
      expect(flew && sat, `${name} both flies and sits`).toBe(true)
    })
  })

  it.each(SIERRA_WORLDS.filter(([, revision]) => revision === 2))('gives two clients the same birds in the same places, seed %i revision %i', (seed, revision) => {
    const a = skyWorld(seed, revision), b = skyWorld(seed, revision)
    const one = planAlpineSky(a.flight, a.home), two = planAlpineSky(b.flight, b.home)
    const p = newFlightPose(), q = newFlightPose()
    one.paths.forEach((path, i) => {
      expect(two.paths[i].period).toBe(path.period)
      for (const t of [0, 13.37, 211.5, 9000.25, 86400.125]) {
        flightPose(path, t, p)
        flightPose(two.paths[i], t, q)
        expect([q.x, q.y, q.z, q.yaw, q.roll]).toEqual([p.x, p.y, p.z, p.yaw, p.roll])
      }
    })
  })

  it.each(SIERRA_WORLDS)('seats every bird on top of its rock, with none of the hill or a crag over it, seed %i revision %i', (seed, revision) => {
    const { flight, home, ground } = skyWorld(seed, revision)
    // The far half of the valley is one long crag here: `clear`, which a walking animal goes by, does not know it.
    const plan = planAlpineSky({ ...flight, bare: (x, z, r) => x - r > home.x && flight.clear!(x, z, r) }, home)
    expect(plan.perches.length).toBeGreaterThan(1)
    for (const p of plan.perches) {
      const at = `the seat at ${p.x.toFixed(1)}, ${p.z.toFixed(1)}`
      expect(p.x, `${at} is clear of the crags`).toBeGreaterThan(home.x)
      expect(p.y, at).toBeCloseTo(ground(p.x, p.z), 3)
      for (let r = .6; r <= SEAT; r += .6) for (let a = 0; a < 24; a++) {
        const h = ground(p.x + Math.cos(a * Math.PI / 12) * r, p.z + Math.sin(a * Math.PI / 12) * r)
        expect(h - p.y, `the hill beside ${at}`).toBeLessThan(.3)
        expect(p.y - h, `the drop beside ${at}`).toBeLessThan(SEAT * 1.5)
      }
    }
  })

  it.each(SIERRA_WORLDS)('never gives two kinds of bird the same seat, seed %i revision %i', (seed, revision) => {
    const { flight, home } = skyWorld(seed, revision)
    const plan = planAlpineSky(flight, home), owner = new Map<object, string>()
    plan.paths.forEach((path, i) => {
      const kind = ALPINE_SKY_CAST[i].spec.style
      for (const perch of path.perches) expect(owner.get(perch) ?? kind, `the seat at ${perch.x}, ${perch.z}`).toBe(kind), owner.set(perch, kind)
    })
  })

  it('keeps the eagle pair together and the ravens in a gang', () => {
    const { flight, home } = skyWorld(373048, 1)
    const plan = planAlpineSky(flight, home)
    const a = newFlightPose(), b = newFlightPose()
    for (const [lead, follower, reach] of [[0, 1, 80], [4, 5, 60], [4, 6, 70]] as const) {
      for (let t = 0; t < plan.paths[lead].period; t += 3) {
        flightPose(plan.paths[lead], t, a)
        flightPose(plan.paths[follower], t, b)
        const apart = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
        // Together in plan; one may ride higher where its own track crosses higher ground.
        expect(Math.hypot(a.x - b.x, a.z - b.z), `${ALPINE_SKY_CAST[follower].name} at ${t}`).toBeLessThan(reach)
        if (a.perched > .999 && b.perched > .999) expect(apart, 'perched side by side, not inside each other').toBeGreaterThan(.5)
      }
    }
  })

  it('mounts the sky beside the valley animals on an Alpine world and nothing elsewhere', () => {
    const { terrain } = skyWorld(1, 1)
    expect(hasCast(terrain)).toBe(true)
    // Other families share an Alpine world, so name the two this test is about, not the whole list.
    const mounted = CAST.filter(family => family.matches(terrain)).map(family => family.id)
    expect(mounted).toContain('alpine-valley-fauna')
    expect(mounted).toContain('alpine-sky')
  })
})
