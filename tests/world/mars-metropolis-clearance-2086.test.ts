/**
 * Hard roadway clearance, bridge headroom, procedural asset, and clean disposal invariants
 * for the Protopian Solarpunk Mars Metropolis (#2086) and patched Rift district (`district.ts`).
 *
 * Sweeps 12 real Rift seeds including the reported regression seed (`643482`, `before_nye11.jpg`)
 * to prove:
 *  1. ZERO Mars Metropolis lots, overlook belvederes, arch piers, or canyon vault walls intrude
 *     on ANY `data.roads` polyline, `data.roadDist` grid cell, or `data.riftTraffic.points` lane.
 *  2. ZERO legacy `riftColony/district.ts` `homeSites()` footprints intrude on `data.roads`,
 *     `data.roadDist`, or `data.riftTraffic.points`.
 *  3. EVERY over-road gateway arch, canyon tunnel vault, and elevated spiral boulevard crossing
 *     preserves >= 9 m vertical headroom above the roadway surface.
 *  4. Zero bitmap textures, `fog = true`, `applyCurve` enabled, `registerAcrossWater` sorted on
 *     every transparent mesh, clean public naming (no disallowed public words or "colony"),
 *     modular Lane 2–5 plug-in hooks, and zero leaked scene/water-sort/Rapier resources on dispose.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../src/core/physics'
import { planetById } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { finishRift } from '../../src/world/riftTraffic/plan'
import { homeSites } from '../../src/world/architecture/riftColony/district'
import { trackedAcrossWater, unsortedTransparent } from '../../src/world/water/acrossSurface'
import {
  ARCH_MIN_HEADROOM_M,
  MARS_METROPOLIS_PALETTE,
  MIN_BRIDGE_HEADROOM_M,
  MIN_ROAD_DIST_CLEARANCE_M,
  buildArchesAndPortalsGeometry,
  buildMarsMetropolisPlan,
  createRoadClearanceChecker,
  mountMarsMetropolis,
  verifyMetropolisPlanClearance,
  type MetropolisDistrictMount,
  type MetropolisLaneContext,
  type MetropolisSite,
} from '../../src/world/architecture/marsMetropolis'
// @ts-expect-error untyped ESM helper in tools/lib
import { bannedWords } from '../../tools/lib/public-words.mjs'

beforeAll(initPhysics)

/** 12 deterministic Rift seeds anchored on the reported road-intrusion seed 643482. */
const RIFT_SEEDS = [
  643482,
  5,
  26,
  102488,
  373048,
  522585,
  609368,
  894493,
  1337,
  424242,
  777001,
  900123,
] as const

interface BuiltRiftWorld {
  readonly seed: number
  readonly data: TerrainData
  readonly sampler: HeightSampler
  readonly site: MetropolisSite
}

const builtWorlds = new Map<number, BuiltRiftWorld>()

function buildRiftWorld(seed: number): BuiltRiftWorld {
  const cached = builtWorlds.get(seed)
  if (cached) return cached
  const planet = planetById('ares')!
  const data = generateTerrain(seed, settingsForRecipe(planet))
  sealSeam(data)
  applyRealHoleOpenings(data)
  const sea = Number(planet.values['world.lavaAltitude'])
  finishRift(data, sea)
  const sampler = new HeightSampler(data)
  const town = data.riftTraffic?.town
  const fallback = materializationPointOf(sampler)
  const center = town
    ? { x: town.x, y: sampler.heightAt(town.x, town.z), z: town.z }
    : { x: fallback.x, y: sampler.heightAt(fallback.x, fallback.z), z: fallback.z }
  const site: MetropolisSite = {
    center,
    yaw: town?.yaw ?? fallback.heading,
    axis: town?.axis,
    seed,
    radius: 275,
    ground: sampler,
    palette: MARS_METROPOLIS_PALETTE,
  }
  const built: BuiltRiftWorld = { seed, data, sampler, site }
  builtWorlds.set(seed, built)
  return built
}

describe('Mars Metropolis (#2086) roadway clearance & Grand Synthesis invariants', () => {
  it('keeps ZERO Metropolis lots, piers, vaults, or legacy Rift homes on ANY road across 12 Rift seeds including 643482', () => {
    for (const seed of RIFT_SEEDS) {
      const { data, sampler, site } = buildRiftWorld(seed)
      const clearance = createRoadClearanceChecker(sampler)
      expect(clearance.guardedRoadCount, `seed ${seed} must guard planet roads`).toBeGreaterThan(0)

      const plan = buildMarsMetropolisPlan(site, clearance)
      expect(plan.outerRadius).toBeGreaterThanOrEqual(265)
      expect(plan.outerRadius).toBeLessThanOrEqual(285)
      expect(plan.lots.length, `seed ${seed} dense citadel lots`).toBeGreaterThanOrEqual(18)

      // Exhaustive verification across lots, overlook, arch piers, vault cheek walls, and >= 9 m headroom.
      const audit = verifyMetropolisPlanClearance(plan, clearance)
      expect(audit.violations, `seed ${seed} roadway clearance violations`).toEqual([])
      expect(audit.ok).toBe(true)

      // Independently verify every lot's roadDist grid clearance & terrain anchoring.
      for (const lot of plan.lots) {
        expect(clearance.sampleRoadDistGrid(lot.world.x, lot.world.z), `seed ${seed} ${lot.id}`).toBeGreaterThanOrEqual(
          MIN_ROAD_DIST_CLEARANCE_M,
        )
        expect(lot.footY).toBeLessThan(lot.world.y)
      }

      // Independently verify every over-road arch and canyon vault keeps >= 10.5 m (> 9 m) headroom.
      for (const arch of plan.arches) {
        expect(arch.headroom).toBeGreaterThanOrEqual(ARCH_MIN_HEADROOM_M)
        expect(arch.headroom).toBeGreaterThanOrEqual(MIN_BRIDGE_HEADROOM_M)
        expect(clearance.isFootprintClear(arch.leftPier.x, arch.leftPier.z, arch.pierRadius)).toBe(true)
        expect(clearance.isFootprintClear(arch.rightPier.x, arch.rightPier.z, arch.pierRadius)).toBe(true)
      }
      for (const vault of plan.portals) {
        expect(vault.headroom).toBeGreaterThanOrEqual(ARCH_MIN_HEADROOM_M)
        expect(vault.headroom).toBeGreaterThanOrEqual(MIN_BRIDGE_HEADROOM_M)
      }

      // Immediate fix verification: patched `riftColony/district.ts` `homeSites()` never places
      // any Lantern Garden tower on `data.roads`, `data.roadDist`, or `data.riftTraffic.points`.
      if (data.riftTraffic?.town) {
        const town = data.riftTraffic.town
        const axis = town.axis ?? { x: 1, z: 0 }
        const ring = [new THREE.Vector3(axis.z, 0, -axis.x)]
        for (let i = 1; i < 128; i++) {
          const { x, z } = ring[i - 1]
          ring.push(
            new THREE.Vector3(
              0.9987954562051724 * x - 0.049067674327418015 * z,
              0,
              0.049067674327418015 * x + 0.9987954562051724 * z,
            ),
          )
        }
        const point = (i: number, r: number, y: number) => {
          const a = ring[(i + 128) % 128]
          return new THREE.Vector3(a.x * r, y, a.z * r)
        }
        const homes = homeSites(town, sampler, point)
        for (const home of homes) {
          const wx = town.x + home.p.x
          const wz = town.z + home.p.z
          const roadSample = clearance.distanceToRoad(wx, wz)
          // Footing outer rim (home.r + 4) must remain strictly outside the flat roadway.
          expect(roadSample.roadDistGrid, `seed ${seed} legacy home roadDist`).toBeGreaterThanOrEqual(11)
          expect(roadSample.polylineDist, `seed ${seed} legacy home polylineDist`).toBeGreaterThanOrEqual(home.r + 4 + 9)
        }
      }
    }
  }, 120_000)

  it('produces bit-identical deterministic masterplans on repeated calls for Seed 643482', () => {
    const { sampler, site } = buildRiftWorld(643482)
    const planA = buildMarsMetropolisPlan(site, createRoadClearanceChecker(sampler))
    const planB = buildMarsMetropolisPlan(site, createRoadClearanceChecker(sampler))
    expect(planA.lots.map(l => [l.id, l.world.x, l.world.y, l.world.z, l.radius])).toEqual(
      planB.lots.map(l => [l.id, l.world.x, l.world.y, l.world.z, l.radius]),
    )
    expect(planA.arches.map(a => [a.id, a.center.x, a.center.y, a.center.z, a.headroom])).toEqual(
      planB.arches.map(a => [a.id, a.center.x, a.center.y, a.center.z, a.headroom]),
    )
  })

  it('enforces >= 9 m bridge headroom strictly across toroidal seam crossings', () => {
    const size = 2048
    const roadY = 18
    const ground: MetropolisSite['ground'] = {
      heightAt: () => roadY,
      data: {
        seed: 99,
        size,
        resolution: 65,
        cell: size / 64,
        roads: [
          {
            kind: 'plain',
            closed: false,
            width: 11,
            fords: [],
            points: [
              { x: 1018, y: roadY, z: 0 },
              { x: -1018, y: roadY, z: 0 },
            ],
          },
        ],
        roadDist: new Float32Array(65 * 65).fill(64),
      },
    }
    const checker = createRoadClearanceChecker(ground)
    // Seam point directly on the wrapped road must be rejected for ground footprints.
    expect(checker.isFootprintClear(1023, 0, 8)).toBe(false)
    expect(checker.isFootprintClear(-1023, 0, 8)).toBe(false)
    // Clear shoulder well off the road is allowed.
    expect(checker.isFootprintClear(1023, 40, 8)).toBe(true)

    // Bridge headroom check: 8.5 m fails, 9.2 m passes.
    const tooLow = checker.checkBridgeHeadroom(1023, 0, 12, roadY + 8.5)
    expect(tooLow.ok).toBe(false)
    expect(tooLow.minHeadroom).toBeLessThan(MIN_BRIDGE_HEADROOM_M)

    const safe = checker.checkBridgeHeadroom(1023, 0, 12, roadY + 10.5)
    expect(safe.ok).toBe(true)
    expect(safe.minHeadroom).toBeGreaterThanOrEqual(MIN_BRIDGE_HEADROOM_M)
  })

  it('builds procedural LOD0..3 arches, uses curved fogged bitmap-free materials, sorts transparent glass, mounts hooks, and disposes cleanly', () => {
    const { site } = buildRiftWorld(643482)
    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    let hookDraws = 0
    let hookFixed = 0
    let hookDisposed = false
    let receivedCtx: MetropolisLaneContext | null = null

    const beforeTracked = trackedAcrossWater().size
    const mounted = mountMarsMetropolis(
      { ...site, scene, world },
      {
        mountCoreAndArcologies(ctx): MetropolisDistrictMount {
          receivedCtx = ctx
          const g = new THREE.Group()
          g.name = 'Spoketown Conservatory Plug-In Stub'
          return {
            group: g,
            colliders: [],
            draw() { hookDraws++ },
            fixedUpdate() { hookFixed++ },
            occupied() { return false },
            dispose() { hookDisposed = true; g.removeFromParent() },
          }
        },
      },
    )

    try {
      expect(receivedCtx).not.toBeNull()
      expect(receivedCtx!.plan).toBe(mounted.plan)
      expect(receivedCtx!.clearance).toBe(mounted.clearance)
      expect(receivedCtx!.materials).toBe(mounted.materials)

      // Zero bitmap textures, fog = true, applyCurve enabled on every shared Metropolis material.
      const mats = [
        mounted.materials.solid,
        mounted.materials.arch,
        mounted.materials.glass,
        mounted.materials.foliage,
        mounted.materials.water,
      ]
      for (const m of mats) {
        expect(m.fog, `${m.name} must enable shared atmosphere fog`).toBe(true)
        expect((m as { curved?: boolean }).curved, `${m.name} must apply round-planet curve`).toBe(true)
        expect(m.map).toBeNull()
        expect(m.normalMap).toBeNull()
        expect(m.roughnessMap).toBeNull()
        expect(m.metalnessMap).toBeNull()
        expect(m.emissiveMap).toBeNull()
      }

      // Check LOD0..3 triangle ordering and finite attributes when arches/vaults exist.
      const built = buildArchesAndPortalsGeometry(mounted.plan, MARS_METROPOLIS_PALETTE)
      const triCounts = built.lodGeometries.map(g => (g?.getIndex()?.count ?? 0) / 3)
      if (mounted.plan.arches.length + mounted.plan.portals.length > 0) {
        expect(triCounts[0]).toBeGreaterThan(0)
        expect(triCounts[0]).toBeGreaterThanOrEqual(triCounts[1])
        expect(triCounts[1]).toBeGreaterThanOrEqual(triCounts[2])
        expect(triCounts[2]).toBeGreaterThanOrEqual(triCounts[3])
        for (const g of built.lodGeometries) {
          if (!g) continue
          for (const attr of Object.values(g.attributes)) {
            expect(Array.from(attr.array).every(Number.isFinite)).toBe(true)
          }
          g.dispose()
        }
        built.glassGeometry?.dispose()
      }

      // Every transparent mesh in the scene must be registered with acrossSurface (water sort invariant #736).
      expect(unsortedTransparent(scene)).toEqual([])

      // Player-facing mesh and site labels must contain ZERO disallowed public words or "colony".
      const labels: string[] = [
        mounted.group.name,
        ...mounted.plan.arches.map(a => a.label),
        ...mounted.plan.portals.map(p => p.label),
      ]
      mounted.group.traverse(o => { if (o.name) labels.push(o.name) })
      for (const label of labels) {
        expect(bannedWords(label), `public word check failed for "${label}"`).toEqual([])
        expect(/\bcolony\b/i.test(label), `forbidden word "colony" in "${label}"`).toBe(false)
      }

      // Exercise draw & fixedUpdate across LOD transitions and night transitions.
      const cam = new THREE.Vector3(mounted.plan.center.x + 60, mounted.plan.center.y + 25, mounted.plan.center.z + 60)
      mounted.draw(0.016, cam, 0.85, 123.4)
      mounted.fixedUpdate(cam)
      expect(mounted.materials.nightUniform.value).toBeCloseTo(0.85)
      expect(mounted.materials.clockUniform.value).toBeCloseTo(123.4)
      expect(hookDraws).toBe(1)
      expect(hookFixed).toBe(1)

      // Move camera far away to exercise LOD3 switch + toroidal wrap.
      cam.set(mounted.plan.center.x + 950, mounted.plan.center.y + 80, mounted.plan.center.z)
      mounted.draw(0.016, cam, 0.1, 124.0)
      mounted.fixedUpdate(cam)
      expect(hookDraws).toBe(2)
      expect(hookFixed).toBe(2)
    } finally {
      mounted.dispose()
      world.free()
    }

    expect(hookDisposed).toBe(true)
    expect(scene.children).toHaveLength(0)
    expect(trackedAcrossWater().size).toBe(beforeTracked)
  }, 30_000)
})
