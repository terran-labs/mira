/**
 * #738: from under water, river and waterfall sheets are seen through the surface, not drawn on it.
 *
 * The water is a transparent sheet at WATER_RENDER_ORDER that writes no depth. A river lies at or just
 * over it (order 0 or RIVER_OVER_STILL) and a fall over the river (FALL_OVER_RIVER), which is right from
 * above. A river never runs below the sea or a lake, so from under one it is on the far side of the
 * surface; drawn after the sea (or sorted against it by distance at the same order) it was painted over
 * the sea's underside without its refraction. The sheets were exempted from #736's sort test for it.
 *
 * Bug this catches: a river or fall sheet that is not lowered below the water while the camera is under
 * it, or one whose order above water changes (the look from above must stay as it was), or a lake
 * swept in with them (it shares the river's material; lowering it would put it behind what is in it).
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { FALL_OVER_RIVER, RIVER_OVER_STILL, Volcanics, WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { AcrossSurface, trackedAcrossWater, waterSortOf } from '../../src/world/water/acrossSurface'

type Entry = { mesh: THREE.Mesh; worldUv: boolean }

describe('river and waterfall sheets against the sea from below (#738)', () => {
  it('draw before the water while the camera is under it, and exactly as before above it', () => {
    let rivers = 0, falls = 0
    for (const planet of ['archipelago', 'alpine'] as const) {
      applyPlanet(planet, 1)
      const sampler = new HeightSampler(generateTerrain(1, currentTerrainSettings()))
      const camera = new THREE.PerspectiveCamera()
      camera.position.set(0, 50, 0)
      const volcanics = new Volcanics(new THREE.Scene(), sampler, () => 1, () => 1, camera)
      const inner = volcanics as unknown as {
        meshes: Entry[]
        fallMaterial: THREE.Material
        newRiver: { material: THREE.Material }
        calmLake: { material: THREE.Material } | null
      }
      const built = inner.meshes.map(e => e.mesh)
      try {
        const sheets: THREE.Mesh[] = []
        for (const { mesh, worldUv } of inner.meshes) {
          const isFall = mesh.material === inner.fallMaterial
          const isWaterMat = mesh.material === inner.newRiver.material || (inner.calmLake != null && mesh.material === inner.calmLake.material)
          const isRiver = isWaterMat && !worldUv
          if (!isFall && !isRiver) {
            // A lake or the sea's own sheet keeps the water's order and is not moved.
            if (isWaterMat) {
              expect(trackedAcrossWater().has(mesh), `${planet} lake`).toBe(false)
              expect(mesh.renderOrder).toBe(WATER_RENDER_ORDER)
            }
            continue
          }
          if (isFall) falls++; else rivers++
          expect(trackedAcrossWater().get(mesh), `${planet} ${isFall ? 'fall' : 'river'}`).toBe('above')
          expect(waterSortOf(mesh)).not.toBe('exempt')
          sheets.push(mesh)
        }
        const before = sheets.map(m => m.renderOrder)
        const across = new AcrossSurface()
        // Camera under water: every sheet is above the surface, on its far side, and draws first.
        across.begin(true, () => 0, 0)
        for (const m of sheets) across.place(m, 1, 0)
        sheets.forEach((m, i) => {
          expect(m.renderOrder).toBeLessThan(WATER_RENDER_ORDER)
          expect(m.renderOrder - before[i]).toBe(sheets[0].renderOrder - before[0])
        })
        // Back above: the orders the sheets were built with, so the look from above is unchanged.
        across.begin(false, () => 0, 0)
        for (const m of sheets) across.place(m, 1, 0)
        expect(sheets.map(m => m.renderOrder)).toEqual(before)
        for (const o of before) expect([WATER_RENDER_ORDER, WATER_RENDER_ORDER + RIVER_OVER_STILL, WATER_RENDER_ORDER + FALL_OVER_RIVER]).toContain(o)
      } finally {
        volcanics.dispose()
      }
      // Disposed sheets are no longer sorted.
      for (const mesh of built) expect(trackedAcrossWater().has(mesh)).toBe(false)
    }
    expect(rivers, 'rivers built').toBeGreaterThan(0)
    expect(falls, 'falls built').toBeGreaterThan(0)
  })
})
