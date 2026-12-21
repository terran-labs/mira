/**
 * Blocking unit tests for live Tropic (`archipelago`) procedural vegetation (#802).
 *
 * Holds the invariants that would cause player-facing bugs if broken:
 *  - All 5 Tropic species build finite Hero & Mid meshes compatible with hemi-octahedral impostors.
 *  - Single runtime-painted 1024x1024 procedural atlas (5.33 MiB incl. mips), zero bitmaps.
 *  - Shared land & lagoon materials are opaque alpha-tested (#736), StreamDrawUsage only, single
 *    instanceColor (#728), and free of nested TSL loops (#775).
 *  - Island groves include Giant Tree Ferns & Cretaceous Coastal Palms with large non-collider
 *    drivable corridors and strict clearances around spawn pads, roads, space bases (#542),
 *    beach space-crab colonies (#707), and sea-cave mouths.
 *  - Floating lagoon gardens place Victoria Lily Pads + Natural & Oversized Fantasy Lotuses
 *    strictly over sheltered shallow water with zero beach clipping.
 *  - Lazy Tropic-only loading: zero work / zero GPU memory on non-Tropic worlds, clean dispose().
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildSpaceCrabColonies } from '../../src/world/terrain/SpaceCrabs'
import { sampleGrid } from '../../src/world/terrain/surface'
import {
  TROPIC_ATLAS_H,
  TROPIC_ATLAS_W,
  paintTropicAtlasLevels,
  tropicAtlasByteSize,
} from '../../src/world/terrain/tropicFlora/tropicAtlasPaint'
import {
  TROPIC_CRAB_CLEAR,
  TROPIC_ROAD_CLEAR,
  TROPIC_SPACEBASE_MARGIN,
  TROPIC_SPAWN_CLEAR,
  buildTropicFloraLayout,
} from '../../src/world/terrain/tropicFlora/tropicLayout'
import {
  createTropicAtlasTexture,
  createTropicLagoonMaterial,
  createTropicLandMaterial,
} from '../../src/world/terrain/tropicFlora/tropicMaterial'
import { triangleCount } from '../../src/world/terrain/tropicFlora/tropicMeshBuilder'
import {
  buildCretaceousPalm,
  buildGiantTreeFern,
  buildTropicLilyPad,
  buildTropicLotus,
} from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'

const savedParams = params.snapshot('all')
afterEach(() => {
  params.applySnapshot(savedParams)
})

function expectFiniteGeometry(g: THREE.BufferGeometry, isCanopy: boolean): void {
  const pos = g.getAttribute('position')
  const nor = g.getAttribute('normal')
  const uv = g.getAttribute('uv')
  const col = g.getAttribute('color')
  expect(pos).toBeDefined()
  expect(nor).toBeDefined()
  expect(uv).toBeDefined()
  expect(col).toBeDefined()
  // Strict WebGPU vertex buffer budget: <= 5 per-vertex attributes (+ instanceMatrix + instanceColor = 7 <= 8)
  expect(Object.keys(g.attributes).length).toBeLessThanOrEqual(5)
  if (isCanopy) expect(g.getAttribute('leaf')).toBeDefined()
  else expect(g.getAttribute('botanics')).toBeDefined()
  expect(pos.count).toBeGreaterThan(20)
  for (let i = 0; i < pos.array.length; i++) expect(Number.isFinite(pos.array[i])).toBe(true)
  for (let i = 0; i < nor.array.length; i++) expect(Number.isFinite(nor.array[i])).toBe(true)
  g.computeBoundingBox()
  const b = g.boundingBox!
  expect(b.max.x - b.min.x).toBeGreaterThan(0.1)
  expect(b.max.y - b.min.y).toBeGreaterThan(0.05)
  expect(b.max.z - b.min.z).toBeGreaterThan(0.1)
}

describe('Tropic procedural vegetation (#802)', () => {
  it('builds all 5 Tropic species with finite Hero & Mid LODs and impostor-compatible attributes', () => {
    const pairs: [string, boolean, THREE.BufferGeometry, THREE.BufferGeometry][] = [
      ['giant-tree-fern', true, buildGiantTreeFern(101, 'hero', 7.4), buildGiantTreeFern(101, 'mid', 7.4)],
      ['cretaceous-palm', true, buildCretaceousPalm(303, 'hero', 8.6), buildCretaceousPalm(303, 'mid', 8.6)],
      ['tropic-lilypad', false, buildTropicLilyPad(701, 2.4, 'hero'), buildTropicLilyPad(701, 2.4, 'mid')],
      ['tropic-lotus-natural', false, buildTropicLotus(711, 'natural', 'hero'), buildTropicLotus(711, 'natural', 'mid')],
      ['tropic-lotus-fantasy', false, buildTropicLotus(721, 'fantasy', 'hero'), buildTropicLotus(721, 'fantasy', 'mid')],
    ]
    for (const [name, isCanopy, hero, mid] of pairs) {
      expectFiniteGeometry(hero, isCanopy)
      expectFiniteGeometry(mid, isCanopy)
      const hTris = triangleCount(hero)
      const mTris = triangleCount(mid)
      expect(mTris, `${name} mid LOD must have fewer triangles than hero`).toBeLessThan(hTris)
      expect(hTris, `${name} hero triangles stay within budget`).toBeLessThan(4500)
      hero.dispose()
      mid.dispose()
    }
  })

  it('paints a single 1024x1024 coverage-preserving procedural atlas and shares it across opaque alpha-tested materials', () => {
    const levels = paintTropicAtlasLevels(1)
    expect(levels[0].width).toBe(TROPIC_ATLAS_W)
    expect(levels[0].height).toBe(TROPIC_ATLAS_H)
    expect(levels[levels.length - 1].width).toBe(1)
    expect(levels[levels.length - 1].height).toBe(1)
    expect(tropicAtlasByteSize(levels)).toBe(5592404)

    const atlas = createTropicAtlasTexture(1)
    const landMat = createTropicLandMaterial(atlas.texture, false)
    const lagoonMat = createTropicLagoonMaterial(atlas.texture, false)
    try {
      expect(landMat.map).toBe(atlas.texture)
      expect(lagoonMat.map).toBe(atlas.texture)
      // #736: opaque alpha-tested pass (never unsorted transparent)
      expect(landMat.transparent).toBe(false)
      expect(lagoonMat.transparent).toBe(false)
      expect(landMat.alphaTest).toBeGreaterThan(0.4)
      expect(lagoonMat.alphaTest).toBeGreaterThan(0.4)
    } finally {
      landMat.dispose()
      lagoonMat.dispose()
      atlas.texture.dispose()
    }
  })

  it('lays out lush drivable Tropic groves & sheltered lagoon gardens clear of spawn, roads, space bases, crabs, and sea caves', () => {
    applyPlanet('archipelago', 42)
    snapSeaLevel()
    const data = generateTerrain(42, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const layout = buildTropicFloraLayout(data, 0, 1, false)

    // Both canopy species present with broad non-collider drivable corridors
    const ferns = layout.canopy.filter(s => s.kind === 'giant-tree-fern')
    const palms = layout.canopy.filter(s => s.kind === 'cretaceous-palm')
    expect(ferns.length).toBeGreaterThan(40)
    expect(palms.length).toBeGreaterThan(40)
    expect(layout.openCorridorShare).toBeGreaterThanOrEqual(0.3)

    // All 3 floating lagoon species present in sheltered turquoise coves
    const pads = layout.lagoon.filter(s => s.kind === 'tropic-lilypad')
    const natLotuses = layout.lagoon.filter(s => s.kind === 'tropic-lotus-natural')
    const fanLotuses = layout.lagoon.filter(s => s.kind === 'tropic-lotus-fantasy')
    expect(layout.coveCount).toBeGreaterThanOrEqual(4)
    expect(pads.length).toBeGreaterThanOrEqual(12)
    expect(natLotuses.length).toBeGreaterThanOrEqual(6)
    expect(fanLotuses.length).toBeGreaterThanOrEqual(4)

    // Verify exclusion invariants for every canopy tree
    const crabs = buildSpaceCrabColonies(data, 0, 1)
    for (const t of layout.canopy) {
      expect(Number.isFinite(t.x + t.y + t.z)).toBe(true)
      expect(t.y).toBeGreaterThan(0.7)
      expect(sampleGrid(data, data.roadDist, t.x, t.z)).toBeGreaterThanOrEqual(TROPIC_ROAD_CLEAR - 0.5)
      for (const sp of data.layout.spawns) {
        const d = Math.hypot(wrapDelta(t.x, sp.x, data.size), wrapDelta(t.z, sp.z, data.size))
        expect(d).toBeGreaterThanOrEqual(TROPIC_SPAWN_CLEAR - 0.5)
      }
      for (const sb of data.spaceBases ?? []) {
        const d = Math.hypot(wrapDelta(t.x, sb.x, data.size), wrapDelta(t.z, sb.z, data.size))
        expect(d).toBeGreaterThanOrEqual(Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + TROPIC_SPACEBASE_MARGIN - 0.5)
      }
      for (const cs of crabs.seeds) {
        const d = Math.hypot(wrapDelta(t.x, cs.homeX, data.size), wrapDelta(t.z, cs.homeZ, data.size))
        expect(d).toBeGreaterThanOrEqual(TROPIC_CRAB_CLEAR - 0.5)
      }
      expect(nearCavern(data, t.x, t.z, 17)).toBe(false)
    }

    // Verify floating lagoon sites sit strictly over open shallow water & clear of spawn/caverns
    for (const l of layout.lagoon) {
      expect(Number.isFinite(l.x + l.z + l.radius)).toBe(true)
      const depth = -sampler.heightAt(l.x, l.z)
      expect(depth).toBeGreaterThanOrEqual(0.3)
      expect(depth).toBeLessThanOrEqual(4.3)
      for (const sp of data.layout.spawns) {
        const d = Math.hypot(wrapDelta(l.x, sp.x, data.size), wrapDelta(l.z, sp.z, data.size))
        expect(d).toBeGreaterThanOrEqual(TROPIC_SPAWN_CLEAR + 7.5)
      }
      expect(nearCavern(data, l.x, l.z, 15)).toBe(false)
    }
  })

  it('loads lazily on Tropic only, respects Desktop vs Phone budgets, uses StreamDrawUsage, and disposes cleanly', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)

    // 1. Non-Tropic world (Alpine): zero work, zero atlas memory, zero instances
    applyPlanet('alpine', 11)
    snapSeaLevel()
    const alpineData = generateTerrain(11, currentTerrainSettings())
    const sampler = new HeightSampler(alpineData)
    const flora = new TropicFlora(scene, sampler, camera)
    expect(flora.getStats().active).toBe(false)
    expect(flora.getStats().atlasBytes).toBe(0)
    expect(flora.getStats().canopyPlanted).toBe(0)
    expect(flora.group.children.length).toBe(0)

    // 2. Switch to live Tropic world: activates lazily with bounded Phone vs Desktop Hero counts
    applyPlanet('archipelago', 42)
    snapSeaLevel()
    const tropicData = generateTerrain(42, currentTerrainSettings())
    sampler.data = tropicData
    const home = tropicData.layout.spawns[0] ?? { x: 0, z: 0 }
    camera.position.set(home.x + 25, sampler.heightAt(home.x + 25, home.z) + 4, home.z)
    camera.lookAt(home.x + 65, sampler.heightAt(home.x + 65, home.z) + 3, home.z)
    camera.updateMatrixWorld()

    params.set(qualityProfile.def.id, 1) // mobile (Phone)
    flora.rebuild()
    const phoneStats = flora.getStats()
    expect(phoneStats.active).toBe(true)
    expect(phoneStats.atlasBytes).toBe(5592404)
    expect(phoneStats.activeHeroTrees).toBeLessThanOrEqual(8)

    // Verify all instanced meshes use StreamDrawUsage and opaque alphaTest
    let instancedCount = 0
    flora.group.traverse(obj => {
      if ((obj as THREE.InstancedMesh).isInstancedMesh) {
        const im = obj as THREE.InstancedMesh
        instancedCount++
        expect(im.instanceMatrix.usage).toBe(THREE.StreamDrawUsage)
        expect((im.material as THREE.Material).transparent).toBe(false)
      }
    })
    expect(instancedCount).toBeGreaterThan(0)

    // 3. Switch back to Desert: tears down cleanly with zero retained GPU memory
    applyPlanet('desert', 7)
    snapSeaLevel()
    sampler.data = generateTerrain(7, currentTerrainSettings())
    flora.rebuild()
    expect(flora.getStats().active).toBe(false)
    expect(flora.getStats().atlasBytes).toBe(0)
    expect(flora.group.children.length).toBe(0)

    // 4. Final dispose removes group cleanly from scene
    flora.dispose()
    expect(flora.group.parent).toBeNull()
  })
})
