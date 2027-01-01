/**
 * The Alpine sky (#863): what must stay true of every bird, whatever its circuit is tuned to.
 * A player would see a failure here as a bird flying through a hillside or a fir, snapping round
 * in the air, sitting beside its perch, or in a different place on another player's screen.
 */
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { terrainSnowHeight } from '../../src/world/terrain/alpineIce'
import { zoneTop, ZONE_ASPECT } from '../../src/world/terrain/elevationZones'
import { zoneSnowLine } from '../../src/world/terrain/elevationZonesShader'
import { faunaGround } from '../../src/world/terrain/faunaGround'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { LakeFloorScenery } from '../../src/world/terrain/LakeFloorScenery'
import { MarsRocks } from '../../src/world/terrain/MarsRocks'
import { DEFAULT_OUTCROP_RECIPES } from '../../src/world/terrain/outcropRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { evalTerrainSnowCover, SNOW_SURFACE_THRESHOLD } from '../../src/world/terrain/snowCover'
import { sampleGrid } from '../../src/world/terrain/surface'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { multiLakeFaunaFrame } from '../../src/world/creatures/worldFauna/species'
import { sharedTerrain } from './sharedTerrain'
import { SIERRA_WORLDS, WATER, sierraWorld } from './sierraWorlds'
import { ALPINE_CANOPY, ALPINE_SKY_CAST, birdPoseFrom, perchedGlance, planAlpineSky } from '../../src/world/creatures/skyFauna/alpineSky'
import { MODE_PERCH, MODE_ROLL, MODE_SOAR, SEAT, requiredClearance, type FlightWorld } from '../../src/world/creatures/flight/plan'
import { BANK_RATE, flightPose, newFlightPose } from '../../src/world/creatures/flight/pose'
import { CAST, hasCast } from '../../src/world/creatures/cast'

function skyWorld(seed: number, revision: number) {
  const w = sierraWorld(seed, revision)
  const { grassy, stillWater } = faunaGround(w.sampler, WATER)
  const world: FlightWorld = { seed, canopy: ALPINE_CANOPY, ground: w.ground, water: stillWater, grassy, clear: w.world.clear }
  return { ...w, flight: world, home: w.frame.lake.centre }
}

function currentSierra(seed: number) {
  const alpine = planetById('alpine')!
  const terrain = sharedTerrain(seed, settingsForRecipe({
    ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS },
  }), { sealed: true })
  const sampler = new HeightSampler(terrain), trees = forestOccupancy(terrain)
  const ground = (x: number, z: number) => sampler.heightAt(x, z)
  const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
  const home = multiLakeFaunaFrame(terrain, sampler).lake.centre
  return { terrain, sampler, ground, clear, home }
}

/**
 * One more valley for the flight check (#863): on seed 7 revision 1 an eagle's seat stood at the foot of a 390 m wall,
 * and its spiral home, lifted over the wall, left it 250 m over the seat a second before it sat.
 */
const FLIGHT_WORLDS: [number, number][] = [...SIERRA_WORLDS, [7, 1]]

const folded = { spread: 0, flex: 0, tuck: 0, flap: 0, dihedral: 0, tail: 0, tailTwist: 0, tailPitch: 0, headYaw: 0, headPitch: 0, legs: 0, grip: 0, level: 0, stride: 0, beak: 0 }

describe('creatures-sky', () => {
  it('keeps the raven looking and steering the same way as a full roll ends', () => {
    const flight = newFlightPose()
    flight.perched = 0
    for (const bank of [-1.15, -.4, 0, .4, 1.15]) {
      flight.roll = bank + 2 * Math.PI
      const before = birdPoseFrom(flight, 0, 3, .1, .5, { ...folded })
      flight.roll = bank
      const after = birdPoseFrom(flight, 0, 3, .1, .5, { ...folded })
      expect(before.headYaw).toBeCloseTo(after.headYaw, 12)
      expect(before.tailTwist).toBeCloseTo(after.tailTwist, 12)
    }
  })

  it('answers a parked visitor in turn, then looks away without moving the body', () => {
    const starts = new Set<number>()
    for (const [index, kind] of ALPINE_SKY_CAST.entries()) {
      const glance = perchedGlance(kind, index)
      const resting = { ...folded, grip: 1, headYaw: -.2 }
      function at(t: number, distance: number, grip = 1) {
        const pose = { ...resting, grip }
        glance.look(pose, t, distance, .5)
        return pose
      }
      expect(at(0, glance.notices + 1)).toEqual(resting)
      expect(at(1, 6, 0)).toEqual({ ...resting, grip: 0 })
      let first = -1, strongest = resting.headYaw
      for (let frame = 0; frame <= 180; frame++) {
        const pose = at(2 + frame / 30, 6)
        if (pose.headYaw > resting.headYaw && first < 0) first = frame
        strongest = Math.max(strongest, pose.headYaw)
        expect({ ...pose, headYaw: resting.headYaw }).toEqual(resting)
      }
      expect(first).toBeGreaterThan(0)
      expect(starts.has(first)).toBe(false)
      starts.add(first)
      expect(strongest).toBeCloseTo(resting.headYaw + (.5 - resting.headYaw) * kind.interest)
      expect(at(10, 6)).toEqual(resting)
      at(11, glance.notices + 1)
      at(12, 6)
      expect(at(12 + first / 30 + .65, 6).headYaw).toBeGreaterThan(resting.headYaw)
    }
  })

  it.each([[777, 0], [90210, 1]])('turns smoothly at every takeoff, hover and landing on seed %i revision %i', (seed, revision) => {
    // One circuit covers every bend, launch and landing at any hour. The
    // 4.5 rad/s cap keeps even a turn in flight below 1.2 rad per quarter second.
    const { flight, home, terrain } = skyWorld(seed, revision)
    const { paths } = planAlpineSky(flight, home, terrain)
    const pose = newFlightPose(), leader = newFlightPose()
    for (const [index, path] of paths.entries()) {
      for (let i = 0; i < path.knots.length - 1; i++) {
        const a = path.knots[i], b = path.knots[i + 1]
        const frames = Math.ceil((b.t - a.t) * 30)
        const step = (b.t - a.t) / frames
        let yaw = flightPose(path, a.t - path.phase, pose).yaw, pitch = pose.pitch
        for (let j = 1; j <= frames; j++) {
          const t = a.t + step * j
          flightPose(path, t - path.phase, pose)
          const d = pose.yaw - yaw
          if (!(Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) <= 4.5 * step + 1e-8)) {
            throw Error(`${ALPINE_SKY_CAST[index].name} yaw at ${t}`)
          }
          if (!(Math.abs(pose.pitch - pitch) <= 4.5 * step + 1e-8)) {
            throw Error(`${ALPINE_SKY_CAST[index].name} pitch at ${t}`)
          }
          pitch = pose.pitch
          // Drawing alongside must not turn a companion across the lead's path.
          if (path.follow && !a.still && !b.still && j === Math.ceil(frames / 2)) {
            const other = path.follow.lead
            const angle = flightPose(other, t - other.phase, leader).yaw - pose.yaw
            expect(Math.atan2(Math.sin(angle), Math.cos(angle))).toBeCloseTo(0, 8)
          }
          yaw = pose.yaw
        }
      }
    }
  })

  it.each(FLIGHT_WORLDS)('flies every bird clear of ground and canopy over Sierra seed %i, revision %i', (seed, revision) => {
    const { flight, home, ground, terrain } = skyWorld(seed, revision)
    const plan = planAlpineSky(flight, home, terrain)
    expect(plan.paths).toHaveLength(ALPINE_SKY_CAST.length)
    expect(plan.thermals.length).toBeGreaterThan(0)
    const pose = newFlightPose(), before = newFlightPose()
    const bird = { ...folded }
    plan.paths.forEach((path, index) => {
      const name = ALPINE_SKY_CAST[index].name
      const style = ALPINE_SKY_CAST[index].spec.style
      const soaring = (style === 'eagle' || style === 'raven') && !plan.perches.some(p => p.watch?.style === style)
      if (soaring) {
        expect(path.period, name).toBeGreaterThan(0)
        expect(path.perches, name).toHaveLength(0)
        expect(path.knots.every(k => k.mode === MODE_SOAR), name).toBe(true)
      } else {
        expect(path.period, name).toBeGreaterThan(60)
        expect(path.perches.length, name).toBeGreaterThan(0)
      }
      // The two eagles can both project into the picture while the ridge
      // hides the mate. Check the actual feet from the lead's viewing spot.
      for (const [i, k] of path.knots.entries()) {
        if (k.mode !== MODE_PERCH) continue
        const lead = path.follow?.lead ?? path, seat = lead.knots[i]
        const view = lead.perches.find(p => p.x === seat.x && p.z === seat.z)?.watch
        if (!view) continue
        const ex = seat.x + 30 * view.fx, ez = seat.z + 30 * view.fz, ey = ground(ex, ez) + 1.63
        for (let n = 1; n < 300; n++) {
          const t = n / 300
          if (ground(k.x + t * (ex - k.x), k.z + t * (ez - k.z)) > k.y + t * (ey - k.y) + 1e-6) {
            throw Error(`${name} hidden behind the ridge on seed ${seed}`)
          }
        }
      }
      // Sample the frame around each knot, including the loop seam. A short
      // step must obey the same bank rate as a full frame, even during a spin.
      const dt = 1 / (30 * 16)
      for (const edge of path.knots.slice(0, -1)) {
        const knotTime = edge.t - path.phase
        flightPose(path, knotTime - 1e-6, before)
        flightPose(path, knotTime + 1e-6, pose)
        const d = pose.roll - before.roll
        if (!(Math.abs(Math.atan2(Math.sin(d), Math.cos(d))) < 1e-4)) {
          throw Error(`${name} bank discontinuity at ${edge.t} on seed ${seed}, revision ${revision}`)
        }
        let last = 0
        for (let j = -8; j <= 8; j++) {
          const t = edge.t + j * dt
          flightPose(path, t - path.phase, pose)
          const a = path.knots[pose.knot], b = path.knots[pose.knot + 1]
          let bank = pose.roll
          if (b.mode === MODE_ROLL) {
            const s = ((t < 0 ? t + path.period : t) - a.t) / (b.t - a.t)
            bank -= 2 * Math.PI * s * s * (3 - 2 * s)
          }
          if (j > -8 && Math.abs(bank - last) > BANK_RATE * dt + 1e-8) {
            throw Error(`${name} snapped at ${t} on seed ${seed}, revision ${revision}`)
          }
          last = bank
        }
      }
      let flew = false, sat = false
      const step = .25
      flightPose(path, -path.phase, before)
      for (let t = step; t <= path.period; t += step) {
        flightPose(path, t - path.phase, pose)
        if (![pose.x, pose.y, pose.z, pose.yaw, pose.pitch, pose.roll, pose.speed].every(Number.isFinite)) throw Error(`${name} nonfinite pose at ${t}`)
        const surface = Math.max(ground(pose.x, pose.z), flight.water!(pose.x, pose.z))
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
        if (!Object.values(b).every(Number.isFinite)) throw Error(`${name} nonfinite skeleton at ${t}`)
        Object.assign(before, pose)
      }
      expect(flew, name).toBe(true)
      expect(sat, `${name} lands only with a seat`).toBe(!soaring)
    })
  })

  it('gives both eagles and all three ravens a place to rest on public Alpine', () => {
    const seed = canonicalSeed('alpine')
    const { terrain, sampler, ground, clear: treeless, home } = currentSierra(seed)
    const { grassy, stillWater } = faunaGround(sampler, WATER)
    // Use the game's full crag footprints. The smaller discs a vehicle
    // steers round can leave a seat inside the overhang.
    const scene = new Scene(), camera = new PerspectiveCamera()
    const world = { createCollider: () => ({ isValid: () => false }), removeCollider() {} } as unknown as import('@dimforge/rapier3d-compat').World
    const rocks = new MarsRocks(scene, world, sampler, camera, true)
    const cliffs = new TerrainOutcroppings(scene, world, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
    const lake = new LakeFloorScenery(scene, world, sampler, camera)
    try {
      const solids = new SceneryOccupancy(terrain.size)
      for (const system of [rocks, cliffs, lake]) for (const { x, z, radius } of system.obstacles()) {
        solids.register({ x, z, radius, category: 'rock', clearance: 0 })
      }
      const clear = (x: number, z: number, r: number) => treeless(x, z, r) && !solids.overlaps(x, z, r)
      const bare = (x: number, z: number, r: number) => clear(x, z, r) && !cliffs.drawnOver(x, z, r)
      const plan = planAlpineSky({ seed, canopy: ALPINE_CANOPY, ground, water: stillWater, grassy, clear, bare }, home, terrain)
      for (const [i, kind] of ALPINE_SKY_CAST.entries()) {
        if (kind.spec.style !== 'eagle' && kind.spec.style !== 'raven') continue
        const path = plan.paths[i]
        expect(path.perches.length, kind.name).toBeGreaterThan(0)
        expect(path.knots.some((k, j) => k.mode === MODE_PERCH && path.knots[j + 1]?.mode === MODE_PERCH), kind.name).toBe(true)
      }
    } finally {
      lake.dispose()
      cliffs.dispose()
      rocks.dispose()
    }
  })

  it('keeps every seat and flight knot when one visitor sees snow on the other’s meadow', () => {
    const seed = 90210
    const { terrain, sampler, ground, clear, home } = currentSierra(seed)
    const top = zoneTop(terrain), normal = { x: 0, y: 1, z: 0 }
    function snowy(x: number, z: number) {
      const y = sampler.heightAndNormalAt(x, z, normal)
      return evalTerrainSnowCover({
        x, y, z, nx: normal.x, ny: normal.y, nz: normal.z, seamShiftX: 0, seamShiftZ: 0,
        look: terrain.settings.look, snowHeight: terrainSnowHeight(terrain), summit: terrain.layout.summitHeight,
        zoneTop: top, alpineAscent: true, alpineRelief: 4, alpineRev: 2, blendWidth: .6,
        cavity: 0, roadDist: sampleGrid(terrain, terrain.roadDist, x, z), useF16: shaderF16Enabled.value,
        zoneSnowOn: 1, zoneSnowLine: zoneSnowLine.value, zoneSnowSoftness: .07, zoneSnowAspect: ZONE_ASPECT,
        zoneSnowHold: .45, zoneWindScour: .75,
      }) >= SNOW_SURFACE_THRESHOLD
    }

    const saved = [qualityProfile, shaderF16Enabled, zoneSnowLine].map(p => [p.def.id, p.value] as const)
    try {
      let patch: { x: number; z: number } | undefined
      let reference: ReturnType<typeof planAlpineSky> | undefined
      for (const profile of [2, 1]) for (const line of [.2, 1]) {
        params.set(qualityProfile.def.id, profile)
        params.set(shaderF16Enabled.def.id, profile === 1)
        params.set(zoneSnowLine.def.id, line)
        const { grassy, stillWater } = faunaGround(sampler, WATER)
        const half = terrain.size / 2
        for (let z = -half; !patch && z < half; z += 16) for (let x = -half; x < half; x += 16) {
          if (ground(x, z) > .3 * top && grassy(x, z) && snowy(x, z) && normal.y > .95) {
            patch = { x, z }
            break
          }
        }
        if (!patch) throw Error('The test world needs snow on a meadow')
        expect(snowy(patch.x, patch.z)).toBe(line === .2)
        expect(grassy(patch.x, patch.z)).toBe(true)
        const plan = planAlpineSky({ seed, canopy: ALPINE_CANOPY, ground, water: stillWater, grassy, clear }, home, terrain)
        reference ??= plan
        expect(plan.perches).toEqual(reference.perches)
        for (const [i, path] of plan.paths.entries()) {
          expect(path.perches).toEqual(reference.paths[i].perches)
          expect(path.knots).toEqual(reference.paths[i].knots)
          expect(path.phase).toBe(reference.paths[i].phase)
        }
      }
    } finally {
      for (const [key, value] of saved) params.set(key, value)
    }
  })

  it.each(SIERRA_WORLDS.filter((_, i) => i % 2 === 1))('gives two clients the same birds in the same places, seed %i revision %i', (seed, revision) => {
    const a = skyWorld(seed, revision), b = skyWorld(seed, revision)
    const one = planAlpineSky(a.flight, a.home, a.terrain), two = planAlpineSky(b.flight, b.home, b.terrain)
    expect(two.perches).toEqual(one.perches)
    const p = newFlightPose(), q = newFlightPose()
    one.paths.forEach((path, i) => {
      expect(two.paths[i].knots).toEqual(path.knots)
      expect(two.paths[i].period).toBe(path.period)
      for (const t of [0, 13.37, 211.5, 9000.25, 86400.125]) {
        flightPose(path, t, p)
        flightPose(two.paths[i], t, q)
        expect([q.x, q.y, q.z, q.yaw, q.roll]).toEqual([p.x, p.y, p.z, p.yaw, p.roll])
      }
    })
  })

  it.each(SIERRA_WORLDS)('seats every bird on top of its rock, with none of the hill or a crag over it, seed %i revision %i', (seed, revision) => {
    const { flight, home, ground, terrain } = skyWorld(seed, revision)
    // The far half of the valley is one long crag here: `clear`, which a walking animal goes by, does not know it.
    const plan = planAlpineSky({ ...flight, bare: (x, z, r) => x - r > home.x && flight.clear!(x, z, r) }, home, terrain)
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
    const { flight, home, terrain } = skyWorld(seed, revision)
    const plan = planAlpineSky(flight, home, terrain), owner = new Map<object, string>()
    plan.paths.forEach((path, i) => {
      const kind = ALPINE_SKY_CAST[i].spec.style
      for (const perch of path.perches) expect(owner.get(perch) ?? kind, `the seat at ${perch.x}, ${perch.z}`).toBe(kind), owner.set(perch, kind)
    })
  })

  it('keeps the eagles soaring when all the summits have something overhead', () => {
    const { flight, home, terrain } = skyWorld(90210, 1)
    const plan = planAlpineSky({ ...flight, bare: (_x, _z, radius) => radius < 6 }, home, terrain)
    for (const path of plan.paths.slice(0, 2)) {
      expect(path.perches).toHaveLength(0)
      expect(path.knots.some(k => k.mode === MODE_PERCH)).toBe(false)
      const a = flightPose(path, -path.phase - .001, newFlightPose())
      const b = flightPose(path, -path.phase + .001, newFlightPose())
      expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeLessThan(.1)
      expect(Math.min(a.speed, b.speed)).toBeGreaterThan(1)
      expect(Math.abs(a.roll - b.roll)).toBeLessThan(BANK_RATE * .002)
    }
  })

  it('gives each raven its own seat and bearing on an open ridge', () => {
    const { flight, home, terrain } = skyWorld(373048, 1)
    const plan = planAlpineSky({ ...flight, grassy: () => false }, home, terrain)
    const ravens = plan.paths.slice(4)
    expect(ravens[0].perches.length).toBeGreaterThan(0)
    for (const [i, a] of ravens[0].knots.entries()) {
      if (a.mode !== MODE_PERCH || ravens[0].knots[i + 1]?.mode !== MODE_PERCH) continue
      const t = a.t + 6 - ravens[0].phase
      const group = ravens.map(path => flightPose(path, t, newFlightPose()))
      for (const [j, bird] of group.entries()) {
        expect(bird.y).toBeCloseTo(flight.ground(bird.x, bird.z), 4)
        for (const other of group.slice(0, j)) {
          const apart = Math.hypot(other.x - bird.x, other.z - bird.z)
          expect(apart).toBeGreaterThanOrEqual(1.5)
          expect(apart).toBeLessThanOrEqual(3)
          expect(Math.cos(other.yaw - bird.yaw)).toBeLessThan(.95)
        }
      }
    }
  })

  it('keeps the eagle pair together and the ravens in a gang', () => {
    const { flight, home, terrain } = skyWorld(373048, 1)
    const plan = planAlpineSky(flight, home, terrain)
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

  it('flies a companion by its lead and its own seats alone, so its own knots need no lifting', () => {
    // A companion's knots are left as laid beside its lead (plan.ts planFlight). That is safe only while where it
    // flies never reads their heights off its seats: raise every one of them and not one pose may move.
    const { flight, home, terrain } = skyWorld(373048, 1)
    const plan = planAlpineSky(flight, home, terrain)
    const pose = newFlightPose(), step = .25
    const fields = ['x', 'y', 'z', 'yaw', 'pitch', 'roll', 'speed', 'perched', 'spread', 'flex', 'tuck', 'flapping', 'tail', 'legs', 'level'] as const
    const sample = (path: (typeof plan.paths)[number]) => {
      const out: number[] = []
      for (let t = 0; t <= path.period; t += step) {
        flightPose(path, t - path.phase, pose)
        for (const f of fields) out.push(pose[f])
      }
      return out
    }
    let companions = 0
    for (const [i, path] of plan.paths.entries()) {
      if (!path.follow) continue
      companions++
      const before = sample(path)
      const kept = path.knots.map(k => k.y)
      for (const k of path.knots) if (k.mode !== MODE_PERCH) k.y += 40
      const after = sample(path)
      path.knots.forEach((k, j) => { k.y = kept[j] })
      expect(after, ALPINE_SKY_CAST[i].name).toEqual(before)
    }
    expect(companions).toBeGreaterThan(0)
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
