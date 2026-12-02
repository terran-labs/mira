import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { RAPIER, initPhysics, groups, GROUP_ALL, GROUP_TERRAIN } from '../../src/core/physics'
import { wrapDelta } from '../../shared/wrap'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import {
  type ArchitectureKind,
  type ArchitecturePlacement,
  worldArchitecture,
} from '../../src/world/terrain/architectureLayout'
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'
import { SPAWN_BLEND_RADIUS, defaultPasses, generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { params } from '../../shared/params'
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
  it('places deterministic grounded structures clear of spawns, roads, and landmarks on all 9 planets', () => {
    for (const planet of PLANETS) {
      applyPlanet(planet.id, 17)
      const settings = currentTerrainSettings()
      const a = sharedTerrain(17, settings)
      const b = generateTerrain(17, settings)
      expect(a.architectures, planet.id).toEqual(b.architectures)
      const archs = a.architectures ?? []
      expect(archs.length, `${planet.id} count`).toBeGreaterThanOrEqual(4)
      expect(archs.some(x => x.kind === 'launch-ramp'), `${planet.id} has launch-ramp`).toBe(true)

      const without = generateTerrain(17, settings, {
        passes: defaultPasses().filter(p => p.name !== 'architecture'),
      })
      expect(terrainChecksum(a), `${planet.id} checksum invariance`).toBe(terrainChecksum(without))

      for (const item of archs) {
        expect([item.x, item.y, item.z, item.dirX, item.dirZ, item.scale].every(Number.isFinite)).toBe(true)
        expect(Math.hypot(item.dirX, item.dirZ)).toBeCloseTo(1, 5)
        if (!a.settings.dry) expect(item.y, `${planet.id} ${item.kind}`).toBeGreaterThanOrEqual(2.0)

        for (const sp of a.layout.spawns) {
          const d = Math.hypot(wrapDelta(item.x, sp.x, a.size), wrapDelta(item.z, sp.z, a.size))
          expect(d, `${planet.id} spawn clearance`).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + item.radius + 15)
        }
        for (const r of a.roads) {
          const d = distanceToPolyline(r.points, r.closed, item.x, item.z)
          expect(d, `${planet.id} road clearance`).toBeGreaterThanOrEqual(ROAD_FLAT_HALF + item.radius + 5.5)
        }
        if (a.monument) {
          const dm = Math.hypot(wrapDelta(item.x, a.monument.x, a.size), wrapDelta(item.z, a.monument.z, a.size))
          expect(dm, `${planet.id} monument clearance`).toBeGreaterThanOrEqual(a.monument.radius + item.radius + 33)
        }
      }
    }
  })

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
          const p = s.position, n = s.normal
          const where = `${label} ${kind} seed ${seed}`
          expect(p.length, where).toBeGreaterThan(450)
          expect(p.length % 9, where).toBe(0)
          expect(p.every(Number.isFinite) && n.every(Number.isFinite), where).toBe(true)
          expect(s.color.every(Number.isFinite) && s.surf.every(Number.isFinite), where).toBe(true)

          let against = 0
          let minSolidY = Infinity
          for (let i = 0; i < p.length; i += 9) {
            const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2]
            const vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2]
            const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx
            for (let k = 0; k < 9; k += 3) {
              if (gx * n[i + k] + gy * n[i + k + 1] + gz * n[i + k + 2] <= 0) against++
            }
          }
          for (let i = 1; i < p.length; i += 3) if (p[i] < minSolidY) minSolidY = p[i]
          expect(against, where).toBe(0)
          expect(s.colliders.length, where).toBeGreaterThan(2)
          for (const c of s.colliders) {
            expect([...c.p, ...c.h, ...(c.q ?? [0, 0, 0, 1])].every(Number.isFinite), where).toBe(true)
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
    const launch = buildArchitectureShape({
      x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind: 'launch-ramp', look: 6, radius: 20, scale: 1, seed: 777,
    }, () => 0)
    const world1 = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    for (const c of launch.colliders) {
      const desc = (c.kind === 'cyl'
        ? RAPIER.ColliderDesc.cylinder(c.h[1], c.h[0])
        : RAPIER.ColliderDesc.cuboid(c.h[0], c.h[1], c.h[2])
      ).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(c.p[0], c.p[1], c.p[2])
      if (c.q) desc.setRotation({ x: c.q[0], y: c.q[1], z: c.q[2], w: c.q[3] })
      world1.createCollider(desc)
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
    const arcade = buildArchitectureShape({
      x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind: 'chevron-arcade', look: 5, radius: 24, scale: 1, seed: 303,
    }, () => 0)
    const world2 = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    for (const c of arcade.colliders) {
      const desc = (c.kind === 'cyl'
        ? RAPIER.ColliderDesc.cylinder(c.h[1], c.h[0])
        : RAPIER.ColliderDesc.cuboid(c.h[0], c.h[1], c.h[2])
      ).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(c.p[0], c.p[1], c.p[2])
      if (c.q) desc.setRotation({ x: c.q[0], y: c.q[1], z: c.q[2], w: c.q[3] })
      world2.createCollider(desc)
    }
    world2.step()

    for (const laneX of [-4.5, 0, 4.5]) {
      for (const laneY of [1.5, 6.0]) {
        const throughHit = world2.castRay(new RAPIER.Ray({ x: laneX, y: laneY, z: -30 }, { x: 0, y: 0, z: 1 }), 60, true)
        expect(throughHit, `clear lane at x=${laneX}, y=${laneY}`).toBeNull()
      }
    }
    // Check that side piers actually block colliders at the pier belt.
    const pierColliderX = Math.max(...arcade.colliders.map(c => Math.abs(c.p[0])))
    const pierHit = world2.castRay(new RAPIER.Ray({ x: pierColliderX, y: 2.0, z: -30 }, { x: 0, y: 0, z: 1 }), 60, true)
    expect(pierHit, `solid pier collider at x=${pierColliderX.toFixed(1)}`).not.toBeNull()
    world2.free()
  })
})
