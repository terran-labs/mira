import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, RAPIER, createWorld } from '../../src/core/physics'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { SPAWN_BLEND_RADIUS, defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildCaveHoodGeometry, SpringCaves } from '../../src/world/terrain/SpringCaves'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { worldSpringCaves } from '../../src/world/terrain/springCaveLayout'
import { applyPlanet } from '../../src/world/planets'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

beforeAll(initPhysics)
afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(worldSpringCaves.def.id, worldSpringCaves.def.default)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

const TEST_BIOMES = ['volcanic', 'alpine', 'desert', 'archipelago', 'ice', 'badlands', 'swamp', 'obsidian'] as const

describe('mountain spring caves (#132)', () => {
  it('deterministically places caves on wet/volcanic river springs and places none on dry worlds', () => {
    let biomesWithCaves = 0
    for (const biome of TEST_BIOMES) {
      applyPlanet(biome, 1)
      const settings = currentTerrainSettings()
      const a = sharedTerrain(1, settings)
      const b = generateTerrain(1, settings)
      expect(a.caves).toEqual(b.caves)
      if ((a.caves?.length ?? 0) > 0) biomesWithCaves++
      for (const c of a.caves ?? []) {
        expect([c.x, c.y, c.z, c.surfaceY, c.frontSurfaceY, c.dirX, c.dirZ, c.halfWidth, c.archHeight, c.depthBack, c.depthFront]).toSatisfy(
          (vals: number[]) => vals.every(Number.isFinite),
        )
        expect(c.halfWidth).toBeGreaterThan(4.5)
        expect(c.archHeight).toBeGreaterThan(5.0)
        expect(c.depthFront).toBeGreaterThan(2.0)
        expect(c.clearRadius).toBeGreaterThan(c.halfWidth)
        // Must sit at a non-overflow river source.
        const matchingRiver = a.lava.rivers.find((r) => !r.overflow && r.source?.x === c.poolX && r.source.z === c.poolZ)
        expect(matchingRiver).toBeTruthy()
      }
    }
    expect(biomesWithCaves).toBeGreaterThanOrEqual(4)

    applyPlanet('moon', 1)
    const moon = sharedTerrain(1, currentTerrainSettings())
    expect(moon.caves).toEqual([])
  })

  it('respects road, spawn, caldera, and neighbor clearances and keeps alcove floors valid for river drape and localSafety', () => {
    for (const biome of ['volcanic', 'alpine', 'archipelago'] as const) {
      for (const seed of [1, 3]) {
        applyPlanet(biome, seed)
        const settings = currentTerrainSettings()
        // The ground just before and just after the caves are cut, in one build. Two whole worlds, one without
        // caves, also differ by what later passes make of that: a cavern may choose other ground (#1009).
        let uncut = new Float32Array(), cut = uncut
        const d = generateTerrain(seed, settings, {
          passes: defaultPasses().map((p) => p.name !== 'springCaves' ? p : {
            ...p,
            run(data, working) { uncut = data.heights.slice(); p.run(data, working); cut = data.heights.slice() },
          }),
        })
        const s = new HeightSampler(d)
        const caves = d.caves ?? []
        for (let i = 0; i < caves.length; i++) {
          const c = caves[i]
          const ground = s.heightAt(c.x, c.z)
          expect(ground).toBeLessThan(c.surfaceY)
          // No grid cell in the cave's footprint is carved below `min(before, floorY)` of nearby caves.
          const minNearbyFloor = caves.reduce(
            (minY, o) => (Math.hypot(o.x - c.x, o.z - c.z) < 60 ? Math.min(minY, o.y) : minY),
            c.y,
          )
          const half = d.size / 2
          const cix = Math.max(0, Math.min(d.resolution - 1, Math.round((c.x + half) / d.cell)))
          const ciz = Math.max(0, Math.min(d.resolution - 1, Math.round((c.z + half) / d.cell)))
          for (let dz = -3; dz <= 3; dz++) {
            for (let dx = -3; dx <= 3; dx++) {
              const ix = Math.max(0, Math.min(d.resolution - 1, cix + dx))
              const iz = Math.max(0, Math.min(d.resolution - 1, ciz + dz))
              const idx = iz * d.resolution + ix
              // Pillar 2 two-tier vaulted caverns (#569) raise dry granite shore walkways up to surfaceY + 0.95 m
              // and carve the central interior spring pool basin down to surfaceY - 2.6 m.
              const maxAllowed = c.outletHalfWidth !== undefined
                ? Math.max(uncut[idx], c.surfaceY + 1.1)
                : uncut[idx]
              const minAllowed = c.outletHalfWidth !== undefined
                ? Math.min(uncut[idx], minNearbyFloor, c.surfaceY - 2.7)
                : Math.min(uncut[idx], minNearbyFloor)
              expect(cut[idx]).toBeLessThanOrEqual(maxAllowed + 1e-5)
              expect(cut[idx]).toBeGreaterThanOrEqual(minAllowed - 1e-4)
            }
          }

          if (d.lava.lake) {
            expect(Math.hypot(c.x - d.lava.lake.x, c.z - d.lava.lake.z)).toBeGreaterThanOrEqual(d.lava.lake.radius + 20)
          }
          for (const pad of d.layout.spawns) {
            expect(Math.hypot(c.x - pad.x, c.z - pad.z)).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + 16)
          }
          for (const road of d.roads) {
            expect(distanceToPolyline(road.points, road.closed, c.x, c.z)).toBeGreaterThanOrEqual(ROAD_FLAT_HALF + ROAD_SHOULDER + 2.5)
          }
          for (let j = i + 1; j < caves.length; j++) {
            expect(Math.hypot(c.x - caves[j].x, c.z - caves[j].z)).toBeGreaterThanOrEqual(29.5)
          }
        }
      }
    }
  })

  it('clears trees and shrubs outside each cave clearing radius', () => {
    for (const biome of ['volcanic', 'alpine', 'archipelago', 'desert'] as const) {
      applyPlanet(biome, 1)
      const d = sharedTerrain(1, { ...currentTerrainSettings(), treeCover: 1 })
      const caves = d.caves ?? []
      if (!caves.length) continue
      for (let i = 0; i < d.trees.length; i += TREE_STRIDE) {
        const tx = d.trees[i]
        const tz = d.trees[i + 2]
        for (const c of caves) {
          const dist = Math.hypot(wrapDelta(tx, c.x, d.size), wrapDelta(tz, c.z, d.size))
          expect(dist).toBeGreaterThanOrEqual(c.clearRadius - 0.05)
        }
      }
    }
  })

  it('builds finite rock hood geometry, exposes precompile hooks, wraps Rapier colliders across seams, and toggles cleanly', () => {
    applyPlanet('volcanic', 1)
    const d = sharedTerrain(1, currentTerrainSettings())
    const caves = d.caves ?? []
    expect(caves.length).toBeGreaterThan(0)
    const sampler = new HeightSampler(d)
    const cave = caves[0]

    const geom = buildCaveHoodGeometry(cave, sampler, d.settings.look, 1e6)
    const pos = geom.getAttribute('position')
    const nor = geom.getAttribute('normal')
    const col = geom.getAttribute('color')
    const ao = geom.getAttribute('caveAO')
    const glow = geom.getAttribute('caveGlow')
    const vol = geom.getAttribute('volcanic')
    expect(pos.count).toBeGreaterThan(200)
    expect(ao).toBeTruthy()
    expect(vol).toBeTruthy()
    expect(vol.count).toBe(pos.count)
    for (let i = 0; i < pos.count * 3; i++) {
      expect(Number.isFinite(pos.array[i])).toBe(true)
      expect(Number.isFinite(nor.array[i])).toBe(true)
      expect(Number.isFinite(col.array[i])).toBe(true)
    }
    for (let i = 0; i < ao.count; i++) {
      expect(Number.isFinite(ao.array[i])).toBe(true)
    }
    for (let i = 0; i < glow.count; i++) {
      expect(Number.isFinite(glow.array[i])).toBe(true)
    }
    for (let i = 0; i < vol.count; i++) {
      expect(Number.isFinite(vol.array[i])).toBe(true)
      expect(vol.array[i]).toBeGreaterThanOrEqual(0)
      expect(vol.array[i]).toBeLessThanOrEqual(1)
    }
    geom.dispose()

    const scene = new THREE.Scene()
    const world = createWorld(9.81)
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(cave.x, cave.y + 4, cave.z + 20)
    const sys = new SpringCaves(scene, world, sampler, cam)
    try {
      const pre = [...sys.precompileMeshes()]
      const preQ = [...sys.precompileQualityMeshes()]
      expect(pre.length).toBe(caves.length)
      expect(preQ.length).toBe(caves.length)

      world.step()
      // Overhead ray outside cave mouth hits the solid rock roof cuboid above the cave stream floor.
      const frontX = cave.x + cave.dirX * (cave.depthFront * 0.45)
      const frontZ = cave.z + cave.dirZ * (cave.depthFront * 0.45)
      const roofHit = world.castRay(new RAPIER.Ray({ x: frontX, y: cave.y + cave.archHeight + 8, z: frontZ }, { x: 0, y: -1, z: 0 }), 30, true)
      expect(roofHit).not.toBeNull()
      const hitY = cave.y + cave.archHeight + 8 - roofHit!.timeOfImpact
      expect(hitY).toBeGreaterThan(cave.y + cave.archHeight - 0.5)

      // Crossing the world wrap seam shifts colliders by an exact whole tile.
      const wrappedX = cave.x + d.size
      const wrappedZ = cave.z - d.size
      sys.syncColliders(wrappedX, wrappedZ)
      world.step()
      const wrapHit = world.castRay(new RAPIER.Ray({ x: frontX + d.size, y: cave.y + cave.archHeight + 8, z: frontZ - d.size }, { x: 0, y: -1, z: 0 }), 30, true)
      expect(wrapHit).not.toBeNull()

      // Live disable turns off group visibility and Rapier colliders cleanly.
      params.set(worldSpringCaves.def.id, false)
      sys.syncColliders(wrappedX, wrappedZ)
      world.step()
      const offHit = world.castRay(new RAPIER.Ray({ x: frontX + d.size, y: cave.y + cave.archHeight + 8, z: frontZ - d.size }, { x: 0, y: -1, z: 0 }), 30, true)
      expect(offHit).toBeNull()
    } finally {
      sys.dispose()
      world.free()
    }
  })

  it('emits zero emissive glow on cold water spring caves while keeping warm magma glow on hot lava springs (#660)', () => {
    params.set(terrainCaves.def.id, 1)
    applyPlanet('alpine', 373048)
    const alpineData = sharedTerrain(373048, currentTerrainSettings())
    const alpineCaves = alpineData.caves ?? []
    expect(alpineCaves.length).toBeGreaterThan(0)
    const alpineSampler = new HeightSampler(alpineData)
    for (const c of alpineCaves) {
      expect(c.hot).toBe(false)
      const geom = buildCaveHoodGeometry(c, alpineSampler, alpineData.settings.look, 1e6)
      const glow = geom.getAttribute('caveGlow')
      for (let i = 0; i < glow.count; i++) expect(glow.array[i]).toBe(0)
      geom.dispose()
    }

    applyPlanet('volcanic', 1)
    const volcData = sharedTerrain(1, currentTerrainSettings())
    const volcCaves = volcData.caves ?? []
    expect(volcCaves.length).toBeGreaterThan(0)
    const volcSampler = new HeightSampler(volcData)
    const hotCave = volcCaves.find((c) => c.hot)
    expect(hotCave).toBeTruthy()
    const hotGeom = buildCaveHoodGeometry(hotCave!, volcSampler, volcData.settings.look, 1e6)
    const hotGlow = hotGeom.getAttribute('caveGlow')
    let minHot = Infinity, maxHot = -Infinity
    for (let i = 0; i < hotGlow.count; i++) {
      if (hotGlow.array[i] < minHot) minHot = hotGlow.array[i]
      if (hotGlow.array[i] > maxHot) maxHot = hotGlow.array[i]
    }
    expect(minHot).toBeGreaterThanOrEqual(0)
    expect(maxHot).toBeGreaterThan(0.2)
    hotGeom.dispose()

    // Welded cold water spring caves tag `springWaterBounce = 1` for daytime upward water bounce,
    // while welded hot lava spring caves leave it unset (#660).
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const sceneA = new THREE.Scene(), worldA = createWorld(9.81), cam = new THREE.PerspectiveCamera()
    const sysA = new SpringCaves(sceneA, worldA, alpineSampler, cam, look, rock)
    const sceneV = new THREE.Scene(), worldV = createWorld(9.81)
    const sysV = new SpringCaves(sceneV, worldV, volcSampler, cam, look, rock)
    try {
      const coldMeshes = [...sysA.precompileMeshes()]
      expect(coldMeshes.length).toBeGreaterThan(0)
      for (const m of coldMeshes) expect(m.userData.springWaterBounce).toBe(1)

      const volcMeshes = [...sysV.precompileMeshes()]
      expect(volcMeshes.length).toBeGreaterThan(0)
      let hotChecked = 0
      for (const m of volcMeshes) {
        const match = volcCaves.find(c => Math.hypot(c.x - m.position.x, c.z - m.position.z) < 1e-3)
        expect(match).toBeDefined()
        if (match?.hot) { expect(m.userData.springWaterBounce).toBeUndefined(); hotChecked++ }
      }
      expect(hotChecked).toBeGreaterThan(0)
    } finally {
      sysA.dispose(); sysV.dispose()
      worldA.free(); worldV.free()
      rock.dispose(); look.dispose()
    }
  })
})
