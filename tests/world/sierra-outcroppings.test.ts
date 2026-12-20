/**
 * Monumental 3D instanced Yosemite granite outcroppings (#762, src/world/terrain/SierraOutcroppings.ts).
 *
 * Invariants:
 *  - Revision 0 worlds plant 0 outcroppings and keep heights/trees bit-for-bit identical.
 *  - All 4 sculpted archetype geometries (desktop and mobile) have finite positions, smooth welded
 *    normals, finite AO in [0, 1], and clean indexed topology.
 *  - Across seeds 373048, 1, 4242, 90210: deterministic placement with zero floating skirts,
 *    zero water/pad/road/animal-home/shelter-mouth/shelter-sightline overlap.
 *  - Mobile uses 1 shared material (`leanFog === 'fx'`, `#771 AirVolume`), uniform shadow flags
 *    (1 WebGPU pipeline), <= 8 draw calls, <= 14,000 triangles, and clean WGSL validation.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { qualityProfile } from '../../src/core/quality'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { applyPlanet } from '../../src/world/planets'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { terrainPbrRocks } from '../../src/world/terrain/pbrTerrainPacks'
import { distanceToPolylineCapped } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sierraBasinFrame } from '../../src/world/terrain/sierraBasinFrame'
import { homeIn, SIERRA_DEER_FAMILY } from '../../src/world/terrain/sierraFauna/species'
import { SIERRA_SMALL_GROUPS } from '../../src/world/terrain/sierraFauna/speciesSmall'
import {
  OUTCROP_ARCHETYPES, OUTCROP_SKIRT_LOCAL_Y, SierraOutcroppings,
  buildOutcropGeometry, createOutcropMaterial, plantSierraOutcroppings,
  type OutcropArchetype,
} from '../../src/world/terrain/SierraOutcroppings'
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

describe('Sierra monumental granite outcroppings (#762)', () => {
  it('builds finite, smoothly welded indexed geometry for all 4 archetypes (desktop & mobile)', () => {
    for (const mobile of [false, true]) {
      for (let arch = 0; arch < OUTCROP_ARCHETYPES; arch++) {
        const geo = buildOutcropGeometry(arch as OutcropArchetype, mobile)
        try {
          const pos = geo.getAttribute('position')
          const norm = geo.getAttribute('normal')
          const ao = geo.getAttribute('aOutcropAo')
          const idx = geo.getIndex()
          expect(pos.count).toBeGreaterThan(40)
          expect(idx).not.toBeNull()
          expect(idx!.count % 3).toBe(0)
          for (let i = 0; i < pos.count; i++) {
            expect(Number.isFinite(pos.getX(i))).toBe(true)
            expect(Number.isFinite(pos.getY(i))).toBe(true)
            expect(Number.isFinite(pos.getZ(i))).toBe(true)
            const nx = norm.getX(i), ny = norm.getY(i), nz = norm.getZ(i)
            expect(Number.isFinite(nx) && Number.isFinite(ny) && Number.isFinite(nz)).toBe(true)
            expect(Math.hypot(nx, ny, nz)).toBeGreaterThan(0.95)
            const a = ao.getX(i)
            expect(Number.isFinite(a) && a >= 0 && a <= 1).toBe(true)
          }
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
      expect(plantSierraOutcroppings(data, sampler)).toEqual([])
      expect(terrainChecksum(data)).toBe(terrainChecksum(generateTerrain(seed, s)))
    }
  })

  it.each([373048, 1, 4242, 90210])(
    'places grounded, non-overlapping outcroppings clear of water, pad, roads, wildlife and shelter on seed %i',
    seed => {
      const s = alpineSettings(seed, 1)
      const data = generateTerrain(seed, s)
      const sampler = new HeightSampler(data)
      const frame = sierraBasinFrame(data)
      const items = plantSierraOutcroppings(data, sampler)
      const again = plantSierraOutcroppings(data, sampler)
      expect(items).toEqual(again)
      expect(items.length).toBeGreaterThanOrEqual(24)

      const homes = [SIERRA_DEER_FAMILY, ...SIERRA_SMALL_GROUPS].map(g => homeIn(frame, g))
      const caverns = data.caverns ?? []
      const D = Math.SQRT1_2
      const compass: readonly [number, number][] = [
        [1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D],
      ]

      for (const it of items) {
        expect(Number.isFinite(it.x) && Number.isFinite(it.y) && Number.isFinite(it.z)).toBe(true)
        // Strictly clear of spawn pad (+15 m beyond keepOut).
        const padDist = Math.hypot(wrapDelta(it.x, frame.pad.x, data.size), wrapDelta(it.z, frame.pad.z, data.size))
        expect(padDist, `pad dist at (${it.x.toFixed(0)}, ${it.z.toFixed(0)})`).toBeGreaterThanOrEqual(frame.pad.keepOut + 15 + it.radius - 1e-4)

        // Strictly clear of lake water and zero floating skirt across the full 8-point footprint.
        let minGround = sampler.heightAt(it.x, it.z)
        expect(minGround).toBeGreaterThanOrEqual(2.2)
        for (const [dx, dz] of compass) {
          const h = sampler.heightAt(it.x + dx * it.radius * 1.04, it.z + dz * it.radius * 1.04)
          expect(h).toBeGreaterThanOrEqual(2.0)
          if (h < minGround) minGround = h
        }
        const skirtBottom = it.y + OUTCROP_SKIRT_LOCAL_Y * it.sy
        expect(skirtBottom, `floating skirt at (${it.x.toFixed(0)}, ${it.z.toFixed(0)})`).toBeLessThanOrEqual(minGround - 1.0)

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
    },
  )

  it('uses 1 mobile AirVolume material, uniform shadow flags, <= 8 draws, <= 14k tris, and clean WGSL', () => {
    const prevProfile = qualityProfile.value
    const prevF16 = shaderF16Enabled.value
    params.set(qualityProfile.def.id, 1) // mobile
    const s = alpineSettings(373048, 1)
    const data = generateTerrain(373048, s)
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const fakeWorld = { createCollider: () => ({ isValid: () => false }), removeCollider: () => {} } as unknown as import('@dimforge/rapier3d-compat').World
    const system = new SierraOutcroppings(scene, fakeWorld, sampler, camera, true)
    try {
      expect(system.active).toBe(true)
      expect(system.material.name).toBe('Sierra granite outcroppings')
      expect(system.material.userData.leanFog).toBe('fx')
      expect(system.stats.drawCalls).toBeGreaterThan(0)
      expect(system.stats.drawCalls).toBeLessThanOrEqual(8)
      expect(system.stats.triangles).toBeLessThanOrEqual(14_000)

      const meshes: THREE.InstancedMesh[] = []
      system.group.traverse(o => { if (o instanceof THREE.InstancedMesh) meshes.push(o) })
      expect(meshes.length).toBe(system.stats.drawCalls)
      for (const m of meshes) {
        expect(m.material).toBe(system.material)
        expect(m.receiveShadow).toBe(true)
        expect(m.castShadow).toBe(false)
      }

      // Hook check for incoming KTX2 PBR array.
      const dummyTex = new THREE.Texture()
      system.setPbrRockArray(dummyTex)
      expect(system.material.userData.pbrRockArray).toBe(dummyTex)
      system.setPbrRockArray(null)
      dummyTex.dispose()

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
})
