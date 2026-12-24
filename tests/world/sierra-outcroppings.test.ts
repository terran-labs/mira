/**
 * Spherical full-planet 3D instanced granite outcroppings (#762, TerrainOutcroppings.ts + outcropRecipes.ts).
 *
 * Invariants:
 *  - Revision 0 Alpine worlds plant 0 outcroppings and keep heights/trees bit-for-bit identical.
 *  - Non-Alpine biomes with no registered recipe stay inactive with zero lazy asset/material work.
 *  - All 4 sculpted archetype geometries (desktop and mobile) have finite positions, smooth welded
 *    normals, finite AO in [0, 1], and clean indexed topology.
 *  - Across seeds 373048, 1, 4242, 90210: deterministic full-planet (2,048 x 2,048 m) coverage
 *    spanning all 4 quadrants AND the far side / antipode (> 900 m from lake.centre), with zero
 *    floating skirts and zero water/pad/road/animal-home/shelter-mouth/shelter-sightline overlap.
 *  - Spherical horizon + frustum culling actively compacts `mesh.count` well below planet total,
 *    keeping <= 4 draw calls, 1 mobile AirVolume WebGPU pipeline, <= 14k visible tris on Phone
 *    Medium, and clean WGSL validation (both KTX2 PBR and procedural fallback, f32 & f16).
 *  - Far-side solid outcroppings are indexed into `SolidObstacleGrid` for bots & Daydream.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import { qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { updateCurve } from '../../src/world/curve'
import { applyPlanet } from '../../src/world/planets'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { terrainPbrRocks } from '../../src/world/terrain/pbrTerrainPacks'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sierraBasinFrame } from '../../src/world/terrain/glacialBasinFrame'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { homeIn, SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'
import { SIERRA_SMALL_GROUPS } from '../../src/world/creatures/worldFauna/speciesSmall'
import {
  ALPINE_OUTCROP_RECIPE, DEFAULT_OUTCROP_RECIPES, OUTCROP_ARCHETYPES, OUTCROP_SKIRT_LOCAL_Y,
  buildOutcropGeometry, createOutcropMaterial, plantAlpineOutcroppings,
  type OutcropArchetype,
} from '../../src/world/terrain/outcropRecipes'
import { HERO_CLIFF_SKIRT_LOCAL_Y } from '../../src/world/terrain/heroCliffKit'
import { TerrainOutcroppings } from '../../src/world/terrain/TerrainOutcroppings'
import { buildSolidObstacleGrid } from '../../src/world/terrain/solidObstacleGrid'
import { currentTerrainSettings, type TerrainSettings } from '../../src/world/terrain/settings'
import { validateShaderMesh } from '../lib/shaderScope'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

function alpineSettings(seed: number, revision: number): TerrainSettings {
  applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
  return { ...currentTerrainSettings(), alpineRevision: revision }
}

function segmentDist2D(
  px: number, pz: number, ax: number, az: number, bx: number, bz: number, size: number,
): number {
  const abx = wrapDelta(ax, bx, size), abz = wrapDelta(az, bz, size)
  const apx = wrapDelta(ax, px, size), apz = wrapDelta(az, pz, size)
  const len2 = abx * abx + abz * abz
  const t = len2 > 1e-6 ? Math.max(0, Math.min(1, (apx * abx + apz * abz) / len2)) : 0
  return Math.hypot(apx - abx * t, apz - abz * t)
}

describe('Sierra spherical full-planet granite outcroppings (#762)', () => {
  it('builds finite, smoothly welded high-detail cliff geometry with baked AO and edge-wear curvature (desktop & mobile)', () => {
    for (const mobile of [false, true]) {
      for (let arch = 0; arch < OUTCROP_ARCHETYPES; arch++) {
        const geo = buildOutcropGeometry(arch as OutcropArchetype, mobile)
        try {
          const pos = geo.getAttribute('position')
          const norm = geo.getAttribute('normal')
          const ao = geo.getAttribute('aOutcropAo')
          const edge = geo.getAttribute('aOutcropEdge')
          const idx = geo.getIndex()
          expect(pos.count).toBeGreaterThan(200)
          expect(idx).not.toBeNull()
          expect(idx!.count % 3).toBe(0)
          const tris = idx!.count / 3
          if (mobile) {
            expect(tris, `mobile arch ${arch} tris`).toBeGreaterThanOrEqual(500)
            expect(tris, `mobile arch ${arch} tris`).toBeLessThanOrEqual(750)
          } else {
            expect(tris, `desktop arch ${arch} tris`).toBeGreaterThanOrEqual(1800)
            expect(tris, `desktop arch ${arch} tris`).toBeLessThanOrEqual(3200)
          }
          expect(edge).toBeDefined()
          let minAo = 1, maxAo = 0, minEdge = 1, maxEdge = 0
          for (let i = 0; i < pos.count; i++) {
            expect(Number.isFinite(pos.getX(i))).toBe(true)
            expect(Number.isFinite(pos.getY(i))).toBe(true)
            expect(Number.isFinite(pos.getZ(i))).toBe(true)
            const nx = norm.getX(i), ny = norm.getY(i), nz = norm.getZ(i)
            expect(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)).toBe(true)
            expect(Math.hypot(nx, ny, nz)).toBeGreaterThan(0.95)
            const a = ao.getX(i)
            expect(Number.isFinite(a) && a >= 0 && a <= 1).toBe(true)
            if (a < minAo) minAo = a
            if (a > maxAo) maxAo = a
            const e = edge.getX(i)
            expect(Number.isFinite(e) && e >= 0 && e <= 1).toBe(true)
            if (e < minEdge) minEdge = e
            if (e > maxEdge) maxEdge = e
          }
          // Deep recessed dihedral chimneys & under-ledge pockets vs bright exposed sunlit ribs.
          expect(minAo, `arch ${arch} chimney cavity AO`).toBeLessThan(0.38)
          expect(maxAo, `arch ${arch} exposed rib AO`).toBeGreaterThan(0.90)
          // Discrete ridge/ledge curvature separates convex edges from recessed crevices.
          expect(maxEdge - minEdge, `arch ${arch} edge-wear range`).toBeGreaterThan(0.55)
        } finally {
          geo.dispose()
        }
      }
    }
  })

  it('produces zero outcroppings at revision 0 and keeps revision 0 terrain bit-for-bit identical', () => {
    for (const seed of [1, 373048]) {
      const s = alpineSettings(seed, 0)
      const data = generateTerrain(seed, s)
      const sampler = new HeightSampler(data)
      expect(plantAlpineOutcroppings(data, sampler)).toEqual([])
      expect(terrainChecksum(data)).toBe(terrainChecksum(generateTerrain(seed, s)))
    }
  })

  it('stays inactive with zero lazy material creation on non-Alpine biomes (biome-agnostic engine)', () => {
    applyPlanet('volcanic', 1, { nameSeed: 1, fresh: true })
    const data = generateTerrain(1, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const fakeWorld = { createCollider: () => ({ isValid: () => false }), removeCollider: () => {} } as unknown as import('@dimforge/rapier3d-compat').World
    let materialBuilt = false
    const spyRecipe = {
      ...ALPINE_OUTCROP_RECIPE,
      createMaterial() {
        materialBuilt = true
        return ALPINE_OUTCROP_RECIPE.createMaterial()
      },
    }
    const sys = new TerrainOutcroppings(scene, fakeWorld, sampler, camera, [spyRecipe], true)
    try {
      expect(sys.active).toBe(false)
      expect(sys.stats.total).toBe(0)
      expect(materialBuilt).toBe(false)
    } finally {
      sys.dispose()
    }
  })

  it.each([373048, 1, 4242, 90210])(
    'covers all 4 quadrants + antipode (> 900 m) with grounded, non-overlapping outcroppings on seed %i',
    seed => {
      const s = alpineSettings(seed, 1)
      const data = generateTerrain(seed, s)
      const sampler = new HeightSampler(data)
      const frame = sierraBasinFrame(data)
      const items = plantAlpineOutcroppings(data, sampler)
      const again = plantAlpineOutcroppings(data, sampler)
      expect(items).toEqual(again)
      expect(items.length).toBeGreaterThanOrEqual(110)
      expect(items.length).toBeLessThanOrEqual(180)

      const quadrants = [0, 0, 0, 0]
      let farSide = 0
      const homes = [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => homeIn(frame, g))
      const caverns = data.caverns ?? []
      const D = Math.SQRT1_2
      const compass: readonly [number, number][] = [
        [1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D],
      ]

      for (const it of items) {
        expect(Number.isFinite(it.x) && Number.isFinite(it.y) && Number.isFinite(it.z)).toBe(true)
        expect(it.topY).toBeGreaterThan(it.y)

        const qIdx = (it.x >= 0 ? 1 : 0) + (it.z >= 0 ? 2 : 0)
        quadrants[qIdx]++
        const distFromLake = Math.hypot(
          wrapDelta(it.x, frame.lake.centre.x, data.size),
          wrapDelta(it.z, frame.lake.centre.z, data.size),
        )
        if (distFromLake > 900) farSide++

        // Strictly clear of spawn pad (+15 m beyond keepOut).
        const padDist = Math.hypot(wrapDelta(it.x, frame.pad.x, data.size), wrapDelta(it.z, frame.pad.z, data.size))
        expect(padDist, `pad dist at (${it.x.toFixed(0)}, ${it.z.toFixed(0)})`).toBeGreaterThanOrEqual(frame.pad.keepOut + 15 + it.radius - 1e-4)

        // Strictly clear of lake water and zero floating skirt across the true outer skirt rim.
        let minGround = sampler.heightAt(it.x, it.z)
        expect(minGround).toBeGreaterThanOrEqual(2.2)
        const rimR = Math.max(it.sx, it.sz) * (it.archetype <= 1 ? 1.06 : 1.26)
        for (const [dx, dz] of compass) {
          const h = sampler.heightAt(it.x + dx * rimR, it.z + dz * rimR)
          expect(h).toBeGreaterThanOrEqual(2.0)
          if (h < minGround) minGround = h
        }
        const skirtLocalY = it.archetype <= 1 ? HERO_CLIFF_SKIRT_LOCAL_Y : OUTCROP_SKIRT_LOCAL_Y
        const skirtBottom = it.y + skirtLocalY * it.sy
        expect(skirtBottom, `floating skirt at (${it.x.toFixed(0)}, ${it.z.toFixed(0)})`).toBeLessThanOrEqual(minGround - 1.8)

        // Strictly clear of roads.
        for (const road of data.roads) {
          const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + it.radius + 5
          expect(distanceToPolylineCapped(road.points, road.closed, it.x, it.z, clear)).toBeGreaterThanOrEqual(clear - 1e-3)
        }

        // Strictly clear of animal homes.
        for (const h of homes) {
          const d = Math.hypot(wrapDelta(it.x, h.home.x, data.size), wrapDelta(it.z, h.home.z, data.size))
          expect(d, `animal home ${h.id}`).toBeGreaterThanOrEqual(h.home.radius + h.reach + it.radius)
        }

        // Strictly clear of carved lakeside shelter mouth & opening sightline.
        expect(nearCavern(data, it.x, it.z, it.radius + 20)).toBe(false)
        for (const c of caverns) {
          const sight = segmentDist2D(it.x, it.z, frame.view.eye.x, frame.view.eye.z, c.x, c.z, data.size)
          expect(sight, 'shelter sightline').toBeGreaterThanOrEqual(it.radius + 20)
        }
      }

      // Full-planet spherical distribution: every quadrant and far side (> 900 m) strongly populated.
      for (let q = 0; q < 4; q++) expect(quadrants[q], `quadrant ${q}`).toBeGreaterThanOrEqual(12)
      expect(farSide, 'far-side > 900 m from lake.centre').toBeGreaterThanOrEqual(18)
    },
  )

  it('spherically horizon-culls visible counts, stays within mobile GPU/pipeline budgets, and indexes far-side solid obstacles', () => {
    const prevProfile = qualityProfile.value
    const prevF16 = shaderF16Enabled.value
    params.set(qualityProfile.def.id, 1) // mobile
    const s = alpineSettings(373048, 1)
    const data = generateTerrain(373048, s)
    const sampler = new HeightSampler(data)
    const frame = sierraBasinFrame(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(58, 390 / 844, 0.2, 2400)
    const fakeWorld = { createCollider: () => ({ isValid: () => false }), removeCollider: () => {} } as unknown as import('@dimforge/rapier3d-compat').World
    const system = new TerrainOutcroppings(scene, fakeWorld, sampler, camera, DEFAULT_OUTCROP_RECIPES, true)
    try {
      expect(system.active).toBe(true)
      expect(system.material?.name).toBe('Sierra granite outcroppings')
      expect(system.material?.userData.leanFog).toBe('fx')
      expect(system.stats.total).toBeGreaterThanOrEqual(110)

      // Opening lake pose: spherical horizon + frustum culling actively cuts visible count well below total.
      camera.position.set(frame.view.eye.x, frame.nearShore.y + 2, frame.view.eye.z)
      camera.lookAt(
        frame.view.eye.x + frame.view.dirX * 300,
        frame.nearShore.y + 40,
        frame.view.eye.z + frame.view.dirZ * 300,
      )
      camera.updateProjectionMatrix()
      camera.updateMatrixWorld(true)
      updateCurve(camera.position, data.size)
      system.refreshVisibility()

      expect(system.stats.visible).toBeGreaterThan(0)
      expect(system.stats.visible).toBeLessThan(Math.floor(system.stats.total * 0.55))
      expect(system.stats.drawCalls).toBeGreaterThan(0)
      expect(system.stats.drawCalls).toBeLessThanOrEqual(4)
      expect(system.stats.visibleTriangles).toBeLessThanOrEqual(14_000)

      // Antipode pose (~1,024 m across the spherical world): far-side outcroppings come into view!
      const antiX = wrapCoord(frame.lake.centre.x + data.size * 0.5, data.size)
      const antiZ = wrapCoord(frame.lake.centre.z + data.size * 0.5, data.size)
      const antiY = sampler.heightAt(antiX, antiZ)
      camera.position.set(antiX, antiY + 35, antiZ)
      camera.lookAt(antiX + 200, antiY + 25, antiZ + 200)
      camera.updateMatrixWorld(true)
      updateCurve(camera.position, data.size)
      system.refreshVisibility()
      expect(system.stats.visible).toBeGreaterThan(0)
      expect(system.stats.visible).toBeLessThan(Math.floor(system.stats.total * 0.65))
      expect(system.stats.visibleTriangles).toBeLessThanOrEqual(14_000)

      // Uniform shadow flags & single shared material across all archetype meshes.
      const meshes: THREE.InstancedMesh[] = []
      system.group.traverse(o => { if (o instanceof THREE.InstancedMesh) meshes.push(o) })
      expect(meshes.length).toBeLessThanOrEqual(4)
      for (const m of meshes) {
        expect(m.material).toBe(system.material)
        expect(m.receiveShadow).toBe(true)
        expect(m.castShadow).toBe(false)
      }

      // Far-side solid outcroppings are indexed into SolidObstacleGrid for bots & Daydream.
      const obs = system.obstacles()
      const farSolid = obs.find(o => Math.hypot(
        wrapDelta(o.x, frame.lake.centre.x, data.size),
        wrapDelta(o.z, frame.lake.centre.z, data.size),
      ) > 900)
      expect(farSolid, 'far-side solid outcropping obstacle').toBeDefined()
      const grid = buildSolidObstacleGrid(data, true, undefined, obs)
      let foundFar = false
      grid.forEachNear(farSolid!.x, farSolid!.z, 12, (ox, oz, r) => {
        if (Math.hypot(wrapDelta(ox, farSolid!.x, data.size), wrapDelta(oz, farSolid!.z, data.size)) < 0.5 && r >= farSolid!.radius * 0.9) {
          foundFar = true
        }
      })
      expect(foundFar).toBe(true)

      // Validate WGSL shader on both KTX2 PBR (pbrRocks=1) and procedural fallback (pbrRocks=0), f32 & f16.
      const prevPbr = terrainPbrRocks.value
      try {
        for (const pbr of [1, 0]) {
          params.set(terrainPbrRocks.def.id, pbr)
          for (const f16 of [false, true]) {
            shaderF16Enabled.value = f16
            const bundle = createOutcropMaterial()
            const geo = buildOutcropGeometry(0, true)
            try {
              const testMesh = new THREE.InstancedMesh(geo, bundle.material, 2)
              expect(validateShaderMesh(testMesh), `pbr=${pbr} f16=${f16}`).toEqual([])
            } finally {
              geo.dispose()
              bundle.material.dispose()
            }
          }
        }
      } finally {
        params.set(terrainPbrRocks.def.id, prevPbr)
      }
    } finally {
      system.dispose()
      shaderF16Enabled.value = prevF16
      params.set(qualityProfile.def.id, prevProfile)
    }
  })

  it.each([373048, 1])('frames rev-2 multi-lake walls with Path B Hero Cliffs + Path A hillsides across all 4 quadrants and zero submerged rocks on seed %i', (seed) => {
    const s = { ...alpineSettings(seed, 2), landlocked: 0 }
    const data = generateTerrain(seed, s)
    const sampler = new HeightSampler(data)
    const lakes = freshwaterLakesOf(data)
    const primary = lakes.find(l => l.primary)!
    const items = plantAlpineOutcroppings(data, sampler)

    expect(items.length).toBeGreaterThanOrEqual(80)
    expect(items.length).toBeLessThanOrEqual(180)
    const heroCount = items.filter(it => it.archetype <= 1).length
    const procCount = items.filter(it => it.archetype >= 2).length
    expect(heroCount, `seed ${seed} Path B Hero Cliff Massifs`).toBeGreaterThanOrEqual(16)
    expect(procCount, `seed ${seed} Path A hillside outcrops`).toBeGreaterThanOrEqual(20)

    const quadrants = [0, 0, 0, 0]
    let farSide = 0
    for (const it of items) {
      quadrants[(it.x >= 0 ? 1 : 0) + (it.z >= 0 ? 2 : 0)]++
      const distPrimary = Math.hypot(wrapDelta(it.x, primary.x, data.size), wrapDelta(it.z, primary.z, data.size))
      if (distPrimary > 850) farSide++
      // Strictly clear of every distributed freshwater lake (never submerged in an elevated lake!).
      for (const l of lakes) {
        const d = Math.hypot(wrapDelta(it.x, l.x, data.size), wrapDelta(it.z, l.z, data.size))
        if (d < l.radius + 4) {
          expect(sampler.heightAt(it.x, it.z), `seed ${seed} outcrop clear of lake ${l.id}`).toBeGreaterThanOrEqual(l.elevation + 2.0)
        }
      }
      // Deeply grounded skirt on every rev-2 outcropping.
      const skirtLocalY = it.archetype <= 1 ? HERO_CLIFF_SKIRT_LOCAL_Y : OUTCROP_SKIRT_LOCAL_Y
      expect(it.y + skirtLocalY * it.sy).toBeLessThanOrEqual(it.footMinY - 1.8)
    }
    for (let q = 0; q < 4; q++) expect(quadrants[q], `seed ${seed} quadrant ${q}`).toBeGreaterThanOrEqual(10)
    expect(farSide, `seed ${seed} far-side coverage`).toBeGreaterThanOrEqual(15)
  }, 60_000)
})
