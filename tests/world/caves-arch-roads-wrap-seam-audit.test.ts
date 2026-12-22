import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { nearCavern, nearOneCavern, nearWeldedRock } from '../../src/world/terrain/caves/cavernLayout'
import { cavernMagmaPoolSurfaceAt, magmaBasinDrop, type CavernPlacement } from '../../src/world/terrain/caves/cavernShape'
import { insideEnclosureAt, insideSpringHood, nearEnclosurePlan } from '../../src/world/terrain/caves/enclosurePlan'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { buildAccessGrids, skyAccessAt } from '../../src/world/terrain/caves/skyAccess'
import { followSkyAccess, nearestUnbuilt, setSkyAccessGrids, skyAccessHere, skyAccessSlotsInUse } from '../../src/world/terrain/caves/skyAccessNodes'
import { gridDistanceAt } from '../../src/world/terrain/caves/skyAccessParams'
import { caveBounce } from '../../src/world/terrain/caves/caveBounce'
import { archDraftIntensityAt, archSlipstreamForceAt, type ArchPlacement } from '../../src/world/terrain/archLayout'
import { NaturalArches } from '../../src/world/terrain/NaturalArches'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'

beforeAll(initPhysics)

afterEach(() => {
  setSkyAccessGrids([], 0)
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  caveBounce.value = caveBounce.def.default
})

function buildDesertData(): TerrainData {
  applyPlanet('desert', 4, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(4, {
    ...currentTerrainSettings(),
    caves: 1,
    spaceBases: 1,
  })
  sealSeam(data)
  return data
}

describe('caverns, grottos, arches, and Space Bases toroidal wrap-seam & non-finite guards', () => {
  it('nearCavern, nearWeldedRock, enclosurePlan, and supportBelowAt never invert NaN into true or poison results', () => {
    const data = buildDesertData()
    applyRealHoleOpenings(data)
    const c = data.caverns?.[0]
    expect(c).toBeDefined()

    // Non-finite coordinates must NEVER report inside a cavern or enclosure.
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(nearCavern(data, bad, 0, 0)).toBe(false)
      expect(nearCavern(data, 0, bad, 0)).toBe(false)
      expect(nearCavern(data, bad, bad, 0)).toBe(false)
      expect(nearOneCavern(data, c!, 0, 0, bad)).toBe(false)
      expect(nearOneCavern(data, c!, c!.centreX, c!.centreZ, 0, bad)).toBe(false)
      expect(nearWeldedRock(data, bad, 0)).toBe(false)
      expect(insideEnclosureAt(data, bad, 5, 0)).toBe(false)
      expect(insideEnclosureAt(data, c!.centreX, bad, c!.centreZ)).toBe(false)
      expect(nearEnclosurePlan(data, bad, bad, 0)).toBe(false)
      expect(nearEnclosurePlan(data, c!.centreX, c!.centreZ, 0, bad)).toBe(false)

      const sup = supportBelowAt(data, bad, 10, 0, 12)
      expect(sup.kind).toBe('exterior')
      expect(sup.y).toBe(12)
    }

    if (data.caves && data.caves.length > 0) {
      expect(insideSpringHood(data.caves[0], Number.NaN, 5, 0, data.size)).toBe(false)
    }

    // Valid toroidal wrapped coordinates (+size) still match the canonical cavern placement.
    expect(nearOneCavern(data, c!, c!.centreX + data.size, c!.centreZ - data.size, 0)).toBe(
      nearOneCavern(data, c!, c!.centreX, c!.centreZ, 0),
    )
  })

  it('skyAccessAt, skyAccessHere, followSkyAccess, nearestUnbuilt, and gridDistanceAt handle wrap seams and non-finite coords safely', () => {
    const data = buildDesertData()
    const grids = buildAccessGrids(data)
    expect(grids.length).toBeGreaterThan(0)
    setSkyAccessGrids(grids, data.size)

    const g = grids[0]
    // Canonical vs wrapped (+size) sky access must match identically.
    const sampleX = g.centreX
    const sampleY = g.baseY + 1
    const sampleZ = g.centreZ
    const canonical = skyAccessAt(grids, sampleX, sampleY, sampleZ, 12, 0.03, data.size)
    const wrapped = skyAccessAt(grids, sampleX + data.size, sampleY, sampleZ - data.size, 12, 0.03, data.size)
    expect(wrapped).toBeCloseTo(canonical, 6)
    expect(skyAccessHere(sampleX + data.size, sampleY, sampleZ - data.size)).toBeCloseTo(
      skyAccessHere(sampleX, sampleY, sampleZ),
      6,
    )

    // Non-finite queries must return open sky (1) / 0 distance and never leave NaN in live slots.
    expect(gridDistanceAt(g, Number.NaN, sampleY, sampleZ)).toBe(0)
    expect(gridDistanceAt(g, sampleX, Number.NaN, sampleZ)).toBe(0)
    expect(gridDistanceAt(g, sampleX, sampleY, sampleZ, Number.NaN)).toBe(0)
    expect(skyAccessAt(grids, Number.NaN, sampleY, sampleZ, 12, 0.03, data.size)).toBe(1)
    expect(skyAccessHere(Number.NaN, sampleY, sampleZ)).toBe(1)
    expect(nearestUnbuilt(Number.NaN, 0, new Set())).toBe(-1)

    followSkyAccess(Number.NaN, Number.POSITIVE_INFINITY)
    expect(skyAccessSlotsInUse()).toBe(0)
    followSkyAccess(sampleX + data.size, sampleZ - data.size)
    expect(skyAccessSlotsInUse()).toBeGreaterThan(0)
  })

  it('cavernMagmaPoolSurfaceAt and magmaBasinDrop handle wrapped tile coordinates and reject non-finite coords', () => {
    const fakeCavern = {
      magmaPool: { x: 1020, z: -1020, radius: 12, surface: 18.5 },
    } as unknown as CavernPlacement

    // Across the ±1024 m seam: (-1026, +1026) is only ~2.8 m from (1020, -1020) on a 2048 m world.
    expect(cavernMagmaPoolSurfaceAt([fakeCavern], -1026, 1026, -Infinity, 2048)).toBe(18.5)
    expect(magmaBasinDrop(fakeCavern, -1026, 1026, 2048)).toBeGreaterThan(0.5)

    // Non-finite coordinates return fallback / 0 cleanly.
    expect(cavernMagmaPoolSurfaceAt([fakeCavern], Number.NaN, 0, -5, 2048)).toBe(-5)
    expect(magmaBasinDrop(fakeCavern, Number.NaN, 0, 2048)).toBe(0)
  })

  it('Caverns.setSun measures cave bounce light across the ±1024 m wrap seam and guards non-finite sun/dt/syncColliders', () => {
    const data = buildDesertData()
    const c = data.caverns?.[0]
    expect(c).toBeDefined()
    const world = createWorld(9.81)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const sampler = new HeightSampler(data)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const origBounce = caveBounce.value
    params.set(caveBounce.def.id, 1.5)
    // Position camera one full tile (+size) away so raw (cam.x - entry.colX) is 2048 > SUN_NEAR (600),
    // while toroidal wrapDelta is 0 m!
    camera.position.set(c!.centreX + data.size, c!.y + 10, c!.centreZ)
    const caverns = new Caverns(scene, world, sampler, camera, look, rock, true, false)
    try {
      caverns.setSun({ x: Number.NaN, y: 1, z: 0 })
      caverns.syncColliders(Number.NaN, Number.POSITIVE_INFINITY)
      caverns.update(Number.POSITIVE_INFINITY)
      expect(Number.isFinite(rock.clock.value)).toBe(true)

      // Measure sun across the wrap seam: sun.measured must become true for the seam-adjacent cavern!
      caverns.setSun({ x: -c!.dirX, y: 0.45, z: -c!.dirZ })
      const entries = (caverns as unknown as { entries: { placement: CavernPlacement; sun: { measured: boolean } }[] }).entries
      const target = entries.find(e => e.placement === c)!
      expect(target.sun.measured).toBe(true)
    } finally {
      caverns.dispose()
      rock.dispose()
      look.material.dispose()
      world.free()
      params.set(caveBounce.def.id, origBounce)
    }
  })

  it('archSlipstreamForceAt, NaturalArches, and SpaceBaseSystem ignore non-finite coordinates and dt without poisoning clock or forces', () => {
    const data = buildDesertData()
    const arch: ArchPlacement = {
      x: 1022, y: 10, z: 0, yaw: 0, halfSpan: 10, archHeight: 14, pierRadius: 3, crownThick: 3,
      footLeftY: 10, footRightY: 10, roadSpanning: false, ice: false, seed: 42,
    }
    data.arches = [arch]

    // Valid wrapped query across +1024 -> -1024 seam produces finite positive slipstream.
    const out = { x: 0, y: 0, z: 0 }
    const wrappedIntensity = archSlipstreamForceAt(data, -1026, 12, 0, out, 0, 20, 1)
    expect(wrappedIntensity).toBeGreaterThan(0)
    expect(Number.isFinite(out.x + out.z)).toBe(true)

    // Non-finite coordinates or strength must return 0 and never poison `out`.
    const nanOut = { x: 1, y: 2, z: 3 }
    expect(archSlipstreamForceAt(data, Number.NaN, 12, 0, nanOut, 0, 20, 1)).toBe(0)
    expect(archSlipstreamForceAt(data, 1022, Number.NaN, 0, nanOut, 0, 20, 1)).toBe(0)
    expect(archSlipstreamForceAt(data, 1022, 12, 0, nanOut, 0, 20, Number.NaN)).toBe(0)
    expect(archDraftIntensityAt(data, Number.POSITIVE_INFINITY, 12, 0, 0, 20, 1)).toBe(0)
    expect(nanOut).toEqual({ x: 1, y: 2, z: 3 })

    // NaturalArches & SpaceBaseSystem stay finite under hostile dt and syncColliders.
    const world = createWorld(9.81)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const sampler = new HeightSampler(data)
    const arches = new NaturalArches(scene, world, sampler, camera)
    const bases = new SpaceBaseSystem(scene, world, sampler, camera, true)
    try {
      arches.syncColliders(Number.NaN, Number.POSITIVE_INFINITY)
      bases.syncColliders(Number.NaN, Number.NEGATIVE_INFINITY)
      bases.update(Number.NaN)
      bases.update(Number.POSITIVE_INFINITY)
      bases.update(-1)
      bases.update(0.016)
      const clock = (bases as unknown as { clock: { value: number } }).clock.value
      expect(Number.isFinite(clock)).toBe(true)
      expect(clock).toBeCloseTo(0.016, 5)
    } finally {
      bases.dispose()
      arches.dispose()
      world.free()
    }
  })
})
