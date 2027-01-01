import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Ray, Vector3 } from 'three'
import { RAPIER, initPhysics, groups, GROUP_ALL, GROUP_TERRAIN } from '../../src/core/physics'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { spaceBaseDiscs } from '../../src/world/architecture/baseFootprint'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import {
  type ArchitectureKind,
  type ArchitecturePlacement,
  RAMP_LANDING_LIMIT,
  worldArchitecture,
} from '../../src/world/terrain/architectureLayout'
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'
import { launchRampProfile } from '../../src/world/terrain/launchRampProfile'
import { rng } from '../../src/world/terrain/noise'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'
import { createTerrainCollider } from '../../src/world/terrain/collider'
import { SPAWN_BLEND_RADIUS, defaultPasses, generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { params, worldLavaAltitude } from '../../shared/params'
import { sharedTerrain } from './sharedTerrain'

const ALL_KINDS: readonly ArchitectureKind[] = [
  'launch-ramp',
  'spine-ramp',
  'sky-overlook',
  'chevron-arcade',
  'split-kickers',
]

beforeAll(async () => {
  await initPhysics()
})

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(worldArchitecture.def.id, worldArchitecture.def.default)
})

describe('procedural secondary monolith architecture and ramps', () => {
  it('keeps isolated jumps playable without painting stranded approach or landing strips (#1325)', () => {
    for (const { id: recipe } of PLANETS) {
      const seeds = recipe === 'alpine' ? [4, 7, 11, 17, 373048, 777777, 349433] : [4, 7, 11, 17]
      for (const seed of seeds) {
        applyPlanet(recipe, seed, { fresh: true, nameSeed: 1 })
        snapSeaLevel()
        const data = sharedTerrain(seed, currentTerrainSettings())
        const label = `${recipe} seed ${seed}`
        const ramps = data.architectures?.filter(a => a.kind === 'launch-ramp') ?? []
        // The seven revised Alpine worlds had no launch sites before road finalization.
        if (recipe !== 'alpine') expect(ramps.length, label).toBeGreaterThan(0)
        const jumps = ramps.filter(a => a.freestanding)
        if (recipe === 'ice' && seed === 7) expect(jumps.length, label).toBeGreaterThan(0)
        for (const jump of jumps) {
          const obstacles = [
            ...data.layout.spawns.map(p => ({ ...p, r: SPAWN_BLEND_RADIUS })),
            ...(data.spaceBases ?? []).flatMap(spaceBaseDiscs),
            ...(data.caves ?? []).map(c => ({ ...c, r: c.clearRadius })),
            ...data.lava.pools.map(p => ({ ...p, r: p.radius })),
          ]
          for (let d = -54; d <= RAMP_LANDING_LIMIT; d += 2) {
            if (d > -12 && d < 32) continue
            const x = jump.x + d * jump.dirX, z = jump.z + d * jump.dirZ
            const at = `${label} jump ${jump.seed} at ${d} m`
            const blocked = obstacles.some(p =>
              Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < p.r + 6)
              || nearCavern(data, x, z, 6)
              || data.lava.rivers.some(r => distanceToPolyline(r.points, false, x, z) < r.width / 2 + 6)
            expect.soft(blocked, at).toBe(false)
            // A crossing road is fine. An orphaned strip leaves paint without a road.
            const ix = Math.round((wrapCoord(x, data.size) + data.size / 2) / data.cell)
            const iz = Math.round((wrapCoord(z, data.size) + data.size / 2) / data.cell)
            if (data.roadDist[iz * data.resolution + ix] < ROAD_FLAT_HALF) {
              expect.soft(data.roads.some(r => distanceToPolyline(r.points, r.closed, x, z)
                <= ROAD_FLAT_HALF + data.cell), at).toBe(true)
            }
          }
          for (const road of data.roads) {
            if (road.kind !== 'ramp') continue
            const p = road.points[0]
            const dx = p.x - jump.x, dz = p.z - jump.z
            const along = dx * jump.dirX + dz * jump.dirZ
            const onAxis = Math.abs(dx * jump.dirZ - dz * jump.dirX) < 0.01
            expect(onAxis && along >= -12.01 && along <= RAMP_LANDING_LIMIT, label).toBe(false)
          }
        }
      }
    }
  }, 180000)

  it('matches the primary launch deck and both rideable guard banks to the drawn triangles', () => {
    const yaw = 0.81
    const site: ArchitecturePlacement = {
      x: 115, y: 8, z: -65, dirX: Math.sin(yaw), dirZ: Math.cos(yaw),
      kind: 'launch-ramp', look: 6, radius: 20, scale: 1.35, seed: 777,
    }
    const ground = (x: number, z: number) => x * 0.035 + z * 0.012
    const { samples, halfW } = launchRampProfile(ground, rng(site.seed))
    const { position, index, colliders, fitted } = buildArchitectureShape(site, ground)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      for (const spec of [...colliders, ...fitted]) world.createCollider(monumentColliderDesc(spec, site, yaw).desc)
      world.step()
      const a = new Vector3(), b = new Vector3(), c = new Vector3(), point = new Vector3()
      const hits = (ray: Ray) => {
        const distances: number[] = []
        for (let i = 0; i < index.length; i += 3) {
          a.fromArray(position, 3 * index[i])
          b.fromArray(position, 3 * index[i + 1])
          c.fromArray(position, 3 * index[i + 2])
          if (ray.intersectTriangle(a, b, c, true, point)) distances.push(ray.origin.distanceTo(point))
        }
        return distances
      }
      const surface = (x: number, z: number) => {
        const ray = new Ray(new Vector3(x * site.scale, 25, z * site.scale), new Vector3(0, -1, 0))
        const drawn = Math.min(...hits(ray))
        const hit = world.castRayAndGetNormal(new RAPIER.Ray({
          x: site.x + ray.origin.x * site.dirZ + ray.origin.z * site.dirX,
          y: site.y + ray.origin.y,
          z: site.z - ray.origin.x * site.dirX + ray.origin.z * site.dirZ,
        }, ray.direction), 50, true)
        expect(hit?.timeOfImpact).toBeCloseTo(drawn, 3)
        expect(hit?.normal.y).toBeGreaterThan(0.65)
        return (25 - drawn) / site.scale
      }
      for (const [i, start] of samples.slice(0, -1).entries()) {
        const end = samples[i + 1]
        for (const t of [0.001, 0.2, 0.6, 0.99]) {
          const z = start.z + (end.z - start.z) * t
          expect(surface(0.41, z)).toBeCloseTo(start.y + (end.y - start.y) * t, 5)
          for (const side of [-1, 1]) {
            const crown = surface(side * (halfW + 0.8), z)
            if (i === 0 && t === 0.001) {
              expect(crown).toBeLessThan(ground(side * (halfW + 0.8), z))
              expect(crown).toBeGreaterThan(ground(side * (halfW + 0.8), z) - 0.06)
            }
            if (i > 0) {
              expect(crown).toBeGreaterThan(surface(side * halfW, z))
              expect(crown).toBeGreaterThan(surface(side * (halfW + 1.5), z))
            }
          }
        }
      }
      const lip = samples.at(-1)!
      const behind = new Ray(new Vector3(0.31, (lip.y - 1.4) * site.scale, lip.z * site.scale + 3), new Vector3(0, 0, -1))
      expect(hits(behind).filter(d => Math.abs(d - 3) < 0.001)).toHaveLength(1)
    } finally {
      world.free()
    }
  })

  it('places deterministic grounded structures clear of spawns, roads, and landmarks on all 9 planets', () => {
    for (const planet of PLANETS) {
      applyPlanet(planet.id, 17)
      const settings = currentTerrainSettings()
      const sea = worldLavaAltitude.value
      const a = sharedTerrain(17, settings)
      if (planet.id === 'volcanic' || planet.id === 'alpine') {
        const b = generateTerrain(17, settings)
        expect(a.architectures, planet.id).toEqual(b.architectures)
        expect(terrainChecksum(a), planet.id).toBe(terrainChecksum(b))
      }
      const archs = a.architectures ?? []
      expect(archs.length, `${planet.id} count`).toBeGreaterThanOrEqual(4)
      expect(archs.some(x => x.kind === 'launch-ramp'), `${planet.id} has launch-ramp`).toBe(true)

      if (planet.id === 'volcanic' || planet.id === 'alpine') {
        // Measured with caves and the space base off on both sides: both deliberately keep clear of
        // structures, so one placed beside a site moves when the site is absent (#705 phase 4: a
        // Volcanic 17 burrow).
        // What this holds is that the architecture pass itself touches nothing outside its footprints.
        const noCaves = { ...settings, caves: 0, spaceBases: 0 }
        // Glass also chooses and grades its sites around structures. Keep it
        // off on both sides, as with caves, to isolate the architecture pass.
        const withArch = generateTerrain(17, noCaves, { passes: defaultPasses() })
        const without = generateTerrain(17, noCaves, {
          passes: defaultPasses().filter(p => p.name !== 'architecture'),
        })
        const archsNoCaves = withArch.architectures ?? []
        const sites = withArch.monument ? [...archsNoCaves, withArch.monument] : archsNoCaves
        const rampRoads = withArch.roads.filter(r => r.kind === 'ramp')
        let outside = 0
        for (let i = 0; i < withArch.heights.length; i++) {
          if (withArch.heights[i] === without.heights[i]) continue
          const x = i % a.resolution * a.cell - a.size / 2
          const z = Math.floor(i / a.resolution) * a.cell - a.size / 2
          const onRunway = rampRoads.some(road => {
            const first = road.points[0]
            const px = first.x + wrapDelta(first.x, x, a.size)
            const pz = first.z + wrapDelta(first.z, z, a.size)
            return distanceToPolyline(road.points, false, px, pz) <= ROAD_FLAT_HALF + ROAD_SHOULDER
          })
          if (onRunway) continue
          if (!sites.some(site => Math.hypot(wrapDelta(site.x, x, a.size), wrapDelta(site.z, z, a.size)) <= site.radius + 18)) outside++
        }
        expect(outside).toBe(0)
      }

      for (const item of archs) {
        expect([item.x, item.y, item.z, item.dirX, item.dirZ, item.scale].every(Number.isFinite)).toBe(true)
        expect(Math.hypot(item.dirX, item.dirZ)).toBeCloseTo(1, 5)
        if (!a.settings.dry) expect(item.y - sea, `${planet.id} ${item.kind} sea clearance`).toBeGreaterThanOrEqual(2.0)

        for (const sp of a.layout.spawns) {
          const d = Math.hypot(wrapDelta(item.x, sp.x, a.size), wrapDelta(item.z, sp.z, a.size))
          expect(d, `${planet.id} spawn clearance`).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + item.radius + 100)
        }
        for (const r of a.roads) {
          if (r.kind === 'ramp') continue
          const d = distanceToPolyline(r.points, r.closed, item.x, item.z)
          expect(d, `${planet.id} road clearance`).toBeGreaterThanOrEqual(ROAD_FLAT_HALF + item.radius + 5.5)
        }
        if (a.monument) {
          const dm = Math.hypot(wrapDelta(item.x, a.monument.x, a.size), wrapDelta(item.z, a.monument.z, a.size))
          expect(dm, `${planet.id} monument clearance`).toBeGreaterThanOrEqual(a.monument.radius + item.radius + 33)
        }
      }
    }
  }, 180000)

  it('builds every archetype as finite outward-wound geometry, rooted deep on depressed slopes', () => {
    const gentleSlope = (x: number, z: number): number => 0.04 * x - 0.03 * z
    const depressedSlope = (x: number, z: number): number => -7.5 + 0.2 * x - 0.15 * z
    const base = (kind: ArchitectureKind, seed: number): ArchitecturePlacement => ({
      x: 0, y: 10, z: 0, dirX: 0, dirZ: 1, kind, look: seed % 9, radius: 22, scale: 1.0, seed,
    })

    for (const kind of ALL_KINDS) {
      for (const seed of [1, 42, 2026]) {
        const sGentle = buildArchitectureShape(base(kind, seed), gentleSlope)
        const sDep = buildArchitectureShape(base(kind, seed), depressedSlope)
        for (const [label, s] of [['gentle', sGentle], ['depressed', sDep]] as const) {
          const p = s.position, n = s.normal, idx = s.index
          const where = `${label} ${kind} seed ${seed}`
          expect(idx.length, where).toBeGreaterThan(150)
          expect(idx.length % 3, where).toBe(0)
          expect(p.length % 3, where).toBe(0)
          expect(p.every(Number.isFinite) && n.every(Number.isFinite), where).toBe(true)
          expect(s.color.every(Number.isFinite) && s.surf.every(Number.isFinite), where).toBe(true)

          let against = 0
          let minSolidY = Infinity
          for (let t = 0; t < idx.length; t += 3) {
            const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
            const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2]
            const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2]
            const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
            for (const v of [a, b, c]) {
              if (gx * n[v] + gy * n[v + 1] + gz * n[v + 2] <= 0) against++
            }
          }
          for (let i = 1; i < p.length; i += 3) if (p[i] < minSolidY) minSolidY = p[i]
          expect(against, where).toBe(0)
          const allCols = [...s.colliders, ...s.fitted]
          expect(allCols.length, where).toBeGreaterThan(2)
          for (const c of allCols) {
            expect([...c.p, ...c.h, ...(c.q ?? [0, 0, 0, 1]), ...(c.points ?? [])].every(Number.isFinite), where).toBe(true)
            expect(c.h[0], where).toBeGreaterThan(0)
            expect(c.h[1], where).toBeGreaterThan(0)
            if (c.kind === 'box') expect(c.h[2], where).toBeGreaterThan(0)
            if (c.q) expect(Math.hypot(...c.q), where).toBeCloseTo(1, 5)
          }
          if (label === 'depressed') {
            expect(minSolidY, `${where} deeply anchored`).toBeLessThan(-10)
          }
        }
      }
    }
  })

  it('gives launch-ramps a flush monotonic climbable collider profile and chevron-arcades an open lane in Rapier', () => {
    // 1. Real Rapier raycasts along launch-ramp deck: smooth buried toe, zero step discontinuities, apex >= 7.5 m.
    const launchSite: ArchitecturePlacement = {
      x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind: 'launch-ramp', look: 6, radius: 20, scale: 1, seed: 777,
    }
    const launch = buildArchitectureShape(launchSite, () => 0)
    const world1 = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    for (const c of [...launch.colliders, ...launch.fitted]) {
      world1.createCollider(monumentColliderDesc(c, launchSite, 0).desc)
    }
    world1.step()

    let prevHitY = -Infinity
    let maxHitY = -Infinity
    const ys: number[] = []
    for (let z = -14; z <= 14.5; z += 1.5) {
      const hit = world1.castRay(new RAPIER.Ray({ x: 0, y: 30, z }, { x: 0, y: -1, z: 0 }), 50, true)
      if (!hit) continue
      const y = 30 - hit.timeOfImpact
      ys.push(y)
      if (prevHitY > -Infinity) expect(y, `monotonic ramp climb at z=${z}`).toBeGreaterThanOrEqual(prevHitY - 1e-4)
      prevHitY = y
      if (y > maxHitY) maxHitY = y
    }
    expect(ys.length).toBeGreaterThan(14)
    expect(ys[0]).toBeLessThanOrEqual(0.55)
    expect(maxHitY).toBeGreaterThanOrEqual(7.5)
    world1.free()

    // 2. Real Rapier horizontal rays through chevron-arcade: clear drive-through center lane, solid pier ribs.
    const arcadeSite: ArchitecturePlacement = {
      x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind: 'chevron-arcade', look: 5, radius: 24, scale: 1, seed: 303,
    }
    const arcade = buildArchitectureShape(arcadeSite, () => 0)
    const world2 = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const arcadeStoneCols = [...arcade.colliders, ...arcade.fitted.filter(c => c.kind !== 'mesh')]
    for (const c of [...arcade.colliders, ...arcade.fitted]) {
      world2.createCollider(monumentColliderDesc(c, arcadeSite, 0).desc)
    }
    world2.step()

    for (const laneX of [-4.5, 0, 4.5]) {
      for (const laneY of [1.5, 6.0]) {
        const throughHit = world2.castRay(new RAPIER.Ray({ x: laneX, y: laneY, z: -30 }, { x: 0, y: 0, z: 1 }), 60, true)
        expect(throughHit, `clear lane at x=${laneX}, y=${laneY}`).toBeNull()
      }
    }
    // Check that side piers actually block colliders at the pier belt (y = 2.0).
    let pierSumX = 0, pierVerts = 0
    for (const c of arcadeStoneCols) {
      if (!c.points) continue
      let maxY = -Infinity
      for (let i = 1; i < c.points.length; i += 3) if (c.points[i] > maxY) maxY = c.points[i]
      if (maxY < 5) continue
      for (let i = 0; i < c.points.length; i += 3) {
        if (c.points[i] > 0 && Math.abs(c.points[i + 1] - 2.0) < 3.0) {
          pierSumX += c.points[i]
          pierVerts++
        }
      }
    }
    const pierColliderX = pierVerts > 0 ? pierSumX / pierVerts : 8.0
    const pierHit = world2.castRay(new RAPIER.Ray({ x: pierColliderX, y: 2.0, z: -30 }, { x: 0, y: 0, z: 1 }), 60, true)
    expect(pierHit, `solid pier collider at x=${pierColliderX.toFixed(1)}`).not.toBeNull()
    world2.free()
  })

  it('declutters spawns and ensures launch-ramps have clean lead-ups and never aim into close cliffs (#168, #175)', () => {
    const n = { x: 0, y: 0, z: 0 }
    for (const planet of PLANETS) {
      for (const seed of [1, 17, 42]) {
        applyPlanet(planet.id, seed)
        const s = currentTerrainSettings()
        const sea = worldLavaAltitude.value
        const data = sharedTerrain(seed, s)
        const sampler = new HeightSampler(data)
        const archs = data.architectures ?? []
        const wet = data.settings.dry <= 0

        // #168 Part 1: at most 1 architectural structure within 410 m of any spawn pad.
        for (const sp of data.layout.spawns) {
          const nearCount = archs.filter((a) => Math.hypot(wrapDelta(a.x, sp.x, data.size), wrapDelta(a.z, sp.z, data.size)) < 410).length
          expect(nearCount, `${planet.id} seed ${seed} spawn cluster`).toBeLessThanOrEqual(1)
        }

        // #175: every launch-ramp has a drivable approach and never points straight into a close cliff wall.
        for (const arch of archs) {
          if (arch.kind !== 'launch-ramp') continue
          const rx = -arch.dirZ
          const rz = arch.dirX

          // Only connected jumps have a painted road leading to the entrance.
          const entryX = arch.x - arch.dirX * 17
          const entryZ = arch.z - arch.dirZ * 17
          expect(data.roads.some(road => road.kind === 'ramp' &&
            distanceToPolyline(road.points, false, entryX, entryZ) < 0.01),
          `${planet.id} seed ${seed} road meets launch ramp`).toBe(!arch.freestanding)

          // Straight approach runway behind the ramp (-10 to -54 m).
          let prevY = arch.y
          let prevD = 0
          for (const d of [10, 18, 28, 40, 54]) {
            const bx = arch.x - arch.dirX * d
            const bz = arch.z - arch.dirZ * d
            const by = sampler.heightAt(bx, bz)
            if (wet) expect(by - sea, `${planet.id} seed ${seed} runway sea clearance at -${d}`).toBeGreaterThanOrEqual(1.0)
            expect(Math.abs(by - prevY) / (d - prevD), `${planet.id} seed ${seed} runway grade at -${d}`).toBeLessThanOrEqual(0.28)
            expect(sampler.normalAt(bx, bz, n).y, `${planet.id} seed ${seed} runway slope at -${d}`).toBeGreaterThanOrEqual(0.83)
            prevY = by
            prevD = d
          }

          // Forward flight corridor (+22 to +200 m, width +/-9 m) never strikes a close rising cliff wall.
          for (const d of [22, 34, 48, 64, 82, 104, 130, 158, 188]) {
            for (const lat of [-9, 0, 9]) {
              const fx = arch.x + arch.dirX * d + rx * lat
              const fz = arch.z + arch.dirZ * d + rz * lat
              const fy = sampler.heightAt(fx, fz)
              const fny = sampler.normalAt(fx, fz, n).y
              if (d <= 74) {
                expect(fy, `${planet.id} seed ${seed} near ceiling at +${d}`).toBeLessThanOrEqual(arch.y + 3.0)
              } else if (d <= 158) {
                expect(fy, `${planet.id} seed ${seed} mid ceiling at +${d}`).toBeLessThanOrEqual(arch.y + 8.8)
                if (fy > arch.y + 2.2) {
                  expect(fny, `${planet.id} seed ${seed} mid cliff slope at +${d}`).toBeGreaterThanOrEqual(0.79)
                }
              } else {
                expect(fy, `${planet.id} seed ${seed} far ceiling at +${d}`).toBeLessThanOrEqual(arch.y + 11.2)
                if (fy > arch.y + 4.2) {
                  expect(fny, `${planet.id} seed ${seed} far cliff slope at +${d}`).toBeGreaterThanOrEqual(0.77)
                }
              }
            }
          }
        }
      }
    }

    // Real Rapier raycasts along ballistic launch arcs from alpine seed 4 launch-ramps.
    applyPlanet('alpine', 4)
    const alpine = sharedTerrain(4, currentTerrainSettings())
    const rWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    createTerrainCollider(rWorld, alpine)
    rWorld.step()
    try {
      const ramps = (alpine.architectures ?? []).filter((a) => a.kind === 'launch-ramp')
      expect(ramps.length).toBeGreaterThan(0)
      for (const ramp of ramps) {
        // March parabolic flight segments from lip (d = 17 m, y = ramp.y + 6.5 m) at 38 m/s, ~24 deg.
        const v0 = 38
        const cosA = 0.91
        const sinA = 0.41
        let minClearance = Infinity
        for (let t = 0.15; t <= 2.4; t += 0.15) {
          const dHoriz = 17 + v0 * cosA * t
          const arcY = ramp.y + 6.5 + v0 * sinA * t - 0.5 * 9.81 * t * t
          const px = ramp.x + ramp.dirX * dHoriz
          const pz = ramp.z + ramp.dirZ * dHoriz
          const hit = rWorld.castRay(new RAPIER.Ray({ x: px, y: 1200, z: pz }, { x: 0, y: -1, z: 0 }), 2000, true)
          expect(hit).not.toBeNull()
          const groundY = 1200 - hit!.timeOfImpact
          minClearance = Math.min(minClearance, arcY - groundY)
        }
        expect(minClearance, 'ballistic flight arc clears terrain without slamming into a cliff').toBeGreaterThan(2.5)
      }
    } finally {
      rWorld.free()
    }
  }, 180000)
})
