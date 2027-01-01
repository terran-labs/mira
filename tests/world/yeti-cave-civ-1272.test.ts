/**
 * Issue #1272: Cave-dwelling Yeti civilization invariants.
 *
 * Verifies across public Glacial (`ice.526290`) and multiple procedural Glacial seeds:
 *  1. Yeti civilization reliably anchors to the largest dry Glacial cave opening on the planet.
 *  2. The home cave is enlarged into a spacious vaulted hall with a solid drivable floor and
 *     an unobstructed Cyber Leviathan clear lane straight through the hall.
 *  3. A natural rock convection chimney opens cleanly through the rock ceiling and exterior snow
 *     ridge directly above the interior central hearth, admitting real sky light (`skyAccessAt`).
 *  4. The interior Yeti village places grounded huts + carved lantern posts clear of the drive
 *     lane and central hearth, within a strict 3-draw-call / 0-extra-light / 0-texture GPU budget.
 *  5. Active indoor Yeti residents inhabit the cavern hall with grounded, finite poses alongside
 *     the outdoor welcome camp.
 */
import { drivableReach, reachable } from '../../src/world/creatures/glacialFauna/yetiVista'
import { MAX_ROOM_PLAYERS } from '../../shared/protocol'
import { wrapDistance } from '../../shared/wrap'
import { meetCampApproach, campArrivalSlots, type MeetGround } from '../../src/world/creatures/meet'
import { yetiHallAccess } from '../../src/world/yetiCamp/cave/access'
import * as THREE from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { groundRoseOver, safeResumePosition, type ResumeSnapshot } from '../../src/core/resume'
import { reseatPosition } from '../../src/core/worldEntry'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { LEVIATHAN_ENVELOPE } from '../../src/world/architecture/grammar'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { wildlifeHorn } from '../../src/world/creatureSounds'
import { entry, lodge } from '../../src/world/yetiCamp/cave/layout'
import { yeti, yetiLookAtRest } from '../../src/world/creatures/glacialFauna/yeti'
import { YETI_FAMILY } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'
import { joint, materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { trunkHeight } from '../../src/world/creatures/rig'
import { planCaveVillagers } from '../../src/world/creatures/glacialFauna/caveVillagers'
import { newCreaturePose } from '../../src/world/creatures/pose'
import { surveyResidents, yetiHome } from '../../src/world/creatures/glacialFauna/habitat'
import { planResidents } from '../../src/world/creatures/glacialFauna/residents'
import { YETI_HOME_RADIUS, YETI_MAX_SLOPE, yetiGroup } from '../../src/world/creatures/glacialFauna/yetiSpecies'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import {
  CLEAR_LANE_HALF, CLEAR_LANE_TOP, FLOOR_LIFT,
  centreline, floorAt, rockField, toLocal, toWorld,
} from '../../src/world/terrain/caves/cavernShape'
import { shapeYetiVault } from '../../src/world/terrain/caves/yetiVault'
import { caveRockGeometry } from '../../src/world/terrain/caves/rockMaterial'
import { nearVoxel } from '../../src/world/terrain/caves/Caverns'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { applyRealHoleOpenings, realHoleSkinFor, supportBelowAt, surfaceField } from '../../src/world/terrain/caves/realHoles'
import { buildAccessGrid, skyAccessAt } from '../../src/world/terrain/caves/skyAccess'
import {
  YETI_HALL_MIN_HEIGHT, YETI_HALL_MIN_RADIUS,
  cavernOpeningArea, findYetiHomeCavern, isDryGlacialHomeCandidate,
} from '../../src/world/terrain/caves/yetiHomeCave'
import { createTerrainColliders } from '../../src/world/terrain/collider'
import { SEA_LEVEL } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { caveVillageSteps } from '../../src/world/yetiCamp/cave'
import { createChimneyPlume } from '../../src/world/yetiCamp/cave/chimneyPlume'
import { interiorVillageSolids } from '../../src/world/yetiCamp/cave/solids'
import { drain } from '../../src/core/sliced'
import { interiorVillageSteps, planInteriorVillage } from '../../src/world/yetiCamp/cave/village'
import { LONG_SWEEPS, sweepName } from '../longSweeps'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)

const iceSettings = settingsForRecipe(planetById('ice')!)
const glacialCache = new Map<number, { data: ReturnType<typeof sharedTerrain>; sampler: HeightSampler }>()
function buildGlacial(seed: number) {
  let entry = glacialCache.get(seed)
  if (!entry) {
    const data = structuredClone(sharedTerrain(seed, iceSettings))
    sealSeam(data)
    applyRealHoleOpenings(data)
    entry = { data, sampler: new HeightSampler(data) }
    glacialCache.set(seed, entry)
  }
  return entry
}

// Public Glacial (526290) and named fault seeds (373048, 25, 58, 91, 4, 1, 7) block every run;
// the broader multi-seed sweep runs under `npm run test:sweeps` (#1570).
const CORE_GLACIAL_SEEDS = new Set([526290, 373048, 25, 58, 91, 4, 1, 7])

describe('Glacial cave-dwelling Yeti civilization (#1272)', () => {
  it('resumes a buried buggy on the new snow and under the roof at the same horizontal position', () => {
    const { data, sampler } = buildGlacial(25)
    const cave = findYetiHomeCavern(data)!
    const hall = cave.yetiSanctuary!
    const terrain = {
      size: data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      supportBelow: (x: number, y: number, z: number) => supportBelowAt(data, x, y, z, sampler.heightAt(x, z)).y,
    }
    const check = (x: number, z: number, surface: number) => {
      const saved: ResumeSnapshot = {
        version: 1, savedAt: Date.now(), room: 'lobby', seed: data.seed, wasHost: true, world: {},
        kind: 'buggy', colors: { body: '#123456', accent: '#abcdef' }, p: [x, surface - 1, z],
        q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], wingsOpen: false, special: false, cameraMode: 2, timeOfDay: 10,
      }
      expect(safeResumePosition(saved, terrain)).toBe(true)
      expect(groundRoseOver(saved, terrain)).toBe(true)
      const seated = reseatPosition({ x, y: saved.p[1], z }, terrain, 1)
      expect([seated.x, seated.z]).toEqual([x, z])
      expect(seated.y).toBeCloseTo(surface + 1)
      expect(groundRoseOver({ ...saved, p: [x, seated.y, z] }, terrain)).toBe(false)
    }
    const ramp = toWorld(cave, -19, 0, { x: 0, z: 0 })
    check(ramp.x, ramp.z, sampler.heightAt(ramp.x, ramp.z))
    const lane = toWorld(cave, hall.hallS, centreline(cave, hall.hallS), { x: 0, z: 0 })
    const floor = floorAt(cave, hall.hallS) + FLOOR_LIFT
    expect(sampler.heightAt(lane.x, lane.z)).toBeGreaterThan(floor + 2)
    check(lane.x, lane.z, floor)
  })

  // The former deck left 3.66 m of air beneath a shoulder on 373048.
  // Cast across both banks on the public world and the reviewer's 25 worlds.
  for (const seed of [
    526290, 1, 7, 25, 44, 58, 64, 91, 200, 373048, 2, 3, 4, 5, 11, 12,
    13, 101, 102, 103, 5000, 77777, 123456, 250000, 640000, 999001,
  ]) {
    const inSweep = !CORE_GLACIAL_SEEDS.has(seed)
    it.runIf(LONG_SWEEPS || !inSweep)(sweepName(inSweep, `supports wheels across the entire snow approach on seed ${seed}`), () => {
    const { data, sampler } = buildGlacial(seed)
    const cave = findYetiHomeCavern(data)!
    const ramp = cave.yetiSanctuary!.snowApproach!
    const access = yetiHallAccess(data, sampler)!
    // Sampling the uncut hillside at the threshold used to drop a walker
    // several metres in its final five centimetres before the sill.
    const { x, y, z } = access.sill
    const before = access.floorAt(x - .05 * cave.dirX, z - .05 * cave.dirZ)
    expect(Math.abs(before - y)).toBeLessThan(.05)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      createTerrainColliders(world, data)
      // The visible lip dips under the tunnel floor where the two meshes
      // meet. Compare against that rendered skin, not the pre-cut grid.
      const skin = realHoleSkinFor(data, cave)!
      const drawn = world.createCollider(RAPIER.ColliderDesc.trimesh(skin.positions, skin.indices))
      const p = { x: 0, z: 0 }
      world.step()
      let worst = 0, rock: RAPIER.Collider | undefined
      for (let s = ramp.startS; s < 0; s++) {
        for (let side = -22; side <= 22; side++) {
          const t = ramp.startT * s / ramp.startS + side
          const { x, z } = toWorld(cave, s, t, p)
          const y = sampler.heightAt(x, z)
          const ray = new RAPIER.Ray({ x, y: y + 1, z }, { x: 0, y: -1, z: 0 })
          const surface = drawn.castRay(ray, 2, true)
          const hit = world.castRay(ray, 2, true, undefined, undefined, drawn)
          if (!hit && surface < 0) {
            // The cut follows the triangles, which may cross the analytic
            // outline. Where the snow ends the real cave must carry the car.
            if (!rock) {
              const { vertices, indices } = buildCavernVolume(data, cave, nearVoxel(cave)).collider
              rock = world.createCollider(RAPIER.ColliderDesc.trimesh(vertices, indices)
                .setTranslation(cave.centreX, 0, cave.centreZ))
            }
            const floor = floorAt(cave, s) + FLOOR_LIFT
            // Outside the lane a ray can start inside a rising wall.
            // Start above that wall but still require rock down to the sill.
            const low = Math.min(floor, y)
            ray.origin.y = Math.abs(side) <= ramp.halfWidth ? low + 1 : Math.max(floor, y) + cave.tunnelHeight
            const contact = rock.castRay(ray, ray.origin.y - low + 1, true)
            if (contact >= 0) continue
          }
          if (!hit) throw Error(`No contact at ${s}, ${t}, surface ${surface}, height ${y}`)
          worst = Math.max(worst, Math.abs((surface < 0 ? 1 : surface) - hit.timeOfImpact))
        }
      }
      expect(worst).toBeLessThan(.02)
    } finally { world.free() }
    })
  }

  it.each([4, 38, 17])('keeps the approach and all starts connected when the caves open on seed %i', seed => {
    const data = structuredClone(sharedTerrain(seed, iceSettings))
    sealSeam(data)
    const home = findYetiHomeCavern(data)!.yetiSanctuary!
    const sampler = new HeightSampler(data)
    const lane = () => Array.from({ length: 53 }, (_, d) =>
      sampler.heightAt(home.terraceX + home.outX * d, home.terraceZ + home.outZ * d))
    const before = lane()
    applyRealHoleOpenings(data)
    expect(lane()).toEqual(before)

    const plans = planResidents(data, sampler)
    const camp = { ...plans.gathering!, seated: true }
    const way: { x: number; z: number }[] = []
    plans.hall!.trip.reserveBank(way, plans.hall!.access, camp.hearth)
    const up = { x: 0, y: 1, z: 0 }
    const ground: MeetGround = {
      size: data.size, heightAt: (x, z) => sampler.heightAt(x, z),
      upAt: (x, z) => sampler.normalAt(x, z, up).y,
      liquidHeightAt: () => SEA_LEVEL, lavaAt: () => false,
    }
    const hero = meetCampApproach(camp, ground)
    expect(hero).toBeDefined()
    const starts = campArrivalSlots(camp, ground, { home: camp.hearth.x, way }, undefined, hero, MAX_ROOM_PLAYERS)
    expect(starts).toHaveLength(MAX_ROOM_PLAYERS)
    const reach = drivableReach(data, sampler)
    for (const p of [...starts, camp.parking, camp.hearth]) {
      expect(reachable(reach, data.size, p.x, p.z), JSON.stringify(p)).toBe(true)
    }
  })

  // Each of these cut its yard off from the world by levelling it, and the family camped up to 900 m from its own cave (#542).
  it.each([58, 91, 254408, 333598])('levels a yard that can still be driven to, with the camp in it, on seed %i', seed => {
    const data = structuredClone(sharedTerrain(seed, iceSettings)), sampler = new HeightSampler(data)
    const yard = findYetiHomeCavern(data)!.yetiSanctuary!
    expect(reachable(drivableReach(data, sampler), data.size, yard.terraceX, yard.terraceZ)).toBe(true)
    sealSeam(data)
    const home = yetiHome(data, sampler, surveyResidents(data, sampler), (x, z) => yetiGroup({ x, z }, 1))!
    expect(wrapDistance(home.x, home.z, yard.terraceX, yard.terraceZ, data.size)).toBeLessThan(YETI_HOME_RADIUS)
  })

  for (const seed of [526290, 1, 4, 7, 8, 25, 30, 44, 58, 64, 91, 200, 373048]) {
    const inSweep = !CORE_GLACIAL_SEEDS.has(seed)
    it.runIf(LONG_SWEEPS || !inSweep)(sweepName(inSweep, `anchors Yetis to the largest Glacial cave opening with grand hall and natural rock chimney on seed ${seed}`), () => {
    const { data, sampler } = buildGlacial(seed)
    const yc = findYetiHomeCavern(data)
    expect(yc, `seed ${seed} upgraded Yeti home cavern`).toBeDefined()
    const sanctuary = yc!.yetiSanctuary!
    expect(sanctuary).toBeDefined()

    const access = yetiHallAccess(data, sampler)!
    expect(access.inside(access.sill.x, access.sill.z)).toBe(true)
    expect(access.inside(access.lane[0].x, access.lane[0].z)).toBe(false)
    expect(access.seats).toHaveLength(3)
    // The car can climb a bank too steep for guests. Check between lane
    // points as well, where a restored cliff patch can leave a step.
    let grade = 0, last = access.lane[0].y
    for (let i = 1; i <= access.sillIndex; i++) {
      const a = access.lane[i - 1], b = access.lane[i]
      const dx = b.x - a.x, dz = b.z - a.z
      const length = Math.hypot(dx, dz), steps = Math.ceil(length / .05)
      for (let j = 1; j <= steps; j++) {
        const y = access.floorAt(a.x + dx * j / steps, a.z + dz * j / steps)
        grade = Math.max(grade, Math.abs(y - last) * steps / length)
        last = y
      }
    }
    expect(grade).toBeLessThanOrEqual(YETI_MAX_SLOPE)
    const coat = 1.475
    for (const [i, seat] of access.seats.entries()) {
      for (const p of [...access.lane, ...seat.path]) {
        expect(access.clear(p.x, p.z, coat), JSON.stringify(p)).toBe(true)
        expect(p.y).toBe(access.floorAt(p.x, p.z))
        for (const other of access.seats.slice(0, i)) {
          expect(Math.hypot(p.x - other.x, p.z - other.z)).toBeGreaterThan(2 * coat)
        }
      }
    }

    // Strictly the largest dry cave opening on Glacial.
    const homeArea = cavernOpeningArea(yc!)
    for (const other of data.caverns ?? []) {
      if (other === yc || !isDryGlacialHomeCandidate(other)) continue
      expect(homeArea, `seed ${seed} opening area > ${other.kind}`).toBeGreaterThan(cavernOpeningArea(other))
    }

    // Enlarged vaulted interior village hall.
    expect(sanctuary.hallLong).toBeGreaterThanOrEqual(YETI_HALL_MIN_RADIUS)
    expect(sanctuary.hallWide).toBeGreaterThanOrEqual(YETI_HALL_MIN_RADIUS)
    expect(sanctuary.hallHeight).toBeGreaterThanOrEqual(YETI_HALL_MIN_HEIGHT)
    expect(yc!.realHole).toBe(true)

    // Natural rock convection chimney opens cleanly through ceiling & exterior snow ridge.
    const chimney = yc!.skylights?.[0]
    expect(chimney).toBeDefined()
    expect(chimney!.s).toBeCloseTo(sanctuary.hearthS, 3)
    expect(chimney!.t).toBeCloseTo(sanctuary.hearthT, 3)
    expect(surfaceField(data, yc!, sanctuary.hearthX, sanctuary.hearthZ)).toBeLessThan(-0.5)
    // There must be a continuous bank of snow in front of the vent. The
    // old cut exposed the glowing shaft on the arrival face of the mountain.
    for (let i = 0; i < 16; i++) {
      const r = chimney!.radius + 6, angle = i * Math.PI / 8
      const x = sanctuary.hearthX + r * Math.cos(angle), z = sanctuary.hearthZ + r * Math.sin(angle)
      expect(sampler.heightAt(x, z)).toBeGreaterThan(sanctuary.chimneyRimY)
      expect(surfaceField(data, yc!, x, z, -1)).toBeGreaterThan(0)
    }
    // Check the arrival face too. An old side vent exposed lit stone
    // here on seed 25 despite the main chimney having a complete rim.
    const p = { x: 0, z: 0 }
    for (let d = yc!.portal + 6; d < sanctuary.hallS; d += 2) {
      for (let t = -30; t <= 30; t += 2) {
        if (Math.hypot(d - sanctuary.hearthS, t - sanctuary.hearthT) < chimney!.radius + 7) continue
        toWorld(yc!, d, t, p)
        const cover = sampler.heightAt(p.x, p.z) - floorAt(yc!, d)
        if (cover > sanctuary.hallHeight + 4) {
          expect(surfaceField(data, yc!, p.x, p.z, -1), `exposed at ${d}, ${t}`).toBeGreaterThan(0)
        }
      }
    }
    const sample = { value: 0, skin: 0 }
    for (let y = sanctuary.hearthY + 2; y <= sanctuary.chimneyRimY - 1; y += 3) {
      expect(rockField(yc!, sanctuary.hearthS, sanctuary.hearthT, y, sanctuary.chimneyRimY, sample).value,
        `seed ${seed} chimney open at y=${y}`).toBeLessThan(0)
    }

    // Outdoor Yeti home & welcome camp anchor directly outside the grand cave mouth.
    const survey = surveyResidents(data, sampler)
    const home = yetiHome(data, sampler, survey, (x, z) => yetiGroup({ x, z }, 1))
    expect(home).toBeDefined()
    expect(home!.kind).toBe('cave')
    expect(Math.hypot(home!.x - sanctuary.terraceX, home!.z - sanctuary.terraceZ)).toBeLessThan(YETI_HOME_RADIUS)

    const plans = planResidents(data, sampler, 1)
    expect(plans.gathering).toBeDefined()
    const { hearth, approach } = plans.gathering!
    const forward = (x: number, z: number) => (x - hearth.x) * approach.x + (z - hearth.z) * approach.z
    for (const p of [access.sill, access.lane[0]]) {
      const across = Math.abs((p.x - hearth.x) * approach.z - (p.z - hearth.z) * approach.x)
      expect(forward(p.x, p.z)).toBeLessThan(across * Math.sqrt(3))
    }
    const fromMouth = Math.hypot(plans.gathering!.hearth.x - yc!.x, plans.gathering!.hearth.z - yc!.z)
    expect(fromMouth).toBeGreaterThanOrEqual(40 - 1e-8)
    expect(fromMouth).toBeLessThanOrEqual(60 + 1e-8)
    }, 60_000)
  }

  it('meshes the natural rock chimney cleanly through HoleSkin, admits sky light, and keeps the interior floor drivable on public Glacial (526290)', () => {
    const { data } = buildGlacial(526290)
    const yc = findYetiHomeCavern(data)!
    const s = yc.yetiSanctuary!

    // HoleSkin cuts the exterior ridge around the chimney vent with real triangles.
    const skin = realHoleSkinFor(data, yc)
    expect(skin).not.toBeNull()
    expect(skin!.changedCells).toBeGreaterThan(10)

    // Sky access grid floods real daylight/aurora down through the natural rock chimney onto the interior hearth!
    const grid = buildAccessGrid(data, yc)
    const hearthSky = skyAccessAt([grid], s.hearthX, s.hearthY + 2, s.hearthZ, 30, 0.05, data.size)
    expect(hearthSky).toBeGreaterThan(0.85)

    // Built cavern volume has finite geometry, warm hearth glow baked on hall/chimney rock, and clear drive lane.
    const vol = buildCavernVolume(data, yc, nearVoxel(yc))
    expect(vol.rock.indices.length).toBeGreaterThan(0)
    expect(vol.collider.indices.length).toBeGreaterThan(0)
    let maxGlow = 0
    for (let i = 0; i < vol.rock.glow.length; i++) if (vol.rock.glow[i] > maxGlow) maxGlow = vol.rock.glow[i]
    expect(maxGlow).toBeGreaterThan(0.1)
    expect(maxGlow).toBeLessThanOrEqual(0.5)

    // Rendered relief must not move the snow under a guest or the roof
    // over a vehicle. Check the original volume as well as its draw mesh.
    const geometry = caveRockGeometry('hall', { ...vol.rock, light: vol.rock.occlusion })
    const original = vol.rock.positions.slice()
    shapeYetiVault(geometry, yc)
    const positions = geometry.getAttribute('position')
    let lowest = Infinity
    const local = { s: 0, t: 0 }
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i)
      if (!Number.isFinite(x + y + z)) throw Error('Non-finite rock surface')
      if (x === original[i*3] && y === original[i*3+1] && z === original[i*3+2]) continue
      toLocal(yc, x + yc.centreX, z + yc.centreZ, local)
      lowest = Math.min(lowest, y - floorAt(yc, local.s) - FLOOR_LIFT)
    }
    expect(lowest).toBeGreaterThan(CLEAR_LANE_TOP)
    expect(vol.rock.positions.every((v, i) => v === original[i])).toBe(true)
    geometry.dispose()

    // A snow-coloured bevel still needs triangles. Losing them opens
    // a gap between the terrain cut and the shaft, visible from the ridge.
    const ray = new THREE.Ray(new THREE.Vector3(), new THREE.Vector3(0, -1, 0))
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), hit = new THREE.Vector3()
    function bankBelow(mesh: typeof vol.rock | typeof vol.ground) {
      const { positions, indices } = mesh
      for (let i = 0; i < indices.length; i += 3) {
        a.fromArray(positions, 3 * indices[i])
        b.fromArray(positions, 3 * indices[i + 1])
        c.fromArray(positions, 3 * indices[i + 2])
        if (ray.intersectTriangle(a, b, c, false, hit) && hit.y > s.chimneyRimY - 2) return true
      }
      return false
    }
    for (let i = 0; i < 24; i++) {
      const angle = i * Math.PI / 12
      for (const r of [s.chimneyRadius + 3.5, s.chimneyRadius + 5]) {
        ray.origin.set(s.hearthX - yc.centreX + r * Math.cos(angle), s.chimneyRimY + 10,
          s.hearthZ - yc.centreZ + r * Math.sin(angle))
        expect(bankBelow(vol.ground) || bankBelow(vol.rock), `open rim at angle ${angle}, radius ${r}`).toBe(true)
      }
    }

    // No collider triangle blocks the driving clearance envelope along the hall's main centreline.
    const V = vol.collider.vertices
    const I = vol.collider.indices
    const w = { x: 0, z: 0 }
    for (let ps = s.hallS - 12; ps <= s.hallS + 12; ps += 4) {
      const pt = centreline(yc, ps)
      const fy = floorAt(yc, ps) + FLOOR_LIFT
      toWorld(yc, ps, pt, w)
      const lx = w.x - yc.centreX, lz = w.z - yc.centreZ
      for (let i = 0; i < I.length; i += 3) {
        const a = I[i] * 3, b = I[i + 1] * 3, d = I[i + 2] * 3
        const ax = V[a], az = V[a + 2], bx = V[b], bz = V[b + 2], cx = V[d], cz = V[d + 2]
        const det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
        if (Math.abs(det) < 1e-8) continue
        const u = ((bz - cz) * (lx - cx) + (cx - bx) * (lz - cz)) / det
        const v = ((cz - az) * (lx - cx) + (ax - cx) * (lz - cz)) / det
        if (u < -1e-4 || v < -1e-4 || u + v > 1 + 1e-4) continue
        const y = u * V[a + 1] + v * V[b + 1] + (1 - u - v) * V[d + 1]
        expect(y > fy + 0.45 && y < fy + CLEAR_LANE_TOP, `blocked at s=${ps} y=${y.toFixed(2)} fy=${fy.toFixed(2)}`).toBe(false)
      }
    }
  })

  it('fits every villager before the first view of the hall and keeps the children posed on a camera turn', () => {
    const { data, sampler } = buildGlacial(526290)
    const cave = findYetiHomeCavern(data)!
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    camera.position.set(cave.x, cave.y, cave.z)
    const game = { scene, camera, add() {}, remove() {} } as unknown as Parameters<typeof createGlacialResidents>[0]['game']
    let visible = false
    const family = createGlacialResidents({ data, sampler, game, liquidHeightAt: () => 0, interiorVisible: c => c === cave && visible })
    try {
      const villagers = family.group.children.filter(o => o.name.startsWith('Cavern Yeti') && !(o instanceof THREE.Mesh))
      expect(villagers).toHaveLength(planCaveVillagers(cave)!.villagers.length)
      for (const [i, open] of [false, true, false].entries()) {
        visible = open
        family.update(.25 * (i + 1))
        for (const root of villagers) {
          expect(root.visible, root.name).toBe(open)
          root.updateWorldMatrix(true, true)
          expect(root.getObjectByName('Pelvis')).toBeDefined()
          root.traverse(joint => {
            expect(joint.matrixWorld.elements.every(Number.isFinite), root.name + ' ' + joint.name).toBe(true)
          })
          expect(root.userData.shieldBounds?.radius, root.name).toBeGreaterThan(0)
        }
      }
      visible = true
      const home = cave.yetiSanctuary!
      wildlifeHorn({ x: home.hearthX, y: home.hearthY + 1, z: home.hearthZ })
      const angles = (joint: string) => villagers.map(root => root.getObjectByName(joint)!.rotation.x)
      family.update(1.17)
      const early = angles('Right collar')
      expect(early.some(x => x === 0) && early.some(x => x < 0)).toBe(true)
      family.update(2.6)
      const palms = angles('Right palm'), elbows = angles('Right forearm')
      expect(angles('Right collar').every(x => x < 0)).toBe(true)
      family.update(2.93)
      expect(angles('Right palm').some((x, i) => Math.abs(x - palms[i]) > .1)).toBe(true)
      expect(angles('Right forearm').some((x, i) => Math.abs(x - elbows[i]) > .1)).toBe(true)
    } finally { family.dispose() }
  })

  it('keeps the approach and ridge smoke when turning away from the hall', () => {
    const { data, sampler } = buildGlacial(526290)
    const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() }
    const cave = findYetiHomeCavern(data)!
    game.camera.position.set(cave.x, cave.y, cave.z)
    let visible = false
    const village = drain(caveVillageSteps({ data, sampler, game, interiorVisible: c => c === cave && visible }))!
    try {
      village.mount()
      const drawn = () => {
        const names: string[] = []
        village.root.traverseVisible(o => { if (o instanceof THREE.Mesh) names.push(o.name) })
        return names
      }
      for (visible of [false, true, false]) {
        village.update(1, 1, 2)
        const names = drawn()
        expect(names).toContain('Lantern posts')
        expect(names).toContain('Yeti chimney convection plume')
        expect(names.some(n => n.startsWith('Yeti cave village'))).toBe(visible)
        expect(names.some(n => n.startsWith('Hearth'))).toBe(visible)
      }
    } finally { village.dispose() }
  })

  it('leaves no fire or chimney in the next world when entry is cancelled', () => {
    const { data, sampler } = buildGlacial(526290)
    const game = { scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() }
    const before = new Set(trackedAcrossWater().keys())
    const job = caveVillageSteps({ data, sampler, game })
    let sawPlume = false
    for (const _ of job) {
      sawPlume = [...trackedAcrossWater().keys()].some(o => !before.has(o) && o.name === 'Yeti chimney convection plume')
      if (sawPlume) break
    }
    expect(sawPlume).toBe(true)
    expect(game.scene.children).toHaveLength(0)
    expect([...trackedAcrossWater().keys()].filter(o => !before.has(o))).toHaveLength(0)
  })

  it('clears a standing adult coat through every drawn doorway and its collision shell', () => {
    const info = YETI_FAMILY.filter(m => m.age === 'adult').sort((a, b) => b.spec.scale - a.spec.scale)[0]
    const member = { spec: info.spec, legs: [], x: 0, z: 0, hx: 1, hz: 0, seed: info.salt }
    const top = new THREE.Group(), root = joint(top, 'Adult'), batch = new FaunaBatch(), palette = materials(false)
    const bounds = new THREE.Box3(), point = new THREE.Vector3()
    try {
      root.scale.setScalar(info.spec.scale)
      const adult = yeti({ batch, palette, mobile: false, detail: 1, random: randomStream(info.salt) },
        root, info.age, 1, info.spec.species.legs, trunkHeight(member))
      batch.build(top, palette.fur, palette.polished, false)
      adult.animate(0, yetiLookAtRest())
      top.updateMatrixWorld(true)
      const coat = top.children.find(m => m.name.endsWith('near coat')) as THREE.SkinnedMesh
      const place = skinPlacer(coat, new THREE.Matrix4())
      for (let i = 0; i < coat.geometry.attributes.position.count; i++) bounds.expandByPoint(place(i, point))
    } finally { batch.dispose(); palette.dispose() }
    const height = bounds.max.y, half = Math.max(-bounds.min.z, bounds.max.z)
    expect(height).toBeGreaterThan(2.5)
    expect(half).toBeGreaterThan(.8)
    console.info('Standing adult coat (m)', { height, width: 2 * half })
    for (const seed of [770247, 2026, 526290]) {
      const { data } = buildGlacial(seed)
      const cave = findYetiHomeCavern(data)!, home = cave.yetiSanctuary!
      const ground = (_x: number, z: number) => floorAt(cave, home.hearthS + z) - home.hearthY
      const village = drain(interiorVillageSteps(cave, seed, false, ground))!
      const { world } = harness(0, false)
      const solids = interiorVillageSolids(world, cave, data.size)!
      try {
        const probe = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(home.hearthX, home.hearthY + 10, home.hearthZ))
        solids.syncColliders(probe, [])
        const { huts, second } = village.plan
        const secondT = home.hearthT - second.lx
        expect(huts.some(h => h.kind === 'dome')).toBe(true)
        expect(huts.some(h => h.kind === 'aframe')).toBe(true)
        for (const hut of huts) {
          expect(entry.height * hut.scale).toBeGreaterThan(height)
          expect(entry.half * hut.scale).toBeGreaterThan(half)
          expect(Math.abs(hut.t - centreline(cave, hut.s)) - hut.radius).toBeGreaterThan(CLEAR_LANE_HALF)
          expect(Math.hypot(hut.s - home.hearthS, hut.t - secondT)).toBeGreaterThan(hut.radius + 4.7)
          const yaw = Math.atan2(cave.dirX, cave.dirZ) + hut.yaw
          const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw)
          const depth = lodge[hut.kind].depth * hut.scale
          const shape = new RAPIER.Cuboid(half, height / 2, depth / 2 + .35)
          const at = new THREE.Vector3(0, height / 2, depth / 2 + .2).applyQuaternion(rotation)
          at.add(new THREE.Vector3(hut.worldX, hut.worldY, hut.worldZ))
          world.forEachCollider(col => {
            if (col.isEnabled() && col.intersectsShape(shape, at, rotation)) throw Error(`Blocked entrance on ${seed}, hut ${hut.index}`)
          })
          // Test actual triangles. A curtain, beam or luminous quad across
          // the opening can block the path even if both jambs clear it.
          const passage = new THREE.Box3(new THREE.Vector3(-half, .08, .2), new THREE.Vector3(half, height, depth + .35))
          const into = new THREE.Matrix4().makeRotationY(-hut.yaw)
            .multiply(new THREE.Matrix4().makeTranslation(-hut.lx, -ground(hut.lx, hut.lz), -hut.lz))
          const tri = new THREE.Triangle()
          village.root.traverse(node => {
            if (!(node instanceof THREE.Mesh)) return
            const g = node.geometry, pos = g.attributes.position, idx = g.index.array
            for (let i = 0; i < idx.length; i += 3) {
              tri.a.fromBufferAttribute(pos, idx[i]).applyMatrix4(into)
              tri.b.fromBufferAttribute(pos, idx[i + 1]).applyMatrix4(into)
              tri.c.fromBufferAttribute(pos, idx[i + 2]).applyMatrix4(into)
              if (passage.intersectsTriangle(tri)) throw Error(`${node.name} blocks ${seed}, hut ${hut.index}`)
            }
          })
        }
      } finally { village.dispose(); solids.dispose(); world.free() }
    }
  })

  it('builds grounded interior huts, ultra-lean merged meshes, chimney plume, clean colliders, and active indoor Yetis', () => {
    const { data } = buildGlacial(526290)
    const yc = findYetiHomeCavern(data)!
    const s = yc.yetiSanctuary!
    const hearthBaseY = s.hearthY + FLOOR_LIFT

    const plan = planInteriorVillage(yc)!
    expect(plan).not.toBeNull()
    expect(plan.huts.length).toBeGreaterThanOrEqual(8)
    expect(plan.huts.some(h => h.kind === 'dome')).toBe(true)
    expect(plan.huts.some(h => h.kind === 'aframe')).toBe(true)
    expect(plan.posts.length).toBeGreaterThanOrEqual(4)

    for (const hut of plan.huts) {
      expect(Number.isFinite(hut.worldX + hut.worldY + hut.worldZ)).toBe(true)
      const laneDist = Math.abs(hut.t - centreline(yc, hut.s))
      expect(laneDist, `hut ${hut.index} clear of centreline`).toBeGreaterThanOrEqual(CLEAR_LANE_HALF + hut.radius + 1.5)
      expect(Math.hypot(hut.s - s.hearthS, hut.t - s.hearthT), `hut ${hut.index} clear of hearth`).toBeGreaterThan(hut.radius + 5)
    }

    // GPU budget: 3 merged draw calls per LOD, zero textures, zero scene lights, all finite attributes.
    const ground = (_lx: number, lz: number) => floorAt(yc, s.hearthS + lz) + FLOOR_LIFT - hearthBaseY
    const village = drain(interiorVillageSteps(yc, data.seed, false, ground))!
    expect(village).not.toBeNull()
    for (const detail of [0, 1, 2] as const) {
      village.update(10, detail)
      let visibleDraws = 0
      village.root.traverseVisible(node => {
        if (!(node instanceof THREE.Mesh)) return
        visibleDraws++
        expect(node.castShadow).toBe(false)
        const mat = node.material as THREE.MeshStandardNodeMaterial
        expect(mat.map).toBeNull()
        for (const attr of Object.values(node.geometry.attributes) as THREE.BufferAttribute[]) {
          expect(attr.array.every(Number.isFinite)).toBe(true)
        }
      })
      expect(visibleDraws).toBe(3)
    }
    village.dispose()

    // Chimney plume: 1 procedural draw call, zero textures, finite attributes.
    const plume = createChimneyPlume(data.seed, s.chimneyRimY - hearthBaseY, s.chimneyRadius, false)
    plume.update(5, 0.5)
    expect((plume.mesh.material as THREE.MeshBasicNodeMaterial).map).toBeNull()
    for (const attr of Object.values(plume.mesh.geometry.attributes) as THREE.BufferAttribute[]) {
      expect(attr.array.every(Number.isFinite)).toBe(true)
    }
    plume.dispose()

    // Active indoor Yeti villagers grounded on the cavern floor with finite poses across time.
    const villagers = planCaveVillagers(yc)!
    expect(villagers).not.toBeNull()
    expect(villagers.villagers.length).toBeGreaterThan(6)
    const pose = newCreaturePose(2)
    for (const v of villagers.villagers) {
      v.poseAt(0, pose)
      const planted = pose.feet.map(({ x, y, z }) => [x, y, z])
      for (const t of [1 / 60, .5, 7, 19, 41]) {
        v.poseAt(t, pose)
        expect(pose.feet.map(({ x, y, z }) => [x, y, z])).toEqual(planted)
        expect(pose.feet.every(f => f.stance === 1 && f.lift === 0)).toBe(true)
        expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)).toBe(true)
        expect(Math.hypot(pose.x - s.hearthX, pose.z - s.hearthZ)).toBeGreaterThan(2.0)
        // Every anatomical foot target must stay grounded near its Yeti's body (never left at world origin).
        for (const foot of pose.feet) {
          expect(Number.isFinite(foot.x + foot.y + foot.z)).toBe(true)
          expect(Math.hypot(foot.x - pose.x, foot.z - pose.z)).toBeLessThan(2.0)
          expect(Math.abs(foot.y - pose.y)).toBeLessThan(1.2)
        }
      }
    }

    // Colliders keep the Cyber Leviathan main drive-through lane 100% clear and dispose cleanly.
    const { world } = harness(0, false)
    const solids = interiorVillageSolids(world, yc, data.size)!
    expect(solids).not.toBeNull()
    try {
      const dummy = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(s.hearthX, hearthBaseY + 10, s.hearthZ))
      solids.syncColliders(dummy, [])
      const hull = new RAPIER.Cuboid(LEVIATHAN_ENVELOPE.width / 2, LEVIATHAN_ENVELOPE.height / 2, LEVIATHAN_ENVELOPE.length / 2)
      const q = { x: 0, y: 0, z: 0, w: 1 }
      const w = { x: 0, z: 0 }
      for (let ps = s.hallS - 14; ps <= s.hallS + 14; ps += 2) {
        toWorld(yc, ps, centreline(yc, ps), w)
        const at = { x: w.x, y: floorAt(yc, ps) + FLOOR_LIFT + LEVIATHAN_ENVELOPE.height / 2 + 0.1, z: w.z }
        world.forEachCollider(col => {
          if (col.isEnabled() && col.intersectsShape(hull, at, q)) {
            throw new Error(`Interior village collider blocks clear lane at s=${ps}`)
          }
        })
      }
    } finally {
      solids.dispose()
      world.free()
    }
  })
})
